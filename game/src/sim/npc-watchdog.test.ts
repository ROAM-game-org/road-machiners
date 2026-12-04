import { afterEach, describe, expect, it } from 'vitest';
import { NPC_BEHAVIOR } from '../data/npcs';
import { PERF } from '../data/perf';
import { REGION } from '../data/region';
import { playerVehicle } from './damage';
import { setThinning } from './fidelity';
import { pushGoal, topGoal } from './npc-activities';
import { watchStalls } from './npc-watchdog';
import { enterSite, isSheltered, leaveSite, sitePads } from './sites';
import { addVehicle, chaosHighwayWorld, emptyWorld, npcBrain } from './testkit';
import type { Vehicle, World } from './types';

const town = REGION.towns[0];
const far = PERF.lone.playerReach * 2;
const near = 10;

function travellerAtTown(): { w: World; v: Vehicle } {
  const w = emptyWorld({ x: 30, y: 30 });
  const pad = sitePads(town)[0];
  const v = addVehicle(w, 'independent', 'hauler', ['mg', 'stockEngine'], pad);
  v.brain = npcBrain('trader', pad, ['trader']);
  pushGoal(w, v, { kind: 'travel', destination: { x: pad.x + 40, y: pad.y }, phase: 'go', reason: 'needsRepairs' } as never);
  watchStalls(w);
  return { w, v };
}

function watchTurns(w: World, turns: number): void {
  for (let i = 0; i < turns; i++) {
    w.turn++;
    watchStalls(w);
  }
}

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

describe('the stall watchdog and a truck inside a site', () => {
  it('keeps the stall clock of a truck inside a site at the current turn', () => {
    const { w, v } = travellerAtTown();
    enterSite(w, v, town);
    watchTurns(w, NPC_BEHAVIOR.stallTurns * 3);
    expect(v.brain!.progress!.since).toBe(w.turn);
  });

  it('raises no stall on the turn a truck leaves a site after a long stay with the goal it went in with', () => {
    const { w, v } = travellerAtTown();
    const goals = JSON.stringify(v.brain!.goals);
    enterSite(w, v, town);
    watchTurns(w, NPC_BEHAVIOR.stallTurns * 3);
    expect(leaveSite(w, v.id)).toBe(true);
    watchTurns(w, 1);
    expect(stalls(w)).toBe(0);
    expect(JSON.stringify(v.brain!.goals)).toBe(goals);
  });

  it('still raises a stall for a truck that leaves a site and then makes no progress', () => {
    const { w, v } = travellerAtTown();
    enterSite(w, v, town);
    watchTurns(w, NPC_BEHAVIOR.stallTurns * 3);
    leaveSite(w, v.id);
    watchTurns(w, 1);
    const seen: number[] = [];
    for (let i = 0; i < NPC_BEHAVIOR.stallTurns * 2; i++) {
      w.events = [];
      watchTurns(w, 1);
      if (stalls(w) > 0) seen.push(i);
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBeGreaterThanOrEqual(NPC_BEHAVIOR.stallTurns - 2);
  });

  it('never moves or gives up a truck inside a site', () => {
    const { w, v } = travellerAtTown();
    enterSite(w, v, town);
    const pos = { ...v.pos };
    const goals = JSON.stringify(v.brain!.goals);
    const rng = w.rngState;
    watchTurns(w, NPC_BEHAVIOR.stallTurns * 3);
    expect(isSheltered(w, v.id)).toBe(true);
    expect(v.pos).toEqual(pos);
    expect(JSON.stringify(v.brain!.goals)).toBe(goals);
    expect(w.rngState).toBe(rng);
    expect(topGoal(v)).not.toBeNull();
  });
});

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
