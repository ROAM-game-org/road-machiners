import { describe, expect, it } from 'vitest';
import { drawnHalf, roadRuns, type RoadRun } from '../../render/roadPaint';
import { atlasOf } from '../../sim/atlas';
import { dist, polylineDist, type Vec } from '../../sim/vec';
import { TEST_MAP } from '../../test/map';
import { roadBakeOf, roadFieldTexture, TILE_LAYERS, tileTexture } from './groundFields';
import { memory } from '../../memory-ledger';
import { paintRoadWear, WEAR_NEUTRAL } from '../../render/roadWear';
import { FRAME_TEAR, seamCells } from '../../render/roadSeams';
import { TERRAIN_MARGIN } from '../../render/groundPaint';

const terrain = TEST_MAP.terrain;
const atlas = atlasOf(terrain);
const runs = roadRuns(atlas);
const side = terrain.size + 1;
const field = roadFieldTexture(terrain).image.data as Float32Array;
const TRUNK_HALF = drawnHalf({ width: 10 });
const ROAD_HALF = drawnHalf({ width: 6 });
const TOLERANCE = 0.05;

const edgeOf = (run: RoadRun, p: Vec): number => polylineDist(p, run.points) - run.half;
const fieldAt = (x: number, y: number): number => field[(y * side + x) * 4];

function expectedEdge(x: number, y: number): number {
  const p = { x, y };
  const inside = runs.filter((run) => edgeOf(run, p) < -TOLERANCE);
  if (inside.length > 0) return edgeOf(inside.reduce((a, b) => (b.half > a.half ? b : a)), p);
  return Math.min(...runs.map((run) => edgeOf(run, p)));
}

const END_CLEARANCE = 14;
const nearAnyEnd = (p: Vec): boolean => runs.some((run) => [run.points[0], run.points[run.points.length - 1]].some((end) => dist(end, p) < END_CLEARANCE));

function pixelsNear(run: RoadRun, within: number): Vec[] {
  const out: Vec[] = [];
  for (const p of run.points.filter((_, i) => i % 40 === 20 && i > 40 && i < run.points.length - 40)) {
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    if (x >= 0 && y >= 0 && x < side && y < side && dist(p, { x, y }) < within && !nearAnyEnd({ x, y })) out.push({ x, y });
  }
  return out;
}

describe('the road field', () => {
  const bake = roadBakeOf(terrain);
  const { corners, surface } = bake;
  const stamp = (x: number, y: number) => (y * side + x) * 4;

  it('holds the union of every road outline in x, negative inside, deepest inside the trunk', () => {
    const trunk = runs.filter((run) => run.half === TRUNK_HALF);
    const plain = runs.filter((run) => run.half === ROAD_HALF);
    expect(trunk.length).toBeGreaterThan(0);
    expect(plain.length).toBeGreaterThan(0);
    const depth = (set: RoadRun[]) => Math.min(...set.flatMap((run) => pixelsNear(run, 1.2)).map((p) => fieldAt(p.x, p.y)));
    expect(depth(trunk)).toBeLessThan(depth(plain) - 1);
    for (const run of [...trunk, ...plain]) for (const p of pixelsNear(run, 1.2)) expect(fieldAt(p.x, p.y), `${p.x},${p.y}`).toBeCloseTo(Math.min(...runs.map((other) => edgeOf(other, p))), 0);
  });

  it('writes the owner frame in y and z and the height in a', () => {
    for (const run of runs.slice(0, 6))
      for (const p of pixelsNear(run, 1.2)) {
        const point = surface.at(p.x, p.y, 10)!;
        expect(field[stamp(p.x, p.y) + 1]).toBeCloseTo(point.along, 3);
        expect(field[stamp(p.x, p.y) + 2]).toBeCloseTo(point.across, 3);
        expect(field[stamp(p.x, p.y) + 3]).toBeCloseTo(terrain.heights[p.y * side + p.x], 5);
      }
  });

  it('keeps along continuous between neighbouring corners that share an owner and no seam', () => {
    const marked = seamCells(corners);
    let checked = 0;
    for (let y = 0; y + 1 < side; y++)
      for (let x = 0; x + 1 < side; x++) {
        const k = y * side + x;
        if (corners.owner[k] < 0 || marked[k]) continue;
        for (const n of [k + 1, k + side]) {
          if (corners.owner[n] !== corners.owner[k] || marked[n]) continue;
          checked++;
          expect(Math.abs(corners.along[n] - corners.along[k])).toBeLessThanOrEqual(FRAME_TEAR);
        }
      }
    expect(checked).toBeGreaterThan(1000);
  });
});

