
import { offRoadWear } from './chassis-features';
import { ECONOMY } from '../data/goods';
import { partDef, type EngineDef, type PartDef, type PartKind, type ScannerDef, type ShieldDef, type UtilityDef, type UtilityEffect, type WeaponDef } from '../data/parts';
import { TERRAIN_TYPES, type TerrainTypeId } from '../data/terrain';
import { CONDITION, WEAR } from '../data/wear';
import { playerVehicle } from './damage';
import { corePart, coreParts, mountedParts } from './grid';
import { practice, regionOf } from './progress';
import { chance, randRange } from './rng';
import { tileAt } from './terrain';
import { isTowed } from './tow';
import type { PartInstance, Vehicle, World } from './types';
import { dist, type Vec } from './vec';
import { weatherOn } from './weather';

export function applyWear(world: World, wornAlready: ReadonlySet<string> = new Set()): void {
  for (const v of world.vehicles) if (!wornAlready.has(v.id)) wearAlong(world, v, v.trail);
  practiceRoughGround(world);
}

export function wearAlong(world: World, v: Vehicle, path: readonly Vec[]): void {
  const { distance, terrainWear } = pathWear(world, path);
  if (distance <= 0) return;
  const speedFactor = 1 + WEAR.speedWeight * v.speed;
  const weatherWear = weatherOn(world, v).wear;
  const oddsScale = distance * terrainWearOf(v, terrainWear) * speedFactor * weatherWear;
  const cab = corePart(v, 'cab').id;
  const floor = (id: string): number => (id === cab ? 1 : 0);

  for (const p of mountedParts(v).filter((p) => p.hp > 0)) {
    if (chance(world, Math.min(1, WEAR.chancePerTile * oddsScale))) damagePart(p, maxHp(p) * WEAR.hpShare, floor(p.id));
  }

  breakDown(world, v, oddsScale, floor);
  failDrive(world, v, oddsScale);
}

function terrainWearOf(v: Vehicle, terrainWear: number): number {
  return SMOOTHEST + Math.max(0, terrainWear - SMOOTHEST) * offRoadWear(v.chassisId);
}

function breakDown(world: World, v: Vehicle, oddsScale: number, floor: (id: string) => number): void {
  const part = strainedPart(world, mountedParts(v).filter((p) => p.hp > 0), WEAR.breakdownChancePerTile * oddsScale);
  if (!part) return;
  damagePart(part, Math.round(maxHp(part) * WEAR.breakdownHpShare), floor(part.id));
  world.events.push({ t: 'breakdown', vehicle: v.id, part: part.id });
}

function failDrive(world: World, v: Vehicle, oddsScale: number): void {
  const engine = mountedParts(v, 'engine')[0];
  const working = [engine, corePart(v, 'transmission')].filter((p): p is PartInstance => p !== undefined && p.hp > 0);
  const part = strainedPart(world, working, WEAR.failureChancePerTile * oddsScale);
  if (!part) return;
  damagePart(part, part.hp, 0);
  world.events.push({ t: 'breakdown', vehicle: v.id, part: part.id });
}

function strainedPart(world: World, working: PartInstance[], worstOdds: number): PartInstance | null {
  if (working.length === 0) return null;
  const strains = working.map(strain);
  const mean = strains.reduce((a, s) => a + s, 0) / strains.length;
  if (!chance(world, Math.min(1, worstOdds * mean))) return null;
  let pick = randRange(world, 0, mean * strains.length);
  for (const [i, s] of strains.entries()) {
    pick -= s;
    if (pick < 0) return working[i];
  }
  return working[working.length - 1];
}

function strain(part: PartInstance): number {
  return WEAR.freshStrain + (1 - WEAR.freshStrain) * (1 - part.hp / maxHp(part));
}

export function tendParts(v: Vehicle): void {
  for (const part of mountedParts(v)) if (!isJunk(part)) restorePart(part, maxHp(part));
}

function pathWear(world: World, path: readonly Vec[]): { distance: number; terrainWear: number } {
  let distance = 0;
  let weighted = 0;
  for (const { len, type } of segmentsOf(world, path)) {
    distance += len;
    weighted += len * TERRAIN_TYPES[type].wear;
  }
  return { distance, terrainWear: distance > 0 ? weighted / distance : 0 };
}

