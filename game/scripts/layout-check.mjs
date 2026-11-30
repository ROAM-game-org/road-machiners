import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { launchChromium } from './gpu.mjs';
import { playUrl } from './game-url.mjs';
import { storeScreenFaults } from './layout-store.mjs';

const url = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'http://localhost:5173';
const SEED = 4242;
const LOCALES = process.env.LAYOUT_LOCALES?.split(',').filter(Boolean) ?? ['en', 'ru', 'pseudo'];
const VIEWPORTS = [[1280, 720]];
const TALL = [1440, 900];
const REPORT = [1512, 945];
const COMPACT = [1024, 600];
const PHONE = [844, 390];
const PHONE_SMALL = [640, 360];
const KEY_CAPS = ['WASD', 'Shift', 'Esc'];
const GALLERY = process.env.LAYOUT_GALLERY;
const OUT = GALLERY ?? 'tmp/layout';
const FADE_MS = 900;
const GLYPHS = { font: 'Fira Sans Condensed', letter: 'Ж' };

const key = (page, code) => page.evaluate((c) => window.__ROAM__.runKey(c), code);
const escape = (page) => page.keyboard.press('Escape');
const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

function fillLog(page) {
  return page.evaluate(async () => {
    const g = window.__ROAM__;
    const { t } = await import('/src/text/msg.ts');
    const n = await import('/src/text/names.ts');
    const { moneyMsg } = await import('/src/ui/units.ts');
    const lines = [
      t('log.jobCancelled', { what: t('job.remove', { part: n.partName('tankHeavy'), truck: t('vehicle.npc', { profession: n.professionName('convoyGuard'), driver: n.fullName('Dmitri Tulloch') }) }) }),
      t('log.jobStarted', { what: t('job.repair', { part: n.partName('haulingRack') }), n: 12 }),
      t('log.escortHired', { client: t('vehicle.npc', { profession: n.professionName('convoy'), driver: n.fullName('Lorna Morozov') }), who: t('vehicle.npc', { profession: n.professionName('merc'), driver: n.fullName('Elias Drummond') }), site: n.siteName('canyon-bridge'), fee: moneyMsg(123) }),
      t('log.contract.accepted', { what: t('contract.procure', { n: 12, good: n.goodName('electronics'), site: n.siteName('salvage-yard') }), reward: moneyMsg(42) }),
      t('note.hazard'),
      t('log.towDroppedYou.blocked', { who: t('vehicle.npc', { profession: n.professionName('bowlFarmer'), driver: n.fullName('Hester Kessler') }) }),
      t('log.scrapPatchFuel', { liters: 40 }),
      t('log.rankBoughtPerk', { skill: n.skillName('perception'), rank: 2 }),
    ];
    for (let i = 0; i < 5; i++) for (const line of lines) g.hud.note(g.state, line, 'dim', 'notable');
  });
}

async function pressInventory(page) {
  await key(page, 'KeyI');
  await page.evaluate(() => window.__ROAM__.hud.tips.setOn(false));
  await page.waitForTimeout(3700);
}

async function openInventory(page) {
  await pressInventory(page);
  await page.evaluate(() => document.querySelector('.inv-item:not(.fixed)').click());
}

async function openTown(page, tab) {
  await openTownClear(page);
  await page.evaluate((tab) => {
    const go = (id) => document.querySelector(`.town-page [data-town-go="${id}"]`)?.click();
    go('back');
    const section = { buyParts: 'garage', sellParts: 'garage', trucks: 'garage', paint: 'garage', contracts: 'board', charts: 'maps' }[tab] ?? tab;
    if (section !== 'front') go(section);
    if (section === 'garage') document.querySelector(`.town-page [data-garage-tab="${tab}"]`).click();
  }, tab);
}

const openFullYard = (chassis) => async (page) => {
  await openTownClear(page);
  await page.evaluate(async () => { window.__yardWorld = (await import('/src/sim/world.ts')).cloneWorld(window.__ROAM__.state); });
  await page.evaluate(async (chassis) => {
    const g = window.__ROAM__;
    const c = await import('/src/sim/cheats.ts');
    const e = await import('/src/sim/economy.ts');
    let world = (await import('/src/sim/world.ts')).cloneWorld(g.state);
    if (chassis) {
      world.player.money = 1e6;
      world = e.buyChassis(world, chassis);
    }
    for (const id of ['scrap', 'salt', 'meds', 'grain', 'tools', 'batteries']) world = c.give(world, id, 3);
    g.apply(world);
  }, chassis);
  await openTown(page, 'buyParts');
};

const closeFullYard = async (page) => {
  await closeTown(page);
  await page.evaluate(() => window.__ROAM__.apply(window.__yardWorld));
};

const closeTown = (page) => page.evaluate(() => {
  const g = window.__ROAM__;
  g.screens.town.close();
  const world = g.state;
  world.player.quests.session = null;
  world.player.quests.live = null;
  g.apply(world);
});

async function openShortMarket(page) {
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const c = await import('/src/sim/cheats.ts');
    const w = (await import('/src/sim/world.ts')).cloneWorld(c.teleport(g.state, c.placeSpot(g.state, 'granary')));
    w.shops.granary.goods.grain = 0;
    w.shops.granary.shortSince = { grain: w.turn - 800 };
    w.shops.granary.goods.fuelDrums = 0;
    w.shops.granary.opened = {};
    w.roadNews = [
      { turn: w.turn - 40, kind: 'robbed', good: 'grain', units: 14, from: 'bowl', to: 'granary' },
      { turn: w.turn - 160, kind: 'knockedOut', good: 'fuelDrums', units: 12, from: 'pump-station', to: 'salvage-yard' },
      { turn: w.turn - 20, kind: 'destroyed', good: 'rations', units: 1, from: 'granary', to: 'bowl' },
    ];
    g.apply(w);
    g.screens.town.open();
  });
  await page.evaluate(() => {
    const trace = [];
    const go = (id) => { const b = document.querySelector(`.town-page [data-town-go="${id}"]`); trace.push(`${id}:${b ? 'hit' : 'none'}:open-before ${window.__ROAM__.screens.town.isOpen()}`); b?.click(); trace.push(`open-after ${window.__ROAM__.screens.town.isOpen()}`); };
    go('back');
    go('market');
  });
}

async function openUntradedMarket(page) {
  await openTownClear(page);
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const { addGoods } = await import('/src/sim/inventory.ts');
    const { playerVehicle } = await import('/src/sim/damage.ts');
    const w = (await import('/src/sim/world.ts')).cloneWorld(g.state);
    addGoods(w, playerVehicle(w), 'relics', 2);
    g.apply(w);
    document.querySelector('.town-page [data-town-go="back"]')?.click();
    document.querySelector('.town-page [data-town-go="market"]')?.click();
  });
  await frames(page);
  await page.evaluate(() => [...document.querySelectorAll('.town-page .good-row')].at(-1)?.scrollIntoView({ block: 'end' }));
}

async function openCall(page, node) {
  await page.evaluate(async (node) => {
    const g = window.__ROAM__;
    const { runCommand } = await import('/src/ui/console.ts');
    let w = g.state;
    let npc = w.vehicles.find((v) => v.brain && v.brain.templateId === 'trader');
    if (!npc) {
      w = runCommand(w, 'spawn trader').world;
      npc = w.vehicles.find((v) => v.brain && v.brain.templateId === 'trader');
    }
    const next = (await import('/src/sim/world.ts')).cloneWorld(w);
    if (node === 'attacker') {
      const { callVehicle } = await import('/src/sim/dialogue.ts');
      const raiderWorld = runCommand(w, 'spawn gunwagon hostile').world;
      const raider = raiderWorld.vehicles.filter((v) => v.brain).at(-1);
      raider.brain.goals = [{ kind: 'fight', targetId: raiderWorld.player.vehicleId, destination: { ...raiderWorld.vehicles.find((v) => v.id === raiderWorld.player.vehicleId).pos }, phase: 'travel', reason: 'fightHostile', demands: true, worn: { turn: raiderWorld.turn, condition: 1 } }];
      g.apply(callVehicle(raiderWorld, raider.id));
      return;
    }
    const story = node === 'story' ? await longestStory() : null;
    const way = node === 'directions' ? await longestDirections(w) : null;
    const deal = { deal: { kind: 'deal', deal: 'ownParts', patcher: 'player', price: 13, parts: 3, turns: 4 } };
    const hub = { with: npc.id, topic: null, node: 'hub', vars: {}, group: null, asked: [], line: { line: 'whatDoYouWant', vars: {} } };
    next.player.call = node === 'hub'
      ? hub
      : node === 'group'
      ? { ...hub, group: 'helpTrade', asked: ['tradeTalk'] }
      : node === 'story'
      ? { with: npc.id, topic: 'tale', node: 'story', vars: story, group: null, asked: [], line: { line: 'taleStory', vars: story } }
      : node === 'directions'
      ? { with: npc.id, topic: 'directions', node: 'answer', vars: way.vars, group: null, asked: [], line: { line: way.line, vars: way.vars } }
      : { with: npc.id, topic: 'patchRequest', node: 'terms', vars: deal, group: null, asked: [], line: { line: 'dealTerms', vars: deal } };
    g.apply(next);
    async function longestStory() {
      const { STORY_LINE_IDS } = await import('/src/data/road-stories.ts');
      const { LESSON_LINE_IDS } = await import('/src/data/lessons.ts');
      const { lineText } = await import('/src/ui/dialogue.ts');
      const { schemaOf } = await import('/src/text/resolve.ts');
      const { lineKey } = await import('/src/text/names.ts');
      const { say } = await import('/src/text/language.ts');
      const free = [...STORY_LINE_IDS, ...LESSON_LINE_IDS].filter((id) => Object.keys(schemaOf(lineKey(id))).length === 0);
      const length = (id) => say(lineText(id, {})).length;
      const best = free.reduce((a, b) => (length(b) > length(a) ? b : a));
      return { story: { kind: 'line', line: best } };
    }
    async function longestDirections(world) {
      const { directionsTo } = await import('/src/sim/directions.ts');
      const { REGION } = await import('/src/data/region.ts');
      const sites = [...REGION.towns, ...REGION.locations];
      let best = null;
      for (let x = 30; x < 600; x += 140) {
        for (let y = 40; y < 560; y += 130) {
          for (const site of sites) {
            const steps = directionsTo(world, { x, y }, { kind: 'site', id: site.id });
            const length = steps.reduce((sum, step) => sum + (step.do === 'turn' ? 2 : 1), 0);
            if (!best || length > best.length) best = { length, site, steps };
          }
        }
      }
      const town = REGION.towns.some((t) => t.id === best.site.id) ? 'town' : 'site';
      return { line: town === 'town' ? 'townWay' : 'siteWay', vars: { [town]: { kind: town, id: best.site.id }, way: { kind: 'directions', steps: best.steps } } };
    }
  }, node);
  await frames(page);
  await page.evaluate(() => document.querySelector('#ui .dialogue')?.click());
  await frames(page);
}

const hangUp = (page) => page.evaluate(async () => {
  const g = window.__ROAM__;
  const next = (await import('/src/sim/world.ts')).cloneWorld(g.state);
  next.player.call = null;
  g.apply(next);
});

const chooseMenuItem = (page, entry) => page.evaluate((entry) => {
  document.querySelector('#ui .hud-system [data-action=menu]').click();
  document.querySelector(`#ui .game-menu [data-entry=${entry}]`).click();
}, entry);

const openHelp = (page) => chooseMenuItem(page, 'help');
const closeHelp = (page) => page.evaluate(() => document.querySelector('#ui .help .close').click());

const openSaves = (page) => chooseMenuItem(page, 'save');
const openOptions = (page) => chooseMenuItem(page, 'options');
const setMinimap = async (page, on) => {
  await openOptions(page);
  await page.evaluate((at) => document.querySelectorAll('#ui .minimap-switch > button')[at].click(), on ? 1 : 0);
  await escape(page);
};

function faultsIn(page, locale) {
  return page.evaluate(async ({ locale, names, glyphs }) => {
    const { findLayoutFaults } = await import('/src/ui/dom.ts');
    const allow = [...names, 'WOT RADIO', 'FM', 'DAY', 'Day', 'English', 'kg'];
    return findLayoutFaults(document.getElementById('ui'), { locale, allow, glyphs });
  }, { locale, names: KEY_CAPS, glyphs: GLYPHS });
}

