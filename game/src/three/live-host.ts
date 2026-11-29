import { PHYSICS } from '../data/physics';
import { currentQuestLanguage } from '../sim/quests';
import { bendField } from '../sim/rig';
import { packedBuffers, packTerrain } from '../sim/terrain';
import type { GameEvent, Obstacle, Vehicle, World } from '../sim/types';
import type { Break, Stick } from '../phys/drive';
import type { Crash } from '../phys/contacts';
import { blendFrames, frameBend, headingOf, toMap, TURN_STEPS, type VehicleFrame } from '../phys/frames';
import { applyWorldPatch, streamedWorld, bodyOf, worldPatch, type LiveBody, type LiveReply, type LiveRequest, type LiveStepEntry, type PatchOp, type WorldPatch, type WorldStream } from '../phys/live-game';
import { applyObstacles, type LiveSight, type ObstacleSync, type TerrainReady, type TurnState } from '../phys/turn';
import type { TimedRecord } from '../sim/timed-combat';
import type { TurnClock } from './render/hazards';

export type LiveFrameNews = { records: TimedRecord[]; destroyed: string[]; crashes: Crash[]; breaks: Break[]; sight: LiveSight | null; events: GameEvent[]; boundaries: number; worldChanged: boolean; propsChanged: boolean };

type Sample = { step: number; frame: VehicleFrame };
type Bracket = { a: Sample; b: Sample; t: number };
type SyncedReply = Extract<LiveReply, { kind: 'live-synced' }>;

const RATE_LIMITS = { slowest: 0.25, fastest: 1.5 };

export type BlendKind = 'dust' | 'weather' | 'hazards';
const BLEND_LISTS: Record<BlendKind, ReadonlySet<string>> = { dust: new Set(['dustClouds']), weather: new Set(['weather']), hazards: new Set(['smoke', 'fields', 'flares', 'lines']) };
const BLEND_KINDS = Object.keys(BLEND_LISTS) as BlendKind[];
const PROP_LISTS: ReadonlySet<string> = new Set(['craters', 'salvage', 'broken']);
const MOTION_FIELDS = new Set(['pos', 'heading', 'speed', 'bend', 'trail']);

function changesMoreThanMotion(ops: readonly PatchOp[]): boolean {
  return ops.some((op) => !(op.path[0] === 'vehicles' && op.path.length === 3 && MOTION_FIELDS.has(op.path[2])));
}

function predictedCopy(world: World): World {
  const { terrain, obstacles, events, removed, player, ...rest } = world;
  const { explored, ...seen } = player;
  const copy = structuredClone({ ...rest, player: seen }) as Omit<World, 'terrain' | 'obstacles' | 'events' | 'removed'>;
  return { ...copy, player: { ...copy.player, explored }, terrain, obstacles, events: [...events], removed: [...removed] } as World;
}
const RATE_EASE_MS = 500;

function blended({ a, b, t }: Bracket): VehicleFrame {
  return a === b ? a.frame : blendFrames(a.frame, b.frame, t);
}

function emptyNews(): LiveFrameNews {
  return { records: [], destroyed: [], crashes: [], breaks: [], sight: null, events: [], boundaries: 0, worldChanged: false, propsChanged: false };
}

function mergeSight(into: LiveSight | null, more: LiveSight | null): LiveSight | null {
  if (!into || !more) return into ?? more;
  return { steps: [...into.steps, ...more.steps], tiles: [...into.tiles, ...more.tiles], props: [...into.props, ...more.props] };
}

export class LiveHost {
  private worker: Worker | null = null;
  private confirmed: World;
  private removedLast: Vehicle[] = [];
  private removedNow: Vehicle[];
  private world_: World;
  private syncedObstacles: Obstacle[];
  private readonly queue: LiveStepEntry[] = [];
  private readonly samples = new Map<string, Sample[]>();
  private readonly blends = new Map<BlendKind, { before: World; step: number }>();
  private newest = 0;
  private closedTurn: number;
  private readonly unanswered: number[] = [];
  private clock = 0;
  private pace = 1;
  private scale = 1;
  private begun = false;
  private readonly log: WorldPatch[] = [];
  private logBase = 0;
  private pausing = false;
  private syncReply: SyncedReply | null = null;
  private pauseSeq = 0;
  private inSync = false;
  private dirty = false;
  private failure: Error | null = null;
  private roadsReady = false;
  private readonly roadWaiters: (() => void)[] = [];
  private readonly syncWaiters: (() => void)[] = [];

