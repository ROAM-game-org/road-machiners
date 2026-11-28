import { FORTRESS } from '../data/fortress';
import { FORT_MODELS, type FortModel } from './fortress';
import { PHYSICS } from '../data/physics';
import SHAPES from '../data/prop-shapes.json';
import { REGION } from '../data/region';
import { roadClassHalf } from '../data/roads';
import { BREAKABLE, CAR_WRECK_SINK, DEAD_TREE_LOOK } from '../data/rules';
import { STORY_WRECKS } from '../data/salvage';
import { groundAt, heightAt, PROP_KINDS, type BakedMap, type BakedProp, type PropKind, type Terrain } from './terrain';
import { siteGap } from './sites';
import { CAR_WRECK_LOOKS, ROCK_LOOKS, TERRAIN } from '../data/terrain';
import { hashId, randInt, randRange } from './rng';
import { hulkBoxes, type HulkBox } from './body';
import { chassisDef } from '../data/chassis';
import { boxCorners, underDeck } from './bridge';
import { atlasOf, atlasSites, type Atlas } from './atlas';
import { modeRules } from './settings';
import type { LandmarkLook, Obstacle, World } from './types';
import { dist, segmentDist, type Vec } from './vec';

const O = REGION.obstacles;
export function generateObstacles(world: World, map: BakedMap, fixed: Obstacle[]): Obstacle[] {
  const atlas = atlasOf(map.terrain);
  const baked = mapObstacles(map);
  const out = [...baked];
  for (const o of fixed) {
    if (overlapsAny(baked, o.pos, o.r) || !clearOfSites(atlas, o.pos, o.r) || !clearOfDecks(atlas, o.pos, o.r))
      throw new Error(`Obstacle ${o.id} at ${o.pos.x.toFixed(1)}, ${o.pos.y.toFixed(1)} overlaps a prop, a site or a deck`);
    out.push(o);
  }
  placeModeWrecks(world, out);
  return out;
}

function placeModeWrecks(world: World, out: Obstacle[]): void {
  const rules = modeRules(world);
  if (rules.roadWrecks) placeRoadWrecks(world, out);
  if (rules.looting) out.push(...STORY_WRECKS.map((w): Obstacle => ({ id: w.id, pos: { ...w.pos }, r: w.r, kind: 'wreck', hulk: { chassisId: w.chassisId, yaw: w.yaw } })));
}

export function mapObstacles(map: BakedMap): Obstacle[] {
  const out = map.props.map((p, k) => propObstacle(p, k));
  const ids = new Set<string>();
  for (const o of out) {
    if (ids.has(o.id)) throw new Error(`Baked prop id ${o.id} is not unique`);
    ids.add(o.id);
  }
  return out;
}

export function propObstacle(p: BakedProp, k: number): Obstacle {
  if (p.hulk !== undefined) return hulkObstacle(p, k, p.hulk);
  if (p.kind === 'rock') return { id: `rock${k}`, pos: { ...p.pos }, r: p.r, kind: 'rock' };
  const id = p.kind === 'pole' ? `${p.kind}-${p.group}-${p.step}` : `${p.kind}-${k}`;
  return { id, pos: { ...p.pos }, r: p.r, kind: 'landmark', look: p.kind, yaw: p.yaw };
}

function hulkObstacle(p: BakedProp, k: number, chassisId: string): Obstacle {
  chassisDef(chassisId);
  return { id: `hulk-${k}`, pos: { ...p.pos }, r: p.r, kind: 'wreck', hulk: { chassisId, yaw: p.yaw } };
}

let bakedId: RegExp | null = null;

export function isBakedObstacle(o: Obstacle): boolean {
  bakedId ??= new RegExp(`^(rock\\d+|hulk-\\d+|pole-\\d+-\\d+|(${PROP_KINDS.filter((k) => k !== 'rock' && k !== 'pole').join('|')})-\\d+)$`);
  return bakedId.test(o.id);
}

function placeRoadWrecks(world: World, out: Obstacle[]): void {
  for (let placed = 0; placed < O.roadWrecks; placed++) {
    const spot = findRoadWreckSpot(world, out, () => true);
    out.push({ id: `wreck${placed}`, ...spot, kind: 'wreck' });
  }
}

