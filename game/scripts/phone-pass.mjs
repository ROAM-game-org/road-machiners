import { DEATH, healthVerdict, hostFreeMb, ledgerSampler, ledgerTable, ledgerVerdict, overrunVerdict, peakStep, PHONE_SHAPES, playOneRun } from './page-health.mjs';
import { readMemoryBudgets } from './memory-budgets.mjs';
import { buildGame, startPreview } from './served-build.mjs';

const PHONE_DIST = 'tmp/phone-dist';
const PHONE_PASS_LIMIT_S = 600;
const PHONE_QUERY = '?probe&tier=handheld';

function shapeLine(shape, run, tierBy) {
  const top = peakStep(run.stepPeaks);
  const where = top ? ` in "${top.step}"` : '';
  return `phone pass: ${shape} ${run.seconds} s, page ${run.peakMb} MB${where} (info), menu ${run.menuMb} MB, WebGL ${run.renderer}, handheld tier from ${tierBy}`;
}

function tierWitness() {
  let device = null;
  const read = async (page) => {
    if (device !== null) return;
    device = await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0);
  };
  return { read, by: () => (device ? 'the device' : 'the address') };
}

async function playShape(url, shape, budgets, log) {
  const ledger = ledgerSampler();
  const tier = tierWitness();
  const sample = async (page) => {
    await tier.read(page);
    await ledger.sample(page);
  };
  const run = await playOneRun('webkit', url, { shape, sample });
  log(shapeLine(shape, run, tier.by()));
  log(`phone ${shape} ledger peaks from ${ledger.count()} readings:\n${ledgerTable(ledger.peaks()).join('\n')}`);
  const health = healthVerdict({ ...run, engine: 'webkit', hostFreeMb: hostFreeMb(), budgetMb: Infinity }, { longTaskMs: Infinity }, { gateLongTask: false });
  log(health.notes.join('\n'));
  const noReading = ledger.count() === 0 ? ['the ledger gave no reading, so the probe is missing from the build'] : [];
  return [...health.lines, ...noReading, ...ledgerVerdict(ledger.peaks(), budgets), ...overrunVerdict(ledger.overruns())].map((line) => `phone ${shape}: ${line}`);
}

async function playShapes(url, budgets, log) {
  const lines = [];
  for (const shape of Object.keys(PHONE_SHAPES)) lines.push(...(await playShape(url, shape, budgets, log)));
  return lines;
}

export async function phonePass(log) {
  const startedAt = Date.now();
  buildGame(PHONE_DIST);
  const budgets = readMemoryBudgets(PHONE_DIST, 'handheld');
  const preview = await startPreview(PHONE_DIST, { stdio: 'ignore' });
  try {
    const lines = await playShapes(`${preview.url}${PHONE_QUERY}`, budgets, log);
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    log(`phone pass took ${seconds} s with the build`);
    if (seconds > PHONE_PASS_LIMIT_S) lines.push(`${DEATH.hang}: the phone pass took ${seconds} s, over its ${PHONE_PASS_LIMIT_S} s limit`);
    return lines;
  } finally {
    preview.stop();
  }
}
