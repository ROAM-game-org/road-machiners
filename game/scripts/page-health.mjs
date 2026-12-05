import { readdirSync, readFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { chromium, webkit } from 'playwright';
import { takeBrowserSlot } from './browser-slot.mjs';
import { launchChromium } from './gpu.mjs';

const MB = 1024 * 1024;
const ATTACH_SETTLE_MS = 500;
const THREAD_ANSWER_MS = 30000;

export const PROCESS = {
  webkit: /(WebKit|WPE)(Web|GPU|Network)Process/,
  chromium: /chrom/i,
};

const LEDGER_CATEGORIES = ['gpu', 'arrays', 'sound', 'worker'];

function categoryPeak(snapshots, category) {
  const at = snapshots.reduce((best, snapshot) => (snapshot[`${category}Mb`] >= best[`${category}Mb`] ? snapshot : best));
  return { mb: at[`${category}Mb`], top: at.tops?.[category] ?? at.top };
}

export function ledgerPeaks(snapshots) {
  if (snapshots.length === 0) return {};
  return Object.fromEntries(LEDGER_CATEGORIES.map((category) => [category, categoryPeak(snapshots, category)]));
}

function topText(top) {
  return top.slice(0, 3).map((owner) => `${owner.owner} ${owner.mb}`).join(', ');
}

export function ledgerVerdict(peaks, budgets) {
  return LEDGER_CATEGORIES.filter((category) => (peaks[category]?.mb ?? 0) > budgets[category]).map((category) => `${category} peak ${peaks[category].mb} MB over its ${budgets[category]} MB budget; top ${topText(peaks[category].top)}`);
}

export function ledgerTable(peaks) {
  return LEDGER_CATEGORIES.map((category) => `  ${category} ${peaks[category]?.mb ?? 0} MB: ${topText(peaks[category]?.top ?? [])}`);
}

const THREE_EMPTY_TEXTURES = 4;

export function coverageVerdict({ threads, ledger, textures }, untrackedMb) {
  const buffersMb = threads.reduce((sum, thread) => sum + thread.buffersMb, 0);
  const untracked = Math.round(buffersMb - ledger.bufferMb - ledger.workerMb);
  const lines = untracked > untrackedMb ? [`untracked memory: ${untracked} MB of array buffers outside the ledger, over the ${untrackedMb} MB limit (buffers ${Math.round(buffersMb)} MB, ledger arrays in buffers ${ledger.bufferMb} MB and worker ${ledger.workerMb} MB)`] : [];
  if (textures.ledger !== textures.three + THREE_EMPTY_TEXTURES) lines.push(`untracked textures: the ledger holds ${textures.ledger} textures and three.js ${textures.three} plus its ${THREE_EMPTY_TEXTURES} empty ones`);
  return { ok: lines.length === 0, untrackedMb: untracked, lines };
}

function overrunText({ kind, owner, mb, shareMb, mark }) {
  const held = `${owner} holds ${Math.round(mb)} MB`;
  if (kind === 'undeclared') return `${held} with no share in MEMORY_SHARES, at "${mark}"`;
  if (kind === 'over') return `${held}, over its ${Math.round(shareMb)} MB share, at "${mark}"`;
  if (kind === 'outside') return `${held} outside its span, at "${mark}"`;
  return `the boot step "${owner}" came after "${mark}", out of the SESSION_MARKS order`;
}

export function overrunVerdict(overruns) {
  return overruns.map((overrun) => `memory overrun: ${overrunText(overrun)}`);
}

export async function overrunReading(page) {
  return page.evaluate(() => window.__ROAM__?.memory?.overruns?.() ?? []);
}

export async function ledgerReading(page) {
  return page.evaluate(() => {
    const roam = window.__ROAM__;
    return { ledger: { ...roam.memory.snapshot(), bufferMb: roam.memory.bufferMb() }, textures: { ledger: roam.memory.textures(), three: roam.renderer.info.memory.textures } };
  });
}

export function sessionVerdict(ledger, shape) {
  const noReading = ledger.count() === 0 ? ['the ledger gave no reading, so the probe is missing from the build'] : [];
  return [...noReading, ...ledgerVerdict(ledger.peaks(), shape.budgetsMb), ...overrunVerdict(ledger.overruns())];
}

const GAP_TABLE_ROWS = 5;

function slowestPieceText({ step, piece }) {
  return piece && piece !== step ? ` (slowest piece "${piece}")` : '';
}

function gapText(gap) {
  return `${gap.ms} ms in "${gap.step}"${slowestPieceText(gap)}`;
}

export function gapTable(gaps) {
  if (gaps.length === 0) return ['  no frame gap measured'];
  return gaps.slice(0, GAP_TABLE_ROWS).map((gap) => `  ${gapText(gap)}`);
}

export function gapVerdict(gaps, shape) {
  const longest = gaps[0];
  return longest && longest.ms > shape.longTaskMs ? [`main thread: the longest boot frame gap took ${gapText(longest)}, over the ${shape.longTaskMs} ms longTaskMs of the session shape`] : [];
}

export async function gapReading(page) {
  return page.evaluate(() => window.__ROAM__?.memory?.gaps?.() ?? []);
}

export function ledgerSampler() {
  const snapshots = [];
  let overruns = [];
  let gaps = [];
  const sample = async (page) => {
    const reading = await page.evaluate(() => {
      const probe = window.__ROAM__?.memory;
      return probe ? { snapshot: { ...probe.snapshot(), tops: probe.tops() }, overruns: probe.overruns(), gaps: probe.gaps() } : null;
    });
    if (!reading) return;
    snapshots.push(reading.snapshot);
    overruns = reading.overruns;
    gaps = reading.gaps;
  };
  return { sample, peaks: () => ledgerPeaks(snapshots), count: () => snapshots.length, overruns: () => overruns, gaps: () => gaps };
}

export const PHONE_SHAPES = {
  landscape: { viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  portrait: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
};

export function peakStep(stepPeaks) {
  const top = Object.entries(stepPeaks).sort((a, b) => b[1] - a[1])[0];
  return top ? { step: top[0], mb: top[1] } : null;
}

function pids() {
  return readdirSync('/proc').filter((dir) => /^\d+$/.test(dir));
}

function parentOf(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
}

export function ownProcesses(parents, root) {
  const own = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, parent] of parents) {
      if (own.has(pid) || (parent !== root && !own.has(parent))) continue;
      own.add(pid);
      grew = true;
    }
  }
  return own;
}