export function findRoadWreckSpot(world: World, obstacles: Obstacle[], allowed: (pos: Vec, r: number) => boolean): { pos: Vec; r: number } {
  for (let tries = 1; tries <= O.maxTries; tries++) {
    const roadIndex = randInt(world, 0, REGION.roads.length - 1);
    const road = REGION.roads[roadIndex];
    const seg = randInt(world, 0, road.length - 2);
    const t = randRange(world, 0.2, 0.8);
    const a = road[seg];
    const b = road[seg + 1];
    const side = (randInt(world, 0, 1) * 2 - 1) * randRange(world, O.roadWreckShoulder[0], O.roadWreckShoulder[1]) * roadClassHalf(REGION.roadKinds[roadIndex]);
    const len = dist(a, b);
    const pos = { x: a.x + (b.x - a.x) * t - ((b.y - a.y) / len) * side, y: a.y + (b.y - a.y) * t + ((b.x - a.x) / len) * side };
    const r = randRange(world, 0.55, 0.8);
    const atlas = atlasOf(world.terrain);
    if (clearOfSites(atlas, pos, r) && !overlapsAny(obstacles, pos, r) && clearOfDecks(atlas, pos, r) && allowed(pos, r)) return { pos, r };
  }
  throw new Error('Road wreck placement ran out of tries');
}

export function overlapsAny(out: Obstacle[], pos: Vec, r: number): boolean {
  return out.some((o) => o.kind !== 'site' && dist(pos, o.pos) < o.r + r + O.gap);
}

export function isDriveObstacle(o: Obstacle): boolean {
  return o.kind !== 'building' && o.kind !== 'water' && !o.id.startsWith('cw-');
}

export function isBreakable(o: Obstacle): boolean {
  return o.kind === 'landmark' && BREAKABLE.kinds.includes(o.look);
}

export function onDeck(atlas: Atlas, pos: Vec, r: number): boolean {
  return atlas.decks.decks.some((deck) => segmentDist(pos, deck.from, deck.to) < deck.width / 2 + r);
}

export function clearOfDecks(atlas: Atlas, pos: Vec, r: number): boolean {
  return !onDeck(atlas, pos, r) && (!atlas.landforms || TERRAIN.features.mounds.every((m) => dist(pos, m.center) >= m.radius + m.bank + r));
}

export function clearOfSites(atlas: Atlas, pos: Vec, r: number): boolean {
  return atlasSites(atlas).every((s) => siteGap(s, pos) > O.siteClearance + r);
}

export type PropScale = { x: number; y: number; z: number };
export type PropPose =
  | { model: PropModel; pos: Vec; yaw: number; scale: PropScale }
  | { model: 'hulk'; chassisId: string; pos: Vec; yaw: number; scale: PropScale; bend?: number };
export type ShapeBox = { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number };

type FortLook = Exclude<Extract<PropKind, `fort${string}`>, 'fortOutpostShut'>;
type Landmark = Extract<Obstacle, { kind: 'landmark' }>;
type RockModel = (typeof ROCK_LOOKS)[number]['model'];
export type CarWreckModel = (typeof CAR_WRECK_LOOKS)[number]['model'];
type PropModel = RockModel | CarWreckModel | 'road_sign' | 'route_sign' | 'barrel' | 'wreck' | 'building' | 'crag' | 'ruin_house' | 'silo' | 'water_tower' | 'gas_station' | 'bridge_broken' | 'power_pole' | 'billboard' | 'tank_hulk' | 'shack' | 'fence' | 'junk' | 'hull_chunk' | 'crates' | 'reactor' | 'dead_tree' | 'bunker' | 'sandbags' | 'farmhouse' | 'barn' | 'quonset' | 'guard_post' | 'army_truck' | 'barrier' | 'drums' | 'woodpile' | 'ship_wing' | 'ship_bow' | 'ship_cage' | 'ship_hub' | 'hull_shell' | 'hull_drum' | 'hull_shard' | 'hull_tower' | 'hull_gantry' | 'rim_rock' | 'escape_pod' | 'habitat_cylinder' | 'wing_shard' | 'power_cell' | 'tank_trap' | 'nose_rise' | 'nose_crag' | 'engine_nozzle' | 'engine_frame' | 'watchtower' | 'ruin_compound' | 'glass_spire' | 'scrap_wall' | 'hull_bay' | 'cargo_pod' | 'engine_section' | 'fort_outpost_shut' | 'boat_fishing' | 'boat_barge' | 'boat_skiff' | FortModel;

