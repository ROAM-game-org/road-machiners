import { describe, expect, it } from 'vitest';
import type { MemoryTierId } from '../data/perf';
import type { UnfinishedBoot } from './boot-marker';
import { readShapeRecord } from './memory-tier';
import { noteShapeDeath, startShape, type StartFacts } from './start-shape';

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
    expect(startShape(store(), facts(deadAt('handheld')))).toEqual({ shape: 'lean', chosenBy: 'deaths' });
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
    expect(startShape(local, facts(deadAt('handheld'), { params: new URLSearchParams('play&tier=handheld') }))).toEqual({ shape: 'handheld', chosenBy: 'device' });
    expect(readShapeRecord(local)).toHaveLength(1);
  });
});
