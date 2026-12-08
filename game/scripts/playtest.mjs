import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { launchChromium } from './gpu.mjs';
import { emulateWebGL2Floor } from './gpu-floor.mjs';
import { checkHighwayNightInSoftware, checkNightGround, collectGarbage, NIGHT_TURNS } from './night-ground.mjs';
import { checkHardenedFirefox } from './firefox-floor.mjs';
import { playUrl } from './game-url.mjs';
import { watchStalls } from './stall-watch.mjs';
import { coverageVerdict, DEATH, gapReading, gapTable, gapVerdict, healthVerdict, hostFreeMb, ledgerReading, noteStop, overrunReading, overrunVerdict, tabVerdict, threadMemory, watchPage } from './page-health.mjs';
import { sourceSessionShape } from './session-shape.mjs';
import { phonePass } from './phone-pass.mjs';

const stallWatch = watchStalls('The playtest', process.env);

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const url = arg('url', 'http://localhost:5173');
const fpsGate = !process.argv.includes('--no-fps-gate');
const MIN_FPS = 50;
const timeoutsOff = process.env.TEST_TIMEOUTS === 'off';
const BOOT_LIMIT_MS = timeoutsOff ? 0 : 300000;
const HIGHWAY_BOOT_LIMIT_MS = 300000;

mkdirSync('.playtest', { recursive: true });
const { browser, software } = await launchChromium(chromium);
stallWatch.closeOnStall(() => browser.close());
if (software && fpsGate) {
  await browser.close();
  console.error(`FAIL\nThe frame rate check needs the GPU, and this run draws in software. Pass --no-fps-gate to play in software without it.`);
  process.exit(1);
}
const turns = Number(arg('turns', software ? '4' : '12'));
const TURN_LIMIT_MS = timeoutsOff ? 0 : software ? 180000 : 10000;
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const DEFAULT_LIMIT_MS = timeoutsOff ? 0 : Math.max(30000, TURN_LIMIT_MS);
page.setDefaultTimeout(DEFAULT_LIMIT_MS);
const shape = sourceSessionShape('desktop');
const watch = await watchPage(page, 'chromium');
let waiting = { what: 'the page to open', limitMs: DEFAULT_LIMIT_MS };
const waitFor = (what, limitMs = DEFAULT_LIMIT_MS) => { waiting = { what, limitMs }; };
const fail = async (lines) => {
  watch.stop();
  await browser.close().catch(() => {});
  console.error(`FAIL\n${lines.join('\n')}`);
  process.exit(1);
};
const chromiumVerdict = () => healthVerdict({ engine: 'chromium', deaths: watch.deaths(), lastMb: watch.lastMb(), hostFreeMb: hostFreeMb(), longestTaskMs: watch.longestTaskMs() }, shape, { gateLongTask: fpsGate });
const failOnStop = async (cause) => {
  noteStop(watch, cause, waiting);
  await fail(chromiumVerdict().lines);
};
process.on('uncaughtException', failOnStop);
process.on('unhandledRejection', failOnStop);
const progress = (step) => console.log(`playtest: ${step}`);
page.on('dialog', (d) => { watch.note(DEATH.error, `native ${d.type()} dialog: ${d.message()}`); d.dismiss(); });
await emulateWebGL2Floor(page);
waitFor('the game to boot', BOOT_LIMIT_MS);
await page.goto(playUrl(url));
await page.waitForFunction(() => window.__ROAM__, null, { timeout: BOOT_LIMIT_MS });
await page.waitForTimeout(1000);
await page.waitForSelector('#boot', { state: 'detached', timeout: BOOT_LIMIT_MS });
waitFor('the first screenshot', BOOT_LIMIT_MS);
await page.screenshot({ path: '.playtest/start.png', timeout: BOOT_LIMIT_MS });