const M = PHYSICS.metersPerTile;
const TURN = Math.PI * 2;
const LANDMARK_MODELS: Record<Exclude<LandmarkLook, FortLook>, PropModel> = {
  crag: 'crag',
  ruin: 'ruin_house',
  house: 'building',
  silo: 'silo',
  waterTower: 'water_tower',
  gasStation: 'gas_station',
  bridgeSpan: 'bridge_broken',
  pole: 'power_pole',
  billboard: 'billboard',
  tank: 'tank_hulk',
  shack: 'shack',
  fence: 'fence',
  junk: 'junk',
  carWreck: 'wreck',
  hullChunk: 'hull_chunk',
  shipCache: 'cargo_pod',
  reactor: 'reactor',
  deadTree: 'dead_tree',
  armyCache: 'crates',
  bunker: 'bunker',
  sandbags: 'sandbags',
  tankTrap: 'tank_trap',
  farmhouse: 'farmhouse',
  barn: 'barn',
  armyTruck: 'army_truck',
  quonset: 'quonset',
  guardPost: 'guard_post',
  barrier: 'barrier',
  drums: 'drums',
  woodpile: 'woodpile',
  shipWing: 'ship_wing',
  hullCache: 'hull_bay',
  engineCache: 'engine_section',
  shipBow: 'ship_bow',
  shipCage: 'ship_cage',
  shipHub: 'ship_hub',
  hullShell: 'hull_shell',
  hullDrum: 'hull_drum',
  hullShard: 'hull_shard',
  hullTower: 'hull_tower',
  hullGantry: 'hull_gantry',
  rimRock: 'rim_rock',
  noseRise: 'nose_rise',
  noseCrag: 'nose_crag',
  engineNozzle: 'engine_nozzle',
  engineFrame: 'engine_frame',
  watchtower: 'watchtower',
  ruinCompound: 'ruin_compound',
  deadTruck: 'wreck',
  glassSpire: 'glass_spire',
  scrapWall: 'scrap_wall',
  escapePod: 'escape_pod',
  habitat: 'habitat_cylinder',
  wingShard: 'wing_shard',
  powerCell: 'power_cell',
  fortOutpostShut: 'fort_outpost_shut',
  roadSign: 'road_sign',
  routeSign: 'route_sign',
  barrel: 'barrel',
  fishingBoat: 'boat_fishing',
  riverBarge: 'boat_barge',
  skiff: 'boat_skiff',
};
const MODEL_RADIUS: Partial<Record<PropModel, number>> = {
  crag: 1,
  silo: 2.5,
  water_tower: 2,
  ruin_house: 4.8,
  gas_station: 7.2,
  bridge_broken: 6,
  wreck: 0.7 * M,
  wreck_sedan: 0.7 * M,
  wreck_compact: 0.7 * M,
  wreck_wagon: 0.7 * M,
  shack: 3.6,
  junk: 2.4,
  fence: 2,
  hull_chunk: 6,
  crates: 1.5,
  reactor: 8,
  farmhouse: 16,
  barn: 14.7,
  quonset: 12.9,
  bunker: 15.6,
  guard_post: 3.2,
  army_truck: 4.4,
  barrier: 2,
  drums: 1.75,
  woodpile: 2.6,
  ship_wing: 26.5,
  ship_bow: 66,
  ship_cage: 50,
  ship_hub: 24,
  hull_shell: 24,
  hull_drum: 20,
  hull_shard: 10,
  hull_tower: 6,
  hull_gantry: 22,
  rim_rock: 8,
  escape_pod: 2.4,
  hull_bay: 2.8,
  cargo_pod: 2.8,
  engine_section: 2.8,
  habitat_cylinder: 8,
  wing_shard: 7,
  power_cell: 1.6,
  tank_trap: 1,
  engine_nozzle: 13,
  engine_frame: 15,
  watchtower: 2.4,
  ruin_compound: 9.8,
  glass_spire: 5,
  scrap_wall: 3.8,
  road_sign: 1,
  route_sign: 2.2,
  barrel: 0.6,
  boat_fishing: 5.6,
  boat_barge: 7.6,
  boat_skiff: 2.8,
};
const WRECK_RADIUS = 0.7;
const BUILDING_FILL = 0.78;
const SHAPE_BOXES = new Map<string, readonly ShapeBox[]>(Object.entries(SHAPES).map(([name, shape]) => [name, shape.boxes]));

