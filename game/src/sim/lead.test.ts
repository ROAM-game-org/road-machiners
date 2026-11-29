import { expect, it } from 'vitest';
import { PHYSICS } from '../data/physics';
import { leadPoint, velocityOf } from './combat';

const M = PHYSICS.metersPerTile;
const tilesPerTurn = (metersPerSecond: number) => (metersPerSecond * PHYSICS.turnSeconds) / M;
const meters = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) * M;

it('aims at a still target where it stands', () => {
  const lead = leadPoint({ x: 0, y: 0 }, { pos: { x: 5, y: 2 }, speed: 0, heading: 0 }, 30);
  expect(lead).toEqual({ x: 5, y: 2 });
});

it('aims at the point a crossing target reaches as the round does', () => {
  const target = { pos: { x: 0, y: 5 }, speed: tilesPerTurn(18), heading: 0 };
  const lead = leadPoint({ x: 0, y: 0 }, target, 30);
  const flight = meters({ x: 0, y: 0 }, lead) / 30;
  const drive = meters(target.pos, lead) / 18;
  expect(flight).toBeCloseTo(drive, 6);
  expect(lead.x).toBeGreaterThan(0);
});

it('aims one step ahead of a target that outruns the round', () => {
  const target = { pos: { x: 5, y: 0 }, speed: tilesPerTurn(40), heading: 0 };
  const lead = leadPoint({ x: 0, y: 0 }, target, 30);
  const v = velocityOf(target);
  const t = (5 * M) / 30;
  expect(lead.x).toBeCloseTo(5 + (v.x * t) / M, 9);
});

it('refuses a round with no speed and a target with no position', () => {
  const target = { pos: { x: 5, y: 0 }, speed: 0, heading: 0 };
  expect(() => leadPoint({ x: 0, y: 0 }, target, 0)).toThrow();
  expect(() => leadPoint({ x: 0, y: 0 }, { ...target, pos: { x: NaN, y: 0 } }, 30)).toThrow();
});
