
import { chassisDef, type AbilityId } from '../data/chassis';
import { accelFactor, arcBonus, chassisAbility, rangeFactor, reloadCut, gunPowerFactor, offRoadCut, topSpeedFactor } from './chassis-features';
import { partDef, type EngineDef, type StoreDef, type UtilityDef, type UtilityEffect, type WeaponDef } from '../data/parts';
import { MIN_NPC_SPEED, NPCS, PRIORITY_TOP, SPEED_SHARE, type LoadoutPriorities } from '../data/npcs';
import { PHYSICS } from '../data/physics';
import { RULES } from '../data/rules';
import { TERRAIN } from '../data/terrain';
import { hasBasic, skillEffect } from './progress';
import { TOW } from '../data/tow';
import { maxHp, wornDef } from './wear';
import { gunSpans, type FireSpan } from './armor';
import { corePart, coreParts, facingOf, itemCells, mountedItems, mountedParts } from './grid';
import { unitOfCells } from './body';
import { loadFactor, loadFactorAt, loadMass, vehicleMass } from './mass';
import { getResources } from './resources';
import { isTowing } from './tow';
import { isShutDown } from './utility';
import { loadoutFact, loadoutSlot, type Loadout } from './loadout-memo';
import type { PartInstance, Vehicle, World } from './types';
import { DEG } from './vec';
import { weatherOn } from './weather';
import { fuelUseScale } from './settings';

export type MountedWeapon = { part: PartInstance; def: WeaponDef; spans: readonly FireSpan[]; facing: number; unit: number };

export type VehicleStats = {
  maxSpeed: number;
  accel: number;
  brake: number;
  turnSlow: number;
  turnFast: number;
  reverseTurn: number;
  fuelPerTile: number;
  limpSpeed: number;
  limpAccel: number;
  roughSkill: number;
  roughCut: number;
  mass: number;
  radius: number;
  weapons: readonly MountedWeapon[];
};

export function isWorking(part: PartInstance): boolean {
  return part.hp > 0;
}

export function hasWorkingEngine(v: Vehicle): boolean {
  const engines = mountedParts(v, 'engine');
  return engines.length > 0 && isWorking(engines[0]);
}

export function isStalled(world: World, v: Vehicle): boolean {
  return v.stalledUntil !== undefined && world.turn <= v.stalledUntil;
}

export function getMobilityCondition(v: Vehicle): number {
  const engine = mountedParts(v, 'engine')[0];
  if (!engine) return 0;
  const parts = [engine, corePart(v, 'transmission'), ...coreParts(v, 'wheel')];
  return Math.min(...parts.map((part) => part.hp / maxHp(part)));
}

export function isStranded(world: World, v: Vehicle): boolean {
  return !hasWorkingEngine(v) || !isWorking(corePart(v, 'transmission')) || getResources(world, v).fuel <= 0;
}

export type SpeedStep =
  | { kind: 'chassis'; base: number; speed: number }
  | { kind: 'engine'; worn: boolean; speed: number }
  | { kind: 'ability'; id: AbilityId; factor: number; speed: number }
  | { kind: 'load'; factor: number; mass: number; rated: number; speed: number }
  | { kind: 'guns'; draw: number; capacity: number; factor: number; speed: number }
  | { kind: 'wheels'; broken: number; factor: number; speed: number }
  | { kind: 'floor'; speed: number }
  | { kind: 'overdrive'; factor: number; speed: number }
  | { kind: 'transmission'; speed: number }
  | { kind: 'limp'; cause: 'noEngine' | 'brokenEngine' | 'stalled'; speed: number }
  | { kind: 'weather'; factor: number; speed: number }
  | { kind: 'towing'; factor: number; speed: number };

export function maxSpeedSteps(world: World, v: Vehicle): SpeedStep[] {
  const steps: SpeedStep[] = [];
  walkSpeed(world, v, limpSpeedOf(world, v), loadFactor(v), brokenWheelCount(v), inOverdrive(world, v), steps);
  return steps;
}

