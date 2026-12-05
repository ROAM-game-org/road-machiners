import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const NEW_KINDS = { PageDied: 'died', StartLeft: 'left', PageDiscarded: 'discarded' };
const OLD_NAMES = new Set(['BootUnfinished', 'AfterBootDied']);
const TOKEN = /(?:died in|left in|page of \S+ in) (boot|play)\/[a-z]+\/(\S+?)(?:\.| with)/;
const SLOW_START = 'SlowStart';
const FROZE = /froze the page for ([\d.]+) s in (?:boot|play)\/[a-z]+\/(\S+?)\./;
const OLD_STEP = /in the step: (.+?), started from:/;
const LAST_ANSWER = /The page last answered (\d+) s before it stopped/;
const MEMORY = /Memory: (\d+) of/;
const HELD = /Held: (\d+) MB on the GPU, (\d+) MB in arrays, (\d+) MB of sound, (\d+) MB in the worker/;
const SHAPE_LADDER = ['desktop', 'handheld', 'lean', 'floor'];
const STEPPED_DOWN = /^(\w+) to (\w+)$/;
const UNEXPLAINED_HELD_SHARE = 0.5;
const HELD_BUCKETS = [
  { under: 1000, label: 'under 1000 MB' },
  { under: 1500, label: '1000 to 1500 MB' },
  { under: 2000, label: '1500 to 2000 MB' },
];

