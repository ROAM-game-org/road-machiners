
import { PHYSICS } from '../data/physics';
import { sealTerrain, unpackTerrain, type PackedTerrain } from '../sim/terrain';
import { hasTimedFire } from '../sim/timed-combat';
import { RULES } from '../data/rules';
import { CHASSIS } from '../data/chassis';
import { warmRoutes } from '../sim/path';
import { PERF } from '../data/perf';
import { REGION } from '../data/region';
import { buildCellsAround, prepareRouteTerrain, WARM_RING } from '../sim/nav/layer';
import { endTurn } from '../sim/world';
import { campWarmSteps } from '../sim/camp-warm';
import { inQuestLanguage } from '../sim/quests';
import { QUEST_LANGUAGES, type QuestLanguage } from '../data/quests';
import { perfSnapshot, resetPerf, takePerf, timed, type PerfStat } from '../perf';
import { playerVehicle } from '../sim/damage';
import { advanceFar, isNear, settleWoken } from '../sim/far';
import { setThinning } from '../sim/fidelity';
import { applyContactCrash, applyGroundCrash, applyLanding } from '../sim/crash-contact';
import type { Crash } from './contacts';
import { tearLine } from '../sim/harpoon';
import { breakProp } from '../sim/salvage';
import { isOnRope } from '../sim/tow';
import { burnFuel } from '../sim/resources';
import { setDown, settleSetSpeed } from '../sim/steering';
import { clearanceFor } from '../sim/clearance';
import type { MoveOrder, Obstacle, Pose, Vehicle, World } from '../sim/types';
import { angleDiff, dist, lerp, type Vec } from '../sim/vec';
import { seenPropTiles, visibleTiles } from '../sim/vision';
import { bodyState, buildDrive, GROUND, isLifted, captureDrive, freeDrive, initPhysics, restoreDrive, restWheels, PhysicsRun, simulateSteps, syncDrive, type Stick, toTilesPerTurn, trailFrames, TURN_STEPS, type Drive, type DriveSnapshot, type TurnResult, type VehicleResult } from './drive';
import { frameBend, headingOf, toMap, type TurnFrames, type VehicleFrame, type WheelFrame } from './frames';
import { bendField, checkBend, heldBend, poseOf } from '../sim/rig';
import { planTurns, type PlanFrames } from './plan';
import { ownExplored } from '../sim/explored';
import { errorText } from '../stall';
import { isLiveRequest, LiveWorker, type LiveReply, type LiveRequest } from './live-game';

export type TurnState = Omit<World, 'terrain'>;
export type WorldTask = { world: TurnState; drive: DriveSnapshot };
type LanguageTask = WorldTask & { questLanguage: QuestLanguage };
export type TurnTask = LanguageTask & { tailSteps: number };
export type LiveSight = { steps: number[]; tiles: number[][]; props: number[][] };
export type TailPose = { pos: Vec; heading: number; speed: number; bend?: number };
export type Tail = { frames: TurnFrames; next: DriveSnapshot; poses: Record<string, TailPose> };
export type PreparedTurn = {
  world: TurnState;
  result: Omit<TurnResult, 'next'> & { next: DriveSnapshot };
  sight: LiveSight;
  tail: Tail | null;
};

export const LIVE_SIGHT_STEP = 0.35;

export function sightAlong(world: World, points: readonly Vec[]): LiveSight {
  const sight: LiveSight = { steps: [], tiles: [], props: [] };
  let from: Vec | null = null;
  points.forEach((at, k) => {
    if (from && dist(from, at) < LIVE_SIGHT_STEP && k < points.length - 1) return;
    if (from && dist(from, at) === 0) {
      sight.steps.push(k);
      sight.tiles.push(sight.tiles[sight.tiles.length - 1]);
      sight.props.push(sight.props[sight.props.length - 1]);
      return;
    }
    from = at;
    sight.steps.push(k);
    const visible = visibleTiles(world, at);
    sight.tiles.push([...visible].sort((a, b) => a - b));
    sight.props.push(seenPropTiles(world, at, visible));
  });
  return sight;
}

export function exploreSight(w: World, sight: LiveSight): void {
  for (const tiles of sight.tiles) for (const idx of tiles) if (w.player.explored[idx] === 0) ownExplored(w.player)[idx] = 1;
}
export type PreviewTask = LanguageTask & { meId: string };
type Posted<T extends WorldTask> = Omit<T, 'world'> & { world: Omit<TurnState, 'obstacles'>; obstacles: ObstacleSync; terrain: PackedTerrain | null };
export type TurnRequest = Posted<TurnTask> & { kind: 'turn'; id: number };
export type PreviewRequest = Posted<PreviewTask> & { kind: 'preview'; id: number };

