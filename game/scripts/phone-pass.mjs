import { DEATH, healthVerdict, hostFreeMb, peakStep, PHONE_SHAPES, playOneRun } from './page-health.mjs';
import { buildGame, startPreview } from './served-build.mjs';

const PHONE_DIST = 'tmp/phone-dist';
const PHONE_PASS_LIMIT_S = 600;

function shapeLine(shape, run, phoneMb) {
  const top = peakStep(run.stepPeaks);
  const where = top ? ` in "${top.step}"` : '';
  return `phone pass: ${shape} ${run.seconds} s, peak ${run.peakMb} MB${where}, limit ${phoneMb} MB, menu ${run.menuMb} MB, WebGL ${run.renderer}`;
}

async function playShapes(url, budget, log) {
  const lines = [];
  for (const shape of Object.keys(PHONE_SHAPES)) {
    const run = await playOneRun('webkit', url, { shape });
    log(shapeLine(shape, run, budget.phoneMb));
    const health = healthVerdict({ ...run, engine: 'webkit', hostFreeMb: hostFreeMb(), budgetMb: budget.phoneMb }, budget, { gateLongTask: false });
    log(health.notes.join('\n'));
    lines.push(...health.lines.map((line) => `phone ${shape}: ${line}`));
  }
  return lines;
}

export async function phonePass(budget, log) {
  const startedAt = Date.now();
  buildGame(PHONE_DIST);
  const preview = await startPreview(PHONE_DIST, { stdio: 'ignore' });
  try {
    const lines = await playShapes(preview.url, budget, log);
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    log(`phone pass took ${seconds} s with the build`);
    if (seconds > PHONE_PASS_LIMIT_S) lines.push(`${DEATH.hang}: the phone pass took ${seconds} s, over its ${PHONE_PASS_LIMIT_S} s limit`);
    return lines;
  } finally {
    preview.stop();
  }
}
