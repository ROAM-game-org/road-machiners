import {
  type DriveSnapshot,
  restFrames,
  frameWheels,
  restWheels,
  trailFrames,
  TURN_STEPS,
  type UnitWheels,
  type TurnResult,
} from "../phys/drive";
import type { TurnClock } from "./render/hazards";
import { fitsBody, frameAt, type VehicleFrame } from "../phys/frames";
import { joinTurn, postLabel, wallClock, SentObstacles,withTail, type LiveSight, type PreparedTurn, type Tail, type TerrainRequest, type IdleFailure, type TerrainReady, type TurnRequest, type TurnResponse } from "../phys/turn";
import { CONFIG, steppedSpeedIndex } from "../config";
import { PHYSICS } from "../data/physics";
import type { QuestLanguage } from "../data/quests";
import { mergePerf, record, timed, type PerfStat } from "../perf";
import { noteError, reportError } from "./crash";
import { inCombat } from "../sim/combat";
import { playerVehicle } from "../sim/damage";
import { currentQuestLanguage } from "../sim/quests";
import type { GameEvent, Vehicle, World } from "../sim/types";
import { dist, type Vec } from "../sim/vec";
import { isOnRope, isTowed } from "../sim/tow";
import { autoRuns, playerCanAct, threatToPlayer, waitsOnPlayer } from "../sim/world";
import { stopsTravel } from "./travel-stops";
import { WorkerLoad, workerFailure } from "./worker-load";
import { packedBuffers, packTerrain } from "../sim/terrain";

export type LiveVision = {
  visible: Set<number>;
  explored: Uint8Array;
  sight: LiveSight;
  shown: number;
};

export function nextSightSample(live: LiveVision, step: number): number | null {
  let k = live.shown;
  while (k + 1 < live.sight.steps.length && live.sight.steps[k + 1] <= step) k++;
  if (k === live.shown) return null;
  for (let i = live.shown + 1; i <= k; i++) for (const t of live.sight.tiles[i]) live.explored[t] = 1;
  live.shown = k;
  live.visible = new Set(live.sight.tiles[k]);
  return k;
}

const STEP_MS = 1000 / PHYSICS.stepsPerSecond;
const END_SLACK_MS = 1e-6;
export const MOVE_MS = TURN_STEPS * STEP_MS;

export function stepShownMs(step: number): number {
  return (step + 1) * STEP_MS;
}

export function lightTurnOf(world: World, a: Playback | null): number {
  return a ? world.turn - 1 + Math.min(1, a.elapsed / MOVE_MS) : world.turn;
}

export function turnClockOf(a: Playback | null): TurnClock | null {
  return a ? { before: a.before, progress: Math.min(1, a.elapsed / MOVE_MS), moved: a.moved, hookedLines: a.hookedLines } : null;
}

type Pose = { pos: Vec; heading: number };
type OpenStop = { tail: Tail; ends: Record<string, Pose> };

export class FastPace {
  private speed = 1;

  step(realMs: number, target: number, easeSpan: number): number {
    if (!(realMs >= 0)) throw new Error(`The pace only moves forward, got ${realMs} ms`);
    if (!(target >= 1)) throw new Error(`A pace target is at least 1, got ${target}`);
    const reach = ((easeSpan - 1) * realMs) / CONFIG.playEaseMs;
    this.speed += Math.max(-reach, Math.min(reach, target - this.speed));
    return this.speed;
  }
}

export class Creep {
  private readonly endMs: number;
  private ms: number;
  private readonly shown = new Map<string, { ms: number; frame: VehicleFrame }>();

  constructor(private readonly tail: Tail, private readonly starts: Record<string, VehicleFrame>, overshootMs: number) {
    if (!(overshootMs >= 0)) throw new Error(`A slowdown starts at or after the turn end, got ${overshootMs} ms`);
    this.ms = overshootMs;
    this.endMs = Math.max(0, ...Object.values(tail.frames).map((fs) => fs.length)) * STEP_MS;
  }

