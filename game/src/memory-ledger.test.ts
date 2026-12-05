import { describe, expect, it } from 'vitest';
import { MemoryLedger, memoryLine } from './memory-ledger';

const MB = 1024 * 1024;

describe('MemoryLedger', () => {
  it('counts a held block under its category and owner', () => {
    const ledger = new MemoryLedger();
    ledger.hold('ground.baked', 'gpu', {}, 200 * MB);
    ledger.hold('music.kit', 'sound', {}, 50 * MB);

    expect(ledger.snapshot()).toMatchObject({ gpuMb: 200, soundMb: 50, arraysMb: 0, workerMb: 0, totalMb: 250 });
    expect(ledger.snapshot().top).toEqual([
      { owner: 'ground.baked', mb: 200 },
      { owner: 'music.kit', mb: 50 },
    ]);
  });

  it('forgets a released block', () => {
    const ledger = new MemoryLedger();
    const kit = {};
    ledger.hold('music.kit', 'sound', kit, 50 * MB);

    ledger.release(kit);

    expect(ledger.snapshot()).toMatchObject({ soundMb: 0, totalMb: 0, top: [] });
    expect(ledger.count()).toBe(0);
  });

  it('refuses to release a block it never held', () => {
    const ledger = new MemoryLedger();

    expect(() => ledger.release({})).toThrow(/does not hold/);
  });

  it('refuses to hold one block twice', () => {
    const ledger = new MemoryLedger();
    const block = {};
    ledger.hold('fog', 'arrays', block, MB);

    expect(() => ledger.hold('fog', 'arrays', block, MB)).toThrow(/already holds/);
  });

  it('refuses a block with no size', () => {
    const ledger = new MemoryLedger();

    expect(() => ledger.hold('fog', 'arrays', {}, Number.NaN)).toThrow(/no size/);
  });

  it('resizes a block in place', () => {
    const ledger = new MemoryLedger();
    const canvas = {};
    ledger.hold('gpu.canvas', 'gpu', canvas, 100 * MB);

    ledger.resize(canvas, 40 * MB);

    expect(ledger.snapshot().gpuMb).toBe(40);
  });

  it('moves a block to a new owner', () => {
    const ledger = new MemoryLedger();
    const texture = {};
    ledger.hold('gpu.textures', 'gpu', texture, 30 * MB);

    ledger.rename(texture, 'ground.crest');

    expect(ledger.snapshot().top).toEqual([{ owner: 'ground.crest', mb: 30 }]);
  });

  it('keeps the highest total as its peak', () => {
    const ledger = new MemoryLedger();
    const old = {};
    ledger.hold('music.kit', 'sound', old, 150 * MB);
    ledger.release(old);
    ledger.hold('music.kit', 'sound', {}, 140 * MB);

    expect(ledger.peak().totalMb).toBe(150);
    expect(ledger.snapshot().totalMb).toBe(140);
  });

  it('adds the sim worker totals and lists its owners among the top', () => {
    const ledger = new MemoryLedger();
    ledger.hold('ground.baked', 'gpu', {}, 10 * MB);

    ledger.setWorker({ bytes: 120 * MB, top: [{ owner: 'worker.nav', mb: 100 }] });
    ledger.setWorker({ bytes: 110 * MB, top: [{ owner: 'worker.nav', mb: 90 }] });

    expect(ledger.snapshot()).toMatchObject({ workerMb: 110, totalMb: 120 });
    expect(ledger.snapshot().top[0]).toEqual({ owner: 'worker.nav', mb: 90 });
  });

  it('reports what a worker thread holds as its share', () => {
    const ledger = new MemoryLedger();
    ledger.hold('worker.terrain', 'worker', {}, 40 * MB);
    ledger.hold('worker.nav', 'worker', {}, 60 * MB);

    const share = ledger.workerShare();

    expect(share.bytes).toBe(100 * MB);
    expect(share.top.map((t) => t.owner)).toEqual(['worker.nav', 'worker.terrain']);
  });

  it('lists at most six owners', () => {
    const ledger = new MemoryLedger();
    for (const owner of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) ledger.hold(owner, 'arrays', {}, MB);

    expect(ledger.snapshot().top).toHaveLength(6);
  });
});

describe('memoryLine', () => {
  it('says what the game held, by category, with the peak', () => {
    expect(memoryLine({ gpuMb: 600, arraysMb: 200, soundMb: 150, workerMb: 210, peakMb: 1300 })).toBe(
      'Held: 600 MB on the GPU, 200 MB in arrays, 150 MB of sound, 210 MB in the worker, peak 1300 MB.',
    );
  });
});
