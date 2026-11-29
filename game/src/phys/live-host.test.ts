import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { LiveHost } from '../three/live-host';
import { addVehicle, emptyWorld } from '../sim/testkit';
import type { World } from '../sim/types';
import { update } from '../sim/world';
import { wreckVehicle } from '../sim/combat';
import { initPhysics } from './drive';
import { LiveWorker, type LiveRequest } from './live-game';

const FRAME_MS = 1000 / 60;
const BUFFER = 6;
const GAS = { throttle: 1, steer: 0 } as const;

class FakeWorker {
  static last: FakeWorker;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  readonly posted: { kind: string; ms?: number }[] = [];
  private terrain: World['terrain'] | null = null;
  private readonly inner = new LiveWorker((reply) => this.onmessage?.({ data: structuredClone(reply) }), null);

  constructor(readonly world: World) {
    FakeWorker.last = this;
  }

  postMessage(request: { kind: string; terrain?: unknown; ms?: number }): void {
    this.posted.push(request);
    if (request.kind === 'terrain') this.terrain = this.world.terrain;
    else this.inner.handle(structuredClone(request) as LiveRequest, this.terrain);
  }
}

let source: World;

beforeAll(initPhysics);
beforeEach(() => {
  source = emptyWorld();
  source.vehicles[0].pos = { x: 30, y: 30 };
  const other = addVehicle(source, 'independent', 'jeep', ['stockEngine'], { x: 36, y: 34 });
  other.order = { kind: 'through', dest: { x: 120, y: 34 }, pace: 3 };
  vi.stubGlobal('Worker', function (this: unknown) {
    return new FakeWorker(source);
  });
});
afterEach(() => vi.unstubAllGlobals());

function host(): LiveHost {
  const h = new LiveHost(source, BUFFER);
  h.start();
  return h;
}

function run(h: LiveHost, frames: number, paused = false) {
  const all = { boundaries: 0, changed: 0 };
  const xs: number[] = [];
  for (let i = 0; i < frames; i++) {
    const news = h.frame(FRAME_MS, GAS, paused);
    all.boundaries += news.boundaries;
    all.changed += news.worldChanged ? 1 : 0;
    const f = h.frameOf(source.vehicles[0].id);
    if (f) xs.push(f.pos.x);
  }
  return { ...all, xs };
}

it('moves the player forward every frame without going back, and ticks the world once per second', () => {
  const h = host();
  const { boundaries, xs } = run(h, 150);
  expect(xs.length).toBeGreaterThan(100);
  for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThanOrEqual(xs[i - 1]);
  expect(xs.at(-1)).toBeGreaterThan(xs[0]);
  expect(boundaries).toBe(2);
  expect(h.world.vehicles[0].pos.x).toBeGreaterThan(30);
  expect(h.turnClock()).toBeGreaterThan(h.world.turn - 1);
  expect(h.turnClock()).toBeLessThan(h.world.turn);
});

it('keeps the damage the sim made and gets the order when a command lands mid-second', () => {
  const h = host();
  run(h, 20);
  const target = source.vehicles[1].id;
  const next = update(h.world, (w) => void (w.vehicles[0].weaponOrders = { gun: { targetId: target, aim: 'body' } }));
  h.command(next);
  run(h, 10);
  h.frame(FRAME_MS, GAS, true);
  run(h, 20, true);
  expect(h.synced()).toBe(true);
  expect(h.world.vehicles[0].weaponOrders.gun.targetId).toBe(target);
  expect(h.world.vehicles[0].pos.x).toBeGreaterThan(30);
});

it('plays out to the synced step on pause, applies commands locally, then resumes with the changed world', () => {
  const h = host();
  run(h, 40);
  run(h, 30, true);
  expect(h.synced()).toBe(true);
  const turn = h.world.turn;
  const before = h.frameOf(source.vehicles[0].id);
  run(h, 5, true);
  expect(h.frameOf(source.vehicles[0].id)).toEqual(before);
  const next = update(h.world, (w) => void (w.vehicles[0].lastHitBy = 'raider'));
  h.command(next);
  expect(h.world).toBe(next);
  h.frame(FRAME_MS, GAS, false);
  expect(h.synced()).toBe(false);
  expect(FakeWorker.last.posted.map((p) => p.kind)).toContain('live-resume');
  run(h, 90);
  expect(h.world.turn).toBeGreaterThan(turn);
  expect(h.world.vehicles[0].lastHitBy).toBe('raider');
});

