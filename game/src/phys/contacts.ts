import type RAPIER from '@dimforge/rapier3d-compat';
import { isBreakable } from '../sim/mapgen';
import { claymoreOf, claymoresSetOff, type ClaymoreCrash } from '../sim/claymore';
import { PHYSICS } from '../data/physics';
import { BREAKABLE, RULES } from '../data/rules';
import type { Break, Car, Drive, Landing } from './drive';
import { computeClosingSpeed, locateCrashContact, type CrashApproach, type CrashGeometry } from '../sim/crash-contact';
import { dist, type Vec } from '../sim/vec';
import { headingOf, rotateBy } from './frames';
import type { Vehicle, World } from '../sim/types';

const S = PHYSICS.metersPerTile;
const D = PHYSICS.driver;
const DT = 1 / PHYSICS.stepsPerSecond;

export const GROUND = 'ground';
export const toTilesPerTurn = (mps: number) => (mps * PHYSICS.turnSeconds) / S;
export const rearKey = (id: string) => `${id}/rear`;
export type Crash = { a: string; b: string; impact: number; contact: CrashGeometry; approach: CrashApproach | null; step: number };

export type CrashPair = { a: string; b: string; first: number; other: number; unitA: number; unitB: number };

const STILL: ImpactMotion = { velocity: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 }, heading: 0 };

export function captureCrash(physics: RAPIER.World, state: World, before: Map<string, ImpactMotion>, pair: CrashPair, va: ImpactMotion): Omit<Crash, 'step'> | null {
  const vb = before.get(pair.unitB > 0 ? `${pair.b}/rear` : pair.b) ?? STILL;
  const vehicle = state.vehicles.find((v) => v.id === pair.a);
  if (!vehicle) throw new Error(`Unknown crash vehicle ${pair.a}`);
  const hit = readCrashContact(physics, physics.getCollider(pair.first), physics.getCollider(pair.other), { vehicle, unit: pair.unitA, motion: va }, crashSide(state, pair, vb), vb);
  return hit ? { a: pair.a, b: pair.b, ...hit } : null;
}

function crashSide(state: World, pair: CrashPair, motion: ImpactMotion): CrashSide | null {
  const target = state.vehicles.find((v) => v.id === pair.b);
  return target ? { vehicle: target, unit: pair.unitB, motion } : null;
}

export function captureGroundCrash(physics: RAPIER.World, state: World, owner: { a: string; unit: number }, first: number, ground: number, motion: ImpactMotion): Omit<Crash, 'step'> | null {
  const a = owner.a;
  const vehicle = state.vehicles.find((v) => v.id === a);
  if (!vehicle) throw new Error(`Unknown crash vehicle ${a}`);
  const hits: { impact: number; contact: CrashGeometry; approach: null }[] = [];
  physics.contactPair(physics.getCollider(first), physics.getCollider(ground), (manifold, flipped) => {
    const raw = manifold.normal();
    const sign = flipped ? -1 : 1;
    const v = motion.velocity;
    const impact = Math.max(0, (v.x * raw.x + v.y * raw.y + v.z * raw.z) * sign);
    const points = readManifoldPoints(manifold, flipped);
    if (points.a.length === 0) return;
    const local = flipped ? manifold.localNormal2() : manifold.localNormal1();
    hits.push({ impact, approach: null, contact: { a: locateCrashContact(vehicle.chassisId, owner.unit, points.a, { x: local.x, y: local.z }), b: null } });
  });
  hits.sort((x, y) => y.impact - x.impact);
  return hits[0] ? { a, b: GROUND, ...hits[0] } : null;
}

export type ImpactMotion = { velocity: RAPIER.Vector; spin: RAPIER.Vector; heading: number };

function rotateToBody(vector: Vec, heading: number): Vec {
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  return { x: vector.x * c + vector.y * s, y: vector.y * c - vector.x * s };
}

