
import { PHYSICS } from '../data/physics';
import { TERRAIN } from '../data/terrain';
import { TIME } from '../data/time';
import type { Contact, Obstacle, Vehicle, World } from './types';
import { ownExplored } from './explored';
import { groundAt, heightAt, heightNear, type Terrain } from './terrain';
import { anyDeckBox, decksOf } from './bridge';
import { boxDistance, propReach, reachableBoxes, stretchCrossesBox } from './mapgen';
import { isCheapMeeting, isHeadless } from './fidelity';
import { propsAlong, propsAround } from './prop-index';
import { sunAt } from './sun';
import { weatherOn } from './weather';
import { dist, segmentDist, type Vec } from './vec';
import { playerVehicle } from './damage';
import { cloudsSeenBy, contactDifficulty, contactsOf } from './detect';
import { litAt, nightLights } from './hazards';
import { practice, skillEffect, vehicleHasPerk } from './progress';
import { sightFactor } from './chassis-features';
import { MAX_PERISCOPE_SIGHT, periscopeSight } from './utility';
import { PERK_NUMBERS } from '../data/skills';

function propsNear(world: World, a: Vec, b: Vec): Obstacle[] {
  return propsAlong(world, 'sight', a, b, 0);
}

type Screen = { pos: Vec; r: number };

export function sightRadius(world: World, viewer: Vehicle, lit = false): number {
  return TERRAIN.vision.radius * sightScale(world, viewer) * conditionFactor(world, viewer, lit);
}

function conditionFactor(world: World, viewer: Vehicle, lit: boolean): number {
  const night = nightFactor(world, viewer, lit);
  const weather = vehicleHasPerk(world, viewer, 'stormRider') ? 1 : weatherOn(world, viewer).sight;
  return weather * night;
}

function sightScale(world: World, viewer: Vehicle): number {
  const skill = 1 + skillEffect(world, viewer, 'perception', 'sight');
  return skill * sightFactor(viewer.chassisId) * periscopeSight(viewer);
}

export function grayReach(world: World, viewer: Vehicle): number {
  return TERRAIN.vision.grayRadius * sightScale(world, viewer);
}

export function farSightRadius(world: World, viewer: Vehicle): number {
  return sightRadius(world, viewer) * TERRAIN.vision.farFactor;
}

function nightFactor(world: World, viewer: Vehicle, lit: boolean): number {
  return lit || sunAt(world.turn) || vehicleHasPerk(world, viewer, 'nightEyes') ? 1 : TIME.nightSight;
}

export function grayRadius(world: World): number {
  const viewer = playerVehicle(world);
  return grayReach(world, viewer) * conditionFactor(world, viewer, false);
}

export function visibleTiles(world: World, from: Vec): Set<number> {
  return new Set(visibleTileList(world, from).tiles);
}

export type FrameSight = { disks: readonly SightDisk[]; reach: number; props: () => Obstacle[] };

export function visibleTileList(world: World, from: Vec): { tiles: number[]; frame: FrameSight } {
  const frame = frameSight(world, from);
  const look = isHeadless() ? null : tileLook(world, from, frame);
  const lists = frame.disks.map((disk) => diskTileList(world, from, disk, look));
  return { tiles: lists.length === 1 ? lists[0] : mergedTiles(lists), frame };
}

function mergedTiles(lists: readonly number[][]): number[] {
  const sorted = lists.flat().sort((a, b) => a - b);
  return sorted.filter((idx, i) => i === 0 || idx !== sorted[i - 1]);
}

function frameSight(world: World, from: Vec): FrameSight {
  const disks = sightDisks(world, from);
  const reach = Math.max(...disks.map((d) => d.reach));
  let props: Obstacle[] | null = null;
  return { disks, reach, props: () => (props ??= propsAround(world, 'sight', from, reach)) };
}

type Disk = { pos: Vec; r: number };
type SightDisk = Disk & { reach: number };