  commit(world: World, ends: Record<string, Pose> | null): { world: World; drive: DriveSnapshot } {
    const poses = ends ? Object.fromEntries(Object.entries(this.tail.poses).filter(([id]) => this.atEnd(world, id, ends[id]))) : this.tail.poses;
    return { world: withTail(world, poses), drive: this.tail.next };
  }

  private atEnd(world: World, id: string, end: Pose | undefined): boolean {
    const v = world.vehicles.find((w) => w.id === id);
    return !!v && !!end && v.pos.x === end.pos.x && v.pos.y === end.pos.y && v.heading === end.heading;
  }

  endDrive(): DriveSnapshot {
    return this.tail.next;
  }

  tick(ms: number): void {
    if (!(ms >= 0)) throw new Error(`A slowdown only moves forward, got ${ms} ms`);
    this.ms += ms;
  }

  frameOf(v: Vehicle): VehicleFrame | undefined {
    return this.keepsTruck(v) ? this.frameAtMs(v.id, this.shownMs()) : undefined;
  }

  private keepsTruck(v: Vehicle): boolean {
    const first = this.tail.frames[v.id]?.[0];
    return this.endsWhere(v) && (!first || fitsBody(first, v.chassisId));
  }

  private endsWhere(v: Vehicle): boolean {
    const end = this.tail.poses[v.id];
    return Boolean(end) && end.pos.x === v.pos.x && end.pos.y === v.pos.y && end.heading === v.heading;
  }

  private frameAtMs(id: string, ms: number): VehicleFrame | undefined {
    const kept = this.shown.get(id);
    if (kept?.ms === ms) return kept.frame;
    const frame = frameAt(this.tail.frames[id], ms / STEP_MS - 1, this.starts[id]);
    if (frame) this.shown.set(id, { ms, frame });
    return frame;
  }

  isMoving(): boolean {
    return !this.reachedEnd();
  }

  joinOf(world: World, shown: Record<string, VehicleFrame>): { starts: Record<string, VehicleFrame>; elapsed: number } {
    if (!this.reachedEnd()) return { starts: { ...shown }, elapsed: 0 };
    const ends = world.vehicles.flatMap((v) => (this.frameOf(v) ? [[v.id, this.tail.frames[v.id].at(-1)!] as const] : []));
    return { starts: { ...shown, ...Object.fromEntries(ends) }, elapsed: Math.max(0, this.ms - this.endMs) };
  }

  leftMs(): number {
    return Math.max(0, this.endMs - this.ms);
  }

  private reachedEnd(): boolean {
    return this.ms >= this.endMs - END_SLACK_MS;
  }

  private shownMs(): number {
    return Math.min(this.ms, this.endMs);
  }
}

export type Playback = {
  result: PreparedTurn["result"];
  tail: Tail | null;
  starts: Record<string, VehicleFrame>;
  before: World;
  elapsed: number;
  moved: boolean;
  impacts: boolean;
  combat: boolean;
  volley: boolean;
  impactAtMs: number;
  shotAims: Map<string, string>;
  hookedLines: Set<string>;
};

export function committedWorld(world: World, playback: Playback | null): World {
  return playback ? playback.before : world;
}

function entersTheLight(event: GameEvent): boolean {
  return event.t === "info" && (event.note.id === "hazard" || event.note.id === "core");
}

export function overshoots(world: World, next: Pick<World, "events" | "vehicles">): boolean {
  const me = playerVehicle(world);
  if (me.order?.kind !== "through") return false;
  const passed = next.events.some((e) => e.t === "arrived" && e.vehicle === me.id);
  const after = next.vehicles.find((v) => v.id === me.id);
  if (!passed || !after) return false;
  return dist(after.pos, me.order.dest) > dist(me.pos, me.order.dest);
}

const threats = new WeakMap<World, Vehicle[]>();

export function threatsIn(world: World): Vehicle[] {
  const known = threats.get(world);
  if (known) return known;
  const found = world.vehicles.filter((v) => threatToPlayer(world, v));
  threats.set(world, found);
  return found;
}

export function addRopeFrames(before: World, after: World, frames: TurnResult["frames"], shown: Record<string, VehicleFrame>): void {
  for (const v of after.vehicles) {
    if (!isOnRope(after, v.id) && (frames[v.id] || !isOnRope(before, v.id))) continue;
    frames[v.id] = v.trail.length < 2 ? restFrames(after, v) : trailFrames(after, v, startWheels(v, shown));
  }
}

