import { afterEach, describe, expect, it, vi } from 'vitest';
import { holdArray, memory, MemoryLedger } from './memory-ledger';

const MB = 1024 * 1024;

describe('MemoryLedger', () => {
  afterEach(() => vi.unstubAllGlobals());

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

    ledger.setWorker({ bytes: 120 * MB, owners: [{ owner: 'worker.nav', bytes: 100 * MB }] });
    ledger.setWorker({ bytes: 110 * MB, owners: [{ owner: 'worker.nav', bytes: 90 * MB }] });

    expect(ledger.snapshot()).toMatchObject({ workerMb: 110, totalMb: 120 });
    expect(ledger.snapshot().top[0]).toEqual({ owner: 'worker.nav', mb: 90 });
  });

  it('reports what a worker thread holds as its share', () => {
    const ledger = new MemoryLedger();
    ledger.hold('worker.terrain', 'worker', {}, 40 * MB);
    ledger.hold('worker.nav', 'worker', {}, 60 * MB);

    const share = ledger.workerShare();

    expect(share.bytes).toBe(100 * MB);
    expect(share.owners.map((t) => t.owner)).toEqual(['worker.nav', 'worker.terrain']);
  });

  it('counts arrays held in array buffers apart from pictures and sound', () => {
    const ledger = new MemoryLedger();
    class FakeBitmap {}
    vi.stubGlobal('ImageBitmap', FakeBitmap);
    const terrain = {};
    ledger.hold('page.terrain', 'arrays', terrain, 2 * MB);
    ledger.hold('ground.baked.copy', 'arrays', new FakeBitmap(), 16 * MB);
    ledger.hold('music.kit', 'sound', {}, 5 * MB);

    expect(ledger.bufferMb()).toBe(2);
    ledger.release(terrain);
    expect(ledger.bufferMb()).toBe(0);
  });

  it('lists the top owners of one category, with the worker owners in theirs', () => {
    const ledger = new MemoryLedger();
    ledger.hold('ground.baked', 'gpu', {}, 200 * MB);
    ledger.hold('fog.grids', 'arrays', {}, 13 * MB);
    ledger.setWorker({ bytes: 100 * MB, owners: [{ owner: 'worker.nav', bytes: 100 * MB }] });

    expect(ledger.topOf('arrays')).toEqual([{ owner: 'fog.grids', mb: 13 }]);
    expect(ledger.topOf('worker')).toEqual([{ owner: 'worker.nav', mb: 100 }]);
  });

  it('lists at most six owners', () => {
    const ledger = new MemoryLedger();
    for (const owner of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) ledger.hold(owner, 'arrays', {}, MB);

    expect(ledger.snapshot().top).toHaveLength(6);
  });

  it('tells a watcher of every hold, resize, rename and release with the owner total', () => {
    const ledger = new MemoryLedger();
    const changes: string[] = [];
    const stop = ledger.watch((change) => changes.push(`${change.kind} ${change.owner} ${change.category} ${change.bytes / MB}`));
    const block = {};
    ledger.hold('fog.grids', 'arrays', {}, 2 * MB);
    ledger.hold('fog.grids', 'arrays', block, 3 * MB);
    ledger.resize(block, 4 * MB);
    ledger.rename(block, 'fog.more');
    ledger.release(block);
    ledger.setWorker({ bytes: 9 * MB, owners: [{ owner: 'worker.nav', bytes: 9 * MB }] });
    stop();
    ledger.hold('after', 'arrays', {}, MB);

    expect(changes).toEqual(['hold fog.grids arrays 2', 'hold fog.grids arrays 5', 'resize fog.grids arrays 6', 'rename fog.more arrays 4', 'release fog.more arrays 0', 'worker worker.nav worker 9']);
  });

  it('lists every owner with its category and bytes, the worker owners included', () => {
    const ledger = new MemoryLedger();
    ledger.hold('fog.grids', 'arrays', {}, 2 * MB);
    ledger.setWorker({ bytes: 9 * MB, owners: [{ owner: 'worker.nav', bytes: 9 * MB }] });

    expect(ledger.owners()).toEqual([{ owner: 'fog.grids', category: 'arrays', bytes: 2 * MB }, { owner: 'worker.nav', category: 'worker', bytes: 9 * MB }]);
  });

  it('holds an array once when two owners share it', () => {
    const form = new Float32Array(10);
    holdArray('test.form', form);
    holdArray('test.form', form);

    expect(memory.ownerBytes().get('test.form')?.bytes).toBe(40);
    memory.release(form);
  });
});
