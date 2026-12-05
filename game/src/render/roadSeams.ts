import { finishSteps } from "../perf";
import type { RoadSurface, SurfacePoint } from "./roadSurface";

export const FRAME_TEAR = 1.5;
export const J_NEAR = 1;
export const J_FAR = 4;
export const SEAM_FAR_SPAN = 2;
export const NO_OWNER = -1;

const DIAGONAL = Math.SQRT2;
const BLOCK = 8;
const CORNER_BAND_ROWS = BLOCK * 16;
const SEAM_BAND_ROWS = 1024;

export type CornerField = {
  side: number;
  reach: number;
  union: Float32Array;
  along: Float32Array;
  across: Float32Array;
  owner: Int16Array;
};

export type SeamField = { side: number; distance: Float32Array };

export function sampleCorners(surface: RoadSurface, side: number, reach: number): CornerField {
  return finishSteps(sampleCornerSteps(surface, side, reach));
}

export function* sampleCornerSteps(surface: RoadSurface, side: number, reach: number): Generator<void, CornerField> {
  const cells = side * side;
  const field: CornerField = {
    side,
    reach,
    union: new Float32Array(cells).fill(reach * 2),
    along: new Float32Array(cells),
    across: new Float32Array(cells).fill(reach * 2),
    owner: new Int16Array(cells).fill(NO_OWNER),
  };
  for (let by = 0; by < side; by += BLOCK) {
    if (by > 0 && by % CORNER_BAND_ROWS === 0) yield;
    sampleBlockRow(field, surface, by);
  }
  return field;
}

function sampleBlockRow(field: CornerField, surface: RoadSurface, by: number): void {
  const { side, reach } = field;
  const yEnd = Math.min(by + BLOCK, side);
  for (let bx = 0; bx < side; bx += BLOCK) {
    const xEnd = Math.min(bx + BLOCK, side);
    const segments = surface.near(bx, by, xEnd - 1, yEnd - 1, reach);
    if (segments.length === 0) continue;
    for (let y = by; y < yEnd; y++) for (let x = bx; x < xEnd; x++) writeCorner(field, surface.atAmong(segments, x, y, reach), y * side + x);
  }
}

function writeCorner(field: CornerField, point: SurfacePoint | null, k: number): void {
  if (!point) return;
  field.union[k] = point.union;
  field.along[k] = point.along;
  field.across[k] = point.across;
  field.owner[k] = point.owner;
}

export function seamCells(field: CornerField): Uint8Array {
  const { side } = field;
  const marked = new Uint8Array(side * side);
  for (let y = 0; y + 1 < side; y++)
    for (let x = 0; x + 1 < side; x++) {
      const k = y * side + x;
      if (!cellIsSeam(field, k)) continue;
      marked[k] = marked[k + 1] = marked[k + side] = marked[k + side + 1] = 1;
    }
  return marked;
}

function cellIsSeam(field: CornerField, k: number): boolean {
  const { owner, along, side } = field;
  let seen = NO_OWNER;
  let low = Infinity;
  let high = -Infinity;
  for (let n = 0; n < 4; n++) {
    const c = k + (n & 1) + (n >> 1) * side;
    if (owner[c] === NO_OWNER) continue;
    if (seen !== NO_OWNER && owner[c] !== seen) return true;
    seen = owner[c];
    low = Math.min(low, along[c]);
    high = Math.max(high, along[c]);
  }
  return high - low > FRAME_TEAR;
}

export function seamField(field: CornerField, farthest: number): SeamField {
  return finishSteps(seamFieldSteps(field, farthest));
}

export function* seamFieldSteps(field: CornerField, farthest: number): Generator<void, SeamField> {
  const { side } = field;
  const marked = seamCells(field);
  yield;
  const distance = new Float32Array(marked.length).fill(farthest);
  for (let k = 0; k < marked.length; k++) if (marked[k]) distance[k] = 0;
  yield* inSeamBands(side, (y) => relaxRowFromBefore(distance, side, y));
  yield;
  yield* inSeamBands(side, (n) => relaxRowFromAfter(distance, side, side - 1 - n));
  return { side, distance };
}

function* inSeamBands(rows: number, run: (row: number) => void): Generator<void, void> {
  for (let row = 0; row < rows; row++) {
    if (row > 0 && row % SEAM_BAND_ROWS === 0) yield;
    run(row);
  }
}

function relax(distance: Float32Array, k: number, from: number, step: number): void {
  if (distance[from] + step < distance[k]) distance[k] = distance[from] + step;
}

function relaxRowFromBefore(distance: Float32Array, side: number, y: number): void {
  for (let x = 0; x < side; x++) {
    const k = y * side + x;
    if (x > 0) relax(distance, k, k - 1, 1);
    if (y === 0) continue;
    relax(distance, k, k - side, 1);
    if (x > 0) relax(distance, k, k - side - 1, DIAGONAL);
    if (x + 1 < side) relax(distance, k, k - side + 1, DIAGONAL);
  }
}

function relaxRowFromAfter(distance: Float32Array, side: number, y: number): void {
  for (let x = side - 1; x >= 0; x--) {
    const k = y * side + x;
    if (x + 1 < side) relax(distance, k, k + 1, 1);
    if (y + 1 === side) continue;
    relax(distance, k, k + side, 1);
    if (x + 1 < side) relax(distance, k, k + side + 1, DIAGONAL);
    if (x > 0) relax(distance, k, k + side - 1, DIAGONAL);
  }
}

export function seamDistanceAt(seams: SeamField, x: number, y: number): number {
  const { side, distance } = seams;
  const fx = Math.min(Math.max(x, 0), side - 1);
  const fy = Math.min(Math.max(y, 0), side - 1);
  const x0 = Math.min(Math.floor(fx), side - 2);
  const y0 = Math.min(Math.floor(fy), side - 2);
  const u = fx - x0;
  const v = fy - y0;
  const k = y0 * side + x0;
  return (distance[k] * (1 - u) + distance[k + 1] * u) * (1 - v) + (distance[k + side] * (1 - u) + distance[k + side + 1] * u) * v;
}

function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(Math.max((value - from) / (to - from), 0), 1);
  return t * t * (3 - 2 * t);
}

export function seamNear(pixelsPerTile: number): number {
  return Math.SQRT2 / pixelsPerTile + 1;
}

export function markWeight(second: number, seam: number, near: number): number {
  return smoothstep(J_NEAR, J_FAR, second) * smoothstep(near, near + SEAM_FAR_SPAN, seam);
}
