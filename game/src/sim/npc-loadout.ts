import { chassisDef } from '../data/chassis';
import { CRATE_MASS, GOODS } from '../data/goods';
import { GEAR_DRAWS, GEAR_LEVELS, GEAR_LEVEL_IDS, GEAR_SCORE, GEAR_WHIM, GUN_SPOT_PICKS, MIN_NPC_SPEED, NO_PICKUP_FLOOR, PRIORITY_TOP, type CargoRoll, type GearLevel, type Load, type LoadoutPriorities, type NpcLoadoutTable, type NpcTemplate, type Weighted } from '../data/npcs';
import { NPC_UTILITY_PARTS } from '../data/npc-utilities';
import { isLineGun, isShield, PARTS, partDef, type PartKind } from '../data/parts';
import { coreLayoutKey, factsWithGun, openArcShares, type Side } from './armor';
import { memoEnabled } from './loadout-memo';
import { gunsBySide } from './fight-odds';
import { chassisTopSpeed } from './chassis-features';
import { makePart, makeVehicle, newId, type PartSpec } from './factory';
import { freeCells, gridOf, mountCellsOf, mountedItems, MOUNT_CELLS, mountSpots, plateSide, type SideLetter, type Spot } from './grid';
import { addGoods, mountPart, stowPart } from './inventory';
import { vehicleMass } from './mass';
import { armorQuality, gearScorer } from './npc-gear-score';
import { massRoomAbove, meetsPickupFloor, meetsSpeedFloor, npcMassRoom, pickupRoom, vehicleMaxSpeed, speedShare } from './stats';
import { nextRandom, type Rng } from './rng';
import { REPACK_MEMO, repackWith, type RepackMemo } from './repack';
import type { GridItem, Vehicle, World } from './types';

export type NpcLoadout = {
  chassisId: string;
  level: GearLevel;
  parts: PartSpec[];
  spares: PartSpec[];
  cargo: Record<string, number>;
};
type Level = (typeof GEAR_LEVELS)[GearLevel];
type PartItem = Extract<GridItem, { kind: 'part' }>;

function validateWeights<T>(pool: Weighted<T>[]): number {
  if (pool.length === 0) throw new Error('Empty NPC equipment pool');
  let total = 0;
  for (const entry of pool) {
    if (!Number.isFinite(entry.weight) || entry.weight <= 0) throw new Error('NPC equipment weights must be positive and finite');
    total += entry.weight;
  }
  if (!Number.isFinite(total)) throw new Error('NPC equipment weight total is not finite');
  return total;
}

export function sampleWeighted<T>(rng: Rng, pool: Weighted<T>[]): T {
  const total = validateWeights(pool);
  let roll = nextRandom(rng) * total;
  for (const entry of pool) {
    if (roll < entry.weight) return entry.value;
    roll -= entry.weight;
  }
  throw new Error('NPC equipment roll exceeded its weight total');
}

function validatePartPool(pool: Weighted<string | null>[], kind: PartKind): void {
  validateWeights(pool);
  for (const entry of pool) {
    if (entry.value !== null && partDef(entry.value).kind !== kind) throw new Error(`NPC pool requires ${kind} parts`);
  }
}

function utilityPoolOf(template: NpcTemplate): Weighted<string | null>[] {
  const pool = NPC_UTILITY_PARTS[template.id];
  if (!pool) throw new Error(`NPC template ${template.id} has no utility pool`);
  return pool;
}

function validateUtilityPool(pool: Weighted<string | null>[]): void {
  validateWeights(pool);
  const stray = pool.find(({ value }) => value !== null && !isGearPart(value));
  if (stray) throw new Error(`NPC utility pool holds ${stray.value}, not a utility or a line gun`);
}

function isGearPart(defId: string): boolean {
  const def = partDef(defId);
  return def.kind === 'utility' || isLineGun(def);
}

function validateSparePool(pool: Weighted<string | null>[]): void {
  validateWeights(pool);
  for (const { value } of pool) {
    if (value !== null && partDef(value).kind === 'core') throw new Error('NPC spare pool cannot offer a core part');
  }
}