function fittingStarts(world: World, starts: Record<string, VehicleFrame>): Record<string, VehicleFrame> {
  const chassisOf = new Map<string, string>();
  for (const v of [...world.vehicles, ...world.removed]) chassisOf.set(v.id, v.chassisId);
  return Object.fromEntries(Object.entries(starts).filter(([id, frame]) => chassisOf.has(id) && fitsBody(frame, chassisOf.get(id)!)));
}

function startWheels(v: Vehicle, shown: Record<string, VehicleFrame>): UnitWheels {
  const frame = shown[v.id];
  return frame && fitsBody(frame, v.chassisId) ? frameWheels(frame) : restWheels(v.chassisId);
}

export function canTravel(world: World): boolean {
  return mayResume(world) && !world.events.some((event) => stopsTravel(event, world));
}

function mayResume(world: World): boolean {
  const me = playerVehicle(world);
  return playerCanAct(world) && !me.direct && !inCombat(world, me);
}

function followsOrder(world: World): boolean {
  const order = playerVehicle(world).order;
  return mayResume(world) && order !== null && order.kind !== "brake";
}

function plansFight(world: World): boolean {
  const me = playerVehicle(world);
  return playerCanAct(world) && !me.direct && inCombat(world, me);
}

export class Travel {
  private plan: { world: World; since: number } | null = null;
  private automatic = false;
  private speedIndex = 0;
  private pressedAt: number | null = null;
  private requested = false;
  private stepped = false;
  private autoHalted = false;
  private autoPress = false;
  private tapHalts = false;
  private remainder = 0;
  private readonly pace = new FastPace();
  private readonly turns: TurnPreparation;
  private creep: Creep | null = null;
  private open: OpenStop | null = null;
  private waitingSince: number | null = null;
  onTurnWait: ((ms: number, now: number) => void) | null = null;

  constructor(private readonly holdMs: number, tailSteps: number) {
    this.turns = new TurnPreparation(tailSteps);
  }

  pause(): void {
    this.waitingSince = null;
    this.automatic = false;
    this.requested = false;
    this.dropPress();
  }

  press(now: number, playing: boolean, followWaypoint: boolean): boolean {
    if (this.pressedAt !== null) return false;
    this.pressedAt = now;
    const step = !this.automatic && !playing;
    this.automatic = step && followWaypoint;
    this.requested = false;
    return step;
  }

  pressTurn(playing: boolean, world: World): { step: boolean; queues: boolean } {
    if (autoRuns(world)) {
      if (this.pressedAt !== null) return { step: false, queues: false };
      this.tapHalts = !this.autoHalted;
      this.autoHalted = false;
      this.autoPress = true;
      this.pressedAt = performance.now();
      return { step: false, queues: false };
    }
    const queues = playing && this.stepped;
    return { step: this.press(performance.now(), playing, followsOrder(world)), queues };
  }

  autoAllowed(world: World): boolean {
    if (!autoRuns(world)) this.autoHalted = false;
    return autoRuns(world) && !this.autoHalted;
  }

  isAuto(world: World): boolean {
    return this.automatic || (autoRuns(world) && !this.autoHalted);
  }

  stopAuto(world: World): boolean {
    if (!this.isAuto(world)) return false;
    if (autoRuns(world)) this.autoHalted = true;
    this.pause();
    return true;
  }

  abandon(world: World): void {
    this.stopAuto(world);
    this.pause();
  }

  release(now = performance.now()): void {
    if (this.autoPress && this.tapHalts && !this.isFast(now)) this.autoHalted = true;
    this.dropPress();
  }

  private dropPress(): void {
    this.pressedAt = null;
    this.autoPress = false;
    this.tapHalts = false;
  }

  private deciding(now: number): boolean {
    return this.autoPress && this.tapHalts && this.pressedAt !== null && !this.isFast(now);
  }

  isFast(now: number): boolean {
    return this.pressedAt !== null && now - this.pressedAt >= this.holdMs;
  }

