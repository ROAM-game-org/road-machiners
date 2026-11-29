import { describe, expect, it } from 'vitest';
import { ROAD_CLASSES } from '../data/roads';
import { highwayLine } from '../sim/highway';
import { CENTER_GAP, ownsPixel, paintRoadWear, PATCH_SOFT, WEAR_MAX_HALF, WEAR_NEUTRAL, wearHalf } from './roadWear';

const RES = 4;
const FROM = -8;
const TEXEL = 1 / RES;
const SIZE = (800 + 16) * RES;
const field = { size: SIZE, res: RES, from: FROM };
const line = highwayLine(4, 1);
const HALF = wearHalf(ROAD_CLASSES.highway.lanes * ROAD_CLASSES.highway.laneWidth / 2 + ROAD_CLASSES.highway.shoulder);
const wearOf = (seed: number) => paintRoadWear(field, [{ points: line, half: HALF }], seed);
const wear = wearOf(4);

const R = 0;
const G = 1;
const B = 2;
const A = 3;
const FADE_SLOPE = (255 * 1.5 * 1.5) / (0.45 * 18);
const ACROSS_SLOPE = 127.5 / WEAR_MAX_HALF;
const PATCH_SLOPE = (WEAR_NEUTRAL - 1) / PATCH_SOFT;
const BEND_SKEW = 0.1;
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
for (let k = 0; k < SIZE * SIZE; k += 3) if (wear[k * 4 + B] !== WEAR_NEUTRAL || wear[k * 4 + A] !== WEAR_NEUTRAL || wear[k * 4] > 0 || wear[k * 4 + G] > 0) bandTexels.push(k);

function neighbourSteps(channel: number, within: number): number[] {
  const steps: number[] = [];
  for (const k of bandTexels) {
    if (k % SIZE === SIZE - 1 || !alongRoad(k) || !inside(k, within) || !inside(k + 1, within)) continue;
    steps.push(Math.abs(wear[k * 4 + channel] - wear[(k + 1) * 4 + channel]), Math.abs(wear[k * 4 + channel] - wear[(k + SIZE) * 4 + channel]));
  }
  return steps;
}