function validateGoodsTable(goods: Weighted<CargoRoll | null>[]): void {
  validateWeights(goods);
  for (const { value } of goods) {
    if (value === null) continue;
    if (!GOODS[value.good]) throw new Error(`Unknown NPC cargo ${value.good}`);
    if (!Number.isInteger(value.count) || value.count <= 0) throw new Error('NPC cargo counts must be positive integers');
  }
}

function validateSpareTable(spares: NpcLoadoutTable['spares']): void {
  if (!spares) return;
  validateSparePool(spares.pool);
  validateWeights(spares.count);
  for (const { value } of spares.count) {
    if (!Number.isInteger(value) || value < 0) throw new Error('NPC spare counts must be non-negative integers');
  }
}

function validateFloor(table: NpcLoadoutTable): void {
  if (!(table.minSpeed >= MIN_NPC_SPEED)) throw new Error('NPC table floor must be at least MIN_NPC_SPEED');
  if (!(table.minPickup >= 0) || !Number.isFinite(table.minPickup)) throw new Error('NPC table pickup floor must be a finite number, zero or more');
}

function validateTable(table: NpcLoadoutTable, utilityPool: Weighted<string | null>[]): void {
  if (!table.armed && utilityPool.some(({ value }) => value !== null && isLineGun(partDef(value)))) throw new Error('NPC table with a line gun in its utility pool must be armed');
  for (const reserve of Object.values(table.haul)) if (!Number.isInteger(reserve) || reserve < 0) throw new Error('NPC haul reserves must be non-negative integers');
  validateFloor(table);
  validateWeights(table.chassis);
  for (const entry of table.chassis) chassisDef(entry.value);
  validateWeights(table.levels);
  for (const { value } of table.levels) if (!GEAR_LEVEL_IDS.includes(value)) throw new Error(`Unknown gear level ${value}`);
  validatePriorities(table.priorities);
  validatePartPool(table.cargoPart, 'cargo');
  validateGoodsTable(table.goods);
  validateSpareTable(table.spares);
}

function validatePriorities(p: LoadoutPriorities): void {
  for (const [key, weight] of Object.entries(p)) if (!(weight >= 0 && weight <= PRIORITY_TOP)) throw new Error(`Loadout priority ${key} ${weight} must lie in 0 to ${PRIORITY_TOP}`);
  if (!(p.armor + p.firepower > 0)) throw new Error('Loadout priorities need firepower or armor above 0 for the driver to judge a fight');
}

const SPEED_BOUND_PARTS = new Set(['gunBattery']);

function rollWear(world: World, rng: Rng, level: Level, v: Vehicle): void {
  for (const item of v.items) {
    if (item.kind !== 'part' || ['core', 'engine'].includes(partDef(item.part.defId).kind) || SPEED_BOUND_PARTS.has(item.part.defId)) continue;
    item.part = makePart(world, item.part.defId, wearOf(rng, level));
  }
}

function wearOf(rng: Rng, level: Level): number {
  return sampleWeighted(rng, level.wear);
}

export type GearRules = { gunFirst: boolean; gunTier: number; money: number | null; paysFuel: boolean; minSpeed: number; minPickup: number; chassisFloor: number; cargoPart: boolean };
export const TOP_GUN_TIER = Math.max(...Object.values(PARTS).filter((d) => d.kind === 'weapon').map((d) => d.tier));

function baseGear(minSpeed: number, minPickup: number): GearRules {
  return { gunFirst: false, gunTier: TOP_GUN_TIER, money: null, paysFuel: true, minSpeed, minPickup, chassisFloor: MIN_NPC_SPEED, cargoPart: true };
}

export function openGear(table: NpcLoadoutTable): GearRules {
  return baseGear(table.minSpeed, table.minPickup);
}

function roomAbove(rules: GearRules, v: Vehicle, share: number): number {
  return Math.min(massRoomAbove(v, share, rules.minSpeed), pickupRoom(v, rules.minPickup));
}

function meetsFloors(rules: GearRules, v: Vehicle): boolean {
  return meetsSpeedFloor(v, 0, rules.minSpeed) && meetsPickupFloor(v, rules.minPickup);
}

type Build = { world: World; rng: Rng; budget: number; engineWear: number; keep: Load; keepShare: number; rules: GearRules; front: boolean; repacks: RepackMemo };

const NO_RESERVE: Load = { kg: 0, cells: 0 };

