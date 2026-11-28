import { isKnockedOut } from './defeat';
import { PHYSICS } from '../data/physics';
import { combatStepRoundoff, fireSpots, hasTimedFire, stepTimedCombat } from './timed-combat';

import { chassisDef } from '../data/chassis';
import { RULES } from '../data/rules';
import { inLiveRange, isHeadless } from './fidelity';
import { boxSegmentDistance, propBoxes, propReach, touchesObstacle } from './mapgen';
import { spotNear } from './free-spot';
import { groundClear } from './spawn';
import { ROUTE_STYLES, routeStyle, type RouteStyle } from './off-road';
import { coarseTrip, routeAhead } from './path';
import { REGION } from '../data/region';
import { propsAround, propSlotsAlong } from './prop-index';
import { breakProp } from './salvage';
import { burnFuelAt, getResources } from './resources';
import { driveStats, fuelCap, plainFuelPerTile, plainMaxSpeed, unpavedTopShare, vehicleMaxSpeed, type DriveStats } from './stats';
import { PERF } from '../data/perf';
import { UNPRICED_WEAPONS } from '../data/weapons';
import { TERRAIN_TYPES } from '../data/terrain';
import { tileAt } from './terrain';
import { driveMode, parkedVehicles, orderSpeed, setSpeedTarget, settleSetSpeed } from './steering';
import { fieldBlockers } from './hazards';
import { getHitchedTowIds, isOnRope, ropeClientOf } from './tow';
import type { Blocker } from './nav/buckets';
import type { MoveOrder, Obstacle, Pose, Vehicle, World } from './types';
import { avoidsCrater } from './sunward';
import { bearing, dist, segmentDist, type Vec } from './vec';
import { bendField, followPose, poseOf, rigDiscs } from './rig';

export function isNear(w: World, v: Vehicle): boolean {
  return !isOnRope(w, v.id) && inLiveRange(w, v.pos);
}

export function fuelLimit(w: World, v: Vehicle, burnsFuel: boolean): 'low' | 'empty' | null {
  if (!burnsFuel) return null;
  const fuel = getResources(w, v).fuel;
  if (fuel <= 0) return 'empty';
  return fuel < fuelCap(v) * RULES.lowFuelThreshold ? 'low' : null;
}

export function lowFuelSpeed(maxSpeed: number): number {
  return maxSpeed * RULES.lowFuelSpeedFactor;
}

export function fuelTopSpeed(w: World, v: Vehicle, s: { maxSpeed: number; limpSpeed: number }, burnsFuel: boolean): number {
  const limit = fuelLimit(w, v, burnsFuel);
  if (limit === 'empty') return Math.min(s.maxSpeed, s.limpSpeed);
  return limit === 'low' ? lowFuelSpeed(s.maxSpeed) : s.maxSpeed;
}

export function plainFuelSpeed(w: World, v: Vehicle): number {
  const top = plainMaxSpeed(w, v);
  return fuelLimit(w, v, plainFuelPerTile(w, v) > 0) === 'low' ? lowFuelSpeed(top) : top;
}

export function fuelLimited<S extends DriveStats>(w: World, v: Vehicle, s: S, speed: number, order: MoveOrder | null): S {
  const fuel = getResources(w, v).fuel;
  const low = fuelLimit(w, v, s.fuelPerTile > 0) === 'low';
  const limit = low ? Math.max(lowFuelSpeed(s.maxSpeed), speed - s.brake) : s.maxSpeed;
  const capped = low ? { ...s, maxSpeed: limit } : s;
  const wanted = order && order.kind !== 'brake' ? wantedSpeed(capped, v, speed, order) : Math.min(capped.maxSpeed, speed + capped.accel);
  if (wanted * s.fuelPerTile <= fuel) return capped;
  const cap = Math.max(s.limpSpeed, speed - s.brake);
  return { ...s, maxSpeed: cap, accel: Math.min(s.accel, s.limpAccel) };
}

function wantedSpeed(s: DriveStats, v: Vehicle, speed: number, order: Exclude<MoveOrder, { kind: 'brake' }>): number {
  return setSpeedTarget(v, s, order) ?? orderSpeed(s, speed, v.pos, order, driveMode(v));
}

export type TurnShare = { fraction: number; movedBefore: number; startsTurn: boolean; endsTurn: boolean };