  constructor(world: World, private readonly bufferSteps: number) {
    this.world_ = world;
    this.confirmed = world;
    this.removedNow = [...world.removed];
    this.closedTurn = world.turn;
    this.syncedObstacles = world.obstacles;
  }

  get world(): World {
    return this.world_;
  }

  ready(): Promise<void> {
    if (this.roadsReady) return Promise.resolve();
    return new Promise((resolve) => this.roadWaiters.push(resolve));
  }

  whenSynced(): Promise<void> {
    if (this.inSync || !this.pausing) return Promise.resolve();
    return new Promise((resolve) => this.syncWaiters.push(resolve));
  }

  aheadMs(): number {
    return (Math.max(0, this.newest - this.clock) * 1000) / PHYSICS.stepsPerSecond / this.scale;
  }

  synced(): boolean {
    return this.inSync;
  }

  blendClock(kind: BlendKind): TurnClock | null {
    const blend = this.blends.get(kind);
    if (!blend) return null;
    const progress = Math.min(1, Math.max(0, (this.clock - blend.step) / TURN_STEPS));
    return { before: blend.before, progress, moved: true, hookedLines: new Set(this.world_.lines.map((l) => l.id)) };
  }

  turnClock(): number {
    return this.closedTurn + (this.clock % TURN_STEPS) / TURN_STEPS;
  }

