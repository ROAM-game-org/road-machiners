import { FORTRESS, FORTRESS_STYLES } from '../data/fortress';
import { CHAOS_HIGHWAY, HIGHWAY, type BandRule, type GroundBand } from '../data/modes';
import type { SiteLocationDef } from '../data/region';
import { ROAD_CLASSES, roadClassHalf, roadClassWidth } from '../data/roads';
import type { TerrainTypeId } from '../data/terrain';
import type { Atlas, AtlasRoad } from './atlas';
import { decksOf } from './bridge';
import { fortressProps } from './fortress';
import { closurePieces, craterDip, sceneAt, scenePieces, stretchLayout, windowCraters, windowStretches, type Crater } from './road-hazards';
import { INDEX_CELL, RoadIndex } from './road-index';
import { modeMap } from './settings';
import { hashRandom, nextRandom, randInt, randRange, type Rng } from './rng';
import { sealTerrain, type BakedMap, type BakedProp, type PropKind, type Terrain } from './terrain';
import type { WorldSetup } from './types';
import { DEG, type Vec } from './vec';

const SIZE = HIGHWAY.size;
const ROAD = HIGHWAY.road;
const STRETCH = HIGHWAY.stretch;
const BEND = ROAD.bend;

const STRETCH_SALT = 0x68777374;
const CHUNK_SALT = 0x6877636b;
const LINE_SALT = 0x68776c6e;
const STREAM_PARTS = { scenes: 2, director: 3, stock: 4, bends: 5, sides: 6, trucks: 7, length: 8 } as const;
export type StretchPart = keyof typeof STREAM_PARTS;

export type RoadPos = { n: number; u: number };

export function stretchStream(seed: number, j: number, part: StretchPart): Rng {
  return { rngState: Math.floor(hashRandom(seed, STRETCH_SALT, j, STREAM_PARTS[part]) * 0x100000000) | 0 };
}

export function chunkStream(seed: number, c: number): Rng {
  return { rngState: Math.floor(hashRandom(seed, CHUNK_SALT, c) * 0x100000000) | 0 };
}

function drawLength(seed: number, j: number): number {
  return randInt(stretchStream(seed, j, 'length'), STRETCH.min, STRETCH.max);
}

export function stretchLength(seed: number, j: number): number {
  if (!Number.isInteger(j) || j < 1) throw new Error(`Stretch ${j} has no length`);
  return milestoneAt(seed, j) - milestoneAt(seed, j - 1);
}

const MILESTONES = new Map<number, number[]>();

function milestoneList(seed: number): number[] {
  let list = MILESTONES.get(seed);
  if (!list) {
    list = [HIGHWAY.milestoneInset];
    MILESTONES.set(seed, list);
  }
  return list;
}

export function milestoneAt(seed: number, j: number): number {
  if (!Number.isInteger(j) || j < 0) throw new Error(`Milestone ${j} is not a whole number from 0`);
  const list = milestoneList(seed);
  while (list.length <= j) list.push(list[list.length - 1] + drawLength(seed, list.length));
  return list[j];
}

export function stretchOf(seed: number, n: number): number {
  if (!Number.isFinite(n)) throw new Error(`Road position ${n} is not a number`);
  if (n < HIGHWAY.milestoneInset) return 0;
  const list = milestoneList(seed);
  while (list[list.length - 1] <= n) milestoneAt(seed, list.length);
  let low = 1;
  let high = list.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid] > n) high = mid;
    else low = mid + 1;
  }
  return low;
}

export function nearestMilestone(seed: number, n: number): number {
  const j = stretchOf(seed, n);
  if (j === 0) return 0;
  return n - milestoneAt(seed, j - 1) < milestoneAt(seed, j) - n ? j - 1 : j;
}

export function windowOrigin(seed: number, window: number): number {
  return milestoneAt(seed, window) - HIGHWAY.milestoneInset;
}

export function windowShift(seed: number, window: number): Vec {
  return { x: 0, y: stretchLength(seed, window + 1) };
}

export function roadVector(dn: number, du: number): Vec {
  return { x: du, y: -dn };
}

export function toRoad(seed: number, window: number, p: Vec): RoadPos {
  return { n: SIZE + windowOrigin(seed, window) - p.y, u: p.x - SIZE / 2 };
}

