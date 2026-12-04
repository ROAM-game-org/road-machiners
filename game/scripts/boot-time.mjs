import { chromium } from 'playwright';
import { launchChromium } from './gpu.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : (process.argv[i + 1] ?? fallback);
};
const url = arg('url', 'http://localhost:4173/');
const runs = Number(arg('runs', '5'));
const viewport = { width: 1280, height: 800 };
const net = arg('net', 'none');
if (!['none', '4g'].includes(net)) throw new Error('--net is none or 4g');
if (!(runs >= 1)) throw new Error('--runs must be at least 1');
const FETCHES = { code: 'assets/index-', map: 'maps/', models: 'packs/models.pack', sounds: 'packs/sfx' };
const FAST_4G = { offline: false, downloadThroughput: (10 * 1024 * 1024) / 8, uploadThroughput: (10 * 1024 * 1024) / 8, latency: 40 };
const SAVE_BASE = process.env.SAVE_SCOPE ? `roam.save.${process.env.SAVE_SCOPE}` : 'roam.save';
const BOOT_KEY = `${SAVE_BASE}.boot`;
const MARK_KEY = `${SAVE_BASE}.boot-mark`;
const WAITING = '(waiting on the player)';
const MARK_CLEAR_MS = 240000;
const NEW_GAME = JSON.stringify({ new: { mode: 'roaming', settings: { damage: 1, fuelUse: 1, supplyUse: 1, enemyGearGrowth: 1 } }, intro: true });

function askNewGameOnce({ key, request }) {
  if (sessionStorage.getItem('bootTime.asked')) return;
  sessionStorage.setItem('bootTime.asked', '1');
  sessionStorage.setItem(key, request);
}

function watchBoot() {
  performance.setResourceTimingBufferSize(5000);
  const log = { steps: {}, cleared: null };
  window.__BOOT_TIME__ = log;
  let adopted = false;
  new MutationObserver(() => {
    const boot = document.getElementById('boot');
    if (boot?.dataset.adopted === 'true') adopted = true;
    if (adopted && !boot && log.cleared === null) log.cleared = performance.now();
    for (const seg of document.querySelectorAll('[data-step]')) {
      const state = ['running', 'done', 'failed'].find((s) => seg.classList.contains(s));
      const entry = (log.steps[seg.dataset.step] ??= {});
      if (state && entry[state] === undefined) entry[state] = performance.now();
    }
  }).observe(document, { subtree: true, childList: true, attributes: true });
}

function watchMarks({ markKey, waiting }) {
  const log = { marks: [], longTasks: [], cleared: null };
  window.__BOOT_MARKS__ = log;
  const set = Storage.prototype.setItem;
  const remove = Storage.prototype.removeItem;
  Storage.prototype.setItem = function (key, value) {
    if (key === markKey) noteMark(log, value, waiting);
    return set.call(this, key, value);
  };
  Storage.prototype.removeItem = function (key) {
    if (key === markKey && log.cleared === null && log.marks.length > 0) log.cleared = performance.now();
    return remove.call(this, key);
  };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) log.longTasks.push({ start: e.startTime, ms: e.duration });
  }).observe({ type: 'longtask', buffered: true });

  function noteMark(log, value, waiting) {
    const mark = JSON.parse(value);
    const last = log.marks.at(-1);
    if (mark === 'waiting') log.marks.push({ step: waiting, startedAt: null, at: performance.now() });
    else if (mark.settled === false && mark.startedAt !== last?.startedAt) log.marks.push({ step: mark.step, startedAt: mark.startedAt, at: performance.now() });
  }
}

function markSteps(marks, longTasks, end) {
  return marks.map((m, i) => {
    const until = marks[i + 1]?.at ?? end;
    const inside = longTasks.filter((t) => t.start >= m.at - 5 && t.start < until);
    return { step: m.step, ms: until - m.at, longest: Math.max(0, ...inside.map((t) => t.ms)) };
  });
}

async function readMarks(page) {
  await page.waitForFunction(() => window.__BOOT_MARKS__.cleared !== null, null, { timeout: MARK_CLEAR_MS }).catch(() => null);
  const { marks, longTasks, cleared } = await page.evaluate(() => window.__BOOT_MARKS__);
  const now = await page.evaluate(() => performance.now());
  return { steps: foldRepeats(markSteps(marks, longTasks, cleared ?? now).filter((s) => s.step !== WAITING)), markCleared: cleared };
}

function foldRepeats(steps) {
  const byName = new Map();
  for (const { step, ms, longest } of steps) {
    const seen = byName.get(step);
    byName.set(step, seen ? { step, ms: seen.ms + ms, longest: Math.max(seen.longest, longest) } : { step, ms, longest });
  }
  return [...byName.values()];
}