function processTree() {
  const parents = new Map();
  for (const pid of pids()) {
    try {
      parents.set(Number(pid), parentOf(pid));
    } catch {}
  }
  return parents;
}

function engineProcess(engine, pid) {
  const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
  if (!PROCESS[engine].test(command)) return null;
  const rss = Number(readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024;
  const page = engine === 'webkit' ? /WebProcess/.test(command) : /--type=renderer/.test(command);
  return { pid, rss, page };
}

function readEngineProcess(engine, pid) {
  try {
    return engineProcess(engine, pid);
  } catch {
    return null;
  }
}

export function processMemory(engine, { own = false } = {}) {
  const mine = own ? ownProcesses(processTree(), process.pid) : null;
  const candidates = mine ? pids().filter((pid) => mine.has(Number(pid))) : pids();
  return candidates.map((pid) => readEngineProcess(engine, pid)).filter(Boolean);
}

export function pagePeak(engine) {
  return Math.max(0, ...processMemory(engine, { own: true }).filter((p) => p.page).map((p) => p.rss));
}

function threadOf(url, usage) {
  return { url, heapMb: usage.usedSize / MB, buffersMb: (usage.backingStorageSize ?? 0) / MB };
}

function childChannel(cdp) {
  const children = [];
  const waiting = new Map();
  let serial = 0;
  cdp.on('Target.attachedToTarget', (event) => children.push(event));
  cdp.on('Target.receivedMessageFromTarget', (event) => {
    const message = JSON.parse(event.message);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const send = async (child, method) => {
    const id = ++serial;
    const answer = new Promise((resolve, reject) => {
      waiting.set(id, resolve);
      setTimeout(() => reject(new Error(`${child.targetInfo.url} did not answer ${method} in ${THREAD_ANSWER_MS} ms`)), THREAD_ANSWER_MS);
    });
    await cdp.send('Target.sendMessageToTarget', { sessionId: child.sessionId, message: JSON.stringify({ id, method }) });
    const message = await answer;
    if (message.error) throw new Error(`${child.targetInfo.url} refused ${method}: ${message.error.message}`);
    return message.result;
  };
  return { children, send };
}

export async function threadMemory(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const channel = childChannel(cdp);
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
    await new Promise((resolve) => setTimeout(resolve, ATTACH_SETTLE_MS));
    await cdp.send('HeapProfiler.collectGarbage');
    const threads = [threadOf(page.url(), await cdp.send('Runtime.getHeapUsage'))];
    for (const child of channel.children.filter((c) => c.targetInfo.type === 'worker')) {
      await channel.send(child, 'HeapProfiler.collectGarbage');
      threads.push(threadOf(child.targetInfo.url, await channel.send(child, 'Runtime.getHeapUsage')));
    }
    return threads;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

function threadName(url) {
  const path = url.split('?')[0];
  return path.slice(path.lastIndexOf('/') + 1) || path;
}

export function tabVerdict(samples, heapMb) {
  const lines = [];
  let peakMb = 0;
  for (const { when, threads } of samples) {
    const totalMb = threads.reduce((sum, t) => sum + t.heapMb + t.buffersMb, 0);
    peakMb = Math.max(peakMb, totalMb);
    lines.push(`tab memory ${when}: ${Math.round(totalMb)} MB in ${threads.length} threads`);
    for (const t of threads) lines.push(`  ${threadName(t.url)}: heap ${Math.round(t.heapMb)} MB, buffers ${Math.round(t.buffersMb)} MB`);
  }
  const over = peakMb > heapMb ? [`tab memory peak ${Math.round(peakMb)} MB of heap and buffers is over the ${heapMb} MB heapMb of the session shape`] : [];
  return { ok: over.length === 0, peakMb: Math.round(peakMb), lines, over };
}

export const DEATH = {
  crashed: 'page crashed',
  gone: 'browser gone',
  error: 'page error',
  gpu: 'GPU context lost',
  hang: 'hang',
  crashScreen: 'crash screen',
};

const SAMPLE_MS = 2000;
const DETAIL_LINES = 6;

function installProbes() {
  const report = (kind, value) => {
    try {
      window.__pageHealthReport(kind, value);
    } catch {}
  };
  window.addEventListener('webglcontextlost', () => {
    if ((window.__expectedContextLosses ?? 0) > 0) {
      window.__expectedContextLosses--;
      return;
    }
    report('gpu', 'a WebGL context was lost');
  }, true);
  if (!PerformanceObserver.supportedEntryTypes?.includes('longtask')) return;
  let longest = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.duration <= longest) continue;
      longest = entry.duration;
      report('longtask', Math.round(longest));
    }
  }).observe({ type: 'longtask', buffered: true });
}

