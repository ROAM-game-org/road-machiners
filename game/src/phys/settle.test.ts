import { beforeAll, describe, expect, it } from 'vitest';
import { PHYSICS } from '../data/physics';
import { CHASSIS } from '../data/chassis';
import { makeVehicle } from '../sim/factory';
import { bendField, restBend } from '../sim/rig';
import { editableTerrain, emptyWorld } from '../sim/testkit';
import { endTurn } from '../sim/world';
import type { World } from '../sim/types';
import { buildDrive, freeDrive, initPhysics, type Drive } from './drive';
import type { VehicleFrame } from './frames';
import { physicsMove } from './turn';

const CENTRE = { x: 60, y: 60 };

beforeAll(async () => {
  await initPhysics();
});

function parked(chassisId: string): World {
  const w = emptyWorld(CENTRE);
  const me = w.vehicles[0];
  const made = makeVehicle(w, { faction: 'player', chassisId, parts: [{ defId: 'workhorseDiesel', wear: 0 }], spares: [], cargo: {}, pos: CENTRE, heading: 0, brain: null });
  w.vehicles[0] = { ...made, id: me.id, speed: 0, ...bendField(restBend(chassisId)) };
  w.player.fuel = 999;
  editableTerrain(w);
  return w;
}

function lastFrame(w: World): VehicleFrame {
  let d: Drive = buildDrive(w);
  let frame: VehicleFrame | undefined;
  for (let i = 0; i < 3; i++) {
    let next: Drive | null = null;
    let frames: VehicleFrame[] = [];
    w = endTurn(w, physicsMove(d, (r) => {
      next = r.next;
      frames = r.frames[w.vehicles[0].id];
    }));
    d = next!;
    frame = frames[frames.length - 1];
  }
  freeDrive(d);
  return frame!;
}

describe('a truck parked on flat ground', () => {
  for (const id of Object.keys(CHASSIS)) {
    it(`settles ${id} at the settled suspension on every wheel`, () => {
      const frame = lastFrame(parked(id));
      const wheels = [...frame.wheels, ...(frame.rear?.wheels ?? [])];
      for (const wheel of wheels) expect(Math.abs(wheel.suspension - PHYSICS.truck.settledSuspension)).toBeLessThan(0.02);
    });
  }
});
