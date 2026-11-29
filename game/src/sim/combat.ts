
import { reportLostTruck } from './road-news';
import { onCall } from "./dialogue";
import { aimAt } from "./parley";
import { CHAOS_HIGHWAY } from '../data/modes';
import { gaveUp, isDefeated, isKnockedOut, knockOutNpc } from './defeat';
import { RULES } from '../data/rules';
import { PHYSICS } from '../data/physics';
import { filledLanes, heldPart, lanePoint, partLane, planBlast, planLane, sideToward, spansHold, walkLane, type FireSpan, type PartHit, type Round, type Side } from './armor';
import { damagePart, haulerOf, isPlayerTruck, playerVehicle, wholeDamage } from './damage';
import { presentedSpan, reachMeters, unitPose } from './rig';
import { rollCabKnock, cabDamageThisTurn } from "./cab-knock";
import { corePart, itemBulk, mountedItems, mountedParts } from './grid';
import { practice, skillEffect, vehicleHasPerk } from './progress';
import { canVehicleSee, hasLineOfFire } from './vision';
import { createWreckSalvage, removeStocks } from './salvage';
import { STATE_TURNS } from '../data/npcs';
import { addState, boundTo, endState, feudData, stateOf, strayData } from './states';
import { isOnRope, towHeldBy } from './tow';
import { combatStatesOf, followingOf } from './companies';
import { getResources } from './resources';
import { chance, gauss, randInt, randRange } from './rng';
import { sampleWeighted } from './npc-loadout';
import { vehicleMass } from './mass';
import { nimbleSpread } from './chassis-features';
import { gunReach, vehicleStats, weaponOn, type MountedWeapon } from './stats';
import { NPC_BEHAVIOR } from '../data/npc-behavior';
import type { WeaponDef } from '../data/parts';
import type { Aim, GameEvent, GunState, NpcActivity, Obstacle, PartInstance, ShotRound, Vehicle, VehicleHits, World } from './types';
import { digCrater } from './craters';
import { weatherOn } from './weather';
import { smokeCrosses } from './hazards';
import { SMOKE } from '../data/utilities';
import { isShutDown } from './utility';
import { attachLine } from './harpoon';
import { angleDiff, bearing, clamp, dist, DEG, type Vec } from './vec';
import { damageScale, modeRules } from './settings';
import { attacks, hostileFrom, huntsAsPrey, isAlly, noteDefeat, reportIncident } from "./relations";
import type { CrashFault } from "./crash-contact";

export type FireBlock =
  | "disabled"
  | "cooldown"
  | "empty"
  | "range"
  | "arc"
  | "blocked"
  | "noTarget"
  | "unseen"
  | "covered"
  | "talking"
  | "out"
  | "gaveUp"
  | "unmounted"
  | "shutDown"
  | "lineOut";

export { inFeud, inTruce } from "./relations";

function isOutOfFight(world: World, a: Vehicle, b: Vehicle): boolean {
  return isDefeated(a) || isDefeated(b) || isRopeShielded(world, a, b);
}

function isRopeShielded(world: World, a: Vehicle, b: Vehicle): boolean {
  if (!isOnRope(world, a.id) && !isOnRope(world, b.id)) return false;
  return towHeldBy(world, a.id)?.other !== b.id && towHeldBy(world, b.id)?.other !== a.id;
}

export function isHostile(world: World, a: Vehicle, b: Vehicle): boolean {
  if (a.id === b.id || isOutOfFight(world, a, b) || bothInWaves(world, a, b)) return false;
  return hostileFrom(world, a, b) || hostileFrom(world, b, a);
}

export function huntsForLoot(world: World, raider: Vehicle, target: Vehicle): boolean {
  return huntsAsPrey(world, raider, target) && !attacks(world, raider, target) && !attacks(world, target, raider);
}

function bothInWaves(world: World, a: Vehicle, b: Vehicle): boolean {
  return isGroupTruck(world, a) && isGroupTruck(world, b);
}

function preyOf(world: World, shooter: Vehicle): string | null {
  return isGroupTruck(world, shooter) ? groupPrey(world, shooter).id : null;
}

export type ShotSource = { def: WeaponDef };
export type AimedSource = ShotSource & { spans: readonly FireSpan[]; facing: number; unit: number };


export function inArc(shooter: Vehicle, mw: AimedSource, target: Vehicle): boolean {
  return inGunArc(shooter, mw, target) && clearOfTall(shooter, mw, target);
}

function inGunArc(shooter: Vehicle, src: AimedSource, target: Vehicle): boolean {
  const { arc } = src.def;
  if (arc >= 360) return true;
  const gun = unitPose(shooter, src.unit);
  return Math.abs(angleDiff(gun.heading + src.facing * DEG, bearing(gun.pos, target.pos))) <= (arc / 2) * DEG;
}

function clearOfTall(shooter: Vehicle, mw: AimedSource, target: Vehicle): boolean {
  const gun = unitPose(shooter, mw.unit);
  return spansHold(mw.spans, angleDiff(gun.heading, bearing(gun.pos, target.pos)) / DEG);
}

export function downBlock(v: Vehicle): FireBlock | null {
  if (!isKnockedOut(v)) return null;
  return gaveUp(v) ? "gaveUp" : "out";
}

export function fireBlock(
  world: World,
  shooter: Vehicle,
  mw: MountedWeapon,
  target: Vehicle | null,
): FireBlock | null {
  const down = downBlock(shooter);
  if (down) return down;
  if (isShutDown(world, shooter)) return "shutDown";
  return weaponBlock(mw) ?? lineBlock(world, shooter, mw) ?? (target ? targetBlock(world, shooter, mw, target) : "noTarget");
}

function lineBlock(world: World, shooter: Vehicle, mw: MountedWeapon): FireBlock | null {
  const out = mw.def.line && world.lines.some((l) => l.from === shooter.id && l.fromPart === mw.part.id);
  return out ? "lineOut" : null;
}

function weaponBlock(mw: MountedWeapon): FireBlock | null {
  if (mw.part.hp <= 0) return "disabled";
  const gun = gunOf(mw.part);
  if (gun.ammo <= 0) return "empty";
  if (gun.cooldown > 0) return "cooldown";
  return null;
}

export function gunOf(part: PartInstance): GunState {
  if (!part.gun) throw new Error(`Weapon part ${part.id} has no gun state`);
  return part.gun;
}