  start(): void {
    if (this.worker) throw new Error('Live host was started twice');
    const worker = new Worker(new URL('../phys/turn-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<LiveReply | TerrainReady>) => {
      if (!('terrainReady' in event.data)) this.receive(event.data);
    };
    worker.onerror = (event) => this.fail(new Error(`Live worker crashed: ${event.message}`));
    this.worker = worker;
    const packed = packTerrain(this.world_.terrain);
    worker.postMessage({ kind: 'terrain', terrain: packed }, packedBuffers(packed));
    this.post({ kind: 'live-start', world: bodyOf(this.world_), obstacles: this.world_.obstacles, questLanguage: currentQuestLanguage() });
  }

  frame(realMs: number, stick: Stick | null, paused: boolean, scale = 1): LiveFrameNews {
    this.checkFrame(scale);
    this.scale = scale;
    this.switchPause(paused);
    if (!paused) this.sendTick(realMs * scale, stick);
    this.clock = Math.min(this.newest, this.clock + this.stepsPassed(realMs * scale) * this.rate(realMs));
    const news = this.release();
    this.trim();
    if (!this.inSync) for (const v of this.world_.vehicles) this.place(v);
    return news;
  }

  private checkFrame(scale: number): void {
    if (!this.worker) throw new Error('Live host frame ran before start');
    if (this.failure) throw this.failure;
    if (!(scale >= 1)) throw new Error(`Live time scale must be 1 or more, got ${scale}`);
  }

  frameOf(id: string): VehicleFrame | null {
    const at = this.bracket(id);
    return at && blended(at);
  }

  command(next: World): void {
    const worker = this.worker;
    if (worker && !this.inSync) return this.predict(worldPatch(this.world_, next));
    this.dirty = worker !== null;
    this.confirmed = next;
    this.world_ = next;
  }

  private predict(patch: WorldPatch): void {
    this.sendPatch(patch);
    this.world_ = this.predicted();
  }

  private sendTick(realMs: number, stick: Stick | null): void {
    const bufferMs = (this.buffer() * 1000) / PHYSICS.stepsPerSecond;
    const ms = Math.min(realMs, bufferMs);
    const waiting = this.unanswered.reduce((sum, sent) => sum + sent, 0);
    if (waiting > 0 && waiting + ms > bufferMs) return;
    this.unanswered.push(ms);
    this.post({ kind: 'live-tick', ms, stick, questLanguage: currentQuestLanguage() });
  }

  private post(request: LiveRequest): void {
    this.worker!.postMessage(request);
  }

  private sendPatch(patch: WorldPatch): void {
    this.log.push(patch);
    this.post({ kind: 'live-patch', patch });
  }

  private fail(error: Error): never {
    this.failure = error;
    throw error;
  }

  private receive(reply: LiveReply): void {
    if ('error' in reply) this.fail(new Error(`Live worker failed: ${reply.error}`));
    if (reply.kind === 'live-news') return this.takeNews(reply.entries);
    if (reply.kind === 'live-gear') this.fail(new Error('Live worker sent spawn gear to the main thread'));
    if (reply.kind === 'live-ready') return this.settleRoads();
    this.takeSynced(reply);
  }

  private takeSynced(reply: SyncedReply): void {
    if (reply.seq === this.pauseSeq && this.pausing) this.syncReply = reply;
  }

  private settleRoads(): void {
    this.roadsReady = true;
    for (const resolve of this.roadWaiters.splice(0)) resolve();
  }

  private takeNews(entries: readonly LiveStepEntry[]): void {
    this.unanswered.shift();
    for (const entry of entries) this.take(entry);
  }

  private take(entry: LiveStepEntry): void {
    if (!this.begun) {
      this.begun = true;
      this.clock = entry.step;
    }
    this.newest = entry.step;
    this.queue.push(entry);
    for (const [id, frame] of Object.entries(entry.frames)) {
      const list = this.samples.get(id);
      if (list) list.push({ step: entry.step, frame });
      else this.samples.set(id, [{ step: entry.step, frame }]);
    }
  }

  private switchPause(paused: boolean): void {
    if (paused === this.pausing) return;
    this.pausing = paused;
    if (paused) {
      this.post({ kind: 'live-pause', seq: ++this.pauseSeq });
      return;
    }
    this.post({ kind: 'live-resume', world: this.dirty ? this.resumeWorld() : null });
    this.syncReply = null;
    this.inSync = false;
    this.dirty = false;
  }

  private resumeWorld(): TurnState {
    const { terrain: _terrain, ...state } = this.world_;
    return state;
  }

  private stepsPassed(realMs: number): number {
    return (realMs * PHYSICS.stepsPerSecond) / 1000;
  }

  private rate(realMs: number): number {
    if (!this.begun || this.inSync) return 0;
    const lag = this.newest - this.clock;
    if (lag <= 0) return 0;
    if (this.pausing) return 1;
    this.pace += (this.followRate(lag) - this.pace) * (1 - Math.exp(-realMs / RATE_EASE_MS));
    return this.pace;
  }

  private buffer(): number {
    return this.bufferSteps * this.scale;
  }

  private followRate(lag: number): number {
    const wanted = 1 + (lag - this.buffer()) / (2 * this.buffer());
    return Math.min(RATE_LIMITS.fastest, Math.max(RATE_LIMITS.slowest, wanted));
  }

  private release(): LiveFrameNews {
    const news = emptyNews();
    while (this.queue.length > 0 && this.queue[0].step <= this.clock && news.boundaries === 0) this.releaseEntry(this.queue.shift()!, news);
    this.releaseSync(news);
    return news;
  }

  private releaseSync(news: LiveFrameNews): void {
    const reply = this.syncReply;
    if (this.pausing && reply && this.queue.length === 0 && this.clock >= reply.step) this.adoptSynced(reply, news);
  }

  private releaseEntry(entry: LiveStepEntry, news: LiveFrameNews): void {
    if (entry.opened) this.openSecond();
    news.records.push(...entry.records);
    news.destroyed.push(...entry.destroyed);
    news.crashes.push(...entry.crashes);
    news.breaks.push(...entry.breaks);
    news.events.push(...entry.events);
    news.sight = mergeSight(news.sight, entry.sight);
    if (entry.events.length > 0) this.adopt({ ...this.confirmed, events: [...this.confirmed.events, ...entry.events] });
    if (entry.sight) this.explore(entry.sight);
    if (entry.stream) this.adoptStream(entry.stream, entry.step, news);
    if (entry.closedTurn === null) return;
    this.closedTurn = entry.closedTurn;
    this.removedLast = this.removedNow;
    this.removedNow = [];
    this.adopt({ ...this.confirmed, removed: [...this.removedLast] });
    news.boundaries++;
    news.worldChanged = true;
  }

  private openSecond(): void {
    this.adopt({ ...this.confirmed, events: [] });
  }

  private adopt(world: World): void {
    this.confirmed = world;
    this.world_ = this.predicted();
  }

  private explore(sight: LiveSight): void {
    const explored = this.confirmed.player.explored;
    for (const tiles of sight.tiles) for (const t of tiles) explored[t] = 1;
  }

  private adoptStream(stream: WorldStream, step: number, news: LiveFrameNews): void {
    this.noteBlends(stream.ops, step);
    const world = streamedWorld(this.confirmed, stream.ops);
    this.syncedObstacles = applyObstacles(this.syncedObstacles, stream.obstacles);
    this.dropAcked(stream.patches);
    this.removedNow.push(...stream.removed);
    this.adopt({ ...world, removed: [...this.removedLast, ...this.removedNow], obstacles: this.syncedObstacles });
    if (stream.obstacles.kind !== 'same' || stream.ops.some((op) => PROP_LISTS.has(String(op.path[0])))) news.propsChanged = true;
    if (changesMoreThanMotion(stream.ops) || stream.removed.length > 0 || stream.obstacles.kind !== 'same') news.worldChanged = true;
  }

  private noteBlends(ops: readonly PatchOp[], step: number): void {
    for (const kind of BLEND_KINDS) if (ops.some((op) => BLEND_LISTS[kind].has(String(op.path[0])))) this.blends.set(kind, { before: this.world_, step });
  }

  private dropAcked(applied: number): void {
    const drop = Math.max(0, applied - this.logBase);
    this.log.splice(0, drop);
    this.logBase += drop;
  }

  private predicted(): World {
    if (this.log.length === 0) return this.confirmed;
    const world = predictedCopy(this.confirmed);
    for (const patch of this.log) applyWorldPatch(world, { ...patch, events: [], removed: [] });
    return world;
  }

  private adoptSynced(reply: SyncedReply, news: LiveFrameNews): void {
    this.install(reply.world, reply.obstacles, reply.patches);
    this.syncReply = null;
    this.inSync = true;
    news.worldChanged = true;
    for (const resolve of this.syncWaiters.splice(0)) resolve();
  }

  private install(body: LiveBody, sync: ObstacleSync, applied: number): void {
    this.syncedObstacles = applyObstacles(this.syncedObstacles, sync);
    this.removedNow = [...body.removed];
    this.confirmed = { ...body, removed: [...this.removedLast, ...this.removedNow], obstacles: this.syncedObstacles, terrain: this.world_.terrain } as World;
    this.dropAcked(applied);
    this.world_ = this.predicted();
  }

  private bracket(id: string): Bracket | null {
    const list = this.samples.get(id);
    return list ? this.bracketIn(list) : null;
  }

  private bracketIn(list: Sample[]): Bracket | null {
    const last = list[list.length - 1];
    if (this.clock >= last.step) return last.step >= this.newest ? { a: list.at(-2) ?? last, b: last, t: 1 } : null;
    const later = list.findIndex((s) => s.step > this.clock);
    if (later <= 0) return { a: list[0], b: list[0], t: 0 };
    const a = list[later - 1];
    const b = list[later];
    return { a, b, t: (this.clock - a.step) / (b.step - a.step) };
  }

  private place(v: Vehicle): void {
    const at = this.bracket(v.id);
    if (!at) return;
    const f = blended(at);
    v.pos = toMap(f.pos);
    v.heading = headingOf(f.rot);
    v.speed = this.speedAt(at, v.heading);
    Object.assign(v, bendField(frameBend(f)));
  }

  private speedAt({ a, b }: Bracket, heading: number): number {
    if (a === b) return 0;
    const from = toMap(a.frame.pos);
    const to = toMap(b.frame.pos);
    const along = (to.x - from.x) * Math.cos(heading) + (to.y - from.y) * Math.sin(heading);
    return (Math.max(0, along) * TURN_STEPS) / (b.step - a.step);
  }

  private trim(): void {
    for (const [id, list] of this.samples) {
      while (list.length > 2 && list[1].step <= this.clock) list.shift();
      if (list[list.length - 1].step < this.newest && list[list.length - 1].step < this.clock) this.samples.delete(id);
    }
  }
}
