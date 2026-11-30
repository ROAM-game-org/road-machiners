
import { PHYSICS } from '../data/physics';
import { HARPOON } from '../data/utilities';
import { unitBody, cellRect } from './body';
import { damagePart } from './damage';
import { newId } from './factory';
import { itemCells, mountedItems } from './grid';
import { inTruce } from './relations';
import { localToWorld } from './rig';
import type { GridItem, HarpoonLine, Vehicle, World } from './types';
import { shoutGiven } from './sunward-crater';

const S = PHYSICS.metersPerTile;

export type BodyPoint = { unit: number; x: number; y: number; z: number };

export type LineAnchor = { id: string; from: string; to: string; fromAt: BodyPoint; toAt: BodyPoint; length: number };

type PartItem = Extract<GridItem, { kind: 'part' }>;

export type Ends = { from: Vehicle; fromPart: string; to: Vehicle; toPart: string };

export function attachLine(world: World, ends: Ends, turns: number): void {
  const length = anchorGap(ends);
  world.lines.push({ id: newId(world, 'l'), from: ends.from.id, fromPart: ends.fromPart, to: ends.to.id, toPart: ends.toPart, length, turnsLeft: turns });
  shoutGiven(world, ends.from, ends.to);
}

function anchorGap(ends: Ends): number {
  const a = mapPoint(ends.from, anchorOf(ends.from, ends.fromPart, false));
  const b = mapPoint(ends.to, anchorOf(ends.to, ends.toPart, true));
  return Math.hypot(b.x - a.x, b.z - a.z);
}

function mapPoint(v: Vehicle, at: BodyPoint): { x: number; z: number } {
  const p = localToWorld(v, at.unit, at);
  return { x: p.x * S, z: p.y * S };
}

const HELD = 0;

function anchorOf(v: Vehicle, partId: string, held: boolean): BodyPoint {
  const item = mountedItem(v, partId);
  if (!item) throw new Error(`${v.id} has no mounted part ${partId}`);
  const r = cellRect(v.chassisId, itemCells(item));
  return { unit: r.unit, x: (r.x0 + r.x1) / 2, y: held ? HELD : unitBody(v.chassisId, r.unit).comY, z: (r.z0 + r.z1) / 2 };
}

function mountedItem(v: Vehicle, partId: string): PartItem | undefined {
  return mountedItems(v).find((it) => it.part.id === partId);
}

function holdsEnds(world: World, line: HarpoonLine): Ends | null {
  const from = world.vehicles.find((v) => v.id === line.from);
  const to = world.vehicles.find((v) => v.id === line.to);
  if (!from || !to) return null;
  const harpoon = mountedItem(from, line.fromPart);
  if (!harpoon || harpoon.part.hp <= 0 || !mountedItem(to, line.toPart)) return null;
  return { from, fromPart: line.fromPart, to, toPart: line.toPart };
}

function lineHolds(world: World, line: HarpoonLine): boolean {
  const ends = holdsEnds(world, line);
  return ends !== null && !inTruce(world, ends.from, ends.to);
}

export function onLine(world: World, vehicleId: string): boolean {
  return world.lines.some((line) => line.from === vehicleId || line.to === vehicleId);
}

export function endLines(world: World): void {
  world.lines = world.lines.filter((line) => lineHolds(world, line));
}

export function lineAnchors(world: World): LineAnchor[] {
  return world.lines.flatMap((line) => {
    const ends = holdsEnds(world, line);
    if (!ends) return [];
    return [{ id: line.id, from: line.from, to: line.to, fromAt: anchorOf(ends.from, ends.fromPart, false), toAt: anchorOf(ends.to, ends.toPart, true), length: line.length }];
  });
}

export function cutLine(world: World, shooter: Vehicle, harpoonId: string): void {
  const line = world.lines.find((l) => l.from === shooter.id && l.fromPart === harpoonId);
  if (!line) throw new Error(`${shooter.id} has no line out from ${harpoonId}`);
  world.lines = world.lines.filter((l) => l !== line);
}

export function tearLine(world: World, lineId: string): void {
  const line = world.lines.find((l) => l.id === lineId);
  if (!line) throw new Error(`There is no line ${lineId}`);
  world.lines = world.lines.filter((l) => l.id !== lineId);
  const to = world.vehicles.find((v) => v.id === line.to);
  const held = to && mountedItem(to, line.toPart);
  if (!to || !held) throw new Error(`Line ${lineId} tore with no held part ${line.toPart}`);
  const damage = damagePart(world, to, held.part, HARPOON.tearDamage);
  world.events.push({ t: 'lineTorn', line: line.id, vehicle: to.id, part: line.toPart, damage });
}
