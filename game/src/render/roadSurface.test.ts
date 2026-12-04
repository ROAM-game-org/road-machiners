import { describe, expect, it } from 'vitest';
import { atlasOf } from '../sim/atlas';
import { ROAD_INDEX } from '../sim/road-index';
import { TEST_MAP } from '../test/map';
import { BAND_SPREAD } from './roadWear';
import { roadRuns } from './roadPaint';
import { RoadSurface } from './roadSurface';

const REACH = 10;
const straight = (x0: number, y0: number, x1: number, y1: number, half: number) => {
  const n = Math.round(Math.hypot(x1 - x0, y1 - y0) / 0.5);
  return { points: Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n })), half };
};

describe('the road surface', () => {
  const atlas = atlasOf(TEST_MAP.terrain);
  const surface = new RoadSurface(roadRuns(atlas));

  it('is the same outline the paved tiles use, away from run cuts', () => {
    let checked = 0;
    for (let i = 0; i < 4000; i++) {
      const x = 20 + ((i * 7919) % 760) + ((i * 31) % 10) / 10;
      const y = 20 + ((i * 104729) % 760) + ((i * 17) % 10) / 10;
      const point = surface.at(x, y, REACH);
      const index = ROAD_INDEX.edgeWithin(x, y, REACH);
      if (!point || index === Infinity) continue;
      if (surface.runs.some((run) => [run.points[0], run.points[run.points.length - 1]].some((end) => Math.hypot(end.x - x, end.y - y) < 14))) continue;
      checked++;
      expect(Math.abs(point.union - (index - BAND_SPREAD)), `${x},${y}`).toBeLessThan(0.01);
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('gives a tied point to the wider road, then to the lower index', () => {
    const wide = straight(0, 0, 40, 0, 5);
    const thin = straight(0, 0, 40, 0, 5);
    const narrow = straight(0, 0, 40, 0, 3);
    expect(new RoadSurface([thin, wide]).at(20, 0, REACH)?.owner).toBe(0);
    expect(new RoadSurface([thin, wide]).at(20, 0, REACH)?.owner).toBe(0);
    expect(new RoadSurface([narrow, wide]).at(20, 2, REACH)?.owner).toBe(1);
  });

  it('draws butt caps at both run ends', () => {
    const run = straight(10, 10, 30, 10, 3);
    const road = new RoadSurface([run]);
    expect(road.at(31, 10, REACH)?.union).toBeCloseTo(1, 5);
    expect(road.at(9, 12, REACH)?.union).toBeCloseTo(1, 5);
    expect(road.at(30.01, 12.9, REACH)?.union).toBeGreaterThan(0);
    expect(road.at(29, 12.9, REACH)?.union).toBeLessThan(0);
  });

  it('keeps along smooth on the outside of a 90 degree bend and tears it on the inside', () => {
    const corner = { points: [...straight(0, 0, 20, 0, 3).points, ...straight(20, 0.5, 20, 20, 3).points], half: 3 };
    const road = new RoadSurface([corner]);
    const steps = (x: number) => {
      const out: number[] = [];
      let last = road.at(x, 1, REACH)!.along;
      for (let y = 1; y < 19; y += 0.25) {
        const along = road.at(x, y, REACH)!.along;
        out.push(Math.abs(along - last));
        last = along;
      }
      return out;
    };
    expect(Math.max(...steps(21.5))).toBeLessThan(0.5);
    expect(Math.max(...steps(18.5))).toBeGreaterThan(0);
  });

  it('keeps the other road continuous where the owner changes', () => {
    const roads = new RoadSurface([straight(0, 0, 60, 0, 3), straight(30, -30, 30, 30, 5)]);
    const gap = (x: number) => roads.at(x, 2.5, REACH)!.second;
    expect(Number.isFinite(gap(22))).toBe(true);
    let last = gap(22);
    for (let x = 22; x < 38; x += 0.1) {
      const point = roads.at(x, 2.5, REACH)!;
      expect(Math.abs(point.second - last)).toBeLessThan(0.15);
      last = point.second;
    }
  });
});
