import { describe, expect, it } from 'vitest';
import { ROAD_CLASSES } from '../data/roads';
import { highwayAtlas, highwayLine } from '../sim/highway';
import { atlasOf } from '../sim/atlas';
import { TEST_MAP } from '../test/map';
import { roadRuns } from './roadPaint';
import { OLD_WEAR_SAMPLES } from './roadWear.golden';
import { FRAME_TEAR, markWeight, sampleCorners, seamDistanceAt, seamField, seamNear } from './roadSeams';
import { RoadSurface, type SurfaceRun } from './roadSurface';
import { CENTER_GAP, paintRoadWear, paintRoadWearSteps, PATCH_SOFT, WEAR_MAX_HALF, WEAR_NEUTRAL, wearHalf, type WearRun } from './roadWear';

const RES = 4;
const FROM = -8;
const TEXEL = 1 / RES;
const SIZE = (800 + 16) * RES;
const field = { size: SIZE, res: RES, from: FROM };
const line = highwayLine(4, 1);
const HALF = wearHalf(ROAD_CLASSES.highway.lanes * ROAD_CLASSES.highway.laneWidth / 2 + ROAD_CLASSES.highway.shoulder);
const wearFor = (where: typeof field, runs: readonly WearRun[], seed: number, side: number | null = null): Uint8Array => {
  const surface = new RoadSurface(runs);
  const seams = side === null ? null : seamField(sampleCorners(surface, side, 10), 12);
  return paintRoadWear(where, runs, surface, seams, seed);
};
const wearOf = (seed: number) => wearFor(field, [{ points: line, half: HALF }], seed);
const wear = wearOf(4);

const R = 0;
const G = 1;
const B = 2;
const A = 3;
const FADE_SLOPE = (255 * 1.5 * 1.5) / (0.45 * 18);
const PATCH_SLOPE = (WEAR_NEUTRAL - 1) / PATCH_SOFT;
const BEND_SKEW = 0.1;
const FULL_WEIGHT = 255;
const bound = (slope: number, skew = 0) => slope * (TEXEL + skew) + 1;
const BIG_JUMP = 128;
const BIG_JUMP_SHARE = 0.01;

function pointOf(k: number): { x: number; y: number } {
  return { x: FROM + ((k % SIZE) + 0.5) / RES, y: FROM + (Math.floor(k / SIZE) + 0.5) / RES };
}

const CELL = 8;
const cells = new Map<string, { x: number; y: number }[]>();
for (const p of line) {
  const key = `${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`;
  cells.set(key, [...(cells.get(key) ?? []), p]);
}
function nearLine(x: number, y: number): number {
  let best = Infinity;
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++)
      for (const p of cells.get(`${Math.floor(x / CELL) + dx},${Math.floor(y / CELL) + dy}`) ?? []) best = Math.min(best, Math.hypot(p.x - x, p.y - y));
  return best;
}
const inside = (k: number, within: number) => {
  const p = pointOf(k);
  return nearLine(p.x, p.y) <= within;
};
const END_MARGIN = 20;
const alongRoad = (k: number) => {
  const { y } = pointOf(k);
  return y > END_MARGIN && y < 800 - END_MARGIN;
};

const bandTexels: number[] = [];
for (let k = 0; k < SIZE * SIZE; k += 3) if (wear[k * 4 + B] !== 0 || wear[k * 4 + A] !== WEAR_NEUTRAL || wear[k * 4] > 0 || wear[k * 4 + G] > 0) bandTexels.push(k);

function neighbourSteps(channel: number, within: number): number[] {
  const steps: number[] = [];
  for (const k of bandTexels) {
    if (k % SIZE === SIZE - 1 || !alongRoad(k) || !inside(k, within) || !inside(k + 1, within)) continue;
    steps.push(Math.abs(wear[k * 4 + channel] - wear[(k + 1) * 4 + channel]), Math.abs(wear[k * 4 + channel] - wear[(k + SIZE) * 4 + channel]));
  }
  return steps;
}

