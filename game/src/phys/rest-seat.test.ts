import { describe, expect, it } from 'vitest';
import { CHASSIS } from '../data/chassis';
import { PHYSICS } from '../data/physics';
import { drawnWheelPoints } from '../render/partLooks';
import { settledRideOf, unitBody } from '../sim/body';
import { makeVehicle } from '../sim/factory';
import { bendField, restBend } from '../sim/rig';
import { editableTerrain, emptyWorld } from '../sim/testkit';
import { heightAt } from '../sim/terrain';
import type { Vehicle, World } from '../sim/types';
import { rotateBy, type Quat, type V3, type VehicleFrame } from './frames';
import { restFrame, restWheels, trailFrames } from './frames';

const S = PHYSICS.metersPerTile;
const CENTRE = { x: 60, y: 60 };
const TOLERANCE = 0.03;
const COPY_TOLERANCE = 0.06;

type Ground = (i: number, j: number) => number;

const TERRAINS: Record<string, Ground> = {
  flat: () => 0,
  grade: (i) => 0.12 * (i - CENTRE.x),
  cross: (_, j) => 0.12 * (j - CENTRE.y),
  diagonal: (i, j) => 0.2 * (i - CENTRE.x + j - CENTRE.y),
  bumpy: (i, j) => 0.04 * Math.sin(i * 0.9) + 0.04 * Math.cos(j * 1.1),
};

function worldOn(chassisId: string, ground: Ground, heading: number): { w: World; v: Vehicle } {
  const w = emptyWorld(CENTRE);
  const me = w.vehicles[0];
  const made = makeVehicle(w, { faction: 'player', chassisId, parts: [{ defId: 'workhorseDiesel', wear: 0 }], spares: [], cargo: {}, pos: CENTRE, heading, brain: null });
  w.vehicles[0] = { ...made, id: me.id, speed: 0, ...bendField(restBend(chassisId)) };
  const t = editableTerrain(w);
  const row = t.size + 1;
  for (let j = 0; j < row; j++) for (let i = 0; i < row; i++) (t.heights as number[])[j * row + i] = ground(i, j);
  return { w, v: w.vehicles[0] };
}

type Depth = { gap: number; tolerance: number };

function tireDepths(w: World, chassisId: string, frame: VehicleFrame): Depth[] {
  const units = [{ pos: frame.pos, rot: frame.rot, wheels: frame.wheels }, ...(frame.rear ? [frame.rear] : [])];
  return units.flatMap((u, index) => {
    const b = unitBody(chassisId, index);
    return drawnWheelPoints(b, index).flatMap((m, n) => {
      const tolerance = n < u.wheels.length ? TOLERANCE : COPY_TOLERANCE;
      return tireEdges(w, b, u.pos, u.rot, m, u.wheels[m.follows].suspension).map((gap) => ({ gap, tolerance }));
    });
  });
}

function tireEdges(w: World, b: ReturnType<typeof unitBody>, pos: V3, rot: Quat, m: { x: number; y: number; z: number }, suspension: number): number[] {
  const hub = at(pos, rotateBy(rot, { x: m.x, y: m.y - suspension, z: m.z }));
  const axle = rotateBy(rot, { x: 0, y: 0, z: 1 });
  const e1 = unitOf(rotateBy(rot, { x: 1, y: 0, z: 0 }));
  const e2 = unitOf(rotateBy(rot, { x: 0, y: 1, z: 0 }));
  return [-1, 1].map((side) => {
    let gap = Infinity;
    for (let k = 0; k < RIM_SAMPLES; k++) {
      const a = (k / RIM_SAMPLES) * 2 * Math.PI;
      const p = {
        x: hub.x + axle.x * side * b.wheelHalfWidth + b.wheelRadius * (Math.cos(a) * e1.x + Math.sin(a) * e2.x),
        y: hub.y + axle.y * side * b.wheelHalfWidth + b.wheelRadius * (Math.cos(a) * e1.y + Math.sin(a) * e2.y),
        z: hub.z + axle.z * side * b.wheelHalfWidth + b.wheelRadius * (Math.cos(a) * e1.z + Math.sin(a) * e2.z),
      };
      gap = Math.min(gap, p.y - heightAt(w.terrain, p.x / S, p.z / S) * S);
    }
    return gap;
  });
}

const RIM_SAMPLES = 72;
const unitOf = (v: V3): V3 => v;

const at = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });

function trailOn(chassisId: string, ground: Ground, heading: number): { w: World; v: Vehicle } {
  const { w, v } = worldOn(chassisId, ground, heading);
  const bend = restBend(chassisId);
  const trail = Array.from({ length: 9 }, (_, k) => ({ x: CENTRE.x + Math.cos(heading + k * 0.05) * k * 0.4, y: CENTRE.y + Math.sin(heading + k * 0.05) * k * 0.4, heading: heading + k * 0.05, bend }));
  return { w, v: { ...v, trail } };
}

describe('the trail frames', () => {
  for (const id of Object.keys(CHASSIS)) {
    for (const name of ['diagonal', 'bumpy']) {
      it(`stands every ${id} tire on ${name} ground in every frame of a trail`, () => {
        const { w, v } = trailOn(id, TERRAINS[name], 0.8);
        const frames = trailFrames(w, v, restWheels(id));
        expect(frames).toHaveLength(60);
        for (const frame of frames) for (const d of tireDepths(w, id, frame)) expect(Math.abs(d.gap)).toBeLessThan(d.tolerance);
      });
    }
  }
});

describe('the rest frame', () => {
  for (const id of Object.keys(CHASSIS)) {
    for (const [name, ground] of Object.entries(TERRAINS)) {
      for (const heading of [0, 0.8, 2.4]) {
        it(`stands every ${id} tire on ${name} ground at heading ${heading}`, () => {
          const { w, v } = worldOn(id, ground, heading);
          for (const d of tireDepths(w, id, restFrame(w, v))) expect(Math.abs(d.gap)).toBeLessThan(d.tolerance);
        });
      }
    }
  }

  it('seats flat ground at the settled ride height with yaw only', () => {
    const { w, v } = worldOn('scout', TERRAINS.flat, 0.5);
    const f = restFrame(w, v);
    expect(f.pos.y).toBeCloseTo(settledRideOf(unitBody('scout', 0)), 6);
    expect(f.rot.x).toBeCloseTo(0, 9);
    expect(f.rot.z).toBeCloseTo(0, 9);
  });

  it('refuses ground with a non-finite height', () => {
    const { w, v } = worldOn('scout', () => NaN, 0);
    expect(() => restFrame(w, v)).toThrow(/NaN|non-finite/);
  });

  it('keeps every wheel length inside the physics travel', () => {
    const { w, v } = worldOn('hauler', TERRAINS.diagonal, 0.4);
    const lengths = restFrame(w, v).wheels.map((wheel) => wheel.suspension);
    for (const length of lengths) {
      expect(length).toBeLessThanOrEqual(PHYSICS.truck.suspensionRest);
      expect(length).toBeGreaterThanOrEqual(PHYSICS.truck.suspensionRest - PHYSICS.truck.suspensionTravel);
    }
  });
});