export function propPose(o: Obstacle): PropPose {
  const pos = { ...o.pos };
  if (o.kind === 'landmark') return landmarkPose(o);
  if (o.kind === 'rock') return { model: rockModel(o.id), pos, yaw: -hashId(o.id) * TURN, scale: even(o.r * M) };
  if (o.kind === 'wreck') return wreckPose(o, pos);
  if (o.kind === 'building') return { model: 'building', pos, yaw: hashId(o.id) * Math.PI, scale: buildingScale(o) };
  throw new Error(`Obstacle ${o.id} of kind ${o.kind} has no prop model`);
}

export function rockModel(id: string): RockModel {
  return weightedPick(ROCK_LOOKS, hashId(`${id}:shape`), 'ROCK_LOOKS');
}

function weightedPick<T>(looks: readonly { model: T; weight: number }[], pick: number, table: string): T {
  const total = looks.reduce((sum, look) => sum + look.weight, 0);
  if (!(total > 0)) throw new Error(`${table} weights must sum to more than zero`);
  let left = pick * total;
  for (const look of looks) {
    left -= look.weight;
    if (left < 0) return look.model;
  }
  return looks[looks.length - 1].model;
}

export function carWreckModel(id: string): CarWreckModel {
  return weightedPick(CAR_WRECK_LOOKS, hashId(`${id}:look`), 'CAR_WRECK_LOOKS');
}

function wreckPose(o: Exclude<Obstacle, Landmark>, pos: Vec): PropPose {
  if (o.hulk) return { model: 'hulk', chassisId: o.hulk.chassisId, pos, yaw: o.hulk.yaw, scale: even(1), ...(o.hulk.bend === undefined ? {} : { bend: o.hulk.bend }) };
  return { model: carWreckModel(o.id), pos, yaw: hashId(o.id) * TURN, scale: even(o.r / WRECK_RADIUS) };
}

export type RampModel = { pitch: number; length: number; width: number; thickness: number; centerHeight: number };

export const RAMP_MODELS: Record<string, RampModel> = {
  wing_shard: { pitch: (17 * Math.PI) / 180, length: 13.5, width: 6, thickness: 0.4, centerHeight: 2.6 },
};

export type RampSpan = { toe: { x: number; z: number }; tip: { x: number; z: number }; slope: number; half: number; underside: number; closedTo: number };

export function rampSpan(model: RampModel, scale: number): RampSpan {
  const { pitch } = model;
  const slope = Math.tan(pitch);
  const tip = {
    x: (model.length / 2) * Math.cos(pitch) * scale - (model.thickness / 2) * Math.sin(pitch) * scale,
    z: (model.centerHeight + (model.length / 2) * Math.sin(pitch) + (model.thickness / 2) * Math.cos(pitch)) * scale,
  };
  const toe = { x: tip.x - tip.z / slope, z: 0 };
  const underside = PHYSICS.bridge.deckThickness / Math.cos(pitch);
  const clearFrom = tip.x + (PHYSICS.truckClearance + underside - tip.z) / slope;
  return { toe, tip, slope, half: (model.width * scale) / 2, underside, closedTo: Math.min(tip.x, Math.max(toe.x, clearFrom)) };
}

const RAMP_SKIRT_PIECES = 4;

function rampBoxes(model: RampModel): readonly ShapeBox[] {
  const { toe, tip, slope, half } = rampSpan(model, 1);
  const rail = PHYSICS.bridge.railThickness;
  const pieces = Array.from({ length: RAMP_SKIRT_PIECES }, (_, k) => {
    const x0 = toe.x + ((tip.x - toe.x) * k) / RAMP_SKIRT_PIECES;
    const x1 = toe.x + ((tip.x - toe.x) * (k + 1)) / RAMP_SKIRT_PIECES;
    const z1 = tip.z + (x1 - tip.x) * slope;
    return [{ x0, x1, y0: -half - rail, y1: -half, z0: 0, z1 }, { x0, x1, y0: half, y1: half + rail, z0: 0, z1 }];
  });
  return [...pieces.flat(), { x0: tip.x - rail, x1: tip.x, y0: -half, y1: half, z0: 0, z1: tip.z }];
}

const RAMP_SHAPES = new Map<string, readonly ShapeBox[]>(Object.entries(RAMP_MODELS).map(([name, model]) => [name, rampBoxes(model)]));

