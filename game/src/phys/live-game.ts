import { CHASSIS } from '../data/chassis';
import { NPCS } from '../data/npcs';
import { wearAlong } from '../sim/wear';
import { burnFuel } from '../sim/resources';
import { bendField } from '../sim/rig';
import { vehicleById } from '../sim/damage';
import { waveGear } from '../sim/chaos-highway';
import { truckMoney } from '../sim/chaos-highway-director';
import { dropGearSource, gearKey, generateNpcLoadout, openGear, useGearSource, type GearAsk, type GearSource, type NpcLoadout } from '../sim/npc-loadout';
import { modeRules } from '../sim/settings';
import { npcPlanners, planNpcOrder } from '../sim/ai';
import { advanceFar, settleWoken } from '../sim/far';
import { spreadOverSecond } from '../sim/live-schedule';
import { campWarmSteps } from '../sim/camp-warm';
import { buildCellsAround, prepareRouteTerrain, WARM_RING } from '../sim/nav/layer';
import { warmRoutes } from '../sim/path';
import { record, timed } from '../perf';
import { hasTimedFire, scheduleChangedOrder, settledSavedSecond, type TimedRecord } from '../sim/timed-combat';
import { followTowerStep, isOnRope } from '../sim/tow';
import type { GameEvent, Pose, Vehicle, World } from '../sim/types';
import { dist, type Vec } from '../sim/vec';
import { closeTurn, LIVE_SPREAD, openLiveSecond, playerCanAct, settleWrecksNow, type OpenedTurn } from '../sim/world';
import type { Crash } from './contacts';
import { buildDrive, freeDrive, placeMoved, type Break, type Drive, type Stick, type TurnResult } from './drive';
import { blendFrames, frameBend, headingOf, restFrame, toMap, TURN_STEPS, type VehicleFrame } from './frames';
import { LiveRun } from './live-run';
import { applyCrashes, applyTurn, diffObstacles, exploreAlongTrail, exploreSight, LIVE_SIGHT_STEP, sameData, sightAlong, warmRadii, type LiveSight, type ObstacleSync, type TurnState } from './turn';
import { inQuestLanguage } from '../sim/quests';
import { PERF } from '../data/perf';
import { PHYSICS } from '../data/physics';
import { errorText } from '../stall';
import type { QuestLanguage } from '../data/quests';
import type { Obstacle } from '../sim/types';

export type LiveSecondClosed = { removed: Vehicle[]; result: TurnResult };

export type LiveStepNews = {
  records: TimedRecord[];
  destroyed: string[];
  crashes: Crash[];
  breaks: Break[];
  sight: LiveSight | null;
  events: GameEvent[];
  closed: LiveSecondClosed[];
  opened: boolean;
  spread: boolean;
  steps: number;
};

type OpenSecond = { opened: OpenedTurn; step: number; planners: Map<number, string[]>; far: Map<number, string[]>; farByCombat: boolean; recordsSeen: number; destroyedSeen: Set<string>; crashesSeen: number; crashesApplied: number; breaksSeen: number; eventsSeen: number; eventsSettled: number };

export class LiveGame {
  private readonly drive: Drive;
  private readonly run: LiveRun;
  private open: OpenSecond | null = null;
  private ropeFrames: Record<string, VehicleFrame> = {};
  private sightFrom: Vec | null = null;
  private readonly warmups: ((deadline: number) => boolean)[];
  private untilRoads: number;

  private readonly gear = new GearPool(GEAR_DEPTH);
  private readonly gearSource: GearSource = (ask) => this.gear.take(ask);
  private gearRolls = 0;

  constructor(private w: World) {
    w.combat = settledSavedSecond(w.combat);
    prepareRouteTerrain(w.terrain);
    this.drive = buildDrive(w);
    this.run = new LiveRun(this.drive, w);
    const warm = warmupsOf(w);
    this.warmups = warm.steps;
    this.untilRoads = warm.roads;
    useGearSource(this.gearSource);
  }

  gearWanted(): GearRoll[] {
    return this.gear.missing(gearAsks(this.w)).map((ask) => ({ ask, rng: this.seed(this.w.rngState), market: this.seed(this.w.marketRng.rngState) }));
  }

  addGear(key: string, loadout: NpcLoadout): void {
    this.gear.add(key, loadout);
  }

  private seed(base: number): number {
    this.gearRolls++;
    return (base + GEAR_SEED_STRIDE * this.gearRolls) >>> 0;
  }