export function dropMagazine(part: PartInstance): void {
  const gun = gunOf(part);
  gun.ammo = 0;
  gun.reloadWork = 0;
}

export function tickGuns(world: World, fired: Set<string>): void {
  for (const v of world.vehicles)
    for (const part of mountedParts(v, "weapon")) tickGun(v, part, fired.has(part.id));
}

function worksReload(gun: GunState, def: WeaponDef, fired: boolean, cooling: boolean): boolean {
  if (fired || gun.ammo >= def.magazine) return false;
  return gun.ammo === 0 || !cooling;
}

function tickGun(v: Vehicle, part: PartInstance, fired: boolean): void {
  const def = weaponOn(v, part);
  const gun = gunOf(part);
  const cooling = gun.cooldown > 0;
  if (cooling) gun.cooldown--;
  if (!worksReload(gun, def, fired, cooling)) return;
  gun.reloadWork++;
  if (gun.reloadWork < def.reload) return;
  gun.ammo = def.magazine;
  gun.reloadWork = 0;
}

export function targetBlock(world: World, shooter: Vehicle, mw: AimedSource, target: Vehicle): FireBlock | null {
  if (onCall(world, shooter, target)) return "talking";
  if (!canVehicleSee(world, shooter, target.pos)) return "unseen";
  if (!hasLineOfFire(world, shooter.pos, target.pos)) return "covered";
  if (dist(shooter.pos, target.pos) > mw.def.range) return "range";
  return arcBlock(shooter, mw, target);
}

function arcBlock(shooter: Vehicle, mw: AimedSource, target: Vehicle): FireBlock | null {
  if (!inGunArc(shooter, mw, target)) return "arc";
  return clearOfTall(shooter, mw, target) ? null : "blocked";
}

export type HitOdds = {
  chance: number;
  bodyChance: number;
  damageChance: number;
  distance: number;
  width: number;
  halfAngle: number;
  spread: number;
  causes: {
    weapon: number;
    range: number;
    crossing: number;
    own: number;
    recoil: number;
    skill: number;
    weather: number;
    smoke: number;
    nimble: number;
    still: number;
  };
};

const M = PHYSICS.metersPerTile;
const KG_PER_TONNE = 1000;

function mps(tilesPerTurn: number): number {
  return (tilesPerTurn * M) / PHYSICS.turnSeconds;
}

export function velocityOf(v: Pick<Vehicle, 'speed' | 'heading'>): Vec {
  return { x: mps(v.speed) * Math.cos(v.heading), y: mps(v.speed) * Math.sin(v.heading) };
}

export function leadPoint(from: Vec, target: Pick<Vehicle, 'pos' | 'speed' | 'heading'>, speedMps: number): Vec {
  const finite = [from.x, from.y, target.pos.x, target.pos.y, target.speed, target.heading, speedMps].every(Number.isFinite);
  if (!finite || speedMps <= 0) throw new Error('leadPoint needs finite positions and a positive round speed');
  const v = velocityOf(target);
  const d = { x: (target.pos.x - from.x) * M, y: (target.pos.y - from.y) * M };
  const t = interceptTime(d, v, speedMps) ?? Math.hypot(d.x, d.y) / speedMps;
  return { x: target.pos.x + (v.x * t) / M, y: target.pos.y + (v.y * t) / M };
}

function interceptTime(d: Vec, v: Vec, s: number): number | null {
  const a = v.x * v.x + v.y * v.y - s * s;
  const b = 2 * (d.x * v.x + d.y * v.y);
  const c = d.x * d.x + d.y * d.y;
  if (Math.abs(a) < 1e-9) return b < 0 ? -c / b : null;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const times = [(-b - root) / (2 * a), (-b + root) / (2 * a)].filter((t) => t > 0);
  return times.length ? Math.min(...times) : null;
}

function across(shooter: Vehicle, target: Vehicle): Vec {
  const b = bearing(shooter.pos, target.pos);
  return { x: -Math.sin(b), y: Math.cos(b) };
}

export function presentedWidth(shooter: Pick<Vehicle, 'pos'>, target: Vehicle): number {
  return presentedSpan(target, shooter.pos);
}

function laneSign(side: Side): number {
  return side === "front" || side === "right" ? -1 : 1;
}

export function laneOfOffset(
  side: Side,
  width: number,
  lanes: number,
  offset: number,
): number {
  const f = 0.5 + (laneSign(side) * offset) / width;
  return clamp(Math.floor(f * lanes), 0, lanes - 1);
}

function laneCenter(
  side: Side,
  width: number,
  lanes: number,
  lane: number,
): number {
  return laneSign(side) * ((lane + 0.5) / lanes - 0.5) * width;
}

type Aiming = {
  side: Side;
  filled: number[];
  lanes: number;
  body: number;
  width: number;
  center: number;
  lane: number | null;
};

function bodyLanes(target: Vehicle, side: Side, aimed: number | null): number[] {
  const filled = filledLanes(target, side);
  return aimed === null || filled.includes(aimed) ? filled : [...filled, aimed].sort((a, b) => a - b);
}

export function aiming(shooter: Pick<Vehicle, 'pos'>, target: Vehicle, aim: Aim): Aiming {
  const side = sideToward(target, shooter.pos);
  const body = presentedWidth(shooter, target);
  if (aim === "body") {
    const filled = bodyLanes(target, side, null);
    return { side, filled, lanes: filled.length, body, width: body, center: 0, lane: null };
  }
  const item = mountedItems(target).find((it) => it.part.id === aim);
  if (!item) throw new Error(`${target.id} has no mounted part ${aim}`);
  const size = itemBulk(item);
  const cells = side === "front" || side === "rear" ? size.w : size.h;
  const aimed = partLane(target, aim, side);
  const filled = bodyLanes(target, side, aimed);
  const lanes = filled.length;
  const lane = filled.indexOf(aimed);
  return {
    side,
    filled,
    lanes,
    body,
    width: cells * RULES.cellMeters,
    center: laneCenter(side, body, lanes, lane),
    lane,
  };
}

function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
      t +
      0.254829592) *
      t *
      Math.exp(-x * x);
  return x < 0 ? -y : y;
}

function rawChance(o: Pick<HitOdds, "halfAngle" | "spread">): number {
  return erf(o.halfAngle / (o.spread * Math.SQRT2));
}

function landChance(
  center: number,
  sd: number,
  lo: number,
  hi: number,
): number {
  if (hi <= lo) return 0;
  return (
    (erf((hi - center) / (sd * Math.SQRT2)) -
      erf((lo - center) / (sd * Math.SQRT2))) /
    2
  );
}

