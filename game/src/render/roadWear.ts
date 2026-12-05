import { HIGHWAY } from '../data/modes';
import { finishSteps } from '../perf';
import { ROAD_CLASS_MAX_HALF } from '../data/roads';
import { hashRandom } from '../sim/rng';
import type { Vec } from '../sim/vec';
import type { PaintCanvas } from './groundPaint';
import { J_FAR, markWeight, seamDistanceAt, seamNear, type SeamField } from './roadSeams';
import type { RoadSurface, SurfacePoint } from './roadSurface';

const ROAD = HIGHWAY.road;
const SALT = 0x77656172;
const STEP = 0.25;
const SLOT = 28;
const TONGUE_SLOT = 50;
const CENTER_LINE_SALT = 12;
const FADE_SCALE = 18;
const FADE_FROM = 0.3;
const FADE_TO = 0.75;
const DRIFT_SCALE = 9;
const DRIFT_BASE = 0.4;
const DRIFT_GAIN = 2.6;
const DRIFT_POWER = 2.5;
const SAND_SOFT = 1.2;
const SAND_SLANT = 0.45;
const TONGUE_CHANCE = 0.55;
const PATCH_CHANCE = 0.55;
const PATCH_LIGHT_SHARE = 0.3;
const FULL = 255;
const BLOCK = 8;
const WEAR_BAND_ROWS = BLOCK * 32;

export const BAND_SPREAD = ROAD.paint.bandSpread;
export const WEAR_MAX_HALF = ROAD_CLASS_MAX_HALF + BAND_SPREAD;
const REFERENCE_HALF = ROAD.asphalt + BAND_SPREAD;
export const LINE_HALF = 0.12;
export const CENTER_GAP = 0.32;
export const PATCH_SOFT = 0.8;
export const WEAR_NEUTRAL = 128;
const PATCH_REACH = WEAR_NEUTRAL - 1;

type WearField = Pick<PaintCanvas, 'size' | 'res' | 'from'>;
type Patch = { s0: number; s1: number; t0: number; t1: number; light: boolean };
type Tongue = { s: number; width: number; depth: number; side: 1 | -1 };
type Profile = { seed: number; half: number; reach: [Float32Array, Float32Array]; patches: Patch[][] };
export type WearRun = { points: readonly Vec[]; half: number; from?: number; road?: number };
type Spot = { s: number; t: number };

export function wearHalf(roadHalf: number): number {
  return roadHalf + BAND_SPREAD;
}

export function paintRoadWear(field: WearField, runs: readonly WearRun[], surface: RoadSurface, seams: SeamField | null, seed: number): Uint8Array {
  return finishSteps(paintRoadWearSteps(field, runs, surface, seams, seed));
}

type WearPaint = { out: Uint8Array; field: WearField; surface: RoadSurface; seams: SeamField | null; profiles: Profile[] };

export function* paintRoadWearSteps(field: WearField, runs: readonly WearRun[], surface: RoadSurface, seams: SeamField | null, seed: number): Generator<void, Uint8Array> {
  const out = new Uint8Array(field.size * field.size * 4);
  for (let i = 0; i < out.length; i += 4) out[i + 3] = WEAR_NEUTRAL;
  const profiles = runs.map((run) => profileOf(seed + (run.road ?? 0), run.half, (run.from ?? 0) + lengthOf(run.points)));
  const paint = { out, field, surface, seams, profiles };
  for (let by = 0; by < field.size; by += BLOCK) {
    if (by > 0 && by % WEAR_BAND_ROWS === 0) yield;
    paintBlockRow(paint, by);
  }
  return out;
}

function paintBlockRow(paint: WearPaint, by: number): void {
  const { out, field, surface, seams, profiles } = paint;
  const at = (p: number) => field.from + p / field.res;
  const yEnd = Math.min(by + BLOCK, field.size);
  for (let bx = 0; bx < field.size; bx += BLOCK) {
    const xEnd = Math.min(bx + BLOCK, field.size);
    const segments = surface.near(at(bx), at(by), at(xEnd), at(yEnd), J_FAR + 1);
    if (segments.length === 0) continue;
    for (let py = by; py < yEnd; py++) for (let px = bx; px < xEnd; px++) paintTexel(out, field, surface, segments, seams, profiles, px, py);
  }
}

function paintTexel(out: Uint8Array, field: WearField, surface: RoadSurface, segments: Int32Array, seams: SeamField | null, profiles: Profile[], px: number, py: number): void {
  const x = field.from + (px + 0.5) / field.res;
  const y = field.from + (py + 0.5) / field.res;
  const point = surface.atAmong(segments, x, y, J_FAR + 1);
  if (!point || point.union > 1 / field.res) return;
  const seam = seams ? seamDistanceAt(seams, x, y) : Infinity;
  const weight = markWeight(point.second, seam, seamNear(field.res));
  if (weight > 0) stampPixel(out, (py * field.size + px) * 4, spotOf(point, profiles[point.owner]), profiles[point.owner], weight);
}