export function propShape(model: string): readonly ShapeBox[] {
  const boxes = RAMP_SHAPES.get(model) ?? SHAPE_BOXES.get(model);
  if (boxes === undefined) throw new Error(`Prop model ${model} has no shape in prop-shapes.json. Run npm run models:shapes.`);
  return boxes;
}

function landmarkModel(look: LandmarkLook): PropModel {
  const model = FORT_MODELS.get(look)?.model ?? LANDMARK_MODELS[look as Exclude<LandmarkLook, FortLook>];
  if (model === undefined) throw new Error(`Landmark look ${look} has no model`);
  return model;
}

function landmarkPose(o: Landmark): PropPose {
  return o.look === 'deadTree' ? deadTreePose(o) : plainLandmarkPose(o);
}

function plainLandmarkPose(o: Landmark): PropPose {
  const model = o.look === 'carWreck' ? carWreckModel(o.id) : landmarkModel(o.look);
  const pos = { ...o.pos };
  if (FORT_MODELS.get(o.look)?.piece === 'wall') return { model, pos, yaw: o.yaw, scale: { x: o.r / FORTRESS.wallLength * 2, y: 1, z: 1 } };
  const yaw = landmarkYaw(o);
  if (model === 'building') return { model, pos, yaw, scale: buildingScale(o) };
  const radius = MODEL_RADIUS[model];
  return { model, pos, yaw, scale: even(radius === undefined ? 1 : (o.r * M) / radius) };
}

function landmarkYaw(o: Landmark): number {
  return o.look === 'pole' ? o.yaw + Math.PI / 2 : o.yaw;
}

function deadTreePose(o: Landmark): PropPose {
  const { widths, heights, turns } = DEAD_TREE_LOOK;
  const width = pickOf(widths, `${o.id}:width`);
  const turn = Math.floor(hashId(`${o.id}:turn`) * turns);
  return { model: landmarkModel(o.look), pos: { ...o.pos }, yaw: (turn / turns) * TURN, scale: { x: width, y: width, z: pickOf(heights, `${o.id}:height`) } };
}

export function deadTreeTone(id: string): number {
  return pickOf(DEAD_TREE_LOOK.tones, `${id}:tone`);
}

function pickOf(steps: readonly number[], key: string): number {
  return steps[Math.floor(hashId(key) * steps.length)];
}

function buildingScale(o: Obstacle): PropScale {
  const size = o.r * BUILDING_FILL * 2 * M;
  return { x: size, y: size, z: (16 + hashId(o.id) * 20) * (M / 45) };
}

function even(s: number): PropScale {
  return { x: s, y: s, z: s };
}


export type PosedBox = { center: Vec; axis: Vec; half: Vec; z0: number; z1: number };
type PosedShape = { key: string; reach: number; boxes: readonly PosedBox[] };

const LOCAL_SHAPES = new Map<string, PosedShape>();
const POSED_BY_KEY = new Map<string, PosedShape>();
const POSED_SHAPES = new WeakMap<Obstacle, PosedShape>();

export function propBoxes(o: Obstacle): readonly PosedBox[] {
  return posedShape(o).boxes;
}

const FORT_SEATS = new WeakMap<Terrain, WeakMap<readonly PosedBox[], number>>();

function isFortPiece(o: Obstacle): boolean {
  return o.kind === 'landmark' && (FORT_MODELS.has(o.look) || o.look === 'fortOutpostShut');
}

function fortSeat(t: Terrain, o: Obstacle): number {
  const boxes = propBoxes(o);
  let bySeat = FORT_SEATS.get(t);
  if (!bySeat) {
    bySeat = new WeakMap();
    FORT_SEATS.set(t, bySeat);
  }
  let seat = bySeat.get(boxes);
  if (seat === undefined) {
    const footings = boxes.filter((b) => b.z0 <= 0);
    if (footings.length === 0) throw new Error(`Fort piece ${o.id} has no box that reaches the ground`);
    const lowest = footings.map((b) => Math.min(...boxCorners(b).map((c) => groundAt(t, c.x, c.y))) - b.z0 / PHYSICS.metersPerTile);
    seat = Math.min(groundAt(t, o.pos.x, o.pos.y), ...lowest);
    bySeat.set(boxes, seat);
  }
  return seat;
}

function isLootlessWreck(t: Terrain, o: Obstacle): boolean {
  return t.atlas.kind === 'icarus' && o.kind === 'landmark' && o.look === 'carWreck';
}

const WRECK_SEATS = new WeakMap<Terrain, WeakMap<readonly PosedBox[], number>>();