function bodyChanceOf(
  a: Aiming,
  o: Pick<HitOdds, "chance" | "halfAngle" | "spread" | "distance">,
): number {
  const sd = o.spread * o.distance;
  const half = o.halfAngle * o.distance;
  const onBody = landChance(a.center, sd, -a.body / 2, a.body / 2);
  const onBoth = landChance(
    a.center,
    sd,
    Math.max(-a.body / 2, a.center - half),
    Math.min(a.body / 2, a.center + half),
  );
  const raw = rawChance(o);
  const promoted = raw < o.chance ? (o.chance - raw) / (1 - raw) : 0;
  return o.chance + (1 - promoted) * (onBody - onBoth);
}

export function hitOdds(
  world: World,
  shooter: Vehicle,
  src: ShotSource,
  target: Vehicle,
  aim: Aim,
): HitOdds {
  return oddsOf(world, shooter, src.def, target, aim, spreadCauses(world, shooter, src.def, target));
}

type Cause = keyof HitOdds["causes"];
export type ChanceStep = { cause: Cause; chance: number };

export function chanceSteps(world: World, shooter: Vehicle, src: ShotSource, target: Vehicle, aim: Aim): ChanceStep[] {
  const full = spreadCauses(world, shooter, src.def, target);
  const keys = Object.keys(full) as Cause[];
  const bySize = (x: Cause, y: Cause) => Math.abs(full[y]) - Math.abs(full[x]);
  const order = [...keys.filter((k) => full[k] > 0 && k !== "weapon").sort(bySize), ...keys.filter((k) => full[k] < 0).sort(bySize)];
  const causes = { ...Object.fromEntries(keys.map((k) => [k, 0])), weapon: full.weapon } as HitOdds["causes"];
  const step = (cause: Cause): ChanceStep => ({ cause, chance: oddsOf(world, shooter, src.def, target, aim, { ...causes }).damageChance });
  const steps = [step("weapon")];
  for (const k of order) {
    causes[k] = full[k];
    steps.push(step(k));
  }
  return steps;
}

function oddsOf(world: World, shooter: Vehicle, shot: WeaponDef, target: Vehicle, aim: Aim, causes: HitOdds["causes"]): HitOdds {
  const distance = shotDistance(shooter, target);
  const a = aiming(shooter, target, aim);
  const width = a.width;
  const halfAngle = width / (2 * distance);
  const spread = totalSpread(shot, causes);
  const chance = clamp(
    rawChance({ halfAngle, spread }),
    RULES.minHit,
    RULES.maxHit,
  );
  const bodyChance = bodyChanceOf(a, { chance, halfAngle, spread, distance });
  const odds = { chance, bodyChance, distance, width, halfAngle, spread, causes };
  const damageChance = damageChanceOf({ world, shooter, target, round: shot.round, stray: shot.stray, aim, a }, odds);
  return { ...odds, damageChance };
}

export function bodyHitChance(world: World, shooter: Vehicle, mw: MountedWeapon, target: Vehicle): number {
  const halfAngle = aiming(shooter, target, "body").width / (2 * shotDistance(shooter, target));
  const spread = totalSpread(mw.def, spreadCauses(world, shooter, mw.def, target));
  return clamp(rawChance({ halfAngle, spread }), RULES.minHit, RULES.maxHit);
}

function shotDistance(shooter: Vehicle, target: Vehicle): number {
  const distance = dist(shooter.pos, target.pos) * M;
  if (!(distance > 0)) throw new Error(`${shooter.id} and ${target.id} share a point`);
  return distance;
}

function totalSpread(shot: WeaponDef, causes: HitOdds["causes"]): number {
  const spread = Object.values(causes).reduce((sum, cause) => sum + cause, 0);
  if (!(spread > 0)) throw new Error(`Spread ${spread} of ${shot.id} is not positive`);
  return spread;
}

type Reach = {
  world: World;
  shooter: Vehicle;
  target: Vehicle;
  round: WeaponDef["round"];
  stray: number;
  aim: Aim;
  a: Aiming;
};
type Spread = Omit<HitOdds, "damageChance">;

function damageChanceOf(c: Reach, o: Spread): number {
  const onTruck = laneEntries(o, c.a).reduce((sum, p, i) => sum + p * laneReach(c, c.a.filled[i]), 0);
  return onTruck + offTruckReach(c, o);
}

function reachesAim(c: Reach, hits: { part: PartInstance; amount: number }[]): boolean {
  return hits.some((h) => wholeDamage(h.amount) > 0 && (c.aim === "body" || h.part.id === c.aim));
}

function clampShares(o: Spread): { raw: number; promoted: number; keep: number } {
  const raw = rawChance(o);
  return {
    raw,
    promoted: raw < o.chance ? (o.chance - raw) / (1 - raw) : 0,
    keep: raw > o.chance ? o.chance / raw : 1,
  };
}

function laneSpan(a: Aiming, lane: number): [number, number] {
  const c = laneCenter(a.side, a.body, a.lanes, lane);
  const half = a.body / a.lanes / 2;
  return [c - half, c + half];
}

function laneEntries(o: Spread, a: Aiming): number[] {
  const sd = o.spread * o.distance;
  const half = o.halfAngle * o.distance;
  const { raw, promoted, keep } = clampShares(o);
  const entries = Array.from({ length: a.lanes }, (_, lane) => {
    const [lo, hi] = laneSpan(a, lane);
    const inAim = landChance(a.center, sd, Math.max(lo, a.center - half), Math.min(hi, a.center + half));
    if (a.lane !== null) return (1 - promoted) * (landChance(a.center, sd, lo, hi) - inAim);
    return inAim * keep + Math.max(0, o.chance - raw) / a.lanes;
  });
  if (a.lane !== null) entries[a.lane] += o.chance;
  return entries;
}

function laneReach(c: Reach, lane: number): number {
  if (splashReaches(c, lanePoint(c.target, c.a.side, lane), lane)) return 1;
  const walks = (crit: boolean) => Number(reachesAim(c, planLane(c.target, c.a.side, lane, directRound(c.world, c.round, crit))));
  return (1 - RULES.critChance) * walks(false) + RULES.critChance * walks(true);
}

