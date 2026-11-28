import { chromium } from 'playwright';
import { playUrl } from './game-url.mjs';
import { emulateWebGL2Floor } from './gpu-floor.mjs';
import { launchSoftwareChromium } from './gpu.mjs';

export const MISSING_GROUND_GATE = 0.05;
export const NIGHT_TURNS = 3;
const NIGHT_HOUR = 3;
const SETTLE_MS = 1500;
const SETTLE_FRAMES = 3;
const SENTINEL = 0xff00ff;
const GROUND_SAMPLE = 0.22;
const NEW_GAME_SETTINGS = { damage: 1, fuelUse: 1, supplyUse: 1, enemyGearGrowth: 1 };

const isNight = (page) => page.evaluate(async () => {
  const { sunAt } = await import('/src/sim/sun.ts');
  return !sunAt(window.__ROAM__.state.turn);
});

export const lightUpNight = (page) => page.evaluate(async (hour) => {
  const cheats = await import('/src/sim/cheats.ts');
  const { NPCS } = await import('/src/data/npcs.ts');
  const { BEAM_CAP } = await import('/src/three/render/daylight.ts');
  const { nearestSitePad } = await import('/src/sim/sites.ts');
  const { atlasOf } = await import('/src/sim/atlas.ts');
  const { CHAOS_HIGHWAY } = await import('/src/data/modes.ts');
  const g = window.__ROAM__;
  const OFF_PAD = 6;
  const kinds = g.state.chaosHighway ? Object.keys(CHAOS_HIGHWAY.cards) : Object.keys(NPCS);
  let w = cheats.skipToHour(g.state, hour);
  let atSite = false;
  try {
    const me = w.vehicles.find((v) => v.id === w.player.vehicleId);
    const { site, pad } = nearestSitePad(atlasOf(w.terrain), me.pos);
    const away = Math.hypot(pad.x - site.pos.x, pad.y - site.pos.y) || 1;
    w = cheats.teleport(w, { x: pad.x + ((pad.x - site.pos.x) / away) * OFF_PAD, y: pad.y + ((pad.y - site.pos.y) / away) * OFF_PAD });
    atSite = true;
  } catch {}
  for (let i = 0; i <= BEAM_CAP; i++) w = cheats.spawnNear(w, kinds[i % kinds.length], false);
  g.apply({ ...w, player: { ...w.player, headlights: true } });
  return atSite;
}, NIGHT_HOUR);

const groundRows = (page) => page.evaluate(() => window.__gpuRows ?? []);

const unlinkedPrograms = (page) => page.evaluate(() => {
  const g = window.__ROAM__;
  const gl = g.renderer.getContext();
  const programs = g.renderer.info.programs;
  const problems = programs.filter((p) => !gl.getProgramParameter(p.program, gl.LINK_STATUS)).map((p) => `program ${p.name || p.cacheKey.slice(p.cacheKey.lastIndexOf('}') + 1)} did not link`);
  if (!programs.some((p) => p.cacheKey.includes('|roads'))) problems.push('no ground program found');
  return problems;
});

const overFloor = (page) => page.evaluate(() => (window.__gpuFloor ?? []).splice(0).map((r) => `${r.ground ? 'ground' : 'a'} program needs ${r.kind === 'rows' ? `${r.rows} ${r.stage} uniform rows (floor ${r.stage === 'fragment' ? 224 : 256})` : `${r.units} texture units`}`));

export const missingGroundShare = (page) => page.evaluate(([sentinel, sample]) => {
  const g = window.__ROAM__;
  const canvas = g.renderer.domElement;
  const renderWithBackground = () => {
    const background = g.scene.background.getHex();
    g.scene.background.setHex(sentinel);
    const copy = new OffscreenCanvas(canvas.width, canvas.height);
    try {
      try { g.shaders.drawScene(); } catch {}
      copy.getContext('2d').drawImage(canvas, 0, 0);
    } finally {
      g.scene.background.setHex(background);
    }
    return copy.getContext('2d').getImageData(0, 0, copy.width, copy.height);
  };
  const truckOnCanvas = () => {
    const v = g.state.vehicles.find((x) => x.id === g.state.player.vehicleId);
    const at = g.debugScreenOf(v.pos.x, v.pos.y);
    const rect = canvas.getBoundingClientRect();
    const scale = canvas.width / rect.width;
    return { x: (at.x - rect.left) * scale, y: (at.y - rect.top) * scale };
  };
  const isSentinel = (data, i) => data[i] > 200 && data[i + 1] < 60 && data[i + 2] > 200;
  const shareInEllipse = (image, c, r) => {
    let inside = 0;
    let hits = 0;
    for (let y = Math.max(0, Math.floor(c.y - r)); y < Math.min(image.height, c.y + r); y += 2) {
      for (let x = Math.max(0, Math.floor(c.x - r)); x < Math.min(image.width, c.x + r); x += 2) {
        if ((x - c.x) ** 2 + (y - c.y) ** 2 > r * r) continue;
        inside++;
        if (isSentinel(image.data, (y * image.width + x) * 4)) hits++;
      }
    }
    return inside === 0 ? 1 : hits / inside;
  };
  const image = renderWithBackground();
  return shareInEllipse(image, truckOnCanvas(), sample * image.height);
}, [SENTINEL, GROUND_SAMPLE]);

