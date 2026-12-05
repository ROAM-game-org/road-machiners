import { healthVerdict, hostFreeMb, playOneRun, PROCESS, processMemory, readBudget, RUN_DEFAULTS } from './page-health.mjs';

const checkOnly = process.argv.includes('--check');
const args = process.argv.slice(2).filter((arg) => arg !== '--check');
const url = args[0] ?? (checkOnly ? 'http://localhost:4173/' : undefined);
if (!url) throw new Error('Usage: node scripts/boot-memory.mjs <url> [runs] [width] [height] [menuWaitMs], or --check');
const runs = Number(args[1] ?? 3);
const width = Number(args[2] ?? RUN_DEFAULTS.width);
const height = Number(args[3] ?? RUN_DEFAULTS.height);
const MENU_WAIT_MS = Number(args[4] ?? process.env.BOOT_MEMORY_MENU_WAIT_MS ?? RUN_DEFAULTS.menuWaitMs);
const BUDGET = readBudget();
const RUN_BUDGET_MB = Number(process.env.BOOT_MEMORY_WEBKIT_MB ?? BUDGET.runMb);
const ENGINES = (process.env.BOOT_MEMORY_ENGINES ?? 'webkit,chromium').split(',').filter((engine) => engine in PROCESS);
const CHROMIUM_BUDGET_MB = Number(process.env.BOOT_MEMORY_CHROMIUM_MB ?? BUDGET.chromiumRunMb);
const TURNS = RUN_DEFAULTS.turns;
const IDLE_S = Number(process.env.BOOT_MEMORY_IDLE_S ?? RUN_DEFAULTS.idleS);
const GONE_WAIT_MS = 8000;

for (const [name, value] of Object.entries({ bootMb: BUDGET.bootMb, runMb: RUN_BUDGET_MB, chromiumRunMb: CHROMIUM_BUDGET_MB, tabMb: BUDGET.tabMb, longTaskMs: BUDGET.longTaskMs })) {
  if (!(value > 0)) throw new Error(`boot-memory-budget.json has no positive ${name}`);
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
    const result = await playOneRun(engine, url, { width, height, menuWaitMs: MENU_WAIT_MS, idleS: IDLE_S });
    console.log(engine, `run ${run + 1}`, JSON.stringify(result));
    results.push(result);
    const left = await gone(engine, before);
    if (left.length > 0) problems.push(`${engine} left ${left.length} processes running after run ${run + 1}`);
  }
  const peak = median(results.map((r) => r.peakMb));
  const bootPeak = median(results.map((r) => Math.max(0, ...Object.entries(r.peaks).filter(([step]) => step !== 'playing' && step !== 'idle').map(([, mb]) => mb))));
  console.log(`${engine} median peak before the first turn (boot steps only): ${bootPeak} MB`);
  console.log(`${engine} median peak from New game to ${TURNS} turns and ${IDLE_S} s idle: ${peak} MB (menu ${median(results.map((r) => r.menuMb))} MB)`);
  for (const result of results) {
    const health = healthVerdict({ ...result, engine, hostFreeMb: hostFreeMb(), budgetMb: Infinity }, BUDGET, { gateLongTask: false });
    console.log(health.notes.join('\n'));
    problems.push(...health.lines);
    if (result.loads !== 1) problems.push(`${engine}: the page loaded ${result.loads} times, so New game reloaded it`);
  }
  if (engine === 'webkit') {
    if (bootPeak > BUDGET.bootMb) problems.push(`webkit median boot peak ${bootPeak} MB is over the ${BUDGET.bootMb} MB budget`);
    if (peak > RUN_BUDGET_MB) problems.push(`webkit median run peak ${peak} MB is over the ${RUN_BUDGET_MB} MB budget`);
  }
  if (engine === 'chromium' && peak > CHROMIUM_BUDGET_MB) problems.push(`chromium median peak ${peak} MB is over the ${CHROMIUM_BUDGET_MB} MB budget`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('boot memory within budget');