function brokenWheelCount(v: Loadout): number {
  return coreParts(v, 'wheel').filter((p) => !isWorking(p)).length;
}

function wheelFactorOf(v: Loadout): number {
  return (1 - RULES.wheelLoss) ** ((brokenWheelCount(v) * RULES.wheelLossWheels) / coreParts(v, 'wheel').length);
}

function walkSpeed(world: World, v: Vehicle, limpSpeed: number, load: number, broken: number, overdrive: boolean, steps: SpeedStep[] | null): number {
  const driving = hasWorkingEngine(v) && !isStalled(world, v);
  const speed = driving ? drivingSpeed(world, v, limpSpeed, load, broken, overdrive, steps) : limpSpeedStep(v, limpSpeed, steps);
  return conditionSpeed(world, v, speed, steps);
}

function limpSpeedStep(v: Vehicle, limpSpeed: number, steps: SpeedStep[] | null): number {
  const cause = mountedParts(v, 'engine').length === 0 ? 'noEngine' : !hasWorkingEngine(v) ? 'brokenEngine' : 'stalled';
  steps?.push({ kind: 'limp', cause, speed: limpSpeed });
  return limpSpeed;
}

function drivingSpeed(world: World, v: Vehicle, limpSpeed: number, load: number, broken: number, overdrive: boolean, steps: SpeedStep[] | null): number {
  const ch = chassisDef(v.chassisId);
  const engine = mountedParts(v, 'engine')[0];
  const e = wornDef<EngineDef>(engine);
  let speed = ch.maxSpeed + e.speedBonus;
  steps?.push({ kind: 'chassis', base: ch.maxSpeed, speed: ch.maxSpeed }, { kind: 'engine', worn: engine.wear > 0, speed });
  speed = abilitySpeed(v, speed, steps);
  speed *= load;
  steps?.push({ kind: 'load', factor: load, mass: loadMass(v), rated: ch.ratedMass, speed });
  const wheels = wheelFactorOf(v);
  speed *= wheels;
  if (broken > 0) steps?.push({ kind: 'wheels', broken, factor: wheels, speed });
  const draw = gunDraw(v);
  const capacity = gunCapacityOf(v, e);
  const drag = gunDragOf(draw, capacity);
  speed *= drag;
  steps?.push({ kind: 'guns', draw, capacity, factor: drag, speed });
  return limitedSpeed(v, speed, limpSpeed, overdrive, steps);
}

function limitedSpeed(v: Vehicle, from: number, limpSpeed: number, overdrive: boolean, steps: SpeedStep[] | null): number {
  let speed = from;
  const floor = Math.max(RULES.minSpeedCap, limpSpeed);
  if (speed < floor) {
    speed = floor;
    steps?.push({ kind: 'floor', speed });
  }
  if (overdrive) {
    speed *= RULES.overdriveBoost;
    steps?.push({ kind: 'overdrive', factor: RULES.overdriveBoost, speed });
  }
  return transmissionSpeed(v, speed, limpSpeed, steps);
}

function abilitySpeed(v: Vehicle, from: number, steps: SpeedStep[] | null): number {
  const factor = topSpeedFactor(v.chassisId);
  if (factor === 1) return from;
  const speed = from * factor;
  steps?.push({ kind: 'ability', id: chassisAbility(v.chassisId)!.id, factor, speed });
  return speed;
}

function transmissionSpeed(v: Vehicle, from: number, limpSpeed: number, steps: SpeedStep[] | null): number {
  if (isWorking(corePart(v, 'transmission')) || from <= limpSpeed) return from;
  steps?.push({ kind: 'transmission', speed: limpSpeed });
  return limpSpeed;
}

function conditionSpeed(world: World, v: Vehicle, from: number, steps: SpeedStep[] | null): number {
  let speed = from;
  const weather = weatherOn(world, v).speed;
  if (weather !== 1) {
    speed *= weather;
    steps?.push({ kind: 'weather', factor: weather, speed });
  }
  if (isTowing(world, v.id)) {
    speed *= TOW.speedShare;
    steps?.push({ kind: 'towing', factor: TOW.speedShare, speed });
  }
  return speed;
}