function shortDetail(text) {
  return String(text).split('\n').slice(0, DETAIL_LINES).join('\n');
}

export async function watchPage(page, engine) {
  const deaths = [];
  let lastMb = 0;
  let longestTaskMs = engine === 'chromium' ? 0 : null;
  const record = (kind, detail) => deaths.push({ kind, at: Date.now(), detail: shortDetail(detail), mb: lastMb });
  const sample = () => {
    const mb = pagePeak(engine);
    if (mb > 0) lastMb = Math.round(mb);
  };
  const browser = page.context().browser();
  const onGone = () => record(DEATH.gone, 'the browser disconnected while the page was open');
  page.on('crash', () => record(DEATH.crashed, 'the renderer process died'));
  browser?.on('disconnected', onGone);
  page.on('pageerror', (error) => record(DEATH.error, error.stack ?? error.message));
  page.on('console', (message) => message.type() === 'error' && record(DEATH.error, `console: ${message.text()}`));
  await page.exposeBinding('__pageHealthReport', (_source, kind, value) => {
    if (kind === 'gpu') record(DEATH.gpu, value);
    if (kind === 'longtask') longestTaskMs = Math.max(longestTaskMs ?? 0, value);
  });
  await page.addInitScript(installProbes);
  const timer = setInterval(sample, SAMPLE_MS);
  sample();
  return {
    hang: (what, limitMs, detail = '') => record(DEATH.hang, `${what} did not finish within ${limitMs} ms${detail ? `: ${detail}` : ''}`),
    note: (kind, detail) => record(kind, detail),
    deaths: () => [...deaths],
    dead: () => deaths.some((d) => d.kind === DEATH.crashed || d.kind === DEATH.gone),
    lastMb: () => lastMb,
    longestTaskMs: () => longestTaskMs,
    stop: () => {
      clearInterval(timer);
      browser?.off('disconnected', onGone);
    },
  };
}