function splashReaches(c: Reach, point: Vec, skip: number | null): boolean {
  if (c.round.splashRadius <= 0) return false;
  const struck = skip === null ? null : (heldPart(c.target, c.a.side, skip)?.id ?? null);
  return reachesAim(c, planBlast(c.target, point, c.round.splashRadius, splashRound(c.world, c.round), struck));
}

const OFF_TRUCK_STEPS = 64;

function offTruckReach(c: Reach, o: Spread): number {
  if (c.round.splashRadius <= 0) return 0;
  const edge = c.a.body / 2;
  const step = (reachMeters(c.target.chassisId) + c.round.splashRadius - edge) / OFF_TRUCK_STEPS;
  let sum = 0;
  for (const sign of [-1, 1])
    for (let i = 0; i < OFF_TRUCK_STEPS; i++) {
      const x0 = edge + i * step;
      sum += offTruckChance(o, c.a, sign, x0, x0 + step) * missReach(c, sign * (x0 + step / 2));
    }
  return sum;
}

function offTruckChance(o: Spread, a: Aiming, sign: number, x0: number, x1: number): number {
  const sd = o.spread * o.distance;
  const half = o.halfAngle * o.distance;
  const { promoted, keep } = clampShares(o);
  const [lo, hi] = sign > 0 ? [x0, x1] : [-x1, -x0];
  const inAim = landChance(a.center, sd, Math.max(lo, a.center - half), Math.min(hi, a.center + half));
  const missed = (1 - promoted) * (landChance(a.center, sd, lo, hi) - inAim);
  const edge = a.body / 2;
  const [dLo, dHi] = sign > 0 ? [a.center + x0 - edge, a.center + x1 - edge] : [a.center - (x1 - edge), a.center - (x0 - edge)];
  const pushed = (1 - keep) * landChance(a.center, sd, Math.max(dLo, a.center - half), Math.min(dHi, a.center + half));
  return missed + pushed;
}

function missReach(c: Reach, offset: number): number {
  const miss = missPoint(c.shooter.pos, c.target.pos, offset);
  const own = Number(splashReaches(c, miss, null));
  const candidates = strayCandidates(c.world, c.shooter, c.target, miss);
  if (candidates.length === 0) return own;
  return (1 - c.stray) * own + c.stray * strayReach(c, candidates);
}

function strayReach(c: Reach, candidates: { value: Vehicle; weight: number }[]): number {
  const total = candidates.reduce((sum, x) => sum + x.weight, 0);
  return candidates.reduce((sum, { value: victim, weight }) => {
    const side = sideToward(victim, c.shooter.pos);
    const filled = filledLanes(victim, side);
    const lanes = filled.map((lane) => Number(splashReaches(c, lanePoint(victim, side, lane), null)));
    return sum + (weight / total) * (lanes.reduce((a, b) => a + b, 0) / filled.length);
  }, 0);
}

function spreadCauses(world: World, shooter: Vehicle, shot: WeaponDef, target: Vehicle): HitOdds["causes"] {
  const weapon = shot.spread * DEG;
  const n = across(shooter, target);
  const targetV = velocityOf(target);
  const shooterV = velocityOf(shooter);
  const rel = { x: targetV.x - shooterV.x, y: targetV.y - shooterV.y };
  const steady = vehicleHasPerk(world, shooter, "steadyAim");
  const base = {
    weapon,
    range: weapon * RULES.rangeFalloff[shot.tier] * (dist(shooter.pos, target.pos) / shot.range) ** 2,
    skill: -weapon * skillEffect(world, shooter, "perception", "spread"),
    crossing: (RULES.leadError * Math.abs(rel.x * n.x + rel.y * n.y)) / shot.round.speed,
    own: steady ? 0 : RULES.shake * shot.shake * mps(Math.abs(shooter.speed)),
    recoil: (shot.recoil * DEG) / (vehicleMass(shooter) / KG_PER_TONNE),
    weather: vehicleHasPerk(world, shooter, "stormRider") ? 0 : weatherOn(world, shooter).spread,
    smoke: smokeCrosses(world, shooter.pos, target.pos) ? SMOKE.spread : 0,
    nimble: Math.abs(target.speed) > RULES.stillSpeed ? nimbleSpread(target.chassisId) : 0,
  };
  const sum = Object.values(base).reduce((a, cause) => a + cause, 0);
  const still = Math.abs(target.speed) < RULES.stillSpeed ? -sum * (1 - RULES.stillSpread) : 0;
  return { ...base, still };
}

export function rollRound(world: World, o: HitOdds, a: Aiming): Roll {
  return { ...rollAim(world, o, a), crit: chance(world, RULES.critChance) };
}

function rollAim(
  world: World,
  o: HitOdds,
  a: Aiming,
): { hit: boolean; error: number } {
  const raw = rawChance(o);
  const error = gauss(world) * o.spread;
  const hit = Math.abs(error) < o.halfAngle;
  if (raw > o.chance && hit && !chance(world, o.chance / raw)) {
    const sign = error < 0 ? -1 : 1;
    return {
      hit: false,
      error:
        sign * (Math.abs(error) + (a.body / 2 - sign * a.center) / o.distance),
    };
  }
  if (raw < o.chance && !hit && chance(world, (o.chance - raw) / (1 - raw)))
    return { hit: true, error: randRange(world, -o.halfAngle, o.halfAngle) };
  return { hit, error };
}

type Roll = { hit: boolean; error: number; crit: boolean };
export type Shot = {
  shooter: Vehicle;
  mw: MountedWeapon;
  target: Vehicle;
  aim: Aim;
  odds: HitOdds;
  aiming: Aiming;
  rolls: Roll[];
};

export function fireWeapons(world: World): void {
  const shots: Shot[] = [];
  for (const shooter of world.vehicles) {
    for (const mw of vehicleStats(world, shooter).weapons) {
      const order = shooter.weaponOrders[mw.part.id];
      if (!order) continue;
      const target =
        world.vehicles.find((x) => x.id === order.targetId) ?? null;
      if (fireBlock(world, shooter, mw, target) !== null) continue;
      const odds = hitOdds(world, shooter, mw, target!, order.aim);
      const a = aiming(shooter, target!, order.aim);
      const rolls = Array.from({ length: mw.def.rounds }, () =>
        rollRound(world, odds, a),
      );
      shots.push({
        shooter,
        mw,
        target: target!,
        aim: order.aim,
        odds,
        aiming: a,
        rolls,
      });
    }
  }
  for (const s of shots) applyShot(world, s);
  tickGuns(world, new Set(shots.map((s) => s.mw.part.id)));
}