  update(safe: boolean, hasWaypoint: boolean): void {
    if (!safe || !hasWaypoint) this.automatic = false;
  }

  updateWorld(world: World, sighted: boolean): void {
    if (!autoRuns(world) && (this.autoPress || world.events.some(entersTheLight))) this.dropPress();
    const order = playerVehicle(world).order;
    this.update(this.travelsOn(world, sighted), order !== null && order.kind !== "brake");
  }

  private travelsOn(world: World, sighted: boolean): boolean {
    return canTravel(world) && !sighted;
  }

  shouldAdvance(now: number): boolean {
    return this.automatic || this.isFast(now);
  }
  isPlaying(playback: Playback | null): boolean {
    return playback !== null || this.requested;
  }
  isAdvancing(playback: Playback | null, now: number): boolean {
    return this.isPlaying(playback) || this.shouldAdvance(now);
  }

  sendTerrain(terrain: World["terrain"], onReady: () => void): void {
    this.turns.sendTerrain(terrain, onReady);
  }

  warm(world: World, drive: DriveSnapshot): Promise<void> {
    return this.turns.warm(world, drive);
  }

  routeMsOfLastTurn(): number | null {
    return this.turns.routeMsOfLastTurn();
  }

  request(world: World, drive: DriveSnapshot): void {
    this.stepped = !this.automatic && !autoRuns(world);
    this.requested = true;
    this.turns.prepare(world, drive);
  }

  private runsOnItsOwn(world: World, now: number): boolean {
    return this.autoAllowed(world) && !this.deciding(now);
  }

  private wantsTurn(world: World, now: number): boolean {
    return !waitsOnPlayer(world) && (this.isAdvancing(null, now) || this.runsOnItsOwn(world, now));
  }

  takeReady(world: World, drive: DriveSnapshot, now: number, held = false): PreparedTurn | null {
    if (world.player.state === "dead" || waitsOnPlayer(world)) {
      this.pause();
      return null;
    }
    if (held || this.deciding(now) || !this.wantsTurn(world, now)) {
      this.waitingSince = null;
      return null;
    }
    this.turns.prepare(world, drive);
    if (this.creep?.isMoving()) return null;
    this.waitingSince ??= now;
    return this.takePrepared(world, now);
  }

  private takePrepared(world: World, now: number): PreparedTurn | null {
    const prepared = this.turns.take(world);
    if (!prepared) return null;
    if (!this.requested) this.stepped = false;
    if (!this.requested && overshoots(world, prepared.world)) {
      this.pause();
      return null;
    }
    this.requested = false;
    const waited = now - (this.waitingSince ?? now);
    record("turn-wait", waited);
    this.onTurnWait?.(waited, now);
    this.waitingSince = null;
    return prepared;
  }

  continues(world: World, now: number): boolean {
    return !waitsOnPlayer(world) && (this.shouldAdvance(now) || this.runsOnItsOwn(world, now));
  }

  stopAt(playback: Playback, world: World, shown: Record<string, VehicleFrame>, now: number, overshootMs: number): { world: World; drive: DriveSnapshot; leftMs: number } | null {
    const stops = playback.tail !== null && !this.continues(world, now);
    this.open = playback.tail !== null && !stops ? { tail: playback.tail, ends: endPoses(world) } : null;
    this.creep = stops ? new Creep(playback.tail!, { ...shown }, overshootMs) : null;
    return this.creep ? { ...this.creep.commit(world, null), leftMs: this.creep.leftMs() } : null;
  }

  settleStop(world: World, shown: Record<string, VehicleFrame>, now: number): { world: World; drive: DriveSnapshot; leftMs: number } | null {
    const open = this.open;
    if (!open || this.continues(world, now)) return null;
    this.open = null;
    this.creep = new Creep(open.tail, { ...shown }, 0);
    return { ...this.creep.commit(world, open.ends), leftMs: this.creep.leftMs() };
  }

  tickCreep(ms: number): void {
    this.creep?.tick(ms);
  }

  timeWanted(world: World, now: number): boolean {
    return this.open !== null || (this.isAdvancing(null, now) && this.turns.isReady(world) && !waitsOnPlayer(world));
  }