export type ObstacleSync = { kind: 'same' } | { kind: 'full'; list: Obstacle[] } | { kind: 'delta'; remove: string[]; add: Obstacle[] };

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null;
}

export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => sameData(a[k], b[k]));
}

export function applyObstacles(base: readonly Obstacle[] | null, sync: ObstacleSync): Obstacle[] {
  if (sync.kind === 'full') return sync.list;
  if (!base) throw new Error(`Obstacle ${sync.kind} needs a list to build on`);
  if (sync.kind === 'same') return base as Obstacle[];
  const gone = new Set(sync.remove);
  return [...base.filter((o) => !gone.has(o.id)), ...sync.add];
}

function rebuilds(from: readonly Obstacle[], delta: ObstacleSync, to: readonly Obstacle[]): boolean {
  const built = applyObstacles(from, delta);
  return built.length === to.length && built.every((o, i) => sameData(o, to[i]));
}

export function diffObstacles(from: readonly Obstacle[], to: readonly Obstacle[]): ObstacleSync {
  if (from === to) return { kind: 'same' };
  const before = new Map(from.map((o) => [o.id, o]));
  const after = new Set(to.map((o) => o.id));
  const add = to.filter((o) => {
    const old = before.get(o.id);
    return old === undefined || (old !== o && !sameData(old, o));
  });
  const changed = new Set(add.map((o) => o.id));
  const remove = [...before.keys()].filter((id) => !after.has(id) || changed.has(id));
  if (add.length === 0 && remove.length === 0) return { kind: 'same' };
  const delta: ObstacleSync = { kind: 'delta', remove, add };
  const small = add.length + remove.length <= to.length / 2;
  return small && rebuilds(from, delta, to) ? delta : { kind: 'full', list: to as Obstacle[] };
}

export class SentObstacles {
  private last: readonly Obstacle[] | null = null;

  split(world: TurnState): { world: Omit<TurnState, 'obstacles'>; obstacles: ObstacleSync } {
    const { obstacles, ...rest } = world;
    const sync: ObstacleSync = this.last ? diffObstacles(this.last, obstacles) : { kind: 'full', list: obstacles };
    this.last = obstacles;
    return { world: rest, obstacles: sync };
  }

  forget(): void {
    this.last = null;
  }
}
export type TerrainRequest = { kind: 'terrain'; terrain: PackedTerrain };
export type WarmRequest = { kind: 'warm'; world: Omit<TurnState, 'obstacles'>; obstacles: ObstacleSync };
type TurnWorkerRequest = TurnRequest | PreviewRequest | TerrainRequest | WarmRequest;
export type WorkerRequest = TurnWorkerRequest | LiveRequest;
export type WorkerFailure = { id: number; error: string };
export type IdleFailure = { idleError: string };
export type TerrainReady = { terrainReady: true };
export type PostedTurn = Omit<PreparedTurn, 'world'> & { world: Omit<TurnState, 'obstacles'> };
export type TurnResponse = { id: number; turn: PostedTurn; obstacles: ObstacleSync; perf: Record<string, PerfStat>; idle?: Record<string, PerfStat> } | WorkerFailure | IdleFailure | TerrainReady;

export function postLabel(base: string, request: { terrain: unknown; obstacles: ObstacleSync }): string {
  const obstacles = request.obstacles.kind === 'same' ? '' : `-obstacles-${request.obstacles.kind}`;
  return `${base}${request.terrain ? '-terrain' : ''}${obstacles}`;
}

export function joinTurn(turn: PostedTurn, obstacles: ObstacleSync, before: TurnState): PreparedTurn {
  return { ...turn, world: { ...turn.world, obstacles: applyObstacles(before.obstacles, obstacles) } };
}
export type PreviewResponse = { id: number; preview: PlanFrames; perf: Record<string, PerfStat>; idle?: Record<string, PerfStat> } | WorkerFailure | IdleFailure | TerrainReady;

function requireQuestLanguage(lang: QuestLanguage): void {
  if (!QUEST_LANGUAGES.includes(lang)) throw new Error(`Turn task has no quest language ${lang}`);
}

export function driveSnapshotOf(w: World): DriveSnapshot {
  const drive = buildDrive(w);
  try {
    return captureDrive(drive);
  } finally {
    freeDrive(drive);
  }
}

