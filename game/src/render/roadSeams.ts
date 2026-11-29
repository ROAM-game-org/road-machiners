import type { RoadSurface } from "./roadSurface";

export const FRAME_TEAR = 1.5;
export const J_NEAR = 1;
export const J_FAR = 4;
export const SEAM_FAR_SPAN = 2;
export const NO_OWNER = -1;

const DIAGONAL = Math.SQRT2;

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
  const cells = side * side;
  const field: CornerField = {
    side,
    reach,
    union: new Float32Array(cells).fill(reach * 2),
    along: new Float32Array(cells),
    across: new Float32Array(cells).fill(reach * 2),
    owner: new Int16Array(cells).fill(NO_OWNER),
  };
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const point = surface.at(x, y, reach);
      if (!point) continue;
      const k = y * side + x;
      field.union[k] = point.union;
      field.along[k] = point.along;
      field.across[k] = point.across;
      field.owner[k] = point.owner;
    }
  return field;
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
  const corners = [k, k + 1, k + field.side, k + field.side + 1].filter((c) => field.owner[c] !== NO_OWNER);
  if (corners.length === 0) return false;
  const owner = field.owner[corners[0]];
  if (corners.some((c) => field.owner[c] !== owner)) return true;
  const alongs = corners.map((c) => field.along[c]);
  return Math.max(...alongs) - Math.min(...alongs) > FRAME_TEAR;
}

export function seamField(field: CornerField, farthest: number): SeamField {
  const { side } = field;
  const marked = seamCells(field);
  const distance = Float32Array.from(marked, (m) => (m ? 0 : farthest));
  const relax = (k: number, from: number, step: number) => {
    if (distance[from] + step < distance[k]) distance[k] = distance[from] + step;
  };
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const k = y * side + x;
      if (x > 0) relax(k, k - 1, 1);
      if (y > 0) relax(k, k - side, 1);
      if (x > 0 && y > 0) relax(k, k - side - 1, DIAGONAL);
      if (x + 1 < side && y > 0) relax(k, k - side + 1, DIAGONAL);
    }
  for (let y = side - 1; y >= 0; y--)
    for (let x = side - 1; x >= 0; x--) {
      const k = y * side + x;
      if (x + 1 < side) relax(k, k + 1, 1);
      if (y + 1 < side) relax(k, k + side, 1);
      if (x + 1 < side && y + 1 < side) relax(k, k + side + 1, DIAGONAL);
      if (x > 0 && y + 1 < side) relax(k, k + side - 1, DIAGONAL);
    }
  return { side, distance };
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