function keepsHaul(b: Build, v: Vehicle): boolean {
  return freeCells(v) >= b.keep.cells && roomAbove(b.rules, v, b.keepShare) >= b.keep.kg;
}

function equipmentCost(v: Vehicle): number {
  return chassisDef(v.chassisId).value + v.items.reduce((sum, item) => {
    if (item.kind !== 'part' || partDef(item.part.defId).kind === 'core') return sum;
    return sum + partDef(item.part.defId).value;
  }, 0);
}

function fits(b: Build, v: Vehicle): boolean {
  return withinMeans(b, v) && meetsFloors(b.rules, v) && everyGunBears(v) && keepsHaul(b, v);
}

function withinMeans(b: Build, v: Vehicle): boolean {
  return equipmentCost(v) <= b.budget && vehicleMass(v) <= chassisDef(v.chassisId).ratedMass;
}

function repacked(b: Build, v: Vehicle, item: PartItem, accept: (next: Vehicle) => boolean): Vehicle | null {
  if (!withinMeans(b, { ...v, items: [...v.items, item] })) return null;
  return repackWith(v, item, accept, b.repacks);
}

function copyOf(v: Vehicle): Vehicle {
  return { ...v, items: [...v.items] };
}

function mounted(b: Build, v: Vehicle, defId: string, mount?: SideLetter[]): Vehicle | null {
  const next = copyOf(v);
  const part = makePart(b.world, defId, 0);
  if (mountPart(b.world, next, part, mount)) return fits(b, next) ? next : null;
  return mount ? null : repacked(b, v, { id: newId(b.world, 'i'), x: 0, y: 0, rot: 0, kind: 'part', part }, (x) => fits(b, x) && keepsFront(b, v, x));
}

function keepsFront(b: Build, before: Vehicle, after: Vehicle): boolean {
  return !b.front || !coversFront(before) || coversFront(after);
}

type LineGunMount = (v: Vehicle, defId: string) => Vehicle | null;

function chooseOptionalPart(b: Build, rng: Rng, v: Vehicle, pool: Weighted<string | null>[], keeps: (next: Vehicle) => boolean = () => true, lineGun?: LineGunMount): Vehicle {
  const choices: Weighted<Vehicle>[] = [];
  for (const entry of pool) {
    const candidate = entry.value === null ? v : withinTier(b.rules, entry.value) ? mountedExtra(b, v, entry.value, lineGun) : null;
    if (candidate && (entry.value === null || keeps(candidate))) choices.push({ value: candidate, weight: entry.weight });
  }
  if (!choices.length) throw new Error(`No eligible optional equipment for ${v.chassisId}. Add an explicit empty outcome or a fitting part.`);
  return sampleWeighted(rng, choices);
}

function mountedExtra(b: Build, v: Vehicle, defId: string, lineGun?: LineGunMount): Vehicle | null {
  return lineGun && isLineGun(partDef(defId)) ? lineGun(v, defId) : mounted(b, v, defId);
}

const ENGINES = Object.values(PARTS).filter((d) => d.kind === 'engine').map((d) => d.id);
const GUNS = Object.values(PARTS).filter((d) => d.kind === 'weapon' && !isLineGun(d)).map((d) => d.id);

function gunsFor(rules: GearRules): string[] {
  return GUNS.filter((id) => withinTier(rules, id));
}

function withinTier(rules: GearRules, defId: string): boolean {
  const def = partDef(defId);
  return def.kind !== 'weapon' || def.tier <= rules.gunTier;
}
const ARMOR = Object.values(PARTS).filter(isShield).map((d) => d.id);
const SIDE_GROUPS: SideLetter[][] = [['F'], ['L', 'R'], ['B']];

function withEngine(b: Build, v: Vehicle, defId: string): Vehicle | null {
  const old = mountedItems(v, 'engine')[0];
  const next = { ...v, items: v.items.filter((item) => item !== old) };
  return mountPart(b.world, next, makePart(b.world, defId, b.engineWear)) && fits(b, next) ? next : null;
}

function coversFront(v: Vehicle): boolean {
  return gunsBySide(v).front.some((def) => !isLineGun(def));
}