export function expectContextLoss(page) {
  return page.evaluate(() => {
    window.__expectedContextLosses = (window.__expectedContextLosses ?? 0) + 1;
  });
}

export function hostFreeMb() {
  return Math.round(freemem() / MB);
}

function where(engine, mb, freeMb) {
  return `${engine}, page process ${mb} MB, host free ${freeMb} MB`;
}

export function healthVerdict(run, shape, { gateLongTask }) {
  const lines = run.deaths.map((death) => `${death.kind}: ${death.detail} (${where(run.engine, death.mb, run.hostFreeMb)})`);
  const at = `(${where(run.engine, run.lastMb, run.hostFreeMb)})`;
  const longTask = run.longestTaskMs !== null && run.longestTaskMs > shape.longTaskMs;
  if (gateLongTask && longTask) lines.push(`long task: the longest main-thread task took ${run.longestTaskMs} ms, over the ${shape.longTaskMs} ms limit ${at}`);
  const task = run.longestTaskMs === null ? `${run.engine} measures no long tasks` : `${run.engine} longest main-thread task ${run.longestTaskMs} ms`;
  return { ok: lines.length === 0, lines, notes: [`${task}, ${where(run.engine, run.lastMb, run.hostFreeMb).slice(run.engine.length + 2)}`] };
}

const TURN_KEY = '#ui .hud-radio .play-key';
const RUN_BOOT_LIMIT_MS = 400000;
const RUN_TURN_LIMIT_MS = 120000;
const RUN_SAMPLE_MS = 200;
const LEDGER_SAMPLE_MS = 500;

export const RUN_DEFAULTS = { width: 1280, height: 720, menuWaitMs: 20000, idleS: 60, turns: 3 };

async function launch(engine) {
  if (engine === 'chromium') return launchChromium(chromium, {});
  const release = await takeBrowserSlot();
  try {
    const browser = await webkit.launch();
    browser.on('disconnected', release);
    return { browser };
  } catch (error) {
    release();
    throw error;
  }
}

async function playTurns(page, turns) {
  if (turns === 0) return;
  const key = page.locator(TURN_KEY);
  await key.waitFor({ state: 'attached', timeout: RUN_TURN_LIMIT_MS });
  const ready = await key.getAttribute('aria-label');
  const labelIs = (args) => document.querySelector(args.selector)?.getAttribute('aria-label') === args.label;
  const labelIsNot = (args) => document.querySelector(args.selector)?.getAttribute('aria-label') !== args.label;
  for (let turn = 0; turn < turns; turn++) {
    await page.waitForFunction(labelIs, { selector: TURN_KEY, label: ready }, { timeout: RUN_TURN_LIMIT_MS });
    await page.keyboard.press('Space');
    await page.waitForFunction(labelIsNot, { selector: TURN_KEY, label: ready }, { timeout: 5000 }).catch(() => {});
    await page.waitForFunction(labelIs, { selector: TURN_KEY, label: ready }, { timeout: RUN_TURN_LIMIT_MS });
  }
}

export function stepSamplesOf(samples, marks) {
  const starts = [...marks.keys()].sort((a, b) => a - b);
  const stepped = [];
  for (const { at, rss, stage } of samples) {
    const started = starts.filter((start) => start <= at).pop();
    if (started === undefined) continue;
    stepped.push({ at, step: marks.get(started) ?? stage, mb: Math.round(rss) });
  }
  return stepped;
}

function stepPeaksOf(stepped) {
  const peaks = {};
  for (const { step, mb } of stepped) peaks[step] = Math.max(peaks[step] ?? 0, mb);
  return peaks;
}