  get world(): World {
    return this.w;
  }

  canStep(): boolean {
    return this.open !== null || canOpen(this.w);
  }

  advance(steps: number, stick: Stick | null): LiveStepNews {
    const news: LiveStepNews = { records: [], destroyed: [], crashes: [], breaks: [], sight: null, events: [], closed: [], opened: false, spread: false, steps: 0 };
    for (let i = 0; i < steps && this.canStep(); i++) {
      this.stepOnce(this.open ?? this.openSecond(news), stick, news);
      news.steps++;
    }
    return news;
  }

  warmUntil(deadline: number): void {
    while (this.warmups.length > 0 && performance.now() < deadline) {
      if (timed('live-warm', () => this.warmups[0](deadline))) continue;
      this.warmups.shift();
      this.untilRoads = Math.max(0, this.untilRoads - 1);
    }
  }

  command(fn: (w: World) => World): World {
    const before = this.w;
    const next = fn(before);
    if (next === before) return next;
    next.events = [...before.events, ...next.events];
    next.removed = [...before.removed, ...next.removed];
    keepCombat(before, next);
    this.w = next;
    this.run.adopt(next);
    placeMoved(this.drive, next, movedBy(before, next));
    this.replanOrdered(before, next);
    this.fireChangedOrders(before, next);
    if (this.open) this.open.eventsSeen = next.events.length;
    return next;
  }

  roadsReady(): boolean {
    return this.untilRoads === 0;
  }

  warmed(): boolean {
    return this.warmups.length === 0;
  }

  latestFrames(): Record<string, VehicleFrame> {
    return { ...this.ropeFrames, ...Object.fromEntries(this.run.cars.map((c) => [c.v.id, this.run.stepFrames(c.v.id).latest])) };
  }

  frameOf(id: string, alpha: number): VehicleFrame | null {
    if (!this.run.cars.some((c) => c.v.id === id)) return null;
    const { previous, latest } = this.run.stepFrames(id);
    return blendFrames(previous, latest, alpha);
  }

  free(): void {
    dropGearSource(this.gearSource);
    this.run.free();
    freeDrive(this.drive);
  }

  private player(): Vehicle {
    const me = this.w.vehicles.find((v) => v.id === this.w.player.vehicleId);
    if (!me) throw new Error(`Player vehicle ${this.w.player.vehicleId} is missing from the live world`);
    return me;
  }

  private openSecond(news: LiveStepNews): OpenSecond {
    const w = this.w;
    settleWoken(w, (id) => this.drive.bodies[id] !== undefined);
    const opened = timed('live-open', () => openLiveSecond(w));
    timed('live-resync', () => this.run.resync(w));
    news.events.push(...w.events);
    news.opened = true;
    const far = w.vehicles.filter((v) => this.drive.bodies[v.id] === undefined && !isOnRope(w, v.id)).map((v) => v.id);
    this.open = {
      opened,
      step: 0,
      planners: spreadOverSecond(npcPlanners(w).map((v) => v.id), TURN_STEPS),
      far: spreadOverSecond(far, TURN_STEPS),
      farByCombat: w.combat.active && hasTimedFire(w.combat),
      recordsSeen: 0,
      destroyedSeen: new Set(),
      crashesSeen: 0,
      crashesApplied: 0,
      breaksSeen: 0,
      eventsSeen: w.events.length,
      eventsSettled: w.events.length,
    };
    return this.open;
  }

  private stepOnce(second: OpenSecond, stick: Stick | null, news: LiveStepNews): void {
    if (SPREAD_AT.has(second.step)) news.spread = true;
    this.runSlot(second);
    const playerId = this.w.player.vehicleId;
    const hand = this.handOf(stick);
    timed('live-physics', () => this.run.step((id) => (id === playerId ? hand : null)));
    timed('live-drive', () => this.driveStep(second));
    timed('live-tow', () => this.towStep(second));
    if (this.applyNewCrashes(second) || this.w.combat.pendingWrecks.length > 0) this.settleWrecks(second);
    this.collect(second, news);
    timed('live-sight', () => this.sample(news));
    second.step++;
    if (second.step === TURN_STEPS) news.closed.push(timed('live-close', () => this.closeSecond(second, news)));
  }

