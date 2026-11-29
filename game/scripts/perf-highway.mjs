import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { HIGHWAY_SCENE } from '../src/bench/highway-scene.ts';
import { timeHighwayTurns } from '../src/bench/highway-turns.ts';
import { initPhysics } from '../src/phys/drive.ts';
import { setThinning } from '../src/sim/fidelity.ts';

const SHOWN_TIMER_MS = 5;

function argOf(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

function positiveInts(name, fallback) {
  const text = argOf(name, fallback);
  const values = text.split(',').map(Number);
  if (values.some((n) => !Number.isInteger(n) || n <= 0)) throw new Error(`--${name} must be positive integers like 3,6,8, got "${text}"`);
  return values;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function round(ms) {
  return Math.round(ms * 10) / 10;
}

function rowOf(played, turns) {
  const timers = Object.entries(played.timers)
    .map(([name, stat]) => [name, round(stat.total / turns)])
    .filter(([, ms]) => ms >= SHOWN_TIMER_MS)
    .sort((a, b) => b[1] - a[1]);
  return { stretch: played.stretch, turnMedianMs: round(median(played.turnMs)), turnWorstMs: round(Math.max(...played.turnMs)), previewMedianMs: round(median(played.previewMs)), hostiles: played.hostiles.join(','), shots: played.shots, digest: played.digest, perTurnMs: Object.fromEntries(timers) };
}

const [turns] = positiveInts('turns', '10');
const [warm] = positiveInts('warm', '2');
const [seed] = positiveInts('seed', String(HIGHWAY_SCENE.seed));
const stretches = positiveInts('stretches', '3,6,8');
const out = argOf('out', 'tmp/perf-highway.json');
await initPhysics();
setThinning(true);
const rows = stretches.map((stretch) => {
  const row = rowOf(timeHighwayTurns(seed, stretch, turns, warm), turns);
  console.log(JSON.stringify(row));
  return row;
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify({ seed, turns, warm, rows }, null, 1)}\n`);
console.log(`Wrote ${out}`);
