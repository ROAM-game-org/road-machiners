import { CHASSIS } from '../data/chassis';
import { npcPlanners, planNpcOrder } from '../sim/ai';
import { advanceFar, settleWoken } from '../sim/far';
import { spreadOverSecond } from '../sim/live-schedule';
import { campWarmSteps } from '../sim/camp-warm';
import { buildCellsAround, prepareRouteTerrain } from '../sim/nav/layer';
import { warmRoutes } from '../sim/path';
import { timed } from '../perf';
import { hasTimedFire, type TimedRecord } from '../sim/timed-combat';
import { isOnRope } from '../sim/tow';
import type { GameEvent, Vehicle, World } from '../sim/types';
import { dist, type Vec } from '../sim/vec';
import { closeTurn, openLiveSecond, playerCanAct, type OpenedTurn } from '../sim/world';
import type { Crash } from './contacts';
import { buildDrive, freeDrive, type Break, type Drive, type Stick, type TurnResult } from './drive';
import { blendFrames, TURN_STEPS, type VehicleFrame } from './frames';
import { LiveRun } from './live-run';
import { applyTurn, exploreBodiless, exploreSight, LIVE_SIGHT_STEP, sightAlong, warmRadii, WARM_RING, type LiveSight } from './turn';

export type LiveSecondClosed = { removed: Vehicle[]; result: TurnResult };

export type LiveStepNews = {
  records: TimedRecord[];
  destroyed: string[];
  crashes: Crash[];
  breaks: Break[];
  sight: LiveSight | null;
  events: GameEvent[];
  closed: LiveSecondClosed[];
  steps: number;
};

type OpenSecond = { opened: OpenedTurn; step: number; planners: Map<number, string[]>; far: Map<number, string[]>; farByCombat: boolean; recordsSeen: number; destroyedSeen: Set<string>; crashesSeen: number; breaksSeen: number; eventsSeen: number };

export class LiveGame {
  private readonly drive: Drive;
  private readonly run: LiveRun;
  private open: OpenSecond | null = null;
  private sightFrom: Vec | null = null;
  private readonly warmups: ((deadline: number) => boolean)[];

  constructor(private w: World) {
    prepareRouteTerrain(w.terrain);
    this.drive = buildDrive(w);
    this.run = new LiveRun(this.drive, w);
    this.warmups = warmupsOf(w);
  }

  get world(): World {
    return this.w;
  }

  canStep(): boolean {
    return this.open !== null || canOpen(this.w);
  }

  advance(steps: number, stick: Stick | null): LiveStepNews {
    const news: LiveStepNews = { records: [], destroyed: [], crashes: [], breaks: [], sight: null, events: [], closed: [], steps: 0 };
    for (let i = 0; i < steps && this.canStep(); i++) {
      this.stepOnce(this.open ?? this.openSecond(news), stick, news);
      news.steps++;
    }
    return news;
  }

  warmUntil(deadline: number): void {
    while (this.warmups.length > 0 && performance.now() < deadline) {
      if (!timed('live-warm', () => this.warmups[0](deadline))) this.warmups.shift();
    }
  }

  command(fn: (w: World) => World): World {
    const before = this.w;
    const next = fn(before);
    if (next === before) return next;
    next.events = [...before.events, ...next.events];
    next.removed = [...before.removed, ...next.removed];
    this.w = next;
    this.run.adopt(next);
    if (this.open) this.open.eventsSeen = next.events.length;
    return next;
  }

  frameOf(id: string, alpha: number): VehicleFrame | null {
    if (!this.run.cars.some((c) => c.v.id === id)) return null;
    const { previous, latest } = this.run.stepFrames(id);
    return blendFrames(previous, latest, alpha);
  }

  free(): void {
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
      breaksSeen: 0,
      eventsSeen: w.events.length,
    };
    return this.open;
  }

  private stepOnce(second: OpenSecond, stick: Stick | null, news: LiveStepNews): void {
    this.runSlot(second);
    const playerId = this.w.player.vehicleId;
    const steers = playerCanAct(this.w);
    timed('live-physics', () => this.run.step((id) => (id === playerId && steers ? stick : null)));
    this.collect(second, news);
    timed('live-sight', () => this.sample(news));
    second.step++;
    if (second.step === TURN_STEPS) news.closed.push(timed('live-close', () => this.closeSecond(second, news)));
  }

  private runSlot(second: OpenSecond): void {
    for (const id of second.planners.get(second.step) ?? []) timed('live-think', () => this.think(id));
    if (second.farByCombat) return;
    for (const id of second.far.get(second.step) ?? []) timed('live-far', () => this.moveFar(id));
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
    applyTurn(w, result);
    if (this.drive.bodies[w.player.vehicleId] === undefined) exploreBodiless(w);
    closeTurn(w, second.opened);
    this.collect(second, news);
    this.open = null;
    return { removed: w.removed, result };
  }
}

function warmupsOf(w: World): ((deadline: number) => boolean)[] {
  const me = w.vehicles.find((v) => v.id === w.player.vehicleId);
  if (!me) throw new Error(`Player vehicle ${w.player.vehicleId} is missing from the live world`);
  const near = warmRadii(w);
  const every = [...new Set([...near, ...Object.values(CHASSIS).map((c) => c.radius)])];
  const layers = every.map((radius) => () => (warmRoutes(w, [radius]), false));
  const nearCells = (deadline: number) => buildCellsAround(w.terrain, me.pos, deadline, WARM_RING, near);
  const camps = campWarmSteps(w).map((step) => () => (step(), false));
  const allCells = (deadline: number) => buildCellsAround(w.terrain, me.pos, deadline, w.terrain.size, every);
  return [...layers, nearCells, ...camps, allCells];
}

function canOpen(w: World): boolean {
  return w.player.state !== 'dead' && !w.player.call && !w.player.quests.live;
}