  private replanOrdered(before: World, next: World): void {
    if (this.open === null) return;
    const was = new Map(before.vehicles.map((v) => [v.id, v.order]));
    const driven = new Set(this.run.cars.map((c) => c.v.id));
    for (const v of next.vehicles) if (driven.has(v.id) && !sameData(was.get(v.id), v.order)) this.run.replan(v.id);
  }

  private fireChangedOrders(before: World, next: World): void {
    if (this.open === null) return;
    const was = new Map(before.vehicles.map((v) => [v.id, v.weaponOrders]));
    for (const v of next.vehicles) {
      const old = was.get(v.id) ?? {};
      const weapons = new Set([...Object.keys(old), ...Object.keys(v.weaponOrders)]);
      for (const id of weapons) if (!sameData(old[id], v.weaponOrders[id])) scheduleChangedOrder(next, next.combat, v, id, PHYSICS.turnSeconds * 1000);
    }
  }

  private handOf(stick: Stick | null): Stick | null {
    const me = this.player();
    if (!stick || !playerCanAct(this.w)) return null;
    if (stick.throttle === 0 && stick.steer === 0) return me.order ? null : stick;
    this.dropOrder(me);
    return stick;
  }

  private dropOrder(me: Vehicle): void {
    if (!me.order) return;
    me.order = null;
    this.run.replan(me.id);
  }

  private runSlot(second: OpenSecond): void {
    this.runSpread(second.step);
    for (const id of second.planners.get(second.step) ?? []) timed('live-think', () => this.think(id));
    if (!second.farByCombat) this.runFar(second.far.get(second.step) ?? []);
  }

  private runSpread(step: number): void {
    for (const system of SPREAD_AT.get(step) ?? []) timed('live-spread', () => system(this.w));
  }

  private runFar(far: readonly string[]): void {
    if (!this.warmed()) return this.holdFar(far);
    for (const id of far) timed('live-far', () => this.moveFar(id));
  }

  private holdFar(ids: readonly string[]): void {
    for (const v of this.w.vehicles) if (ids.includes(v.id) && this.drive.bodies[v.id] === undefined) v.speed = 0;
  }

  private think(id: string): void {
    const v = this.w.vehicles.find((x) => x.id === id);
    if (!v || !npcPlanners(this.w).includes(v)) return;
    const before = v.order;
    planNpcOrder(this.w, v);
    if (v.order !== before && this.drive.bodies[id] !== undefined) this.run.replan(id);
  }

  private moveFar(id: string): void {
    const v = this.w.vehicles.find((x) => x.id === id);
    if (!v || this.drive.bodies[id] !== undefined || isOnRope(this.w, id)) return;
    advanceFar(this.w, v);
  }

  private applyNewCrashes(second: OpenSecond): boolean {
    const fresh = this.run.windowContacts().crashes.slice(second.crashesApplied);
    if (fresh.length === 0) return false;
    applyCrashes(this.w, fresh.filter((c) => this.bothHere(c)));
    second.crashesApplied += fresh.length;
    return true;
  }

  private driveStep(second: OpenSecond): void {
    for (const c of this.run.cars) {
      const { previous, latest } = this.run.stepFrames(c.v.id);
      const from = toMap(previous.pos);
      const to = toMap(latest.pos);
      wearAlong(this.w, c.v, [from, to]);
      burnFuel(this.w, c.v, dist(from, to));
      second.opened.driven.add(c.v.id);
    }
  }

  private towStep(second: OpenSecond): void {
    const moved = followTowerStep(this.w, (id) => this.stepPath(id), second.opened.followed);
    this.ropeFrames = Object.fromEntries(moved.map((id) => [id, restFrame(this.w, vehicleById(this.w, id))]));
  }

  private stepPath(id: string): Pose[] | null {
    if (!this.run.cars.some((c) => c.v.id === id)) return null;
    const { previous, latest } = this.run.stepFrames(id);
    return [previous, latest].map((f) => ({ ...toMap(f.pos), heading: headingOf(f.rot), ...bendField(frameBend(f)) }));
  }

  private settleWrecks(second: OpenSecond): void {
    const w = this.w;
    const fresh = w.events.slice(second.eventsSettled).filter((e) => e.t !== 'shot');
    second.eventsSettled = w.events.length;
    const trucks = w.vehicles.length;
    timed('live-wrecks', () => settleWrecksNow(w, second.opened, fresh));
    if (w.vehicles.length !== trucks) this.run.adopt(w);
  }

  private here(id: string): boolean {
    return this.w.vehicles.some((v) => v.id === id);
  }

