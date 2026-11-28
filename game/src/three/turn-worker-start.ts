export type AfterBootSteps = {
  mark: (step: string) => void;
  startTurns: () => Promise<void>;
  keep: () => void;
  tilesFilled: Promise<void>;
  end: () => void;
};

export async function afterBoot(finish: Promise<void>, steps: AfterBootSteps): Promise<void> {
  try {
    await finish;
    steps.mark('starting the turn worker');
    await steps.startTurns();
  } finally {
    await finishGround(steps);
  }
}

async function finishGround(steps: AfterBootSteps): Promise<void> {
  try {
    steps.mark('writing the ground cache');
    steps.keep();
    steps.mark('filling the ground tiles');
    await steps.tilesFilled;
  } finally {
    steps.end();
  }
}