export function spendShot(world: World, s: Shot): void {
  const gun = gunOf(s.mw.part);
  gun.cooldown = s.mw.def.cooldown;
  gun.ammo--;
  gun.reloadWork = 0;
  if (gun.ammo === 0) world.events.push({ t: "empty", vehicle: s.shooter.id, weapon: s.mw.part.id });
}

function applyShot(world: World, s: Shot): void {
  spendShot(world, s);
  noteAttack(world, s.shooter, s.target, !isHostile(world, s.target, s.shooter));
  const rounds = s.rolls.map((roll) => resolveRound(world, s, roll));
  const event = { t: "shot" as const, shooter: s.shooter.id, weapon: s.mw.part.id, target: s.target.id, aim: s.aim, chance: s.odds.chance, damageChance: s.odds.damageChance, side: s.aiming.side, rounds };
  for (const id of shotDamage(event).keys()) vehicleById(world, id).lastHitBy = s.shooter.id;
  noteStray(world, s, event);
  practiceHits(world, s);
  tieLine(world, s, rounds);
  world.events.push(event);
}

export function tieLine(world: World, s: Shot, rounds: ShotRound[]): void {
  const line = s.mw.def.line;
  const k = rounds.findIndex((r) => r.struck === s.target.id);
  if (!line || k < 0) return;
  const lane = enteredLane(s.aiming, s.rolls[k], rounds[k].offset);
  const held = lane === null ? null : heldPart(s.target, s.aiming.side, lane);
  if (held) attachLine(world, { from: s.shooter, fromPart: s.mw.part.id, to: s.target, toPart: held.id }, line.turns);
}

export function shotDamage(e: { rounds: ShotRound[] }): Map<string, PartHit[]> {
  const out = new Map<string, PartHit[]>();
  const add = (id: string, hits: PartHit[]) => { if (hits.length > 0) out.set(id, [...(out.get(id) ?? []), ...hits]); };
  for (const r of e.rounds) {
    if (r.struck) add(r.struck, r.hits);
    for (const b of r.blast) add(b.vehicle, b.hits);
  }
  return out;
}

export function turnPartHits(world: World, events: readonly GameEvent[] = world.events): Map<string, PartHit[]> {
  const out = new Map<string, PartHit[]>();
  const add = (id: string, hits: PartHit[]) => { if (hits.length > 0) out.set(id, [...(out.get(id) ?? []), ...hits]); };
  for (const e of events) for (const [id, hits] of eventHits(e)) add(id, hits);
  return out;
}

export function crashOnly(world: World, vehicleId: string): boolean {
  let crashed = false;
  for (const e of world.events) {
    if (e.t === "caltrops" && e.vehicle === vehicleId && e.hits.length > 0) return false;
    for (const [id, hits] of eventHits(e)) {
      if (id !== vehicleId || hits.length === 0) continue;
      if (e.t !== "collision") return false;
      crashed = true;
    }
  }
  return crashed;
}

function eventHits(e: GameEvent): [string, PartHit[]][] {
  if (e.t === "shot") return [...shotDamage(e)];
  if (e.t === "collision") return [[e.a, e.hitsA], [e.b, e.hitsB]];
  if (e.t === "claymore") return [[e.other, e.hits], [e.vehicle, e.selfHits]];
  if (e.t === "claymoreCookOff") return [[e.vehicle, e.hits]];
  return [];
}

export function beatenBy(world: World, v: Vehicle): string {
  vehicleById(world, v.id);
  let best: string | null = null;
  let most = 0;
  for (const [source, damage] of damageBySource(world, v.id)) {
    if (damage > most) {
      best = source;
      most = damage;
    }
  }
  return best ?? v.lastHitBy ?? "unknown";
}

function damageBySource(world: World, id: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of world.events) {
    const blow = blowOn(world, e, id);
    const damage = blow ? blow.hits.reduce((sum, h) => sum + h.damage, 0) : 0;
    if (blow && damage > 0) out.set(blow.source, (out.get(blow.source) ?? 0) + damage);
  }
  return out;
}

type Blow = { source: string; hits: PartHit[] };

function blowOn(world: World, e: GameEvent, id: string): Blow | null {
  if (e.t === "shot") return { source: e.shooter, hits: hitsOn(e, id) };
  if (e.t === "collision") return crashBlowOn(world, e, id);
  return utilityBlowOn(e, id);
}

function utilityBlowOn(e: GameEvent, id: string): Blow | null {
  if (e.t === "claymore") return e.other === id ? { source: e.vehicle, hits: e.hits } : null;
  return e.t === "caltrops" && e.vehicle === id ? { source: e.source, hits: e.hits } : null;
}

function hitsOn(e: { rounds: ShotRound[] }, id: string): PartHit[] {
  return shotDamage(e).get(id) ?? [];
}

function crashBlowOn(world: World, e: Extract<GameEvent, { t: "collision" }>, id: string): Blow | null {
  if (e.b === id) return { source: e.a, hits: e.hitsB };
  if (e.a !== id || !isTruckId(world, e.b)) return null;
  return { source: e.b, hits: e.hitsA };
}

function isTruckId(world: World, id: string): boolean {
  return world.vehicles.some((o) => o.id === id) || world.removed.some((o) => o.id === id);
}

function vehicleById(world: World, id: string): Vehicle {
  const v = world.vehicles.find((x) => x.id === id);
  if (!v) throw new Error(`No vehicle ${id}`);
  return v;
}

export type Landing = { struck: Vehicle | null; lane: number | null; hits: PartHit[]; point: Vec };

function resolveRound(world: World, s: Shot, roll: Roll): ShotRound {
  const offset = s.aiming.center + roll.error * s.odds.distance;
  const landing = landRound(world, s, roll, offset);
  const hit = landing.struck?.id === s.target.id;
  const blast = explode(world, s.mw.def.round, landing);
  const burst = burstPoint(world, s.mw.def.round, landing);
  return { hit, crit: hit && roll.crit, offset, struck: landing.struck?.id ?? null, hits: landing.hits, blast, burst };
}

export function burstPoint(world: World, r: WeaponDef["round"], landing: Landing): Vec | null {
  if (landing.struck !== null || r.splashRadius <= 0) return null;
  if (r.craterRadius > 0) digCrater(world, landing.point, r.craterRadius);
  return { ...landing.point };
}