function frameFaults(page) {
  return page.evaluate(async () => {
    const { questFrameFits } = await import('/src/ui/quest-screen.ts');
    const screen = document.querySelector('#ui .quest-screen.quest-page');
    const frame = screen?.querySelector('.quest-frame');
    if (!frame) return [];
    const { width, height } = frame.getBoundingClientRect();
    const stacked = screen.classList.contains('stacked');
    if (questFrameFits(width, height, stacked)) return [];
    return [{ kind: 'quest-frame-shape', path: '.quest-frame', text: `${Math.round(width)}x${Math.round(height)} stacked=${stacked}`, sizes: '' }];
  });
}

function overlayFrameFaults(page) {
  return page.evaluate(() => {
    const slack = 1;
    const out = [];
    const shown = (node) => node.getClientRects().length > 0;
    const leaves = (frame) => {
      const found = [...frame.querySelectorAll('.item-icon')].map((node) => ({ box: node.getBoundingClientRect(), text: 'icon' }));
      const walker = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        found.push({ box: range.getBoundingClientRect(), text: node.textContent.trim() });
      }
      return found;
    };
    for (const frame of document.querySelectorAll('#overlay .hud-frame')) {
      if (!shown(frame)) continue;
      const f = frame.getBoundingClientRect();
      for (const { box, text } of leaves(frame)) {
        const outside = box.left < f.left - slack || box.right > f.right + slack || box.top < f.top - slack || box.bottom > f.bottom + slack;
        if (outside) out.push({ kind: 'off-frame', path: `#overlay .${[...frame.classList].find((c) => c !== 'hud-frame' && c !== 'hud-tip-screen') ?? 'hud-frame'}`, text, sizes: `${Math.round(f.width)}x${Math.round(f.height)}` });
      }
    }
    return out;
  });
}

async function arcIconFaults(page) {
  const shown = await page.evaluate(() => [...document.querySelectorAll('#overlay .arc-icon')].filter((n) => n.getClientRects().length > 0).length);
  return shown > 0 ? [] : [{ kind: 'arc-icon-missing', path: '#overlay .arc-icon', text: '', sizes: '' }];
}

async function inspectFaults(page) {
  return [...await cardFaults(page), ...await arcIconFaults(page)];
}

async function probe(page, locale) {
  const found = await page.evaluate(async ({ locale, glyphs }) => {
    const { findLayoutFaults } = await import('/src/ui/dom.ts');
    const button = Object.assign(document.createElement('button'), { textContent: 'An overflowing probe label' });
    button.style.cssText = 'position:fixed;left:8px;top:300px;width:40px;white-space:nowrap;overflow:hidden;z-index:99999';
    const holder = document.createElement('div');
    holder.append(button);
    document.getElementById('ui').append(holder);
    const faults = findLayoutFaults(holder, { locale, allow: [], glyphs });
    holder.remove();
    return faults.some((f) => f.kind === 'clipped-text' && f.text === 'An overflowing probe label');
  }, { locale, glyphs: GLYPHS });
  if (!found) throw new Error(`The layout checker did not report the planted overflowing button (${locale})`);
}

async function boot(deviceScaleFactor = 1) {
  const { browser, software } = await launchChromium(chromium);
  const bootLimitMs = process.env.TEST_TIMEOUTS === 'off' ? 0 : software ? 240000 : 30000;
  const context = await browser.newContext({ viewport: { width: VIEWPORTS[0][0], height: VIEWPORTS[0][1] }, deviceScaleFactor });
  const page = await context.newPage();
  page.setDefaultTimeout(bootLimitMs);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(playUrl(`${url}/?seed=${SEED}`));
  await page.waitForFunction(() => window.__ROAM__?.state, null, { timeout: bootLimitMs });
  if (GALLERY) await page.waitForFunction(() => !document.getElementById('boot'));
  else await page.addStyleTag({ content: '#game { display: none !important }' });
  return { browser, page, errors };
}

async function inspectNpc(page, armed) {
  const npcId = await page.evaluate(async (armed) => {
    const g = window.__ROAM__;
    const { runCommand } = await import('/src/ui/console.ts');
    const { partDef } = await import('/src/data/parts.ts');
    const world = (await import('/src/sim/world.ts')).cloneWorld(runCommand(g.state, 'spawn gunwagon hostile').world);
    g.hud.tips.setOn(false);
    const npc = world.vehicles.filter((v) => v.brain).at(-1);
    world.player.ranks.perception = Math.max(world.player.ranks.perception, 1);
    if (!world.player.perks.includes('spotter')) world.player.perks.push('spotter');
    if (!armed) npc.items = npc.items.filter((it) => !(it.kind === 'part' && partDef(it.part.defId).kind === 'weapon'));
    g.apply(world);
    g.hovered = npc.id;
    g.refreshInfo();
    g.hitCard.show();
    return npc.id;
  }, armed);
  await page.waitForFunction((id) => window.__ROAM__.hud.portraitSettled(id), npcId, { timeout: 60000 });
}

async function inspectHauler(page) {
  const haulerId = await page.evaluate(async () => {
    const g = window.__ROAM__;
    const { chaosHighwayWorld } = await import('/src/sim/testkit.ts');
    const { haulerOf, playerVehicle } = await import('/src/sim/damage.ts');
    window.__layoutHauler ??= structuredClone(haulerOf(chaosHighwayWorld()));
    const hauler = structuredClone(window.__layoutHauler);
    const world = (await import('/src/sim/world.ts')).cloneWorld(g.state);
    const me = playerVehicle(world);
    hauler.id = 'layout-hauler';
    hauler.pos = { x: me.pos.x + 3, y: me.pos.y + 3 };
    hauler.heading = me.heading;
    hauler.brain = null;
    world.vehicles.push(hauler);
    g.apply(world);
    g.hud.tips.setOn(false);
    g.hovered = hauler.id;
    g.refreshInfo();
    return hauler.id;
  });
  await page.waitForFunction((id) => window.__ROAM__.hud.portraitSettled(id), haulerId, { timeout: 60000 });
}

const clearInspect = (page) => page.evaluate(() => {
  const g = window.__ROAM__;
  g.hovered = null;
  g.refreshInfo();
});

const INSPECT_VIEWPORTS = [...VIEWPORTS, COMPACT, TALL];

const openStartMenu = (page) => page.evaluate(async () => {
  for (const node of document.querySelectorAll('#ui > *')) {
    node.dataset.layoutDisplay = node.style.display;
    node.style.display = 'none';
  }
  const { chooseStart } = await import('/src/ui/save-screen.ts');
  const { SoundSettings } = await import('/src/ui/sound.ts');
  const sound = new SoundSettings({ setBusVolume: () => {}, setMuted: () => {} }, window.localStorage);
  const saves = [{ slot: 'slot2', run: null, savedAt: 900, turn: 120, mode: 'roaming' }, { slot: 'auto-run2', run: 'run2', savedAt: 500, turn: 40, mode: 'chaosHighway' }];
  void chooseStart(saves, { requestBoot: () => {}, reload: () => {} }, sound);
});

const openStartOptions = async (page) => {
  await openStartMenu(page);
  await page.locator('.start-menu .btn-l').last().click();
};

const openQuestInventory = async (page) => {
  await openQuestPage(page);
  await key(page, 'KeyI');
};

const openStartLoad = async (page) => {
  await openStartMenu(page);
  await page.locator('.start-menu .btn-l').nth(1).click();
  await page.evaluate(() => { document.querySelector('.start-menu .start-buttons').style.visibility = 'hidden'; });
};

const closeStartMenu = (page) => page.evaluate(() => {
  document.querySelector('#ui .save-panel')?.remove();
  document.querySelector('#ui .start-menu')?.remove();
  for (const node of document.querySelectorAll('#ui > [data-layout-display]')) {
    node.style.display = node.dataset.layoutDisplay;
    delete node.dataset.layoutDisplay;
  }
});

const openQuestPage = (page) => page.evaluate(async () => {
  const g = window.__ROAM__;
  const q = await import('/src/sim/quests.ts');
  const world = g.state;
  q.openQuest(world, q.QUESTS, 'intro_arrival', 'start');
  g.apply(world);
});

const closeQuestPage = (page) => page.evaluate(() => {
  const g = window.__ROAM__;
  const world = g.state;
  world.player.quests.session = null;
  world.player.quests.live = null;
  g.apply(world);
});

const SURVEY_CONTRACT_ID = 'layout-survey';

const openSurveyJournal = async (page) => {
  await page.evaluate(async (id) => {
    const g = window.__ROAM__;
    const { surveySites } = await import('/src/sim/survey.ts');
    const world = g.state;
    const sites = surveySites({ hash: world.mapHash, terrain: world.terrain }).filter((s) => s.type !== 'boats').slice(0, 3);
    const points = sites.map((s, i) => ({ site: s.id, found: i > 0, done: i > 1 }));
    world.player.contracts.push({ id, shop: 'bowl', kind: 'survey', points, reward: 30, deadline: 9000, window: 600, tier: 1 });
    g.apply(world);
  }, SURVEY_CONTRACT_ID);
  await key(page, 'KeyJ');
  await page.waitForFunction(() => [...document.querySelectorAll('#ui .survey-picture img')].every((img) => img.complete && img.naturalWidth > 0));
};

const closeSurveyJournal = async (page) => {
  await escape(page);
  await page.evaluate((id) => {
    const g = window.__ROAM__;
    const world = g.state;
    world.player.contracts = world.player.contracts.filter((c) => c.id !== id);
    g.apply(world);
  }, SURVEY_CONTRACT_ID);
};

const CLAIM_CONTRACT_ID = 'layout-claim';

const openClaimJournal = async (page) => {
  await page.evaluate(async (id) => {
    const g = window.__ROAM__;
    const { claimSpots, claimClue } = await import('/src/sim/claims.ts');
    const world = g.state;
    const held = claimSpots(world).map((stock) => ({ id, shop: 'bowl', kind: 'claim', stockId: stock.id, at: { ...stock.pos }, partId: 'layout-part', defId: 'mg', reward: 114, deadline: 9000, window: 9000, tier: 1, rivalAt: 9000, rival: null, leads: [] }));
    const rank = (c) => {
      const clue = claimClue(c);
      return (clue.territory ? 1 : 0) + (clue.where ? 1 : 0) + (clue.where?.tier === 'offset' ? 1 : 0);
    };
    const claim = held.sort((a, b) => rank(b) - rank(a))[0];
    claim.leads = [{ turn: world.turn, from: { x: claim.at.x + 40, y: claim.at.y + 30 }, driver: 'Jed Cobb' }, { turn: world.turn, from: { x: claim.at.x - 60, y: claim.at.y }, driver: 'Ada Cobb' }];
    world.player.contracts.push(claim);
    g.apply(world);
  }, CLAIM_CONTRACT_ID);
  await key(page, 'KeyJ');
};

const closeClaimJournal = async (page) => {
  await escape(page);
  await page.evaluate((id) => {
    const g = window.__ROAM__;
    const world = g.state;
    world.player.contracts = world.player.contracts.filter((c) => c.id !== id);
    g.apply(world);
  }, CLAIM_CONTRACT_ID);
};

const JOURNAL_VIEWPORTS = [...VIEWPORTS, COMPACT];

const keepWorld = (page) => page.evaluate(async () => {
  const { shopState } = await import('/src/sim/market.ts');
  const w = window.__ROAM__.state;
  const { contracts, notes, pastContracts, rumored } = w.player;
  window.__layoutKept = structuredClone({ contracts, notes, pastContracts, rumored, board: shopState(w, 'bowl').contracts });
});
const restoreWorld = (page) => page.evaluate(async () => {
  const { shopState } = await import('/src/sim/market.ts');
  const g = window.__ROAM__;
  const w = g.state;
  const { board, ...player } = structuredClone(window.__layoutKept);
  Object.assign(w.player, player);
  shopState(w, 'bowl').contracts = board;
  g.apply(w);
});

const HELD_CONTRACTS = () => {
  const turn = window.__ROAM__.state.turn;
  return [
    { id: 'lj-haul', shop: 'bowl', kind: 'haul', good: 'scrap', units: 3, to: 'nose', reward: 200, deadline: turn + 600, window: 600, rush: false, tier: 2 },
    { id: 'lj-order', shop: 'nose', kind: 'procure', good: 'water', units: 6, cratePay: 9, reward: 111, deadline: turn + 900, window: 900, tier: 1 },
    { id: 'lj-escort', shop: 'bowl', kind: 'escort', client: 'v-gone', to: 'nose', reward: 80, deadline: turn + 2000, window: 2000, tier: 1, threat: 2, span: 100, together: 40, seen: null, apart: 0, stuck: 0, holdUntil: null, ended: null },
  ];
};