function withGun(b: Build, v: Vehicle, defId: string, front = false): Vehicle | null {
  if (!affords(b, v, partDef(defId))) return null;
  const item: PartItem = { id: newId(b.world, 'i'), x: 0, y: 0, rot: 0, kind: 'part', part: makePart(b.world, defId, 0) };
  return pickedGunSpot(b, v, item, front);
}

type RankedSpot = { spot: Spot; sides: Side[] };
const GUN_SPOTS_KEPT = 1024;
const GUN_SPOTS = new Map<string, RankedSpot[]>();

function rankedGunSpots(v: Vehicle, item: PartItem): RankedSpot[] {
  const key = `${item.part.defId}|${coreLayoutKey(v)}`;
  if (!memoEnabled()) return rankGunSpots(v, item);
  let spots = GUN_SPOTS.get(key);
  if (!spots) {
    if (GUN_SPOTS.size >= GUN_SPOTS_KEPT) GUN_SPOTS.clear();
    GUN_SPOTS.set(key, (spots = rankGunSpots(v, item)));
  }
  return spots;
}

function rankGunSpots(v: Vehicle, item: PartItem): RankedSpot[] {
  const core = { ...v, items: v.items.filter((it) => it.kind === 'part' && (partDef(it.part.defId).kind === 'core' || partDef(it.part.defId).tall)) };
  const rank = (spot: Spot) => {
    const placed = factsWithGun(core, { ...item, ...spot });
    return { spot, sides: [...placed.own.sides], share: Math.min(...placed.all.map((facts) => facts.share)) };
  };
  return alongSpots(mountSpots(gridOf(core), core.items, item, MOUNT_CELLS.weapon)).map(rank).sort((a, c) => c.share - a.share).map(({ spot, sides }) => ({ spot, sides }));
}

function orderedGunSpots(v: Vehicle, item: PartItem): Spot[] {
  const open = new Set(alongSpots(mountSpots(gridOf(v), v.items, item, MOUNT_CELLS.weapon)).map(spotKey));
  const guns = gunsBySide(v);
  const bare = (side: Side) => !guns[side].some((def) => !isLineGun(def));
  const free = rankedGunSpots(v, item).filter((r) => open.has(spotKey(r.spot)));
  return [...free.filter((r) => r.sides.some(bare)), ...free.filter((r) => !r.sides.some(bare))].map((r) => r.spot);
}

const alongSpots = (spots: Spot[]) => spots.filter((s) => s.rot < 4);

const spotKey = (s: Spot) => `${s.x},${s.y},${s.rot}`;

function everyGunBears(v: Vehicle): boolean {
  return openArcShares(v).every((share) => share >= GEAR_SCORE.minOpenArcShare);
}

function affords(b: Build, v: Vehicle, def: { value: number; mass: number }): boolean {
  return equipmentCost(v) + def.value <= b.budget && vehicleMass(v) + def.mass <= chassisDef(v.chassisId).ratedMass;
}

function gunSpotFits(b: Build, next: Vehicle, front: boolean): boolean {
  return everyGunBears(next) && keepsHaul(b, next) && (!front || coversFront(next));
}

function pickedGunSpot(b: Build, v: Vehicle, item: PartItem, front: boolean): Vehicle | null {
  const places = orderedGunSpots(v, item).map((spot) => ({ ...v, items: [...v.items, { ...item, ...spot }] }));
  if (places.length && !keepsHaul(b, places[0])) return null;
  const picks = topBearing(places, front);
  if (!picks.length) return repacked(b, v, item, (next) => gunSpotFits(b, next, front) && keepsFront(b, v, next) && meetsFloors(b.rules, next));
  if (!meetsFloors(b.rules, picks[0])) return null;
  return picks[Math.floor(nextRandom(b.rng) * picks.length)];
}

function topBearing(places: Vehicle[], front: boolean): Vehicle[] {
  const picks: Vehicle[] = [];
  for (const next of places) {
    if (picks.length >= GUN_SPOT_PICKS) break;
    if (everyGunBears(next) && (!front || coversFront(next))) picks.push(next);
  }
  return picks;
}

function withArmor(b: Build, v: Vehicle, defId: string, sides: SideLetter[]): Vehicle | null {
  const next = copyOf(v);
  for (const side of sides) if (!mountPart(b.world, next, makePart(b.world, defId, 0), [side])) return null;
  return fits(b, next) ? next : null;
}

