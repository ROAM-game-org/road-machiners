import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { launchChromium } from './gpu.mjs';
import { playUrl } from './game-url.mjs';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
};
const url = arg('url', 'http://localhost:5173');
const out = arg('out', 'tmp/pad-check');
const sizes = arg('sizes', '1280x720,1280x800,1920x1080').split(',').map((s) => s.split('x').map(Number));
const BOOT_LIMIT_MS = 300000;
const BUTTON = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, view: 8, menu: 9, l3: 10, r3: 11, up: 12, down: 13, left: 14, right: 15 };
const LIGHTS_ON_RADIAL = [0.71, -0.71, 0, 0];

const FAKE_PAD = () => {
  const state = { buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })), axes: [0, 0, 0, 0] };
  const pad = { id: 'pad-check', index: 0, connected: true, mapping: 'standard', timestamp: 0, vibrationActuator: null, get buttons() { return state.buttons; }, get axes() { return state.axes; } };
  Object.defineProperty(navigator, 'getGamepads', { value: () => [pad, null, null, null], configurable: true });
  window.__PAD__ = state;
};

class PadDriver {
  constructor(page, tag, failures, size) {
    this.page = page;
    this.tag = tag;
    this.failures = failures;
    this.size = size;
  }

  fail(what) {
    this.failures.push(`${this.tag}: ${what}`);
  }

  setButton(name, down) {
    return this.page.evaluate(([i, d]) => { window.__PAD__.buttons[i] = { pressed: d, touched: d, value: d ? 1 : 0 }; }, [BUTTON[name], down]);
  }

  setAxes(axes) {
    return this.page.evaluate((a) => { window.__PAD__.axes = a; }, axes);
  }

  frames(n) {
    return this.page.evaluate((count) => new Promise((done) => {
      let seen = 0;
      const step = () => (++seen >= count ? done() : requestAnimationFrame(step));
      requestAnimationFrame(step);
    }), n);
  }

  press(name) {
    return this.page.evaluate((i) => new Promise((done) => {
      const set = (down) => { window.__PAD__.buttons[i] = { pressed: down, touched: down, value: down ? 1 : 0 }; };
      set(true);
      requestAnimationFrame(() => {
        set(false);
        requestAnimationFrame(() => requestAnimationFrame(done));
      });
    }), BUTTON[name]);
  }

  async tilt(axes, count) {
    await this.setAxes(axes);
    await this.frames(count);
    await this.setAxes([0, 0, 0, 0]);
    await this.frames(2);
  }