function sightDisks(world: World, from: Vec): SightDisk[] {
  const me = playerVehicle(world);
  const r = sightRadius(world, me);
  const lit = sightRadius(world, me, true);
  const lights = lit > r ? nightLights(world).filter((l) => dist(from, l.pos) - l.r < lit) : [];
  return [{ pos: from, r, reach: r }, ...lights.map((l) => ({ pos: l.pos, r: l.r, reach: lit }))];
}

export function playerSeenPropTiles(world: World): number[] {
  return seenPropTiles(world, playerVehicle(world).pos, new Set(world.player.visible));
}

export function seenPropTiles(world: World, from: Vec, visible: ReadonlySet<number>): number[] {
  return seenPropTilesFrom(world, from, frameSight(world, from), (idx) => visible.has(idx));
}

export function seenPropTilesFrom(world: World, from: Vec, frame: FrameSight, visible: (idx: number) => boolean): number[] {
  const out = new Set<number>();
  for (const o of frame.props()) {
    const tiles = footprintTiles(world, o);
    if (!propIsSeen(world, from, o, tiles, frame.disks, visible)) continue;
    for (const idx of tiles) out.add(idx);
  }
  return [...out].sort((a, b) => a - b);
}

export function inSortedTiles(sorted: readonly number[]): (idx: number) => boolean {
  return (idx) => {
    let lo = 0;
    let hi = sorted.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] === idx) return true;
      if (sorted[mid] < idx) lo = mid + 1;
      else hi = mid - 1;
    }
    return false;
  };
}

function propIsSeen(world: World, from: Vec, o: Obstacle, tiles: readonly number[], disks: readonly SightDisk[], visible: (idx: number) => boolean): boolean {
  if (tiles.some(visible)) return true;
  if (!disks.some((d) => dist(from, o.pos) <= d.reach && dist(d.pos, o.pos) <= d.r)) return false;
  if (isHeadless()) return true;
  return inPlainView(world, from, o.pos, propsNear(world, from, o.pos).filter((c) => c !== o), []);
}

function footprintTiles(world: World, o: Obstacle): number[] {
  const size = world.size;
  const reach = propReach(o);
  const lo = { x: Math.max(0, Math.floor(o.pos.x - reach)), y: Math.max(0, Math.floor(o.pos.y - reach)) };
  const hi = { x: Math.min(size - 1, Math.ceil(o.pos.x + reach)), y: Math.min(size - 1, Math.ceil(o.pos.y + reach)) };
  const out: number[] = [];
  for (let x = lo.x; x <= hi.x; x++) {
    for (let y = lo.y; y <= hi.y; y++) if (Math.hypot(x + 0.5 - o.pos.x, y + 0.5 - o.pos.y) <= reach) out.push(y * size + x);
  }
  return out;
}

function diskTileList(world: World, from: Vec, disk: SightDisk, look: ((x: number, y: number) => boolean) | null): number[] {
  const size = world.size;
  const loX = Math.max(0, Math.floor(disk.pos.x - disk.r));
  const loY = Math.max(0, Math.floor(disk.pos.y - disk.r));
  const hiX = Math.min(size - 1, Math.ceil(disk.pos.x + disk.r));
  const hiY = Math.min(size - 1, Math.ceil(disk.pos.y + disk.r));
  const out: number[] = [];
  for (let y = loY; y <= hiY; y++) {
    const ty = y + 0.5;
    for (let x = loX; x <= hiX; x++) {
      const tx = x + 0.5;
      if (Math.hypot(tx - from.x, ty - from.y) <= disk.reach && Math.hypot(tx - disk.pos.x, ty - disk.pos.y) <= disk.r && (look === null || look(tx, ty))) out.push(y * size + x);
    }
  }
  return out;
}

type Eye = { at: Vec; z: number };
type Horizons = { rays: number; steps: number; slopes: Float64Array };
type NearProp = { o: Obstacle; near: number };

type Height = (x: number, y: number) => number;
type Props = { byRay: readonly (NearProp[] | undefined)[]; everywhere: readonly NearProp[] };
type Look = { terrain: Terrain; eye: Eye; height: Height; horizons: Horizons; props: Props };