function withBetterArmor(b: Build, v: Vehicle, defId: string, sides: SideLetter[]): Vehicle | null {
  const quality = (item: PartItem) => armorQuality(b.world, item.part.defId, item.part.wear);
  let next = v;
  for (const side of sides) {
    const onSide = mountedItems(next, partDef(defId).kind).filter((item) => plateSide(next.chassisId, item) === side);
    if (!onSide.length) return null;
    const worst = onSide.reduce((a, c) => (quality(c) < quality(a) ? c : a));
    if (armorQuality(b.world, defId, 0) <= quality(worst)) return null;
    next = { ...next, items: next.items.filter((item) => item !== worst) };
    if (!mountPart(b.world, next, makePart(b.world, defId, 0), [side])) return null;
  }
  return fits(b, next) ? next : null;
}

type GearMove = (v: Vehicle) => Vehicle | null;

function gearMoves(b: Build): GearMove[] {
  const moves: GearMove[] = gunsFor(b.rules).map((id) => (v: Vehicle) => withGun(b, v, id));
  moves.push(...armorMoves(b));
  for (const id of ENGINES) moves.push((v) => withEngine(b, v, id));
  return moves;
}

function armorMoves(b: Build): GearMove[] {
  const mountsOn = (id: string, sides: SideLetter[]) => sides.every((side) => mountCellsOf(id).includes(side));
  return ARMOR.flatMap((id) => SIDE_GROUPS.filter((sides) => mountsOn(id, sides)).flatMap((sides): GearMove[] => [(v) => withArmor(b, v, id, sides), (v) => withBetterArmor(b, v, id, sides)]));
}

function takeStep(b: Build, rng: Rng, v: Vehicle, moves: GearMove[], score: (v: Vehicle) => number, now: number, mustAct = false, dead = new Set<GearMove>()): Vehicle | null {
  const drawn = drawOffers(b, rng, v, moves, (next) => {
    const gain = score(next) - now;
    return gain > 0 || (mustAct && gain === 0) ? gain : null;
  }, dead);
  if (!drawn.length) return null;
  if (nextRandom(rng) < GEAR_WHIM) return drawn[Math.floor(nextRandom(rng) * drawn.length)].v;
  return drawn.reduce((a, c) => (c.worth > a.worth ? c : a)).v;
}

function drawOffers(b: Build, rng: Rng, v: Vehicle, moves: GearMove[], gainOf: (next: Vehicle) => number | null, dead = new Set<GearMove>()): { v: Vehicle; worth: number }[] {
  const order = moves.filter((move) => !dead.has(move));
  const drawn: { v: Vehicle; worth: number }[] = [];
  const usedBy = usedFrom(b, v);
  for (let i = 0; i < order.length && drawn.length < GEAR_DRAWS; i++) {
    const pick = i + Math.floor(nextRandom(rng) * (order.length - i));
    [order[i], order[pick]] = [order[pick], order[i]];
    const offer = offerOf(usedBy, v, order[i], gainOf, dead);
    if (offer) drawn.push(offer);
  }
  return drawn;
}

function offerOf(usedBy: (next: Vehicle) => number, v: Vehicle, move: GearMove, gainOf: (next: Vehicle) => number | null, dead: Set<GearMove>): { v: Vehicle; worth: number } | null {
  const next = move(v);
  if (!next) {
    dead.add(move);
    return null;
  }
  const gain = gainOf(next);
  return gain === null ? null : { v: next, worth: gain / usedBy(next) };
}

function usedFrom(b: Build, v: Vehicle): (next: Vehicle) => number {
  let spent: { cost: number; mass: number; moneyLeft: number; massLeft: number } | null = null;
  return (next) => {
    spent ??= { cost: equipmentCost(v), mass: vehicleMass(v), moneyLeft: Math.max(1, b.budget - equipmentCost(v)), massLeft: Math.max(1, massRoom(b, v)) };
    const money = (equipmentCost(next) - spent.cost) / spent.moneyLeft;
    const mass = (vehicleMass(next) - spent.mass) / spent.massLeft;
    return Math.max(money, mass, MIN_USED);
  };
}
const MIN_USED = 1e-3;

