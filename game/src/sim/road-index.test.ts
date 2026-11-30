import { describe, expect, it } from 'vitest';
import { RoadIndex } from './road-index';
import type { Vec } from './vec';

const WIDE = { points: [{ x: 10, y: 10 }, { x: 90, y: 30 }, { x: 140, y: 120 }], half: 5 };
const NARROW = { points: [{ x: 20, y: 140 }, { x: 80, y: 60 }, { x: 150, y: 20 }], half: 3 };

function segmentDist(p: Vec, a: Vec, b: Vec): number {
  const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len2));
  return Math.hypot(p.x - (a.x + t * (b.x - a.x)), p.y - (a.y + t * (b.y - a.y)));
}

function bruteEdge(p: Vec): number {
  let best = Infinity;
  for (const road of [WIDE, NARROW]) {
    for (let i = 1; i < road.points.length; i++) best = Math.min(best, segmentDist(p, road.points[i - 1], road.points[i]) - road.half);
  }
  return best;
}

function seededPoints(count: number): Vec[] {
  let s = 12345;
  const next = () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  return Array.from({ length: count }, () => ({ x: next() * 170 - 10, y: next() * 170 - 10 }));
}

describe('RoadIndex edge distance', () => {
  const index = new RoadIndex([WIDE, NARROW], 16);

  it('matches a brute-force scan of every segment on 200 seeded points', () => {
    for (const p of seededPoints(200)) {
      const brute = bruteEdge(p);
      const reach = 12;
      const expected = brute < reach ? brute : Infinity;
      expect(index.edgeWithin(p.x, p.y, reach), `${p.x}, ${p.y}`).toBeCloseTo(expected, 9);
    }
  });

  it('measures from the edge of each road, so the wider road reaches farther', () => {
    const beside = (road: typeof WIDE, gap: number): Vec => {
      const [a, b] = road.points;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      return { x: a.x - ((b.y - a.y) / len) * (road.half + gap), y: a.y + ((b.x - a.x) / len) * (road.half + gap) };
    };
    for (const road of [WIDE, NARROW]) {
      expect(index.edgeWithin(beside(road, -1).x, beside(road, -1).y, 0.5)).toBeCloseTo(-1, 6);
      expect(index.edgeWithin(beside(road, 0.5).x, beside(road, 0.5).y, 1)).toBeCloseTo(0.5, 6);
      expect(index.edgeWithin(beside(road, 2).x, beside(road, 2).y, 1)).toBe(Infinity);
    }
  });

  it('keeps the centreline distance unchanged', () => {
    expect(index.nearestWithin(10, 14, 6)).toBeCloseTo(4 * Math.cos(Math.atan2(20, 80)), 1);
  });
});
