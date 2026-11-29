import { describe, expect, it } from 'vitest';
import { PHYSICS } from '../data/physics';
import { freeLength } from './units';

describe('freeLength', () => {
  it('adds the static sag to the rest length', () => {
    expect(freeLength({ mass: 1000, wheels: [250, 250, 250, 250] }, 0)).toBeGreaterThan(PHYSICS.truck.suspensionRest);
  });

  it('gives every wheel the same sag whatever its load', () => {
    const light = freeLength({ mass: 1000, wheels: [100, 400, 250, 250] }, 0);
    const heavy = freeLength({ mass: 1000, wheels: [100, 400, 250, 250] }, 1);
    expect(light).toBeCloseTo(heavy, 9);
  });

  it('throws on a body with no mass', () => {
    expect(() => freeLength({ mass: 0, wheels: [0, 0, 0, 0] }, 0)).toThrow(/mass/);
  });
});