const FILL_LONGEST = async (held) => {
  const g = window.__ROAM__;
  const world = g.state;
  const { surveySites, surveyWay } = await import('/src/sim/survey.ts');
  const { REGION } = await import('/src/data/region.ts');
  const sites = surveySites({ hash: world.mapHash, terrain: world.terrain }).filter((s) => s.type !== 'boats');
  const survey = (town, points) => ({ id: 'lj-survey', shop: town.id, kind: 'survey', points, reward: 30, deadline: world.turn + 9000, window: 600, tier: 1 });
  const wayLength = (contract) => (surveyWay(world, contract, contract.points[0]) ?? []).reduce((sum, step) => sum + (step.do === 'turn' ? 2 : 1), 0);
  const rank = (town) => sites.map((site) => ({ site, length: wayLength(survey(town, [{ site: site.id, found: false, done: false }])) })).sort((a, b) => b.length - a.length).slice(0, 3);
  const best = window.__layoutLongest ?? REGION.towns.map((town) => ({ town, ranked: rank(town) })).sort((a, b) => b.ranked[0].length - a.ranked[0].length)[0];
  window.__layoutLongest = best;
  world.player.contracts.push(survey(best.town, best.ranked.map((r, i) => ({ site: r.site.id, found: i === 1, done: false }))), ...held);
  g.apply(world);
};

const FILL_NOTES = async () => {
  const g = window.__ROAM__;
  const world = g.state;
  const { NOTE_IDS } = await import('/src/data/locals.ts');
  world.player.notes = NOTE_IDS.slice(0, 9).map((id, i) => ({ id, turn: 10 + i * 40 }));
  g.apply(world);
};

const FILL_PAST = (held) => {
  const g = window.__ROAM__;
  const world = g.state;
  const ends = ['done', 'failed', 'lapsed', 'released', 'late', 'done', 'failed', 'done'];
  const amount = (outcome, i) => (outcome === 'done' ? 120 + i : outcome === 'failed' ? -18 : 0);
  world.player.pastContracts = ends.map((outcome, i) => ({ contract: { ...held[i % held.length], id: `lj-past-${i}` }, outcome, turn: 50 + i * 30, amount: amount(outcome, i) }));
  g.apply(world);
};

const FILL_WRECKS = () => {
  const g = window.__ROAM__;
  const world = g.state;
  world.player.rumored = world.salvage.slice(0, 6).map((stock) => stock.id);
  g.apply(world);
};

const JOURNAL_FILLS = { longest: FILL_LONGEST, notes: FILL_NOTES, past: FILL_PAST, wrecks: FILL_WRECKS };

async function fillJournal(page, kind) {
  const fill = JOURNAL_FILLS[kind];
  if (fill) await page.evaluate(fill, await page.evaluate(HELD_CONTRACTS));
}

const openJournalWith = (kind) => async (page) => {
  await keepWorld(page);
  await fillJournal(page, kind);
  await key(page, 'KeyJ');
  await frames(page);
};

const closeJournalState = async (page) => {
  await escape(page);
  await restoreWorld(page);
};

const openJournalOverScene = async (page) => {
  await keepWorld(page);
  await fillJournal(page, 'longest');
  await openQuestPage(page);
  await key(page, 'KeyJ');
  await frames(page);
};

const closeJournalOverScene = async (page) => {
  await escape(page);
  await closeQuestPage(page);
  await restoreWorld(page);
};

const faultsOf = (kind) => (found) => found.map((text) => ({ kind, path: '', text, sizes: '' }));

const keycapFaults = (page, root, name) =>
  page.evaluate(([root, name]) => [...document.querySelectorAll(`${root} .key, ${root} kbd`)].filter((n) => n.getClientRects().length > 0).map((n) => `keycap ${n.textContent} on the ${name}`), [root, name]);

const cutFaults = (page, selectors) =>
  page.evaluate((selectors) => [...document.querySelectorAll(selectors.join(', '))].filter((n) => n.scrollHeight > n.clientHeight + 1).map((n) => `${n.className} is cut: ${n.scrollHeight} of ${n.clientHeight}`), selectors);

const JOURNAL = '#ui .journal-screen:not([style*="display: none"])';

const CALL_VIEWPORTS = [...VIEWPORTS, COMPACT];

const callFaults = async (page) => (await callFaultTexts(page)).map((text) => ({ kind: 'call-window', path: '', text, sizes: '' }));

const callFaultTexts = (page) =>
  page.evaluate(() => {
    const faults = [];
    const call = document.querySelector('#ui .dialogue');
    if (!call || call.style.display === 'none') return ['no call window'];
    const box = call.getBoundingClientRect();
    const desktop = innerWidth >= 1024 && innerHeight >= 600;
    const line = call.querySelector('.dialogue-line');
    const options = call.querySelector('.dialogue-options');
    if (desktop && !call.textContent.includes("⟦") && window.__ROAM__.state.player.call?.topic === 'tale' && line.scrollHeight > line.clientHeight + 1) faults.push(`call-line-scrolls: ${line.scrollHeight} of ${line.clientHeight}`);
    if (!call.textContent.includes("⟦") && options.scrollHeight > options.clientHeight + 1) faults.push(`call-replies-scroll: ${options.scrollHeight} of ${options.clientHeight}`);
    const roomy = innerHeight >= 700;
    if (roomy && box.bottom > innerHeight + 1) faults.push(`call-off-layer: ends at ${Math.round(box.bottom)} of ${innerHeight}`);
    const zones = '#ui .right-dock, #ui .contracts, #ui .hover, #ui .hud-tray, #ui .hud-plate, #ui .minimap';
    for (const other of roomy ? document.querySelectorAll(zones) : []) {
      const r = other.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || other.closest('.dialogue')) continue;
      const apart = r.right <= box.left + 1 || r.left >= box.right - 1 || r.bottom <= box.top + 1 || r.top >= box.bottom - 1;
      if (!apart) faults.push(`call-overlap: ${other.className} top ${Math.round(r.top)} window bottom ${Math.round(box.bottom)}`);
    }
    return faults;
  });

const journalWindowFaults = (page) =>
  page.evaluate((sel) => {
    const box = document.querySelector(sel).getBoundingClientRect();
    const outside = box.bottom > innerHeight + 1 || box.right > innerWidth + 1 || box.left < -1 || box.top < -1;
    return outside ? ['the journal is outside the window'] : [];
  }, JOURNAL);

const journalSideFaults = (page) =>
  page.evaluate((sel) => {
    const root = document.querySelector(sel);
    const cut = root.scrollHeight > root.clientHeight + 1;
    return root.classList.contains('journal-side') && cut ? [`the side journal is cut: ${root.scrollHeight} of ${root.clientHeight}`] : [];
  }, JOURNAL);

const journalTabFaults = (page) =>
  page.evaluate((sel) => {
    const body = document.querySelector(`${sel} .journal-body`);
    const tabs = document.querySelector(`${sel} .tabs`);
    if (!body || !tabs) return [];
    const before = tabs.getBoundingClientRect().top;
    body.scrollTop = body.scrollHeight;
    const moved = Math.abs(tabs.getBoundingClientRect().top - before) > 1;
    body.scrollTop = 0;
    return moved ? ['the tab row moves when the journal scrolls'] : [];
  }, JOURNAL);

const journalEntryFaults = (page) =>
  page.evaluate((sel) => {
    const body = document.querySelector(`${sel} .journal-body`);
    const open = body?.querySelector('.journal-place.open, .journal-note.open');
    if (!open) return [];
    const cut = (open.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom) * Number(body.scrollHeight <= body.clientHeight + 1);
    const side = body.closest('.journal-side') !== null && window.innerHeight >= 700;
    return side && cut > 1 ? [`the open entry is cut by ${Math.round(cut)}px inside the side journal and the body cannot scroll`] : [];
  }, JOURNAL);

const journalOverlapFaults = (page) =>
  page.evaluate((sel) => {
    const root = document.querySelector(sel);
    const box = root.getBoundingClientRect();
    const shown = (n) => n.style.visibility !== 'hidden' && n.getClientRects().length > 0;
    const across = (a, b) => Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
    const hit = [...document.querySelectorAll('#ui .dock-panel, #ui .log')].some((n) => shown(n) && across(n.getBoundingClientRect(), box));
    return root.classList.contains('journal-side') && hit ? ['the side journal overlaps a visible panel'] : [];
  }, JOURNAL);

async function journalFaults(page) {
  if (!(await page.evaluate((sel) => document.querySelector(sel) !== null, JOURNAL))) return faultsOf('journal')(['the journal is not open']);
  const checks = [journalWindowFaults(page), journalSideFaults(page), journalTabFaults(page), journalEntryFaults(page), keycapFaults(page, JOURNAL, 'journal'), journalOverlapFaults(page)];
  return faultsOf('journal')((await Promise.all(checks)).flat());
}

const BOARD_KINDS = async ({ offerKinds, heldCount }) => {
  const g = window.__ROAM__;
  const world = g.state;
  const { shopState } = await import('/src/sim/market.ts');
  const { surveySites } = await import('/src/sim/survey.ts');
  const { CONTRACTS } = await import('/src/data/market.ts');
  const sites = surveySites({ hash: world.mapHash, terrain: world.terrain }).filter((s) => s.type !== 'boats').slice(0, 3);
  const at = (id) => ({ id, shop: 'bowl', reward: 90, deadline: world.turn + 600, window: 600, tier: 1 });
  const offers = [
    { ...at('lb-haul'), kind: 'haul', good: 'scrap', units: 3, to: 'nose', rush: true },
    { ...at('lb-order'), kind: 'procure', good: 'water', units: 6, cratePay: 9 },
    { ...at('lb-claim'), kind: 'claim', stockId: 'armyTruck-1', at: { x: 100, y: 50 }, partId: 'p1', defId: 'mg', rivalAt: 9000, rival: null, leads: [] },
    { ...at('lb-search'), kind: 'search', target: 'v-x', driver: 'Jed Cobb', template: 'trader', lead: { at: { x: 1, y: 1 }, turn: 0 }, delivered: false },
    { ...at('lb-escort'), kind: 'escort', client: 'v-gone', to: 'nose', threat: 2, span: 100, together: 40, seen: null, apart: 0, stuck: 0, holdUntil: null, ended: null },
    { ...at('lb-survey'), kind: 'survey', points: sites.map((s) => ({ site: s.id, found: false, done: false })) },
  ];
  shopState(world, 'bowl').contracts = offerKinds.map((kind) => offers.find((o) => o.kind === kind));
  const held = (i, c) => ({ ...c, id: `lb-held-${i}`, deadline: world.turn + 300, ...(c.kind === 'escort' ? { ended: 'released' } : {}) });
  const heldKinds = ['haul', 'escort', 'claim'].slice(0, Math.min(heldCount, CONTRACTS.maxActive));
  world.player.contracts = heldKinds.map((kind, i) => held(i, offers.find((o) => o.kind === kind)));
  g.apply(world);
};

const openBoardKinds = (spec) => async (page) => {
  await keepWorld(page);
  await page.evaluate(BOARD_KINDS, spec);
  await openTown(page, 'contracts');
  await frames(page);
};

const closeBoardKinds = async (page) => {
  await closeTown(page);
  await restoreWorld(page);
};

const BOARD = '.town-page .board';

const boardPageFaults = (page) =>
  page.evaluate((sel) => {
    const scroller = document.querySelector(sel).closest('.ink-scroll');
    return scroller && scroller.scrollHeight > scroller.clientHeight + 1 ? [`the board page scrolls: ${scroller.scrollHeight} of ${scroller.clientHeight}`] : [];
  }, BOARD);

const boardAcceptFaults = (page) =>
  page.evaluate((sel) => {
    const board = document.querySelector(sel);
    const offers = board.querySelectorAll('.board-offers .job').length;
    const accepts = board.querySelectorAll('.board-offers .job button').length;
    return offers === accepts ? [] : [`${offers} offers but ${accepts} Accept buttons`];
  }, BOARD);