function lootlessWreckSeat(t: Terrain, o: Obstacle): number {
  const boxes = propBoxes(o);
  let bySeat = WRECK_SEATS.get(t);
  if (!bySeat) {
    bySeat = new WeakMap();
    WRECK_SEATS.set(t, bySeat);
  }
  const known = bySeat.get(boxes);
  if (known !== undefined) return known;
  const seat = wreckSeatOn(t, o, boxes);
  bySeat.set(boxes, seat);
  return seat;
}

function wreckSeatOn(t: Terrain, o: Obstacle, boxes: readonly PosedBox[]): number {
  const height = Math.max(...boxes.map((b) => b.z1)) / PHYSICS.metersPerTile;
  const centre = groundAt(t, o.pos.x, o.pos.y);
  const lowest = Math.min(...boxes.filter((b) => b.z0 <= 0).flatMap((b) => boxCorners(b).map((c) => groundAt(t, c.x, c.y))));
  return Math.max(Math.min(centre, lowest), centre - height) - height * CAR_WRECK_SINK;
}

export function propBase(t: Terrain, o: Obstacle): number {
  if (o.kind === 'wreck') return heightAt(t, o.pos.x, o.pos.y);
  if (isFortPiece(o)) return fortSeat(t, o);
  return isLootlessWreck(t, o) ? lootlessWreckSeat(t, o) : groundAt(t, o.pos.x, o.pos.y);
}

const REACHABLE_BOXES = new WeakMap<Terrain, WeakMap<readonly PosedBox[], ReachableBoxes>>();
const BLOCKING_BOXES = new WeakMap<ReachableBoxes, readonly PosedBox[]>();
export type ReachableBoxes = { base: number; boxes: readonly PosedBox[] };

export function reachableBoxes(o: Obstacle, t: Terrain): ReachableBoxes {
  const all = propBoxes(o);
  let byBoxes = REACHABLE_BOXES.get(t);
  if (!byBoxes) {
    byBoxes = new WeakMap();
    REACHABLE_BOXES.set(t, byBoxes);
  }
  let found = byBoxes.get(all);
  if (!found) {
    const base = propBase(t, o);
    found = { base, boxes: all.filter((b) => !underDeck(b, base, t)) };
    byBoxes.set(all, found);
  }
  return found;
}

export function blockingBoxes(o: Obstacle, t: Terrain): readonly PosedBox[] {
  const reachable = reachableBoxes(o, t);
  let low = BLOCKING_BOXES.get(reachable);
  if (!low) {
    low = reachable.boxes.filter((b) => b.z0 < PHYSICS.truckClearance);
    BLOCKING_BOXES.set(reachable, low);
  }
  return low;
}

export function propReach(o: Obstacle): number {
  return posedShape(o).reach;
}

export function obstacleReach(o: Obstacle): number {
  return o.kind === 'site' || o.kind === 'water' ? o.r : propReach(o);
}

export function touchesObstacle(o: Obstacle, t: Terrain, pos: Vec, r: number, margin: number = 0): boolean {
  const reach = obstacleReach(o);
  if (dist(o.pos, pos) >= reach + r + margin) return false;
  if (o.kind === 'site' || o.kind === 'water') return true;
  return blockingBoxes(o, t).some((b) => boxDistance(b, pos) < r + margin);
}

export function propKey(o: Obstacle): string {
  return posedShape(o).key;
}

export function anyLookBoxes(o: Obstacle): readonly PosedBox[] {
  const pose = propPose(o);
  if (!CAR_WRECK_LOOKS.some((look) => look.model === pose.model)) return propBoxes(o);
  return CAR_WRECK_LOOKS.flatMap((look) => posedShapeOf({ ...pose, model: look.model }).boxes);
}

function posedShape(o: Obstacle): PosedShape {
  const own = POSED_SHAPES.get(o);
  if (own) return own;
  const shape = posedShapeOf(propPose(o));
  POSED_SHAPES.set(o, shape);
  return shape;
}

function posedShapeOf(pose: PropPose): PosedShape {
  const local = localShape(pose);
  const key = `${local.key}|${pose.pos.x},${pose.pos.y}`;
  let shape = POSED_BY_KEY.get(key);
  if (!shape) {
    shape = { key, reach: local.reach, boxes: local.boxes.map((b) => ({ ...b, center: { x: pose.pos.x + b.center.x, y: pose.pos.y + b.center.y } })) };
    POSED_BY_KEY.set(key, shape);
  }
  return shape;
}