describe('road wear', () => {
  it('paints the same bytes for the same seed and other bytes for another seed', () => {
    expect(Buffer.compare(wearOf(4), wear)).toBe(0);
    expect(Buffer.compare(wearOf(5), wear)).not.toBe(0);
  });

  it('writes only inside the painted band and leaves the rest neutral', () => {
    expect(bandTexels.length).toBeGreaterThan(1000);
    for (const k of bandTexels.filter((_, n) => n % 97 === 0)) expect(inside(k, HALF + 2 * TEXEL)).toBe(true);
    for (let k = 0; k < SIZE * SIZE; k += 211) {
      if (inside(k, HALF + 2 * TEXEL)) continue;
      expect([wear[k * 4], wear[k * 4 + G], wear[k * 4 + B], wear[k * 4 + A]]).toEqual([0, 0, WEAR_NEUTRAL, WEAR_NEUTRAL]);
    }
  });

  it('writes every texel the filter can read inside the band', () => {
    const near = [];
    for (let k = 0; k < SIZE * SIZE; k += 7) if (inside(k, HALF)) near.push(k);
    expect(near.length).toBeGreaterThan(1000);
    const bare = near.filter((k) => wear[k * 4 + B] === WEAR_NEUTRAL && wear[k * 4 + G] === 0 && wear[k * 4 + A] === WEAR_NEUTRAL && wear[k * 4] === 0);
    expect(bare.length / near.length).toBeLessThan(0.7);
    const edge = near.filter((k) => !inside(k, HALF - TEXEL));
    for (const k of edge.slice(0, 200)) expect(Math.abs(wear[k * 4 + B] - WEAR_NEUTRAL)).toBeGreaterThan(100);
  });

  it('keeps neighbouring texels close in the paint, across and patch fields', () => {
    const within = HALF - 2 * TEXEL;
    expect(Math.max(...neighbourSteps(R, CENTER_GAP + 1))).toBeLessThanOrEqual(bound(FADE_SLOPE));
    expect(Math.max(...neighbourSteps(B, within))).toBeLessThanOrEqual(bound(ACROSS_SLOPE));
    expect(Math.max(...neighbourSteps(A, within))).toBeLessThanOrEqual(bound(PATCH_SLOPE, BEND_SKEW));
  });

  it('ramps the sand cover instead of switching it', () => {
    const steps = neighbourSteps(G, HALF - 2 * TEXEL);
    expect(steps.length).toBeGreaterThan(1000);
    expect(steps.filter((d) => d >= BIG_JUMP).length / steps.length).toBeLessThan(BIG_JUMP_SHARE);
  });

  it('signs the across distance and crosses 128 at the line', () => {
    const left = bandTexels.filter((k) => inside(k, CENTER_GAP / 2) && wear[k * 4 + B] < WEAR_NEUTRAL - 1);
    const right = bandTexels.filter((k) => inside(k, CENTER_GAP / 2) && wear[k * 4 + B] > WEAR_NEUTRAL);
    expect(left.length).toBeGreaterThan(10);
    expect(right.length).toBeGreaterThan(10);
    for (const k of bandTexels.filter((n) => inside(n, 0.05))) expect(Math.abs(wear[k * 4 + B] - 127.5)).toBeLessThan(4);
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

describe('road wear on a narrow road', () => {
  const NARROW = wearHalf(3);
  const small = { size: 80 * RES, res: RES, from: 0 };
  const straight = [{ x: 10, y: 40 }, { x: 70, y: 40 }];
  const narrow = paintRoadWear(small, [{ points: straight, half: NARROW }], 4);
  const rowOf = (y: number, x: number) => (Math.floor(y * RES) * small.size + Math.floor(x * RES)) * 4;

  it('writes nothing past its own half and keeps across in metres', () => {
    expect(narrow[rowOf(40 + NARROW + 0.6, 40) + B]).toBe(WEAR_NEUTRAL);
    const edge = narrow[rowOf(40 + NARROW - 0.1, 40) + B];
    expect(edge).toBeCloseTo(127.5 + ((NARROW - 0.1) / WEAR_MAX_HALF) * 127.5, -1);
  });

  it('keeps a patch inside the narrow road', () => {
    const outside = [];
    for (let y = 40 + NARROW + 0.5; y < 40 + WEAR_MAX_HALF; y += 0.25) for (let x = 12; x < 68; x += 0.25) outside.push(narrow[rowOf(y, x) + A]);
    expect(new Set(outside)).toEqual(new Set([WEAR_NEUTRAL]));
  });
});

describe('a junction of two roads', () => {
  const small = { size: 60 * RES, res: RES, from: 0 };
  const wide = wearHalf(5);
  const thin = wearHalf(3);
  const roads = [
    { points: [{ x: 5, y: 30 }, { x: 55, y: 30 }], half: thin },
    { points: [{ x: 30, y: 5 }, { x: 30, y: 55 }], half: wide },
  ];
  const at = (x: number, y: number) => (Math.floor(y * RES) * small.size + Math.floor(x * RES)) * 4;
  const crossed = paintRoadWear(small, roads, 4);
  const wideOnly = paintRoadWear(small, [roads[1]], 4);
  const thinOnly = paintRoadWear(small, [roads[0]], 4);

  it('gives a junction pixel to the wider road whichever road is listed first', () => {
    const swapped = paintRoadWear(small, [roads[1], roads[0]], 4);
    const probes = [[30.3, 30.2], [29.6, 31.4], [31.5, 29.0], [28.5, 30.8]];
    expect(crossed[at(30.3, 30.2) + B]).not.toBe(thinOnly[at(30.3, 30.2) + B]);
    for (const [x, y] of probes) {
      expect(crossed[at(x, y) + B]).toBe(wideOnly[at(x, y) + B]);
      expect(swapped[at(x, y) + B]).toBe(crossed[at(x, y) + B]);
    }
  });

  it('leaves the narrow road alone outside the wide one', () => {
    for (const x of [12.1, 18.4, 44.6, 50.3]) expect([...crossed.slice(at(x, 30.4), at(x, 30.4) + 4)]).toEqual([...thinOnly.slice(at(x, 30.4), at(x, 30.4) + 4)]);
  });

  it('ranks by half when both roads cover a pixel and by edge gap when only one does', () => {
    expect(ownsPixel(wide, 1, thin, 0.5)).toBe(true);
    expect(ownsPixel(thin, 0.5, wide, 1)).toBe(false);
    expect(ownsPixel(wide, 2, wide, 3)).toBe(true);
    expect(ownsPixel(thin, 4, wide, 6.5)).toBe(true);
    expect(ownsPixel(thin, 4, wide, 5.5)).toBe(false);
    expect(ownsPixel(thin, 0, 0, 0)).toBe(true);
  });
});

describe('wear at a junction', () => {
  const small = { size: 60 * RES, res: RES, from: 0 };
  const roads = [
    { points: [{ x: 5, y: 30 }, { x: 55, y: 30 }], half: wearHalf(3) },
    { points: [{ x: 30, y: 5 }, { x: 30, y: 55 }], half: wearHalf(5) },
  ];
  const at = (x: number, y: number) => (Math.floor(y * RES) * small.size + Math.floor(x * RES)) * 4;
  const crossed = paintRoadWear(small, roads, 4);
  const lone = paintRoadWear(small, [{ points: [{ x: 500, y: 500 }, { x: 510, y: 500 }], half: roads[0].half }, roads[1]], 4);

  it('leaves no paint, sand or patch inside the other road or at its mouth', () => {
    for (const [x, y] of [[30.2, 30.1], [30.4, 28.6], [29.6, 32.3], [30.1, 32.9]]) {
      expect(crossed[at(x, y)]).toBe(0);
      expect(crossed[at(x, y) + G]).toBe(0);
      expect(crossed[at(x, y) + A]).toBe(WEAR_NEUTRAL);
    }
  });

  it('keeps the wide road painted away from the junction', () => {
    for (let y = 8; y < 50; y += 0.25) {
      if (Math.abs(y - 30) < 8) continue;
      const k = at(30.1, y);
      expect([...crossed.slice(k, k + 4)]).toEqual([...lone.slice(k, k + 4)]);
    }
  });
});

describe('the Chaos Highway wear digest', () => {
  const DIGESTS: Record<number, number> = { 4: 59376053, 9: 990009350 };
  const END = 20;
  const digestOf = (seed: number): number => {
    const bytes = paintRoadWear(field, [{ points: highwayLine(seed, 1), half: HALF }], seed);
    let hash = 2166136261;
    for (let k = 0; k < SIZE * SIZE; k++) {
      const y = FROM + (Math.floor(k / SIZE) + 0.5) / RES;
      if (y <= END || y >= 800 - END) continue;
      for (const channel of [R, G, A]) hash = Math.imul(hash ^ bytes[k * 4 + channel], 16777619) >>> 0;
    }
    return hash;
  };

  it('paints the paint, sand and patch bytes it painted before the one-surface bake', () => {
    for (const seed of [4, 9]) expect(digestOf(seed)).toBe(DIGESTS[seed]);
  });
});