it('fails loudly when the worker reports an error', () => {
  const h = host();
  expect(() => FakeWorker.last.postMessage({ kind: 'live-tick', ms: -1 })).toThrow(/Live worker failed/);
  expect(() => h.frame(FRAME_MS, GAS, false)).toThrow(/Live worker failed/);
});

it('stops sending time while a buffer of ticks is unanswered, so a stalled worker holds time instead of piling up a backlog', () => {
  const h = host();
  const fake = FakeWorker.last;
  const silent = (request: { kind: string }) => void fake.posted.push(request);
  fake.postMessage = silent;
  for (let i = 0; i < 30; i++) h.frame(FRAME_MS, GAS, false);
  const ticks = fake.posted.filter((r) => r.kind === 'live-tick').length;
  expect(ticks).toBe(Math.floor(BUFFER / (FRAME_MS * 60 / 1000)));
});

it('keeps the day clock where it was when a pause adopts a mid-second world', () => {
  const h = host();
  run(h, 90);
  const before = h.turnClock();
  run(h, 30, true);
  expect(h.synced()).toBe(true);
  expect(h.world.turn).toBe(Math.floor(before) + 1);
  expect(h.turnClock()).toBeGreaterThanOrEqual(before);
  expect(h.turnClock()).toBeLessThan(before + 0.2);
});

it('keeps a truck removed mid-second in the removed list through the next second, so late shots can still name it, and the worker drops its body at once', () => {
  const h = host();
  const untilBoundary = () => {
    for (let i = 0; i < 200; i++) if (h.frame(FRAME_MS, GAS, false).boundaries > 0) return;
    throw new Error('No second closed within 200 frames');
  };
  run(h, 20);
  const other = source.vehicles[1].id;
  h.command(update(h.world, (d) => wreckVehicle(d, d.vehicles.find((v) => v.id === other)!)));
  untilBoundary();
  run(h, 20);
  const ids = () => h.world.removed.map((v) => v.id);
  expect(h.world.vehicles.some((v) => v.id === other)).toBe(false);
  expect(ids()).toContain(other);
  untilBoundary();
  expect(ids()).not.toContain(other);
});

it('asks the worker for at most one buffer of time after a long frame, so a stall never piles up seconds of steps to play out on pause', () => {
  const h = host();
  run(h, 30);
  const fake = FakeWorker.last;
  const ticks = () => fake.posted.filter((r) => r.kind === 'live-tick').map((r) => r.ms);
  const before = ticks().length;
  h.frame(2000, GAS, false);
  const sent = ticks().slice(before);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toBeCloseTo((BUFFER * 1000) / 60);
  run(h, 5, true);
  const turn = h.world.turn;
  run(h, 90, true);
  expect(h.synced()).toBe(true);
  expect(h.world.turn).toBe(turn);
});

it('blends dust from the world before each dust move, restarting once a second and not on the streams in between', () => {
  const h = host();
  run(h, 60);
  const progress: number[] = [];
  let befores = 0;
  let lastBefore: World | null = null;
  for (let i = 0; i < 180; i++) {
    h.frame(FRAME_MS, GAS, false);
    const clock = h.blendClock('dust');
    if (!clock) continue;
    progress.push(clock.progress);
    if (clock.before !== lastBefore) befores++;
    lastBefore = clock.before;
  }
  expect(h.world.dustClouds.length).toBeGreaterThan(0);
  const restarts = progress.slice(1).filter((p, i) => p < progress[i]).length;
  expect(restarts).toBeGreaterThanOrEqual(2);
  expect(restarts).toBeLessThanOrEqual(3);
  expect(befores).toBe(restarts + 1);
  expect(Math.max(...progress)).toBeGreaterThan(0.9);
  expect(h.blendClock('hazards')).toBeNull();
});
