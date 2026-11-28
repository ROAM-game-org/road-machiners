import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addVehicle, emptyWorld } from '../sim/testkit';
import type { World } from '../sim/types';
import { update } from '../sim/world';
import { initPhysics } from './drive';
import { TURN_STEPS } from './frames';
import { LiveGame } from './live-game';

beforeAll(async () => {
  await initPhysics();
});

const GAS = { throttle: 1, steer: 0 } as const;
let game: LiveGame | null = null;

afterEach(() => {
  game?.free();
  game = null;
});

function scene(): World {
  const w = emptyWorld();
  const mine = w.vehicles[0];
  mine.pos = { x: 30, y: 30 };
  const other = addVehicle(w, 'independent', 'jeep', ['stockEngine'], { x: 36, y: 34 });
  other.order = { kind: 'through', dest: { x: 120, y: 34 }, pace: 3 };
  w.vehicles = [mine, other];
  return w;
}

function started(w: World): LiveGame {
  game = new LiveGame(w);
  return game;
}

describe('LiveGame', () => {
  it('runs the rule tick once per 60 steps and raises the turn by one each time', () => {
    const live = started(scene());
    const turn = live.world.turn;
    const closed = [0, 1, 2].map(() => live.advance(TURN_STEPS, GAS).closed.length);
    expect(closed).toEqual([1, 1, 1]);
    expect(live.world.turn).toBe(turn + 3);
  });

  it('keeps moving the player between ticks, so a second boundary is not a stop', () => {
    const live = started(scene());
    live.advance(TURN_STEPS - 1, GAS);
    const before = { ...live.world.vehicles[0].pos };
    live.advance(2, GAS);
    expect(live.world.vehicles[0].pos.x).not.toBe(before.x);
  });

  it('keeps the events of the open second when a UI command lands mid-second, and steps the new world after it', () => {
    const live = started(scene());
    live.advance(30, GAS);
    live.world.events.push({ t: 'info', note: { id: 'overdriveCutOut' } });
    const old = live.world;
    const next = live.command((w) => update(w, () => {}));
    expect(next).not.toBe(old);
    expect(next.events).toContainEqual({ t: 'info', note: { id: 'overdriveCutOut' } });
    const oldPos = { ...old.vehicles[0].pos };
    live.advance(10, GAS);
    expect(old.vehicles[0].pos).toEqual(oldPos);
    expect(next.vehicles[0].pos).not.toEqual(oldPos);
  });

  it('stops stepping while a radio call is open and resumes once it ends', () => {
    const w = scene();
    const live = started(w);
    live.advance(TURN_STEPS, GAS);
    live.world.player.call = { kind: 'test' } as unknown as World['player']['call'];
    expect(live.advance(5, GAS).steps).toBe(0);
    live.world.player.call = null;
    expect(live.advance(5, GAS).steps).toBe(5);
  });
});