export function computePreview(task: PreviewTask, terrain: World['terrain']): PlanFrames {
  requireQuestLanguage(task.questLanguage);
  return inQuestLanguage(task.questLanguage, () => previewIn(task, terrain));
}

function previewIn(task: PreviewTask, terrain: World['terrain']): PlanFrames {
  sealTerrain(terrain);
  const drive = restoreDrive(task.drive);
  const world = { ...task.world, terrain };
  try {
    settleWoken(world, (id) => drive.bodies[id] !== undefined);
    syncDrive(drive, world);
    return timed('preview', () => planTurns(drive, world, task.meId));
  } finally {
    freeDrive(drive);
  }
}

export function computeRequestedTurn(request: TurnTask, terrain: World['terrain']): PreparedTurn {
  return computeTurn(request, terrain);
}

export function computeTurn(task: TurnTask, terrain: World['terrain']): PreparedTurn {
  return inQuestLanguage(task.questLanguage, () => computeTurnIn(task, terrain));
}

function computeTurnIn(task: TurnTask, terrain: World['terrain']): PreparedTurn {
  requireQuestLanguage(task.questLanguage);
  sealTerrain(terrain);
  const before = { ...task.world, terrain };
  const drive = restoreDrive(task.drive);
  let result: PlayedTurn | null = null;
  try {
    const world = endTurn(before, physicsMove(drive, (next) => { result = next; }));
    if (!result) throw new Error('Turn ran without physics');
    const { terrain: _terrain, ...state } = world;
    const { next, sight, ...motion } = result as PlayedTurn;
    const captured = captureDrive(next);
    const tail = timed('tail', () => tailOf(next, world, task.tailSteps));
    return { world: state, result: { ...motion, next: captured }, sight, tail };
  } finally {
    freeDrive(drive);
    if (result) freeDrive((result as PlayedTurn).next);
  }
}

function tailOf(d: Drive, w: World, steps: number): Tail | null {
  if (w.vehicles.some((v) => isOnRope(w, v.id))) return null;
  syncDrive(d, w);
  const r = simulateSteps(d, w, steps);
  try {
    if (!isCleanTail(w, r)) return null;
    const poses = Object.fromEntries(w.vehicles.filter((v) => r.frames[v.id]).map((v) => [v.id, bodyPose(r.next, v)]));
    return { frames: r.frames, next: captureDrive(r.next), poses };
  } finally {
    freeDrive(r.next);
  }
}

export function isCleanTail(w: World, r: TurnResult): boolean {
  const touched = r.crashes.length + r.breaks.length + r.landings.length + r.tears.length > 0;
  return !touched && !Object.values(r.results).some((res) => res.passed) && !w.vehicles.some((v) => isOnRope(w, v.id));
}

export function withTail<T extends TurnState>(world: T, poses: Record<string, TailPose>): T {
  return { ...world, vehicles: world.vehicles.map((v) => (poses[v.id] ? { ...v, ...poses[v.id] } : v)) };
}

function bodyPose(d: Drive, v: Vehicle): TailPose {
  const s = bodyState(d, v.id);
  return { pos: s.pos, heading: s.heading, speed: Math.max(0, toTilesPerTurn(s.speed)), ...bendField(heldBend(v.chassisId, s.bend)) };
}

export function startTurnWorker(): void {
  setThinning(true);
  let terrain: World['terrain'] | null = null;
  let obstacles: Obstacle[] | null = null;
  const ready = initPhysics();
  let gear: Worker | null = null;
  const live: LiveWorker = new LiveWorker((reply: LiveReply) => self.postMessage(reply), (roll) => {
    gear ??= gearWorker((reply) => live.gearArrived(reply));
    gear.postMessage(roll);
  });
  const onTurnMessage = async (event: MessageEvent<TurnWorkerRequest>) => {
    const request = event.data;
    if (request.kind === 'terrain') {
      const unpacked = unpackTerrain(request.terrain);
      terrain = unpacked;
      timed('route-terrain', () => prepareRouteTerrain(unpacked));
      self.postMessage({ terrainReady: true } satisfies TerrainReady);
      return;
    }
    if (request.kind === 'warm') {
      if (!terrain) throw new Error('Turn worker has no terrain');
      obstacles = applyObstacles(obstacles, request.obstacles);
      buildWhileIdle(terrain, { ...request.world, obstacles });
      return;
    }
    try {
      obstacles = applyObstacles(obstacles, request.obstacles);
      await ready;
      const idle = takePerf();
      terrain = request.terrain ? unpackTerrain(request.terrain) : terrain;
      const task = taskOf(request, obstacles, terrain);
      answer(task, task.terrain, idle);
      buildWhileIdle(task.terrain, task.world);
    } catch (error) {
      self.postMessage({ id: request.id, error: errorText(error) } satisfies WorkerFailure);
    } finally {
      resetPerf();
    }
  };
  self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
    if (!isLiveRequest(event.data)) return onTurnMessage(event as MessageEvent<TurnWorkerRequest>);
    await ready;
    live.handle(event.data, terrain);
  };
}

