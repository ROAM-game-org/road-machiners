import { describe, expect, it } from 'vitest';
import { NPC_BEHAVIOR } from '../data/npcs';
import { REGION } from '../data/region';
import { pushGoal, topGoal } from './npc-activities';
import { watchStalls } from './npc-watchdog';
import { enterSite, isSheltered, leaveSite, sitePads } from './sites';
import { addVehicle, emptyWorld, npcBrain } from './testkit';
import type { Vehicle, World } from './types';

const town = REGION.towns[0];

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

const stalls = (w: World): number => w.events.filter((e) => e.t === 'stall').length;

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
    const rng = JSON.stringify(w.rng);
    watchTurns(w, NPC_BEHAVIOR.stallTurns * 3);
    expect(isSheltered(w, v.id)).toBe(true);
    expect(v.pos).toEqual(pos);
    expect(JSON.stringify(v.brain!.goals)).toBe(goals);
    expect(JSON.stringify(w.rng)).toBe(rng);
    expect(topGoal(v)).not.toBeNull();
  });
});
