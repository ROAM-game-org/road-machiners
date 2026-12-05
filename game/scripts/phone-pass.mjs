import { DEATH, gapTable, healthVerdict, hostFreeMb, ledgerSampler, ledgerTable, peakStep, playOneRun, sessionVerdict } from './page-health.mjs';
import { readSessionShape } from './memory-budgets.mjs';
import { buildGame, startPreview } from './served-build.mjs';

const PHONE_DIST = 'tmp/phone-dist';
const PHONE_PASS_LIMIT_S = 600;
const PHONE_RUNS = [
  { name: 'landscape', shape: 'landscape', tier: 'handheld' },
  { name: 'portrait', shape: 'portrait', tier: 'handheld' },
  { name: 'floor landscape', shape: 'landscape', tier: 'floor' },
];

function shapeLine({ name, tier }, run, tierBy) {
  const top = peakStep(run.stepPeaks);
  const where = top ? ` in "${top.step}"` : '';
  return `phone pass: ${name} ${run.seconds} s, page ${run.peakMb} MB${where} (info), menu ${run.menuMb} MB, WebGL ${run.renderer}, ${tier} tier from ${tierBy}`;
}

function tierWitness() {
  let device = null;
  const read = async (page) => {
    if (device !== null) return;
    device = await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0);
  };
  return { read, by: () => (device ? 'the device' : 'the address') };
}

async function playShape(url, phoneRun, session, log) {
  const { name, shape } = phoneRun;
  const ledger = ledgerSampler();
  const tier = tierWitness();
  const sample = async (page) => {
    await tier.read(page);
    await ledger.sample(page);
  };
  const run = await playOneRun('webkit', url, { shape, sample });
  log(shapeLine(phoneRun, run, tier.by()));
  log(`phone ${name} ledger peaks from ${ledger.count()} readings:\n${ledgerTable(ledger.peaks()).join('\n')}`);
  log(`phone ${name} main thread, longest boot frame gaps (info):\n${gapTable(ledger.gaps()).join('\n')}`);
  const health = healthVerdict({ ...run, engine: 'webkit', hostFreeMb: hostFreeMb() }, session, { gateLongTask: false });
  log(health.notes.join('\n'));
  return [...health.lines, ...sessionVerdict(ledger, session)].map((line) => `phone ${name}: ${line}`);
}

async function playShapes(url, log) {
  const lines = [];
  for (const phoneRun of PHONE_RUNS) lines.push(...(await playShape(`${url}?probe&tier=${phoneRun.tier}`, phoneRun, readSessionShape(PHONE_DIST, phoneRun.tier), log)));
  return lines;
}

export async function phonePass(log) {
  const startedAt = Date.now();
  buildGame(PHONE_DIST);
  const preview = await startPreview(PHONE_DIST, { stdio: 'ignore' });
  try {
    const lines = await playShapes(preview.url, log);
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    log(`phone pass took ${seconds} s with the build`);
    if (seconds > PHONE_PASS_LIMIT_S) lines.push(`${DEATH.hang}: the phone pass took ${seconds} s, over its ${PHONE_PASS_LIMIT_S} s limit`);
    return lines;
  } finally {
    preview.stop();
  }
}