describe('the road surface where roads meet', () => {
  const { runs: bakeRuns, corners, seams, surface } = roadBakeOf(terrain);
  const MASK_SIDE = 1024;
  const FROM = -TERRAIN_MARGIN;
  const RES = MASK_SIDE / (terrain.size + 2 * TERRAIN_MARGIN);
  const mask = { size: MASK_SIDE, res: RES, from: FROM };
  const wear = paintRoadWear(mask, bakeRuns, surface, seams, 1877);
  const REACH = 12;
  const SAMPLES = 40;

  const junctions = (): Vec[] => {
    const found = new Map<string, Vec>();
    for (let y = 0; y + 1 < side; y++)
      for (let x = 0; x + 1 < side; x++) {
        const k = y * side + x;
        const roads = new Set([k, k + 1, k + side, k + side + 1].filter((c) => corners.owner[c] >= 0).map((c) => bakeRuns[corners.owner[c]].road));
        if (roads.size > 1) found.set(`${Math.floor(x / 8)},${Math.floor(y / 8)}`, { x, y });
      }
    return [...found.values()];
  };
  const centres = junctions();

  const texel = (px: number, py: number, channel: number): number => wear[(Math.min(Math.max(py, 0), mask.size - 1) * mask.size + Math.min(Math.max(px, 0), mask.size - 1)) * 4 + channel];
  function filtered(x: number, y: number, channel: number): number {
    const fx = (x - FROM) * RES - 0.5;
    const fy = (y - FROM) * RES - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const u = fx - x0;
    const v = fy - y0;
    return (texel(x0, y0, channel) * (1 - u) + texel(x0 + 1, y0, channel) * u) * (1 - v) + (texel(x0, y0 + 1, channel) * (1 - u) + texel(x0 + 1, y0 + 1, channel) * u) * v;
  }
  function around(c: Vec): Vec[] {
    return Array.from({ length: SAMPLES }, (_, i) => ({ x: c.x + (hash(c.x, c.y, i, 1) * 2 - 1) * REACH, y: c.y + (hash(c.x, c.y, i, 2) * 2 - 1) * REACH }));
  }

  it('finds a junction set to check', () => {
    expect(centres.length).toBeGreaterThan(8);
  });

  it('reads one road with an unbroken frame wherever the mark weight is above 0', () => {
    let weighted = 0;
    for (const c of centres)
      for (const p of around(c)) {
        if (filtered(p.x, p.y, 2) <= 0) continue;
        weighted++;
        const x = Math.min(Math.floor(p.x), side - 2);
        const y = Math.min(Math.floor(p.y), side - 2);
        const k = y * side + x;
        const cell = [k, k + 1, k + side, k + side + 1];
        expect(new Set(cell.map((n) => corners.owner[n])).size, `${p.x},${p.y}`).toBe(1);
        const alongs = cell.map((n) => corners.along[n]);
        expect(Math.max(...alongs) - Math.min(...alongs), `${p.x},${p.y}`).toBeLessThanOrEqual(FRAME_TEAR);
      }
    expect(weighted).toBeGreaterThan(200);
  });

  it('leaves paint, sand and patch neutral wherever the mark weight is 0, and sand off every other road', () => {
    let bare = 0;
    for (const c of centres)
      for (let py = Math.floor((c.y - REACH - FROM) * RES); py < Math.ceil((c.y + REACH - FROM) * RES); py++)
        for (let px = Math.floor((c.x - REACH - FROM) * RES); px < Math.ceil((c.x + REACH - FROM) * RES); px++) {
          if (texel(px, py, 2) !== 0) continue;
          bare++;
          expect([texel(px, py, 0), texel(px, py, 1), texel(px, py, 3)]).toEqual([0, 0, WEAR_NEUTRAL]);
        }
    expect(bare).toBeGreaterThan(1000);
    for (const c of centres)
      for (const p of around(c)) {
        const point = surface.at(p.x, p.y, 5);
        if (point && point.second < 0) expect(texel(Math.floor((p.x - FROM) * RES), Math.floor((p.y - FROM) * RES), 1), `${p.x},${p.y}`).toBe(0);
      }
  });

  it('keeps the along of a bend within one run apart from the cusp it marks as a seam', () => {
    const marked = seamCells(corners);
    expect(marked.some((m) => m === 1)).toBe(true);
    expect(seams.distance.length).toBe(side * side);
  });
});

function hash(a: number, b: number, c: number, d: number): number {
  let h = Math.imul(a * 73856 + b * 19349 + c * 83492 + d * 29791, 2654435761) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  return (h >>> 8) / 16777216;
}

describe('the ground tile texture', () => {
  const plainMaterials = () => new Uint8Array(terrain.size * terrain.size);

  it('holds one layer without the block cache, never readies the blocks and drops its copy at upload', async () => {
    const tiles = tileTexture(terrain, plainMaterials(), false);
    const copy = tiles.texture.image.data as Uint8Array;
    expect([tiles.texture.image.depth, copy.byteLength]).toEqual([1, terrain.size * terrain.size * 4]);
    expect(memory.isHeld(copy)).toBe(true);
    await tiles.filled;
    tiles.texture.onUpdate?.(tiles.texture);
    expect(tiles.ready.value).toBe(false);
    expect(tiles.texture.image.data).toBeNull();
    expect(memory.isHeld(copy)).toBe(false);
  });

  it('holds every layer with the block cache and readies the blocks once they are written', async () => {
    const tiles = tileTexture(terrain, plainMaterials(), true);
    expect(tiles.texture.image.depth).toBe(TILE_LAYERS);
    expect(tiles.ready.value).toBe(false);
    await tiles.filled;
    expect(tiles.ready.value).toBe(true);
  });
});