const WHOLE_TURN: TurnShare = { fraction: 1, movedBefore: 0, startsTurn: true, endsTurn: true };

function shareOf(part: TurnShare | undefined): TurnShare {
  return part ?? WHOLE_TURN;
}

export function advanceFar(w: World, v: Vehicle, part?: TurnShare): number {
  const share = shareOf(part);
  const step = stepDriveStats(w, v, share.fraction);
  const full = step.stats;
  const start = poseOf(v);
  const order = v.order;
  if (!order || order.kind === 'brake') {
    brakeFar(v, full, start);
    return 0;
  }

  const s = fuelLimited(w, v, onGround(w, v, full), v.speed, order);
  const next = wantedSpeed(s, v, v.speed, order);
  const startSpeed = v.speed;
  const style = { route: routeStyle(w, v), night: avoidsCrater(w, v) };
  const { points, partial } = farPoints(w, v, order.dest, style, full, s, share.startsTurn);

  const planned = follow(v.pos, points, (v.speed + next) / 2 * step.fraction);
  const { block, walk } = walkFar(w, v, order, points, planned, full.radius);
  const end = walk.path[walk.path.length - 1];
  const { done, windowEnds } = farOutcome(order, end, walk, block, partial);
  v.trail = sample(v.chassisId, start, walk.path, walk.moved);
  const last = v.trail[v.trail.length - 1];
  Object.assign(v, { pos: { x: end.x, y: end.y }, heading: last.heading }, bendField(last.bend));
  v.speed = farSpeed(order, done, block, next);
  settleSetSpeed(v, startSpeed);
  burnFuelAt(w, v, walk.moved, step.fuelPerTile);
  if (!drivesCoarse(v)) breakCrossed(w, v, walk.path, full.radius);
  keepFarRoute(v, replans(done, windowEnds, block, walk.moved, share) ? undefined : farRouteOf(order.dest, walk.ahead, style, partial));
  if (done) arrive(w, v);
  return walk.moved;
}

function walkFar(w: World, v: Vehicle, order: DrivenOrder, points: Vec[], planned: FarStep, radius: number): { block: Contact | null; walk: FarStep } {
  const counts = contactsOf(v, order, radius);
  const discs = truckDiscs(w, v, radius);
  const block = firstContact(planned.path, discs.filter((d) => counts(d.o)));
  const budget = block ? block.clear : drivesCoarse(v) ? clearEnd(v, planned, points, discs.filter((d) => !counts(d.o))) : planned.moved;
  return { block, walk: budget === planned.moved ? planned : follow(v.pos, points, budget) };
}

function brakeFar(v: Vehicle, full: DriveStats, start: Pose): void {
  v.speed = Math.max(0, v.speed - full.brake);
  delete v.setSpeed;
  v.trail = Array.from({ length: RULES.substeps + 1 }, () => ({ ...start }));
  if (v.order && v.speed === 0) v.order = null;
}

function contactsOf(v: Vehicle, order: DrivenOrder, radius: number): (o: Vehicle) => boolean {
  return drivesCoarse(v) ? (o) => onGoal(o, order, radius) : () => true;
}

function farSpeed(order: DrivenOrder, done: boolean, block: FarBlock, next: number): number {
  if (done && order.kind === 'stopAt') return 0;
  return block ? Math.min(next, block.other.speed) : next;
}

function arrive(w: World, v: Vehicle): void {
  w.events.push({ t: 'arrived', vehicle: v.id });
  v.order = null;
}

type FarWalk = { ahead: Vec[]; moved: number };
type FarStep = FarWalk & { path: Vec[] };
type FarBlock = { other: Vehicle; contact: number } | null;

type DrivenOrder = Exclude<MoveOrder, { kind: 'brake' }>;

function goalReach(order: DrivenOrder): number {
  return order.kind === 'stopAt' ? RULES.arriveRadius : RULES.passRadius;
}

function onGoal(o: Vehicle, order: DrivenOrder, radius: number): boolean {
  return dist(o.pos, order.dest) < goalReach(order) + radius + radiusOf(o);
}