export function unpavedTopShare(roughCut: number): number {
  return 1 - (1 - TERRAIN.drive.unpavedTopSpeed) * (1 - roughCut);
}

export function vehicleRadius(v: Vehicle): number {
  return chassisDef(v.chassisId).radius;
}

export function plainFuelPerTile(world: World, v: Vehicle): number {
  return fuelPerTileWith(world, v, 1);
}

function fuelPerTileWith(world: World, v: Vehicle, fuelMult: number): number {
  const battery = 1 + batteryFuel(v);
  return chassisDef(v.chassisId).fuelPerTile * fuelMult * battery * RULES.fuelUseFactor * fuelUseScale(world);
}

export function climbGrade(world: World, v: Vehicle): number {
  const t = PHYSICS.truck;
  const ratio = vehicleStats(world, v).accel / chassisDef(v.chassisId).accel;
  const sine = Math.min(0.99, Math.max(0, ((t.engineAccel * (1 + t.climbReserve) * ratio) / (t.gravityScale * PHYSICS.gravity)) * t.climbPlanShare));
  const grade = Math.min(t.maxClimbGrade, Math.tan(Math.asin(sine)));
  if (!Number.isFinite(grade)) throw new Error(`Climb grade of ${v.id} is not finite`);
  return grade;
}

export type DriveStats = Omit<VehicleStats, 'weapons'>;

type LoadoutStats = {
  mass: number;
  loadMass: number;
  load: number;
  brokenWheels: number;
  wheelFactor: number;
  engine: EngineDef | null;
  gunDraw: number;
  gunCapacity: number | null;
  batteryFuel: number;
  weapons: readonly MountedWeapon[];
};

const LOADOUT_STATS = loadoutSlot((l: Loadout): LoadoutStats => {
  const engine = mountedParts(l, 'engine')[0];
  const worn = engine ? wornDef<EngineDef>(engine) : null;
  return {
    mass: vehicleMass(l),
    loadMass: loadMass(l),
    load: loadFactor(l),
    brokenWheels: brokenWheelCount(l),
    wheelFactor: wheelFactorOf(l),
    engine: worn,
    gunDraw: gunDrawOf(l),
    gunCapacity: worn ? gunCapacityOf(l, worn) : null,
    batteryFuel: workingBatteries(l).reduce((sum, b) => sum + b.fuel, 0),
    weapons: mountedItems(l, 'weapon').map((item) => ({ part: item.part, def: weaponOn(l, item.part), spans: gunSpans(l, item), facing: facingOf(item), unit: unitOfCells(l.chassisId, itemCells(item)).index })),
  };
});

type HeldStats = { state: StatsState; drive: DriveStats; full: VehicleStats | null };
type StatsState = Pick<Vehicle, 'chassisId' | 'items' | 'stormExposure' | 'stalledUntil' | 'shutDown' | 'brain'>;
type SteadyStats = { world: World; turn: number; held: Map<string, HeldStats> };

let steady: SteadyStats | null = null;

export function withSteadyStats<T>(world: World, fn: () => T): T {
  if (steady) return fn();
  steady = { world, turn: world.turn, held: new Map() };
  try {
    return fn();
  } finally {
    steady = null;
  }
}

function sameState(a: StatsState, v: Vehicle): boolean {
  return a.chassisId === v.chassisId && a.items === v.items && a.stormExposure === v.stormExposure && a.stalledUntil === v.stalledUntil && a.shutDown === v.shutDown && a.brain === v.brain;
}

function statsState({ chassisId, items, stormExposure, stalledUntil, shutDown, brain }: Vehicle): StatsState {
  return { chassisId, items, stormExposure, stalledUntil, shutDown, brain };
}