progress('the game booted');
waitFor('the tab memory after the first frame');
const coverageLines = [];
let overrunLines = [];
let gapLines = [];
const sampleMemory = async (when) => {
  const threads = await threadMemory(page);
  const coverage = coverageVerdict({ threads, ...(await ledgerReading(page)) }, shape.untrackedMb);
  console.log(`ledger coverage ${when}: ${coverage.untrackedMb} MB of array buffers outside the ledger`);
  coverageLines.push(...coverage.lines.map((line) => `${line} ${when}`));
  overrunLines = overrunVerdict(await overrunReading(page));
  const gaps = await gapReading(page);
  console.log(`main thread ${when}, longest boot frame gaps:\n${gapTable(gaps).join('\n')}`);
  gapLines = fpsGate ? gapVerdict(gaps, shape) : [];
  return { when, threads };
};
const memorySamples = [await sampleMemory('after the first frame')];
waitFor('the menu and help checks');
const hitProblems = [];
const findDeadCorners = () => {
  const isOneControl = (panel, controls) => controls.length === 1 && controls[0].innerText.trim() === panel.innerText.trim();
  const isShown = (panel, r) => r.width > 0 && r.height > 0 && panel.checkVisibility();
  const cornerFailures = (panel, control) => {
    const r = panel.getBoundingClientRect();
    const corners = [[r.left + 1, r.top + 1], [r.right - 2, r.top + 1], [r.left + 1, r.bottom - 2], [r.right - 2, r.bottom - 2]];
    return corners.flatMap(([x, y]) => {
      const el = document.elementFromPoint(x, y);
      if (el && control.contains(el)) return [];
      return [`${panel.className} corner (${x},${y}) hits ${el ? `${el.tagName.toLowerCase()}.${el.className}` : 'nothing'}`];
    });
  };
  const panels = [...document.querySelectorAll('#ui .panel')].filter((p) => isShown(p, p.getBoundingClientRect()));
  const keys = [...document.querySelectorAll('#ui :is(.key-cap, .baked-key)')].filter((k) => isShown(k, k.getBoundingClientRect())).map((k) => [k, [k]]);
  const single = [...panels.map((p) => [p, [...p.querySelectorAll('button, summary, a[href], input, select')].filter((c) => c.checkVisibility())]).filter(([p, c]) => isOneControl(p, c)), ...keys];
  const turn = document.querySelector('#ui .hud-radio .play-key');
  const turnFailures = turn ? [] : ['no turn button'];
  return { failures: [...single.flatMap(([p, c]) => cornerFailures(p, c[0])), ...turnFailures], found: single.length };
};
const hit = await page.evaluate(findDeadCorners);
hitProblems.push(...hit.failures);
if (hit.found < 2) hitProblems.push(`found ${hit.found} one-control panels, expected at least 2`);
await page.locator('#ui .system-menu').waitFor({ state: 'visible', timeout: BOOT_LIMIT_MS });
const menuBox = await page.locator('#ui .system-menu').boundingBox();
await page.mouse.click(menuBox.x + 2, menuBox.y + 2);
if (!(await page.locator('.game-menu [role=menu]').isVisible())) hitProblems.push('menu did not open from a click in its corner');
await page.keyboard.press('Escape');
if (await page.locator('.game-menu [role=menu]').isVisible()) hitProblems.push('menu did not close on Escape');
await page.locator('#ui .system-menu').click();
await page.locator('.game-menu [data-entry=help]').click();
if (!(await page.locator('#ui .help').isVisible())) hitProblems.push('help did not open from the menu');
await page.keyboard.press('Escape');
if (await page.locator('#ui .help').count()) hitProblems.push('help did not close on Escape');