function farOutcome(order: DrivenOrder, end: Vec, walk: FarWalk, block: FarBlock, partial: boolean): { done: boolean; windowEnds: boolean } {
  const reach = goalReach(order);
  const windowEnds = endsWindow(walk, partial);
  const routeEnds = walk.ahead.length === 0 && !windowEnds;
  return { done: dist(end, order.dest) < reach || routeEnds || blockedAtDest(order, block, reach), windowEnds };
}

function replans(done: boolean, windowEnds: boolean, block: FarBlock, moved: number, share: TurnShare): boolean {
  return done || windowEnds || stuckThisTurn(block, moved, share);
}

function stuckThisTurn(block: FarBlock, moved: number, share: TurnShare): boolean {
  return share.endsTurn && block !== null && share.movedBefore + moved < RULES.arriveRadius;
}

function endsWindow(walk: FarWalk, partial: boolean): boolean {
  return walk.ahead.length === 0 && partial && walk.moved > 0;
}

function blockedAtDest(order: DrivenOrder, block: FarBlock, reach: number): boolean {
  return block !== null && dist(block.other.pos, order.dest) < block.contact + reach;
}

function onGround(w: World, v: Vehicle, s: DriveStats): DriveStats {
  if (TERRAIN_TYPES[w.terrain.types[tileAt(w.terrain, v.pos)]].paved) return s;
  return { ...s, maxSpeed: s.maxSpeed * unpavedTopShare(s.roughCut) };
}

function farPoints(w: World, v: Vehicle, dest: Vec, style: FarStyle, full: DriveStats, s: DriveStats, startsTurn: boolean): { points: Vec[]; partial: boolean } {
  const onRope = getHitchedTowIds(w);
  const coarse = drivesCoarse(v) && !endsAmongParked(w, v, dest, onRope);
  const stored = keptFarRoute(v);
  if (stored && keepsRoute(stored, dest, style, coarse === drivesCoarse(v) || !startsTurn || stored.partial !== true)) return { points: stored.points, partial: stored.partial === true };
  const toCoarse = (): { points: Vec[]; partial: boolean } => ({ points: coarsePoints(w, v, dest, full.radius, s.maxSpeed), partial: false });
  return coarse ? toCoarse() : fineOrCoarse(fineRoute(w, v, dest, full.radius, s, onRope), v, dest, toCoarse);
}

function fineOrCoarse(fine: { points: Vec[]; partial: boolean }, v: Vehicle, dest: Vec, toCoarse: () => { points: Vec[]; partial: boolean }): { points: Vec[]; partial: boolean } {
  return drivesCoarse(v) && !reaches(fine.points, dest) ? toCoarse() : fine;
}

function fineRoute(w: World, v: Vehicle, dest: Vec, radius: number, s: DriveStats, onRope: ReadonlySet<string>): { points: Vec[]; partial: boolean } {
  const window = REGION.navigation.farWindow;
  const blockers = [...farBlockers(w, v, s, onRope), ...fieldBlockers(w, v)].filter((b) => dist(b.pos, v.pos) <= window + REGION.navigation.nearSlack + b.r);
  return routeAhead(w, v.pos, dest, radius, blockers, v, window);
}

function endsAmongParked(w: World, v: Vehicle, dest: Vec, onRope: ReadonlySet<string>): boolean {
  if (dist(v.pos, dest) > REGION.navigation.farWindow) return false;
  return parkedVehicles(w, v.id, onRope).some((b) => dist(b.pos, dest) <= REGION.navigation.nearSlack);
}

function reaches(points: readonly Vec[], dest: Vec): boolean {
  return points.length > 0 && dist(points[points.length - 1], dest) < RULES.arriveRadius;
}

function keepsRoute(stored: FarRoute, dest: Vec, style: FarStyle, sameLeg: boolean): boolean {
  return sameLeg && dist(stored.dest, dest) < RULES.arriveRadius && sameStyle(stored, style);
}

function drivesCoarse(v: Vehicle): boolean {
  return Boolean(v.brain);
}

export function settleWoken(w: World, hasBody: (id: string) => boolean): void {
  for (const v of w.vehicles.filter((x) => wakes(w, x, hasBody))) {
    if (standsClear(w, v, v.pos)) continue;
    const spot = spotNear(v.pos, (p) => standsClear(w, v, p));
    if (!spot) throw new Error(`Far truck ${v.id} woke inside a prop, truck or cliff at (${v.pos.x}, ${v.pos.y}) with no clear spot near`);
    v.pos = spot;
    v.trail = v.trail.map(() => poseOf(v));
  }
}

