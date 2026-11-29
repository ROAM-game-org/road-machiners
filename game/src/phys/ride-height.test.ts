import { beforeAll, describe, expect, it } from 'vitest';
import { PHYSICS } from '../data/physics';
import { CHASSIS } from '../data/chassis';
import { makeVehicle } from '../sim/factory';
import { restBend, bendField } from '../sim/rig';
import { emptyWorld } from '../sim/testkit';
import type { World } from '../sim/types';
import { buildDrive, freeDrive, initPhysics, simulateSteps } from './drive';

beforeAll(async () => {
  await initPhysics();
});

const SETTLE_STEPS = 90;
const TOLERANCE = 0.01;
const RIG_TOLERANCE = 0.02;

function parkedWorld(chassisId: string): World {
  const pos = { x: 30, y: 40 };
  const w = emptyWorld(pos);
  const me = w.vehicles[0];
  const truck = makeVehicle(w, { faction: 'player', chassisId, parts: [{ defId: 'workhorseDiesel', wear: 0 }], spares: [], cargo: {}, pos, heading: 0, brain: null });
  w.vehicles[0] = { ...truck, id: me.id, speed: 0, ...bendField(restBend(chassisId)) };
  return w;
}

function parkedSuspensions(chassisId: string): number[] {
  const w = parkedWorld(chassisId);
  const drive = buildDrive(w);
  const frames = simulateSteps(drive, w, SETTLE_STEPS).frames[w.vehicles[0].id];
  freeDrive(drive);
  const last = frames[frames.length - 1];
  return [...last.wheels, ...(last.rear?.wheels ?? [])].map((wheel) => wheel.suspension);
}

describe('ride height', () => {
  it.each(Object.keys(CHASSIS))('%s parks with every wheel at the rest suspension length', (chassisId) => {
    const tolerance = CHASSIS[chassisId].coupling ? RIG_TOLERANCE : TOLERANCE;
    for (const length of parkedSuspensions(chassisId)) expect(Math.abs(length - PHYSICS.truck.suspensionRest)).toBeLessThan(tolerance);
  });
});