function landRound(world: World, s: Shot, roll: Roll, offset: number): Landing {
  const lane = enteredLane(s.aiming, roll, offset);
  if (lane === null) return strayRound(world, s, missPoint(s.shooter.pos, s.target.pos, offset));
  const hits = walkLane(world, s.target, s.aiming.side, lane, directRound(world, s.mw.def.round, roll.crit));
  return { struck: s.target, lane, hits, point: lanePoint(s.target, s.aiming.side, lane) };
}

function enteredLane(a: Aiming, roll: Roll, offset: number): number | null {
  if (!roll.hit && Math.abs(offset) >= a.body / 2) return null;
  return a.filled[roll.hit && a.lane !== null ? a.lane : laneOfOffset(a.side, a.body, a.lanes, offset)];
}

export function directRound(world: World, r: WeaponDef["round"], crit: boolean): Round {
  const k = crit ? { damage: RULES.critDamage, pen: RULES.critPen } : { damage: 1, pen: 1 };
  return { damage: r.damage * k.damage * RULES.weaponDamage * damageScale(world), pen: r.pen * k.pen, blast: r.blast, armorShare: r.armorShare };
}

function splashRound(world: World, r: WeaponDef["round"]): Round {
  return { damage: r.splashDamage * RULES.weaponDamage * damageScale(world), pen: r.splashPen, blast: true, armorShare: r.armorShare };
}

export function roundDamage(world: World, def: WeaponDef): number {
  return directRound(world, def.round, false).damage;
}

function strayRound(world: World, s: Shot, miss: Vec): Landing {
  const victim = strayVictim(world, s, miss);
  if (!victim) return { struck: null, lane: null, hits: [], point: miss };
  const side = sideToward(victim, s.shooter.pos);
  const filled = filledLanes(victim, side);
  const lane = filled[randInt(world, 0, filled.length - 1)];
  const r = s.mw.def.round;
  const hits = walkLane(world, victim, side, lane, directRound(world, r, false));
  return { struck: victim, lane, hits, point: lanePoint(victim, side, lane) };
}

export function missPoint(from: Vec, target: Vec, offset: number): Vec {
  if (from.x === target.x && from.y === target.y) throw new Error('missPoint needs a shooter apart from its target');
  const b = bearing(from, target);
  return { x: target.x - (Math.sin(b) * offset) / M, y: target.y + (Math.cos(b) * offset) / M };
}

function strayVictim(world: World, s: Shot, miss: Vec): Vehicle | null {
  const candidates = strayCandidates(world, s.shooter, s.target, miss);
  if (candidates.length === 0 || !chance(world, s.mw.def.stray)) return null;
  return sampleWeighted(world, candidates);
}

function strayCandidates(world: World, shooter: Vehicle, target: Vehicle, miss: Vec): { value: Vehicle; weight: number }[] {
  const reach = RULES.stray.reach;
  const len = dist(shooter.pos, miss);
  const dir = { x: (miss.x - shooter.pos.x) / len, y: (miss.y - shooter.pos.y) / len };
  return world.vehicles
    .filter((v) => v.id !== shooter.id && v.id !== target.id)
    .map((v) => ({ value: v, weight: reach - lineOffset(shooter.pos, dir, len + reach, v.pos) }))
    .filter((c) => c.weight > 0);
}

function lineOffset(a: Vec, dir: Vec, len: number, p: Vec): number {
  const rel = { x: p.x - a.x, y: p.y - a.y };
  const along = rel.x * dir.x + rel.y * dir.y;
  if (along < 0 || along > len) return Infinity;
  return Math.abs(rel.x * dir.y - rel.y * dir.x);
}

export function explode(world: World, r: WeaponDef["round"], landing: Landing): VehicleHits[] {
  if (r.splashRadius <= 0) return [];
  const out: VehicleHits[] = [];
  for (const v of world.vehicles) {
    const hits = blastTruck(world, v, landing.point, r.splashRadius, splashRound(world, r), struckPart(landing, v));
    if (hits.length > 0) out.push({ vehicle: v.id, hits });
  }
  return out;
}

function struckPart(landing: Landing, v: Vehicle): string | null {
  if (v.id !== landing.struck?.id || landing.hits.length === 0) return null;
  return landing.hits[0].part;
}

export function blastTruck(world: World, v: Vehicle, p: Vec, radius: number, round: Round, skip: string | null): PartHit[] {
  return planBlast(v, p, radius, round, skip).map((h) => ({ part: h.part.id, damage: damagePart(world, v, h.part, h.amount) }));
}

export function practiceHits(world: World, s: Shot): void {
  practiceLandedHits(world, s.shooter.id, s.target.id, s.rolls.filter(roll => roll.hit).length, s.odds.chance);
}

export function practiceLandedHits(world: World, shooter: string, target: string, hits: number, chance: number): void {
  if (shooter !== world.player.vehicleId) return;
  if (hits > 0) practice(world, 'hit', hits, 1 - chance, target);
}

function escortSees(world: World, v: Vehicle, shooter: Vehicle, target: Vehicle): boolean {
  return followingOf(world, v)?.other === target.id && canVehicleSee(world, v, shooter.pos);
}

function engage(world: World, aggressor: Vehicle, target: Vehicle): void {
  const held = stateOf(world, "combat", aggressor.id, target.id);
  if (held) held.turnsLeft = STATE_TURNS.combat;
  else addState(world, "combat", aggressor.id, target.id, { kind: "none" });
}

export function fightsAgainst(world: World, aggressor: Vehicle, target: Vehicle): boolean {
  return stateOf(world, "combat", aggressor.id, target.id) !== null;
}

export function inCombat(world: World, v: Vehicle): boolean {
  return combatStatesOf(world, v.id).length > 0;
}

export function inCombatWith(world: World, a: Vehicle, b: Vehicle): boolean {
  return combatStatesOf(world, a.id).some((s) => s.holder === b.id || s.other === b.id);
}

export function inCombatWithOther(world: World, v: Vehicle, otherId: string): boolean {
  return combatStatesOf(world, v.id).some((s) => (s.holder === v.id ? s.other : s.holder) !== otherId);
}

export function combatFoesOf(world: World, v: Vehicle): string[] {
  return combatStatesOf(world, v.id).map((s) => (s.holder === v.id ? s.other : s.holder));
}

export function awakeFoesOf(world: World, v: Vehicle): Vehicle[] {
  return combatFoesOf(world, v).map((id) => world.vehicles.find((x) => x.id === id)).filter((x): x is Vehicle => x !== undefined && !isDefeated(x));
}