function wakes(w: World, v: Vehicle, hasBody: (id: string) => boolean): boolean {
  return drivesCoarse(v) && !hasBody(v.id) && isNear(w, v);
}

function standsClear(w: World, v: Vehicle, at: Vec): boolean {
  const discs = rigDiscs({ ...v, pos: at });
  const others = w.vehicles.filter((o) => o.id !== v.id).flatMap(rigDiscs);
  return discs.every((d) => groundClear(w, d.pos, d.r) && !propsAround(w, 'drive', d.pos, d.r).some((o) => isProp(o) && touchesObstacle(o, w.terrain, d.pos, d.r)) && others.every((o) => dist(o.pos, d.pos) >= o.r + d.r));
}

function isProp(o: Obstacle): boolean {
  return o.kind !== 'site' && o.kind !== 'water';
}

function coarsePoints(w: World, v: Vehicle, dest: Vec, radius: number, reach: number): Vec[] {
  if (dist(v.pos, dest) <= reach) return [{ ...dest }];
  return coarseTrip(w, v.pos, dest, radius, v);
}

function farBlockers(w: World, v: Vehicle, s: DriveStats, onRope: ReadonlySet<string>): Blocker[] {
  const target = v.brain?.ramTarget;
  const reach = s.maxSpeed + radiusOf(v);
  const moving = w.vehicles.filter((o) => o.id !== v.id && o.id !== target && !onRope.has(o.id) && o.speed >= RULES.parkedSpeed && dist(o.pos, v.pos) <= reach + radiusOf(o));
  return [...parkedVehicles(w, v.id, onRope), ...moving.filter((o) => o.speed < s.maxSpeed || headsAt(o, v)).flatMap(rigDiscs)];
}

function headsAt(o: Vehicle, v: Vehicle): boolean {
  return Math.cos(o.heading) * (v.pos.x - o.pos.x) + Math.sin(o.heading) * (v.pos.y - o.pos.y) > 0;
}

function radiusOf(v: Vehicle): number {
  return chassisDef(v.chassisId).radius;
}

type FarRoute = { dest: Vec; points: Vec[]; style: RouteStyle; night?: true; partial?: true };
type FarStyle = { route: RouteStyle; night: boolean };

function farRouteOf(dest: Vec, points: Vec[], style: FarStyle, partial: boolean): FarRoute {
  const route: FarRoute = { dest: { ...dest }, points, style: style.route };
  if (style.night) route.night = true;
  if (partial) route.partial = true;
  return route;
}

function sameStyle(stored: FarRoute, style: FarStyle): boolean {
  return keptStyle(stored) === style.route && (stored.night === true) === style.night;
}
const playerRoutes = new Map<string, { route: FarRoute; at: Vec }>();

export function clearFarRoutes(): void {
  playerRoutes.clear();
}

function keptStyle(stored: FarRoute): RouteStyle {
  if (!ROUTE_STYLES.includes(stored.style)) throw new Error(`A far route has an unknown style: ${String(stored.style)}`);
  return stored.style;
}

function keptFarRoute(v: Vehicle): FarRoute | undefined {
  if (v.brain) return v.brain.farRoute;
  const kept = isHeadless() ? playerRoutes.get(v.id) : undefined;
  return kept && kept.at.x === v.pos.x && kept.at.y === v.pos.y ? kept.route : undefined;
}

function keepFarRoute(v: Vehicle, route: FarRoute | undefined): void {
  if (v.brain) v.brain.farRoute = route;
  else if (!isHeadless()) return;
  else if (route) playerRoutes.set(v.id, { route, at: { x: v.pos.x, y: v.pos.y } });
  else playerRoutes.delete(v.id);
}

const CONTACT_STEP = 0.25;

type Contact = { other: Vehicle; clear: number; contact: number };
type TruckDisc = { o: Vehicle; at: Vec; contact: number };

function truckDiscs(w: World, v: Vehicle, radius: number): TruckDisc[] {
  const client = ropeClientOf(w, v.id);
  return w.vehicles.filter((o) => o.id !== v.id && o.id !== client).flatMap((o) => rigDiscs(o).map((d) => ({ o, at: d.pos, contact: radius + d.r })));
}