function readManifoldPoints(manifold: RAPIER.TempContactManifold, flipped: boolean): { a: Vec[]; b: Vec[] } {
  const points = { a: [] as Vec[], b: [] as Vec[] };
  for (let i = 0; i < manifold.numContacts(); i++) {
    const first = manifold.localContactPoint1(i);
    const second = manifold.localContactPoint2(i);
    if (!first || !second) throw new Error('Missing collision contact point');
    const pair = [{ x: first.x, y: first.z }, { x: second.x, y: second.z }];
    if (flipped) pair.reverse();
    points.a.push(pair[0]);
    points.b.push(pair[1]);
  }
  return points;
}

type CrashSide = { vehicle: Vehicle; unit: number; motion: ImpactMotion };

function readCrashContact(world: RAPIER.World, first: RAPIER.Collider, second: RAPIER.Collider, sideA: CrashSide, sideB: CrashSide | null, motionB: ImpactMotion): { impact: number; contact: CrashGeometry; approach: CrashApproach | null } | null {
  const motionA = sideA.motion;
  const hits: { impact: number; contact: CrashGeometry; approach: CrashApproach | null }[] = [];
  world.contactPair(first, second, (manifold, flipped) => {
    const raw = manifold.normal();
    const sign = flipped ? -1 : 1;
    const normal = { x: raw.x * sign, y: raw.z * sign };
    if (Math.hypot(normal.x, normal.y) === 0) return;
    const impact = computeClosingSpeed({ x: motionA.velocity.x - motionB.velocity.x, y: motionA.velocity.z - motionB.velocity.z }, normal);
    const points = readManifoldPoints(manifold, flipped);
    if (points.a.length === 0) return;
    const contact = {
      a: locateCrashContact(sideA.vehicle.chassisId, sideA.unit, points.a, rotateToBody(normal, motionA.heading)),
      b: sideB ? locateCrashContact(sideB.vehicle.chassisId, sideB.unit, points.b, rotateToBody({ x: -normal.x, y: -normal.y }, motionB.heading)) : null,
    };
    hits.push({ impact, contact, approach: sideB ? driveIns(motionA, motionB, normal) : null });
  });
  hits.sort((a, b) => b.impact - a.impact);
  return hits[0] ?? null;
}

function driveIns(motionA: ImpactMotion, motionB: ImpactMotion, normal: Vec): CrashApproach {
  const length = Math.hypot(normal.x, normal.y);
  const along = (m: ImpactMotion) => (m.velocity.x * normal.x + m.velocity.z * normal.y) / length;
  return { a: along(motionA), b: -along(motionB) };
}

export function captureImpactMotion(body: RAPIER.RigidBody): ImpactMotion {
  return { velocity: body.linvel(), spin: body.angvel(), heading: headingOf(body.rotation()) };
}

export function bodyLength(c: Car): number {
  return (2 * c.b.half.x) / S;
}

export function backsOutFurther(c: Car, at: Vec, from: Vec): boolean {
  return dist(at, from) < RULES.reverse.maxDistance && c.mem.clearAhead < bodyLength(c) && c.mem.clearBehind >= D.clearMargin;
}

export function boxedIn(c: Car, target: number, speed: number): boolean {
  return target > 0 && Math.abs(speed) < D.pushSpeed && c.mem.clearAhead < bodyLength(c) && c.mem.clearBehind >= bodyLength(c);
}

export function blockedInFront(c: Car, target: number, speed: number): boolean {
  const pushing = target >= D.pushSpeed || (target > 0 && c.mem.stall > 0);
  c.mem.stall = pushing && Math.abs(speed) < D.stallSpeed && touchesAhead(c) ? c.mem.stall + DT : 0;
  return c.mem.stall >= D.stallSeconds;
}

function touchesAhead(c: Car): boolean {
  const forward = rotateBy(c.body.rotation(), { x: 1, y: 0, z: 0 });
  let ahead = false;
  for (let i = 0; i < c.body.numColliders(); i++) {
    const mine = c.body.collider(i);
    c.world.contactPairsWith(mine, (other) => {
      c.world.contactPair(mine, other, (manifold, flipped) => {
        if (manifold.numContacts() === 0) return;
        const raw = manifold.normal();
        const sign = flipped ? -1 : 1;
        const length = Math.hypot(raw.x, raw.y, raw.z);
        if (length === 0) throw new Error(`Contact of ${c.v.id} has no normal`);
        if ((raw.x * forward.x + raw.y * forward.y + raw.z * forward.z) * sign / length >= D.blockFacing) ahead = true;
      });
    });
  }
  return ahead;
}