function segmentsOf(world: World, trail: readonly Vec[]): { len: number; type: TerrainTypeId }[] {
  const out: { len: number; type: TerrainTypeId }[] = [];
  for (let i = 1; i < trail.length; i++) {
    const len = dist(trail[i - 1], trail[i]);
    if (len <= 0) continue;
    const mid = { x: (trail[i - 1].x + trail[i].x) / 2, y: (trail[i - 1].y + trail[i].y) / 2 };
    out.push({ len, type: world.terrain.types[tileAt(world.terrain, mid)] });
  }
  return out;
}

const GROUND_WEARS = Object.values(TERRAIN_TYPES).map((t) => t.wear);
const SMOOTHEST = Math.min(...GROUND_WEARS);
const ROUGHEST = Math.max(...GROUND_WEARS);

function roughness(type: TerrainTypeId): number {
  return (TERRAIN_TYPES[type].wear - SMOOTHEST) / (ROUGHEST - SMOOTHEST);
}

function practiceRoughGround(world: World): void {
  if (isTowed(world)) return;
  let tiles = 0;
  let weighted = 0;
  for (const { len, type } of segmentsOf(world, playerVehicle(world).trail)) {
    const rough = roughness(type);
    tiles += len;
    weighted += len * rough;
  }
  if (tiles > 0) practice(world, 'roughTiles', tiles, weighted / tiles, regionOf(playerVehicle(world).pos));
}

export function maxHp(part: PartInstance): number {
  return Math.round(partDef(part.defId).hp * worse(part.wear));
}

function worse(steps: number): number {
  return 1 - CONDITION.stepLoss * steps;
}

function costlier(steps: number): number {
  return 1 + CONDITION.stepLoss * steps;
}

type Worn<D extends PartDef> = (def: D, hp: number, steps: number) => D;

const wornWeapon: Worn<WeaponDef> = (def, hp, steps) => {
  const keep = worse(steps);
  const round = { ...def.round, damage: def.round.damage * keep, pen: def.round.pen * keep };
  const line = def.line && { ...def.line };
  return { ...def, hp, round, classes: [...def.classes], ...(line && { line }), range: def.range * keep, spread: def.spread * costlier(steps) };
};

const wornEngine: Worn<EngineDef> = (def, hp, steps) => ({
  ...def,
  hp,
  speedBonus: def.speedBonus - CONDITION.speedLoss.speedBonus * steps,
  accelBonus: def.accelBonus - CONDITION.speedLoss.accelBonus * steps,
  capacity: def.capacity * worse(steps),
  fuelMult: def.fuelMult * costlier(steps),
  heat: def.heat * costlier(steps),
});

const wornShield: Worn<ShieldDef> = (def, hp, steps) => ({ ...def, hp, armor: def.armor * worse(steps), blastArmor: def.blastArmor * worse(steps) });

const wornScanner: Worn<ScannerDef> = (def, hp, steps) => ({ ...def, hp, range: def.range * worse(steps) });

const wornUtility: Worn<UtilityDef> = (def, hp, steps) => ({ ...def, hp, reload: wornReloadTurns(def.reload, steps), effect: wornEffect(def.effect, steps) });

function wornEffect(effect: UtilityEffect, steps: number): UtilityEffect {
  return effect.type === 'battery' ? { ...effect, power: effect.power * worse(steps) } : effect;
}

const WORN: Partial<Record<PartKind, Worn<PartDef>>> = {
  weapon: wornWeapon as Worn<PartDef>,
  engine: wornEngine as Worn<PartDef>,
  armor: wornShield as Worn<PartDef>,
  accessory: wornShield as Worn<PartDef>,
  scanner: wornScanner as Worn<PartDef>,
  utility: wornUtility as Worn<PartDef>,
};

export function wornDef<T extends PartDef>(part: PartInstance): T {
  const def = partDef(part.defId);
  const hp = maxHp(part);
  const worn = WORN[def.kind];
  return (worn ? worn(def, hp, part.wear) : { ...def, hp }) as T;
}

export function wornTurns(turns: number, steps: number): number {
  return Math.ceil((turns * (100 + CONDITION.reloadPercent * steps)) / 100);
}