type KeptHorizons = { terrain: Terrain; from: Vec; reach: number; horizons: Horizons };

let keptHorizons: KeptHorizons | null = null;

function keptFor(terrain: Terrain, from: Vec, reach: number): Horizons | null {
  const kept = keptHorizons;
  const same = kept !== null && kept.terrain === terrain && kept.from.x === from.x && kept.from.y === from.y && kept.reach === reach;
  return same ? kept.horizons : null;
}

function horizonsFrom(terrain: Terrain, from: Vec, reach: number, height: Height, eye: Eye): Horizons {
  const kept = keptFor(terrain, from, reach);
  if (kept) return kept;
  const horizons = horizonRays(height, eye, reach);
  if (Object.isFrozen(terrain)) keptHorizons = { terrain, from: { ...from }, reach, horizons };
  return horizons;
}

function tileLook(world: World, from: Vec, frame: FrameSight): (x: number, y: number) => boolean {
  const reach = frame.reach;
  const height = heightNear(world.terrain, from, reach);
  const eye = { at: from, z: height(from.x, from.y) + TERRAIN.vision.eyeHeight };
  const horizons = horizonsFrom(world.terrain, from, reach, height, eye);
  const look = { terrain: world.terrain, eye, height, horizons, props: propBuckets(frame.props(), from, horizons.rays) };
  return (x, y) => tileSeen(look, x, y);
}

function horizonRays(height: Height, eye: Eye, reach: number): Horizons {
  const rays = Math.ceil(2 * Math.PI * reach * TERRAIN.vision.raysPerRimTile);
  const steps = Math.ceil(reach * TERRAIN.vision.samplesPerTile);
  const slopes = new Float64Array(rays * (steps + 1));
  const dirs = rayDirections(rays);
  for (let k = 0; k < rays; k++) walkRay(height, eye, dirs[2 * k], dirs[2 * k + 1], slopes.subarray(k * (steps + 1), (k + 1) * (steps + 1)));
  return { rays, steps, slopes };
}

const directionTables = new Map<number, Float64Array>();

function rayDirections(rays: number): Float64Array {
  const known = directionTables.get(rays);
  if (known) return known;
  const table = new Float64Array(rays * 2);
  for (let k = 0; k < rays; k++) {
    const angle = (2 * Math.PI * k) / rays;
    table[2 * k] = Math.cos(angle);
    table[2 * k + 1] = Math.sin(angle);
  }
  directionTables.set(rays, table);
  return table;
}

function walkRay(height: Height, eye: Eye, dx: number, dy: number, slopes: Float64Array): void {
  let top = -Infinity;
  slopes[0] = top;
  for (let j = 1; j < slopes.length; j++) {
    const d = j / TERRAIN.vision.samplesPerTile;
    top = Math.max(top, (height(eye.at.x + dx * d, eye.at.y + dy * d) - eye.z) / d);
    slopes[j] = top;
  }
}

function wrapRay(rays: number, k: number): number {
  return ((k % rays) + rays) % rays;
}

function horizonSlope(horizons: Horizons, at: number, before: number): number {
  const low = Math.floor(at);
  const share = at - low;
  const row = horizons.steps + 1;
  const a = horizons.slopes[wrapRay(horizons.rays, low) * row + before];
  const b = horizons.slopes[wrapRay(horizons.rays, low + 1) * row + before];
  return a * (1 - share) + b * share;
}

function propBuckets(candidates: readonly Obstacle[], from: Vec, rays: number): Props {
  const byRay: (NearProp[] | undefined)[] = new Array(rays);
  const everywhere: NearProp[] = [];
  for (const o of candidates) {
    const near = { o, near: dist(from, o.pos) - propReach(o) };
    const span = propRays(from, o, rays);
    if (span === null) everywhere.push(near);
    else for (const k of span) (byRay[k] ??= []).push(near);
  }
  return { byRay, everywhere };
}

