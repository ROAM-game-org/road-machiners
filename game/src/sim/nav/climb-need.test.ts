import { describe, expect, it } from 'vitest';
import { REGION } from '../../data/region';
import { emptyWorld, editableTerrain, flatTerrain } from '../testkit';
import { MAX_RADIUS, reachable, standPoint } from '../salvage';
import { blockedAt, CELL, climbReach, droppableNavBytes, navLayer, NO_CLIMB, tileIndex, type NavLayer } from './layer';
import type { Obstacle, World } from '../types';
import type { Terrain } from '../terrain';

const RAMP_FROM = 20;
const RAMP_LENGTH = 10;
const ROAD_COLUMNS = [5, 6, 7];
const prop: Obstacle = { id: 'ruin-1', pos: { x: 40, y: 30 }, r: 1, kind: 'landmark', look: 'ruin', yaw: 0 };

function worldWithRamp(grade: number): World {
  const w = emptyWorld();
  const t = editableTerrain(w);
  const row = t.size + 1;
  t.heights.fill(0);
  t.types.fill('sand');
  for (let j = 0; j < row; j++)
    for (let i = 0; i < row; i++) t.heights[j * row + i] = grade * Math.min(RAMP_LENGTH, Math.max(0, i - RAMP_FROM));
  for (let j = 0; j < t.size; j++) for (const i of ROAD_COLUMNS) t.types[j * t.size + i] = 'road';
  return w;
}

const layerOf = (w: World) => navLayer(w.terrain, [prop], MAX_RADIUS);

const HILLS_SIDE = 40;

function hills(): Terrain {
  const t = flatTerrain(HILLS_SIDE);
  const row = t.size + 1;
  for (let j = 0; j < row; j++) for (let i = 0; i < row; i++) t.heights[j * row + i] = 2.2 * Math.sin(i / 2.7) * Math.cos(j / 3.1) + 0.04 * i * j;
  t.types.fill('sand');
  for (let j = 0; j < t.size; j++) t.types[j * t.size + 3] = 'road';
  return t;
}

function oldStep(layer: NavLayer, cell: number): number {
  const x = ((cell % layer.n) + 0.5) * CELL;
  const y = (Math.floor(cell / layer.n) + 0.5) * CELL;
  return Math.min(NO_CLIMB - 1, Math.ceil(layer.steep[tileIndex(layer.size, x, y)] / REGION.navigation.climbStep - 1e-4));
}

function oldFlood(layer: NavLayer): Uint8Array {
  const n = layer.n;
  const need = new Uint8Array(n * n).fill(NO_CLIMB);
  const steps = Uint8Array.from(need, (_, c) => (blockedAt(layer, c) ? NO_CLIMB : oldStep(layer, c)));
  const buckets: number[][] = Array.from({ length: NO_CLIMB }, () => []);
  for (let c = 0; c < need.length; c++) {
    const x = ((c % n) + 0.5) * CELL;
    const y = (Math.floor(c / n) + 0.5) * CELL;
    if (steps[c] === NO_CLIMB || layer.roadTile[tileIndex(layer.size, x, y)] !== 1) continue;
    need[c] = steps[c];
    buckets[steps[c]].push(c);
  }
  for (let level = 0; level < NO_CLIMB; level++)
    while (buckets[level].length > 0) {
      const c = buckets[level].pop()!;
      if (need[c] !== level) continue;
      const cx = c % n;
      const cy = (c - cx) / n;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        const next = y * n + x;
        if (steps[next] === NO_CLIMB) continue;
        const through = Math.max(level, steps[next]);
        if (through >= need[next]) continue;
        need[next] = through;
        buckets[through].push(next);
      }
    }
  return need;
}

describe('climb reach', () => {
  it('rejects a place behind a ramp steeper than the climb and accepts one just under it', () => {
    const steep = layerOf(worldWithRamp(0.25));
    const gentle = layerOf(worldWithRamp(0.15));
    expect(reachable(steep, prop, REGION.navigation.reachClimb)).toBe(false);
    expect(standPoint(steep, prop, REGION.navigation.reachClimb)).toBeNull();
    expect(reachable(steep, prop, 0.25)).toBe(true);
    expect(reachable(gentle, prop, REGION.navigation.reachClimb)).toBe(true);
  });

  it('gives the stand point a cell the road joins within the climb and not one step under it', () => {
    const layer = layerOf(worldWithRamp(0.15));
    const at = standPoint(layer, prop, REGION.navigation.reachClimb);
    expect(at).not.toBeNull();
    const cell = Math.floor(at!.y / CELL) * layer.n + Math.floor(at!.x / CELL);
    expect(climbReach(layer, 3)(cell)).toBe(true);
    expect(climbReach(layer, 2)(cell)).toBe(false);
  });

  it('answers every cell at every climb step as the old whole-layer flood did', () => {
    const t = hills();
    const layer = navLayer(t, [], MAX_RADIUS);
    const need = oldFlood(layer);
    const wrong: string[] = [];
    for (let steps = 0; steps < NO_CLIMB - 1; steps++) {
      const reaches = climbReach(layer, steps);
      for (let c = 0; c < need.length; c++) if (reaches(c) !== need[c] <= steps) wrong.push(`${c}@${steps}`);
    }
    expect(new Set(need).size).toBeGreaterThan(4);
    expect(wrong).toEqual([]);
  });

  it('lets every cell through on a terrain with no road', () => {
    const t = hills();
    t.types.fill('sand');
    const layer = navLayer(t, [], MAX_RADIUS);
    expect(climbReach(layer, 0)(0)).toBe(true);
    expect(climbReach(layer, 0)(layer.n * layer.n - 1)).toBe(true);
  });

  it('walks only to the nearest road, not over the whole layer', () => {
    const w = worldWithRamp(0.15);
    const layer = layerOf(w);
    const before = droppableNavBytes(w.terrain);
    expect(climbReach(layer, 0)(Math.floor(10 / CELL) * layer.n + Math.floor(9 / CELL))).toBe(true);
    expect(droppableNavBytes(w.terrain) - before).toBeLessThan((layer.n * layer.n) / 16);
  });
});