async function readRun(page) {
  await page.waitForFunction(() => performance.getEntriesByName('roam:ready').length > 0 && window.__BOOT_TIME__.cleared !== null, null, { timeout: 300000 });
  const sounds = await page.waitForFunction(() => performance.getEntriesByName('roam:sounds')[0]?.startTime, null, { timeout: 120000 }).then((h) => h.jsonValue(), () => null);
  const read = await page.evaluate((fetches) => {
    const log = window.__BOOT_TIME__;
    const spans = {};
    for (const [name, part] of Object.entries(fetches)) {
      const hits = performance.getEntriesByType('resource').filter((e) => e.name.includes(part));
      spans[name] = hits.length ? Math.max(...hits.map((e) => e.responseEnd)) - Math.min(...hits.map((e) => e.startTime)) : null;
    }
    const steps = {};
    for (const [step, t] of Object.entries(log.steps)) steps[step] = t.running !== undefined && (t.done ?? t.failed) !== undefined ? (t.done ?? t.failed) - t.running : null;
    return { ready: performance.getEntriesByName('roam:ready')[0].startTime, cleared: log.cleared, steps, spans, crashed: document.body.innerText.includes('The game crashed') };
  }, FETCHES);
  const marked = await readMarks(page);
  return { ...read, sounds, marked, markedAfterReady: marked.markCleared === null ? null : marked.markCleared - read.ready };
}

async function continueSave(page) {
  await page.evaluate((key) => sessionStorage.setItem(key, 'menu'), BOOT_KEY);
  await page.reload();
  await page.getByRole('button', { name: /^continue/i }).click({ timeout: 120000 });
}

const { browser, software, renderer } = await launchChromium(chromium);
if (software) {
  await browser.close();
  console.error(`FAIL\nGot the software renderer ${renderer}. It needs a GPU.`);
  process.exit(1);
}
console.log(`viewport ${viewport.width}x${viewport.height}, net ${net}, runs ${runs}`);
const results = { cold: [], warm: [] };
const errors = [];
let crashed = false;
for (let i = 0; i < runs; i++) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  await page.addInitScript(watchBoot);
  await page.addInitScript(watchMarks, { markKey: MARK_KEY, waiting: WAITING });
  await page.addInitScript(askNewGameOnce, { key: BOOT_KEY, request: NEW_GAME });
  if (net === '4g') await (await context.newCDPSession(page)).send('Network.emulateNetworkConditions', FAST_4G);
  await page.goto(url);
  results.cold.push(await readRun(page));
  await page.waitForTimeout(1500);
  await continueSave(page);
  results.warm.push(await readRun(page));
  await context.close();
}
await browser.close();

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];
const sec = (ms) => (ms / 1000).toFixed(1).padStart(6);
function row(label, values) {
  const xs = values.filter((v) => v !== null && v !== undefined);
  console.log(`  ${label.padEnd(10)} median ${xs.length ? sec(median(xs)) : '     -'} s  max ${xs.length ? sec(Math.max(...xs)) : '     -'} s`);
}
function markRows(list) {
  const names = [...new Set(list.flatMap((r) => r.marked.steps.map((s) => s.step)))];
  console.log(' marker steps: time / longest main-thread task');
  for (const name of names) {
    const hits = list.map((r) => r.marked.steps.find((s) => s.step === name)).filter(Boolean);
    const time = hits.map((s) => s.ms);
    const longest = hits.map((s) => s.longest);
    console.log(`  ${sec(median(time))} s max ${sec(Math.max(...time))} s / longest ${sec(median(longest))} s max ${sec(Math.max(...longest))} s  ${name}`);
  }
  row('marked', list.map((r) => r.markedAfterReady));
}
for (const [path, label] of [['cold', 'Fresh game, cold cache'], ['warm', 'Saved world loaded with Continue, warm cache']]) {
  const list = results[path];
  console.log(`\n${label}`);
  row('ready', list.map((r) => r.ready));
  row('cleared', list.map((r) => r.cleared));
  row('sounds', list.map((r) => r.sounds));
  console.log(' steps');
  for (const step of Object.keys(list[0].steps)) row(step, list.map((r) => r.steps[step]));
  console.log(' fetches');
  for (const name of Object.keys(FETCHES)) row(name, list.map((r) => r.spans[name]));
  markRows(list);
  if (list.some((r) => r.crashed)) crashed = true;
}
console.log(`\n${errors.length} page errors`);
for (const e of errors) console.log(e);
if (errors.length || crashed) {
  console.error(`FAIL\n${crashed ? 'A crash screen showed. ' : ''}${errors.length} page errors.`);
  process.exit(1);
}
