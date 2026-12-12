import { mkdirSync } from 'node:fs';
import { chromium, firefox, webkit } from 'playwright';
import { launchChromium } from './gpu.mjs';
import { playUrl } from './game-url.mjs';
import { startRangeHost } from './range-host.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const only = arg('only', '');
const buildDir = arg('build', '');
const hostMode = arg('host', buildDir ? 'range' : '');
const SLOW_PACK_BYTES_PER_SECOND = 400000;
const CUT_FILE = 'models/base_sorokonoga_rear.glb';
const RELOAD_STEPS = ['building the renderer', 'baking the ground', 'painting the ground texture', 'building the road field', 'shaping the land', 'building the HUD', 'uploading', 'compiling the shaders'];
const NEEDS_BUILD = ['reloadedStart', 'reloadedThrice', 'brokenSlice'];
if (NEEDS_BUILD.includes(only) && !buildDir) throw new Error(`${only} reloads a built game, and the dev server serves no packs. Pass --build <dir> with a built dist.`);
let host = null;
let url = arg('url', 'http://localhost:5173');
const startHost = async (options) => {
  host = await startRangeHost(buildDir, options);
  url = host.url;
};
const ENGINES = { chromium, firefox, webkit };
const engine = arg('browser', 'chromium');
if (!ENGINES[engine]) throw new Error(`Unknown --browser ${engine}. Use chromium, firefox or webkit.`);
if (hostMode && hostMode !== 'range') throw new Error(`Unknown --host ${hostMode}. Use range.`);
const SHOT_PREFIX = engine === 'chromium' ? '.playtest/boot-' : `.playtest/boot-${engine}-`;
const timeoutsOff = process.env.TEST_TIMEOUTS === 'off';
const UNREACHABLE_TEXT = 'The game files did not arrive. Check your connection.';
const BOOT_LIMIT_MS = timeoutsOff ? 0 : 60000;
const SLOW_MS = 1500;
const VIEWPORTS = [
  { name: 'wide', width: 1280, height: 800 },
];
const FAILED_CODE_TEXT = 'The game failed to load. Check your connection and reload the page.';
const START_TEXT = {
  en: 'The game could not start in this browser. Update the browser or try another one.',
  ru: 'Игра не загрузилась. Откройте игру в другом браузере.',
};
const STALL_LIMIT_MS = 300000;

const problems = [];
const expect = (ok, message) => {
  if (!ok) problems.push(message);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
};

const WATCH = () => {
  window.__bootLog = [];
  const read = () => {
    const boot = document.getElementById('boot');
    if (!boot) return null;
    const bar = boot.querySelector('[role=progressbar]');
    return {
      now: bar.getAttribute('aria-valuenow'),
      max: bar.getAttribute('aria-valuemax'),
      stage: boot.querySelector('.boot-stage').textContent,
      hidden: boot.hidden,
      segments: [...boot.querySelectorAll('.boot-seg')].map((s) => s.className.replace('boot-seg ', '')),
    };
  };
  let last = '';
  window.__retryNote = null;
  const note = () => {
    const retry = document.querySelector('#boot .boot-note');
    if (retry) window.__retryNote = retry.textContent;
    const state = read();
    const key = JSON.stringify(state);
    if (key === last) return;
    last = key;
    window.__bootLog.push(state);
  };
  new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  document.addEventListener('DOMContentLoaded', note);
};

async function slow(page) {
  const delay = async (route) => {
    await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
    await route.continue().catch(() => {});
  };
  await page.route('**/sfx/**', delay);
  await page.route('**/maps/**', delay);
}

async function open(browser, viewport, errors) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  if (timeoutsOff) page.setDefaultTimeout(0);
  await page.addInitScript(WATCH);
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  return page;
}

async function shot(page, path) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await page.screenshot({ path });
    } catch (err) {
      if (attempt === 3) throw err;
      await page.waitForTimeout(1000);
    }
  }
}

const bootLog = (page) => page.evaluate(() => window.__bootLog.filter(Boolean));
const stages = (log) => log.map((s) => s.stage).join(' | ');

async function cleared(page) {
  await page.waitForFunction(() => window.__ROAM__, null, { timeout: BOOT_LIMIT_MS });
  await page.waitForFunction(() => !document.getElementById('boot'), null, { timeout: BOOT_LIMIT_MS });
  expect(await page.evaluate(() => document.querySelectorAll('canvas').length > 0), 'a canvas is on the page after boot');
}