function heldStats(world: World, v: Vehicle): HeldStats | null {
  if (steady === null || steady.world !== world) return null;
  if (steady.turn !== world.turn) throw new Error(`Steady stats of turn ${steady.turn} were read on turn ${world.turn}`);
  const held = steady.held.get(v.id);
  if (held && sameState(held.state, v)) return held;
  const fresh = { state: statsState(v), drive: Object.freeze(freshDriveStats(world, v)), full: null };
  steady.held.set(v.id, fresh);
  return fresh;
}

export function vehicleStats(world: World, v: Vehicle): VehicleStats {
  const held = heldStats(world, v);
  if (held) return (held.full ??= Object.freeze({ ...held.drive, weapons: loadoutFact(v, LOADOUT_STATS).weapons }));
  return { ...driveStats(world, v), weapons: loadoutFact(v, LOADOUT_STATS).weapons };
}

export function driveStats(world: World, v: Vehicle): DriveStats {
  return heldStats(world, v)?.drive ?? freshDriveStats(world, v);
}

function freshDriveStats(world: World, v: Vehicle): DriveStats {
  const ch = chassisDef(v.chassisId);
  const facts = loadoutFact(v, LOADOUT_STATS);
  const { mass, load, brokenWheels } = facts;
  const force = ch.handlingMass / facts.loadMass;
  const wheels = facts.wheelFactor;
  const turnMult = (1 + skillEffect(world, v, 'driving', 'turnRate')) * load * wheels;
  const limpSpeed = limpSpeedOf(world, v);
  const limpAccel = limpSpeed * ch.accel;

  const { maxSpeed, accel, fuelMult } = driveOf(world, v, facts, { limpSpeed, limpAccel, load, brokenWheels, force });

  return {
    maxSpeed,
    accel,
    brake: ch.brake * force,
    turnSlow: ch.turnSlow * DEG * turnMult,
    turnFast: ch.turnFast * DEG * turnMult,
    reverseTurn: ch.reverseTurn * DEG * turnMult,
    fuelPerTile: fuelPerTileWith(world, v, fuelMult),
    limpSpeed,
    limpAccel,
    roughSkill: skillEffect(world, v, 'driving', 'roughSpeed'),
    roughCut: offRoadCut(v.chassisId),
    mass,
    radius: ch.radius,
  };
}

type Drive = { maxSpeed: number; accel: number; fuelMult: number };
type DriveShares = { limpSpeed: number; limpAccel: number; load: number; brokenWheels: number; force: number };

function topSpeedOf(world: World, v: Vehicle, s: Pick<DriveShares, 'limpSpeed' | 'load' | 'brokenWheels'>): number {
  return walkSpeed(world, v, s.limpSpeed, s.load, s.brokenWheels, inOverdrive(world, v), null);
}

export function vehicleMaxSpeed(world: World, v: Vehicle): number {
  if (isShutDown(world, v)) return 0;
  return topSpeedOf(world, v, { limpSpeed: limpSpeedOf(world, v), load: loadFactor(v), brokenWheels: brokenWheelCount(v) });
}

function driveOf(world: World, v: Vehicle, facts: LoadoutStats, s: DriveShares): Drive {
  if (isShutDown(world, v)) return { maxSpeed: 0, accel: 0, fuelMult: 0 };
  const maxSpeed = topSpeedOf(world, v, s);
  if (!hasWorkingEngine(v) || isStalled(world, v)) return { maxSpeed, accel: s.limpAccel, fuelMult: 0 };
  const ch = chassisDef(v.chassisId);
  const e = facts.engine;
  if (!e || facts.gunCapacity === null) throw new Error(`${v.id} has a working engine but no engine def`);
  const boost = inOverdrive(world, v) ? RULES.overdriveBoost : 1;
  const accel = engineAccel(v, e, s.force, gunDragOf(facts.gunDraw, facts.gunCapacity)) * boost;
  return { maxSpeed, accel, fuelMult: e.fuelMult };
}

function engineAccel(v: Vehicle, engine: EngineDef, force: number, drag: number): number {
  return (chassisDef(v.chassisId).accel + engine.accelBonus) * force * accelFactor(v.chassisId) * RULES.accelScale * drag;
}