function readRenderer() {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return 'no WebGL 2';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

function readShown() {
  return document.querySelector('#boot .boot-stage')?.textContent?.replace(/\d+ of \d+/, '').trim().slice(0, 24) || 'playing';
}

function readMark() {
  for (const key of Object.keys(window.sessionStorage)) if (key.endsWith('.boot-mark')) return window.sessionStorage.getItem(key);
  return null;
}

export function noteStop(watch, error, waiting) {
  if (watch.dead()) return;
  if (error?.name === 'TimeoutError') watch.hang(waiting.what, waiting.limitMs, error.message.split('\n')[0]);
  else watch.note(DEATH.error, `the run stopped while it waited for ${waiting.what}: ${error?.stack ?? error}`);
}

function noteMark(marks, saved) {
  const parsed = JSON.parse(saved ?? 'null');
  if (parsed && typeof parsed === 'object') {
    marks.set(parsed.startedAt, parsed.step);
    return;
  }
  const last = [...marks.keys()].sort((a, b) => a - b).pop();
  if (last !== undefined && marks.get(last) !== null) marks.set(Date.now(), null);
}

function contextOptions({ shape, width, height }) {
  if (!shape) return { viewport: { width, height } };
  if (!PHONE_SHAPES[shape]) throw new Error(`playOneRun got an unknown shape ${shape}; use one of ${Object.keys(PHONE_SHAPES).join(', ')}`);
  return PHONE_SHAPES[shape];
}

export async function playOneRun(engine, url, options = {}) {
  const { width, height, menuWaitMs, idleS, turns, shape, sample } = { ...RUN_DEFAULTS, ...options };
  const { browser } = await launch(engine);
  const context = await browser.newContext(contextOptions({ shape, width, height }));
  const page = await context.newPage();
  const watch = await watchPage(page, engine);
  let loads = 0;
  page.on('load', () => loads++);
  let stage = 'menu';
  let peak = 0;
  let menuMb = 0;
  const peaks = {};
  const samples = [];
  const marks = new Map();
  const timer = setInterval(() => {
    if (stage === 'menu') return;
    const rss = pagePeak(engine);
    samples.push({ at: Date.now(), rss, stage });
    peak = Math.max(peak, rss);
    peaks[stage] = Math.max(peaks[stage] ?? 0, Math.round(rss));
  }, RUN_SAMPLE_MS);
  const stageTimer = setInterval(async () => {
    try {
      const shown = await page.evaluate(readShown);
      if (stage !== 'idle' && stage !== 'menu') stage = shown;
      noteMark(marks, await page.evaluate(readMark));
    } catch {}
  }, 300);
  const ledgerTimer = sample ? setInterval(() => void sample(page).catch(() => {}), LEDGER_SAMPLE_MS) : null;
  const startedAt = Date.now();
  let renderer = 'unknown';
  let waiting = { what: 'the start menu', limitMs: RUN_BOOT_LIMIT_MS };
  try {
    await page.goto(url);
    await page.waitForSelector('#ui .start-menu', { state: 'visible', timeout: RUN_BOOT_LIMIT_MS });
    await page.waitForTimeout(menuWaitMs);
    menuMb = pagePeak(engine);
    stage = 'new game';
    waiting = { what: 'the boot from New game', limitMs: RUN_BOOT_LIMIT_MS };
    await page.locator('#ui .start-menu').getByText('New game').click();
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.waitForFunction(() => document.getElementById('boot') === null, null, { timeout: RUN_BOOT_LIMIT_MS });
    stage = 'playing';
    renderer = await page.evaluate(readRenderer).catch(() => renderer);
    waiting = { what: `${turns} turns`, limitMs: RUN_TURN_LIMIT_MS };
    await playTurns(page, turns);
    stage = 'idle';
    waiting = { what: `${idleS} s idle`, limitMs: 0 };
    await new Promise((resolve) => setTimeout(resolve, idleS * 1000));
    if (await page.locator('.crash-screen').count()) watch.note(DEATH.crashScreen, 'the crash screen showed');
  } catch (error) {
    noteStop(watch, error, waiting);
  }
  clearInterval(timer);
  clearInterval(stageTimer);
  if (ledgerTimer) clearInterval(ledgerTimer);
  watch.stop();
  await browser.close();
  const stepped = stepSamplesOf(samples, marks);
  return {
    menuMb: Math.round(menuMb),
    peakMb: Math.round(peak),
    peaks,
    stepPeaks: stepPeaksOf(stepped),
    samples: stepped,
    renderer,
    loads,
    deaths: watch.deaths(),
    lastMb: watch.lastMb(),
    longestTaskMs: watch.longestTaskMs(),
    seconds: Math.round((Date.now() - startedAt) / 1000),
  };
}