  private bothHere(c: Crash): boolean {
    return this.here(c.a) && (c.contact.b === undefined || c.contact.b === null || this.here(c.b));
  }

  private collect(second: OpenSecond, news: LiveStepNews): void {
    news.events.push(...this.w.events.slice(second.eventsSeen));
    second.eventsSeen = this.w.events.length;
    const combat = this.w.combat;
    news.records.push(...combat.records.slice(second.recordsSeen));
    second.recordsSeen = combat.records.length;
    for (const id of Object.keys(combat.destroyedAt)) {
      if (second.destroyedSeen.has(id)) continue;
      second.destroyedSeen.add(id);
      news.destroyed.push(id);
    }
    const { crashes, breaks } = this.run.windowContacts();
    news.crashes.push(...crashes.slice(second.crashesSeen));
    news.breaks.push(...breaks.slice(second.breaksSeen));
    second.crashesSeen = crashes.length;
    second.breaksSeen = breaks.length;
  }

  private sample(news: LiveStepNews): void {
    const me = this.player();
    if (this.drive.bodies[me.id] === undefined) return;
    if (this.sightFrom && dist(this.sightFrom, me.pos) < LIVE_SIGHT_STEP) return;
    this.sightFrom = { ...me.pos };
    const sight = sightAlong(this.w, [me.pos]);
    exploreSight(this.w, sight);
    news.sight = sight;
  }

  private closeSecond(second: OpenSecond, news: LiveStepNews): LiveSecondClosed {
    const w = this.w;
    const result = this.run.takeSecond();
    applyTurn(w, { ...result, crashes: result.crashes.slice(second.crashesApplied).filter((c) => this.bothHere(c)), landings: result.landings.filter((l) => this.here(l.vehicle)), breaks: result.breaks.filter((b) => this.here(b.vehicle)) }, second.opened.driven);
    if (this.drive.bodies[w.player.vehicleId] === undefined) exploreAlongTrail(w);
    closeTurn(w, second.opened);
    this.collect(second, news);
    this.open = null;
    return { removed: w.removed, result };
  }
}

function worldNews(news: LiveStepNews): boolean {
  return news.opened || news.spread || news.records.length + news.destroyed.length + news.crashes.length + news.breaks.length + news.events.length > 0;
}

function movedBy(before: World, next: World): Set<string> {
  const was = new Map(before.vehicles.map((v) => [v.id, v.pos]));
  return new Set(next.vehicles.filter((v) => was.has(v.id) && !sameData(was.get(v.id), v.pos)).map((v) => v.id));
}

function keepCombat(before: World, next: World): void {
  if (next.combat === before.combat) return;
  Object.assign(before.combat, next.combat);
  next.combat = before.combat;
}

function warmupsOf(w: World): { steps: ((deadline: number) => boolean)[]; roads: number } {
  const me = w.vehicles.find((v) => v.id === w.player.vehicleId);
  if (!me) throw new Error(`Player vehicle ${w.player.vehicleId} is missing from the live world`);
  const near = warmRadii(w);
  const every = [...new Set([...near, ...Object.values(CHASSIS).map((c) => c.radius)])];
  const layers = every.map((radius) => () => (warmRoutes(w, [radius]), false));
  const nearCells = (deadline: number) => buildCellsAround(w.terrain, me.pos, deadline, WARM_RING, near);
  const camps = campWarmSteps(w).map((step) => () => (step(), false));
  const allCells = (deadline: number) => buildCellsAround(w.terrain, me.pos, deadline, w.terrain.size, every);
  return { steps: [...layers, nearCells, ...camps, allCells], roads: layers.length + 1 };
}

const GEAR_DEPTH = 2;
const SPREAD_AT = new Map(LIVE_SPREAD.map((system, i) => [Math.floor(((i + 0.5) * TURN_STEPS) / LIVE_SPREAD.length), [system]]));
const GEAR_SEED_STRIDE = 2654435761;

export type GearRoll = { ask: GearAsk; rng: number; market: number };

export class GearPool {
  private readonly stock = new Map<string, NpcLoadout[]>();
  private readonly pending = new Map<string, number>();

  constructor(private readonly depth: number) {}

  take(ask: GearAsk): NpcLoadout | null {
    const loadout = this.stock.get(gearKey(ask))?.shift() ?? null;
    record(loadout ? 'gear-hit' : 'gear-miss', 0);
    return loadout;
  }