export class Landings {
  private readonly hardest = new Map<string, { impact: number; step: number }>();

  note(cars: Car[], before: Map<string, ImpactMotion>, step: number): void {
    for (const c of cars) this.noteCar(c, before, step);
  }

  private noteCar(c: Car, before: Map<string, ImpactMotion>, step: number): void {
    const touching = carTouches(c);
    if (c.mem.airborne && touching) {
      const impact = carLanding(c, before);
      if (impact > (this.hardest.get(c.v.id)?.impact ?? 0)) this.hardest.set(c.v.id, { impact, step });
    }
    c.mem.airborne = !touching;
  }

  all(): Landing[] {
    return [...this.hardest].map(([vehicle, h]) => ({ vehicle, ...h }));
  }
}

export function carTouches(c: Car): boolean {
  return wheelsTouch(c.ctl) || (c.rear !== null && wheelsTouch(c.rear.ctl));
}

function carLanding(c: Car, before: Map<string, ImpactMotion>): number {
  const front = landingImpact(c.v.id, c.body, c.ctl, before.get(c.v.id)!);
  return c.rear ? Math.max(front, landingImpact(c.v.id, c.rear.body, c.rear.ctl, before.get(rearKey(c.v.id))!)) : front;
}

function landingImpact(id: string, body: RAPIER.RigidBody, ctl: RAPIER.DynamicRayCastVehicleController, motion: ImpactMotion): number {
  const com = body.worldCom();
  const { velocity: v, spin: w } = motion;
  let impact = 0;
  for (let i = 0; i < ctl.numWheels(); i++) {
    if (!ctl.wheelIsInContact(i)) continue;
    const point = ctl.wheelContactPoint(i);
    const normal = ctl.wheelContactNormal(i);
    if (!point || !normal) throw new Error(`Wheel ${i} of ${id} is in contact without a contact point or normal`);
    const r = { x: point.x - com.x, y: point.y - com.y, z: point.z - com.z };
    const at = { x: v.x + w.y * r.z - w.z * r.y, y: v.y + w.z * r.x - w.x * r.z, z: v.z + w.x * r.y - w.y * r.x };
    impact = Math.max(impact, Math.min(-(at.x * normal.x + at.y * normal.y + at.z * normal.z), -at.y));
  }
  return impact;
}

function wheelsTouch(ctl: RAPIER.DynamicRayCastVehicleController): boolean {
  for (let i = 0; i < ctl.numWheels(); i++) if (ctl.wheelIsInContact(i)) return true;
  return false;
}

const breakableIds = (w: World): Set<string> => new Set(w.obstacles.filter(isBreakable).map((o) => o.id));

export class Contacts {
  readonly crashes: Crash[] = [];
  readonly breaks: Break[] = [];
  private readonly crashed = new Map<string, number>();
  private breakable: Set<string>;
  private fresh: Break[] = [];
  private freshCrashes: Crash[] = [];

  constructor(w: World) {
    this.breakable = breakableIds(w);
  }

  rebind(w: World): void {
    this.breakable = breakableIds(w);
  }

  add(found: Omit<Crash, 'step'> | null, step: number): void {
    if (!found || this.isBroken(found.b)) return;
    const crash = { ...found, step };
    if (this.breakable.has(crash.b) && crash.impact >= BREAKABLE.breakSpeed) {
      const b = { prop: crash.b, vehicle: crash.a, impact: crash.impact, step };
      this.breaks.push(b);
      this.fresh.push(b);
      return;
    }
    this.keepHardest(crash);
  }

  private keepHardest(crash: Crash): void {
    const key = [crash.a, crash.b].sort().join('|');
    const known = this.crashed.get(key);
    if (known === undefined) {
      this.crashed.set(key, this.crashes.length);
      this.crashes.push(crash);
    } else if (crash.impact > this.crashes[known].impact) this.crashes[known] = crash;
    else return;
    this.freshCrashes.push(crash);
  }