async function boardFaults(page) {
  if (!(await page.evaluate((sel) => document.querySelector(sel) !== null, BOARD))) return faultsOf('board')(['the board is not open']);
  const checks = [boardPageFaults(page), cutFaults(page, [`${BOARD} .board-offers`, `${BOARD} .board-held`, `${BOARD} .jobs`]), keycapFaults(page, BOARD, 'board'), boardAcceptFaults(page)];
  return faultsOf('board')((await Promise.all(checks)).flat());
}

const inspectNine = async (page) => {
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const { runCommand } = await import('/src/ui/console.ts');
    const { makePart } = await import('/src/sim/factory.ts');
    const { mountPart } = await import('/src/sim/inventory.ts');
    const world = (await import('/src/sim/world.ts')).cloneWorld(runCommand(g.state, 'spawn gunwagon hostile').world);
    g.hud.tips.setOn(false);
    const npc = world.vehicles.filter((v) => v.brain).at(-1);
    world.player.ranks.perception = Math.max(world.player.ranks.perception, 1);
    if (!world.player.perks.includes('spotter')) world.player.perks.push('spotter');
    const ids = ['mg', 'shotgun', 'harpoon', 'mg', 'mg', 'shotgun', 'mg', 'mg', 'shotgun'];
    for (const def of ids) mountPart(world, npc, makePart(world, def, 0));
    g.apply(world);
    g.hovered = npc.id;
    g.refreshInfo();
    g.hitCard.show();
    window.__layoutNpc = npc.id;
  });
  await page.waitForFunction(() => window.__ROAM__.hud.portraitSettled(window.__layoutNpc), null, { timeout: 60000 });
};

const armTruck = async (page) => {
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const { runCommand } = await import('/src/ui/console.ts');
    const { makePart } = await import('/src/sim/factory.ts');
    const { mountPart } = await import('/src/sim/inventory.ts');
    const { mountedParts } = await import('/src/sim/grid.ts');
    const { playerVehicle } = await import('/src/sim/damage.ts');
    const { partDef } = await import('/src/data/parts.ts');
    window.__layoutWorld = structuredClone(g.state);
    window.__layoutBaseDrive = document.querySelector('#ui .hud-drive').getBoundingClientRect().height;
    const before = new Set(g.state.vehicles.map((v) => v.id));
    const world = structuredClone(runCommand(g.state, 'spawn gunwagon').world);
    const donor = world.vehicles.find((v) => !before.has(v.id));
    const me = playerVehicle(world);
    me.chassisId = donor.chassisId;
    me.items = structuredClone(donor.items.filter((it) => it.kind === 'part' && ['core', 'engine'].includes(partDef(it.part.defId).kind)));
    world.vehicles = world.vehicles.filter((v) => v !== donor);
    if (!mountPart(world, me, makePart(world, 'claymoreRam', 0))) throw new Error(`no room for the claymore ram on ${me.chassisId}`);
    const guns = () => mountedParts(me).filter((p) => partDef(p.defId).kind === 'weapon').length;
    while (guns() < 7) if (!mountPart(world, me, makePart(world, 'mg', 0))) throw new Error(`only ${guns()} guns fit on ${me.chassisId}`);
    g.apply(world);
  });
};

const utilityTruck = async (page) => {
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const { runCommand } = await import('/src/ui/console.ts');
    const { makePart } = await import('/src/sim/factory.ts');
    const { mountPart } = await import('/src/sim/inventory.ts');
    const { mountedParts } = await import('/src/sim/grid.ts');
    const { playerVehicle } = await import('/src/sim/damage.ts');
    const { partDef } = await import('/src/data/parts.ts');
    window.__layoutWorld = structuredClone(g.state);
    const before = new Set(g.state.vehicles.map((v) => v.id));
    const world = structuredClone(runCommand(g.state, 'spawn gunwagon').world);
    const donor = world.vehicles.find((v) => !before.has(v.id));
    const me = playerVehicle(world);
    me.chassisId = donor.chassisId;
    me.items = structuredClone(donor.items.filter((it) => it.kind === 'part' && ['core', 'engine'].includes(partDef(it.part.defId).kind)));
    world.vehicles = world.vehicles.filter((v) => v !== donor);
    const mount = (defId) => {
      const part = makePart(world, defId, 0);
      if (!mountPart(world, me, part)) throw new Error(`no room for ${defId} on ${me.chassisId}`);
      return part;
    };
    mount('sprout');
    const set = mount('caltrops');
    const cooling = mount('smokeMortar');
    const broken = mount('oilSpiller');
    const part = (p) => mountedParts(me).find((m) => m.id === p.id);
    me.utilityOrders[set.id] = { kind: 'self' };
    part(cooling).charge = { reload: 3 };
    part(broken).hp = 0;
    g.apply(world);
  });
};

const utilityLampFaults = (page) =>
  page.evaluate(() => {
    const seen = [...document.querySelectorAll('#ui .utility-slot-key')].map((slot) => {
      const piece = slot.querySelector('.kit-lamp-piece');
      return { state: slot.dataset.state, lamp: piece.dataset.lamp, paint: getComputedStyle(piece.querySelector('.lamp-glow')).backgroundImage };
    });
    const expected = { ready: 'green', set: 'amber', recharging: 'red', blocked: 'off' };
    const faults = [];
    for (const [state, lamp] of Object.entries(expected)) {
      const slot = seen.find((s) => s.state === state);
      if (!slot) faults.push(`no utility slot is ${state}`);
      else if (slot.lamp !== lamp) faults.push(`a ${state} slot has a ${slot.lamp} lamp, not ${lamp}`);
      else if ((lamp === 'off') !== (slot.paint === 'none')) faults.push(`a ${state} slot paints ${slot.paint} for its ${lamp} lamp`);
    }
    return faults;
  });

const bottomLeftFaults = (page) =>
  page.evaluate(() => {
    const faults = [];
    const box = (sel) => document.querySelector(sel)?.getBoundingClientRect();
    const drive = box('#ui .hud-drive');
    const weapons = box('#ui .hud-weapons');
    const radio = box('#ui .hud-radio');
    const base = window.__layoutBaseDrive;
    if (Math.abs(drive.height - base) > 1) faults.push(`the drive panel is ${drive.height.toFixed(0)} px tall with an armed truck and ${base.toFixed(0)} px with the default one`);
    for (const [name, panel] of [['weapons', weapons], ['radio', radio]]) {
      if (Math.abs(panel.bottom - drive.bottom) > 1) faults.push(`the ${name} panel ends ${(drive.bottom - panel.bottom).toFixed(0)} px off the drive panel's bottom`);
    }
    if (document.querySelectorAll('#ui .hud-weapons .utility-slot-key').length === 0) faults.push('the weapons panel has no utility key');
    const stack = box('#ui .truck-stack');
    if (stack && stack.height > 0 && stack.bottom > Math.min(drive.top, weapons.top) + 1) faults.push('the truck diagram overlaps the bottom panels');
    return faults;
  });

const CARD = '#ui .info';

const cardPlaceFaults = (page) =>
  page.evaluate((sel) => {
    const card = document.querySelector(sel).getBoundingClientRect();
    const log = document.querySelector('#ui .log');
    const logShown = log !== null && log.style.visibility !== 'hidden' && log.getClientRects().length > 0;
    return [...(card.bottom > innerHeight + 1 ? ['the card runs below the window'] : []), ...(logShown && log.getBoundingClientRect().top < card.bottom ? ['the card overlaps the log'] : [])];
  }, CARD);

const cardCutFaults = (page) => (page.viewportSize().height >= 720 ? cutFaults(page, ['.info-body', '.info-content', '.info-draw', '.info-actions'].map((part) => `${CARD} ${part}`)) : []);

const cardShapeFaults = (page) =>
  page.evaluate((sel) => {
    const card = document.querySelector(sel);
    const rect = (part) => card.querySelector(part)?.getBoundingClientRect();
    const draw = rect('.info-draw');
    const content = rect('.info-content');
    const listsBox = rect('.hitcard');
    const narrow = () => draw.width < content.width - 1;
    const below = () => listsBox && listsBox.height > 0 && draw.bottom > listsBox.top + 1;
    const rules = [
      [narrow, 'the drawing is narrower than the card'],
      [below, 'the drawing is not above the lists'],
    ];
    if (!draw || !content) return [];
    return rules.filter(([broken]) => broken()).map(([, message]) => message);
  }, CARD);

async function cardSizeFaults(page) {
  return page.evaluate(() => {
    const card = document.querySelector('#ui .info');
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;height:min(var(--hud-info-h), calc(var(--layer-h) - 2 * var(--hud-inset)))';
    document.getElementById('ui').append(probe);
    const cap = parseFloat(getComputedStyle(card).maxHeight);
    const fixed = Number.isFinite(cap) ? Math.min(probe.offsetHeight, cap) : probe.offsetHeight;
    probe.remove();
    const height = card.offsetHeight;
    return Math.abs(height - fixed) > 1 ? [`the card is ${height} px tall, not its fixed ${fixed.toFixed(0)} px`] : [];
  });
}

async function openPartTip(page, downs = [0.9, 0.85, 0.8, 0.75, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1], acrosses = [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9, 0.04, 0.96]) {
  const box = await page.evaluate(() => {
    const hit = document.querySelector('#ui .info .condition-hit');
    if (!hit) return null;
    const b = hit.getBoundingClientRect();
    const screen = hit.closest('.info-draw')?.getBoundingClientRect() ?? b;
    const left = Math.max(b.left, screen.left);
    const top = Math.max(b.top, screen.top);
    return { left, top, width: Math.min(b.right, screen.right) - left, height: Math.min(b.bottom, screen.bottom) - top };
  });
  if (!box) return false;
  for (const down of downs) {
    for (const across of acrosses) {
      const x = box.left + box.width * across;
      const y = box.top + box.height * down;
      await page.mouse.move(x - 2, y);
      await page.mouse.move(x, y);
      const open = await page.evaluate(() => document.querySelector('#ui .info .condition-tip')?.style.display === '');
      if (open) return true;
    }
  }
  return false;
}

async function tipFaults(page) {
  const hasDrawing = await page.evaluate(() => document.querySelector('#ui .info .condition-hit') !== null);
  if (!hasDrawing) return [];
  if (!(await openPartTip(page))) return ['the part tip never opens over the truck drawing'];
  return page.evaluate(() => {
    const body = document.querySelector('#ui .info .condition-tip-body');
    const ui = getComputedStyle(document.getElementById('ui'));
    const dense = parseFloat(getComputedStyle(body).fontSize) * (body.currentCSSZoom ?? 1);
    const want = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--text-dense')) * (parseFloat(ui.getPropertyValue('--ui-scale')) || 1);
    return dense < want - 0.5 ? [`the part tip is shrunk: ${dense.toFixed(1)} px of ${want.toFixed(1)}`] : [];
  });
}

async function dragDrawing(page, dx, dy) {
  const box = await page.evaluate(() => {
    const b = document.querySelector('#ui .info .info-draw').getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, h: b.height, w: b.width };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + dx * box.w, box.y + dy * box.h, { steps: 4 });
  await page.mouse.up();
}

async function openPartTipAfterPanning(page) {
  if (await openPartTip(page)) return true;
  for (let i = 0; i < 24; i++) await dragDrawing(page, 0, 0.45);
  for (let i = 0; i < 60; i++) {
    await dragDrawing(page, 0, -0.8);
    if (await openPartTip(page, [0.9, 0.7, 0.5, 0.3, 0.1], [0.5, 0.2, 0.8])) return true;
  }
  return false;
}

const ZOOM_KEYS = '#ui .info .info-zoom button';

const cardBoxes = (page) =>
  page.evaluate(() => {
    const rect = (sel) => {
      const b = document.querySelector(sel)?.getBoundingClientRect();
      return b ? [b.left, b.top, b.width, b.height].map(Math.round) : null;
    };
    return { card: rect('#ui .info'), draw: rect('#ui .info .info-draw') };
  });

const pressZoom = (page, index, times) =>
  page.evaluate(([sel, index, times]) => {
    const key = document.querySelectorAll(sel)[index];
    for (let i = 0; i < times && key.getAttribute('aria-disabled') !== 'true'; i++) key.click();
  }, [ZOOM_KEYS, index, times]);