export function enginePickup(v: Vehicle): number {
  const engine = mountedParts(v, 'engine')[0];
  if (!engine) return 0;
  const e = wornDef<EngineDef>(engine);
  const force = chassisDef(v.chassisId).handlingMass / loadoutFact(v, LOADOUT_STATS).loadMass;
  return engineAccel(v, e, force, gunDrag(v, gunCapacityOf(v, e))) / chassisDef(v.chassisId).accel;
}

export function pickupRoom(v: Vehicle, floor: number): number {
  if (floor <= 0 || !mountedParts(v, 'engine')[0]) return Infinity;
  return (loadMass(v) * enginePickup(v)) / floor - loadMass(v);
}

export function meetsPickupFloor(v: Vehicle, floor: number): boolean {
  return pickupRoom(v, floor) >= 0;
}

export function plainMaxSpeed(world: World, v: Vehicle): number {
  if (isShutDown(world, v)) return 0;
  return walkSpeed(world, v, limpSpeedOf(world, v), loadFactor(v), brokenWheelCount(v), false, null);
}

function reshapesGuns(chassisId: string): boolean {
  const ability = chassisAbility(chassisId);
  return Boolean(ability?.range || ability?.reloadCut || ability?.arc);
}

export function weaponArc(chassisId: string, defId: string): number {
  const def = partDef(defId) as WeaponDef;
  return reshapesGuns(chassisId) ? Math.min(360, def.arc + arcBonus(chassisId)) : def.arc;
}

export function weaponOn(v: Loadout, part: PartInstance): WeaponDef {
  const def = wornDef<WeaponDef>(part);
  if (!reshapesGuns(v.chassisId)) return def;
  return {
    ...def,
    range: def.range * rangeFactor(v.chassisId),
    reload: Math.max(1, def.reload - reloadCut(v.chassisId)),
    arc: weaponArc(v.chassisId, part.defId),
  };
}

export function gunDraw(v: Vehicle): number {
  return loadoutFact(v, LOADOUT_STATS).gunDraw;
}

function gunDrawOf(v: Loadout): number {
  let draw = 0;
  for (const item of mountedItems(v, 'weapon')) if (isWorking(item.part)) draw += wornDef<WeaponDef>(item.part).draw;
  return draw;
}

function gunCapacityOf(v: Loadout, engine: EngineDef): number {
  return engine.capacity * gunPowerFactor(v.chassisId) + workingBatteries(v).reduce((sum, b) => sum + b.power, 0);
}

export function batteryFuel(v: Loadout): number {
  return loadoutFact(v, LOADOUT_STATS).batteryFuel;
}

type BatteryEffect = Extract<UtilityEffect, { type: 'battery' }>;

function workingBatteries(v: Loadout): BatteryEffect[] {
  return mountedParts(v, 'utility').flatMap((p) => {
    const effect = p.hp > 0 ? wornDef<UtilityDef>(p).effect : null;
    return effect?.type === 'battery' ? [effect] : [];
  });
}

export function gunCapacity(v: Vehicle): number | null {
  return loadoutFact(v, LOADOUT_STATS).gunCapacity;
}

export function workingEngineCapacity(v: Vehicle): number | null {
  return hasWorkingEngine(v) ? gunCapacity(v) : null;
}

export function gunDrag(v: Vehicle, capacity: number): number {
  return gunDragOf(gunDraw(v), capacity);
}

function gunDragOf(draw: number, capacity: number): number {
  return 1 - RULES.gunDragMax * Math.min(1, draw / capacity) ** RULES.gunDragCurve;
}

export function npcMassRoom(v: Vehicle, share = templateSpeedShare(v)): number {
  return massRoomAbove(v, share, MIN_NPC_SPEED);
}