  reticle() {
    return this.page.evaluate(() => {
      const r = document.querySelector('.pad-reticle').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
  }

  async steerTo(x, y) {
    for (let i = 0; i < 120; i++) {
      const at = await this.reticle();
      const d = Math.hypot(x - at.x, y - at.y);
      if (d < 8) break;
      const tilt = Math.min(1, Math.max(0.4, d / 120));
      await this.setAxes([((x - at.x) / d) * tilt, ((y - at.y) / d) * tilt, 0, 0]);
      await this.frames(1);
    }
    await this.setAxes([0, 0, 0, 0]);
    await this.frames(2);
  }

  reticleOn(selector) {
    return this.page.evaluate((s) => {
      const r = document.querySelector('.pad-reticle').getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(s) !== null;
    }, selector);
  }

  padMode() {
    return this.page.evaluate(() => document.documentElement.classList.contains('pad'));
  }

  world() {
    return this.page.evaluate(() => {
      const s = window.__ROAM__.state;
      const me = s.vehicles.find((v) => v.id === s.player.vehicleId);
      return { turn: s.turn, order: me.order, headlights: s.player.headlights };
    });
  }

  shot(name) {
    return this.page.screenshot({ path: `${out}/${this.tag}-${name}.png` });
  }
}

const LIVE_CONTROL = 'button:not(:disabled, [aria-disabled=true]), [role=button], .inv-chip, .inv-item';

async function startsPadMode(pad) {
  await pad.tilt([0.5, 0, 0, 0], 2);
  if (!(await pad.padMode())) pad.fail('pad mode did not start on stick input');
  if (!(await pad.page.locator('.pad-reticle').isVisible())) pad.fail('the reticle is not shown');
}

async function radialSwitchesLights(pad) {
  const lights = (await pad.world()).headlights;
  await pad.setButton('y', true);
  await pad.page.waitForTimeout(700);
  await pad.frames(2);
  if (!(await pad.page.locator('.pad-radial').isVisible())) pad.fail('holding Y did not open the radial dash');
  await pad.setAxes(LIGHTS_ON_RADIAL);
  await pad.frames(2);
  await pad.shot('radial');
  await pad.setButton('y', false);
  await pad.frames(2);
  const left = await pad.page.locator('.pad-reticle').boundingBox();
  await pad.frames(20);
  const later = await pad.page.locator('.pad-reticle').boundingBox();
  if (Math.hypot(later.x - left.x, later.y - left.y) > 1) pad.fail('the stick still tilted from the radial pick moved the reticle');
  await pad.setAxes([0, 0, 0, 0]);
  await pad.frames(2);
  if ((await pad.world()).headlights === lights) pad.fail('the radial Lights entry did not switch the headlights');
}

const HORN_ON_RADIAL = [-1, 0, 0, 0];

async function radialKeepsThePickAsTheStickReturns(pad) {
  const lit = (await pad.world()).headlights;
  await pad.setButton('y', true);
  await pad.page.waitForTimeout(700);
  await pad.setAxes(LIGHTS_ON_RADIAL);
  await pad.frames(3);
  await pad.setAxes([0, 0, 0, 0]);
  await pad.frames(3);
  await pad.setButton('y', false);
  await pad.frames(3);
  if ((await pad.world()).headlights === lit) pad.fail('a radial pick was lost because the stick returned before Y was let go');
}

async function radialHonks(pad) {
  await pad.setButton('y', true);
  await pad.page.waitForTimeout(700);
  await pad.setAxes(HORN_ON_RADIAL);
  await pad.frames(2);
  await pad.setButton('y', false);
  await pad.frames(2);
  await pad.setAxes([0, 0, 0, 0]);
  await pad.frames(10);
  const honked = await pad.page.evaluate(() => window.__ROAM__.state.events.some((e) => e.t === 'honk' && e.vehicle === window.__ROAM__.state.player.vehicleId));
  if (!honked) pad.fail('picking Horn on the radial dash did not honk');
}

async function dpadStepsSpeed(pad) {
  const read = () => pad.page.locator('.knob-mark.on').textContent();
  const tap = async (button) => {
    await pad.press(button);
    await pad.frames(4);
    return read();
  };
  const first = await read();
  const faster = await tap('right');
  const back = await tap('left');
  if (faster === first || back !== first) pad.fail(`D-pad right and left did not step the turn speed: ${first}, ${faster}, ${back}`);
}

async function tipClosesWhenTheReticleLeavesForTheWorld(pad) {
  const knob = await pad.page.locator('.knob-key').boundingBox();
  await pad.steerTo(knob.x + knob.width / 2, knob.y + knob.height / 2);
  await pad.frames(10);
  const tip = pad.page.locator('.touch-tip');
  if (!(await tip.isVisible())) return pad.fail('the reticle on the speed knob showed no tip, so its closing went unchecked');
  const view = pad.page.viewportSize();
  await pad.steerTo(view.width * 0.4, view.height * 0.4);
  await pad.frames(10);
  if (await tip.isVisible()) pad.fail('the tip stayed after the reticle left for the world');
}

const JOURNAL_ON_RADIAL = [-0.71, 0.71, 0, 0];

async function radialShowsJournal(pad) {
  await pad.setButton('y', true);
  await pad.page.waitForTimeout(700);
  await pad.setAxes(JOURNAL_ON_RADIAL);
  await pad.frames(2);
  await pad.setButton('y', false);
  await pad.frames(2);
  await pad.setAxes([0, 0, 0, 0]);
  await pad.frames(30);
  await pad.shot('journal');
  if (!(await pad.page.locator('.journal-screen').isVisible())) pad.fail('picking Journal on the radial dash showed no journal');
  await pad.press('b');
  await pad.frames(10);
}

async function dpadZoomsTheMap(pad) {
  await pad.press('view');
  await pad.frames(20);
  const canvas = pad.page.locator('.map-tab canvas');
  if (!(await canvas.isVisible())) return pad.fail('View opened no map, so D-pad zoom went unchecked');
  const picture = () => canvas.evaluate((node) => node.toDataURL());
  const before = await picture();
  await pad.press('up');
  await pad.frames(10);
  if ((await picture()) === before) pad.fail('D-pad up on the map did not zoom in');
  await pad.press('down');
  await pad.frames(10);
  await pad.press('b');
  await pad.frames(10);
}

const PAN_LEFT = [0, 0, -0.6, 0];

async function driftingTargetsLeaveTheReticle(pad) {
  const { width, height } = pad.size;
  await pad.steerTo(width / 2 + 170, height / 2);
  const rested = await pad.reticle();
  await pad.setAxes(PAN_LEFT);
  for (let i = 0; i < 40; i++) {
    await pad.frames(2);
    const now = await pad.reticle();
    if (Math.hypot(now.x - rested.x, now.y - rested.y) > 1) {
      pad.fail('a target panned under the resting reticle pulled it away');
      break;
    }
  }
  await pad.setAxes([0, 0, 0, 0]);
}

const PANEL = '.player-panel:not([style*="display: none"])';
const RETICLE_STAY_PX = 60;

function panelNow(pad) {
  return pad.page.evaluate((sel) => {
    const open = document.querySelector(sel);
    if (!open) return null;
    const box = (node) => { const r = node.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(','); };
    return { lit: open.querySelector('.panel-tabs .on')?.dataset.tab, tabs: [...open.querySelectorAll('.panel-tabs [data-tab]')].map((n) => n.dataset.tab), frame: box(open), row: box(open.querySelector('.panel-tabs')) };
  }, PANEL);
}

async function stepPanel(pad, button, start) {
  const seen = [];
  for (let i = 0; i < start.tabs.length; i++) {
    const before = await pad.reticle();
    await pad.press(button);
    await pad.frames(12);
    const now = await panelNow(pad);
    if (!now) return pad.fail(`${button.toUpperCase()} closed the player panel`);
    const after = await pad.reticle();
    if (Math.hypot(after.x - before.x, after.y - before.y) > RETICLE_STAY_PX) pad.fail(`${button.toUpperCase()} to ${now.lit} moved the reticle across the panel`);
    if (now.frame !== start.frame || now.row !== start.row) pad.fail(`the ${now.lit} tab moved the frame or the tab row: ${now.frame} ${now.row}, was ${start.frame} ${start.row}`);
    seen.push(now.lit);
    await pad.shot(`panel-${now.lit}`);
  }
  return seen;
}

async function shouldersStepThePanelTabs(pad) {
  await pad.press('y');
  await pad.frames(12);
  const start = await panelNow(pad);
  if (start?.lit !== 'truck') return pad.fail(`Y opened no panel on its Inventory tab: ${JSON.stringify(start)}`);
  if (start.tabs.join() !== 'truck,skills,standing,map,journal') pad.fail(`the panel offers ${start.tabs}`);
  await expectSteps(pad, 'rb', start, [...start.tabs.slice(1), start.tabs[0]]);
  await expectSteps(pad, 'lb', start, [...start.tabs].reverse());
  await panelKeepsItsState(pad);
  await pad.press('b');
  await pad.frames(10);
  if (await panelNow(pad)) pad.fail('B did not close the player panel');
}

async function expectSteps(pad, button, start, want) {
  const seen = await stepPanel(pad, button, start);
  if (seen && seen.join() !== want.join()) pad.fail(`${button.toUpperCase()} stepped ${seen}, not ${want}`);
}

const LIST_SCROLL_PX = 60;
const SCROLL_THE_LIST = ([sel, px]) => {
  const list = [...document.querySelectorAll(`${sel} *`)].find((n) => ['auto', 'scroll'].includes(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1);
  if (!list) return null;
  list.scrollTop = Math.min(px, list.scrollHeight - list.clientHeight);
  return list.scrollTop;
};
const LIST_SCROLL = (sel) => [...document.querySelectorAll(`${sel} *`)].find((n) => ['auto', 'scroll'].includes(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1)?.scrollTop ?? null;

async function panelKeepsItsState(pad) {
  await pad.press('rb');
  await pad.frames(12);
  await pad.page.evaluate((sel) => document.querySelector(`${sel} .skill-tab[data-skill=machining]`).click(), PANEL);
  const scrolled = await pad.page.evaluate(SCROLL_THE_LIST, [PANEL, LIST_SCROLL_PX]);
  await pad.press('rb');
  await pad.press('rb');
  await pad.frames(12);
  const canvas = pad.page.locator('.map-tab canvas');
  await pad.press('up');
  await pad.frames(10);
  const zoomed = await canvas.evaluate((node) => node.toDataURL());
  await pad.press('rb');
  await pad.frames(12);
  await pad.press('lb');
  await pad.frames(12);
  if ((await canvas.evaluate((node) => node.toDataURL())) !== zoomed) pad.fail('leaving the Map tab and coming back lost its zoom');
  await pad.press('lb');
  await pad.press('lb');
  await pad.frames(12);
  const skill = await pad.page.evaluate((sel) => document.querySelector(`${sel} .skill-tab.on`)?.dataset.skill, PANEL);
  if (skill !== 'machining') pad.fail(`leaving the Skills tab and coming back showed ${skill}, not the picked machining`);
  const kept = await pad.page.evaluate(LIST_SCROLL, PANEL);
  if (scrolled !== null && kept !== scrolled) pad.fail(`leaving the Skills tab and coming back scrolled its list to ${kept}, not ${scrolled}`);
  await pad.press('lb');
  await pad.frames(12);
}

const KEY_TABS = [['c', 'skills'], ['m', 'map'], ['j', 'journal'], ['i', 'truck'], ['i', 'none']];

async function keysOpenThePanelOnTheirTabs(pad) {
  for (const [key, tab] of KEY_TABS) await keyShowsTab(pad, key, tab);
  await pad.page.keyboard.press('j');
  await pad.frames(12);
  if (!(await pad.page.locator('.journal-side').isVisible())) pad.fail('J with the panel closed did not open the side journal');
  await pad.page.keyboard.press('j');
  await pad.frames(4);
  await startsPadMode(pad);
}

async function keyShowsTab(pad, key, tab) {
  await pad.page.keyboard.press(key);
  await pad.frames(12);
  const lit = (await panelNow(pad))?.lit ?? 'none';
  if (lit !== tab) pad.fail(`${key.toUpperCase()} showed the panel tab ${lit}, not ${tab}`);
}

async function yOpensInventory(pad) {
  await pad.press('y');
  await pad.frames(3);
  if (!(await pad.page.locator('.inv-grid').first().isVisible())) pad.fail('Y did not open the inventory');
  if (!(await pad.reticleOn(LIVE_CONTROL))) pad.fail('opening the inventory did not land the reticle on a control that can be used');
  await pad.shot('inventory');
  await pad.press('b');
  await pad.frames(2);
}

async function menuReachesHelp(pad) {
  await pad.press('menu');
  await pad.frames(3);
  if (!(await pad.page.locator('.game-menu [role=menu]').isVisible())) pad.fail('Menu did not open the game menu');
  await pad.shot('menu');
  for (let i = 0; i < 8 && !(await pad.reticleOn('[data-entry=help]')); i++) await pad.press('down');
  await pad.press('a');
  await pad.frames(3);
  const help = await pad.page.locator('.help-groups').innerText().catch(() => '');
  if (!/controller|геймпад/i.test(help)) pad.fail(`the help panel does not show the Controller group: ${help.slice(0, 80)}`);
  await pad.shot('help');
  await pad.press('b');
  if (await pad.page.evaluate(() => window.__ROAM__.menu.isOpen())) pad.fail('B did not close the help panel');
}

async function openOptions(pad) {
  await pad.press('menu');
  await pad.frames(3);
  for (let i = 0; i < 10 && !(await pad.reticleOn('[data-entry=options]')); i++) await pad.press('down');
  await pad.press('a');
  await pad.frames(4);
}

async function optionsKeepsTheReticle(pad) {
  await openOptions(pad);
  if (!(await pad.reticleOn('.options'))) pad.fail('opening Options from the menu left the reticle outside Options');
  for (let i = 0; i < 4; i++) await pad.press('down');
  if (!(await pad.reticleOn('.options'))) pad.fail('the D-pad moved the reticle out of Options');
  await pad.shot('options');
  await pad.press('b');
  await pad.frames(3);
  if (await pad.page.evaluate(() => window.__ROAM__.menu.isOpen())) await pad.press('b');
}

async function aSetsRoute(pad) {
  await pad.steerTo(pad.size.width / 2 + 200, pad.size.height / 2 + 20);
  await pad.press('rt');
  await pad.page.waitForTimeout(300);
  if ((await pad.world()).order === null) pad.fail('RT on the ground set no order');
  await pad.shot('order');
}

async function rtPlaysTurn(pad) {
  const turn = (await pad.world()).turn;
  await pad.press('a');
  await pad.page.waitForFunction((t) => window.__ROAM__.state.turn > t, turn, { timeout: 60000 }).catch(() => pad.fail('A did not play a turn'));
}

async function mouseLeavesPadMode(pad) {
  await pad.page.mouse.move(pad.size.width / 3, pad.size.height / 3);
  await pad.page.waitForTimeout(200);
  if (await pad.padMode()) pad.fail('a mouse move did not leave pad mode');
}

async function menuButtonCentre(pad) {
  const box = await pad.page.locator('.system-menu').boundingBox();
  if (!box) throw new Error('no Menu button in the HUD');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function wakingPressOnlyWakes(pad) {
  await pad.tilt([0.5, 0, 0, 0], 2);
  const menu = await menuButtonCentre(pad);
  await pad.steerTo(menu.x, menu.y);
  await pad.frames(3);
  if (!(await pad.reticleOn('.system-menu'))) pad.fail(`the reticle did not land on the Menu button at ${JSON.stringify(menu)}, it is at ${JSON.stringify(await pad.reticle())} over ${await pad.page.evaluate(() => { const r = document.querySelector('.pad-reticle').getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.className; })}`);
  await pad.page.mouse.move(pad.size.width / 4, pad.size.height / 4);
  await pad.page.waitForTimeout(200);
  await pad.press('rt');
  await pad.frames(3);
  if (!(await pad.padMode())) pad.fail('RT did not wake pad mode');
  if (await pad.page.evaluate(() => window.__ROAM__.menu.isOpen())) pad.fail('the RT press that woke pad mode also pressed the control under the reticle');
  await pad.press('rt');
  await pad.frames(3);
  if (!(await pad.page.evaluate(() => window.__ROAM__.menu.isOpen()))) pad.fail('RT after waking did not press the Menu button');
  await pad.press('b');
  await pad.frames(3);
}

async function leavingReleasesTurn(pad) {
  await pad.tilt([0.5, 0, 0, 0], 2);
  await pad.setButton('a', true);
  await pad.page.waitForTimeout(1200);
  await pad.page.mouse.move(pad.size.width / 3, pad.size.height / 2);
  await pad.page.waitForTimeout(200);
  const held = await pad.page.evaluate(() => window.__ROAM__.travel.isFast(performance.now()));
  await pad.setButton('a', false);
  await pad.frames(2);
  if (held) pad.fail('leaving pad mode with A held kept the turn key held');
}

async function turnsTheDraggedItem(pad) {
  const ghost = pad.page.locator('.inv-ghost');
  const before = await ghost.boundingBox();
  if ((await pad.page.locator('.pad-reticle-cap').textContent()) !== 'XRotate') pad.fail('the reticle did not say that X turns the dragged item');
  await pad.shot('drag');
  await pad.press('x');
  await pad.frames(4);
  const after = await ghost.boundingBox();
  if ((before.width > before.height) === (after.width > after.height)) pad.fail(`X did not turn the dragged item: ${Math.round(before.width)}x${Math.round(before.height)} then ${Math.round(after.width)}x${Math.round(after.height)}`);
}

async function heldADragsAnItem(pad) {
  await pad.press('y');
  await pad.frames(3);
  const items = await pad.page.locator('.inventory-screen .inv-item[data-item-id]:not(.fixed)').all();
  const boxes = await Promise.all(items.map((item) => item.boundingBox()));
  const box = boxes.find((b) => b && Math.abs(b.width - b.height) > 8);
  if (!box) return pad.fail('the inventory shows no oblong item to drag and turn');
  await pad.steerTo(box.x + box.width / 2, box.y + box.height / 2);
  await pad.setButton('a', true);
  await pad.page.waitForTimeout(900);
  await pad.frames(2);
  if (!(await pad.page.locator('.inv-ghost').isVisible())) pad.fail('holding A on an item did not pick it up');
  await pad.tilt([0.6, 0, 0, 0], 6);
  await dpadCarriesTheItem(pad);
  await turnsTheDraggedItem(pad);
  await pad.setButton('a', false);
  await pad.frames(3);
  if (await pad.page.locator('.inv-ghost').count()) pad.fail('letting go of A did not drop the item');
  await pad.press('b');
  await pad.frames(3);
}

async function bMidDragPutsThePartBack(pad) {
  const itemsOf = () => pad.page.evaluate(() => {
    const w = window.__ROAM__.state;
    return JSON.stringify(w.vehicles.find((v) => v.id === w.player.vehicleId).items);
  });
  const grab = async () => {
    await pad.press('y');
    await pad.frames(3);
    const box = await pad.page.locator('.inventory-screen .inv-item[data-item-id]:not(.fixed):not(.mounted)').first().boundingBox();
    if (!box) return pad.fail('the inventory shows no item to hold');
    await pad.steerTo(box.x + box.width / 2, box.y + box.height / 2);
    await pad.setButton('a', true);
    await pad.page.waitForTimeout(900);
    await pad.frames(2);
    return true;
  };
  if (!(await grab())) return;
  const before = await itemsOf();
  if (!(await pad.page.locator('.inv-ghost').isVisible())) pad.fail('holding A on an item did not pick it up');
  await pad.tilt([0.6, 0, 0, 0], 4);
  await pad.press('b');
  await pad.frames(2);
  if (await pad.page.locator('.inv-ghost').count()) pad.fail('B mid-drag left the ghost of the held part on screen');
  await pad.setButton('a', false);
  await pad.frames(3);
  if ((await itemsOf()) !== before) pad.fail('letting go of A after B mid-drag changed the truck');
  if (!(await grab())) return;
  if (!(await pad.page.locator('.inv-ghost').isVisible())) pad.fail('after closing mid-drag, holding A on the reopened inventory did not pick the part up');
  await pad.tilt([0.6, 0, 0, 0], 6);
  await pad.setButton('a', false);
  await pad.frames(3);
  if (await pad.page.locator('.inv-ghost').count()) pad.fail('after closing mid-drag, letting go of A did not drop the part');
  await pad.press('b');
  await pad.frames(3);
}

async function partTipClosesWhenTheReticleLeaves(pad) {
  const box = await pad.page.locator('.truck-stack .condition-hit').boundingBox();
  const tip = pad.page.locator('.truck-stack .condition-tip');
  let shown = false;
  for (const down of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    await pad.steerTo(box.x + box.width / 2, box.y + box.height * down);
    await pad.frames(4);
    shown = await tip.isVisible();
    if (shown) break;
  }
  if (!shown) return pad.fail('the reticle on the truck drawing showed no part tip, so its closing went unchecked');
  const view = pad.page.viewportSize();
  await pad.steerTo(view.width * 0.5, view.height * 0.4);
  await pad.frames(6);
  if (await tip.isVisible()) pad.fail('the part tip stayed after the reticle left the truck drawing');
}

async function dpadCarriesTheItem(pad) {
  const ghost = () => pad.page.locator('.inv-ghost').boundingBox();
  const from = await ghost();
  await pad.press('down');
  await pad.frames(4);
  const to = await ghost();
  if (Math.hypot(to.x - from.x, to.y - from.y) < 8) pad.fail('D-pad moved the reticle and left the dragged item behind');
}

async function termTipOpensUnderTheReticle(pad) {
  await pad.page.evaluate(async () => {
    const { TermTip } = await import('/src/ui/quest-text.ts');
    const { TERM_IDS } = await import('/src/data/locals.ts');
    const holder = document.createElement('div');
    holder.id = 'term-fixture';
    holder.style.cssText = 'position:absolute;left:300px;top:200px;z-index:99999;pointer-events:auto';
    holder.innerHTML = `<span class="qt-term" tabindex="0" data-term="${TERM_IDS[0]}">Term</span>`;
    document.querySelector('#ui').append(holder);
    new TermTip(holder);
  });
  const box = await pad.page.locator('#term-fixture .qt-term').boundingBox();
  await pad.steerTo(box.x + box.width / 2, box.y + box.height / 2);
  await pad.frames(6);
  if (!(await pad.page.locator('.term-tip:visible').count())) pad.fail('the reticle on a story term showed no tooltip');
  await pad.page.evaluate(() => document.querySelector('#term-fixture').remove());
}

const STEPS = [startsPadMode, bClosesTipFirst, menuButtonOpensMenu, saveLandsOnFirstSlot, radialSwitchesLights, radialKeepsThePickAsTheStickReturns, radialHonks, dpadStepsSpeed, tipClosesWhenTheReticleLeavesForTheWorld, termTipOpensUnderTheReticle, partTipClosesWhenTheReticleLeaves, radialShowsJournal, dpadZoomsTheMap, driftingTargetsLeaveTheReticle, yOpensInventory, shouldersStepThePanelTabs, keysOpenThePanelOnTheirTabs, heldADragsAnItem, bMidDragPutsThePartBack, menuReachesHelp, optionsKeepsTheReticle, aSetsRoute, rtPlaysTurn, mouseLeavesPadMode, wakingPressOnlyWakes, leavingReleasesTurn];

async function bClosesTipFirst(pad) {
  const tip = pad.page.locator('.panel.tip');
  if (!(await tip.isVisible())) return pad.fail('no tip shows at the start of a new game, so B closing a tip went unchecked');
  const text = await tip.innerText();
  const box = await tip.boundingBox();
  if (box.y + box.height > pad.page.viewportSize().height * 0.4) pad.fail(`the tip reaches the middle of the screen: bottom ${Math.round(box.y + box.height)}`);
  await pad.press('b');
  await pad.frames(3);
  if (await pad.page.evaluate(() => window.__ROAM__.menu.isOpen())) pad.fail('B with a tip open opened the game menu');
  if ((await tip.isVisible()) && (await tip.innerText()) === text) pad.fail('B did not close the open tip');
}

async function menuButtonOpensMenu(pad) {
  await pad.press('menu');
  await pad.frames(3);
  if (!(await pad.page.evaluate(() => window.__ROAM__.menu.isOpen()))) pad.fail('Menu did not open the game menu while a tip was up');
  await pad.frames(10);
  const inMenu = await pad.reticle();
  await pad.press('menu');
  await pad.frames(10);
  const closed = await pad.reticle();
  if (Math.hypot(closed.x - inMenu.x, closed.y - inMenu.y) > 1) pad.fail('closing the menu moved the reticle');
  if (await pad.page.evaluate(() => window.__ROAM__.menu.isOpen())) pad.fail('Menu did not close the game menu');
}

async function saveLandsOnFirstSlot(pad) {
  await pad.press('menu');
  await pad.frames(3);
  for (let i = 0; i < 8 && !(await pad.reticleOn('[data-entry=save]')); i++) await pad.press('down');
  await pad.press('a');
  await pad.frames(4);
  if (!(await pad.reticleOn('.save-row'))) pad.fail('opening Save did not land the reticle on its first slot');
  await pad.shot('save');
  await pad.press('b');
  await pad.frames(3);
  if (await pad.page.evaluate(() => window.__ROAM__.menu.isOpen())) await pad.press('b');
  await pad.frames(2);
}

const STORY_PRESSES = 12;
const WATCH_RETICLE = `(() => {
  const jumps = [];
  const pages = new Set();
  window.__JUMPS__ = jumps;
  window.__PAGES__ = pages;
  let last = null;
  const tick = () => {
    pages.add([...document.querySelectorAll('.quest-screen .qt-line')].at(-1)?.textContent?.slice(0, 40) ?? '');
    const r = document.querySelector('.pad-reticle').getBoundingClientRect();
    const at = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    if (last && Math.hypot(at.x - last.x, at.y - last.y) > 90) {
      const onto = document.elementFromPoint(at.x, at.y)?.closest('button');
      if (!onto?.matches('.quest-choice, .quest-next')) jumps.push((onto?.textContent ?? 'nothing').trim().slice(0, 30));
    }
    last = at;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})()`;

async function storyPagesKeepTheReticle(width, height) {
  const page = await openGame(width, height, '&quest=intro_arrival');
  const pad = new PadDriver(page, `${width}x${height}-story`, failures, { width, height });
  await page.waitForSelector('.quest-next', { timeout: 30000 });
  await pad.press('a');
  await pad.frames(4);
  if (!(await pad.reticleOn('.quest-next'))) pad.fail('the reticle did not land on Next when the story opened');
  await page.evaluate(WATCH_RETICLE);
  for (let i = 0; i < STORY_PRESSES; i++) {
    await pad.press('a');
    await page.waitForTimeout(1200);
  }
  const pages = await page.evaluate(() => window.__PAGES__.size);
  if (pages < 3) pad.fail(`A on Next showed ${pages} story pages in ${STORY_PRESSES} presses`);
  const jumps = await page.evaluate(() => window.__JUMPS__);
  if (jumps.length > 0) pad.fail(`story pages pulled the reticle onto other controls: ${jumps.join(', ')}`);
  await pad.shot('story');
  await page.close();
}

const PARK_BY_OPENING_WRECK = `(() => {
  const s = window.__ROAM__.state;
  const stock = s.salvage.find((x) => x.id.includes('opening'));
  const me = s.vehicles.find((v) => v.id === s.player.vehicleId);
  me.pos = { x: stock.pos.x - stock.radius - 1, y: stock.pos.y };
  me.speed = 0;
  s.player.scavenged.push(stock.id);
})()`;

async function tipStaysOnScreen(pad, width, height) {
  const tip = await pad.page.locator('.panel.tip').boundingBox();
  if (!tip) return pad.fail('the loot screen shows no tip, so the tip placement went unchecked');
  if (tip.y + tip.height > height || tip.x + tip.width > width) pad.fail(`the loot tip leaves the screen: bottom ${Math.round(tip.y + tip.height)} of ${height}`);
}

async function downReachesTakeAll(pad) {
  for (let i = 0; i < 3 && !(await pad.reticleOn('.inv-take-all')); i++) {
    await pad.press('down');
    await pad.frames(4);
  }
  if (!(await pad.reticleOn('.inv-take-all'))) pad.fail('D-pad down from the salvage list did not reach Take all');
}

async function takeAllLeavesTheReticleNear(pad) {
  const reticle = pad.page.locator('.pad-reticle');
  const before = await reticle.boundingBox();
  await pad.press('a');
  await pad.frames(30);
  const after = await reticle.boundingBox();
  const moved = Math.round(Math.hypot(after.x - before.x, after.y - before.y));
  if (moved > 90) pad.fail(`pressing Take all moved the reticle ${moved} px`);
}

async function lootScreenFitsAndReachesTakeAll(width, height) {
  const page = await openGame(width, height);
  const pad = new PadDriver(page, `${width}x${height}-loot`, failures, { width, height });
  await pad.press('b');
  await page.evaluate(PARK_BY_OPENING_WRECK);
  await rtPlaysTurn(pad);
  await page.waitForTimeout(1500);
  await pad.press('x');
  await pad.frames(6);
  await pad.shot('loot');
  await tipStaysOnScreen(pad, width, height);
  await downReachesTakeAll(pad);
  await takeAllLeavesTheReticleNear(pad);
  await page.close();
}

const PARK_BY_BOWL = `(() => {
  const s = window.__ROAM__.state;
  const me = s.vehicles.find((v) => v.id === s.player.vehicleId);
  me.pos = { x: 270.7, y: 1457 };
  me.speed = 0;
})()`;

const STORY_LIMIT = 60;

async function clickThroughStory(pad) {
  for (let i = 0; i < STORY_LIMIT && (await pad.page.locator('.quest-screen').isVisible()); i++) {
    await pad.press('a');
    await pad.page.waitForTimeout(900);
  }
}

const HANG_UP = `(() => {
  window.__ROAM__.state.player.call = null;
  window.__ROAM__.refreshUi();
})()`;

async function enterTown(pad) {
  const town = pad.page.locator('.town-screen h2.quest-place').first();
  for (let i = 0; i < 4 && !(await town.isVisible()); i++) {
    await pad.page.evaluate(HANG_UP);
    await pad.press('x');
    await pad.page.waitForTimeout(1500);
    await clickThroughStory(pad);
  }
  await pad.frames(8);
  return town.isVisible();
}

const ROW_JUMP_PX = 200;
const MARKET_PRESSES = 8;

const OPEN_MARKET = async () => {
  const g = window.__ROAM__;
  const cheats = await import('/src/sim/cheats.ts');
  const { setWorldVar } = await import('/src/sim/quests.ts');
  const { TOWN_SCENES } = await import('/src/data/quests.ts');
  const world = g.state;
  world.player.quests.session = null;
  world.player.quests.live = null;
  for (const scene of TOWN_SCENES) setWorldVar(world, scene.gate, true);
  g.apply(cheats.teleport(world, cheats.placeSpot(world, 'bowl')));
  g.hud.tips.setOn(false);
  g.screens.town.open();
  document.querySelector('.town-page [data-town-go="market"]').click();
};

async function marketListScrollsBeforeLeaving(width, height) {
  const page = await openGame(width, height);
  const pad = new PadDriver(page, `${width}x${height}-market`, failures, { width, height });
  await pad.press('x');
  await page.evaluate(OPEN_MARKET);
  await pad.frames(20);
  await walkTheMarketList(pad);
  await page.close();
}

async function walkTheMarketList(pad) {
  const row = pad.page.locator('.town-page button', { hasText: '+1' }).first();
  const first = await row.boundingBox();
  await pad.steerTo(first.x + first.width / 2, first.y + first.height / 2);
  await pad.frames(4);
  let last = await pad.reticle();
  for (let i = 0; i < MARKET_PRESSES; i++) {
    await pad.press('down');
    await pad.frames(4);
    const now = await pad.reticle();
    const moved = Math.hypot(now.x - last.x, now.y - last.y);
    if (moved > ROW_JUMP_PX) return pad.fail(`D-pad down in the market list jumped ${Math.round(moved)} px`);
    last = now;
  }
  const scrolled = await row.evaluate((node) => {
    for (let at = node.parentElement; at; at = at.parentElement) if (at.scrollTop > 0) return true;
    return false;
  });
  if (!scrolled) pad.fail('D-pad down never scrolled the market list');
}

async function townPageLandsTheReticle(width, height) {
  const page = await openGame(width, height);
  const pad = new PadDriver(page, `${width}x${height}-town`, failures, { width, height });
  await pad.press('b');
  await page.evaluate(PARK_BY_BOWL);
  await rtPlaysTurn(pad);
  await page.waitForTimeout(1500);
  if (!(await enterTown(pad))) pad.fail('X never opened the town screen');
  await pad.press('down');
  await pad.press('a');
  await pad.frames(8);
  await pad.shot('town');
  await page.waitForTimeout(4000);
  const story = await page.locator('.quest-screen').isVisible();
  if (!(await pad.reticleOn(story ? '.quest-next, .quest-choice' : 'button'))) pad.fail(`opening a town ${story ? 'story did not land the reticle on Next or a reply' : 'page left the reticle on no control'}`);
  await page.close();
}

const OPEN_A_CALL = `(() => {
  const s = window.__ROAM__.state;
  const other = s.vehicles.find((v) => v.id !== s.player.vehicleId);
  s.player.call = { with: other.id, topic: null, node: 'demand', vars: {}, line: { line: 'marshalRepeat', vars: {} }, group: null, asked: [] };
})()`;

async function callLandsOnFirstReply(width, height) {
  const page = await openGame(width, height);
  const pad = new PadDriver(page, `${width}x${height}-call`, failures, { width, height });
  await pad.press('b');
  await pad.frames(10);
  const resting = await pad.reticle();
  await page.evaluate(OPEN_A_CALL);
  await pad.frames(15);
  const waiting = await pad.reticle();
  if (Math.hypot(waiting.x - resting.x, waiting.y - resting.y) > 1) pad.fail('a call that was not drawn yet moved the reticle');
  await page.evaluate(() => window.__ROAM__.refreshUi());
  await pad.frames(30);
  await pad.shot('call');
  if (!(await pad.reticleOn('.dialogue-option'))) pad.fail('an opening call did not land the reticle on its first reply');
  await page.close();
}

async function openGame(width, height, extra = '') {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.addInitScript(FAKE_PAD);
  await page.goto(playUrl(url) + extra);
  await page.waitForFunction(() => window.__ROAM__, null, { timeout: BOOT_LIMIT_MS });
  await page.waitForSelector('#boot', { state: 'detached', timeout: BOOT_LIMIT_MS });
  await page.waitForTimeout(1500);
  return page;
}

async function check(width, height) {
  const page = await openGame(width, height);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  const pad = new PadDriver(page, `${width}x${height}`, failures, { width, height });
  for (const step of STEPS) await step(pad);
  for (const e of errors) pad.fail(`page error: ${e.split('\n')[0]}`);
  await page.close();
  await storyPagesKeepTheReticle(width, height);
  await lootScreenFitsAndReachesTakeAll(width, height);
  await townPageLandsTheReticle(width, height);
  await marketListScrollsBeforeLeaving(width, height);
  await callLandsOnFirstReply(width, height);
}

mkdirSync(out, { recursive: true });
const failures = [];
const { browser } = await launchChromium(chromium, process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
for (const [width, height] of sizes) await check(width, height);
await browser.close();
if (failures.length > 0) {
  console.error(`FAIL\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`pad check passed at ${sizes.map((s) => s.join('x')).join(', ')}; screenshots in ${out}`);
