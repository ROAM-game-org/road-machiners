import { describe, expect, it } from 'vitest';
import { NO_OWNER, sampleCornerSteps, seamFieldSteps, type CornerField } from './roadSeams';
import { RoadSurface } from './roadSurface';

const REACH = 10;
const FAR = 12;

function stepsOf<T>(steps: Generator<void, T>): { value: T; slices: number } {
  let slices = 0;
  for (;;) {
    const step = steps.next();
    if (step.done) return { value: step.value, slices };
    slices++;
  }
}

function crossing(side: number): RoadSurface {
  const middle = side / 2;
  return new RoadSurface([
    { points: [{ x: 0, y: middle }, { x: side, y: middle }], half: 3 },
    { points: [{ x: middle, y: 0 }, { x: middle, y: side }], half: 3 },
  ]);
}

function splitField(side: number, split: number): CornerField {
  const cells = side * side;
  const owner = Int16Array.from({ length: cells }, (_, k) => (k % side < split ? 0 : 1));
  return { side, reach: REACH, union: new Float32Array(cells), along: new Float32Array(cells), across: new Float32Array(cells), owner };
}

describe('road field slices', () => {
  it('samples every corner row across the bands it pauses between', () => {
    const side = 300;
    const surface = crossing(side);

    const { value: field, slices } = stepsOf(sampleCornerSteps(surface, side, REACH));

    expect(slices).toBeGreaterThanOrEqual(2);
    for (const y of [0, 127, 128, 150, 255, 256, side - 1]) {
      const x = side / 2 + 2;
      const point = surface.atAmong(surface.near(x, y, x, y, REACH), x, y, REACH);
      expect(field.owner[y * side + x]).toBe(point?.owner ?? NO_OWNER);
      expect(field.union[y * side + x]).toBe(point?.union ?? REACH * 2);
    }
  });

  it('measures the seam distance in both passes across the bands it pauses between', () => {
    const side = 1200;

    const { value: seams, slices } = stepsOf(seamFieldSteps(splitField(side, 600), FAR));

    expect(slices).toBeGreaterThanOrEqual(4);
    for (const y of [1, 175, 176, 600, 1023, 1024, side - 2]) {
      expect(seams.distance[y * side + 600]).toBe(0);
      expect(seams.distance[y * side + 605]).toBe(5);
      expect(seams.distance[y * side + 594]).toBe(5);
      expect(seams.distance[y * side + 580]).toBe(FAR);
    }
  });
});