function engineOf(userAgent) {
  if (/Firefox\//.test(userAgent)) return 'firefox';
  if (/Chrome\/|Chromium\//.test(userAgent)) return 'chromium';
  if (/AppleWebKit\//.test(userAgent)) return 'webkit';
  return 'other';
}

function numberIn(message, pattern) {
  const found = message.match(pattern);
  return found ? Number(found[1]) : null;
}

function heldIn(message) {
  const found = message.match(HELD);
  return found ? found.slice(1, 5).reduce((sum, mb) => sum + Number(mb), 0) : null;
}

function newShape(name, message) {
  const token = message.match(TOKEN);
  return { kind: NEW_KINDS[name], phase: token?.[1] ?? null, step: token ? token[2].replaceAll('-', ' ') : null };
}

function oldShape(name, message) {
  const left = /closed or reloaded|was hidden/.test(message);
  return { kind: left ? 'left' : 'died', phase: name === 'AfterBootDied' ? 'play' : 'boot', step: message.match(OLD_STEP)?.[1] ?? null };
}

function shapeOf(error) {
  const message = String(error.message ?? '');
  if (error.name in NEW_KINDS) return newShape(error.name, message);
  return OLD_NAMES.has(error.name) ? oldShape(error.name, message) : null;
}

function signsOf(report) {
  const message = String(report.error.message ?? '');
  return { engine: engineOf(String(report.userAgent ?? '')), build: report.build ?? null, beatAgeS: numberIn(message, LAST_ANSWER), memoryMb: numberIn(message, MEMORY), heldMb: heldIn(message) };
}

function stepPairOf(record) {
  if (record.length < 2) return null;
  const [before, last] = record.slice(-2);
  if (SHAPE_LADDER.indexOf(before.shape) >= SHAPE_LADDER.indexOf(last.shape)) return null;
  return `${before.shape} to ${last.shape}`;
}

function heldUnderEarlier(record) {
  const last = record.at(-1);
  const earlier = record.slice(0, -1).map((death) => death.heldMb).filter((mb) => mb !== null);
  return last?.heldMb != null && earlier.length > 0 && last.heldMb < UNEXPLAINED_HELD_SHARE * Math.min(...earlier);
}

const NO_START = { deadShape: null, declaredMb: null, deviceGb: null, recordLength: null, stepPair: null, notMemory: false };

function deadSignsOf(deadShape, record) {
  return { deadShape, declaredMb: record.at(-1)?.declaredMb ?? null, stepPair: stepPairOf(record), notMemory: deadShape === 'floor' || heldUnderEarlier(record) };
}

function startSignsOf(start) {
  if (!start) return NO_START;
  const record = Array.isArray(start.record) ? start.record : [];
  const dead = start.deadShape ? deadSignsOf(start.deadShape, record) : {};
  return { ...NO_START, deviceGb: start.deviceGb ?? null, recordLength: record.length, ...dead };
}

export function readDeath(report) {
  const shape = report?.error ? shapeOf(report.error) : null;
  return shape ? { ...shape, ...signsOf(report), ...startSignsOf(report.start) } : null;
}

export function readSteppedDown(report) {
  if (report?.error?.name !== 'SteppedDown') return null;
  const found = String(report.error.message).match(STEPPED_DOWN);
  return found ? { pair: `${found[1]} to ${found[2]}` } : null;
}

function frozeIn(message) {
  const found = message.match(FROZE);
  return found ? { step: found[2].replaceAll('-', ' '), seconds: Number(found[1]) } : { step: null, seconds: null };
}

export function readSlowStart(report) {
  if (report?.error?.name !== SLOW_START) return null;
  return { ...frozeIn(String(report.error.message)), engine: engineOf(String(report.userAgent ?? '')) };
}

function answerBucket(seconds) {
  if (seconds === null) return 'unknown';
  if (seconds < 10) return 'under 10 s';
  return seconds <= 60 ? '10 to 60 s' : 'over 60 s';
}

function memoryBucket(mb) {
  if (mb === null) return 'unknown';
  const floor = Math.floor(mb / 500) * 500;
  return `${floor} to ${floor + 500} MB`;
}

function heldBucket(mb) {
  if (mb === null) return 'no reading';
  return HELD_BUCKETS.find((bucket) => mb < bucket.under)?.label ?? 'over 2000 MB';
}

function countLine(label, values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  return `${label}: ${ranked.map(([value, count]) => `${value} ${count}`).join(', ')}`;
}

function slowLines(slow) {
  if (slow.length === 0) return ['slow starts 0'];
  return [`slow starts ${slow.length}, not deaths`, countLine('slow step', slow.map((start) => start.step ?? 'unknown')), countLine('slow engine', slow.map((start) => start.engine))];
}

function stepDownLine(deaths, steps) {
  const pairs = new Map();
  const tally = (pair, key) => pairs.set(pair, { held: 0, again: 0, ...pairs.get(pair), [key]: (pairs.get(pair)?.[key] ?? 0) + 1 });
  for (const step of steps) tally(step.pair, 'held');
  for (const death of deaths) if (death.stepPair) tally(death.stepPair, 'again');
  if (pairs.size === 0) return 'step downs: none';
  return `step downs: ${[...pairs].map(([pair, { held, again }]) => `${pair} held ${held}, died again ${again}`).join('; ')}`;
}

function shapeLines(deaths, steps) {
  return [
    countLine('dead shape', deaths.map((death) => death.deadShape ?? 'no shape')),
    countLine('declared', deaths.map((death) => memoryBucket(death.declaredMb ?? null))),
    countLine('device', deaths.map((death) => (death.deviceGb == null ? 'unknown' : `${death.deviceGb} GB`))),
    countLine('record', deaths.map((death) => (death.recordLength == null ? 'no start' : `${death.recordLength} deaths`))),
    stepDownLine(deaths, steps),
    `not explained by memory: ${deaths.filter((death) => death.notMemory).length}`,
  ];
}

export function censusOf(deaths, unread, slow = [], steps = []) {
  return [
    ...slowLines(slow),
    `deaths ${deaths.length}, unread ${unread}`,
    countLine('kind', deaths.map((death) => death.kind)),
    countLine('phase', deaths.map((death) => death.phase ?? 'unknown')),
    countLine('step', deaths.map((death) => death.step ?? 'unknown')),
    countLine('engine', deaths.map((death) => death.engine)),
    countLine('build', deaths.map((death) => death.build ?? 'unknown')),
    countLine('last answer', deaths.map((death) => answerBucket(death.beatAgeS))),
    countLine('memory', deaths.map((death) => memoryBucket(death.memoryMb))),
    countLine('held', deaths.map((death) => heldBucket(death.heldMb))),
    ...shapeLines(deaths, steps),
  ];
}

function readReport(path) {
  try {
    return JSON.parse(gunzipSync(readFileSync(path)).toString('utf8'));
  } catch {
    return undefined;
  }
}

export function readFolder(folder) {
  const reports = readdirSync(folder).map((name) => readReport(join(folder, name)));
  const read = reports.filter((report) => report !== undefined);
  return { files: reports.length, unread: reports.length - read.length, deaths: read.map(readDeath).filter(Boolean), slow: read.map(readSlowStart).filter(Boolean), steps: read.map(readSteppedDown).filter(Boolean) };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2];
  if (!folder) throw new Error('Usage: npm run deaths -- <folder of report .json.gz files>');
  const { deaths, unread, slow, steps } = readFolder(folder);
  console.log(censusOf(deaths, unread, slow, steps).join('\n'));
}