  playedFrame(v: Vehicle, a: Playback | null, at: number | null): VehicleFrame | undefined {
    if (a && at !== null) return frameAt(a.result.frames[v.id], at, a.starts[v.id]);
    return this.creep?.frameOf(v);
  }

  trucksRoll(turnPlaying: boolean): boolean {
    return turnPlaying || this.isCreeping();
  }

  isCreeping(): boolean {
    return this.creep?.isMoving() ?? false;
  }

  prepareNext(world: World, playback: Playback | null, now: number, drive: DriveSnapshot): void {
    if (!playback) return this.prepareResume(world, drive, now);
    if (this.continues(world, now)) this.turns.prepare(world, this.creep?.endDrive() ?? playback.result.next);
  }

  private prepareResume(world: World, drive: DriveSnapshot, now: number): void {
    if (this.wantsTurn(world, now) || waitsOnPlayer(world)) return;
    if (followsOrder(world) || this.fightPlanReady(world, now)) this.turns.prepare(world, drive);
  }

  private fightPlanReady(world: World, now: number): boolean {
    return plansFight(world) && this.planSettled(world, now) && !this.turns.computing();
  }

  private planSettled(world: World, now: number): boolean {
    if (this.plan?.world !== world) this.plan = { world, since: now };
    return now - this.plan.since >= CONFIG.fightPlanSettleMs;
  }

  beginPlayback(
    before: World,
    prepared: PreparedTurn,
    elapsed: number,
    shown: Record<string, VehicleFrame>,
  ): { world: World; playback: Playback; towed: boolean } {
    if (waitsOnPlayer(before)) throw new Error(`A turn began while the game waits on the player: ${waitReason(before)}`);
    const world = { ...prepared.world, terrain: before.terrain };
    const join = this.endCreep(before, shown, elapsed);
    addRopeFrames(before, world, prepared.result.frames, join.starts);
    if (playerCanAct(before) && !playerCanAct(world)) this.pause();
    else if (!playerCanAct(world)) {
      this.automatic = false;
      this.requested = false;
    }
    const towed = isTowed(before) || isTowed(world);
    const playback: Playback = {
      result: prepared.result,
      tail: prepared.tail,
      starts: join.starts,
      before,
      elapsed: join.elapsed,
      moved: false,
      impacts: false,
      combat: false,
      volley: false,
      impactAtMs: 0,
      shotAims: new Map(),
      hookedLines: new Set(),
    };
    return { world, playback, towed };
  }

  private endCreep(before: World, shown: Record<string, VehicleFrame>, elapsed: number): { starts: Record<string, VehicleFrame>; elapsed: number } {
    const join = this.creep?.joinOf(before, shown) ?? { starts: { ...shown }, elapsed };
    this.creep = null;
    this.open = null;
    return { starts: fittingStarts(before, join.starts), elapsed: join.elapsed };
  }

  paceSpeed(world: World, now: number, realMs: number, fastSpeed: number): number {
    const outrunsNothing = this.turns.isReady(world) || !this.continues(world, now);
    const picked = this.getSpeed();
    const held = this.isFast(now) && outrunsNothing ? this.keptStep(Math.max(fastSpeed, picked)) : 1;
    return this.pace.step(realMs, Math.max(held, picked), fastSpeed);
  }

  getSpeed(): number {
    return this.keptStep(CONFIG.travelSpeeds[this.speedIndex]);
  }

  private keptStep(speed: number): number {
    const reach = Math.min(speed, this.turns.keptSpeed());
    let kept = 1;
    for (const step of CONFIG.travelSpeeds) if (step <= reach && step > kept) kept = step;
    return kept;
  }

  getSpeedIndex(): number {
    return this.speedIndex;
  }

  setSpeedIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= CONFIG.travelSpeeds.length) throw new Error(`No travel speed at index ${index}`);
    this.speedIndex = index;
  }

  stepSpeed(delta: 1 | -1): void {
    this.speedIndex = steppedSpeedIndex(this.speedIndex, delta);
  }

  finishClock(elapsed: number, finishAt: number): void {
    const remainder = elapsed - finishAt;
    if (remainder >= MOVE_MS) throw new Error(`A turn ended ${remainder} ms late, a full turn of ${MOVE_MS} ms or more`);
    this.remainder = remainder;
  }
  getRemainder(wasPlaying: boolean): number {
    return wasPlaying ? this.remainder : 0;
  }
}