const settle = async (page) => {
  await page.waitForTimeout(SETTLE_MS);
  await page.evaluate((frames) => new Promise((done) => {
    let left = frames;
    const next = () => (--left > 0 ? requestAnimationFrame(next) : done());
    requestAnimationFrame(next);
  }), SETTLE_FRAMES);
};

const NIGHT_TURN_FACTOR = 3;

const PANEL_CHECK_MS = 1000;

export const waitForTurnDismissingPanels = async (page, turnDone, arg, limitMs) => {
  const deadline = limitMs === 0 ? Infinity : Date.now() + limitMs;
  for (;;) {
    const left = deadline - Date.now();
    const done = await page.waitForFunction(turnDone, arg, { timeout: Math.max(1, Math.min(PANEL_CHECK_MS, left)), polling: 50 }).then(() => true, (e) => {
      if (left <= PANEL_CHECK_MS) throw e;
      return false;
    });
    if (done) return;
    await page.keyboard.press('Escape');
    await page.evaluate(endTurnIfNotPlayed, arg);
  }
};

const endTurnIfNotPlayed = (turn) => {
  const g = window.__ROAM__;
  if (g.state.turn < turn) void g.endTurn();
};

export const playNightTurns = async (page, turns, turnLimitMs) => {
  const endTurn = () => page.evaluate(() => void window.__ROAM__.endTurn());
  for (let i = 0; i < turns; i++) {
    if (await page.evaluate(() => window.__ROAM__.state.call !== null)) await page.keyboard.press('Escape');
    const next = await page.evaluate(() => window.__ROAM__.state.turn + 1);
    await endTurn();
    await waitForTurnDismissingPanels(page, (turn) => window.__ROAM__.state.turn >= turn, next, turnLimitMs * NIGHT_TURN_FACTOR);
  }
};

export const collectGarbage = async (page) => {
  const session = await page.context().newCDPSession(page);
  await session.send('HeapProfiler.collectGarbage').catch(() => {});
  await session.detach().catch(() => {});
};

const reloadPage = async (page) => {
  await collectGarbage(page);
  return page.reload().catch((e) => (/ERR_ABORTED/.test(e.message) ? page.reload() : Promise.reject(e)));
};

export const waitForGame = async (page, bootLimitMs) => {
  await page.waitForFunction(() => window.__ROAM__?.state, null, { timeout: bootLimitMs }).catch((cause) => {
    throw new Error(`the boot screen stayed up for ${bootLimitMs} ms before the game state existed`, { cause });
  });
  await page.waitForSelector('#boot', { state: 'detached', timeout: bootLimitMs }).catch(async (cause) => {
    const shown = await page.evaluate(() => document.querySelector('#boot')?.textContent?.replace(/\s+/g, ' ').trim() ?? '').catch(() => '');
    throw new Error(`the boot screen stayed up for ${bootLimitMs} ms, showing "${shown}"`, { cause });
  });
};

export async function startNewGame(page, mode, bootLimitMs) {
  await page.evaluate(async ([mode, settings]) => {
    const { SAVE_KEY } = await import('/src/three/save.ts');
    const { requestBoot } = await import('/src/three/save-slots.ts');
    requestBoot(sessionStorage, SAVE_KEY, { new: { mode, settings }, intro: false });
  }, [mode, NEW_GAME_SETTINGS]);
  await page.reload({ waitUntil: 'commit' });
  await waitForGame(page, bootLimitMs);
}

const PAUSE_SETTLE_MS = 500;