async function reportReachable(page, viewport, surface) {
  const corner = page.locator('#report .feedback summary');
  await corner.waitFor({ state: 'visible', timeout: BOOT_LIMIT_MS });
  const covered = () => page.evaluate((selector) => {
    const target = document.querySelector(selector);
    const box = target.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return !target.contains(top);
  }, '#report .feedback summary');
  expect(!(await covered()), `${viewport.name}: ${surface}: the report corner is on top`);
  await corner.click();
  await page.locator('#report .feedback details button').first().click();
  const form = page.locator('#report .feedback-form');
  await form.waitFor({ state: 'visible' });
  const formOnTop = await page.evaluate(() => {
    const box = document.querySelector('#report .feedback-form').getBoundingClientRect();
    return document.querySelector('#report .feedback-form').contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  expect(formOnTop, `${viewport.name}: ${surface}: the report form opens above the surface`);
  await shot(page, `${SHOT_PREFIX}report-${surface}-${viewport.name}.png`);
  await page.keyboard.press('Escape');
  expect((await form.count()) === 0, `${viewport.name}: ${surface}: Escape closes the report form`);
}

async function freshGame(browser, viewport) {
  const errors = [];
  const page = await open(browser, viewport, errors);
  await slow(page);
  await page.goto(playUrl(url));
  await page.waitForSelector('#boot [role=progressbar]');
  await page.waitForFunction(() => document.querySelector('#boot .boot-seg.running') && document.querySelector('[role=progressbar]').getAttribute('aria-valuenow') !== null);
  await shot(page, `${SHOT_PREFIX}${viewport.name}-loading.png`);
  await reportReachable(page, viewport, 'boot');
  const mid = await page.evaluate(() => {
    const bar = document.querySelector('#boot [role=progressbar]');
    return { now: Number(bar.getAttribute('aria-valuenow')), max: Number(bar.getAttribute('aria-valuemax')), running: document.querySelectorAll('#boot .boot-seg.running').length };
  });
  expect(mid.now < mid.max, `${viewport.name}: the bar is not full mid-boot (${mid.now} of ${mid.max})`);
  expect(mid.running > 0, `${viewport.name}: a running segment shows mid-boot`);
  await cleared(page);
  const log = await bootLog(page);
  const values = log.map((s) => Number(s.now)).filter((n) => !Number.isNaN(n));
  expect(values.every((v, i) => i === 0 || (v >= values[i - 1] && v - values[i - 1] <= 3)), `${viewport.name}: the bar never falls and rises by whole steps (${[...new Set(values)].join(",")})`);
  expect(stages(log).includes('Starting a new game'), `${viewport.name}: the fresh game reads "Starting a new game"`);
  expect(stages(log).includes('Reading the map'), `${viewport.name}: the map step shows its name`);
  expect(!/sounds/i.test(stages(log)), `${viewport.name}: the boot screen never waits on sounds`);
  expect(await page.evaluate(() => !document.body.innerText.includes('The game crashed')), `${viewport.name}: no crash screen`);
  await shot(page, `${SHOT_PREFIX}${viewport.name}-playing.png`);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#report .feedback')).display === 'none'), `${viewport.name}: the page report corner is hidden in play`);
  const turn = await page.evaluate(() => window.__ROAM__.state.turn);
  await page.evaluate(() => window.__ROAM__.endTurn());
  await page.waitForFunction((from) => window.__ROAM__.state.turn > from || document.body.innerText.includes('The game crashed'), turn, { timeout: BOOT_LIMIT_MS });
  expect(await page.evaluate(() => !document.body.innerText.includes('The game crashed')), `${viewport.name}: no crash screen after the first turn`);
  expect(errors.length === 0, `${viewport.name}: no page errors ${errors.join('; ')}`);
  return page;
}

async function savedGame(page, viewport) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  await page.evaluate(() => (window.__bootLog = []));
  await page.reload();
  await cleared(page);
  const log = await bootLog(page);
  expect(stages(log).includes('Loading your save'), `${viewport.name}: a saved game reads "Loading your save"`);
  expect(errors.length === 0, `${viewport.name}: reload has no page errors`);
}

async function rescue(browser, viewport) {
  const errors = [];
  const page = await open(browser, viewport, errors);
  page.on('dialog', (d) => { errors.push(`native ${d.type()} dialog: ${d.message()}`); d.dismiss(); });
  await page.goto(playUrl(url));
  await cleared(page);
  await page.evaluate(async () => {
    const [{ name }] = (await indexedDB.databases()).filter((d) => d.name?.startsWith('roam'));
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('saves', 'readwrite');
      tx.objectStore('saves').put({ format: { major: 9999, minor: 0 }, savedAt: Date.now(), world: {} }, 'auto');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await page.waitForSelector('#ui .save-screen', { state: 'visible', timeout: BOOT_LIMIT_MS });
  expect(await page.evaluate(() => document.getElementById('boot').hidden), `${viewport.name}: #boot is hidden while the rescue panel waits`);
  await shot(page, `${SHOT_PREFIX}${viewport.name}-rescue.png`);
  await reportReachable(page, viewport, 'rescue');
  await page.getByRole('button', { name: 'New game' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await cleared(page);
  const log = await bootLog(page);
  expect(stages(log).includes('Starting a new game'), `${viewport.name}: #boot returns after the choice and reads "Starting a new game"`);
  expect(errors.length === 0, `${viewport.name}: rescue has no page errors ${errors.join('; ')}`);
  await page.context().close();
}

async function startMenu(browser, viewport) {
  const errors = [];
  const page = await open(browser, viewport, errors);
  page.on('dialog', (d) => { errors.push(`native ${d.type()} dialog: ${d.message()}`); d.dismiss(); });
  const continueOff = () => page.getByRole('button', { name: 'Continue' }).getAttribute('aria-disabled');
  await page.goto(url);
  await page.waitForSelector('#ui .start-menu', { state: 'visible', timeout: BOOT_LIMIT_MS });
  expect(await page.evaluate(() => document.getElementById('boot').hidden), `${viewport.name}: #boot is hidden while the start menu waits`);
  expect((await continueOff()) === 'true', `${viewport.name}: Continue is off with no save`);
  expect((await page.getByRole('button', { name: 'Load', exact: true }).getAttribute('aria-disabled')) === 'true', `${viewport.name}: Load is off with no save`);
  await shot(page, `${SHOT_PREFIX}${viewport.name}-start-menu.png`);
  await reportReachable(page, viewport, 'start-menu');
  await page.getByRole('button', { name: 'New game' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  expect((await page.locator('.confirm-dialog').count()) === 0, `${viewport.name}: Start with no autosave asks nothing`);
  await cleared(page);
  expect(stages(await bootLog(page)).includes('Starting a new game'), `${viewport.name}: New game from the start menu reads "Starting a new game"`);
  expect(errors.length === 0, `${viewport.name}: start menu has no page errors ${errors.join('; ')}`);
  await page.evaluate(() => (window.__bootLog = []));
  await page.reload();
  await page.waitForSelector('#ui .start-menu', { state: 'visible', timeout: BOOT_LIMIT_MS });
  expect((await continueOff()) === null, `${viewport.name}: Continue is on with a save`);
  expect((await page.locator('#start-save').textContent()).includes('Autosave'), `${viewport.name}: the caption names the save Continue resumes`);
  await page.getByRole('button', { name: 'Load', exact: true }).click();
  expect((await page.locator('.save-panel .save-row[data-slot^="auto-"]').count()) === 1, `${viewport.name}: Load lists the autosave`);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await cleared(page);
  expect(stages(await bootLog(page)).includes('Loading your save'), `${viewport.name}: Continue reads "Loading your save"`);
  expect(errors.length === 0, `${viewport.name}: the start menu has no page errors ${errors.join('; ')}`);
  await page.context().close();
}

async function failedMap(browser, viewport) {
  const page = await open(browser, viewport, []);
  await page.route('**/maps/**', (route) => route.fulfill({ status: 404, body: 'gone' }));
  await page.goto(playUrl(url));
  await page.waitForFunction(() => document.body.innerText.includes('Map file'), null, { timeout: BOOT_LIMIT_MS });
  await shot(page, `${SHOT_PREFIX}${viewport.name}-map-failed.png`);
  await reportReachable(page, viewport, 'map-failed');
  const state = await page.evaluate(() => ({
    mapSegment: document.querySelectorAll('#boot .boot-seg')[1]?.className,
    failed: document.getElementById('boot').classList.contains('failed'),
    running: document.querySelectorAll('#boot .boot-seg.running').length,
    animated: [...document.querySelectorAll('#boot .boot-seg.running')].some((s) => getComputedStyle(s).animationName !== 'none'),
  }));
  expect(state.mapSegment?.includes('failed'), `${viewport.name}: the map segment is failed`);
  expect(state.failed && !state.animated, `${viewport.name}: nothing animates after the map failed`);
  await page.context().close();
}

async function unreachable(browser, viewport) {
  const page = await open(browser, viewport, []);
  let blocked = true;
  await page.route('**/maps/**', (route) => (blocked ? route.abort('failed') : route.continue()));
  await page.goto(playUrl(url));
  await page.waitForSelector('#boot .boot-retry', { timeout: BOOT_LIMIT_MS });
  await shot(page, `${SHOT_PREFIX}${viewport.name}-unreachable.png`);
  const state = await page.evaluate(() => ({
    crash: document.querySelector('.crash-screen') !== null,
    stage: document.querySelector('#boot .boot-stage').textContent,
    focused: document.activeElement?.classList.contains('boot-retry'),
  }));
  expect(!state.crash, `${viewport.name}: an unreachable map shows no crash screen`);
  expect(state.stage === UNREACHABLE_TEXT, `${viewport.name}: the stage line says the files did not arrive`);
  expect(state.focused, `${viewport.name}: Try again has focus`);
  await reportReachable(page, viewport, 'unreachable');
  blocked = false;
  await page.locator('#boot .boot-retry').click();
  await page.waitForSelector('#ui .start-menu, #boot[data-adopted] .boot-seg.done', { timeout: BOOT_LIMIT_MS });
  await page.context().close();
}

async function flakyMap(browser, viewport) {
  const errors = [];
  const page = await open(browser, viewport, errors);
  let dropped = false;
  await page.route('**/maps/**', (route) => {
    if (dropped) return route.continue();
    dropped = true;
    return route.abort('failed');
  });
  await page.goto(playUrl(url));
  await cleared(page);
  expect(dropped, `${viewport.name}: the first map request was dropped`);
  expect((await page.$('#boot .boot-retry')) === null, `${viewport.name}: a single dropped request offers no retry`);
  expect(errors.length === 0, `${viewport.name}: a single dropped request has no page errors ${errors.join('; ')}`);
  await page.context().close();
}

async function soundsLater(browser, viewport) {
  const errors = [];
  const page = await open(browser, viewport, errors);
  const held = [];
  await page.route('**/sfx/**', (route) => held.push(route));
  await page.goto(playUrl(url));
  await cleared(page);
  expect(await page.evaluate(() => !document.body.innerText.includes('The game crashed')), `${viewport.name}: held sounds show no crash screen`);
  expect(await page.evaluate(() => performance.getEntriesByName('roam:sounds').length === 0), `${viewport.name}: the game started before any sound arrived`);
  expect(errors.length === 0, `${viewport.name}: held sounds cause no page errors ${errors.join('; ')}`);
  await page.unroute('**/sfx/**');
  await Promise.all(held.map((route) => route.continue().catch(() => {})));
  await page.waitForFunction(() => performance.getEntriesByName('roam:sounds').length > 0, null, { timeout: BOOT_LIMIT_MS });
  expect(true, `${viewport.name}: the sounds arrive after start`);
  await page.context().close();
}

async function failedCode(browser, viewport) {
  const page = await open(browser, viewport, []);
  await page.route('**/src/three/main.ts*', (route) => route.abort());
  await page.goto(playUrl(url));
  await page.waitForSelector('#boot.failed', { timeout: BOOT_LIMIT_MS });
  await shot(page, `${SHOT_PREFIX}${viewport.name}-code-failed.png`);
  const stage = await page.textContent('#boot .boot-stage');
  const valuetext = await page.getAttribute('#boot [role=progressbar]', 'aria-valuetext');
  expect(stage === FAILED_CODE_TEXT && valuetext === FAILED_CODE_TEXT, `${viewport.name}: a failed game module shows the failure text`);
  await page.context().close();
}

async function brokenCode(browser, viewport, language) {
  const page = await open(browser, viewport, []);
  await page.addInitScript((value) => localStorage.setItem('roam.lang', value), language);
  await page.route('**/src/three/main.ts*', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: 'let x = ;' }));
  await page.goto(playUrl(url));
  await page.waitForSelector('#boot.failed', { timeout: BOOT_LIMIT_MS });
  await shot(page, `${SHOT_PREFIX}${viewport.name}-code-broken-${language}.png`);
  const stage = await page.textContent('#boot .boot-stage');
  const detail = await page.textContent('#boot .boot-steps');
  expect(stage === START_TEXT[language], `${viewport.name}: broken game code says the game could not start (${language})`);
  expect(detail.includes('SyntaxError'), `${viewport.name}: broken game code shows the error message (${language})`);
  await page.context().close();
}

async function stalledMap(browser, viewport) {
  const page = await open(browser, viewport, []);
  const posts = [];
  page.on('request', (request) => request.method() === 'POST' && posts.push(request.url()));
  await page.route('**/maps/**', () => {});
  await page.goto(playUrl(url));
  await page.waitForSelector('.crash-screen', { timeout: timeoutsOff ? 0 : STALL_LIMIT_MS });
  await shot(page, `${SHOT_PREFIX}${viewport.name}-map-stalled.png`);
  const title = await page.textContent('.crash-title');
  const focused = await page.evaluate(() => document.activeElement?.textContent);
  expect(title === 'Road Machiners could not download its files', `${viewport.name}: a stalled map shows the connection notice`);
  expect(focused === 'Reload', `${viewport.name}: Reload has focus after a stalled map`);
  expect(posts.length === 0, `${viewport.name}: a stalled map sends no report ${posts.join(', ')}`);
  await reportReachable(page, viewport, 'map-stalled');
  await page.context().close();
}

async function hungSaves(browser, viewport) {
  const page = await open(browser, viewport, []);
  const warnings = [];
  page.on('console', (message) => message.type() === 'warning' && warnings.push(message.text()));
  await page.addInitScript(() => {
    indexedDB.open = () => ({});
  });
  await page.goto(url);
  await page.waitForSelector('#ui .start-menu', { state: 'visible', timeout: BOOT_LIMIT_MS });
  expect(warnings.some((text) => text.includes('Saves go to local storage')), `${viewport.name}: a silent IndexedDB open falls back to local storage`);
  await page.context().close();
}

const FIREFOX_LOST = 'A mutation operation was attempted on a database that did not allow mutations.';
const SAVE_FAILED_TEXT = 'The game could not save.';

const BREAKABLE_PUT = (message) => {
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    if (window.__breakPut === 'once') window.__breakPut = null;
    else if (window.__breakPut !== 'always') return put.apply(this, args);
    throw new DOMException(message, 'InvalidStateError');
  };
};

async function storedSlot(page, slot) {
  return page.evaluate(async (wanted) => {
    const names = (await indexedDB.databases()).map((d) => d.name).filter((name) => name === 'roam.save');
    if (names.length === 0) return null;
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open(names[0]);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const envelope = await new Promise((resolve, reject) => {
      const read = db.transaction('saves', 'readonly').objectStore('saves').get(wanted);
      read.onsuccess = () => resolve(read.result ?? null);
      read.onerror = () => reject(read.error);
    });
    db.close();
    return envelope ? `${envelope.world?.seed}:${envelope.world?.turn}` : null;
  }, slot);
}

const localSaves = (page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((key) => key === 'roam.save' || key.startsWith('roam.save:')).map((key) => [key, ((world) => `${world?.seed}:${world?.turn}`)(JSON.parse(localStorage.getItem(key)).world)])));

async function lostDatabase(browser, viewport, breaking) {
  const errors = [];
  const page = await open(browser, viewport, errors);
  const warnings = [];
  page.on('console', (message) => message.type() === 'warning' && warnings.push(message.text()));
  await page.addInitScript(BREAKABLE_PUT, FIREFOX_LOST);
  await page.goto(playUrl(url));
  await cleared(page);
  const saved = await page.evaluate(async (mode) => {
    window.requestAnimationFrame = () => 0;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const slots = window.__ROAM__.saves.run.slots;
    const failed = slots.onError;
    window.__saveErrors = [];
    slots.onError = (err) => {
      window.__saveErrors.push(String(err));
      failed(err);
    };
    window.__breakPut = mode;
    window.__ROAM__.saves.menuActions(() => window.__ROAM__.state).save('slot1');
    await window.__ROAM__.saves.run.slots.flush();
    return `${window.__ROAM__.state.seed}:${window.__ROAM__.state.turn}`;
  }, breaking);
  const label = `${viewport.name}: a put that throws ${breaking === 'once' ? 'once' : 'for good'}`;
  const hud = await page.evaluate(() => document.body.innerText);
  expect(!hud.includes(SAVE_FAILED_TEXT), `${label} shows no save note`);
  const saveErrors = await page.evaluate(() => window.__saveErrors);
  expect(saveErrors.length === 0, `${label} sends no save error ${saveErrors.join('; ')}`);
  const local = await localSaves(page);
  if (breaking === 'once') {
    expect((await storedSlot(page, 'slot1')) === saved, `${label} lands the save in IndexedDB on a fresh connection`);
    expect(Object.keys(local).length === 0, `${label} leaves local storage empty ${JSON.stringify(local)} ${warnings.filter((text) => text.includes('save')).join('; ')}`);
  } else {
    expect(local['roam.save:slot1'] === saved, `${label} lands the save in local storage ${JSON.stringify(local)}`);
    expect(Object.keys(local).some((key) => key.startsWith('roam.save:auto-')), `${label} moves the autosave to local storage too`);
    expect(warnings.some((text) => text.includes('Saves go to local storage')), `${label} warns that saves go to local storage`);
  }
  await page.evaluate(() => (window.__bootLog = []));
  await page.reload();
  await cleared(page);
  expect(await page.evaluate(() => `${window.__ROAM__.state.seed}:${window.__ROAM__.state.turn}`) === saved, `${label} boots the saved world ${saved} again`);
  expect(Object.keys(await localSaves(page)).length === 0, `${label} moves local storage saves back into IndexedDB on the next boot`);
  expect((await storedSlot(page, 'slot1')) === saved, `${label} has the save in IndexedDB after the next boot`);
  expect(errors.length === 0, `${label} has no page errors ${errors.join('; ')}`);
  await page.context().close();
}

async function droppedModel(browser, viewport) {
  const page = await open(browser, viewport, []);
  let seen = 0;
  await page.route('**/models/base_carrier.glb', (route) => (++seen <= 2 ? route.abort('failed') : route.continue()));
  await page.goto(playUrl(url));
  await cleared(page);
  const crashed = await page.locator('.crash-screen').count();
  expect(crashed === 0, `${viewport.name}: a short model drop shows no crash or load-failed screen`);
  expect(seen > 2, `${viewport.name}: the dropped model was asked for again`);
  await page.context().close();
}

async function lostModel(browser, viewport) {
  const page = await open(browser, viewport, []);
  const posts = [];
  page.on('request', (request) => request.method() === 'POST' && posts.push(request.url()));
  await page.route('**/models/base_carrier.glb', (route) => route.abort('failed'));
  await page.goto(playUrl(url));
  await page.waitForSelector('#boot .boot-retry', { timeout: BOOT_LIMIT_MS });
  await shot(page, `${SHOT_PREFIX}${viewport.name}-load-failed.png`);
  const state = await page.evaluate(() => ({
    crash: document.querySelector('.crash-screen') !== null,
    stage: document.querySelector('#boot .boot-stage').textContent,
    focused: document.activeElement?.classList.contains('boot-retry'),
  }));
  expect(!state.crash, `${viewport.name}: a lost model is not a crash`);
  expect(state.stage === UNREACHABLE_TEXT, `${viewport.name}: the stage line says the files did not arrive`);
  expect(state.focused, `${viewport.name}: Try again has focus`);
  expect(posts.length === 0, `${viewport.name}: a lost model sends no report ${posts.join(', ')}`);
  await page.context().close();
}

async function droppedWorker(browser, viewport) {
  const page = await open(browser, viewport, []);
  let seen = 0;
  await page.route('**/phys/turn-worker.ts*', (route) => (++seen <= 2 ? route.abort('failed') : route.continue()));
  await page.goto(playUrl(url));
  await cleared(page);
  await page.evaluate(() => window.__ROAM__.endTurn());
  const played = await page.waitForFunction(() => window.__ROAM__.state.turn > 1, null, { timeout: BOOT_LIMIT_MS }).then(() => true, () => false);
  expect(played, `${viewport.name}: a turn runs after the worker script dropped`);
  expect((await page.locator('.crash-screen').count()) === 0, `${viewport.name}: a short worker drop shows no crash screen`);
  expect(seen > 2, `${viewport.name}: the dropped worker script was asked for again`);
  await page.context().close();
}

async function lostWorker(browser, viewport) {
  const page = await open(browser, viewport, []);
  const posts = [];
  page.on('request', (request) => request.method() === 'POST' && posts.push(request.url()));
  await page.route('**/phys/turn-worker.ts*', (route) => route.abort('failed'));
  await page.goto(playUrl(url));
  await cleared(page);
  await page.evaluate(() => window.__ROAM__.endTurn());
  await page.waitForSelector('.crash-screen', { timeout: BOOT_LIMIT_MS });
  await shot(page, `${SHOT_PREFIX}${viewport.name}-worker-lost.png`);
  const title = await page.textContent('.crash-title');
  const focused = await page.evaluate(() => document.activeElement?.textContent);
  expect(title === 'Road Machiners could not download its files', `${viewport.name}: a lost worker shows the load-failed title`);
  expect(focused === 'Reload', `${viewport.name}: Reload has focus`);
  expect(posts.length === 0, `${viewport.name}: a lost worker sends no report ${posts.join(', ')}`);
  await reportReachable(page, viewport, 'worker-lost');
  await page.context().close();
}

const MARK_KEY = 'roam.save.boot-mark';
const ATTEMPT_KEY = 'roam.save.boot';
const GAVE_UP_TEXT = 'The game could not start: the device ran out of memory, even at the lightest graphics.';

async function savedRuns(page) {
  return page.evaluate(async () => {
    const names = (await indexedDB.databases()).filter((d) => d.name?.startsWith('roam'));
    const keys = [];
    for (const { name } of names) {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      if (db.objectStoreNames.contains('saves')) {
        const got = await new Promise((resolve, reject) => {
          const req = db.transaction('saves').objectStore('saves').getAllKeys();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        keys.push(...got.map(String));
      }
      db.close();
    }
    return keys.filter((k) => k.startsWith('auto-'));
  });
}

async function startNewGame(page) {
  await page.goto(url);
  await page.waitForSelector('#ui .start-menu', { state: 'visible', timeout: BOOT_LIMIT_MS });
  await page.getByRole('button', { name: 'New game' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
}

async function waitForStep(page, step) {
  await page.waitForFunction(([key, wanted]) => {
    const text = sessionStorage.getItem(key);
    return text !== null && text.includes(wanted);
  }, [MARK_KEY, step], { timeout: BOOT_LIMIT_MS, polling: 5 });
}

async function killPage(context, page) {
  const left = await page.evaluate(([attempt, mark]) => ({ attempt: sessionStorage.getItem(attempt), mark: sessionStorage.getItem(mark) }), [ATTEMPT_KEY, MARK_KEY]);
  const session = await context.newCDPSession(page);
  session.send('Page.crash').catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 500));
  await page.close({ runBeforeUnload: false }).catch(() => {});
  return left;
}

async function reviveTab(context, left) {
  const page = await context.newPage();
  await page.addInitScript(WATCH);
  await page.addInitScript(([attempt, mark, state]) => {
    if (sessionStorage.getItem(attempt) !== null) return;
    sessionStorage.setItem(attempt, state.attempt);
    sessionStorage.setItem(mark, state.mark);
  }, [ATTEMPT_KEY, MARK_KEY, left]);
  return page;
}

async function killedStart(browser, viewport, step) {
  const errors = [];
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.addInitScript(WATCH);
  await startNewGame(page);
  await waitForStep(page, step);
  const left = await killPage(context, page);
  const first = JSON.parse(left.attempt);
  expect(first.try === 1 && typeof first.seed === 'number', `${viewport.name}: ${step}: the attempt holds try 1 with a drawn seed`);
  const revived = await reviveTab(context, left);
  revived.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  await revived.goto(url);
  if (step === 'baking the ground') await revived.waitForSelector('#boot .boot-note', { timeout: BOOT_LIMIT_MS }).then(() => shot(revived, `${SHOT_PREFIX}${viewport.name}-start-again.png`), () => {});
  await revived.waitForFunction(() => window.__ROAM__ || document.querySelector('#ui .start-menu'), null, { timeout: BOOT_LIMIT_MS });
  const onMenu = await revived.evaluate(() => document.querySelector('#ui .start-menu') !== null);
  expect(!onMenu, `${viewport.name}: ${step}: the next load plays with no click`);
  if (onMenu) return context.close();
  await cleared(revived);
  const retryLine = await revived.evaluate(() => window.__retryNote ?? '');
  expect(/Starting again.*try 2 of 3/.test(retryLine), `${viewport.name}: ${step}: the boot screen says it is starting again`);
  const second = await revived.evaluate(() => window.__ROAM__.state.seed);
  expect(second === first.seed, `${viewport.name}: ${step}: the retry plays the seed the dead start drew (${second} vs ${first.seed})`);
  await revived.waitForTimeout(1500);
  const runs = await savedRuns(revived);
  expect(runs.length === 1, `${viewport.name}: ${step}: exactly one run is saved (${runs.join(',')})`);
  expect(runs[0]?.endsWith(first.runId), `${viewport.name}: ${step}: the saved run is the attempt's run id`);
  expect(errors.length === 0, `${viewport.name}: ${step}: no page errors ${errors.join('; ')}`);
  await context.close();
}

async function gaveUp(browser, viewport) {
  const context = await browser.newContext({ viewport });
  let page = await context.newPage();
  await page.addInitScript(WATCH);
  await startNewGame(page);
  await waitForStep(page, 'baking the ground');
  for (let died = 1; died <= 3; died++) {
    const left = await killPage(context, page);
    page = await reviveTab(context, left);
    await page.goto(url);
    if (died < 3) await waitForStep(page, 'baking the ground');
  }
  await page.waitForSelector('#ui .start-menu', { state: 'visible', timeout: BOOT_LIMIT_MS });
  const notice = await page.locator('.start-refusal').textContent().catch(() => '');
  expect(notice.includes(GAVE_UP_TEXT), `${viewport.name}: three deaths end on the start menu with the memory cause (${notice})`);
  await shot(page, `${SHOT_PREFIX}${viewport.name}-gave-up.png`);
  expect((await savedRuns(page)).length === 0, `${viewport.name}: the dead New game left no run behind`);
  await context.close();
}

const reachedPlay = (page) => page.waitForFunction(() => {
  if (document.querySelector('#ui .start-menu') || document.querySelector('.crash-screen')) return 'stopped';
  return !document.getElementById('boot') && document.querySelector('canvas') ? 'play' : null;
}, null, { timeout: BOOT_LIMIT_MS * 3, polling: 250 }).then((handle) => handle.jsonValue());

async function playedOnBuild(page, viewport, label, errors) {
  const reached = await reachedPlay(page).catch(() => 'timeout');
  expect(reached === 'play', `${viewport.name}: ${label}: the next load plays with no click (${reached})`);
  expect(errors.length === 0, `${viewport.name}: ${label}: no page errors ${errors.join('; ')}`);
  return reached === 'play';
}

async function reloadedStart(browser, viewport, step) {
  const errors = [];
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.addInitScript(WATCH);
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  await startNewGame(page);
  await waitForStep(page, step);
  const first = JSON.parse(await page.evaluate((key) => sessionStorage.getItem(key), ATTEMPT_KEY));
  expect(first.try === 1 && typeof first.seed === 'number', `${viewport.name}: ${step}: the attempt holds try 1 with a drawn seed`);
  await page.reload();
  if (!(await playedOnBuild(page, viewport, `reload at ${step}`, errors))) return context.close();
  const retryLine = await page.evaluate(() => window.__retryNote ?? '');
  expect(/Starting again.*try 2 of 3/.test(retryLine), `${viewport.name}: ${step}: the boot screen says it is starting again (${retryLine})`);
  await page.waitForTimeout(1500);
  const runs = await savedRuns(page);
  expect(runs.length === 1 && runs[0].endsWith(first.runId), `${viewport.name}: ${step}: exactly one run is saved, with the attempt's run id (${runs.join(',')})`);
  await context.close();
}

async function reloadedThrice(browser, viewport) {
  const errors = [];
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.addInitScript(WATCH);
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  await startNewGame(page);
  for (let reloads = 1; reloads <= 3; reloads++) {
    await waitForStep(page, 'painting the ground texture');
    await page.reload();
  }
  await page.waitForSelector('#ui .start-menu', { state: 'visible', timeout: BOOT_LIMIT_MS });
  const notice = await page.locator('.start-refusal').textContent().catch(() => '');
  await shot(page, `${SHOT_PREFIX}${viewport.name}-reloaded-thrice.png`);
  expect(notice.includes('The last start did not finish'), `${viewport.name}: three reloads end on the start menu with the unfinished line (${notice})`);
  expect((await savedRuns(page)).length === 0, `${viewport.name}: the reloaded New game left no run behind`);
  expect(errors.length === 0, `${viewport.name}: no page errors ${errors.join('; ')}`);
  await context.close();
}

async function brokenSlice(browser, viewport) {
  const errors = [];
  const warnings = [];
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.addInitScript(WATCH);
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  page.on('console', (message) => message.type() === 'warning' && warnings.push(message.text()));
  await startNewGame(page);
  await playedOnBuild(page, viewport, 'a cut slice', errors);
  expect(warnings.some((line) => line.includes(CUT_FILE) && line.includes('reading it again')), `${viewport.name}: one console warning names the cut file`);
  await context.close();
}

async function withHost(options, run) {
  await startHost(options);
  try {
    await run();
  } finally {
    await host.stop();
  }
}

mkdirSync('.playtest', { recursive: true });
async function inBrowser(run) {
  const browser = engine === 'chromium' ? (await launchChromium(chromium)).browser : await ENGINES[engine].launch({ headless: false });
  try {
    await run(browser);
  } finally {
    await browser.close();
  }
}

for (const viewport of VIEWPORTS) {
  if (!only || only === 'freshGame') {
    await inBrowser(async (browser) => {
      const page = await freshGame(browser, viewport);
      await savedGame(page, viewport);
    });
  }
  if (!only || only === 'rescue') await inBrowser((browser) => rescue(browser, viewport));
  if (!only || only === 'startMenu') await inBrowser((browser) => startMenu(browser, viewport));
  if (!only || only === 'failedMap') await inBrowser((browser) => failedMap(browser, viewport));
  if (!only || only === 'unreachable') await inBrowser((browser) => unreachable(browser, viewport));
  if (!only || only === 'flakyMap') await inBrowser((browser) => flakyMap(browser, viewport));
  if (!only || only === 'soundsLater') await inBrowser((browser) => soundsLater(browser, viewport));
  if (!only || only === 'failedCode') await inBrowser((browser) => failedCode(browser, viewport));
  if (!only || only === 'brokenCode') {
    for (const language of ['en', 'ru']) await inBrowser((browser) => brokenCode(browser, viewport, language));
  }
  if (only === 'stalledMap') await inBrowser((browser) => stalledMap(browser, viewport));
  if (!only || only === 'hungSaves') await inBrowser((browser) => hungSaves(browser, viewport));
  if (!only || only === 'lostDatabase') {
    for (const breaking of ['once', 'always']) await inBrowser((browser) => lostDatabase(browser, viewport, breaking));
  }
  if (!only || only === 'droppedModel') await inBrowser((browser) => droppedModel(browser, viewport));
  if (!only || only === 'lostModel') await inBrowser((browser) => lostModel(browser, viewport));
  if (!only || only === 'droppedWorker') await inBrowser((browser) => droppedWorker(browser, viewport));
  if (!only || only === 'killedStart') {
    for (const step of ['baking the ground', 'building the renderer']) await inBrowser((browser) => killedStart(browser, viewport, step));
  }
  if (!only || only === 'gaveUp') await inBrowser((browser) => gaveUp(browser, viewport));
  if (!only || only === 'reloadedStart') {
    if (buildDir) for (const step of RELOAD_STEPS) await withHost({ slowBytesPerSecond: SLOW_PACK_BYTES_PER_SECOND }, () => inBrowser((browser) => reloadedStart(browser, viewport, step)));
  }
  if (!only || only === 'reloadedThrice') {
    if (buildDir) await withHost({ slowBytesPerSecond: SLOW_PACK_BYTES_PER_SECOND }, () => inBrowser((browser) => reloadedThrice(browser, viewport)));
  }
  if (!only || only === 'brokenSlice') {
    if (buildDir) await withHost({ cutFirst: [CUT_FILE] }, () => inBrowser((browser) => brokenSlice(browser, viewport)));
  }
  if (!only || only === 'lostWorker') await inBrowser((browser) => lostWorker(browser, viewport));
}
if (problems.length) {
  console.error(`FAIL\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('PASS');