function massRoom(b: Build, v: Vehicle): number {
  return mountedItems(v, 'engine').length ? roomAbove(b.rules, v, 0) : chassisDef(v.chassisId).ratedMass - vehicleMass(v);
}

function chooseEngine(b: Build, rng: Rng, p: LoadoutPriorities, bare: Vehicle): Vehicle {
  const offers = ENGINES.map((id) => withEngine(b, bare, id));
  const options = offers.filter((v): v is Vehicle => v !== null);
  if (!options.length) throw new Error(`No engine keeps the speed floor on ${bare.chassisId} at wear ${b.engineWear} within the gear money`);
  const fastest = options.reduce((a, c) => (vehicleMaxSpeed(b.world, c) > vehicleMaxSpeed(b.world, a) ? c : a));
  const score = gearScorer(b.world, p, fastest, b.rules.paysFuel);
  const engine = takeStep(b, rng, bare, ENGINES.map((id) => (v: Vehicle) => withEngine(b, v, id)), score, 0, true);
  if (!engine) throw new Error(`No engine adds speed to ${bare.chassisId}`);
  return engine;
}

function engineBuild(open: Build, table: NpcLoadoutTable, bare: Vehicle): Build {
  if (open.rules.minPickup <= 0) return open;
  const holding: Build = { ...open, keep: table.haul };
  return ENGINES.some((id) => withEngine(holding, bare, id) !== null) ? holding : open;
}

function chooseVehicle(probe: World, rng: Rng, wearRng: Rng, template: NpcTemplate, chassisId: string | null, gear: GearLevel, rules: GearRules): Vehicle {
  const table = template.loadout;
  const level = GEAR_LEVELS[gear];
  const chassis = chassisId ?? sampleWeighted(rng, fastEnough(template, rules.chassisFloor));
  const bare = makeVehicle(probe, { faction: 'independent', chassisId: chassis, parts: [], spares: [], cargo: {}, pos: { x: 0, y: 0 }, heading: 0, brain: null });
  const keepShare = speedShare(table.priorities);
  const open: Build = { world: probe, rng, budget: chassisDef(chassis).value + (rules.money ?? level.money), engineWear: wearOf(wearRng, level), keep: NO_RESERVE, keepShare, rules, front: false, repacks: REPACK_MEMO };
  const powered = chooseEngine(engineBuild(open, table, bare), rng, table.priorities, bare);
  const front = table.armed && armsFront(open, powered);
  const b: Build = { ...open, keep: keepsHaul({ ...open, keep: table.haul }, powered) ? table.haul : NO_RESERVE, front };
  return pickGear(b, rng, table.priorities, withFirstPicks(b, rng, template, powered), powered);
}

function armsFront(open: Build, powered: Vehicle): boolean {
  const armed = (v: Vehicle) => gunsFor(open.rules).some((id) => withGun(open, v, id, true) !== null);
  return armed(powered) || ENGINES.some((id) => {
    const swapped = withEngine(open, powered, id);
    return swapped !== null && armed(swapped);
  });
}

function withFirstPicks(b: Build, rng: Rng, template: NpcTemplate, powered: Vehicle): Vehicle {
  const table = template.loadout;
  const keeps = table.armed ? (next: Vehicle) => canArm(b, next) : undefined;
  const lineGun = table.armed ? (x: Vehicle, id: string) => withLineGun(b, rng, table.priorities, powered, x, id) : undefined;
  const armed = b.rules.gunFirst ? chooseFirstGun(b, rng, table.priorities, powered, powered) : powered;
  const withCargo = b.rules.cargoPart ? chooseOptionalPart(b, rng, armed, table.cargoPart, keeps) : armed;
  const v = chooseOptionalPart(b, rng, withCargo, utilityPoolOf(template), keeps, lineGun);
  return table.armed && !gunned(b, v) ? chooseFirstGun(b, rng, table.priorities, v, powered) : v;
}

const SPEED_HEADROOM = 1.15;

function fastEnough(template: NpcTemplate, minSpeed: number): Weighted<string>[] {
  const fast = template.loadout.chassis.filter((entry) => chassisTopSpeed(entry.value) >= minSpeed * SPEED_HEADROOM);
  if (!fast.length) throw new Error(`${template.id} has no chassis as fast as ${minSpeed}`);
  return fast;
}