function workerErrorHead(workerStack: string): { name: string | null; message: string } {
  const head = workerStack.split("\n")[0];
  const named = /^(\w*Error): (.*)$/.exec(head);
  return named ? { name: named[1], message: named[2] } : { name: null, message: head };
}

export function workerError(workerStack: string): Error {
  const { name, message } = workerErrorHead(workerStack);
  const error = new Error(message);
  if (name) error.name = name;
  error.stack = workerStack;
  return error;
}

export function isTerrainReady(response: object): response is TerrainReady {
  return "terrainReady" in response;
}

export function isIdleFailure(response: object): response is IdleFailure {
  return "idleError" in response;
}

export function noteIdleFailure(failure: IdleFailure): void {
  noteError(workerError(failure.idleError));
}

function endPoses(world: World): Record<string, Pose> {
  return Object.fromEntries(world.vehicles.map((v) => [v.id, { pos: v.pos, heading: v.heading }]));
}

export class TurnFailure extends Error {
  constructor(workerStack: string, readonly drive: DriveSnapshot) {
    const { name, message } = workerErrorHead(workerStack);
    super(message);
    if (name) this.name = name;
    this.stack = workerStack;
  }
}

type WantedTurn = {
  id: number | null;
  before: World;
  lang: QuestLanguage;
  drive: DriveSnapshot;
  ready: PreparedTurn | null;
  failure: string | null;
  postedAt: number;
};

const ROUTE_TIMERS = ["route", "route-ahead", "coarse-trip"];

function routeMsOf(perf: Record<string, PerfStat>): number {
  return ROUTE_TIMERS.reduce((sum, name) => sum + (perf[name]?.total ?? 0), 0);
}

export class TurnPreparation {
  private readonly load = new WorkerLoad("turn worker");
  private worker: Worker | null = null;
  private terrain: World["terrain"] | null = null;
  private readonly obstacles = new SentObstacles();
  private serial = 0;
  private warmId = 0;
  private warmed: (() => void) | null = null;
  private terrainReady: (() => void) | null = null;
  private pending: WantedTurn | null = null;
  private running: number | null = null;
  private lastRouteMs: number | null = null;
  private prepSamples: number[] = [];
  private prepMedian: number | null = null;

  constructor(private readonly tailSteps: number) {}