function clearEnd(v: Vehicle, planned: FarStep, points: Vec[], ghosts: TruckDisc[]): number {
  const discs = ghosts.filter((d) => dist(v.pos, d.at) >= d.contact);
  const inside = (p: Vec) => discs.some((d) => dist(p, d.at) < d.contact);
  const endAt = (moved: number) => follow(v.pos, points, moved).path.at(-1)!;
  let clear = planned.moved;
  while (clear > 0 && inside(endAt(clear))) clear = Math.max(0, clear - CONTACT_STEP);
  return clear > 0 || planned.moved === 0 ? clear : hopPast(planned.moved, discs, endAt, inside);
}

function hopPast(moved: number, discs: TruckDisc[], endAt: (moved: number) => Vec, inside: (p: Vec) => boolean): number {
  const reach = moved + 2 * Math.max(0, ...discs.map((d) => d.contact));
  for (let hop = moved + CONTACT_STEP; hop <= reach; hop += CONTACT_STEP) if (!inside(endAt(hop))) return hop;
  return 0;
}

function firstContact(path: Vec[], others: TruckDisc[]): Contact | null {
  let walked = 0;
  for (let seg = 1; seg < path.length; seg++) {
    const a = path[seg - 1];
    const b = path[seg];
    const len = dist(a, b);
    for (let d = Math.min(CONTACT_STEP, len); d <= len; d += CONTACT_STEP) {
      const t = len > 0 ? d / len : 0;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      for (const { o, at, contact } of others) {
        const gap = dist(p, at);
        if (gap < contact && gap < dist(path[0], at)) return { other: o, clear: Math.max(0, walked + d - CONTACT_STEP), contact };
      }
      if (d < len && d + CONTACT_STEP > len) d = len - CONTACT_STEP;
    }
    walked += len;
  }
  return null;
}

function breakCrossed(w: World, v: Vehicle, path: Vec[], radius: number): void {
  const crossed = new Set<number>();
  for (let seg = 1; seg < path.length; seg++) {
    for (const at of propSlotsAlong(w, 'breakable', path[seg - 1], path[seg], radius)) {
      if (touches(w.obstacles[at], path[seg - 1], path[seg], radius)) crossed.add(at);
    }
  }
  const ids = [...crossed].sort((a, b) => a - b).map((at) => w.obstacles[at].id);
  for (const id of ids) breakProp(w, id, v.id, v.speed);
}

function touches(o: Obstacle, a: Vec, b: Vec, radius: number): boolean {
  return segmentDist(o.pos, a, b) < propReach(o) + radius && propBoxes(o).some((box) => boxSegmentDistance(box, a, b) < radius);
}

function follow(from: Vec, points: Vec[], budget: number): FarStep {
  const path: Vec[] = [from];
  let cur = from;
  let left = budget;
  let i = 0;
  for (; i < points.length && left > 0; i++) {
    const seg = dist(cur, points[i]);
    if (seg > left) {
      const t = left / seg;
      cur = { x: cur.x + (points[i].x - cur.x) * t, y: cur.y + (points[i].y - cur.y) * t };
      path.push(cur);
      left = 0;
      break;
    }
    cur = points[i];
    path.push(cur);
    left -= seg;
  }
  return { path, moved: budget - left, ahead: points.slice(i) };
}

function sample(chassisId: string, start: Pose, path: Vec[], moved: number): Pose[] {
  const trail: Pose[] = [start];
  let seg = 1;
  let walked = 0;
  let heading = start.heading;
  for (let i = 1; i <= RULES.substeps; i++) {
    const at = (i * moved) / RULES.substeps;
    while (seg < path.length - 1 && walked + dist(path[seg - 1], path[seg]) < at) {
      walked += dist(path[seg - 1], path[seg]);
      seg++;
    }
    const a = path[seg - 1];
    const b = path[Math.min(seg, path.length - 1)];
    const len = dist(a, b);
    if (len > 0) heading = bearing(a, b);
    const t = len > 0 ? Math.min(1, (at - walked) / len) : 0;
    trail.push(followPose(chassisId, trail[trail.length - 1], { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, heading }));
  }
  return trail;
}