function hasRealGun(v: Vehicle): boolean {
  return mountedItems(v, 'weapon').some((item) => !isLineGun(partDef(item.part.defId)));
}

function gunned(b: Build, v: Vehicle): boolean {
  return b.front ? coversFront(v) : hasRealGun(v);
}

function canArm(b: Build, v: Vehicle): boolean {
  return gunned(b, v) || gunsFor(b.rules).some((id) => withGun(b, v, id, b.front) !== null);
}

function firstGunOffers(b: Build, rng: Rng, p: LoadoutPriorities, v: Vehicle, powered: Vehicle, keeps: (next: Vehicle) => boolean = () => true): { v: Vehicle; worth: number }[] {
  const score = gearScorer(b.world, p, powered, b.rules.paysFuel);
  const now = score(powered);
  const gunsOn = (x: Vehicle) => drawOffers(b, rng, x, gunsFor(b.rules).map((id) => (y: Vehicle) => withGun(b, y, id, b.front)), (next) => (keeps(next) ? score(next) - now : null));
  const drawn = gunsOn(v);
  if (drawn.length) return drawn;
  return ENGINES.map((id) => withEngine(b, v, id)).filter((x): x is Vehicle => x !== null).flatMap(gunsOn);
}

function bestOffer(offers: { v: Vehicle; worth: number }[]): Vehicle {
  return offers.reduce((a, c) => (c.worth > a.worth ? c : a)).v;
}

function chooseFirstGun(b: Build, rng: Rng, p: LoadoutPriorities, v: Vehicle, powered: Vehicle): Vehicle {
  const offers = firstGunOffers(b, rng, p, v, powered);
  if (!offers.length) throw new Error(`No gun fits on ${v.chassisId} with any engine within the gear money`);
  return bestOffer(offers);
}

function withLineGun(b: Build, rng: Rng, p: LoadoutPriorities, powered: Vehicle, v: Vehicle, lineId: string): Vehicle | null {
  if (hasRealGun(v)) return mounted(b, v, lineId);
  const offers = firstGunOffers(b, rng, p, v, powered, (next) => mounted(b, next, lineId) !== null);
  return offers.length ? mounted(b, bestOffer(offers), lineId) : null;
}

function pickGear(b: Build, rng: Rng, p: LoadoutPriorities, v: Vehicle, powered: Vehicle): Vehicle {
  const score = gearScorer(b.world, p, powered, b.rules.paysFuel);
  return pickWith(b, rng, gearMoves(b), score, v);
}

function pickWith(b: Build, rng: Rng, moves: GearMove[], score: (v: Vehicle) => number, v: Vehicle): Vehicle {
  const dead = new Set<GearMove>();
  for (;;) {
    const next = takeStep(b, rng, v, moves, score, score(v), false, dead);
    if (!next) return v;
    if (v.items.some((it) => !next.items.includes(it))) dead.clear();
    v = next;
  }
}

export type Refit = { priorities: LoadoutPriorities; money: number; allowed: (v: Vehicle) => boolean; paysFuel: boolean };

export function refitLoadout(world: World, rng: Rng, truck: Vehicle, refit: Refit): Vehicle {
  const probe = { ...world };
  const b: Build = { world: probe, rng, budget: equipmentCost(truck) + refit.money, engineWear: 0, keep: NO_RESERVE, keepShare: speedShare(refit.priorities), rules: { ...baseGear(MIN_NPC_SPEED, NO_PICKUP_FLOOR), paysFuel: refit.paysFuel }, front: false, repacks: REPACK_MEMO };
  const powered = { ...truck, items: truck.items.filter((it) => it.kind === 'part' && ['core', 'engine'].includes(partDef(it.part.defId).kind)) };
  const score = gearScorer(probe, refit.priorities, powered, refit.paysFuel);
  const moves = gearMoves(b).map((move): GearMove => (v) => {
    const next = move(v);
    return next && refit.allowed(next) ? next : null;
  });
  return pickWith(b, rng, moves, score, truck);
}

function mountedNonCore(v: Vehicle): PartSpec[] {
  return v.items.flatMap((item) =>
    item.kind === 'part' && partDef(item.part.defId).kind !== 'core' ? [{ defId: item.part.defId, wear: item.part.wear, at: { x: item.x, y: item.y, rot: item.rot } }] : [],
  );
}