function lengthOf(points: readonly Vec[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return length;
}

function spotOf(point: SurfacePoint, profile: Profile): Spot {
  return { s: point.along, t: Math.min(Math.max(point.across, -profile.half), profile.half) };
}

function stampPixel(out: Uint8Array, i: number, spot: Spot, profile: Profile, weight: number): void {
  out[i] = Math.round(paintStrength(profile.seed, spot.s) * FULL * weight);
  out[i + 1] = Math.round(sandAt(spot, profile) * weight);
  out[i + 2] = Math.round(FULL * weight);
  out[i + 3] = Math.round(WEAR_NEUTRAL + patchField(spot, profile) * PATCH_REACH * weight);
}

function sampleAt(profile: Profile, s: number): number {
  return Math.min(Math.max(Math.round(s / STEP), 0), profile.reach[0].length - 1);
}

function sandAt(spot: Spot, profile: Profile): number {
  return Math.round(Math.max(sandFrom(spot, profile, 1), sandFrom(spot, profile, -1)) * 255);
}

function sandFrom(spot: Spot, profile: Profile, side: 1 | -1): number {
  const depth = profile.half - side * spot.t;
  const reach = profile.reach[side === 1 ? 0 : 1][sampleAt(profile, spot.s + SAND_SLANT * depth)];
  return Math.min(Math.max((reach - depth) / SAND_SOFT, 0), 1);
}

function patchField(spot: Spot, profile: Profile): number {
  const slot = Math.floor(spot.s / SLOT);
  let best = 0;
  for (const patches of [profile.patches[slot], profile.patches[slot - 1]])
    for (const patch of patches ?? []) {
      const depth = Math.min(spot.s - patch.s0, patch.s1 - spot.s, spot.t - patch.t0, patch.t1 - spot.t);
      const share = Math.min(Math.max((depth + PATCH_SOFT / 2) / PATCH_SOFT, 0), 1);
      if (share > Math.abs(best)) best = patch.light ? share : -share;
    }
  return best;
}

function profileOf(seed: number, half: number, length: number): Profile {
  const count = Math.ceil(length / STEP) + 1;
  const tongues = tonguesOf(seed, length);
  return {
    seed,
    half,
    reach: [1, -1].map((side) => Float32Array.from({ length: count }, (_, i) => reachAt(seed, side as 1 | -1, i * STEP, tongues))) as [Float32Array, Float32Array],
    patches: slots(length, SLOT).map((slot) => patchesOf(seed, slot, half / REFERENCE_HALF)),
  };
}

function slots(length: number, size: number): number[] {
  return Array.from({ length: Math.ceil(length / size) + 1 }, (_, i) => i);
}

function smoothNoise(seed: number, key: number, x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const k = f * f * (3 - 2 * f);
  const a = hashRandom(seed, SALT, key, i);
  return a + (hashRandom(seed, SALT, key, i + 1) - a) * k;
}

function paintStrength(seed: number, s: number): number {
  const n = smoothNoise(seed, CENTER_LINE_SALT, s / FADE_SCALE);
  const k = Math.min(Math.max((n - FADE_FROM) / (FADE_TO - FADE_FROM), 0), 1);
  return k * k * (3 - 2 * k);
}

function reachAt(seed: number, side: 1 | -1, s: number, tongues: Tongue[]): number {
  const drift = DRIFT_BASE + DRIFT_GAIN * smoothNoise(seed, 20 + side, s / DRIFT_SCALE) ** DRIFT_POWER;
  return tongues.reduce((reach, t) => (t.side === side ? Math.max(reach, tongueDepth(t, s)) : reach), drift);
}

function tongueDepth(t: Tongue, s: number): number {
  const k = Math.abs(s - t.s) / t.width;
  return k >= 1 ? 0 : t.depth * (1 - k * k);
}

function tonguesOf(seed: number, length: number): Tongue[] {
  const out: Tongue[] = [];
  for (const slot of slots(length, TONGUE_SLOT)) {
    if (hashRandom(seed, SALT, 30, slot, 0) >= TONGUE_CHANCE) continue;
    out.push({
      s: (slot + hashRandom(seed, SALT, 30, slot, 1)) * TONGUE_SLOT,
      width: 3 + 5 * hashRandom(seed, SALT, 30, slot, 2),
      depth: 4 + 6 * hashRandom(seed, SALT, 30, slot, 3),
      side: hashRandom(seed, SALT, 30, slot, 4) < 0.5 ? -1 : 1,
    });
  }
  return out;
}

function patchesOf(seed: number, slot: number, scale: number): Patch[] {
  if (hashRandom(seed, SALT, 40, slot, 0) >= PATCH_CHANCE) return [];
  const s0 = (slot + 0.7 * hashRandom(seed, SALT, 40, slot, 1)) * SLOT;
  const t0 = (-4.4 + 6.2 * hashRandom(seed, SALT, 40, slot, 2)) * scale;
  return [
    {
      s0,
      s1: s0 + 2.5 + 4.5 * hashRandom(seed, SALT, 40, slot, 3),
      t0,
      t1: t0 + (1.4 + 2.2 * hashRandom(seed, SALT, 40, slot, 4)) * scale,
      light: hashRandom(seed, SALT, 40, slot, 5) < PATCH_LIGHT_SHARE,
    },
  ];
}
