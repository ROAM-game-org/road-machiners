import { healthVerdict, hostFreeMb, ledgerSampler, ledgerTable, playOneRun, PROCESS, processMemory, RUN_DEFAULTS, sessionVerdict } from './page-health.mjs';
import { sourceSessionShape, tierOfUrl } from './session-shape.mjs';

const checkOnly = process.argv.includes('--check');
const args = process.argv.slice(2).filter((arg) => arg !== '--check');
const given = args[0] ?? (checkOnly ? 'http://localhost:4173/' : undefined);
if (!given) throw new Error('Usage: node scripts/boot-memory.mjs <url> [runs] [width] [height] [menuWaitMs], or --check');
const runs = Number(args[1] ?? 3);
const width = Number(args[2] ?? RUN_DEFAULTS.width);
const height = Number(args[3] ?? RUN_DEFAULTS.height);
const MENU_WAIT_MS = Number(args[4] ?? process.env.BOOT_MEMORY_MENU_WAIT_MS ?? RUN_DEFAULTS.menuWaitMs);
const url = withProbe(given);
const SHAPE = sourceSessionShape(tierOfUrl(url));
const ENGINES = (process.env.BOOT_MEMORY_ENGINES ?? 'webkit,chromium').split(',').filter((engine) => engine in PROCESS);
const TURNS = RUN_DEFAULTS.turns;
const IDLE_S = Number(process.env.BOOT_MEMORY_IDLE_S ?? RUN_DEFAULTS.idleS);
const GONE_WAIT_MS = 8000;

function withProbe(address) {
  const parsed = new URL(address);
  parsed.searchParams.set('probe', '');
  return parsed.href;
}

for (const [name, value] of Object.entries({ ...SHAPE.budgetsMb, longTaskMs: SHAPE.longTaskMs })) {
  if (!(value > 0)) throw new Error(`the session shape has no positive ${name}`);
}
if (![runs, width, height, MENU_WAIT_MS].every((n) => Number.isFinite(n) && n >= 0)) throw new Error(`boot-memory got a bad number in ${args.slice(1).join(' ')}`);
if (checkOnly) process.exit(0);

async function gone(engine, before) {
  const deadline = Date.now() + GONE_WAIT_MS;
  while (Date.now() < deadline) {
    const left = processMemory(engine).filter((p) => !before.has(p.pid));
    if (left.length === 0) return [];
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return processMemory(engine).filter((p) => !before.has(p.pid));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const problems = [];
if (ENGINES.length === 0) throw new Error(`BOOT_MEMORY_ENGINES ${process.env.BOOT_MEMORY_ENGINES} names no engine`);
for (const engine of ENGINES) {
  const before = new Set(processMemory(engine).map((p) => p.pid));
  const results = [];
  for (let run = 0; run < runs; run++) {
    const ledger = ledgerSampler();
    const result = await playOneRun(engine, url, { width, height, menuWaitMs: MENU_WAIT_MS, idleS: IDLE_S, sample: ledger.sample });
    console.log(engine, `run ${run + 1}`, JSON.stringify(result));
    console.log(`${engine} run ${run + 1} ledger peaks from ${ledger.count()} readings:\n${ledgerTable(ledger.peaks()).join('\n')}`);
    problems.push(...sessionVerdict(ledger, SHAPE).map((line) => `${engine} run ${run + 1}: ${line}`));
    results.push(result);
    const left = await gone(engine, before);
    if (left.length > 0) problems.push(`${engine} left ${left.length} processes running after run ${run + 1}`);
  }
  const peak = median(results.map((r) => r.peakMb));
  const bootPeak = median(results.map((r) => Math.max(0, ...Object.entries(r.peaks).filter(([step]) => step !== 'playing' && step !== 'idle').map(([, mb]) => mb))));
  console.log(`${engine} median page process peak before the first turn (boot steps only): ${bootPeak} MB (info)`);
  console.log(`${engine} median page process peak from New game to ${TURNS} turns and ${IDLE_S} s idle: ${peak} MB, menu ${median(results.map((r) => r.menuMb))} MB (info)`);
  for (const result of results) {
    const health = healthVerdict({ ...result, engine, hostFreeMb: hostFreeMb() }, SHAPE, { gateLongTask: false });
    console.log(health.notes.join('\n'));
    problems.push(...health.lines);
    if (result.loads !== 1) problems.push(`${engine}: the page loaded ${result.loads} times, so New game reloaded it`);
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('boot memory within the session shape');