const loseContext = (page) =>
  page.evaluate(() => {
    const gl = window.__ROAM__.renderer.getContext();
    window.__loseContext = gl.getExtension('WEBGL_lose_context');
    window.__loseContext.loseContext();
    return gl.isContextLost();
  });

const restoreContext = (page) => page.evaluate(() => window.__loseContext.restoreContext());

const loseAndRestore = async (page, mode, shot, check, problems) => {
  const errors = [];
  const onError = (e) => errors.push(e.stack ?? e.message);
  page.on('pageerror', onError);
  if (!(await loseContext(page))) problems.push(`${mode}: the context did not report itself lost`);
  await page.keyboard.press('i');
  await page.waitForTimeout(PAUSE_SETTLE_MS);
  const turn = await page.evaluate(() => window.__ROAM__.state.turn);
  await page.waitForTimeout(1500);
  const held = await page.evaluate(() => window.__ROAM__.state.turn);
  if (held !== turn) problems.push(`${mode}: the turn advanced from ${turn} to ${held} while the context was lost`);
  await restoreContext(page);
  await page.waitForTimeout(4000);
  await page.screenshot({ path: shot.replace(/\.png$/, '-restored-inventory.png') });
  await page.keyboard.press('Escape');
  await check('a restored context');
  page.off('pageerror', onError);
  for (const e of errors) problems.push(`${mode} after a restored context: page error ${e.split('\n')[0]}`);
};

export async function checkNightGround(page, { mode, shot, bootLimitMs, turnLimitMs, nightTurns }) {
  const problems = [];
  const check = async (step) => {
    await settle(page);
    const share = await missingGroundShare(page);
    console.log(`night ${mode} at ${step}: missing ground share ${share.toFixed(3)}`);
    if (share > MISSING_GROUND_GATE) problems.push(`ground missing in ${mode} at ${step}: magenta share ${share.toFixed(2)}`);
    const rows = await groundRows(page);
    for (const r of rows) console.log(`night ${mode} at ${step}: ground ${r.name || 'program'}: fragment ${r.fragment}, vertex ${r.vertex}`);
    if (rows.length === 0) problems.push(`${mode} at ${step}: no ground program rows were measured`);
    for (const p of [...(await unlinkedPrograms(page)), ...(await overFloor(page))]) problems.push(`${mode} at ${step}: ${p}`);
  };
  const atSite = await lightUpNight(page);
  if (!atSite) console.log(`night ${mode}: site pool not reached, no town gate to stand at`);
  await check('the night peak');
  if (nightTurns > 0) {
    await playNightTurns(page, nightTurns, turnLimitMs);
    await check('night turns');
  }
  await loseAndRestore(page, mode, shot, check, problems);
  await page.screenshot({ path: shot.replace(/\.png$/, '-restored.png') });
  await reloadPage(page);
  await waitForGame(page, bootLimitMs);
  if (!(await isNight(page))) await lightUpNight(page);
  await check('a reload at night');
  await page.screenshot({ path: shot });
  return problems;
}

const HIGHWAY_ATTEMPTS = 6;
const HIGHWAY_PAUSE_MS = 30000;
const CRASHED = /crashed|boot screen stayed up/;

export async function checkHighwayNightInSoftware(url, options) {
  let problems = [];
  for (let attempt = 1; attempt <= HIGHWAY_ATTEMPTS; attempt++) {
    problems = await tryHighwayNightInSoftware(url, options);
    if (!problems.some((p) => CRASHED.test(p))) return problems;
    console.log(`The software browser crashed in Chaos Highway on attempt ${attempt}.`);
    await new Promise((done) => setTimeout(done, HIGHWAY_PAUSE_MS * attempt));
  }
  return problems;
}

async function tryHighwayNightInSoftware(url, { shot, bootLimitMs }) {
  const { browser } = await launchSoftwareChromium(chromium);
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  if (bootLimitMs === 0) page.setDefaultTimeout(0);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  page.on('crash', () => errors.push('the software browser crashed in Chaos Highway'));
  try {
    await emulateWebGL2Floor(page);
    await page.goto(playUrl(url));
    await waitForGame(page, bootLimitMs);
    await startNewGame(page, 'chaosHighway', bootLimitMs);
    const problems = await checkNightGround(page, { mode: 'chaosHighway', shot, bootLimitMs, turnLimitMs: 0, nightTurns: 0 });
    return [...errors, ...problems];
  } catch (e) {
    return [...errors, `the Chaos Highway night check stopped: ${e.message}`];
  } finally {
    await browser.close();
  }
}
