import { HIGHWAY } from '../data/modes';
import { ROAD_CLASS_MAX_HALF } from '../data/roads';
import { hashRandom } from '../sim/rng';
import type { Vec } from '../sim/vec';
import type { PaintCanvas } from './groundPaint';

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
const JUNCTION_FADE = 4;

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
type Profile = { index: number; seed: number; half: number; reach: [Float32Array, Float32Array]; patches: Patch[][] };
type Segment = { a: Vec; dx: number; dy: number; length: number; from: number };
export type WearRoad = { points: readonly Vec[]; half: number };
type Claim = { nearest: Float32Array; half: Float32Array; road: Int16Array };
type Edges = { best: Float32Array; bestRoad: Int16Array; second: Float32Array };
type Spot = { s: number; t: number; dist: number };

export function wearHalf(roadHalf: number): number {
  return roadHalf + BAND_SPREAD;
}

export function ownsPixel(half: number, dist: number, ownerHalf: number, ownerDist: number): boolean {
  if (ownerHalf === 0) return true;
  const inside = dist <= half;
  const ownerInside = ownerDist <= ownerHalf;
  if (inside && ownerInside) return half > ownerHalf || (half === ownerHalf && dist < ownerDist);
  return dist - half < ownerDist - ownerHalf;
}

export function paintRoadWear(field: WearField, roads: readonly WearRoad[], seed: number): Uint8Array {
  const out = new Uint8Array(field.size * field.size * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i + 2] = WEAR_NEUTRAL;
    out[i + 3] = WEAR_NEUTRAL;
  }
  const cells = field.size * field.size;
  const claim: Claim = { nearest: new Float32Array(cells), half: new Float32Array(cells), road: new Int16Array(cells).fill(-1) };
  const edges: Edges = { best: new Float32Array(cells).fill(Infinity), bestRoad: new Int16Array(cells).fill(-1), second: new Float32Array(cells).fill(Infinity) };
  roads.forEach((road, index) => {
    const segments = segmentsOf(road.points);
    const last = segments[segments.length - 1];
    const profile = profileOf(seed + index, road.half, last.from + last.length, index);
    for (const segment of segments) stampSegment(out, claim, edges, field, segment, profile);
  });
  fadeJunctions(out, claim, edges);
  clearSeams(out, claim, field.size);
  return out;
}

function clearSeams(out: Uint8Array, claim: Claim, side: number): void {
  const owners = claim.road;
  const clearPair = (k: number, next: number): void => {
    if (owners[next] === owners[k]) return;
    out[k * 4] = 0;
    out[next * 4] = 0;
  };
  for (let k = 0; k < owners.length; k++) {
    if (k % side !== side - 1) clearPair(k, k + 1);
    if (k + side < owners.length) clearPair(k, k + side);
    if (k + side + 1 < owners.length && k % side !== side - 1) clearPair(k, k + side + 1);
    if (k + side - 1 < owners.length && k % side !== 0) clearPair(k, k + side - 1);
  }
}

function noteEdge(edges: Edges, k: number, road: number, edge: number): void {
  if (edges.bestRoad[k] === road) edges.best[k] = Math.min(edges.best[k], edge);
  else if (edge < edges.best[k]) {
    edges.second[k] = edges.best[k];
    edges.best[k] = edge;
    edges.bestRoad[k] = road;
  } else edges.second[k] = Math.min(edges.second[k], edge);
}

function fadeJunctions(out: Uint8Array, claim: Claim, edges: Edges): void {
  for (let k = 0; k < claim.road.length; k++) {
    if (claim.road[k] < 0) continue;
    const other = claim.road[k] === edges.bestRoad[k] ? edges.second[k] : edges.best[k];
    if (other >= JUNCTION_FADE) continue;
    const t = Math.min(Math.max(other / JUNCTION_FADE, 0), 1);
    const fade = t * t * (3 - 2 * t);
    const i = k * 4;
    out[i] = Math.round(out[i] * fade * fade * fade);
    out[i + 1] = Math.round(out[i + 1] * fade);
    out[i + 3] = Math.round(WEAR_NEUTRAL + (out[i + 3] - WEAR_NEUTRAL) * fade);
  }
}