async function cardZoomFaults(page) {
  const keyCount = await page.evaluate((sel) => document.querySelectorAll(sel).length, ZOOM_KEYS);
  if (keyCount !== 2) return ['the card has no zoom keys'];
  const before = await cardBoxes(page);
  const faults = await page.evaluate(() => {
    const out = [];
    const group = document.querySelector('#ui .info .info-zoom').getBoundingClientRect();
    const draw = document.querySelector('#ui .info .info-draw');
    const screen = draw.getBoundingClientRect();
    const style = getComputedStyle(draw);
    const rightEdge = screen.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
    const bottomEdge = screen.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom);
    if (document.querySelector('#ui .info .hud-panel-head .info-zoom')) out.push('a zoom key sits in the card head row');
    if (group.left < screen.left || group.top < screen.top || group.right > screen.right || group.bottom > screen.bottom || Math.abs(group.right - rightEdge) > 1 || Math.abs(group.bottom - bottomEdge) > 1) out.push("the zoom keys leave the picture screen's bottom right corner");
    const truck = document.querySelector('#ui .info .condition-stage').getBoundingClientRect();
    if (group.left < truck.right && group.right > truck.left && group.top < truck.bottom && group.bottom > truck.top) out.push('the zoom keys cover the truck at the fit');
    return out;
  });
  await pressZoom(page, 1, 8);
  const stage = () => page.evaluate(() => document.querySelector('#ui .info .condition-stage').style.translate);
  const held = await stage();
  const key = await page.evaluate((sel) => { const b = document.querySelectorAll(sel)[1].getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, ZOOM_KEYS);
  await page.mouse.move(key[0], key[1]);
  await page.mouse.down();
  await page.mouse.move(key[0] - 30, key[1] - 30, { steps: 4 });
  await page.mouse.up();
  if ((await stage()) !== held) faults.push('a press and drag on a zoom key panned the drawing');
  const after = await cardBoxes(page);
  if (JSON.stringify(after) !== JSON.stringify(before)) faults.push('the card or its picture screen changed size when the drawing zoomed');
  faults.push(
    ...(await page.evaluate((sel) => {
      const out = [];
      const reachable = (node, name) => {
        const b = node.getBoundingClientRect();
        const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        if (b.right > innerWidth + 1 || b.bottom > innerHeight + 1 || b.left < -1 || b.top < -1) out.push(`${name} is off the window at the closest view`);
        else if (!at || !node.contains(at)) out.push(`${name} is covered at the closest view`);
      };
      for (const node of document.querySelectorAll('#ui .info .info-actions button')) reachable(node, `the ${node.textContent.trim() || 'card'} key`);
      for (const node of document.querySelectorAll(sel)) reachable(node, 'a zoom key');
      return out;
    }, ZOOM_KEYS)),
  );
  if (!(await openPartTipAfterPanning(page))) faults.push('the part tip never opens over the magnified drawing');
  else {
    const outside = await page.evaluate(() => {
      const tip = document.querySelector('#ui .info .condition-tip-body').getBoundingClientRect();
      const draw = document.querySelector('#ui .info .info-draw').getBoundingClientRect();
      return tip.left < draw.left - 1 || tip.right > draw.right + 1 || tip.top < draw.top - 1 || tip.bottom > draw.bottom + 1;
    });
    if (outside) faults.push('the part tip leaves the picture screen at the closest view');
  }
  await pressZoom(page, 0, 8);
  await page.keyboard.press('Shift');
  return faults;
}

async function cardFaults(page) {
  const shown = await page.evaluate((sel) => document.querySelector(sel)?.style.display !== 'none' && document.querySelector(sel) !== null, CARD);
  if (!shown) return faultsOf('enemy-card')(['the enemy card is not shown']);
  const checks = [cardPlaceFaults(page), cardCutFaults(page), cardShapeFaults(page), keycapFaults(page, CARD, 'card'), cardSizeFaults(page), tipFaults(page)];
  const found = (await Promise.all(checks)).flat();
  return faultsOf('enemy-card')([...found, ...(await cardZoomFaults(page))]);
}

const NAV_STEPS = [
  { name: 'front', go: [] },
  { name: 'garage-buy', go: ['garage'], tab: ['data-garage-tab', 'buyParts'] },
  { name: 'garage-sell', go: ['garage'], tab: ['data-garage-tab', 'sellParts'] },
  { name: 'garage-paint', go: ['garage'], tab: ['data-garage-tab', 'paint'] },
  { name: 'market', go: ['market'] },
  { name: 'board', go: ['board'] },
  { name: 'people', go: ['people'] },
  { name: 'maps', go: ['maps'] },
];

async function openTownClear(page) {
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const c = await import('/src/sim/cheats.ts');
    const { setWorldVar } = await import('/src/sim/quests.ts');
    const { TOWN_SCENES } = await import('/src/data/quests.ts');
    g.screens.town.close();
    const world = g.state;
    world.player.quests.session = null;
    world.player.quests.live = null;
    for (const scene of TOWN_SCENES) setWorldVar(world, scene.gate, true);
    g.apply(c.teleport(world, c.placeSpot(world, 'bowl')));
    g.screens.town.open();
  });
  await frames(page);
}

function townMarks(page, withError) {
  return page.evaluate((withError) => {
    const box = (node) => {
      const r = node.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, bottom: r.bottom };
    };
    const root = document.querySelector('.town-page');
    const exit = root.querySelector('.ink-foot [data-town-go]');
    const marks = {
      exit: exit ? box(exit) : null,
      band: box(root.querySelector('.ink-band')),
      heading: box(root.querySelector('.ink-head .quest-place')),
      page: box(root),
    };
    const ui = document.querySelector('#ui');
    const grows = !ui.classList.contains('narrow');
    const choices = root.querySelector('.ink-choices'), shownBefore = (node) => (node ? [...node.parentElement.children].slice(0, [...node.parentElement.children].indexOf(node)).filter((n) => n.getBoundingClientRect().height > 0).pop() : null);
    const above = shownBefore(choices);
    const spare = above ? choices.getBoundingClientRect().top - above.getBoundingClientRect().bottom : 0;
    return { ...marks, grows, spare, withError };
  }, withError);
}

const FRONT_GAP = 24;
const sameWithin = (a, b) => Math.abs(a - b) <= 1;
const rounded = (n) => Math.round(n);

function moved(label, keys, first, now) {
  return keys.filter((k) => !sameWithin(first[k], now[k])).map((k) => `${label}.${k} ${rounded(first[k])} -> ${rounded(now[k])}`);
}

function exitOutside(now) {
  const { exit, page } = now;
  const inside = exit.y >= page.y - 1 && exit.bottom <= page.bottom + 1 && exit.x >= page.x - 1;
  return inside ? [] : [`exit outside the page (${rounded(exit.bottom)} of ${rounded(page.bottom)})`];
}

function navDiffs(front, section, now) {
  if (!now.exit) return ['no way out in the foot'];
  const same = now.front && now.grows ? [] : [
    ...moved('band', ['h'], section.band, now.band),
    ...moved('heading', ['x', 'y'], section.heading, now.heading),
  ];
  return [...exitOutside(now), ...moved('exit', ['x', 'bottom', 'h'], front.exit, now.exit), ...same];
}

function frontBandFaults(front, section) {
  if (!front.grows) return [];
  const faults = [];
  if (front.band.h < section.band.h - 1) faults.push(`band.h ${rounded(front.band.h)} under section ${rounded(section.band.h)}`);
  if (front.spare > FRONT_GAP) faults.push(`spare ${rounded(front.spare)} above the choices`);
  return faults;
}

const clickIn = (page, step) => page.evaluate(({ go, tab }) => {
  const root = document.querySelector('.town-page');
  const goTo = (id) => root.querySelector(`[data-town-go="${id}"]`)?.click();
  goTo('back');
  for (const id of go) goTo(id);
  if (tab) root.querySelector(`[${tab[0]}="${tab[1]}"]`)?.click();
}, step);

async function townNavFaults(page) {
  const faults = [];
  const note = (path, text, kind = 'nav-moved') => faults.push({ kind, path, text, sizes: '' });
  await openTownClear(page);
  let front = null;
  let section = null;
  for (const step of NAV_STEPS) {
    await clickIn(page, step);
    await frames(page);
    const isFront = step.name === 'front';
    const marks = { ...(await townMarks(page, false)), front: isFront };
    await page.screenshot({ path: `tmp/layout/nav-${step.name}-${page.viewportSize().width}x${page.viewportSize().height}.png` });
    if (isFront) front = marks;
    if (!isFront || !marks.grows) section ??= marks;
    for (const d of navDiffs(front, section ?? marks, marks)) note(step.name, d);
  }
  for (const d of frontBandFaults(front, section)) note('front', d, 'front-band');
  await clickIn(page, NAV_STEPS[0]);
  await frames(page);
  await page.evaluate(async () => {
    const town = window.__ROAM__.screens.town;
    const { t } = await import('/src/text/msg.ts');
    town.error = t('town.reason.onCall');
    town.render();
  });
  await frames(page);
  const errored = { ...(await townMarks(page, true)), front: true };
  for (const d of navDiffs(front, section, errored)) note('status-line', d);
  await openTownClear(page);
  return faults;
}

async function nestedScrollFaults(page) {
  const found = await page.evaluate(() => {
    const scrolls = (n) => /auto|scroll/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1;
    const name = (n) => `${n.tagName.toLowerCase()}.${String(n.className).split(' ')[0]}`;
    const root = document.querySelector('.town-page, .modal:not([style*="display: none"])');
    if (!root || innerWidth < 1000) return [];
    const faults = [...root.querySelectorAll('*')].filter(scrolls).filter((n) => {
      for (let p = n.parentElement; p && p !== document.body; p = p.parentElement) if (scrolls(p)) return true;
      return false;
    }).map((n) => `${name(n)} scrolls inside another scroll area`);
    for (const shop of root.querySelectorAll('.town-shop')) if (!shop.querySelector(':scope > .shop-body')) faults.push('a shop column has no .shop-body');
    for (const n of root.querySelectorAll('*')) if (scrolls(n) && !n.matches('.shop-body, .truck-body') && !n.closest('.shop-body, .truck-body')) faults.push(`${name(n)} scrolls and is not a column body`);
    const page = root.querySelector('.ink-scroll');
    if (page && scrolls(page)) faults.push('the town page scrolls as a whole');
    const body = root.querySelector('.shop-body');
    const tabs = root.querySelector('.town-band > .tabs');
    if (body && tabs) {
      const before = tabs.getBoundingClientRect().top;
      body.scrollTop = body.scrollHeight;
      if (Math.abs(tabs.getBoundingClientRect().top - before) > 1) faults.push('the tab row moves when the list scrolls');
      body.scrollTop = 0;
    }
    return faults;
  });
  return found.map((text) => ({ kind: 'nested-scroll', path: '', text, sizes: '' }));
}

function goodsRowFaults(page) {
  return page.evaluate(() => {
    if (innerWidth < 1000) return [];
    const rows = [...document.querySelectorAll('.town-page .good-row')];
    const wide = rows.filter((row) => row.scrollWidth > row.clientWidth + 1);
    return wide.length ? [{ kind: 'goods-row', path: '', text: `${wide.length} goods rows are wider than their column`, sizes: '' }] : [];
  });
}

async function bandFaults(page) {
  const found = await page.evaluate(() => {
    const root = document.querySelector('.town-page, .modal:not([style*="display: none"])');
    if (!root || innerWidth < 1000) return [];
    const probe = document.createElement('div');
    document.body.append(probe);
    const step = (token) => {
      probe.style.cssText = `position:absolute;visibility:hidden;height:var(${token})`;
      return probe.getBoundingClientRect().height;
    };
    const tight = step('--space-2'), wide = step('--space-4');
    probe.remove();
    const faults = [];
    const rows = (band) => [...band.children].filter((n) => n.getBoundingClientRect().height > 0);
    for (const split of root.querySelectorAll('.town-split.banded')) {
      for (const band of split.querySelectorAll('.town-band')) {
        const top = band.getBoundingClientRect().top;
        const [first] = rows(band);
        const seated = first && first.classList.contains('inv-keys');
        const off = !first ? 0 : seated ? band.getBoundingClientRect().bottom - first.getBoundingClientRect().bottom : first.getBoundingClientRect().top - top;
        if (off > 1) faults.push(`${first.className} ${seated ? 'ends' : 'starts'} ${Math.round(off)} px ${seated ? 'above its band bottom' : 'below its band top'}`);
      }
      const shopBand = split.querySelector('.town-shop > .town-band');
      const body = split.querySelector('.shop-body');
      if (shopBand && body) {
        const last = rows(shopBand).pop();
        const gap = last ? body.getBoundingClientRect().top - last.getBoundingClientRect().bottom : 0;
        if (gap > wide + 1) faults.push(`${Math.round(gap)} px of bare metal between the band rows and the shop screen, more than ${Math.round(wide)}`);
        const [tabs, filters] = rows(shopBand);
        if (tabs && filters) {
          const between = filters.getBoundingClientRect().top - tabs.getBoundingClientRect().bottom;
          if (between > tight + 1) faults.push(`${Math.round(between)} px between the tab row and the filter row, more than ${Math.round(tight)}`);
        }
      }
    }
    return faults;
  });
  return found.map((text) => ({ kind: 'band-gap', path: '', text, sizes: '' }));
}

