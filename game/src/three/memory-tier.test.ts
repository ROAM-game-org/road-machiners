import { describe, expect, it, vi } from 'vitest';
import type { MemoryTierId } from '../data/perf';
import { addressedShape, chooseShape, deviceClass, readShapeRecord, recordShapeDeath, type ShapeDeath } from './memory-tier';

const coarse = (query: string) => query === '(pointer: coarse)';
const fine = () => false;

const DECLARED: Record<MemoryTierId, number> = { desktop: 1194, handheld: 1096, lean: 780, floor: 640 };
const declaredOf = (shape: MemoryTierId) => DECLARED[shape];

function death(shape: MemoryTierId, declaredMb = DECLARED[shape]): ShapeDeath {
  return { build: '2.160.0', shape, step: 'building the world', declaredMb, heldMb: 900 };
}

function store(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

describe('the device class', () => {
  it('is handheld for a coarse pointer with touch', () => {
    expect(deviceClass(coarse, 5)).toBe('handheld');
  });

  it('is desktop for a coarse pointer with no touch points', () => {
    expect(deviceClass(coarse, 0)).toBe('desktop');
  });

  it('is desktop for a fine pointer on a touch screen laptop', () => {
    expect(deviceClass(fine, 10)).toBe('desktop');
  });
});

describe('the shape the address asks for', () => {
  it('takes any of the four shapes', () => {
    for (const shape of ['desktop', 'handheld', 'lean', 'floor'] as const) expect(addressedShape(new URLSearchParams(`probe&tier=${shape}`))).toBe(shape);
  });

  it('ignores a missing or unknown shape', () => {
    expect(addressedShape(new URLSearchParams('probe'))).toBeNull();
    expect(addressedShape(new URLSearchParams('tier=tiny'))).toBeNull();
  });
});

describe('the shape a session starts in', () => {
  it('starts at the device class with no record', () => {
    expect(chooseShape('handheld', undefined, [], declaredOf)).toEqual({ shape: 'handheld', chosenBy: 'device' });
    expect(chooseShape('desktop', 8, [], declaredOf)).toEqual({ shape: 'desktop', chosenBy: 'device' });
  });

  it('starts one shape lower on a device with 2 GB or less, and not on 4 GB', () => {
    expect(chooseShape('handheld', 2, [], declaredOf)).toEqual({ shape: 'lean', chosenBy: 'memory' });
    expect(chooseShape('handheld', 4, [], declaredOf)).toEqual({ shape: 'handheld', chosenBy: 'device' });
  });

  it('steps one shape down after a death at handheld, and again after a death at lean', () => {
    expect(chooseShape('handheld', undefined, [death('handheld')], declaredOf)).toEqual({ shape: 'lean', chosenBy: 'deaths' });
    expect(chooseShape('handheld', undefined, [death('handheld'), death('lean')], declaredOf)).toEqual({ shape: 'floor', chosenBy: 'deaths' });
  });

  it('stays at floor after a death at floor', () => {
    expect(chooseShape('handheld', undefined, [death('floor')], declaredOf)).toEqual({ shape: 'floor', chosenBy: 'deaths' });
  });

  it('climbs back once a later build declares handheld 10% under the peak that died, and not at 5% under', () => {
    expect(chooseShape('handheld', undefined, [death('handheld', DECLARED.handheld / 0.9)], declaredOf).shape).toBe('handheld');
    expect(chooseShape('handheld', undefined, [death('handheld', DECLARED.handheld / 0.95)], declaredOf).shape).toBe('lean');
  });
});

describe('the death record', () => {
  it('reads back what it wrote, keeping the last five deaths', () => {
    const local = store();
    const deaths = (['desktop', 'handheld', 'lean', 'floor', 'floor', 'lean'] as const).map((shape) => death(shape));
    for (const one of deaths) recordShapeDeath(local, one);
    expect(readShapeRecord(local)).toEqual(deaths.slice(1));
  });

  it('reads bad JSON and unknown shapes as no deaths, with one warning and no throw', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(readShapeRecord(store({ 'roam.shape-record': '{not json' }))).toEqual([]);
    expect(readShapeRecord(store({ 'roam.shape-record': JSON.stringify([{ ...death('lean'), shape: 'tiny' }, death('floor')]) }))).toEqual([death('floor')]);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('reads an empty store as no deaths, with no warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(readShapeRecord(store())).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