function localShape(pose: PropPose): PosedShape {
  const { x: sx, y: sy, z: sz } = pose.scale;
  const model = pose.model === 'hulk' ? `hulk:${pose.chassisId}${pose.bend === undefined ? '' : `:${pose.bend}`}` : pose.model;
  const key = `${model}|${pose.yaw}|${sx}|${sy}|${sz}`;
  const hit = LOCAL_SHAPES.get(key);
  if (hit) return hit;
  const c = Math.cos(pose.yaw);
  const s = Math.sin(pose.yaw);
  let reach = 0;
  const boxes = poseBoxes(pose).map(({ box: b, x, y, turn }) => {
    const bx = (b.x0 + b.x1) / 2;
    const by = (b.y0 + b.y1) / 2;
    const mx = (x + bx * Math.cos(turn) - by * Math.sin(turn)) * sx;
    const my = (y + bx * Math.sin(turn) + by * Math.cos(turn)) * sy;
    const half = { x: ((b.x1 - b.x0) / 2) * (sx / M), y: ((b.y1 - b.y0) / 2) * (sy / M) };
    const far = turn === 0 ? Math.hypot(Math.abs(mx) / M + half.x, Math.abs(my) / M + half.y) : Math.hypot(mx, my) / M + Math.hypot(half.x, half.y);
    reach = Math.max(reach, far);
    const axis = turn === 0 ? { x: c, y: s } : { x: Math.cos(pose.yaw - turn), y: Math.sin(pose.yaw - turn) };
    return { center: { x: (mx * c + my * s) / M, y: (mx * s - my * c) / M }, axis, half, z0: b.z0 * sz, z1: b.z1 * sz };
  });
  const shape = { key, reach, boxes };
  LOCAL_SHAPES.set(key, shape);
  return shape;
}

function poseBoxes(pose: PropPose): readonly HulkBox[] {
  return pose.model === 'hulk' ? hulkBoxes(pose.chassisId, pose.bend) : propShape(pose.model).map((box) => ({ box, x: 0, y: 0, turn: 0 }));
}

const slab = { t0: 0, t1: 1 };

function narrowSlab(from: number, to: number, half: number): boolean {
  const d = to - from;
  if (d === 0) return !(Math.abs(from) > half);
  const ta = (-half - from) / d;
  const tb = (half - from) / d;
  slab.t0 = Math.max(slab.t0, Math.min(ta, tb));
  slab.t1 = Math.min(slab.t1, Math.max(ta, tb));
  return !(slab.t0 > slab.t1);
}

export function boxDistance(box: PosedBox, p: Vec): number {
  const dx = p.x - box.center.x;
  const dy = p.y - box.center.y;
  const qx = dx * box.axis.x + dy * box.axis.y;
  const qy = dy * box.axis.x - dx * box.axis.y;
  return Math.hypot(Math.max(0, Math.abs(qx) - box.half.x), Math.max(0, Math.abs(qy) - box.half.y));
}

export function segmentCrossesBox(box: PosedBox, a: Vec, b: Vec): boolean {
  return stretchCrossesBox(box, a, b, 0, 1);
}

export function stretchCrossesBox(box: PosedBox, a: Vec, b: Vec, t0: number, t1: number): boolean {
  const { center, axis, half } = box;
  const adx = a.x - center.x;
  const ady = a.y - center.y;
  const bdx = b.x - center.x;
  const bdy = b.y - center.y;
  slab.t0 = t0;
  slab.t1 = t1;
  if (!narrowSlab(adx * axis.x + ady * axis.y, bdx * axis.x + bdy * axis.y, half.x)) return false;
  if (!narrowSlab(ady * axis.x - adx * axis.y, bdy * axis.x - bdx * axis.y, half.y)) return false;
  return slab.t0 <= slab.t1;
}

export function boxSegmentDistance(box: PosedBox, a: Vec, b: Vec): number {
  if (segmentCrossesBox(box, a, b)) return 0;
  const { center: c, axis: u, half: h } = box;
  let best = Math.min(boxDistance(box, a), boxDistance(box, b));
  for (const i of [-1, 1])
    for (const j of [-1, 1]) best = Math.min(best, segmentDist({ x: c.x + u.x * h.x * i - u.y * h.y * j, y: c.y + u.y * h.x * i + u.x * h.y * j }, a, b));
  return best;
}