export function combatTurnsLeft(world: World, v: Vehicle): number | null {
  const left = combatStatesOf(world, v.id).map((s) => s.turnsLeft ?? 0);
  return left.length > 0 ? Math.max(...left) : null;
}

export type HuntGaps = ReadonlyMap<string, number>;

export function huntGaps(world: World): HuntGaps {
  const gaps = new Map<string, number>();
  for (const v of world.vehicles) {
    const id = fightTargetId(v);
    const target = id ? world.vehicles.find((t) => t.id === id) : undefined;
    if (target) gaps.set(v.id, dist(v.pos, target.pos));
  }
  return gaps;
}

export function noteEngagements(world: World, gaps: HuntGaps): void {
  for (const v of world.vehicles) {
    const target = huntedTarget(world, v);
    if (target && closesIn(world, v, target, gaps.get(v.id))) engage(world, v, target);
  }
}

export function engageInSight(world: World, v: Vehicle): void {
  const target = huntedTarget(world, v);
  if (target) engage(world, v, target);
}

function closesIn(world: World, v: Vehicle, target: Vehicle, before: number | undefined): boolean {
  const gap = dist(v.pos, target.pos);
  return gap <= gunReach(world, v) || (before !== undefined && before - gap >= NPC_BEHAVIOR.closeInTiles);
}

function fightTargetId(v: Vehicle): string | null {
  const top = v.brain?.goals.at(-1);
  return top?.kind === "fight" && !isKnockedOut(v) ? top.targetId ?? null : null;
}

export function engagedWith(world: World, a: Vehicle, b: Vehicle): boolean {
  return fightsAgainst(world, a, b) || fightsAgainst(world, b, a) || fightTargetId(a) === b.id || fightTargetId(b) === a.id;
}

function huntedTarget(world: World, v: Vehicle): Vehicle | null {
  const id = fightTargetId(v);
  const target = id ? world.vehicles.find((t) => t.id === id) : undefined;
  return target && isHostile(world, v, target) && canVehicleSee(world, v, target.pos) ? target : null;
}

function recordAttack(world: World, shooter: Vehicle, target: Vehicle): void {
  engage(world, shooter, target);
  for (const observer of world.vehicles) {
    if (!observer.brain || observer.id === shooter.id) continue;
    if (observer.id === target.id || escortSees(world, observer, shooter, target)) observer.brain.attackers[shooter.id] = false;
  }
}

export function noteAttack(world: World, attacker: Vehicle, victim: Vehicle, calm: boolean): void {
  recordAttack(world, attacker, victim);
  if (!calm) return;
  if (victim.brain && boundTo(world, attacker.id, victim.id)) addState(world, "revenge", victim.id, attacker.id, { kind: "none" });
  reportIncident(world, { aggressor: attacker, victim, deed: "attacked", victimFights: true });
}

export function noteStray(world: World, s: Shot, e: { rounds: ShotRound[] }): void {
  noteStrayHits(world, s.shooter, s.target.id, e);
}

export function noteStrayHits(world: World, shooter: Vehicle, target: string, e: { rounds: ShotRound[] }): void {
  for (const [id, hits] of shotDamage(e)) {
    if (id === target || id === shooter.id) continue;
    const damage = hits.reduce((sum, h) => sum + h.damage, 0);
    if (damage > 0) judgeStray(world, shooter, vehicleById(world, id), damage);
  }
}

export function judgeStray(world: World, shooter: Vehicle, victim: Vehicle, damage: number): void {
  if (isHostile(world, victim, shooter)) recordAttack(world, shooter, victim);
  else if (victim.brain && !isAlly(world, victim, shooter)) sumStray(world, shooter, victim, damage);
}


function sumStray(world: World, shooter: Vehicle, victim: Vehicle, damage: number): void {
  const held = stateOf(world, "strayFire", victim.id, shooter.id);
  const total = (held ? strayData(held).damage : 0) + damage;
  if (total < RULES.stray.feudDamage) {
    addState(world, "strayFire", victim.id, shooter.id, { kind: "strayFire", damage: total });
    return;
  }
  if (held) endState(world, held, "fulfilled");
  noteAttack(world, shooter, victim, true);
}

export function noteCollision(world: World, a: Vehicle, b: Vehicle, hitsA: PartHit[], hitsB: PartHit[], fault: CrashFault): void {
  if (towPair(world, a, b)) return;
  const calm = !isHostile(world, a, b);
  const attacks = ([[b, a, hitsA, fault.b], [a, b, hitsB, fault.a]] as const).filter(([, , hits]) => hits.some((h) => h.damage > 0));
  for (const [attacker, victim, , atFault] of attacks) {
    victim.lastHitBy = attacker.id;
    if (!calm) recordAttack(world, attacker, victim);
    else if (victim.brain && atFault) addState(world, 'grievance', victim.id, attacker.id, { kind: 'none' });
  }
}

function towPair(world: World, a: Vehicle, b: Vehicle): boolean {
  return stateOf(world, 'tow', a.id, b.id) !== null || stateOf(world, 'tow', b.id, a.id) !== null;
}

export function resolveDestroyed(world: World, settled: ReadonlySet<GameEvent> = new Set()): void {
  const events = world.events.filter(event => !settled.has(event));
  const shot = damagedByShots(events);
  for (const v of world.vehicles.filter((x) => x.faction !== "player")) {
    const fate = npcFate(world, v, shot, cabDamageThisTurn(world, v, events));
    if (fate === "dies") wreckVehicle(world, v);
    else if (fate === "knockedOut") knockOutNpc(world, v);
  }
  clearOldWrecks(world);
  settleAims(world);
}

export function settleAims(world: World): void {
  for (const v of world.vehicles) {
    for (const [wid, order] of Object.entries(v.weaponOrders)) {
      const target = world.vehicles.find((x) => x.id === order.targetId);
      if (!target) delete v.weaponOrders[wid];
      else if (order.aim !== "body" && !mountedItems(target).some((it) => it.part.id === order.aim)) order.aim = "body";
    }
  }
}

export function npcFate(world: World, v: Vehicle, shot: Set<string>, cabDamage?: number): "dies" | "knockedOut" | null {
  const fate = rolledFate(world, v, shot, cabDamage);
  return fate === "knockedOut" && !modeRules(world).npcKnockouts ? "dies" : fate;
}