  missing(asks: readonly GearAsk[]): GearAsk[] {
    const wanted: GearAsk[] = [];
    for (const ask of new Map(asks.map((a) => [gearKey(a), a])).values()) wanted.push(...this.claim(ask));
    return wanted;
  }

  add(key: string, loadout: NpcLoadout): void {
    this.pending.set(key, Math.max(0, (this.pending.get(key) ?? 0) - 1));
    this.stock.set(key, [...(this.stock.get(key) ?? []), loadout]);
  }

  private claim(ask: GearAsk): GearAsk[] {
    const key = gearKey(ask);
    const have = (this.stock.get(key)?.length ?? 0) + (this.pending.get(key) ?? 0);
    const short = Math.max(0, this.depth - have);
    this.pending.set(key, (this.pending.get(key) ?? 0) + short);
    return Array.from({ length: short }, () => ask);
  }
}

function gearAsks(w: World): GearAsk[] {
  if (w.chaosHighway) return w.chaosHighway.groups.filter((g) => !g.spawned).flatMap((g) => g.templates.map((id, i) => ({ templateId: id, chassisId: null, level: g.level, rules: waveGear(id, g.stretch, truckMoney(g, i)) })));
  if (!modeRules(w).traffic) return [];
  return Object.values(NPCS).map((tpl) => ({ templateId: tpl.id, chassisId: null, level: null, rules: openGear(tpl.loadout) }));
}

export function rollGear(world: LiveBody, roll: GearRoll): NpcLoadout {
  const probe = { ...world, rngState: roll.rng, marketRng: { rngState: roll.market } } as World;
  const { templateId, chassisId, level, rules } = roll.ask;
  return generateNpcLoadout(probe, NPCS[templateId], chassisId, level, rules);
}

function canOpen(w: World): boolean {
  return w.player.state !== 'dead' && !w.player.call && !w.player.quests.live;
}

type Rec = Record<string, unknown>;
export type PatchOp = { path: string[]; value?: unknown; remove?: true };
export type WorldPatch = { ops: PatchOp[]; events: GameEvent[]; removed: Vehicle[]; idsFrom: number };

const PATCH_SKIPS = new Set(['terrain', 'obstacles', 'events', 'removed']);

function isPlain(x: unknown): x is Rec {
  return typeof x === 'object' && x !== null && !Array.isArray(x) && !ArrayBuffer.isView(x);
}

export function worldPatch(before: World, after: World): WorldPatch {
  if (after.terrain !== before.terrain) throw new Error('A UI command changed the terrain, which a live patch cannot carry');
  const ops: PatchOp[] = after.obstacles === before.obstacles ? [] : [{ path: ['obstacles'], value: after.obstacles }];
  diffFields(before as unknown as Rec, after as unknown as Rec, [], ops);
  const seenEvents = new Set(before.events);
  const seenRemoved = new Set(before.removed.map((v) => v.id));
  return { ops, events: after.events.filter((e) => !seenEvents.has(e)), removed: after.removed.filter((v) => !seenRemoved.has(v.id)), idsFrom: before.nextId };
}

function diffFields(a: Rec, b: Rec, path: string[], ops: PatchOp[]): void {
  for (const key of Object.keys(a)) if (!(key in b) && !skipped(path, key)) ops.push({ path: [...path, key], remove: true });
  for (const key of Object.keys(b)) if (!skipped(path, key)) diffValue(a[key], b[key], [...path, key], ops);
}

function skipped(path: string[], key: string): boolean {
  return path.length === 0 && PATCH_SKIPS.has(key);
}

type Listed = Rec & { id: string };

function isIdList(a: unknown, b: unknown): a is Listed[] {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length + b.length === 0) return false;
  return [a, b].every((list) => list.every((x) => isPlain(x) && typeof x.id === 'string') && new Set(list.map((x) => (x as Listed).id)).size === list.length);
}

function bothPlain(a: unknown, b: unknown): a is Rec {
  return isPlain(a) && isPlain(b);
}

function bothViews(a: unknown, b: unknown): boolean {
  return ArrayBuffer.isView(a) && ArrayBuffer.isView(b);
}

function diffValue(a: unknown, b: unknown, path: string[], ops: PatchOp[]): void {
  if (a === b) return;
  if (isIdList(a, b)) return diffIdList(a, b as Listed[], path, ops);
  if (bothPlain(a, b)) return diffFields(a, b as Rec, path, ops);
  if (!bothViews(a, b) && !sameData(a, b)) ops.push({ path, value: b });
}