describe('road wear', () => {
  it('pauses between bands of rows and paints the same bytes as in one go', () => {
    const steps = paintRoadWearSteps(field, [{ points: line, half: HALF }], new RoadSurface([{ points: line, half: HALF }]), null, 4);
    let slices = 0;
    let step = steps.next();
    for (; !step.done; step = steps.next()) slices++;

    expect(slices).toBeGreaterThan(1);
    expect(Buffer.from(step.value.buffer).equals(Buffer.from(wear.buffer))).toBe(true);
  });

  it('paints the same bytes for the same seed and other bytes for another seed', () => {
    expect(Buffer.compare(wearOf(4), wear)).toBe(0);
    expect(Buffer.compare(wearOf(5), wear)).not.toBe(0);
  });

  it('writes only inside the painted band and leaves the rest neutral', () => {
    expect(bandTexels.length).toBeGreaterThan(1000);
    for (const k of bandTexels.filter((_, n) => n % 97 === 0)) expect(inside(k, HALF + 2 * TEXEL)).toBe(true);
    for (let k = 0; k < SIZE * SIZE; k += 211) {
      if (inside(k, HALF + 2 * TEXEL)) continue;
      expect([wear[k * 4], wear[k * 4 + G], wear[k * 4 + B], wear[k * 4 + A]]).toEqual([0, 0, 0, WEAR_NEUTRAL]);
    }
  });

  it('writes every texel the filter can read inside the band', () => {
    const near = [];
    for (let k = 0; k < SIZE * SIZE; k += 7) if (inside(k, HALF)) near.push(k);
    expect(near.length).toBeGreaterThan(1000);
    const bare = near.filter((k) => wear[k * 4 + B] === 0 && wear[k * 4 + G] === 0 && wear[k * 4 + A] === WEAR_NEUTRAL && wear[k * 4] === 0);
    expect(bare.length / near.length).toBeLessThan(0.7);
    const edge = near.filter((k) => alongRoad(k) && !inside(k, HALF - TEXEL));
    for (const k of edge.slice(0, 200)) expect(wear[k * 4 + B]).toBe(FULL_WEIGHT);
  });

  it('keeps neighbouring texels close in the paint, across and patch fields', () => {
    const within = HALF - 2 * TEXEL;
    expect(Math.max(...neighbourSteps(R, CENTER_GAP + 1))).toBeLessThanOrEqual(bound(FADE_SLOPE));
    expect(Math.max(...neighbourSteps(A, within))).toBeLessThanOrEqual(bound(PATCH_SLOPE, BEND_SKEW));
  });

  it('ramps the sand cover instead of switching it', () => {
    const steps = neighbourSteps(G, HALF - 2 * TEXEL);
    expect(steps.length).toBeGreaterThan(1000);
    expect(steps.filter((d) => d >= BIG_JUMP).length / steps.length).toBeLessThan(BIG_JUMP_SHARE);
  });

  it('writes full mark weight in every texel of a lone road', () => {
    for (const k of bandTexels.filter((n) => alongRoad(n))) expect(wear[k * 4 + B]).toBe(FULL_WEIGHT);
  });

  it('draws dark and light patches, sand over the edge and a faded broken line', () => {
    const dark = bandTexels.filter((k) => wear[k * 4 + A] < 100).length;
    const light = bandTexels.filter((k) => wear[k * 4 + A] > 156).length;
    const sand = bandTexels.filter((k) => wear[k * 4 + G] > 0).length;
    const strengths = bandTexels.map((k) => wear[k * 4]);
    expect(dark).toBeGreaterThan(0);
    expect(light).toBeGreaterThan(0);
    expect(sand).toBeGreaterThan(0);
    expect(sand).toBeLessThan(bandTexels.length * 0.6);
    expect(strengths.filter((v) => v === 0).length).toBeGreaterThan(bandTexels.length * 0.1);
    expect(strengths.filter((v) => v > 128).length).toBeGreaterThan(bandTexels.length * 0.05);
  });
});

describe('the Chaos Highway wear before the one-surface bake', () => {
  const MAX_DRIFT = 2;
  const MIN_SAME = 0.95;

  it('paints the paint, sand and patch bytes it painted before, inside the road and away from window ends', () => {
    for (const seed of [4, 9]) {
      const bytes = wearFor(field, roadRuns(highwayAtlas(seed, 1)), seed);
      const samples = OLD_WEAR_SAMPLES[seed];
      let same = 0;
      for (let i = 0; i < samples.length; i += 4) {
        const k = samples[i];
        const drift = [0, 1, 3].map((channel, n) => Math.abs(bytes[k * 4 + channel] - samples[i + 1 + n]));
        expect(Math.max(...drift), `seed ${seed} texel ${k}`).toBeLessThanOrEqual(MAX_DRIFT);
        if (Math.max(...drift) === 0) same++;
      }
      expect(samples.length).toBeGreaterThan(200);
      expect(same / (samples.length / 4)).toBeGreaterThan(MIN_SAME);
    }
  });
});
