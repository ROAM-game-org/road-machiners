import { describe, expect, it } from 'vitest';
import { drawnHalf, roadRuns, type RoadRun } from '../../render/roadPaint';
import { atlasOf } from '../../sim/atlas';
import { dist, polylineDist, type Vec } from '../../sim/vec';
import { TEST_MAP } from '../../test/map';
import { roadFieldTexture } from './groundFields';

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

function pixelsNear(run: RoadRun, within: number): Vec[] {
  const out: Vec[] = [];
  for (const p of run.points.filter((_, i) => i % 40 === 20)) {
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    if (x >= 0 && y >= 0 && x < side && y < side && dist(p, { x, y }) < within) out.push({ x, y });
  }
  return out;
}

describe('the road field', () => {
  it('holds the signed distance to the road edge, negative inside, for each road its own half', () => {
    const trunk = runs.filter((run) => run.half === TRUNK_HALF);
    const plain = runs.filter((run) => run.half === ROAD_HALF);
    expect(trunk.length).toBeGreaterThan(0);
    expect(plain.length).toBeGreaterThan(0);
    for (const run of [...trunk, ...plain]) for (const p of pixelsNear(run, 1.2)) expect(fieldAt(p.x, p.y), `${p.x},${p.y}`).toBeCloseTo(expectedEdge(p.x, p.y), 0);
  });

  it('reaches further inside the trunk than inside any other road', () => {
    const depth = (half: number) => Math.min(...runs.filter((run) => run.half === half).flatMap((run) => pixelsNear(run, 1.2)).map((p) => fieldAt(p.x, p.y)));
    expect(depth(TRUNK_HALF)).toBeLessThan(depth(ROAD_HALF) - 1);
  });

  it('gives a junction pixel to the wider road', () => {
    const trunk = runs.filter((run) => run.half === TRUNK_HALF);
    const plain = runs.filter((run) => run.half === ROAD_HALF);
    const shared: Vec[] = [];
    for (const run of plain)
      for (const q of run.points.filter((_, i) => i % 4 === 0)) {
        const p = { x: Math.round(q.x), y: Math.round(q.y) };
        if (trunk.some((t) => edgeOf(t, p) < -0.5) && edgeOf(run, p) < -0.5) shared.push(p);
      }
    expect(shared.length).toBeGreaterThan(0);
    for (const p of shared) expect(fieldAt(p.x, p.y), `${p.x},${p.y}`).toBeCloseTo(Math.min(...trunk.map((t) => edgeOf(t, p))), 0);
  });
});