function wornReloadTurns(reload: number | null, steps: number): number | null {
  return reload === null ? null : wornTurns(reload, steps);
}

export function isJunk(part: PartInstance): boolean {
  return part.wear > CONDITION.maxWear;
}

export function damagePart(part: PartInstance, amount: number, floor: number): void {
  if (!(amount >= 0) || !(floor >= 0)) throw new Error(`Bad damage ${amount} with floor ${floor} on ${part.id}`);
  const wasWorking = part.hp > 0;
  part.hp = Math.min(part.hp, Math.max(floor, part.hp - amount));
  if (!wasWorking || part.hp > 0) return;
  part.wear = partDef(part.defId).kind === 'core' ? Math.min(CONDITION.maxWear, part.wear + 1) : part.wear + 1;
}

export function setStartHp(part: PartInstance, share: number): void {
  if (!(share > 0 && share <= 1)) throw new Error(`Start HP share ${share} for ${part.id} is outside (0, 1]`);
  if (part.hp !== maxHp(part)) throw new Error(`${part.id} is not fresh`);
  damagePart(part, part.hp - Math.round(maxHp(part) * share), 1);
}

export function restorePart(part: PartInstance, hp: number): void {
  const next = Math.min(maxHp(part), hp);
  if (next < part.hp) throw new Error(`Restore of ${part.id} to ${hp} HP would lower it from ${part.hp}`);
  if (part.hp === 0 && next > 0 && isJunk(part)) throw new Error(`${part.defId} is junk and cannot be rebuilt`);
  part.hp = next;
}

export function carryHp(part: PartInstance, hp: number): void {
  const floor = isJunk(part) ? 0 : 1;
  part.hp = Math.min(maxHp(part), Math.max(floor, hp));
}

export function rebuildJunk(part: PartInstance): void {
  const name = part.defId;
  if (!isJunk(part)) throw new Error(`${name} is not junk`);
  if (part.rebuilt) throw new Error(`${name} was rebuilt before`);
  part.wear = CONDITION.maxWear;
  part.rebuilt = true;
  part.hp = maxHp(part);
}

export function scrapPatchPart(part: PartInstance, share: number): void {
  if (isJunk(part)) part.wear = CONDITION.maxWear;
  part.hp = Math.max(part.hp, Math.ceil(maxHp(part) * share));
}

export function wearFactor(wear: number): number {
  const table = CONDITION.valueFactor;
  const lo = Math.min(Math.floor(wear), table.length - 1);
  const hi = Math.min(lo + 1, table.length - 1);
  const frac = Math.min(1, wear - lo);
  return table[lo] * (1 - frac) + table[hi] * frac;
}

export function scrapValue(part: PartInstance): number {
  return ECONOMY.scrapPerKg * partDef(part.defId).mass;
}

export function partValue(part: PartInstance): number {
  if (isJunk(part)) return scrapValue(part);
  return partDef(part.defId).value * wearFactor(part.wear);
}

export function isRelic(part: PartInstance): boolean {
  return partDef(part.defId).kind === 'relic';
}

export function carriedSpare(v: Vehicle): PartInstance | null {
  const item = v.items.find((it) => it.kind === 'part' && partDef(it.part.defId).kind === 'spare');
  return item?.kind === 'part' ? item.part : null;
}

export function damagedWheels(v: Vehicle): PartInstance[] {
  return coreParts(v, 'wheel').filter((wheel) => wheel.hp < maxHp(wheel));
}

export function spareTarget(v: Vehicle): PartInstance | null {
  return damagedWheels(v).sort((a, b) => a.hp / maxHp(a) - b.hp / maxHp(b))[0] ?? null;
}

export function fitSpare(v: Vehicle, wheelId: string, spareId: string): void {
  const wheel = coreParts(v, 'wheel').find((p) => p.id === wheelId);
  if (!wheel) throw new Error(`No wheel ${wheelId} on ${v.id}`);
  if (!v.items.some((it) => it.kind === 'part' && it.part.id === spareId && partDef(it.part.defId).kind === 'spare')) throw new Error(`No spare ${spareId} on ${v.id}`);
  wheel.hp = maxHp(wheel);
  v.items = v.items.filter((it) => !(it.kind === 'part' && it.part.id === spareId));
}