function propRays(from: Vec, o: Obstacle, rays: number): number[] | null {
  const d = dist(from, o.pos);
  const reach = propReach(o);
  if (reach >= d) return null;
  const half = ((Math.asin(reach / d) + Math.PI / rays) * rays) / (2 * Math.PI);
  const mid = (Math.atan2(o.pos.y - from.y, o.pos.x - from.x) * rays) / (2 * Math.PI);
  const lo = Math.floor(mid - half);
  const hi = Math.ceil(mid + half);
  if (hi - lo + 1 >= rays) return null;
  return Array.from({ length: hi - lo + 1 }, (_, i) => (((lo + i) % rays) + rays) % rays);
}

function tileSeen(look: Look, x: number, y: number): boolean {
  const { eye, horizons } = look;
  const d = Math.hypot(x - eye.at.x, y - eye.at.y);
  if (d <= TERRAIN.vision.closeRadius) return true;
  const to = look.height(x, y) + TERRAIN.vision.eyeHeight;
  const at = (Math.atan2(y - eye.at.y, x - eye.at.x) * horizons.rays) / (2 * Math.PI);
  const k = wrapRay(horizons.rays, Math.round(at));
  const before = Math.min(Math.ceil(d * TERRAIN.vision.samplesPerTile) - 1, horizons.steps);
  if (horizonSlope(horizons, at, before) > (to - eye.z) / d) return false;
  const near = look.props.byRay[k];
  if (look.props.everywhere.length === 0 && (near === undefined || near.length === 0)) return true;
  const tile = { x, y };
  const line = { a: eye.at, b: tile, from: eye.z, to };
  const hides = (p: NearProp) => p.near < d && propHides(look.terrain, p.o, line);
  return !look.props.everywhere.some(hides) && !(near?.some(hides) ?? false);
}

export function canVehicleSee(world: World, observer: Vehicle, position: Vec): boolean {
  if (observer.id === world.player.vehicleId) return playerSees(world, position);
  const target = position;
  const apart = dist(observer.pos, target);
  if (apart > TERRAIN.vision.radius * sightFactor(observer.chassisId) * MAX_PERISCOPE_SIGHT) return false;
  if (apart > TERRAIN.vision.radius * sightScale(world, observer)) return false;
  if (apart > sightRadius(world, observer, litAt(world, target))) return false;
  return isCheapMeeting(world, observer.pos, target) || inPlainView(world, observer.pos, target, propsNear(world, observer.pos, target), dustScreens(world));
}

function dustScreens(world: World): Screen[] {
  return world.dustClouds.filter((c) => c.screen).map((c) => ({ pos: c.pos, r: PERK_NUMBERS.dustScreen.radius }));
}

function inPlainView(world: World, a: Vec, b: Vec, props: readonly Obstacle[], screens: readonly Screen[]): boolean {
  if (dist(a, b) <= TERRAIN.vision.closeRadius) return true;
  const line = sightLine(world.terrain, a, b);
  return hasLineOfSight(world.terrain, line, props, screens) && clearOverTerrain(world.terrain, line);
}

export function hasLineOfFire(world: World, a: Vec, b: Vec): boolean {
  const line = sightLine(world.terrain, a, b);
  return hasLineOfSight(world.terrain, line, propsNear(world, a, b), []) && clearOverTerrain(world.terrain, line);
}

export function hasLineOfSight(terrain: Terrain, line: SightLine, props: readonly Obstacle[], screens: readonly Screen[]): boolean {
  const { a, b } = line;
  const targetDist = dist(a, b);
  return props.every((o) => !propHides(terrain, o, line)) && screens.every((o) => dist(a, o.pos) >= targetDist || segmentDist(o.pos, a, b) >= o.r);
}

export type SightLine = { a: Vec; b: Vec; from: number; to: number };

export function sightLine(terrain: Terrain, a: Vec, b: Vec): SightLine {
  const eye = TERRAIN.vision.eyeHeight;
  return { a, b, from: heightAt(terrain, a.x, a.y) + eye, to: heightAt(terrain, b.x, b.y) + eye };
}

