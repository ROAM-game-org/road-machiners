import { afterEach, describe, expect, it } from 'vitest';
import { NPC_BEHAVIOR } from '../data/npcs';
import { PERF } from '../data/perf';
import { playerVehicle } from './damage';
import { setThinning } from './fidelity';
import { watchStalls } from './npc-watchdog';
import { addVehicle, chaosHighwayWorld, npcBrain } from './testkit';
import type { Vehicle, World } from './types';

const far = PERF.lone.playerReach * 2;
const near = 10;

function idleTruck(w: World): Vehicle {
  const me = playerVehicle(w);
  const truck = addVehicle(w, 'independent', 'scout', ['mg', 'stockEngine'], { x: me.pos.x + far, y: me.pos.y });
  truck.brain = npcBrain('buggy', truck.pos, ['trader']);
  truck.brain.goals = [];
  return truck;
}

function moveTruck(w: World, truck: Vehicle, distance: number): void {
  truck.pos = { x: playerVehicle(w).pos.x + distance, y: playerVehicle(w).pos.y };
  if (truck.brain!.progress) truck.brain!.progress.at = { ...truck.pos };
}

function stalls(w: World): number {
  return w.events.filter((e) => e.t === 'stall').length;
}

function idleFor(w: World, turns: number): void {
  for (let i = 0; i < turns; i++) {
    w.turn += 1;
    watchStalls(w);
  }
}

describe('the stall watchdog across a change of fidelity', () => {
  afterEach(() => setThinning(false));

  it('does not fire when the player comes near after a long far wait', () => {
    setThinning(true);
    const w = chaosHighwayWorld();
    const truck = idleTruck(w);
    watchStalls(w);
    idleFor(w, 108);
    moveTruck(w, truck, near);
    idleFor(w, 1);
    expect(stalls(w)).toBe(0);
  });

  it('fires once the rest of the limit is spent near the player', () => {
    setThinning(true);
    const w = chaosHighwayWorld();
    const truck = idleTruck(w);
    watchStalls(w);
    idleFor(w, 108);
    moveTruck(w, truck, near);
    idleFor(w, NPC_BEHAVIOR.stallTurns - 27 - 2);
    expect(stalls(w)).toBe(0);
    idleFor(w, 3);
    expect(stalls(w)).toBe(1);
  });

  it('keeps the share when the truck goes from near to far', () => {
    setThinning(true);
    const w = chaosHighwayWorld();
    const truck = idleTruck(w);
    moveTruck(w, truck, near);
    watchStalls(w);
    idleFor(w, 60);
    moveTruck(w, truck, far);
    idleFor(w, NPC_BEHAVIOR.stallTurns * PERF.lone.every - 61 * PERF.lone.every - 2);
    expect(stalls(w)).toBe(0);
    idleFor(w, 3);
    expect(stalls(w)).toBe(1);
  });

  it('still fires at exactly the limit for a stuck truck near the player', () => {
    setThinning(true);
    const w = chaosHighwayWorld();
    const truck = idleTruck(w);
    moveTruck(w, truck, near);
    watchStalls(w);
    idleFor(w, NPC_BEHAVIOR.stallTurns - 1);
    expect(stalls(w)).toBe(0);
    idleFor(w, 1);
    expect(stalls(w)).toBe(1);
  });

  it('leaves the record without a rate alone', () => {
    setThinning(true);
    const w = chaosHighwayWorld();
    const truck = idleTruck(w);
    watchStalls(w);
    const since = truck.brain!.progress!.since;
    delete truck.brain!.progress!.every;
    idleFor(w, 5);
    expect(truck.brain!.progress!.since).toBe(since);
    expect(truck.brain!.progress!.every).toBe(PERF.lone.every);
  });
});
