import { describe, expect, it } from 'vitest';
import type { MemoryTierId } from '../data/perf';
import type { UnfinishedBoot } from './boot-marker';
import { readShapeRecord } from './memory-tier';
import { noteShapeDeath, reportStartOf, startShape, steppedDownOf, type StartFacts } from './start-shape';

const DECLARED: Record<MemoryTierId, number> = { desktop: 1194, handheld: 1096, lean: 780, floor: 640 };

function store() {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

function deadAt(shape: MemoryTierId, more: Partial<UnfinishedBoot> = {}): UnfinishedBoot {
  return { step: 'building the world', request: 'new', version: '2.160.0', shape, declaredMb: DECLARED[shape], held: { gpuMb: 400, arraysMb: 300, soundMb: 50, workerMb: 80, peakMb: 910 }, ...more };
}

function facts(unfinished: UnfinishedBoot | null, more: Partial<StartFacts> = {}): StartFacts {
  return { unfinished, discarded: false, device: 'handheld', deviceGb: undefined, params: new URLSearchParams('play'), declaredMbOf: (shape) => DECLARED[shape], ...more };
}

describe('a page that died', () => {
  it('writes its shape, step, declared and held peak to the record', () => {
    const local = store();
    noteShapeDeath(local, deadAt('handheld'), false);
    expect(readShapeRecord(local)).toEqual([{ build: '2.160.0', shape: 'handheld', step: 'building the world', declaredMb: 1096, heldMb: 910 }]);
  });

  it('starts the next page one shape smaller', () => {
    expect(startShape(store(), facts(deadAt('handheld'))).choice).toEqual({ shape: 'lean', chosenBy: 'deaths' });
  });

  it('writes nothing for a page the player left, a page the browser discarded or a mark with no shape', () => {
    const local = store();
    noteShapeDeath(local, deadAt('handheld', { ended: 'hidden' }), false);
    noteShapeDeath(local, deadAt('handheld'), true);
    noteShapeDeath(local, { step: 'building the world', request: 'new', version: '2.150.0' }, false);
    noteShapeDeath(local, null, false);
    expect(readShapeRecord(local)).toEqual([]);
  });
});

describe('the shape the address asks for', () => {
  it('wins over the record, and the death still goes in the record', () => {
    const local = store();
    expect(startShape(local, facts(deadAt('handheld'), { params: new URLSearchParams('play&tier=handheld') })).choice).toEqual({ shape: 'handheld', chosenBy: 'device' });
    expect(readShapeRecord(local)).toHaveLength(1);
  });
});

const DEVICE = { deviceGb: 4, cores: 6, screen: { width: 844, height: 390, pixelRatio: 3 }, shadows: 'full' };

describe('the start block of a report', () => {
  it('names the shape, how it was chosen, the shape that died and the record', () => {
    const started = startShape(store(), facts(deadAt('handheld')));
    expect(reportStartOf(started, 780, DEVICE)).toEqual({ shape: 'lean', chosenBy: 'deaths', deadShape: 'handheld', declaredMb: 780, record: started.record, ...DEVICE });
    expect(started.record).toHaveLength(1);
  });

  it('names no dead shape after a start that followed no death', () => {
    expect(reportStartOf(startShape(store(), facts(null)), 1096, DEVICE)).not.toHaveProperty('deadShape');
  });
});

describe('the step down note', () => {
  it('names the shape that died and the smaller one this page runs in', () => {
    const note = steppedDownOf(startShape(store(), facts(deadAt('handheld'))));
    expect([note?.name, note?.message]).toEqual(['SteppedDown', 'handheld to lean']);
  });

  it('is not written after no death, after a death at floor or when the address chose the shape', () => {
    expect(steppedDownOf(startShape(store(), facts(null)))).toBeNull();
    expect(steppedDownOf(startShape(store(), facts(deadAt('floor'))))).toBeNull();
    expect(steppedDownOf(startShape(store(), facts(deadAt('handheld'), { params: new URLSearchParams('tier=handheld') })))).toBeNull();
  });
});