function diffIdList(a: Listed[], b: Listed[], path: string[], ops: PatchOp[]): void {
  const old = new Map(a.map((x) => [x.id, x]));
  const now = new Set(b.map((x) => x.id));
  for (const id of old.keys()) if (!now.has(id)) ops.push({ path: [...path, id], remove: true });
  for (const x of b) {
    const was = old.get(x.id);
    if (was) diffValue(was, x, [...path, x.id], ops);
    else ops.push({ path: [...path, x.id], value: x });
  }
}

export function applyWorldPatch(world: World, patch: WorldPatch): void {
  for (const op of rebased(patch, world.nextId)) applyOp(world as unknown as Rec, op);
  world.events.push(...patch.events);
  world.removed.push(...patch.removed);
}

function rebased(patch: WorldPatch, ownNext: number): PatchOp[] {
  const ops = patch.ops.filter((op) => op.path[op.path.length - 1] !== 'rngState');
  const taken = ops.find((op) => op.path.length === 1 && op.path[0] === 'nextId');
  const shift = ownNext - patch.idsFrom;
  if (!taken || shift <= 0) return ops;
  const made = (n: number) => n > patch.idsFrom && n <= (taken.value as number);
  const renumber = (text: string) => text.replace(/^([a-z]+)(\d+)$/i, (whole, prefix: string, n: string) => (made(Number(n)) ? `${prefix}${Number(n) + shift}` : whole));
  return ops.map((op) => (op === taken ? { path: op.path, value: (op.value as number) + shift } : { ...op, path: op.path.map(renumber), value: renumberIn(op.value, renumber) }));
}

function renumberIn(value: unknown, renumber: (text: string) => string): unknown {
  if (typeof value === 'string') return renumber(value);
  if (Array.isArray(value)) return value.map((x) => renumberIn(x, renumber));
  if (isPlain(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renumberIn(v, renumber)]));
  return value;
}

type Step = (parent: Rec | Listed[], key: string, found: Rec | Listed[]) => Rec | Listed[];

function applyOp(world: Rec, op: PatchOp, step: Step = (_parent, _key, found) => found): void {
  const parent = walk(world, op.path.slice(0, -1), step);
  if (parent === null) return;
  const key = op.path[op.path.length - 1];
  if (Array.isArray(parent)) return applyListOp(parent as Listed[], key, op);
  if (op.remove) delete parent[key];
  else parent[key] = op.value;
}

function applyListOp(list: Listed[], id: string, op: PatchOp): void {
  const at = list.findIndex((x) => x.id === id);
  if (op.remove) {
    if (at >= 0) list.splice(at, 1);
  } else if (at >= 0) list[at] = op.value as Listed;
  else list.push(op.value as Listed);
}

function child(at: Rec | Listed[], key: string): unknown {
  return Array.isArray(at) ? at.find((v) => v.id === key) : at[key];
}

function walk(root: Rec, path: string[], step: Step): Rec | Listed[] | null {
  let at: Rec | Listed[] = root;
  for (const key of path) {
    const next = child(at, key);
    if (next === undefined && Array.isArray(at)) return null;
    if (!isPlain(next) && !Array.isArray(next)) throw new Error(`World patch path ${path.join('/')} does not exist`);
    at = step(at, key, next as Rec | Listed[]);
  }
  return at;
}

export type LiveBody = Omit<TurnState, 'obstacles'>;
export type WorldStream = { ops: PatchOp[]; removed: Vehicle[]; obstacles: ObstacleSync; patches: number };
export type LiveStepEntry = {
  step: number;
  frames: Record<string, VehicleFrame>;
  records: TimedRecord[];
  destroyed: string[];
  crashes: Crash[];
  breaks: Break[];
  sight: LiveSight | null;
  events: GameEvent[];
  opened: boolean;
  closedTurn: number | null;
  stream: WorldStream | null;
};
export type LiveRequest =
  | { kind: 'live-start'; world: LiveBody; obstacles: Obstacle[]; questLanguage: QuestLanguage }
  | { kind: 'live-tick'; ms: number; stick: Stick | null; questLanguage: QuestLanguage }
  | { kind: 'live-pause'; seq: number }
  | { kind: 'live-resume'; world: TurnState | null }
  | { kind: 'live-patch'; patch: WorldPatch }
  | { kind: 'live-gear-roll'; rolls: GearRoll[]; world: LiveBody };