async function shopFaults(page) {
  return [...await nestedScrollFaults(page), ...await bandFaults(page)];
}

async function marketFaults(page) {
  return [...await nestedScrollFaults(page), ...await bandFaults(page), ...await goodsRowFaults(page)];
}

const openGarageStorage = (page) => storeParts(page, false);
const openGarageStorageFiltered = (page) => storeParts(page, true);

async function storeParts(page, filtered) {
  await page.evaluate(async (filtered) => {
    const { makePart } = await import('/src/sim/factory.ts');
    const g = window.__ROAM__;
    window.__layoutWorld = (await import('/src/sim/world.ts')).cloneWorld(g.state);
    const world = (await import('/src/sim/world.ts')).cloneWorld(g.state);
    const { PARTS } = await import('/src/data/parts.ts');
    const ids = (Array.isArray(PARTS) ? PARTS : Object.values(PARTS)).map((part) => part.id).slice(0, 8);
    const repeats = ['scrapPanels', 'scrapPanels', 'mg', 'stockEngine', 'scrapPanels', 'scanner'];
    for (const id of filtered ? [...ids, ...repeats] : ids) world.player.storage.push(makePart(world, id, 0));
    g.apply(world);
  }, filtered);
  await openTown(page, 'trucks');
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const chip = document.querySelector('.inv-storage .inv-chip');
    chip?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 1, clientY: 1 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 1, clientY: 1 }));
  });
  await page.waitForTimeout(300);
  if (filtered) {
    await page.evaluate(() => document.querySelectorAll('.town-band > .inv-storage-keys button')[3]?.click());
    await page.waitForTimeout(300);
  }
}

async function closeGarageStorage(page) {
  await closeTown(page);
  await page.evaluate(() => window.__ROAM__.apply(window.__layoutWorld));
}

async function hostedColumnFaults(page) {
  const found = await page.evaluate(() => {
    if (innerWidth < 1000) return [];
    const name = (n) => `${n.tagName.toLowerCase()}.${String(n.className).split(' ')[0]}`;
    const faults = [];
    const costs = document.querySelector('.truck-body .inv-side > .inv-costs');
    const keys = document.querySelector('.town-band > .inv-keys .action-rows');
    if (costs && costs.children.length > 0 && keys) {
      const c = costs.getBoundingClientRect();
      const k = keys.getBoundingClientRect();
      if (c.top - k.bottom > 40 || c.top < k.bottom - 1 || c.left < k.left - 1 || c.left > k.right) faults.push('action costs are not right under the keys');
    }
    for (const box of document.querySelectorAll('.truck-body :is(.inv-side, .inv-store) > *')) {
      if (box.scrollHeight > box.clientHeight + 1) faults.push(`${name(box)} is shorter than its content`);
      const bottom = box.getBoundingClientRect().bottom;
      for (const row of box.querySelectorAll('.inv-chip, .inv-details, .inv-costs, .action-rows')) if (row.getBoundingClientRect().bottom > bottom + 1) faults.push(`${name(row)} draws below ${name(box)}`);
    }
    const row = document.querySelector('.town-band > .inv-storage-keys .tabs');
    const side = document.querySelector('.truck-body .inv-side');
    if (row && side) {
      const r = row.getBoundingClientRect();
      const s = side.getBoundingClientRect();
      if (r.left < s.left - 1 || r.right > s.right + 1) faults.push('storage filter keys do not sit over the side screen');
      for (const b of row.querySelectorAll('button')) if (b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().top > r.top + r.height / 2) faults.push('a storage filter key clips or wraps');
    }
    return faults;
  });
  const nested = [...await nestedScrollFaults(page), ...await storeScreenFaults(page)];
  return [...found.map((text) => ({ kind: 'hosted-column', path: '', text, sizes: '' })), ...nested];
}

const BENCH_AUDIT = () => {
  const frame = document.querySelector('.inventory-screen');
  const m = frame.getBoundingClientRect();
  const all = (sel) => [...frame.querySelectorAll(sel)];
  const middle = (node) => { const r = node.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
  const scrolls = (n) => ['auto', 'scroll'].includes(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1;
  const widths = (rows) => new Set([...rows.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().width))).size;
  const tops = [...all('.well:not(.inv-target-screen)').map((n) => n.getBoundingClientRect().top), ...all('.inv-middle > .inv-truck').map((n) => n.getBoundingClientRect().top + parseFloat(getComputedStyle(n, '::before').top))].map(Math.round);
  const costs = frame.querySelector('.inv-costs');
  const keys = frame.querySelector('.inv-foot .inv-keys:not(.loot) .action-rows');
  const apart = (c, k) => c.top > k.bottom || k.top - c.bottom > 40 || c.left < k.left - 1 || c.left > k.right;
  const title = frame.querySelector('.inv-title');
  const close = frame.querySelector('.close');
  return [
    m.bottom > innerHeight + 1 || m.right > innerWidth + 1 || m.left < -1 ? ['frame outside the window'] : [],
    all('.inv-side-column, .inv-middle, .well, .inv-details > .stat-grid').concat(frame).filter(scrolls).map((n) => `scroll in ${n.className}`),
    all('.well > *, .inv-grid').filter((n) => n.getBoundingClientRect().bottom > m.bottom + 1).map((n) => `cut off ${n.className}`),
    Math.abs(middle(title) - middle(close)) > 2 ? ['Close is off the title row'] : [],
    costs && keys && costs.children.length > 0 && apart(costs.getBoundingClientRect(), keys.getBoundingClientRect()) ? ['action costs are not right over the keys'] : [],
    Math.max(...tops) - Math.min(...tops) > 1 ? [`column tops ${tops}`] : [],
    all('.inv-inspection .action-rows').filter((rows) => widths(rows) > 1).map(() => 'action buttons differ in width'),
    all('button, b, .stat-val, .stat-name').filter((n) => n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0).map((n) => `clipped ${n.textContent.slice(0, 24)}`),
  ].flat();
};

async function benchFaultsOn(page, where) {
  const found = [];
  const ids = await page.evaluate(() => [...new Set([...document.querySelectorAll('.inv-grid [data-item-id]')].map((n) => n.dataset.itemId))]);
  for (const id of [null, ...ids]) {
    if (id) await page.evaluate((i) => document.querySelector(`.inv-grid [data-item-id="${i}"]`)?.click(), id);
    for (const text of await page.evaluate(BENCH_AUDIT)) found.push(`${where} ${id ?? 'nothing picked'}: ${text}`);
  }
  return found;
}

async function inventoryBenchFaults(page) {
  await page.evaluate(() => { window.__layoutWorld = window.__ROAM__.state; });
  const found = await benchFaultsOn(page, 'start truck');
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const cheats = await import('/src/sim/cheats.ts');
    let w = g.state;
    const chassis = (x) => x.vehicles.find((v) => v.id === x.player.vehicleId).chassisId;
    for (let i = 0; i < 2000 && chassis(w) !== 'sorokonoga'; i++) w = cheats.randomKit(w, 3);
    if (chassis(w) !== 'sorokonoga') throw new Error('No sorokonoga kit in 2000 rolls');
    g.apply(w);
  });
  await frames(page);
  found.push(...(await benchFaultsOn(page, 'sorokonoga')));
  await page.evaluate(() => { window.__ROAM__.apply(window.__layoutWorld); });
  await frames(page);
  return found.map((text) => ({ kind: 'inventory-bench', path: '', text, sizes: '' }));
}

const ONE_WINDOW = [VIEWPORTS[0]];

async function openInventoryGun(page) {
  await pressInventory(page);
  await page.evaluate(() => document.querySelector('.inv-item.mounted.drawn').click());
}

async function openShopRow(page) {
  await openTown(page, 'buyParts');
  await page.evaluate(() => document.querySelector('.town-page .part-sum').click());
}

const catalogText = (page, key) => page.evaluate(async (k) => (await import('/src/text/language.ts')).say((await import('/src/text/msg.ts')).t(k)), key);

async function openBoardTaken(page) {
  await page.evaluate(async () => { window.__layoutWorld = (await import('/src/sim/world.ts')).cloneWorld(window.__ROAM__.state); });
  await openTown(page, 'contracts');
  await page.locator('.town-page button', { hasText: await catalogText(page, 'contract.accept') }).first().click();
}

async function openOutpost(page, tab, truck) {
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const { chaosHighwayWorld, parkInYard } = await import('/src/sim/testkit.ts');
    const { endTurn } = await import('/src/sim/world.ts');
    const { outpostBuyPart, outpostBuyGood } = await import('/src/sim/outposts.ts');
    const { haulerOf } = await import('/src/sim/damage.ts');
    const { stowPart, canStowPart } = await import('/src/sim/inventory.ts');
    const w = chaosHighwayWorld();
    parkInYard(w, 1);
    let n = endTurn(w, () => {});
    n.player.money = 5000;
    const stock = n.chaosHighway.outposts[1].stock;
    n = outpostBuyGood(outpostBuyPart(outpostBuyPart(n, stock[0].id), stock[1].id), 3);
    const hauler = haulerOf(n);
    const spare = n.chaosHighway.outposts[1].stock.find((p) => canStowPart(hauler, p));
    if (spare) stowPart(n, hauler, spare);
    const { OutpostScreen } = await import('/src/ui/outpost.ts');
    const state = { world: n, screen: null };
    const host = { world: () => state.world, apply: (next) => { state.world = next; state.screen.render(); }, announce: (next) => host.apply(next), selectedWeapon: () => null, selectWeapon: () => {}, selectedUtility: () => null, selectUtility: () => {}, menuOpen: () => false, getTurnPhase: () => null, autoTravel: () => false, travelSpeedIndex: () => 0, travelPlaySpeed: () => null, stepTravelSpeed: () => {}, pressTurn: () => {}, releaseTurn: () => {}, runKey: () => {}, searchStock: () => {} };
    state.screen = new OutpostScreen(host);
    state.screen.open();
    window.__layoutOutpost = state;
    window.__ROAM__.hud.tips.setOn(false);
  });
  await page.click(`.outpost-screen [data-truck="${truck}"]`);
  await page.click(`.outpost-screen [data-tab="${tab}"]`);
}

async function zoomInTwice(page, screen) {
  for (let i = 0; i < 2; i++) {
    await page.click(`${screen} .screen-zoom button:last-child`);
    await frames(page);
  }
}

async function zoomedBoxFaults(page, screen) {
  const found = await page.evaluate((screen) => {
    const pan = document.querySelector(`${screen} .truck-pan`);
    const keys = document.querySelector(`${screen} .screen-zoom`).getBoundingClientRect();
    const box = pan.getBoundingClientRect();
    const out = [];
    if (!pan.style.height) out.push('the zoomed truck screen was not pinned to its fit size');
    if (keys.right > box.right + 1 || keys.bottom > box.bottom + 1) out.push('the zoom keys leave the truck screen');
    return out;
  }, screen);
  return found.map((text) => ({ kind: 'zoomed-screen', path: screen, text, sizes: '' }));
}

const closeOutpost = async (page) => {
  await page.evaluate(() => {
    const { world, screen } = window.__layoutOutpost;
    window.__layoutOutpost.world = window.__ROAM__.state;
    screen.render();
    document.querySelectorAll('.outpost-screen:not([style*="display: none"])').forEach((n) => n.remove());
  });
};

const ZOOMED_STATES = {
  'inventory-zoomed': { setup: async (page) => { await openInventory(page); await zoomInTwice(page, '.inventory-screen'); }, teardown: escape, check: async (page) => zoomedBoxFaults(page, '.inventory-screen'), viewports: [...VIEWPORTS, PHONE] },
  'outpost-market-hauler-zoomed': { setup: async (page) => { await openOutpost(page, 'market', 'hauler'); await zoomInTwice(page, '.outpost-screen'); }, teardown: closeOutpost, viewports: ONE_WINDOW, check: async (page) => zoomedBoxFaults(page, '.outpost-screen') },
};