type Room = { cells: number; mass: number };

function chooseGoods(rng: Rng, table: NpcLoadoutTable, level: Level, room: Room): CargoRoll | null {
  const goods = table.goods.filter(({ value }) => value === null || (value.count <= room.cells && CRATE_MASS * value.count <= room.mass));
  if (!goods.length) throw new Error('No fitting cargo outcome for this NPC template');
  const roll = sampleWeighted(rng, goods);
  if (!roll) return null;
  const count = Math.min(Math.max(1, Math.round(roll.count * level.cargo)), room.cells, Math.floor(room.mass / CRATE_MASS));
  return { good: roll.good, count };
}

function chooseCargo(world: World, rng: Rng, wearRng: Rng, table: NpcLoadoutTable, level: Level, v: Vehicle, rules: GearRules): { spares: PartSpec[]; carried: Record<string, number> } {
  const load = { ...v, items: [...v.items] };
  const share = speedShare(table.priorities);
  const massLeft = () => Math.max(0, Math.min(chassisDef(v.chassisId).ratedMass - vehicleMass(load), roomAbove(rules, load, share)) - table.haul.kg);
  const cellsLeft = () => Math.max(0, freeCells(load) - table.haul.cells);
  const carried: Record<string, number> = {};
  const addGood = (good: string, n: number) => {
    const added = addGoods(world, load, good, n);
    if (added > 0) carried[good] = (carried[good] ?? 0) + added;
  };
  const stockMassLeft = () => Math.max(0, massLeft() - CRATE_MASS);
  addGood('parts', Math.min(table.repairParts, Math.floor(stockMassLeft() / CRATE_MASS), cellsLeft()));
  const cargo = chooseGoods(rng, table, level, { cells: cellsLeft(), mass: massLeft() });
  if (cargo) addGood(cargo.good, cargo.count);
  return { spares: addSpareParts(world, wearRng, table, level, load, { mass: stockMassLeft, cells: cellsLeft }, rules), carried };
}

type Left = { mass: () => number; cells: () => number };

function spareAllowed(defId: string | null, left: Left, rules: GearRules): defId is string {
  if (defId === null) return false;
  const def = partDef(defId);
  if (!withinTier(rules, defId)) return false;
  return def.mass <= left.mass() && def.w * def.h <= left.cells();
}

function stowedAt(load: Vehicle): PartSpec['at'] {
  const { x, y, rot } = load.items[load.items.length - 1];
  return { x, y, rot };
}

function addSpareParts(world: World, rng: Rng, table: NpcLoadoutTable, level: Level, load: Vehicle, left: Left, rules: GearRules): PartSpec[] {
  if (!table.spares) return [];
  const added: PartSpec[] = [];
  const count = Math.round(sampleWeighted(rng, table.spares.count) * level.cargo);
  for (let i = 0; i < count; i++) {
    const defId = sampleWeighted(rng, table.spares.pool);
    if (!spareAllowed(defId, left, rules)) continue;
    const part = makePart(world, defId, wearOf(rng, level));
    if (stowPart(world, load, part)) added.push({ defId, wear: part.wear, at: stowedAt(load) });
  }
  return added;
}

export function generateNpcLoadout(world: World, template: NpcTemplate, chassisId: string | null = null, level: GearLevel | null = null, rules: GearRules = openGear(template.loadout)): NpcLoadout {
  const table = template.loadout;
  const utilityPool = utilityPoolOf(template);
  validateTable(table, utilityPool);
  validateUtilityPool(utilityPool);
  const probe = { ...world };
  const rng = { rngState: world.rngState };
  const wearRng = { rngState: world.marketRng.rngState };
  const gear = level ?? sampleWeighted(rng, table.levels);
  const v = chooseVehicle(probe, rng, wearRng, template, chassisId, gear, rules);
  rollWear(probe, wearRng, GEAR_LEVELS[gear], v);
  const { spares, carried } = chooseCargo(probe, rng, wearRng, table, GEAR_LEVELS[gear], v, rules);
  world.rngState = rng.rngState;
  world.marketRng = wearRng;
  return { chassisId: v.chassisId, level: gear, parts: mountedNonCore(v), spares, cargo: carried };
}
