import { describe, expect, it } from 'vitest';
import { afterBoot, type AfterBootSteps } from './turn-worker-start';

function deferred(): { promise: Promise<void>; done: () => void } {
  let done!: () => void;
  const promise = new Promise<void>((resolve) => (done = resolve));
  return { promise, done };
}

function recordingSteps(calls: string[], jobs: { turns?: Promise<void>; tiles?: Promise<void> } = {}): AfterBootSteps {
  return {
    mark: (step) => void calls.push(`mark ${step}`),
    startTurns: () => {
      calls.push('turns');
      return jobs.turns ?? Promise.resolve();
    },
    keep: () => void calls.push('keep'),
    tilesFilled: jobs.tiles ?? Promise.resolve(),
    end: () => void calls.push('end'),
  };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}

describe('the boot order', () => {
  it('marks and runs the turn worker, the cache write and the tile fill, each after the one before, then ends the mark', async () => {
    const calls: string[] = [];
    const boot = deferred();
    const turns = deferred();

    const ordered = afterBoot(boot.promise, recordingSteps(calls, { turns: turns.promise }));
    await settle();
    expect(calls).toEqual([]);
    boot.done();
    await settle();
    expect(calls).toEqual(['mark starting the turn worker', 'turns']);
    turns.done();
    await ordered;

    expect(calls).toEqual(['mark starting the turn worker', 'turns', 'mark writing the ground cache', 'keep', 'mark filling the ground tiles', 'end']);
  });

  it('keeps the boot mark while the ground tiles still fill', async () => {
    const calls: string[] = [];
    const tiles = deferred();

    const ordered = afterBoot(Promise.resolve(), recordingSteps(calls, { tiles: tiles.promise }));
    await settle();
    expect(calls).not.toContain('end');
    tiles.done();
    await ordered;

    expect(calls.at(-1)).toBe('end');
  });

  it('still keeps the bake and ends the mark when the turn worker fails to start', async () => {
    const calls: string[] = [];

    const ordered = afterBoot(Promise.resolve(), { ...recordingSteps(calls), startTurns: () => Promise.reject(new Error('no worker')) });

    await expect(ordered).rejects.toThrow('no worker');
    expect(calls).toEqual(['mark starting the turn worker', 'mark writing the ground cache', 'keep', 'mark filling the ground tiles', 'end']);
  });
});