const CYRILLIC = /[А-яЁё]/;
const languageProblems = [];
const LANGUAGE_CONTROLS = '.language-switch, .language-option, [data-lang]';
const strayLanguageControls = () => page.evaluate((sel) => [...document.querySelectorAll(sel)].filter((n) => !n.closest('.options')).length, LANGUAGE_CONTROLS);
const checkNoStrayControl = async (when) => {
  if (await page.locator('#ui .options').count()) languageProblems.push(`Options still open ${when}`);
  const stray = await strayLanguageControls();
  if (stray > 0) languageProblems.push(`language control outside Options ${when}: ${stray}`);
};
const languageReadout = () => page.evaluate(() => ({
  lang: document.documentElement.lang,
  menu: document.querySelector('#ui .system-menu')?.getAttribute('aria-label') ?? '',
  hud: [...document.querySelectorAll('#ui [data-resource]')].map((item) =>
    item.querySelector('small')?.textContent || item.getAttribute('aria-label') || item.getAttribute('title') || ''),
}));
const openOptionsByMouse = async () => {
  if (!(await page.locator('.game-menu [role=menu]').isVisible())) await page.locator('#ui .system-menu').click();
  const item = page.locator('.game-menu [data-entry=options]');
  if (!(await item.count())) {
    languageProblems.push('Options not reachable: the menu has no Options item');
    return false;
  }
  await item.click();
  if (!(await page.locator('#ui .options .language-switch').isVisible())) {
    languageProblems.push('Options not reachable: the panel did not open with the language row');
    return false;
  }
  return true;
};
const pickLanguageByKeyboard = async (lang) => {
  await page.locator('#ui .system-menu').focus();
  await page.keyboard.press('Enter');
  for (let i = 0; i < 6; i++) {
    if (await page.evaluate(() => document.activeElement?.dataset.entry === 'options')) break;
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('Enter');
  if (!(await page.locator('#ui .options .language-switch').isVisible())) {
    languageProblems.push('Options not reachable by keyboard');
    return;
  }
  for (let i = 0; i < 4; i++) {
    if (await page.evaluate((lang) => document.activeElement?.dataset.lang === lang, lang)) break;
    await page.keyboard.press('Tab');
  }
  const turnBefore = await page.evaluate(() => window.__ROAM__.state.turn);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.__ROAM__.state.turn)) !== turnBefore) languageProblems.push('a game key ended the turn behind Options');
  await page.keyboard.press('Escape');
  if (await page.locator('#ui .options').count()) languageProblems.push('Options did not close on Escape');
  if (!(await page.evaluate(() => document.activeElement?.classList.contains('system-menu')))) languageProblems.push('focus did not return to the Menu button after Options');
};
const pickLanguageByMouse = async (lang) => {
  if (!(await openOptionsByMouse())) return;
  await page.locator(`#ui .options [data-lang="${lang}"]`).click();
  await page.locator('#ui .options .close').click();
};
const pressedLanguage = async () => {
  if (!(await openOptionsByMouse())) return '';
  const pressed = await page.locator('#ui .options .language-option[aria-pressed="true"]').getAttribute('data-lang');
  await page.keyboard.press('Escape');
  return pressed;
};
progress('the menu and help checks passed');
await checkNoStrayControl('in English');
await pickLanguageByKeyboard('ru');
progress('Russian is on');
const russian = await languageReadout();
if (russian.lang !== 'ru' || !CYRILLIC.test(russian.menu) || !russian.hud.some((label) => CYRILLIC.test(label))) languageProblems.push(`Русский did not switch the menu and HUD: ${JSON.stringify(russian)}`);
await checkNoStrayControl('in Russian');

for (let i = 0; i < turns; i++) {
  waitFor(`turn ${i + 1} to finish playing`, TURN_LIMIT_MS);
  await page.evaluate((i) => {
    const g = window.__ROAM__;
    const w = g.state;
    const v = w.vehicles.find((x) => x.id === w.player.vehicleId);
    const a = v.heading + Math.sin(i * 0.9) * 0.9;
    const clamp = (x) => Math.max(1, Math.min(w.size - 1, x));
    g.apply({ ...w, vehicles: w.vehicles.map((x) => (x.id === v.id ? { ...x, order: { kind: 'through', dest: { x: clamp(v.pos.x + Math.cos(a) * 9.5), y: clamp(v.pos.y + Math.sin(a) * 9.5) } } } : x)) });
    g.endTurn();
  }, i);
  await page.waitForFunction((turn) => {
    const g = window.__ROAM__;
    return g.state.turn === turn && !g.travel.isPlaying(g.anim);
  }, i + 2, { timeout: TURN_LIMIT_MS, polling: 50 });
  progress(`turn ${i + 1} of ${turns} played`);
}
waitFor('the tab memory after the turns');
await page.screenshot({ path: '.playtest/end.png' });
memorySamples.push(await sampleMemory(`after ${turns} turns`));
const memory = tabVerdict(memorySamples, shape.heapMb);
console.log(memory.lines.join('\n'));