const OUTPOST_STATES = Object.fromEntries(
  ['market', 'buyParts', 'sellParts', 'trucks', 'paint'].flatMap((tab) =>
    ['truck', 'hauler'].map((truck) => [`outpost-${tab}-${truck}`, { setup: (page) => openOutpost(page, tab, truck), teardown: closeOutpost, viewports: ONE_WINDOW, check: async (page) => [...await shopFaults(page), ...await storeScreenFaults(page)] }]),
  ),
);

const closeThenRestoreWorld = (close) => async (page) => {
  await close(page);
  await page.evaluate(() => { window.__ROAM__.apply(window.__layoutWorld); });
};

async function openLoot(page) {
  await page.evaluate(() => {
    const g = window.__ROAM__;
    g.screens.inventory.openLoot(g.state.salvage[0].id);
  });
}

async function openLookedOver(page) {
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const { runCommand } = await import('/src/ui/console.ts');
    const world = (await import('/src/sim/world.ts')).cloneWorld(runCommand(g.state, 'spawn gunwagon hostile').world);
    const npc = world.vehicles.filter((v) => v.brain).at(-1);
    world.states.push({ id: 'layout-sized-up', kind: 'sizedUp', holder: world.player.vehicleId, other: npc.id, turnsLeft: 99, born: world.turn, data: { kind: 'none' } });
    g.apply(world);
    g.screens.inventory.openLookedOver(g.state, npc.id);
    g.hud.tips.setOn(false);
  });
}

async function openDowned(page) {
  await page.evaluate(async () => {
    const g = window.__ROAM__;
    const { runCommand } = await import('/src/ui/console.ts');
    window.__layoutWorld = (await import('/src/sim/world.ts')).cloneWorld(g.state);
    const world = (await import('/src/sim/world.ts')).cloneWorld(runCommand(g.state, 'spawn gunwagon hostile').world);
    const npc = world.vehicles.filter((v) => v.brain).at(-1);
    npc.defeat = { phase: 'out', turns: 0, unseen: 0, foes: [], gaveUp: true };
    g.apply(world);
    g.screens.inventory.view.setTruck(npc.id, 'downed');
    g.screens.inventory.root.style.display = '';
    g.screens.inventory.render();
    g.hud.tips.setOn(false);
  });
}

const TARGET_AUDIT = () => {
  const wrapper = document.querySelector('.inventory-screen .inv-target');
  const screen = wrapper?.querySelector(':scope > .inv-target-screen');
  if (!screen) return ['no target screen'];
  const box = screen.getBoundingClientRect();
  const tape = wrapper.querySelector(':scope > .tape');
  const state = screen.querySelector(':scope > .inv-target-state');
  const grid = screen.querySelector('.inv-grid');
  if (!tape) return ['target has no tape'];
  const found = [];
  const tapeBox = tape.getBoundingClientRect();
  if (tapeBox.top > box.top || tapeBox.bottom < box.top) found.push('tape is not on the screen lip');
  if (tape.scrollWidth > tape.clientWidth + 1) found.push('tape is clipped');
  if (screen.closest('.well:not(.inv-target-screen)')) found.push('target sits in another well');
  const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const covered = [tapeBox, state?.getBoundingClientRect()].filter(Boolean);
  for (const part of grid ? grid.querySelectorAll('*') : []) {
    const r = part.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || part.closest('.icon')) continue;
    if (covered.some((c) => meet(c, r))) found.push(`drawn ${`${part.tagName.toLowerCase()}.${(part.getAttribute('class') ?? '').split(' ')[0]}`} covers the name or the state`);
    if (r.top < box.top - 1 || r.bottom > box.bottom + 1 || r.left < box.left - 1 || r.right > box.right + 1) found.push(`drawn ${`${part.tagName.toLowerCase()}.${(part.getAttribute('class') ?? '').split(' ')[0]}`} leaves the target screen`);
  }
  return [...new Set(found)];
};

const targetFaults = async (page) => (await page.evaluate(TARGET_AUDIT)).map((text) => ({ kind: 'inventory-target', path: '', text, sizes: '' }));

async function openNewGameScreen(page) {
  await openStartMenu(page);
  await page.locator('.start-menu .btn-l', { hasText: await catalogText(page, 'menu.newGame') }).click();
}

async function closeNewGameScreen(page) {
  await escape(page);
  await closeStartMenu(page);
}

const HEAT_LAMP_LIT = '#ui .drive-plate .heat-lamp.lit';
const heatLampLit = (page) => page.evaluate((sel) => document.querySelector(sel) !== null, HEAT_LAMP_LIT);

const heatEngineTo = (heat) => async (page) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(async (level) => {
    const g = window.__ROAM__;
    const { setEngineHeat } = await import('/src/sim/cheats.ts');
    const { playerVehicle } = await import('/src/sim/damage.ts');
    g.hud.tips.setOn(false);
    window.__layoutWorld = structuredClone(g.state);
    const world = setEngineHeat(structuredClone(g.state), level);
    playerVehicle(world).speed = 20;
    g.apply(world);
  }, heat);
};

const overheatEngine = heatEngineTo(1);
const runHotEngine = heatEngineTo(0.8);

const cooldownEngine = async (page) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => window.__ROAM__.apply(window.__layoutWorld));
};

const heatLampFaults = (wantLit) => async (page) => (await heatLampLit(page)) === wantLit ? [] : faultsOf('heat-lamp')([wantLit ? 'the heat lamp is dark while the engine overheats' : 'the heat lamp is lit while the engine is not overheating']);

const closeDeath = (page) => page.evaluate(() => {
  const { death } = window.__ROAM__;
  death.root.remove();
  death.root = null;
});

const showFieldTip = async (page, minimap) => {
  await setMinimap(page, minimap);
  await page.evaluate(() => {
    const g = window.__ROAM__;
    g.hud.tips.seen.clear();
    if (!g.hud.tips.isOn()) g.hud.tips.setOn(true);
    g.hud.tips.update(g.state, false);
  });
  await page.waitForSelector('#ui .toast', { state: 'hidden', timeout: 8000 }).catch(() => undefined);
  await page.waitForSelector('#ui .top-center > .tip', { state: 'visible', timeout: 5000 });
  await page.waitForTimeout(300);
};

const hideFieldTip = async (page, minimap) => {
  await page.evaluate(() => window.__ROAM__.hud.tips.setOn(false));
  if (minimap) await setMinimap(page, false);
};

const TIP_CLEAR_OF = ['.top-left > *', '.minimap', '.truck-stack', '.action', '.site-status', '.toast', '.top-right > *', '.right-column > *', '.bottom-left > *'];

const tipPlaceFaults = (page) =>
  page.evaluate((clearOf) => {
    const tip = document.querySelector('#ui .top-center > .tip');
    const box = tip.getBoundingClientRect();
    const layer = document.querySelector('#ui').getBoundingClientRect();
    const faults = [];
    for (const sel of clearOf) {
      for (const el of document.querySelectorAll(`#ui ${sel}`)) {
        const r = el.getBoundingClientRect();
        const covered = r.width > 0 && r.height > 0 && box.left < r.right && box.right > r.left && box.top < r.bottom && box.bottom > r.top;
        if (covered) faults.push(`the tip covers ${sel} (${el.className})`);
      }
    }
    const noticeLeft = layer.left + layer.width / 2 - 141;
    if (layer.width > 1100 && box.right > noticeLeft) faults.push(`the tip reaches ${Math.round(box.right - noticeLeft)} px into the center notice column`);
    if (box.left < layer.left || box.right > layer.right || box.top < layer.top || box.bottom > layer.bottom) faults.push('the tip is off the screen');
    return faults;
  }, TIP_CLEAR_OF).then(faultsOf('tip-place'));