  private createWorker(): Worker {
    const worker = new Worker(new URL("../phys/turn-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<TurnResponse>) => {
      if (isTerrainReady(event.data)) return this.settleTerrain();
      if (isIdleFailure(event.data)) return noteIdleFailure(event.data);
      this.receive(event.data);
      this.finish(event.data.id);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      if (worker !== this.worker) return;
      this.settleWarm();
      if (this.load.failed(event, () => this.restart())) return this.dropWorker();
      this.failRunning(workerFailure("Turn worker", event));
    };
    worker.onmessageerror = () => this.failRunning("Could not read turn worker response");
    return worker;
  }

  private settleTerrain(): void {
    this.terrainReady?.();
    this.terrainReady = null;
  }

  private receive(response: Exclude<TurnResponse, IdleFailure | TerrainReady>): void {
    this.load.loaded();
    if (response.id === this.warmId) this.settleWarm();
    if ("error" in response) return this.fail(response.id, response.error);
    if (response.idle) mergePerf(response.idle);
    if (response.id === this.warmId) return mergePerf({ "turn-warm": response.perf.turn });
    this.lastRouteMs = routeMsOf(response.perf);
    mergePerf(response.perf);
    record("turn-reply", wallClock() - response.sentAt);
    if (this.pending?.id !== response.id) return;
    this.notePrep(performance.now() - this.pending.postedAt);
    const before = this.pending.before;
    this.pending.ready = timed("turn-decode", () => joinTurn(response.turn, response.obstacles, before));
  }

  private finish(id: number | null): void {
    if (id === this.running) this.running = null;
    this.postPending();
  }

  private failRunning(message: string): void {
    const id = this.running;
    this.fail(id, message);
    this.finish(id);
  }

  private dropWorker(): void {
    this.worker?.terminate();
    this.worker = null;
    this.terrain = null;
    this.obstacles.forget();
    this.running = null;
  }

  private restart(): void {
    if (this.pending && !this.pending.ready) this.pending.id = null;
    this.postPending();
  }

  private notePrep(ms: number): void {
    this.prepSamples = [...this.prepSamples, ms].slice(-CONFIG.turnPrepSamples);
    const sorted = [...this.prepSamples].sort((a, b) => a - b);
    this.prepMedian = sorted[Math.floor(sorted.length / 2)];
  }

  keptSpeed(): number {
    return this.prepMedian === null ? Infinity : MOVE_MS / this.prepMedian;
  }

  routeMsOfLastTurn(): number | null {
    return this.lastRouteMs;
  }

  private fail(id: number | null, message: string): void {
    if (this.pending && (id === null || this.pending.id === id)) this.pending.failure = message;
    else reportError(workerError(message));
  }

  sendTerrain(terrain: World["terrain"], onReady: () => void): void {
    if (this.load.gaveUp || this.load.waiting) return;
    this.worker ??= this.createWorker();
    this.terrainReady = onReady;
    const packed = packTerrain(terrain);
    this.worker.postMessage({ kind: "terrain", terrain: packed } satisfies TerrainRequest, packedBuffers(packed));
    this.terrain = terrain;
  }

  warm(world: World, drive: DriveSnapshot): Promise<void> {
    if (world.player.call || world.player.state === "dead" || !this.canPost()) return Promise.resolve();
    this.warmId = this.post(world, drive);
    return new Promise((resolve) => (this.warmed = resolve));
  }

  private settleWarm(): void {
    this.warmed?.();
    this.warmed = null;
  }

  private isFresh(world: World): boolean {
    return this.pending?.before === world && this.pending.lang === currentQuestLanguage();
  }

  prepare(world: World, saved: DriveSnapshot): void {
    if (this.isFresh(world)) return;
    this.pending = { id: null, before: world, lang: currentQuestLanguage(), drive: saved, ready: null, failure: null, postedAt: 0 };
    this.postPending();
  }

  private canPost(): boolean {
    return this.running === null && !this.load.gaveUp && !this.load.waiting;
  }

  private postPending(): void {
    const pending = this.pending;
    if (!pending || pending.id !== null || pending.ready || pending.failure || !this.canPost()) return;
    pending.id = this.post(pending.before, pending.drive);
    pending.postedAt = performance.now();
  }

  private post(world: World, saved: DriveSnapshot): number {
    const { terrain, ...state } = world;
    const id = ++this.serial;
    this.worker ??= this.createWorker();
    const snapshot = saved.snapshot.slice();
    const packed = this.terrain === terrain ? null : packTerrain(terrain);
    const request = timed("send-turn-split", () => ({
      kind: "turn" as const,
      id,
      questLanguage: currentQuestLanguage(),
      tailSteps: this.tailSteps,
      ...this.obstacles.split(state),
      drive: { ...saved, snapshot },
      terrain: packed,
    }));
    const transfer = [snapshot.buffer, ...(packed ? packedBuffers(packed) : [])];
    timed(postLabel("send-turn-post", request), () => this.worker?.postMessage(request satisfies TurnRequest, transfer));
    this.terrain = terrain;
    this.running = id;
    return id;
  }

  isReady(world: World): boolean {
    return this.isFresh(world) && !!this.pending?.ready;
  }

  computing(): boolean {
    return this.pending !== null && !this.pending.ready && !this.pending.failure;
  }

  take(world: World): PreparedTurn | null {
    const pending = this.pending;
    if (!pending || !this.isFresh(world)) return null;
    if (pending.failure) {
      this.pending = null;
      throw new TurnFailure(pending.failure, pending.drive);
    }
    if (!pending.ready) return null;
    this.pending = null;
    return pending.ready;
  }
}

function waitReason(world: World): string {
  const live = world.player.quests.live;
  return live ? `scene:${live.quest}` : "radio-call";
}