const logLeaks = await page.evaluate(() => {
  const g = window.__ROAM__;
  const names = [...g.state.vehicles, ...g.state.removed].flatMap((v) => (v.brain ? v.brain.driver.split(' ') : []));
  return [...document.querySelectorAll('#ui .deck-log .log-lines > div')].map((row) => row.textContent ?? '')
    .filter((text) => names.reduce((left, name) => left.split(name).join(' '), text).match(/[A-Za-z]{2,}/));
});
languageProblems.push(...logLeaks.map((line) => `English in the Russian log: ${line}`));

waitFor('the frame rate and the cell build');
const fps = await page.evaluate(() => new Promise((done) => {
  let n = 0;
  const t0 = performance.now();
  const f = () => (++n, performance.now() - t0 < 2000 ? requestAnimationFrame(f) : done(n / 2));
  requestAnimationFrame(f);
}));
const state = await page.evaluate(() => ({ turn: window.__ROAM__.state.turn, crashed: document.querySelector('.crash-screen') !== null }));
const allCellsMs = await page.evaluate(() => {
  const start = performance.now();
  window.__ROAM__.buildAllCells();
  return performance.now() - start;
});
console.log(`built every map cell in ${(allCellsMs / 1000).toFixed(1)} s`);
const blank = await page.evaluate(() => {
  const c = document.querySelector('#game canvas');
  return !c || c.width === 0;
});

progress('the night checks start');
waitFor('the Roaming night check', BOOT_LIMIT_MS);
const nightProblems = await checkNightGround(page, {
  mode: 'roaming',
  shot: '.playtest/night-roaming.png',
  bootLimitMs: BOOT_LIMIT_MS,
  turnLimitMs: TURN_LIMIT_MS,
  nightTurns: software ? 0 : NIGHT_TURNS,
  atNight: async () => {
    overrunLines = [...new Set([...overrunLines, ...overrunVerdict(await overrunReading(page))])];
  },
});

const reload = async () => {
  waitFor('a reload', BOOT_LIMIT_MS);
  await collectGarbage(page);
  await page.reload();
  await page.waitForFunction(() => window.__ROAM__, null, { timeout: BOOT_LIMIT_MS });
  await page.waitForSelector('#ui .system-menu', { timeout: BOOT_LIMIT_MS });
  return languageReadout();
};
if ((await reload()).lang !== 'ru' || (await pressedLanguage()) !== 'ru') languageProblems.push('Russian did not survive a reload');
await pickLanguageByMouse('en');
const english = await reload();
if (english.lang !== 'en' || CYRILLIC.test(english.menu) || english.hud.some((label) => CYRILLIC.test(label)) || (await pressedLanguage()) !== 'en') languageProblems.push(`English did not stay after a reload: ${JSON.stringify(english)}`);
await checkNoStrayControl('after the reload');
if (state.crashed) watch.note(DEATH.crashScreen, 'the crash screen showed after the turns');
const chromiumHealth = chromiumVerdict();
console.log(chromiumHealth.notes.join('\n'));
watch.stop();
await browser.close();
const tabLines = [...chromiumHealth.lines, ...memory.over, ...coverageLines, ...overrunLines, ...gapLines];
if (tabLines.length > 0) await fail(tabLines);
process.off('uncaughtException', failOnStop);
process.off('unhandledRejection', failOnStop);
progress('the phone pass starts');
const phoneLines = await phonePass(console.log);
if (phoneLines.length > 0) await fail(phoneLines);
progress('the highway night check starts');
nightProblems.push(...(await checkHighwayNightInSoftware(url, { shot: '.playtest/night-highway.png', bootLimitMs: timeoutsOff ? 0 : HIGHWAY_BOOT_LIMIT_MS })));
if (!process.argv.includes('--no-firefox')) {
  progress('the hardened Firefox check starts');
  nightProblems.push(...(await checkHardenedFirefox(url, { bootLimitMs: timeoutsOff ? 0 : HIGHWAY_BOOT_LIMIT_MS })));
}

const problems = [...hitProblems, ...languageProblems, ...nightProblems];
if (state.turn !== turns + 1) problems.push(`expected turn ${turns + 1}, got ${state.turn}`);
if (blank) problems.push('no WebGL canvas');
if (fpsGate && fps < MIN_FPS) problems.push(`fps ${fps} under ${MIN_FPS}`);
console.log(`turns ${state.turn - 1}, fps ${fps}`);
if (problems.length > 0) {
  console.error(`FAIL\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('PASS');
