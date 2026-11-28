import { beforeAll, describe, expect, it } from 'vitest';
import { PHYSICS } from '../data/physics';
import { pedalSteerShare, vehicleStats } from '../sim/stats';
import { emptyWorld } from '../sim/testkit';
import type { World } from '../sim/types';
import { buildDrive, forwardSpeed, freeDrive, initPhysics, toMps, type Car, type Drive, type Stick } from './drive';
import { TURN_STEPS } from './frames';
import { LiveRun } from './live-run';

beforeAll(async () => {
  await initPhysics();
});

const STEPS = PHYSICS.stepsPerSecond;
const GAS: Stick = { throttle: 1, steer: 0 };
const BRAKE: Stick = { throttle: -1, steer: 0 };
const NONE: Stick = { throttle: 0, steer: 0 };

class Driver {
  readonly w: World = emptyWorld();
  private readonly drive: Drive = buildDrive(this.w);
  private readonly run = new LiveRun(this.drive, this.w);
  private stepped = 0;

  get car(): Car {
    return this.run.cars.find((c) => c.v.id === this.w.player.vehicleId)!;
  }

  speed(): number {
    return forwardSpeed(this.car.body);
  }

  top(): number {
    return toMps(vehicleStats(this.w, this.w.vehicles[0]).maxSpeed);
  }

  hold(stick: Stick, steps: number): number[] {
    const speeds: number[] = [];
    for (let i = 0; i < steps; i++) {
      this.run.step((id) => (id === this.w.player.vehicleId ? stick : null));
      if (++this.stepped % TURN_STEPS === 0) this.run.takeSecond();
      speeds.push(this.speed());
    }
    return speeds;
  }

  free(): void {
    this.run.free();
    freeDrive(this.drive);
  }
}

describe('pedal driving', () => {
  it('the gas pedal speeds the truck up to its top speed and no further', () => {
    const d = new Driver();
    const speeds = d.hold(GAS, 10 * STEPS);
    expect(speeds[STEPS]).toBeGreaterThan(1);
    expect(Math.max(...speeds)).toBeLessThan(d.top() * 1.05);
    expect(speeds.at(-1)!).toBeGreaterThan(d.top() * 0.85);
    d.free();
  });

  it('letting go of the gas coasts down gently and parks the truck', () => {
    const d = new Driver();
    d.hold(GAS, 4 * STEPS);
    const before = d.speed();
    const coasting = d.hold(NONE, STEPS);
    const slowed = before - coasting.at(-1)!;
    expect(slowed).toBeGreaterThan(PHYSICS.pedals.coastDecel * 0.5);
    expect(slowed).toBeLessThan(PHYSICS.pedals.coastDecel * 2);
    const rest = d.hold(NONE, 20 * STEPS);
    expect(Math.abs(rest.at(-1)!)).toBeLessThan(0.05);
    expect(Math.min(...rest)).toBeGreaterThan(-0.3);
    d.free();
  });

  it('the brake pedal stops much faster than coasting, then backs the truck up', () => {
    const d = new Driver();
    d.hold(GAS, 4 * STEPS);
    const before = d.speed();
    const braking = d.hold(BRAKE, Math.round(STEPS / 4));
    expect((before - braking.at(-1)!) * 4).toBeGreaterThan(PHYSICS.pedals.coastDecel * 2);
    const backing = d.hold(BRAKE, 8 * STEPS);
    expect(backing.at(-1)!).toBeLessThan(-PHYSICS.driver.reverseSpeed * 0.8);
    expect(Math.min(...backing)).toBeGreaterThan(-PHYSICS.driver.reverseSpeed * 1.05);
    d.free();
  });

  it('the gas pedal brakes a truck rolling backward before it drives forward', () => {
    const d = new Driver();
    d.hold(BRAKE, 4 * STEPS);
    const back = d.speed();
    const first = d.hold(GAS, Math.round(STEPS / 4));
    expect(first.at(-1)!).toBeGreaterThan(back);
    const later = d.hold(GAS, 4 * STEPS);
    expect(later.at(-1)!).toBeGreaterThan(2);
    d.free();
  });

  it('turns the wheels in over 0.4 s and back to center in 0.2 s at a standstill', () => {
    const d = new Driver();
    const lock = d.car.plan.maxSteer;
    const turnIn: number[] = [];
    for (let i = 0; i < STEPS / 2; i++) turnIn.push((d.hold({ throttle: 0, steer: 1 }, 1), Math.abs(d.car.mem.steer)));
    const full = turnIn.findIndex((a) => a >= lock - 1e-9) + 1;
    expect(full).toBe(Math.round(STEPS / PHYSICS.pedals.steerInPerSecond));
    const back: number[] = [];
    for (let i = 0; i < STEPS / 2; i++) back.push((d.hold(NONE, 1), Math.abs(d.car.mem.steer)));
    const centered = back.findIndex((a) => a <= 1e-9) + 1;
    expect(centered).toBe(Math.round(STEPS / PHYSICS.pedals.steerOutPerSecond));
    d.free();
  });

  it('turns the wheels less at speed', () => {
    const d = new Driver();
    d.hold(GAS, 6 * STEPS);
    d.hold({ throttle: 1, steer: 1 }, STEPS / 2);
    const lock = d.car.plan.maxSteer;
    expect(Math.abs(d.car.mem.steer)).toBeCloseTo(lock * pedalSteerShare(d.speed()), 1);
    expect(Math.abs(d.car.mem.steer)).toBeLessThan(lock * 0.75);
    d.free();
  });
});

describe('pedalSteerShare', () => {
  it('falls from full lock at a standstill along the speed curve and stays at its last share', () => {
    expect(pedalSteerShare(0)).toBe(1);
    expect(pedalSteerShare(5)).toBeCloseTo(0.85);
    expect(pedalSteerShare(-10)).toBeCloseTo(0.7);
    expect(pedalSteerShare(20)).toBeCloseTo(0.45);
    expect(pedalSteerShare(60)).toBeCloseTo(0.35);
  });
});