export function fromRoad(seed: number, window: number, n: number, u: number): Vec {
  const step = roadVector(n - SIZE - windowOrigin(seed, window), u);
  return { x: SIZE / 2 + step.x, y: step.y };
}

export function windowSpan(seed: number, window: number): { from: number; to: number } {
  const from = windowOrigin(seed, window);
  return { from, to: from + SIZE };
}

export function windowMilestones(seed: number, window: number): number[] {
  const { to } = windowSpan(seed, window);
  const milestones = [window];
  while (milestoneAt(seed, milestones[milestones.length - 1]) <= to) milestones.push(milestones[milestones.length - 1] + 1);
  return milestones;
}

export function highwayHash(seed: number, window: number): string {
  return `highway:${HIGHWAY.version}:${seed}:${window}`;
}

function smooth01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

function noise1(t: number, seed: number): number {
  const i = Math.floor(t);
  const a = hashRandom(seed, i);
  return a + (hashRandom(seed, i + 1) - a) * smooth01(t - i);
}

function noise2(x: number, y: number, seed: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = smooth01(x - i);
  const fy = smooth01(y - j);
  const a = hashRandom(seed, i, j);
  const b = hashRandom(seed, i + 1, j);
  const c = hashRandom(seed, i, j + 1);
  const d = hashRandom(seed, i + 1, j + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

const BENDS = new Map<string, number[]>();

export function bendPlan(seed: number, j: number): number[] {
  const key = `${seed}:${j}`;
  let plan = BENDS.get(key);
  if (!plan) {
    plan = drawBend(seed, j);
    BENDS.set(key, plan);
  }
  return plan;
}

export function bendCells(length: number): number {
  return Math.floor((length - 2 * BEND.ends) / BEND.cell);
}

function bendCell(length: number): number {
  return (length - 2 * BEND.ends) / bendCells(length);
}

function drawBend(seed: number, j: number): number[] {
  const rng = stretchStream(seed, j, 'bends');
  const straight = j < 1 || nextRandom(rng) < BEND.straightChance;
  const side = sideOf(rng);
  const length = j < 1 ? STRETCH.max : stretchLength(seed, j);
  const cells = bendCells(length);
  const shift = (i: number) => randRange(rng, BEND.shift[0], BEND.shift[1]) * side * (i % 2 === 1 ? 1 : -1);
  const plan = Array.from({ length: cells + 1 }, (_, i) => (straight || i === 0 || i === cells ? 0 : shift(i)));
  const steepest = Math.max(...plan.slice(1).map((w, i) => (Math.abs(w - plan[i]) * Math.PI) / (2 * bendCell(length))));
  if (Math.atan(steepest) > BEND.maxHeading * DEG) throw new Error(`Stretch ${j} of seed ${seed} bends ${(Math.atan(steepest) / DEG).toFixed(1)} degrees off north, past ${BEND.maxHeading}`);
  return plan;
}

export function centerU(seed: number, n: number): number {
  const j = stretchOf(seed, n);
  if (j < 1) return 0;
  const along = n - milestoneAt(seed, j - 1) - BEND.ends;
  const length = stretchLength(seed, j);
  const cell = bendCell(length);
  const i = Math.floor(along / cell);
  if (along <= 0 || i >= bendCells(length)) return 0;
  const plan = bendPlan(seed, j);
  const ramp = (1 - Math.cos((Math.PI * (along - i * cell)) / cell)) / 2;
  return plan[i] + (plan[i + 1] - plan[i]) * ramp;
}

function centerSlope(seed: number, n: number): number {
  return centerU(seed, n + 0.5) - centerU(seed, n - 0.5);
}

export function roadHeight(seed: number, n: number): number {
  const p = ROAD.profile;
  return p.amplitude * (2 * noise1(n / p.wavelength, seed + p.seedOffset) - 1);
}

export function roadHeading(seed: number, n: number): number {
  const ahead = roadVector(1, centerSlope(seed, n));
  return Math.atan2(ahead.y, ahead.x);
}

export function roadAt(seed: number, n: number, offset: number): RoadPos {
  const slope = centerSlope(seed, n);
  const length = Math.hypot(1, slope);
  return { n: n - (offset * slope) / length, u: centerU(seed, n) + offset / length };
}

export function roadPoint(seed: number, window: number, n: number, offset: number): Vec {
  const at = roadAt(seed, n, offset);
  return fromRoad(seed, window, at.n, at.u);
}

const FOOT_STEPS = 3;

function roadFoot(seed: number, at: RoadPos): { n: number; across: number } {
  let n = at.n;
  for (let step = 0; step < FOOT_STEPS; step++) {
    const slope = centerSlope(seed, n);
    n += (at.n - n + (at.u - centerU(seed, n)) * slope) / (1 + slope * slope);
  }
  const slope = centerSlope(seed, n);
  return { n, across: (at.u - centerU(seed, n) - (at.n - n) * slope) / Math.hypot(1, slope) };
}

export function acrossOf(seed: number, at: RoadPos): number {
  return roadFoot(seed, at).across;
}

export function alongOf(seed: number, at: RoadPos): number {
  return roadFoot(seed, at).n;
}

export type OutpostSite = { milestone: number; n: number; center: RoadPos; heading: number };
export type GateSide = 'south' | 'north';
export type GateSpot = { center: Vec; out: Vec; along: Vec; width: number };

const SITES = new Map<string, OutpostSite>();
const FORTS = new Map<string, SiteLocationDef>();
const GATE_SPOTS = new Map<string, Record<GateSide, GateSpot>>();
const POST = CHAOS_HIGHWAY.outpost;
const GATE_REACH = 0.5;

export function outpostId(milestone: number): string {
  return `outpost-${milestone}`;
}

export function isOutpostSite(id: string): boolean {
  return /^outpost-(0|[1-9]\d*)$/.test(id);
}

export function outpostSite(seed: number, j: number): OutpostSite {
  if (!Number.isInteger(j) || j < 0) throw new Error(`Milestone ${j} has no outpost`);
  const key = `${seed}:${j}`;
  let site = SITES.get(key);
  if (!site) {
    const n = milestoneAt(seed, j);
    site = { milestone: j, n, center: roadAt(seed, n, 0), heading: roadHeading(seed, n) };
    SITES.set(key, site);
  }
  return site;
}

function yardHalf(): number {
  return (POST.radius - FORTRESS.inset) * Math.SQRT1_2;
}

export function outpostFort(seed: number, window: number, j: number): SiteLocationDef {
  const key = `${seed}:${window}:${j}`;
  let fort = FORTS.get(key);
  if (!fort) {
    const site = outpostSite(seed, j);
    const pos = fromRoad(seed, window, site.center.n, site.center.u);
    const ahead = { x: Math.cos(site.heading), y: Math.sin(site.heading) };
    const reach = yardHalf() + GATE_REACH;
    const gates = [-1, 1].map((side) => ({ x: pos.x + ahead.x * reach * side, y: pos.y + ahead.y * reach * side }));
    fort = { id: outpostId(j), kind: 'convoy', pos, radius: POST.radius, look: POST.look, turn: site.heading / DEG - 45, gates };
    FORTS.set(key, fort);
  }
  return fort;
}

export function outpostGateSpots(seed: number, window: number, j: number): Record<GateSide, GateSpot> {
  const key = `${seed}:${window}:${j}`;
  let spots = GATE_SPOTS.get(key);
  if (!spots) {
    const { pos } = outpostFort(seed, window, j);
    const { heading } = outpostSite(seed, j);
    const ahead = { x: Math.cos(heading), y: Math.sin(heading) };
    const spot = (side: 1 | -1): GateSpot => ({
      center: { x: pos.x + ahead.x * yardHalf() * side, y: pos.y + ahead.y * yardHalf() * side },
      out: { x: ahead.x * side, y: ahead.y * side },
      along: { x: -ahead.y, y: ahead.x },
      width: FORTRESS_STYLES.outpost.gate.width,
    });
    spots = { south: spot(-1), north: spot(1) };
    GATE_SPOTS.set(key, spots);
  }
  return spots;
}

export function outpostYardHalf(): number {
  return yardHalf();
}

function windowForts(seed: number, window: number): SiteLocationDef[] {
  return [window, window + 1].map((j) => outpostFort(seed, window, j));
}

type FortReach = { n: number };

function fortReach(seed: number, j: number): FortReach | null {
  return j < 0 ? null : { n: outpostSite(seed, j).n };
}

function onFortConcrete(fort: FortReach | null, at: RoadPos, centerOfRoad: number): boolean {
  if (!fort) return false;
  const half = yardHalf() + FORTRESS.wallDepth / 2;
  return Math.abs(at.n - fort.n) <= half && Math.abs(at.u - centerOfRoad) <= half;
}


function relief(seed: number, at: RoadPos): number {
  const { amplitude, octaves } = HIGHWAY.relief;
  let sum = 0;
  let total = 0;
  for (const o of octaves) {
    sum += noise2(at.u * o.freq, at.n * o.freq, seed + o.seedOffset) * o.amp;
    total += o.amp;
  }
  return amplitude * ((sum / total) * 2 - 1);
}

export function ridgeRise(d: number): number {
  return ROAD.ridge.rise * smooth01((d - ROAD.badlands) / ROAD.ridge.run);
}

function cornerHeight(seed: number, at: RoadPos, line: LineSample, craters: readonly Crater[]): number {
  const d = Math.abs(at.u - line.c) / line.len;
  const lift = smooth01((d - ROAD.flatTo) / ROAD.blend) * relief(seed, at);
  return line.h + lift + ridgeRise(d) - craterDip(craters, at);
}

function bandOf(bands: GroundBand[], v: number): TerrainTypeId {
  const band = bands.find((b) => v < b.below);
  if (!band) throw new Error(`Ground noise ${v} falls in no band`);
  return band.type;
}

function tileType(seed: number, at: RoadPos, d: number, concrete: boolean, craters: readonly Crater[]): TerrainTypeId {
  if (craterDip(craters, at) > 0) return 'gravel';
  if (d <= ROAD.asphalt) return 'asphalt';
  if (concrete) return 'concrete';
  const g = HIGHWAY.ground;
  if (d > ROAD.badlands) return g.ridge;
  const v = noise2(at.u * g.scale, at.n * g.scale, seed + g.seedOffset);
  return bandOf(d <= ROAD.verge ? g.verge : g.badlands, v);
}

type LineSample = { n: number; c: number; len: number; h: number; fort: FortReach | null };

function lineSamples(seed: number, window: number): LineSample[] {
  const forts = new Map<number, FortReach | null>();
  return Array.from({ length: 2 * SIZE + 1 }, (_, half) => {
    const n = toRoad(seed, window, { x: 0, y: half / 2 }).n;
    const j = nearestMilestone(seed, n);
    if (!forts.has(j)) forts.set(j, fortReach(seed, j));
    return { n, c: centerU(seed, n), len: Math.hypot(1, centerSlope(seed, n)), h: roadHeight(seed, n), fort: forts.get(j) ?? null };
  });
}

function landOf(seed: number, window: number): Pick<Terrain, 'heights' | 'types'> {
  const row = SIZE + 1;
  const heights = new Array<number>(row * row);
  const types = new Array<TerrainTypeId>(SIZE * SIZE);
  const craters = windowCraters(seed, window);
  const lines = lineSamples(seed, window);
  for (let y = 0; y <= SIZE; y++) {
    const line = lines[2 * y];
    for (let x = 0; x <= SIZE; x++) {
      const at = { n: line.n, u: x - SIZE / 2 };
      heights[y * row + x] = cornerHeight(seed, at, line, craters);
    }
  }
  for (let y = 0; y < SIZE; y++) {
    const line = lines[2 * y + 1];
    for (let x = 0; x < SIZE; x++) {
      const at = { n: line.n, u: x + 0.5 - SIZE / 2 };
      types[y * SIZE + x] = tileType(seed, at, Math.abs(at.u - line.c) / line.len, onFortConcrete(line.fort, at, line.c), craters);
    }
  }
  return { heights, types };
}

export type RoadPiece = { kind: PropKind; at: RoadPos; r: number; yaw: number; group: number; step: number; hulk?: string };

export function roadPiece(kind: PropKind, at: RoadPos, r: number, yaw: number): RoadPiece {
  return { kind, at, r, yaw, group: 0, step: 0 };
}

function chunkN(rng: Rng, c: number): number {
  return randRange(rng, c * HIGHWAY.chunk + HIGHWAY.chunkEdge, (c + 1) * HIGHWAY.chunk - HIGHWAY.chunkEdge);
}

function sideOf(rng: Rng): 1 | -1 {
  return nextRandom(rng) < 0.5 ? -1 : 1;
}

function clearOfMilestones(seed: number, at: RoadPos, r: number): boolean {
  const clear = HIGHWAY.milestoneClear;
  const along = at.n - milestoneAt(seed, nearestMilestone(seed, at.n));
  const near = along > -clear.south - r && along < clear.north + r;
  return !near || Math.abs(acrossOf(seed, at)) >= clear.across + r;
}

function apart(out: RoadPiece[], p: RoadPiece): boolean {
  return out.every((o) => Math.hypot(o.at.n - p.at.n, o.at.u - p.at.u) >= o.r + p.r + HIGHWAY.propGap);
}

function bandPiece(rng: Rng, seed: number, c: number, rule: BandRule): RoadPiece {
  const n = chunkN(rng, c);
  const r = randRange(rng, ...rule.r);
  const offset = sideOf(rng) * randRange(rng, rule.across[0] + r, rule.across[1]);
  return roadPiece(rule.kind, roadAt(seed, n, offset), r, randRange(rng, 0, Math.PI * 2));
}

function billboard(rng: Rng, seed: number, c: number): RoadPiece | null {
  const b = HIGHWAY.billboard;
  const n = chunkN(rng, c);
  const side = sideOf(rng);
  const at = roadAt(seed, n, side * randRange(rng, ...b.across));
  const lucky = nextRandom(rng) < b.chance;
  return lucky ? roadPiece('billboard', at, b.r, roadHeading(seed, n) + (side > 0 ? Math.PI / 2 : -Math.PI / 2)) : null;
}

function ditchedCar(rng: Rng, seed: number, c: number): RoadPiece | null {
  const d = HIGHWAY.ditched;
  const n = chunkN(rng, c);
  const kind = d.kinds[randInt(rng, 0, d.kinds.length - 1)];
  const r = randRange(rng, ...d.r);
  const at = roadAt(seed, n, sideOf(rng) * randRange(rng, ...d.across));
  const yaw = roadHeading(seed, n) + (randRange(rng, -d.yaw, d.yaw) * Math.PI) / 180;
  return nextRandom(rng) < d.chance ? roadPiece(kind, at, r, yaw) : null;
}

export type Keep = (p: RoadPiece) => boolean;

function sceneryChunk(seed: number, c: number, keep: Keep): RoadPiece[] {
  const rng = chunkStream(seed, c);
  const out: RoadPiece[] = [];
  const place = (p: RoadPiece | null) => {
    if (p && clearOfMilestones(seed, p.at, p.r) && keep(p) && apart(out, p)) out.push({ ...p, group: c, step: out.length });
  };
  for (const rule of HIGHWAY.badlands) {
    const count = randInt(rng, ...rule.count);
    for (let i = 0; i < count; i++) place(bandPiece(rng, seed, c, rule));
  }
  place(billboard(rng, seed, c));
  place(ditchedCar(rng, seed, c));
  return out;
}

export function powerLineSide(seed: number, j: number): 1 | -1 {
  return hashRandom(seed, LINE_SALT, j) < 0.5 ? -1 : 1;
}

function powerLine(seed: number, from: number, to: number, keep: Keep): RoadPiece[] {
  const line = HIGHWAY.powerLine;
  const out: RoadPiece[] = [];
  for (let i = Math.ceil(from / line.spacing); i * line.spacing <= to; i++) {
    const n = i * line.spacing;
    const side = powerLineSide(seed, stretchOf(seed, n));
    const pole = { ...roadPiece('pole', roadAt(seed, n, side * line.across), line.r, roadHeading(seed, n)), group: i, step: side > 0 ? 1 : 0 };
    if (clearOfMilestones(seed, pole.at, pole.r) && keep(pole)) out.push(pole);
  }
  return out;
}

export function sceneryPieces(seed: number, from: number, to: number, keep: Keep): RoadPiece[] {
  const out = powerLine(seed, from, to, keep);
  for (let c = Math.floor(from / HIGHWAY.chunk); c <= Math.ceil(to / HIGHWAY.chunk); c++) out.push(...sceneryChunk(seed, c, keep));
  return out;
}

function clearOfScenes(seed: number): Keep {
  const clear = HIGHWAY.sceneClear;
  return (p) => Math.abs(acrossOf(seed, p.at)) - p.r >= clear.across || sceneAt(seed, p.at.n, clear.along + p.r) === null;
}

const SCENERY_ACROSS = Math.max(HIGHWAY.powerLine.across, HIGHWAY.billboard.across[1], HIGHWAY.ditched.across[1], ...HIGHWAY.badlands.map((rule) => rule.across[1]));
const SCENERY_LEAN = Math.ceil(SCENERY_ACROSS * Math.sin(BEND.maxHeading * DEG));

function windowPieces(seed: number, window: number): RoadPiece[] {
  const span = windowSpan(seed, window);
  const scenes = windowStretches(seed, window).flatMap((j) => stretchLayout(seed, j).scenes.flatMap(scenePieces));
  const scenery = sceneryPieces(seed, span.from - SCENERY_LEAN, span.to + SCENERY_LEAN, clearOfScenes(seed));
  return [...scenery, ...scenes, ...closurePieces(seed, window)];
}

function shutGates(seed: number, window: number): BakedProp[] {
  const closed: { j: number; side: GateSide }[] = [{ j: window + 1, side: 'north' }, ...(window >= 1 ? [{ j: window, side: 'south' as const }] : [])];
  return closed.map(({ j, side }) => {
    const spot = outpostGateSpots(seed, window, j)[side];
    return { kind: 'fortOutpostShut', pos: spot.center, r: spot.width / 2, yaw: Math.atan2(spot.out.y, spot.out.x), group: 0, step: 0 };
  });
}

function bakedProps(seed: number, window: number): BakedProp[] {
  const pieces = windowPieces(seed, window).map((p): BakedProp => ({ kind: p.kind, pos: fromRoad(seed, window, p.at.n, p.at.u), r: p.r, yaw: p.yaw, group: p.group, step: p.step, ...(p.hulk ? { hulk: p.hulk } : {}) }));
  const forts = windowMilestones(seed, window).map((j) => outpostFort(seed, window, j)).flatMap(fortressProps);
  return [...pieces, ...forts, ...shutGates(seed, window)].filter((p) => p.pos.x >= p.r && p.pos.x <= SIZE - p.r && p.pos.y >= p.r && p.pos.y <= SIZE - p.r);
}

export function highwayMap(seed: number, window: number): BakedMap {
  if (!Number.isInteger(window) || window < 0) throw new Error(`Highway window ${window} is not a whole number from 0`);
  const land = landOf(seed, window);
  const terrain = sealTerrain({ size: SIZE, ...land, atlas: Object.freeze({ kind: 'highway', seed, window }) });
  return { hash: highwayHash(seed, window), seed, terrain, props: bakedProps(seed, window) };
}

export function newMapFor(setup: WorldSetup, seed: number, icarus: BakedMap): BakedMap {
  return mapAt(setup, seed, 0, icarus);
}

export function mapAt(setup: WorldSetup, seed: number, window: number, icarus: BakedMap): BakedMap {
  return modeMap(setup.mode) === 'highway' ? highwayMap(seed, window) : icarus;
}

export function highwayLine(seed: number, window: number): Vec[] {
  const span = windowSpan(seed, window);
  const points: Vec[] = [];
  for (let n = span.from; n <= span.to; n += ROAD.sample) points.push(fromRoad(seed, window, n, centerU(seed, n)));
  return points;
}

export function highwayAtlas(seed: number, window: number): Atlas {
  const line = highwayLine(seed, window);
  const roads: AtlasRoad[] = [{ points: line, kind: 'highway', width: roadClassWidth('highway'), lanes: ROAD_CLASSES.highway.lanes }];
  return {
    roads,
    roadIndex: new RoadIndex([{ points: line, half: roadClassHalf('highway') }], INDEX_CELL),
    towns: [],
    locations: windowForts(seed, window),
    decks: decksOf({ kind: 'highway', seed, window }),
    hazards: [],
    oldSpots: false,
    landforms: false,
    origin: { x: 0, y: -windowOrigin(seed, window) },
  };
}