  takeNewCrashes(): Crash[] {
    const out = this.freshCrashes;
    this.freshCrashes = [];
    return out;
  }

  isBroken(id: string): boolean {
    return this.breaks.some((b) => b.prop === id);
  }

  takeNewBreaks(): Break[] {
    const out = this.fresh;
    this.fresh = [];
    return out;
  }
}

export class ClaymoreThrows {
  private readonly blown = new Set<string>();

  constructor(private w: World, private readonly cars: Car[]) {}

  rebind(w: World): void {
    this.w = w;
  }

  apply(crashes: Crash[]): void {
    for (const crash of crashes) {
      const impact = toTilesPerTurn(crash.impact);
      this.tryBlast(crash.a, crash.b, { impact, own: crash.contact.a, theirs: crash.contact.b });
      if (crash.contact.b) this.tryBlast(crash.b, crash.a, { impact, own: crash.contact.b, theirs: crash.contact.a });
    }
  }

  private tryBlast(userId: string, hitId: string, crash: ClaymoreCrash): void {
    const user = this.cars.find((c) => c.v.id === userId);
    const target = this.targetOf(hitId);
    if (user && target && !this.blown.has(userId)) this.blast(user, target, crash);
  }

  private targetOf(id: string): BlastTarget | null {
    const car = this.cars.find((c) => c.v.id === id);
    if (car) return { car, at: car.body.translation() };
    const obstacle = this.w.obstacles.find((o) => o.id === id);
    return obstacle ? { car: null, at: { x: obstacle.pos.x * S, z: obstacle.pos.y * S } } : null;
  }

  private blast(user: Car, target: BlastTarget, crash: ClaymoreCrash): void {
    const rams = claymoresSetOff(this.w, user.v, target.car?.v ?? null, crash);
    if (rams.length === 0) return;
    this.blown.add(user.v.id);
    const away = awayFrom(user.body.translation(), target.at);
    const { impulse, lift } = claymoreOf(rams[0]).throw;
    throwBody(user.body, away, impulse, lift);
    if (target.car) throwBody(target.car.body, { x: -away.x, z: -away.z }, impulse, lift);
  }
}

type BlastTarget = { car: Car | null; at: { x: number; z: number } };

function awayFrom(from: { x: number; z: number }, at: { x: number; z: number }): { x: number; z: number } {
  const length = Math.hypot(from.x - at.x, from.z - at.z);
  if (length === 0) throw new Error('A claymore blast between two points in one place has no direction');
  return { x: (from.x - at.x) / length, z: (from.z - at.z) / length };
}

function throwBody(body: RAPIER.RigidBody, dir: { x: number; z: number }, impulse: number, lift: number): void {
  const flat = impulse * Math.sqrt(1 - lift * lift);
  body.applyImpulse({ x: dir.x * flat, y: impulse * lift, z: dir.z * flat }, true);
}

export function smash(world: RAPIER.World, d: Drive, breaks: Break[], cars: Car[], before: Map<string, ImpactMotion>): void {
  for (const b of breaks) smashOne(world, d, b, cars, before);
}

function smashOne(world: RAPIER.World, d: Drive, b: Break, cars: Car[], before: Map<string, ImpactMotion>): void {
  for (const handle of d.obstacles[b.prop]) world.removeCollider(world.getCollider(handle), false);
  const car = cars.find((c) => c.v.id === b.vehicle);
  const motion = before.get(b.vehicle);
  if (!car || !motion) throw new Error(`Break of ${b.prop} by ${b.vehicle}, which has no body`);
  slow(car.body, motion);
  if (car.rear) slow(car.rear.body, before.get(rearKey(car.v.id))!);
}

function slow(body: RAPIER.RigidBody, motion: ImpactMotion): void {
  const keep = 1 - BREAKABLE.slowdown;
  body.setLinvel({ x: motion.velocity.x * keep, y: motion.velocity.y * keep, z: motion.velocity.z * keep }, true);
  body.setAngvel(motion.spin, true);
}