export function completeCombatMovement(world: World, startedMs: number): void {
  const duration = PHYSICS.turnSeconds * 1000;
  const steps = Math.round(PHYSICS.turnSeconds * PHYSICS.stepsPerSecond);
  if (world.combat.now === startedMs) {
    for (let step = 0; step < steps; step++) stepTimedCombat(world, world.combat, duration / steps);
  }
  const rounding = combatStepRoundoff(startedMs, world.combat.now);
  if (Math.abs(world.combat.now - startedMs - duration) > rounding) throw new Error('Movement did not advance one full combat turn');
}

function stepDriveStats(world: World, v: Vehicle, fraction = 1): { stats: DriveStats; fraction: number; fuelPerTile: number } {
  if (!(fraction > 0 && fraction <= 1)) throw new Error('Coarse movement needs a positive fraction of one turn');
  const full = driveStats(world, v);
  return { stats: { ...full, accel: full.accel * fraction, limpAccel: full.limpAccel * fraction, brake: full.brake * fraction, fuelPerTile: full.fuelPerTile * fraction }, fraction, fuelPerTile: full.fuelPerTile };
}

type FarMotion = { v: Vehicle; trail: Pose[]; moved: number };

const LONGEST_RANGE = Math.max(...Object.values(UNPRICED_WEAPONS).map((w) => w.range));

function fireReach(world: World): number {
  const fastest = Math.max(0, ...world.vehicles.map((v) => vehicleMaxSpeed(world, v)));
  return PERF.farFireReachInRanges * LONGEST_RANGE + 2 * fastest;
}

function nearFire(spots: readonly Vec[], reach: number): (v: Vehicle) => boolean {
  return (v) => spots.some((p) => dist(v.pos, p) <= reach);
}

export class FarCombatMotion {
  private moves: FarMotion[];
  private wholeTurn: Vehicle[];
  private phase = 0;

  constructor(private world: World, vehicles: Vehicle[]) {
    const moving = vehicles.filter(v => !isOnRope(world, v.id));
    const steps = nearFire(fireSpots(world, world.combat), fireReach(world));
    this.moves = moving.filter(steps).map(v => ({ v, trail: [poseOf(v)], moved: 0 }));
    this.wholeTurn = moving.filter(v => !steps(v));
  }

  rebind(world: World): void {
    const now = (v: Vehicle): Vehicle => world.vehicles.find(x => x.id === v.id) ?? v;
    this.world = world;
    this.moves = this.moves.map(move => ({ ...move, v: now(move.v) }));
    this.wholeTurn = this.wholeTurn.map(now);
  }

  at(phase: number): void {
    const fraction = phase - this.phase;
    if (fraction < 0) throw new Error('Coarse combat movement cannot go backward');
    if (fraction === 0) return;
    for (const move of this.moves) this.advance(move, { fraction, movedBefore: move.moved, startsTurn: this.phase === 0, endsTurn: phase === 1 });
    this.phase = phase;
  }

  private advance(move: FarMotion, share: TurnShare): void {
    if (this.world.combat.destroyedAt[move.v.id] !== undefined || isKnockedOut(move.v)) move.v.speed = 0;
    else move.moved += advanceFar(this.world, move.v, share);
    move.trail.push(poseOf(move.v));
  }

  finish(): void {
    this.at(1);
    for (const move of this.moves) move.v.trail = move.trail;
    for (const v of this.wholeTurn) this.advanceWhole(v);
  }

  private advanceWhole(v: Vehicle): void {
    if (this.world.combat.destroyedAt[v.id] === undefined && !isKnockedOut(v)) {
      advanceFar(this.world, v);
      return;
    }
    v.speed = 0;
    v.trail = [poseOf(v), poseOf(v)];
  }
}

export function moveFarCombat(world: World, vehicles: Vehicle[] = world.vehicles): void {
  if (!hasTimedFire(world.combat)) {
    for (const vehicle of vehicles) if (!isOnRope(world, vehicle.id)) advanceFar(world, vehicle);
    completeCombatMovement(world, world.combat.now);
    return;
  }
  const motion = new FarCombatMotion(world, vehicles);
  const steps = Math.round(PHYSICS.turnSeconds * PHYSICS.stepsPerSecond);
  const duration = PHYSICS.turnSeconds * 1000;
  for (let step = 0; step < steps; step++) {
    motion.at(step / steps);
    stepTimedCombat(world, world.combat, duration / steps);
  }
  motion.finish();
}