const STATES = {
  utilities: { setup: utilityTruck, teardown: (page) => page.evaluate(() => window.__ROAM__.apply(window.__layoutWorld)), viewports: [...VIEWPORTS, COMPACT], check: async (page) => faultsOf('utility-lamp')(await utilityLampFaults(page)) },
  tip: { setup: (page) => showFieldTip(page, true), teardown: (page) => hideFieldTip(page, true), viewports: [...VIEWPORTS, COMPACT, PHONE], check: tipPlaceFaults },
  'tip-no-minimap': { setup: (page) => showFieldTip(page, false), teardown: (page) => hideFieldTip(page, false), viewports: [...VIEWPORTS, COMPACT, PHONE], check: tipPlaceFaults },
  menu: { setup: () => undefined, viewports: [...VIEWPORTS, PHONE, PHONE_SMALL], check: heatLampFaults(false) },
  overheat: { setup: overheatEngine, teardown: cooldownEngine, viewports: [...VIEWPORTS, PHONE], check: heatLampFaults(true) },
  'run-hot': { setup: runHotEngine, teardown: cooldownEngine, viewports: [...VIEWPORTS, PHONE], check: heatLampFaults(true) },
  log: { setup: fillLog },
  inventory: { setup: openInventory, teardown: escape, check: inventoryBenchFaults, viewports: [...VIEWPORTS, PHONE, PHONE_SMALL] },
  'quest-page': { setup: openQuestPage, teardown: closeQuestPage, viewports: [...VIEWPORTS, PHONE, PHONE_SMALL] },
  'quest-inventory': { setup: openQuestInventory, teardown: async (page) => { await escape(page); await closeQuestPage(page); } },
  shop: { setup: (page) => openTown(page, 'buyParts'), teardown: closeTown, viewports: [...VIEWPORTS, PHONE, PHONE_SMALL], check: shopFaults },
  trade: { setup: (page) => openTown(page, 'market'), teardown: closeTown, viewports: [...VIEWPORTS, PHONE, PHONE_SMALL], check: marketFaults },
  'full-shop': { setup: (page) => page.evaluate(() => window.__ROAM__.openFullShop()), teardown: escape, viewports: [...VIEWPORTS, PHONE, PHONE_SMALL], check: shopFaults },
  'trade-untraded': { setup: openUntradedMarket, teardown: closeTown, check: marketFaults },
  'trade-shortage': { setup: openShortMarket, teardown: closeTown, check: marketFaults },
  charts: { setup: (page) => openTown(page, 'charts'), teardown: closeTown, check: nestedScrollFaults },
  'journal-claim': { setup: openClaimJournal, teardown: closeClaimJournal, viewports: [...JOURNAL_VIEWPORTS, PHONE], check: journalFaults },
  'journal-survey': { setup: openSurveyJournal, teardown: closeSurveyJournal, viewports: [...JOURNAL_VIEWPORTS, PHONE], check: journalFaults },
  'journal-empty': { setup: openJournalWith('empty'), teardown: closeJournalState, viewports: JOURNAL_VIEWPORTS, check: journalFaults },
  'journal-longest': { setup: openJournalWith('longest'), teardown: closeJournalState, viewports: JOURNAL_VIEWPORTS, check: journalFaults },
  'journal-wrecks': { setup: openJournalWith('wrecks'), teardown: closeJournalState, viewports: JOURNAL_VIEWPORTS, check: journalFaults },
  'journal-notes': { setup: openJournalWith('notes'), teardown: closeJournalState, viewports: JOURNAL_VIEWPORTS, check: journalFaults },
  'journal-past': { setup: openJournalWith('past'), teardown: closeJournalState, viewports: JOURNAL_VIEWPORTS, check: journalFaults },
  'journal-over-scene': { setup: openJournalOverScene, teardown: closeJournalOverScene, viewports: JOURNAL_VIEWPORTS, check: journalFaults },
  'world-map': { setup: (page) => key(page, 'KeyM'), teardown: escape },
  minimap: { setup: (page) => setMinimap(page, true), teardown: (page) => setMinimap(page, false) },
  'garage-full': { setup: openFullYard(null), teardown: closeFullYard, viewports: [...VIEWPORTS, TALL, COMPACT], check: shopFaults },
  'garage-full-sorokonoga': { setup: openFullYard('sorokonoga'), teardown: closeFullYard, viewports: [...VIEWPORTS, TALL, COMPACT], check: shopFaults },
  garage: { setup: (page) => openTown(page, 'trucks'), teardown: closeTown, check: shopFaults },
  'garage-storage': { setup: openGarageStorage, teardown: closeGarageStorage, viewports: [...VIEWPORTS, COMPACT], check: hostedColumnFaults },
  'garage-storage-filter': { setup: openGarageStorageFiltered, teardown: closeGarageStorage, viewports: [...VIEWPORTS, COMPACT], check: hostedColumnFaults },
  'town-front': { setup: (page) => openTown(page, 'front'), teardown: closeTown, viewports: [...VIEWPORTS, PHONE, PHONE_SMALL] },
  'town-board': { setup: (page) => openTown(page, 'contracts'), teardown: closeTown, viewports: JOURNAL_VIEWPORTS, check: boardFaults },
  'board-kinds': { setup: openBoardKinds({ offerKinds: ['haul', 'procure', 'escort'], heldCount: 2 }), teardown: closeBoardKinds, viewports: JOURNAL_VIEWPORTS, check: boardFaults },
  'board-kinds-more': { setup: openBoardKinds({ offerKinds: ['claim', 'search', 'survey'], heldCount: 1 }), teardown: closeBoardKinds, viewports: JOURNAL_VIEWPORTS, check: boardFaults },
  'board-full': { setup: openBoardKinds({ offerKinds: ['haul', 'claim', 'survey'], heldCount: 3 }), teardown: closeBoardKinds, viewports: JOURNAL_VIEWPORTS, check: boardFaults },
  'town-nav': { setup: openTownClear, teardown: closeTown, check: townNavFaults, viewports: [...VIEWPORTS, TALL, PHONE, PHONE_SMALL] },
  'town-people': { setup: (page) => openTown(page, 'people'), teardown: closeTown },
  paint: { setup: (page) => openTown(page, 'paint'), teardown: closeTown, check: shopFaults },
  'call-hub': { setup: (page) => openCall(page, 'hub'), teardown: hangUp, viewports: CALL_VIEWPORTS, check: callFaults },
  'call-group': { setup: (page) => openCall(page, 'group'), teardown: hangUp, viewports: CALL_VIEWPORTS, check: callFaults },
  'call-attacker': { setup: (page) => openCall(page, 'attacker'), teardown: hangUp, viewports: CALL_VIEWPORTS, check: callFaults },
  'call-directions': { setup: (page) => openCall(page, 'directions'), teardown: hangUp, viewports: CALL_VIEWPORTS, check: callFaults },
  'call-deal': { setup: (page) => openCall(page, 'deal'), teardown: hangUp, viewports: CALL_VIEWPORTS, check: callFaults },
  'call-story': { setup: (page) => openCall(page, 'story'), teardown: hangUp, viewports: CALL_VIEWPORTS, check: callFaults },
  help: { setup: openHelp, teardown: closeHelp },
  character: { setup: (page) => key(page, 'KeyC'), teardown: escape, viewports: [...VIEWPORTS, PHONE, PHONE_SMALL] },
  saves: { setup: openSaves, teardown: escape },
  options: { setup: openOptions, teardown: escape },
  'start-menu': { setup: openStartMenu, teardown: closeStartMenu },
  'start-load': { setup: openStartLoad, teardown: closeStartMenu },
  'start-options': { setup: openStartOptions, teardown: async (page) => { await escape(page); await closeStartMenu(page); } },
  inspect: { setup: (page) => inspectNpc(page, true), teardown: clearInspect, viewports: INSPECT_VIEWPORTS, check: inspectFaults },
  'inspect-unarmed': { setup: (page) => inspectNpc(page, false), teardown: clearInspect, viewports: INSPECT_VIEWPORTS, check: cardFaults },
  'inspect-hauler': { setup: inspectHauler, teardown: clearInspect, viewports: [...INSPECT_VIEWPORTS, PHONE], check: cardFaults },
  'inspect-nine': { setup: inspectNine, teardown: clearInspect, viewports: INSPECT_VIEWPORTS, check: cardFaults },
  'hud-armed': { setup: armTruck, teardown: (page) => page.evaluate(() => window.__ROAM__.apply(window.__layoutWorld)), check: async (page) => faultsOf('bottom-left')(await bottomLeftFaults(page)), viewports: [...VIEWPORTS, TALL, COMPACT, REPORT] },
  'inventory-empty': { setup: pressInventory, teardown: escape, viewports: ONE_WINDOW },
  'inventory-gun': { setup: openInventoryGun, teardown: escape, viewports: ONE_WINDOW },
  'shop-sell': { setup: (page) => openTown(page, 'sellParts'), teardown: closeTown, viewports: ONE_WINDOW },
  'shop-row-open': { setup: openShopRow, teardown: closeTown, viewports: ONE_WINDOW },
  'board-taken': { setup: openBoardTaken, teardown: closeThenRestoreWorld(closeTown), viewports: ONE_WINDOW },
  'look-over': { setup: openLookedOver, teardown: escape, viewports: [...VIEWPORTS, COMPACT, TALL], check: targetFaults },
  downed: { setup: openDowned, teardown: async (page) => { await escape(page); await page.evaluate(() => window.__ROAM__.apply(window.__layoutWorld)); }, viewports: [...VIEWPORTS, COMPACT, TALL], check: targetFaults },
  loot: { setup: openLoot, teardown: escape, viewports: ONE_WINDOW },
  ...OUTPOST_STATES,
  ...ZOOMED_STATES,
};

const GALLERY_ONLY = {
  'new-game': { setup: openNewGameScreen, teardown: closeNewGameScreen, viewports: ONE_WINDOW },
  death: { setup: (page) => page.evaluate(() => { const g = window.__ROAM__; g.death.show(g.state); }), teardown: closeDeath, viewports: ONE_WINDOW },
};

const ONLY = process.env.LAYOUT_STATES?.split(',');
const ALL_STATES = GALLERY ? { ...Object.fromEntries(Object.entries(STATES).filter(([name]) => name !== 'town-nav')), ...GALLERY_ONLY } : STATES;
const PICKED = Object.entries(ALL_STATES).filter(([name]) => !ONLY || name === 'log' || ONLY.includes(name));

const ONLY_SIZES = process.env.LAYOUT_SIZES?.split(',').filter(Boolean);
const WINDOWS = [...new Set(PICKED.flatMap(([, state]) => state.viewports ?? VIEWPORTS))].filter((v) => !ONLY_SIZES || ONLY_SIZES.includes(v.join('x')));

const started = Date.now();
const seconds = () => Math.round((Date.now() - started) / 1000);
const report = [];
let captures = 0;

async function takeShot(page, file) {
  if (!GALLERY) return page.screenshot({ path: `${OUT}/${file}.png` });
  await page.waitForTimeout(FADE_MS);
  return page.screenshot({ path: `${OUT}/${file}.jpg`, type: 'jpeg', quality: 85 });
}

const isGalleryFiller = (name) => GALLERY && ONLY && !ONLY.includes(name);
const windowLabel = (width, height, size) => (size === 1 ? `${width}x${height}` : `${width}x${height}-ui${Math.round(size * 100)}`);
const stateFaults = async (page, state) => (state.check ? state.check(page) : []);

const CANVAS_SPILL = () => {
  const boxes = '.map-tab, .minimap-body';
  return [...document.querySelectorAll('#ui canvas')].flatMap((canvas) => {
    const r = canvas.getBoundingClientRect();
    const parent = canvas.parentElement;
    if (r.width === 0 || r.height === 0 || !parent) return [];
    const p = parent.getBoundingClientRect();
    const spill = r.left < p.left - 1 || r.top < p.top - 1 || r.right > p.right + 1 || r.bottom > p.bottom + 1;
    const style = getComputedStyle(parent);
    const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const edge = parent.matches(boxes) && (Math.abs(r.width - (parent.clientWidth - padX)) > 1 || Math.abs(r.height - (parent.clientHeight - padY)) > 1);
    return spill || edge ? [`${Math.round(r.width)}x${Math.round(r.height)} in ${Math.round(p.width)}x${Math.round(p.height)} ${parent.className}`] : [];
  });
};

async function canvasSpillFaults(page) {
  const found = await page.evaluate(CANVAS_SPILL);
  return found.map((text) => ({ kind: 'canvas-spill', path: '', text, sizes: '' }));
}

async function recordFaults(page, locale, label, name, state) {
  for (const f of [...await (await import('./hardware-check.mjs')).hardwareFaults(page, name, locale, label), ...await faultsIn(page, locale), ...await frameFaults(page), ...await overlayFrameFaults(page), ...await canvasSpillFaults(page), ...await stateFaults(page, state)]) report.push({ state: name, locale, viewport: label, ...f });
}

async function leaveState(page, state) {
  if (state.teardown) await state.teardown(page);
  await page.evaluate(() => window.__ROAM__.apply(window.__captureWorld));
  await frames(page);
}

async function capture(page, locale, [width, height], [name, state], size = 1) {
  await page.evaluate(async () => { window.__captureWorld = (await import('/src/sim/world.ts')).cloneWorld(window.__ROAM__.state); });
  await state.setup(page);
  if (isGalleryFiller(name)) return;
  await page.evaluate(() => document.fonts.ready);
  await frames(page);
  const label = windowLabel(width, height, size);
  await takeShot(page, GALLERY ? name : `${name}-${locale}-${label}`);
  await recordFaults(page, locale, label, name, state);
  captures++;
  console.log(`${name} ${locale} ${label} at ${seconds()} s`);
  await leaveState(page, state);
}

async function checkLocale(page, locale) {
  await page.evaluate((l) => window.__ROAM__.language.set(l), locale);
  await probe(page, locale);
  for (const viewport of WINDOWS) {
    await page.setViewportSize({ width: viewport[0], height: viewport[1] });
    for (const entry of PICKED.filter(([, state]) => (state.viewports ?? VIEWPORTS).includes(viewport))) await capture(page, locale, viewport, entry);
  }
}

const SIZE_STATES = ['menu', 'inventory', 'shop', 'options', 'world-map', 'minimap'];
const RATIO_STATES = ['world-map', 'minimap'];
const SIZE_PASSES = [[[1280, 720], 1.3], [[1280, 720], 0.8], [[640, 360], 1]];

const setUiSize = (page, size) => page.evaluate(async (s) => (await import('/src/ui/ui-size.ts')).uiSize().set(s), size);

async function checkUiSizes(page) {
  await page.evaluate((l) => window.__ROAM__.language.set(l), 'en');
  for (const [viewport, size] of SIZE_PASSES) {
    await page.setViewportSize({ width: viewport[0], height: viewport[1] });
    await setUiSize(page, size);
    const applied = await page.evaluate(async () => (await import('/src/ui/ui-size.ts')).uiSize().applied());
    if (applied !== size) report.push({ state: '-', locale: 'en', viewport: viewport.join('x'), kind: 'size-not-applied', path: '', text: `asked ${size}, applied ${applied}`, sizes: '' });
    for (const entry of Object.entries(STATES).filter(([name]) => SIZE_STATES.includes(name))) await capture(page, 'en', viewport, entry, size);
  }
  await setUiSize(page, 1);
}

async function checkDeviceRatio() {
  const { browser, page, errors } = await boot(2);
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    for (const entry of Object.entries(STATES).filter(([name]) => RATIO_STATES.includes(name))) await capture(page, 'en', [1280, 720], [`${entry[0]}-ratio2`, entry[1]]);
  } finally {
    await browser.close();
  }
  for (const e of errors) report.push({ state: '-', locale: '-', viewport: '1280x720-ratio2', kind: 'page-error', path: '', text: e, sizes: '' });
}

await mkdir(OUT, { recursive: true });
const { browser, page, errors } = await boot();
console.log(`booted at ${seconds()} s`);
try {
  for (const locale of LOCALES) await checkLocale(page, locale);
  if (!ONLY && !GALLERY) await checkUiSizes(page);
} finally {
  await browser.close();
}
if (!ONLY && !GALLERY) await checkDeviceRatio();
for (const e of errors) report.push({ state: '-', locale: '-', viewport: '-', kind: 'page-error', path: '', text: e, sizes: '' });
if (!GALLERY) await writeFile(`${OUT}/faults.json`, JSON.stringify(report, null, 1));
for (const f of report) console.log(`${f.state} ${f.locale} ${f.viewport} ${f.kind} ${f.path}: ${JSON.stringify(f.text)} ${f.sizes}`);
console.log(`${captures} captures, ${report.length} faults, ${seconds()} s. Screens in ${OUT}/.`);
process.exit(report.length > 0 ? 1 : 0);