function propHides(terrain: Terrain, o: Obstacle, line: SightLine): boolean {
  if (segmentDist(o.pos, line.a, line.b) >= propReach(o)) return false;
  const { base, boxes } = reachableBoxes(o, terrain);
  return boxes.some((box) => {
    const lo = base + box.z0 / PHYSICS.metersPerTile;
    const hi = base + box.z1 / PHYSICS.metersPerTile;
    return stretchCrossesBox(box, line.a, line.b, enterHeights(line, lo, hi), leaveHeights(line, lo, hi)) && boxDistance(box, line.b) > 0;
  });
}

function enterHeights(line: SightLine, lo: number, hi: number): number {
  const rise = line.to - line.from;
  if (rise === 0) return line.from >= lo && line.from <= hi ? 0 : 1;
  return Math.max(0, Math.min((lo - line.from) / rise, (hi - line.from) / rise));
}

function leaveHeights(line: SightLine, lo: number, hi: number): number {
  const rise = line.to - line.from;
  if (rise === 0) return line.from >= lo && line.from <= hi ? 1 : 0;
  return Math.min(1, Math.max((lo - line.from) / rise, (hi - line.from) / rise));
}

export function clearOverTerrain(terrain: Terrain, line: SightLine): boolean {
  const { a, b, from, to } = line;
  const n = Math.ceil(dist(a, b) * TERRAIN.vision.samplesPerTile);
  const overDeck = anyDeckBox(decksOf(terrain.atlas), Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    const ground = overDeck ? heightAt(terrain, x, y) : groundAt(terrain, x, y);
    if (ground > from + (to - from) * t) return false;
  }
  return true;
}

export function playerVisible(world: World): Set<number> {
  const v = world.vehicles.find((x) => x.id === world.player.vehicleId);
  return v ? visibleTiles(world, v.pos) : new Set<number>();
}

export function refreshVision(world: World): Contact[] {
  const seen = playerVisible(world);
  world.player.visible = [...seen].sort((a, b) => a - b);
  for (const idx of seen) if (world.player.explored[idx] === 0) ownExplored(world.player)[idx] = 1;
  world.player.marked = world.player.marked.filter((m) => world.turn <= m.until);
  const me = world.vehicles.find((x) => x.id === world.player.vehicleId);
  const known = new Set(world.player.contacts.map((c) => c.vehicleId));
  world.player.contacts = me ? contactsOf(world, me, Infinity) : [];
  world.player.clouds = me ? cloudsSeenBy(world, me).map((c) => c.id) : [];
  return world.player.contacts.filter((c) => !known.has(c.vehicleId));
}

export function practiceContacts(world: World, fresh: readonly Contact[]): void {
  for (const c of fresh) practice(world, 'contact', 1, contactDifficulty(world, playerVehicle(world), c), c.vehicleId);
}

export function tileCenter(world: World, idx: number): Vec {
  return { x: (idx % world.size) + 0.5, y: Math.floor(idx / world.size) + 0.5 };
}

export function tileOf(world: World, p: Vec): number {
  const x = Math.min(world.size - 1, Math.max(0, Math.floor(p.x)));
  const y = Math.min(world.size - 1, Math.max(0, Math.floor(p.y)));
  return y * world.size + x;
}

const VISIBLE_SETS = new WeakMap<readonly number[], { length: number; tiles: ReadonlySet<number> }>();

function visibleSet(world: World): ReadonlySet<number> {
  const visible = world.player.visible;
  const known = VISIBLE_SETS.get(visible);
  if (!known) {
    const built = { length: visible.length, tiles: new Set(visible) };
    VISIBLE_SETS.set(visible, built);
    return built.tiles;
  }
  if (known.length !== visible.length) throw new Error('player.visible changed in place');
  return known.tiles;
}

export function playerSees(world: World, p: Vec): boolean {
  return visibleSet(world).has(tileOf(world, p));
}

export function playerExplored(world: World, p: Vec): boolean {
  return world.player.explored[tileOf(world, p)] === 1;
}