function segmentsOf(line: readonly Vec[]): Segment[] {
  const out: Segment[] = [];
  let from = 0;
  for (let i = 1; i < line.length; i++) {
    const length = Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y);
    if (length === 0) continue;
    out.push({ a: line[i - 1], dx: (line[i].x - line[i - 1].x) / length, dy: (line[i].y - line[i - 1].y) / length, length, from });
    from += length;
  }
  if (out.length === 0) throw new Error('A highway line needs two distinct points');
  return out;
}

function stampSegment(out: Uint8Array, claim: Claim, edges: Edges, field: WearField, segment: Segment, profile: Profile): void {
  const { a, dx, dy, length } = segment;
  const b = { x: a.x + dx * length, y: a.y + dy * length };
  const reach = profile.half + 1 / field.res;
  const lo = pixelOf(field, Math.min(a.x, b.x) - reach, Math.min(a.y, b.y) - reach);
  const hi = pixelOf(field, Math.max(a.x, b.x) + reach, Math.max(a.y, b.y) + reach);
  for (let py = Math.max(0, lo.y); py <= Math.min(field.size - 1, hi.y); py++)
    for (let px = Math.max(0, lo.x); px <= Math.min(field.size - 1, hi.x); px++) {
      const spot = spotOf(segment, field.from + (px + 0.5) / field.res, field.from + (py + 0.5) / field.res, reach, profile.half);
      const k = py * field.size + px;
      if (spot) noteEdge(edges, k, profile.index, spot.dist - (profile.half - BAND_SPREAD));
      if (spot && ownsPixel(profile.half, spot.dist, claim.half[k], claim.nearest[k])) {
        claim.nearest[k] = spot.dist;
        claim.half[k] = profile.half;
        claim.road[k] = profile.index;
        stampPixel(out, k * 4, spot, profile);
      }
    }
}

function pixelOf(field: WearField, x: number, y: number): { x: number; y: number } {
  return { x: Math.floor((x - field.from) * field.res), y: Math.floor((y - field.from) * field.res) };
}

function spotOf(segment: Segment, x: number, y: number, reach: number, half: number): Spot | null {
  const { a, dx, dy, length, from } = segment;
  const rx = x - a.x;
  const ry = y - a.y;
  const along = Math.min(Math.max(rx * dx + ry * dy, 0), length);
  const across = ry * dx - rx * dy;
  const dist = Math.hypot(rx - dx * along, ry - dy * along);
  if (dist > reach) return null;
  const t = Math.min(dist, half);
  return { s: from + along, t: across < 0 ? -t : t, dist };
}

function stampPixel(out: Uint8Array, i: number, spot: Spot, profile: Profile): void {
  out[i] = Math.round(paintStrength(profile.seed, spot.s) * FULL);
  out[i + 1] = sandAt(spot, profile);
  out[i + 2] = Math.round(Math.min(Math.max(FULL / 2 + (spot.t / WEAR_MAX_HALF) * (FULL / 2), 0), FULL));
  out[i + 3] = Math.round(WEAR_NEUTRAL + patchField(spot, profile) * PATCH_REACH);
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
  for (const patch of [...(profile.patches[slot] ?? []), ...(profile.patches[slot - 1] ?? [])]) {
    const depth = Math.min(spot.s - patch.s0, patch.s1 - spot.s, spot.t - patch.t0, patch.t1 - spot.t);
    const share = Math.min(Math.max((depth + PATCH_SOFT / 2) / PATCH_SOFT, 0), 1);
    if (share > Math.abs(best)) best = patch.light ? share : -share;
  }
  return best;
}

function profileOf(seed: number, half: number, length: number, index: number): Profile {
  const count = Math.ceil(length / STEP) + 1;
  const tongues = tonguesOf(seed, length);
  return {
    index,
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