export type LiveReply =
  | { live: true; kind: 'live-news'; entries: LiveStepEntry[] }
  | { live: true; kind: 'live-synced'; seq: number; world: LiveBody; obstacles: ObstacleSync; step: number; patches: number }
  | { live: true; kind: 'live-gear'; key: string; loadout: NpcLoadout }
  | { live: true; kind: 'live-ready' }
  | { live: true; error: string };

export function isLiveRequest(request: { kind: string }): request is LiveRequest {
  return request.kind.startsWith('live-');
}

export function bodyOf(w: World): LiveBody {
  const { terrain: _terrain, obstacles: _obstacles, ...body } = w;
  return body;
}

function shadowOf(w: World): Rec {
  const { terrain: _terrain, obstacles: _obstacles, events: _events, removed: _removed, player, ...rest } = w;
  const { explored, ...seen } = player;
  const copy = structuredClone({ ...rest, player: seen }) as Rec;
  (copy.player as Rec).explored = explored;
  return copy;
}

function streamOps(shadow: Rec, w: World): PatchOp[] {
  const ops: PatchOp[] = [];
  diffFields(shadow, w as unknown as Rec, [], ops);
  for (const op of ops) applyOp(shadow, op.remove ? op : { path: op.path, value: structuredClone(op.value) });
  return ops;
}

export function streamedWorld(world: World, ops: readonly PatchOp[]): World {
  const next = { ...world } as unknown as Rec;
  for (const op of ops) applyOp(next, op, copyAlong);
  return next as unknown as World;
}

function copyAlong(parent: Rec | Listed[], key: string, found: Rec | Listed[]): Rec | Listed[] {
  const copy = Array.isArray(found) ? [...found] : { ...found };
  if (Array.isArray(parent)) parent[parent.indexOf(found as unknown as Listed)] = copy as Listed;
  else parent[key] = copy;
  return copy;
}

export class LiveWorker {
  private live: LiveGame | null = null;
  private shadow: Rec = {};
  private readonly removedSent = new Set<string>();
  private streamedPatches = 0;
  private newsSinceStream = false;
  private owed = 0;
  private step = 0;
  private patches = 0;
  private paused = false;
  private sent: readonly Obstacle[] = [];
  private warming = 0;
  private announced = false;

  constructor(private readonly post: (reply: LiveReply) => void, private readonly askGear: ((request: Extract<LiveRequest, { kind: 'live-gear-roll' }>) => void) | null) {}

  gearArrived(reply: LiveReply): void {
    if ('error' in reply) throw new Error(`Gear worker failed: ${reply.error}`);
    if (reply.kind !== 'live-gear') throw new Error(`Gear worker sent ${reply.kind}`);
    this.live?.addGear(reply.key, reply.loadout);
  }

  handle(request: LiveRequest, terrain: World['terrain'] | null): void {
    const token = ++this.warming;
    try {
      this.dispatch(request, terrain);
    } catch (error) {
      this.post({ live: true, error: errorText(error) });
      return;
    }
    setTimeout(() => this.warm(token), 0);
  }

  private dispatch(request: LiveRequest, terrain: World['terrain'] | null): void {
    if (request.kind === 'live-start') return this.start(request, terrain);
    if (request.kind === 'live-tick') return this.tick(request.ms, request.stick, request.questLanguage);
    this.control(request);
  }

  private control(request: Exclude<LiveRequest, { kind: 'live-start' | 'live-tick' }>): void {
    if (request.kind === 'live-pause') return this.pause(request.seq);
    if (request.kind === 'live-resume') return this.resume(request.world);
    if (request.kind === 'live-patch') return this.patch(request.patch);
    this.rollAll(request.rolls, request.world);
  }

  private game(): LiveGame {
    if (!this.live) throw new Error('Live worker has no game; live-start must come first');
    return this.live;
  }

  private start(request: Extract<LiveRequest, { kind: 'live-start' }>, terrain: World['terrain'] | null): void {
    if (!terrain) throw new Error('Live worker has no terrain');
    this.live?.free();
    const world: World = { ...request.world, obstacles: request.obstacles, terrain };
    this.live = inQuestLanguage(request.questLanguage, () => new LiveGame(world));
    this.announced = false;
    this.sent = request.obstacles;
    this.owed = 0;
    this.step = 0;
    this.patches = 0;
    this.paused = false;
    this.reshadow(this.live.world);
  }

