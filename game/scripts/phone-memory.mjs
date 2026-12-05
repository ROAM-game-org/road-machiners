import { PHONE_SHAPES, playOneRun, readBudget, RUN_DEFAULTS } from './page-health.mjs';

const USAGE = 'Usage: node scripts/phone-memory.mjs <url> [--shape landscape|portrait] [--at "<step>" <seconds>] [--turns <n>] [--idle <seconds>]';

const FLAGS = {
  '--shape': (options, next) => { options.shape = next(); },
  '--at': (options, next) => { options.at = { step: next(), seconds: Number(next()) }; },
  '--turns': (options, next) => { options.turns = Number(next()); },
  '--idle': (options, next) => { options.idleS = Number(next()); },
};

function readArgs(argv) {
  const options = { url: undefined, shape: 'landscape', at: null, turns: RUN_DEFAULTS.turns, idleS: RUN_DEFAULTS.idleS };
  let i = 0;
  const next = () => argv[++i];
  for (; i < argv.length; i++) {
    const flag = FLAGS[argv[i]];
    if (flag) flag(options, next);
    else options.url = argv[i];
  }
  return options;
}

const ARG_CHECKS = [
  [(o) => !o.url, ''],
  [(o) => !PHONE_SHAPES[o.shape], (o) => `Unknown shape ${o.shape}. `],
  [(o) => o.at && !(o.at.step && o.at.seconds >= 0), '--at needs a step and seconds. '],
  [(o) => !(o.turns >= 0 && o.idleS >= 0), '--turns and --idle take a number of 0 or more. '],
];

function argProblem(options) {
  const failed = ARG_CHECKS.find(([fails]) => fails(options));
  if (!failed) return null;
  return typeof failed[1] === 'function' ? failed[1](options) : failed[1];
}

function parseArgs(argv) {
  const options = readArgs(argv);
  const problem = argProblem(options);
  if (problem !== null) throw new Error(`${problem}${USAGE}`);
  return options;
}

function stepReadings(samples) {
  const steps = new Map();
  for (const { at, step, mb } of samples) {
    const seen = steps.get(step);
    if (seen) seen.peakMb = Math.max(seen.peakMb, mb);
    else steps.set(step, { step, startAt: at, startMb: mb, peakMb: mb });
  }
  return [...steps.values()];
}

function readingAt(samples, step, seconds) {
  const inStep = samples.filter((s) => s.step === step);
  if (inStep.length === 0) return null;
  const until = inStep[0].at + seconds * 1000;
  return Math.max(...inStep.filter((s) => s.at <= until).map((s) => s.mb));
}

const options = parseArgs(process.argv.slice(2));
const budget = readBudget();
const run = await playOneRun('webkit', options.url, { shape: options.shape, turns: options.turns, idleS: options.idleS });
const started = run.samples[0]?.at ?? 0;
console.log(`phone memory, ${options.shape}, WebGL ${run.renderer}, ${run.seconds} s, menu ${run.menuMb} MB, peak ${run.peakMb} MB, limit ${budget.phoneMb} MB`);
for (const r of stepReadings(run.samples)) console.log(`${String(((r.startAt - started) / 1000).toFixed(1)).padStart(6)} s  start ${String(r.startMb).padStart(5)} MB  peak ${String(r.peakMb).padStart(5)} MB  ${r.step}`);
if (options.at) console.log(`at "${options.at.step}" + ${options.at.seconds} s: ${readingAt(run.samples, options.at.step, options.at.seconds) ?? 'step never ran'} MB`);
for (const death of run.deaths) console.log(`${death.kind}: ${death.detail} (${death.mb} MB)`);