function rolledFate(world: World, v: Vehicle, shot: Set<string>, cabDamage?: number): "dies" | "knockedOut" | null {
  if (getResources(world, v).health <= 0) return "dies";
  if (isDefeated(v)) return shot.has(v.id) ? "dies" : null;
  return corePart(v, "cab").hp > 0 ? cabKnockFate(world, v, cabDamage) : brokenCabFate(world);
}

function cabKnockFate(world: World, v: Vehicle, cabDamage?: number): "knockedOut" | null {
  return rollCabKnock(world, v, cabDamage) ? "knockedOut" : null;
}

function brokenCabFate(world: World): "dies" | "knockedOut" {
  return chance(world, RULES.npcDeathChance) ? "dies" : "knockedOut";
}

function damagedByShots(events: readonly GameEvent[]): Set<string> {
  const hurt = new Set<string>();
  for (const e of events) {
    if (e.t !== "shot") continue;
    if (e.rounds.some((r) => r.hits.some((h) => h.damage > 0))) hurt.add(e.target);
  }
  return hurt;
}

export function wreckVehicle(world: World, v: Vehicle): void {
  noteDefeat(world, v, true);
  const by = beatenBy(world, v);
  if (!isKnockedOut(v)) reportLostTruck(world, v, "destroyed");
  if (modeRules(world).looting) createWreckSalvage(world, v);
  world.vehicles = world.vehicles.filter((x) => x.id !== v.id);
  world.removed.push(v);
  world.obstacles = [...world.obstacles, {
    id: `wreck-${v.id}`,
    pos: { ...v.pos },
    r: vehicleStats(world, v).radius * RULES.wreckRadiusScale,
    kind: "wreck",
    hulk: { chassisId: v.chassisId, yaw: v.heading, ...(v.bend === undefined ? {} : { bend: v.bend }) },
  }];
  world.events.push({
    t: "destroyed",
    vehicle: v.id,
    by,
  });
}

const wreckIdsByObstacles = new WeakMap<readonly Obstacle[], string[]>();

function wreckIds(obstacles: readonly Obstacle[]): string[] {
  const known = wreckIdsByObstacles.get(obstacles);
  if (known) return known;
  const ids = obstacles.filter((o) => o.id.startsWith("wreck-")).map((o) => o.id);
  if (Object.isFrozen(obstacles)) wreckIdsByObstacles.set(obstacles, ids);
  return ids;
}

function clearOldWrecks(world: World): void {
  const kills = wreckIds(world.obstacles);
  const drop = new Set(kills.slice(0, Math.max(0, kills.length - RULES.maxKillWrecks)));
  if (drop.size > 0) {
    world.obstacles = world.obstacles.filter((o) => !drop.has(o.id));
    removeStocks(world, drop);
  }
}

function canNpcEngage(world: World, v: Vehicle, target: Vehicle): boolean {
  if (!v.brain) return true;
  if (atRunWar(world, v, target)) return true;
  if (target.id in v.brain.attackers && !robs(world, v, target)) return true;
  if (fleesFrom(v, target) && !robs(world, v, target) && fightsAgainst(world, target, v)) return true;
  return opensFireOn(v.brain.goals, target);
}

function atRunWar(world: World, a: Vehicle, b: Vehicle): boolean {
  return (isGroupTruck(world, a) && isPlayerTruck(world, b)) || (isGroupTruck(world, b) && isPlayerTruck(world, a));
}

function isGroupTruck(world: World, v: Vehicle): boolean {
  return world.chaosHighway !== null && world.chaosHighway.groups.some((g) => g.vehicles.includes(v.id));
}

export function groupPrey(world: World, v: Vehicle): Vehicle {
  const me = playerVehicle(world);
  const hauler = haulerOf(world);
  if (dist(v.pos, hauler.pos) > CHAOS_HIGHWAY.haulerNear) return hauler;
  if (inDangerFrom(world, v, me)) return me;
  return dist(v.pos, hauler.pos) + CHAOS_HIGHWAY.playerMargin < dist(v.pos, me.pos) ? hauler : me;
}

function inDangerFrom(world: World, v: Vehicle, me: Vehicle): boolean {
  if (v.brain !== null && me.id in v.brain.attackers) return true;
  return vehicleStats(world, me).weapons.some((mw) => mw.part.hp > 0 && targetBlock(world, me, mw, v) === null);
}

function robs(world: World, v: Vehicle, target: Vehicle): boolean {
  const feud = stateOf(world, "feud", v.id, target.id);
  return feud !== null && feudData(feud).robbery;
}

function fleesFrom(v: Vehicle, target: Vehicle): boolean {
  const top = v.brain?.goals[v.brain.goals.length - 1];
  return top?.kind === 'flee' && top.targetId === target.id;
}

function opensFireOn(goals: NpcActivity[], target: Vehicle): boolean {
  const top = goals[goals.length - 1];
  return top?.kind === 'fight' && top.targetId === target.id;
}

function autoFireAllows(world: World, v: Vehicle, target: Vehicle): boolean {
  return v.id !== world.player.vehicleId || inCombatWith(world, v, target) || atRunWar(world, v, target);
}

export function autoOrders(world: World, v: Vehicle): void {
  v.weaponOrders = {};
  const seen = (x: Vehicle) => canVehicleSee(world, v, x.pos);
  const prey = preyOf(world, v);
  const rank = (x: Vehicle) => (x.id === prey ? 0 : 1);
  const hostiles = world.vehicles
    .filter((x) => x.id !== v.id && seen(x) && isHostile(world, v, x) && canNpcEngage(world, v, x) && autoFireAllows(world, v, x))
    .sort((a, b) => rank(a) - rank(b) || dist(v.pos, a.pos) - dist(v.pos, b.pos));
  if (hostiles.length === 0) return;
  for (const mw of vehicleStats(world, v).weapons) {
    const target =
      hostiles.find(
        (h) =>
          dist(v.pos, h.pos) <= mw.def.range &&
          inArc(v, mw, h) &&
          hasLineOfFire(world, v.pos, h.pos),
      ) ?? hostiles[0];
    if (target)
      v.weaponOrders[mw.part.id] = { targetId: target.id, aim: aimAt(world, v, target) };
  }
}

export function assignAutoOrders(world: World): void {
  for (const v of world.vehicles) {
    if (v.id !== world.player.vehicleId || world.player.autoFire) autoOrders(world, v);
  }
}