export function massRoomAbove(v: Vehicle, share: number, floorSpeed: number): number {
  const needed = neededLoadFactor(v, share, floorSpeed);
  if (loadFactor(v) < needed) return 0;
  const held = loadMass(v);
  const factorWith = (extra: number) => loadFactorAt(v.chassisId, held + extra);
  let low = 0;
  let high = chassisDef(v.chassisId).ratedMass;
  while (factorWith(high) >= needed) high *= 2;
  while (high - low > 1) {
    const mid = (low + high) / 2;
    if (factorWith(mid) >= needed) low = mid;
    else high = mid;
  }
  return low;
}

export function meetsSpeedFloor(v: Vehicle, share: number, floorSpeed = MIN_NPC_SPEED): boolean {
  return loadFactor(v) >= neededLoadFactor(v, share, floorSpeed);
}

function neededLoadFactor(v: Vehicle, share: number, floorSpeed: number): number {
  const engine = mountedParts(v, 'engine')[0];
  if (!engine) return share;
  const e = wornDef<EngineDef>(engine);
  const unloaded = (chassisDef(v.chassisId).maxSpeed + e.speedBonus) * topSpeedFactor(v.chassisId);
  const floor = unloaded > 0 ? floorSpeed / unloaded : Infinity;
  return Math.max(share, floor) / gunDrag(v, gunCapacityOf(v, e));
}

export function speedShare(priorities: LoadoutPriorities): number {
  return SPEED_SHARE.low + ((SPEED_SHARE.high - SPEED_SHARE.low) * priorities.speed) / PRIORITY_TOP;
}

function templateSpeedShare(v: Vehicle): number {
  const template = v.brain && NPCS[v.brain.templateId];
  if (!template) throw new Error(`${v.id} has no NPC template to read its speed share from`);
  return speedShare(template.loadout.priorities);
}

export function inOverdrive(world: World, v: Vehicle): boolean {
  return v.id === world.player.vehicleId && world.player.overdrive && hasBasic(world, 'overdrive') && canOverdrive(v);
}

export type OverdriveBlock = 'noBasic' | 'noEngine' | 'worn';

export function overdriveBlock(world: World, v: Vehicle): OverdriveBlock | null {
  if (!hasBasic(world, 'overdrive')) return 'noBasic';
  if (mountedParts(v, 'engine').length === 0) return 'noEngine';
  return canOverdrive(v) ? null : 'worn';
}

export function canOverdrive(v: Vehicle): boolean {
  const engine = mountedParts(v, 'engine')[0];
  return engine !== undefined && engine.hp > RULES.overdriveMinEngineShare * maxHp(engine);
}

export function fuelCap(v: Vehicle): number {
  return chassisDef(v.chassisId).fuelCap + storeRoom(v, 'fuel');
}

export function suppliesCap(v: Vehicle): number {
  return RULES.baseSupplies + storeRoom(v, 'supplies');
}

function storeRoom(v: Vehicle, holds: StoreDef['holds']): number {
  const stores = mountedParts(v, 'store').map((part) => partDef(part.defId) as StoreDef);
  return stores.filter((def) => def.holds === holds).reduce((sum, def) => sum + def.amount, 0);
}

function limpSpeedOf(world: World, v: Vehicle): number {
  return RULES.limpSpeed * (1 + skillEffect(world, v, 'driving', 'crawl'));
}

export function groundSpeed(s: VehicleStats, factor: number): number {
  return 1 - (1 - factor) * (1 - s.roughSkill) * (1 - s.roughCut);
}

export function maxTurn(s: VehicleStats, speed: number): number {
  if (speed < RULES.crawlSpeed) return s.turnSlow * Math.max(0, speed / RULES.crawlSpeed);
  const t = s.maxSpeed <= RULES.crawlSpeed ? 0 : (speed - RULES.crawlSpeed) / (s.maxSpeed - RULES.crawlSpeed);
  const k = Math.min(1, Math.max(0, t));
  return s.turnSlow + (s.turnFast - s.turnSlow) * k;
}

export function gunReach(world: World, v: Vehicle): number {
  return Math.max(RULES.arriveRadius, ...vehicleStats(world, v).weapons.map((mw) => mw.def.range));
}