  private tick(ms: number, stick: Stick | null, language: QuestLanguage): void {
    const live = this.game();
    if (this.paused) throw new Error('Live worker got a tick while paused');
    if (!(ms >= 0)) throw new Error(`Live tick needs a time of zero or more, got ${ms}`);
    this.owed += (ms * PHYSICS.stepsPerSecond) / 1000;
    const due = Math.floor(this.owed);
    this.owed -= due;
    const entries = inQuestLanguage(language, () => this.run(live, due, stick));
    this.post({ live: true, kind: 'live-news', entries });
    this.orderGear(live);
  }

  private run(live: LiveGame, due: number, stick: Stick | null): LiveStepEntry[] {
    const entries: LiveStepEntry[] = [];
    for (let i = 0; i < due; i++) {
      const news = live.advance(1, stick);
      if (news.steps === 0) break;
      this.step++;
      entries.push(this.entry(live, news));
    }
    const last = entries.at(-1);
    if (last && !last.stream && this.streamDue()) last.stream = this.stream(live.world);
    return entries;
  }

  private entry(live: LiveGame, news: LiveStepNews): LiveStepEntry {
    const { records, destroyed, crashes, breaks, sight, events, opened } = news;
    if (worldNews(news)) this.newsSinceStream = true;
    if (opened) this.removedSent.clear();
    const closed = news.closed.length > 0;
    return { step: this.step, frames: live.latestFrames(), records, destroyed, crashes, breaks, sight, events, opened, closedTurn: closed ? live.world.turn : null, stream: closed ? this.stream(live.world) : null };
  }

  private streamDue(): boolean {
    return this.patches !== this.streamedPatches || this.newsSinceStream;
  }

  private stream(w: World): WorldStream {
    this.streamedPatches = this.patches;
    this.newsSinceStream = false;
    const ops = timed('live-stream', () => streamOps(this.shadow, w));
    const removed = w.removed.filter((v) => !this.removedSent.has(v.id));
    for (const v of removed) this.removedSent.add(v.id);
    return { ops, removed, obstacles: this.syncObstacles(w), patches: this.patches };
  }

  private reshadow(w: World): void {
    this.shadow = shadowOf(w);
    this.streamedPatches = this.patches;
    this.newsSinceStream = false;
    this.removedSent.clear();
    for (const v of w.removed) this.removedSent.add(v.id);
  }

  private syncObstacles(w: World): ObstacleSync {
    const sync = diffObstacles(this.sent, w.obstacles);
    this.sent = w.obstacles;
    return sync;
  }

  private orderGear(live: LiveGame): void {
    if (!this.askGear) return;
    const rolls = live.gearWanted();
    if (rolls.length > 0) this.askGear({ kind: 'live-gear-roll', rolls, world: bodyOf(live.world) });
  }

  private rollAll(rolls: readonly GearRoll[], world: LiveBody): void {
    for (const roll of rolls) this.post({ live: true, kind: 'live-gear', key: gearKey(roll.ask), loadout: timed('gear-roll', () => rollGear(world, roll)) });
  }

  private pause(seq: number): void {
    const w = this.game().world;
    this.paused = true;
    this.post({ live: true, kind: 'live-synced', seq, world: bodyOf(w), obstacles: this.syncObstacles(w), step: this.step, patches: this.patches });
    this.reshadow(w);
  }

  private resume(world: TurnState | null): void {
    const live = this.game();
    this.paused = false;
    if (!world) return;
    live.command((w) => ({ ...world, terrain: w.terrain, events: [], removed: [] }));
    this.reshadow(live.world);
  }

  private patch(patch: WorldPatch): void {
    this.patches++;
    this.game().command((w) => {
      const next: World = { ...w, events: [], removed: [] };
      applyWorldPatch(next, patch);
      return next;
    });
  }

  private warm(token: number): void {
    const live = this.live;
    if (token !== this.warming || !live) return;
    try {
      live.warmUntil(performance.now() + (this.paused ? PERF.routes.idleSliceMs : PERF.routes.playSliceMs));
    } catch (error) {
      this.post({ live: true, error: errorText(error) });
      return;
    }
    this.announceRoads(live);
    if (!live.warmed()) setTimeout(() => this.warm(token), 0);
  }

  private announceRoads(live: LiveGame): void {
    if (this.announced || !live.roadsReady()) return;
    this.announced = true;
    this.post({ live: true, kind: 'live-ready' });
  }
}
