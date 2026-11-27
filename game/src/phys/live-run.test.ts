import { beforeAll, describe, expect, it } from 'vitest';
import { PHYSICS } from '../data/physics';
import { mountedParts } from '../sim/grid';
import { vehicleStats } from '../sim/stats';
import { addVehicle, emptyWorld } from '../sim/testkit';
import type { World } from '../sim/types';
import { cloneWorld } from '../sim/world';
import { buildDrive, freeDrive, initPhysics, PhysicsRun, toMps, type Drive, type Stick, type TurnResult } from './drive';
import { TURN_STEPS, type VehicleFrame } from './frames';
import { LiveRun } from './live-run';

beforeAll(async () => {
  await initPhysics();
});

const DT = 1 / PHYSICS.stepsPerSecond;

function scene(): World {
  const w = emptyWorld();
  const mine = w.vehicles[0];
  mine.pos = { x: 30, y: 30 };
  const other = addVehicle(w, 'independent', 'jeep', ['stockEngine'], { x: 36, y: 34 });
  other.speed = 3;
  other.order = { kind: 'through', dest: { x: 120, y: 34 }, pace: 3 };
  w.vehicles = [mine, other];
  return w;
}

const held = (w: World) => (id: string): Stick | null => (id === w.player.vehicleId ? { throttle: 1, steer: 0 } : null);

function seconds(run: LiveRun, w: World, count: number): TurnResult[] {
  const results: TurnResult[] = [];
  for (let s = 0; s < count; s++) {
    for (let i = 0; i < TURN_STEPS; i++) run.step(held(w));
    results.push(run.takeSecond());
  }
  return results;
}

const near = (a: VehicleFrame, b: VehicleFrame) => {
  expect(a.pos.x).toBeCloseTo(b.pos.x, 4);
  expect(a.pos.y).toBeCloseTo(b.pos.y, 4);
  expect(a.pos.z).toBeCloseTo(b.pos.z, 4);
  expect(a.rot.w).toBeCloseTo(b.rot.w, 4);
};

describe('LiveRun', () => {
  it('keeps one world and its cars across seconds without snapshots', () => {
    const w = scene();
    const drive = buildDrive(w);
    const snapshot = drive.world.takeSnapshot;
    let taken = 0;
    drive.world.takeSnapshot = () => {
      taken++;
      return snapshot.call(drive.world);
    };
    const run = new LiveRun(drive, w);
    const controllers = run.cars.map((c) => c.ctl);
    const results = seconds(run, w, 2);
    expect(taken).toBe(0);
    for (const r of results) expect(r.next.world).toBe(drive.world);
    expect(run.cars.map((c) => c.ctl)).toEqual(controllers);
    run.free();
    freeDrive(drive);
  });

  it('moves every truck within what its speed allows in one step, across second boundaries', () => {
    const w = scene();
    const drive = buildDrive(w);
    const run = new LiveRun(drive, w);
    const results = seconds(run, w, 3);
    for (const v of w.vehicles) {
      const limit = toMps(vehicleStats(w, v).maxSpeed) * DT * 1.5;
      const path = results.flatMap((r) => r.frames[v.id]);
      expect(path).toHaveLength(3 * TURN_STEPS);
      const moved = path.slice(1).map((f, i) => Math.hypot(f.pos.x - path[i].pos.x, f.pos.z - path[i].pos.z));
      expect(Math.max(...moved)).toBeLessThanOrEqual(limit);
      expect(path.at(-1)!.pos.x).toBeGreaterThan(path[0].pos.x);
    }
    run.free();
    freeDrive(drive);
  });

  it('returns the same second as a turn run from the same start', () => {
    const w = scene();
    const drive = buildDrive(w);
    const turn = new PhysicsRun(drive, w, TURN_STEPS, held(w));
    for (let i = 0; i < TURN_STEPS; i++) turn.step();
    const expected = turn.finish();
    const start = w.vehicles.map((v) => ({ pos: { ...v.pos }, heading: v.heading, speed: v.speed }));
    const run = new LiveRun(drive, w);
    const [live] = seconds(run, w, 1);
    for (const v of w.vehicles) {
      expect(live.frames[v.id]).toHaveLength(TURN_STEPS);
      live.frames[v.id].forEach((f, i) => near(f, expected.frames[v.id][i]));
      expect(live.results[v.id]).toEqual(expected.results[v.id]);
    }
    expect(live.crashes.map((c) => [c.a, c.b, c.step])).toEqual(expected.crashes.map((c) => [c.a, c.b, c.step]));
    expect(live.landings).toEqual(expected.landings);
    w.vehicles.forEach((v, i) => expect(v).toMatchObject(start[i]));
    run.free();
    freeDrive(expected.next);
    freeDrive(drive);
  });

  it('keeps earlier damage when a cloned world is adopted, and steps the clone only', () => {
    const w = scene();
    const drive: Drive = buildDrive(w);
    const startPos = { ...w.vehicles[0].pos };
    const run = new LiveRun(drive, w);
    for (let i = 0; i < 20; i++) run.step(held(w));
    const engine = mountedParts(w.vehicles[0]).find((p) => p.defId === 'stockEngine')!;
    engine.hp -= 5;
    const damaged = engine.hp;
    const clone = cloneWorld(w);
    run.adopt(clone);
    const oldPos = { ...w.vehicles[0].pos };
    const adoptedPos = { ...clone.vehicles[0].pos };
    for (let i = 20; i < TURN_STEPS; i++) run.step(held(clone));
    expect(w.vehicles[0].pos).toEqual(oldPos);
    expect(clone.vehicles[0].pos).not.toEqual(adoptedPos);
    run.takeSecond();
    expect(mountedParts(clone.vehicles[0]).find((p) => p.defId === 'stockEngine')!.hp).toBe(damaged);
    expect(clone.vehicles[0].pos).toEqual(startPos);
    run.free();
    freeDrive(drive);
  });
});