function gearWorker(arrived: (reply: LiveReply) => void): Worker {
  const worker = new Worker(new URL('./turn-worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<LiveReply>) => {
    try {
      arrived(event.data);
    } catch (error) {
      self.postMessage({ live: true, error: errorText(error) } satisfies LiveReply);
    }
  };
  return worker;
}

let idleRun = 0;

export function warmRadii(world: Pick<TurnState, 'vehicles' | 'player'>): number[] {
  const player = world.vehicles.find((v) => v.id === world.player.vehicleId);
  if (!player) return [];
  const own = CHASSIS[player.chassisId].radius;
  const near = world.vehicles.filter((v) => v !== player && dist(v.pos, player.pos) <= REGION.navigation.farWindow).map((v) => CHASSIS[v.chassisId].radius);
  return [...new Set([own, ...near])];
}

function buildWhileIdle(terrain: World['terrain'], world: TurnState): void {
  const run = ++idleRun;
  const player = world.vehicles.find((v) => v.id === world.player.vehicleId);
  if (!player) return;
  const center = player.pos;
  const radii = warmRadii(world);
  const cellRadii = [...radii];
  const step = () => {
    if (run !== idleRun) return;
    const radius = radii.shift();
    if (radius !== undefined) {
      if (idleStep(run, () => warmRoutes({ ...world, terrain }, [radius]))) setTimeout(step, 0);
      return;
    }
    const built = idleStep(run, () => buildCellsAround(terrain, center, performance.now() + PERF.routes.idleSliceMs, WARM_RING, cellRadii));
    if (!built) return;
    if (built.value) return void setTimeout(step, 0);
    const camps = idleStep(run, () => campWarmSteps({ ...world, terrain }));
    if (camps) warmCamps(run, camps.value);
  };
  setTimeout(step, 0);
}

function warmCamps(run: number, steps: (() => void)[]): void {
  const next = steps.shift();
  if (!next || run !== idleRun) return;
  if (idleStep(run, () => timed('camp-warm', next))) setTimeout(() => warmCamps(run, steps), 0);
}

function idleStep<T>(run: number, work: () => T): { value: T } | null {
  try {
    return { value: timed('idle', work) };
  } catch (error) {
    if (run === idleRun) idleRun++;
    self.postMessage({ idleError: errorText(error) } satisfies IdleFailure);
    return null;
  }
}

type Answerable =(TurnTask & { kind: 'turn'; id: number }) | (PreviewTask & { kind: 'preview'; id: number });

function taskOf(request: TurnRequest | PreviewRequest, obstacles: Obstacle[] | null, terrain: World['terrain'] | null): Answerable & { terrain: World['terrain'] } {
  if (!obstacles) throw new Error('Turn worker has no obstacles');
  if (!terrain) throw new Error('Turn worker has no terrain');
  const world = { ...request.world, obstacles };
  return { ...request, world, terrain };
}

function answer(request: Answerable, terrain: World['terrain'], idle: Record<string, PerfStat>): void {
  switch (request.kind) {
    case 'turn': {
      const { world: { obstacles, ...world }, ...turn } = computeRequestedTurn(request, terrain);
      const changed = diffObstacles(request.world.obstacles, obstacles);
      self.postMessage({ id: request.id, turn: { ...turn, world }, obstacles: changed, perf: perfSnapshot(), idle } satisfies TurnResponse, {
        transfer: [turn.result.next.snapshot, turn.tail?.next.snapshot].flatMap((s) => (s ? [s.buffer as ArrayBuffer] : [])),
      });
      return;
    }
    case 'preview':
      self.postMessage({ id: request.id, preview: computePreview(request, terrain), perf: perfSnapshot(), idle } satisfies PreviewResponse);
      return;
    default:
      throw new Error(`Unknown worker request kind ${(request as { kind: unknown }).kind}`);
  }
}

const STOPPED = 0.05;

export type PlayedTurn = TurnResult & { sight: LiveSight };

export function physicsMove(d: Drive, done: (r: PlayedTurn) => void): (w: World) => void {
  return (w) => {
    const run = startPhysics(d, w);
    while (!run.isDone()) run.step();
    done(landPhysics(w, run));
  };
}

export function startPhysics(d: Drive, w: World, stickOf?: (id: string) => Stick | null): PhysicsRun {
  settleWoken(w, (id) => d.bodies[id] !== undefined);
  syncDrive(d, w);
  return new PhysicsRun(d, w, TURN_STEPS, stickOf);
}

export function landPhysics(w: World, run: PhysicsRun): PlayedTurn {
  const timedFar = w.combat.active && hasTimedFire(w.combat);
  const r = run.finish();
  const far = w.vehicles.filter((v) => !r.frames[v.id] && !isOnRope(w, v.id));
  applyTurn(w, r);
  for (const v of far) {
    if (!timedFar) advanceFar(w, v);
    r.frames[v.id] = trailFrames(w, v, restWheels(v.chassisId));
  }
  return { ...r, sight: timed('live-sight', () => playerSight(w, r.frames[w.player.vehicleId])) };
}

function playerSight(w: World, frames: readonly VehicleFrame[] | undefined): LiveSight {
  if (!frames) {
    exploreBodiless(w);
    return { steps: [], tiles: [], props: [] };
  }
  const sight = sightAlong(w, frames.map((f) => toMap(f.pos)));
  exploreSight(w, sight);
  return sight;
}

export function exploreBodiless(w: World): void {
  const me = playerVehicle(w);
  if (isNear(w, me)) throw new Error(`Player ${me.id} has a physics body but no frames this turn`);
  exploreAlongTrail(w);
}

export function exploreAlongTrail(w: World): void {
  exploreSight(w, sightAlong(w, playerVehicle(w).trail));
}

export function applyTurn(w: World, r: TurnResult, fuelBurned: ReadonlySet<string> = new Set()): void {
  applyBreaks(w, r);
  for (const v of w.vehicles) applyDrivenOf(w, r, v, fuelBurned);
  applyCrashes(w, r.crashes);
  applyLandings(w, r);
  for (const t of r.tears) tearLine(w, t.line);
}

export function applyCrashes(w: World, crashes: readonly Crash[]): void {
  for (const c of crashes) {
    const a = w.vehicles.find((v) => v.id === c.a);
    if (!a) throw new Error(`Crash with unknown vehicle ${c.a}`);
    if (c.b === GROUND) applyGroundCrash(w, a, c.b, toTilesPerTurn(c.impact), c.contact.a);
    else applyContactCrash(w, a, w.vehicles.find((v) => v.id === c.b) ?? null, c.b, toTilesPerTurn(c.impact), c.contact, c.approach && { a: toTilesPerTurn(c.approach.a), b: toTilesPerTurn(c.approach.b) });
  }
}

function applyLandings(w: World, r: TurnResult): void {
  for (const l of r.landings) {
    const v = w.vehicles.find((x) => x.id === l.vehicle);
    if (!v) throw new Error(`Landing of unknown vehicle ${l.vehicle}`);
    applyLanding(w, v, GROUND, toTilesPerTurn(l.impact));
  }
}

function applyBreaks(w: World, r: TurnResult): void {
  for (const b of r.breaks) breakProp(w, b.prop, b.vehicle, toTilesPerTurn(b.impact));
}

function applyDrivenOf(w: World, r: TurnResult, v: Vehicle, fuelBurned: ReadonlySet<string>): void {
  if (w.combat.active && w.combat.destroyedAt[v.id] !== undefined) return;
  const frames = r.frames[v.id];
  if (frames) applyDriven(w, r, v, frames, fuelBurned.has(v.id));
}

function applyDriven(w: World, r: TurnResult, v: Vehicle, frames: TurnResult['frames'][string], fuelBurned: boolean): void {
  if (v.brain) delete v.brain.farRoute;
  const s = bodyState(r.next, v.id);
  const start = poseOf(v);
  const startSpeed = v.speed;
  Object.assign(v, bodyPose(r.next, v));
  checkBend(v);
  if ((v.strandedTurns ?? 0) >= RULES.stranded.turns) v.strandedTurns = 0;
  const held = heldTurn(w, r, v, s, frames);
  if (held) holdAt(v);
  else releaseHold(v);
  setDownIfStuck(w, v);
  v.trail = trailOf(start, frames);
  if (!fuelBurned) burnFuel(w, v, pathLength(v.trail));
  settleSetSpeed(v, startSpeed);
  settleOrder(w, v, r.results[v.id]);
}

function setDownIfStuck(w: World, v: Vehicle): void {
  if ((v.strandedTurns ?? 0) < RULES.stranded.turns) return;
  setDown(w, v);
  if (v.id === w.player.vehicleId) w.events.push({ t: 'info', note: { id: 'setDown' } });
}

function holdAt(v: Vehicle): void {
  v.strandedTurns = (v.strandedTurns ?? 0) + 1;
  v.strandedAt ??= { x: v.pos.x, y: v.pos.y };
}

function releaseHold(v: Vehicle): void {
  v.strandedTurns = 0;
  delete v.strandedAt;
}

function heldTurn(w: World, r: TurnResult, v: Vehicle, s: ReturnType<typeof bodyState>, frames: TurnResult['frames'][string]): boolean {
  const last = frames.at(-1);
  if (!last) throw new Error(`Driven vehicle ${v.id} has no frames`);
  const started = (v.strandedTurns ?? 0) > 0;
  if (started !== (v.strandedAt !== undefined)) throw new Error(`Vehicle ${v.id} has a stranded count without an anchor, or an anchor without a count`);
  if (v.strandedAt && dist(v.pos, v.strandedAt) >= RULES.stranded.reach) return false;
  if (!s.upright || hangsOffGround(w, r, v)) return true;
  if (!unmetOrder(v, r.results[v.id])) return false;
  return started || isHung(last) || isPinned(w, v, r.results[v.id]);
}

function hangsOffGround(w: World, r: TurnResult, v: Vehicle): boolean {
  return isLifted(r.next, w, v) && !r.results[v.id].grounded;
}

function unmetOrder(v: Vehicle, res: VehicleResult): boolean {
  return !!v.order && v.order.kind !== 'brake' && !res.arrived && !res.passed;
}

function isHung(last: VehicleFrame): boolean {
  return allWheels(last).some((wheel) => !wheel.ground);
}

function allWheels(f: VehicleFrame): WheelFrame[] {
  return f.rear ? [...f.wheels, ...f.rear.wheels] : f.wheels;
}

function isPinned(w: World, v: Vehicle, res: VehicleResult): boolean {
  if (res.pushedSteps < TURN_STEPS * PHYSICS.driver.pinnedShare) return false;
  return clearanceFor(w, v, []).touches(v.pos, v.heading, v.bend);
}

function settleOrder(w: World, v: Vehicle, res: VehicleResult): void {
  if (!v.order || !orderDone(v.order, res, v.speed < STOPPED)) return;
  if (v.order.kind !== 'brake') w.events.push({ t: 'arrived', vehicle: v.id });
  v.order = null;
}

function orderDone(order: MoveOrder, res: VehicleResult, stopped: boolean): boolean {
  switch (order.kind) {
    case 'through':
      return res.passed;
    case 'stopAt':
      return res.arrived && stopped;
    case 'brake':
      return stopped;
  }
}

export function trailOf(start: Pose, frames: TurnResult['frames'][string]): Pose[] {
  const trail: Pose[] = [start];
  for (let i = 1; i <= RULES.substeps; i++) trail.push(poseAt(start, frames, (i * TURN_STEPS) / RULES.substeps));
  return trail;
}

function poseAt(start: Pose, frames: TurnResult['frames'][string], step: number): Pose {
  const poseOfFrame = (k: number): Pose => {
    if (k === 0) return start;
    const f = frames[k - 1];
    const p = toMap(f.pos);
    return { x: p.x, y: p.y, heading: headingOf(f.rot), ...bendField(frameBend(f)) };
  };
  const lo = Math.min(Math.floor(step), TURN_STEPS);
  const hi = Math.min(lo + 1, TURN_STEPS);
  const t = step - lo;
  const a = poseOfFrame(lo);
  if (t === 0 || hi === lo) return a;
  const b = poseOfFrame(hi);
  const bend = a.bend === undefined || b.bend === undefined ? undefined : lerp(a.bend, b.bend, t);
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), heading: a.heading + angleDiff(a.heading, b.heading) * t, ...bendField(bend) };
}

function pathLength(trail: Pose[]): number {
  let total = 0;
  for (let i = 1; i < trail.length; i++) total += dist(trail[i - 1], trail[i]);
  return total;
}
