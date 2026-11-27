import { describe, expect, it } from 'vitest';
import { spreadOverSecond } from './live-schedule';
import { npcPlanners, planNpcOrder } from './ai';
import { closeTurn, openLiveSecond } from './world';
import { addVehicle, emptyWorld, npcBrain } from './testkit';

describe('spreadOverSecond', () => {
  it('gives every id exactly one step inside the second', () => {
    const ids = Array.from({ length: 37 }, (_, i) => `npc-${i}`);
    const schedule = spreadOverSecond(ids, 60);
    const all = [...schedule.values()].flat();
    expect(all.slice().sort()).toEqual(ids.slice().sort());
    for (const step of schedule.keys()) expect(step).toBeGreaterThanOrEqual(0);
    for (const step of schedule.keys()) expect(step).toBeLessThan(60);
  });

  it('spreads the ids evenly in sorted order', () => {
    const schedule = spreadOverSecond(['b', 'a', 'd', 'c'], 60);
    expect([...schedule.entries()]).toEqual([[0, ['a']], [15, ['b']], [30, ['c']], [45, ['d']]]);
  });

  it('stacks ids on shared steps when there are more ids than steps', () => {
    const ids = Array.from({ length: 130 }, (_, i) => `n${String(i).padStart(3, '0')}`);
    const all = [...spreadOverSecond(ids, 60).values()].flat();
    expect(all).toHaveLength(130);
    expect(new Set(all).size).toBe(130);
  });

  it('plans nothing for no ids and rejects a bad step count', () => {
    expect(spreadOverSecond([], 60).size).toBe(0);
    expect(() => spreadOverSecond(['a'], 0)).toThrow();
  });
});

describe('live second', () => {
  function twoNpcs() {
    const w = emptyWorld({ x: 40, y: 30 });
    const first = addVehicle(w, 'scrapjaw', 'buggy', ['mg', 'stockEngine'], { x: 30, y: 30 });
    first.brain = npcBrain('buggy', first.pos, ['raider']);
    const second = addVehicle(w, 'scrapjaw', 'buggy', ['mg', 'stockEngine'], { x: 30, y: 36 });
    second.brain = npcBrain('buggy', second.pos, ['raider']);
    return { w, first, second };
  }

  it('planNpcOrder sets the order of one NPC only', () => {
    const { w, first, second } = twoNpcs();
    first.order = null;
    second.order = null;
    planNpcOrder(w, first);
    expect(first.order).not.toBeNull();
    expect(second.order).toBeNull();
  });

  it('each planner is scheduled once per second', () => {
    const { w } = twoNpcs();
    const ids = npcPlanners(w).map((v) => v.id);
    expect(ids.length).toBe(2);
    const scheduled = [...spreadOverSecond(ids, 60).values()].flat();
    expect(scheduled.sort()).toEqual(ids.slice().sort());
  });

  it('open plus close raises the turn by one and leaves NPC orders to the spread', () => {
    const { w, first } = twoNpcs();
    first.order = null;
    const before = w.turn;
    const opened = openLiveSecond(w);
    expect(w.turn).toBe(before + 1);
    expect(first.order).toBeNull();
    closeTurn(w, opened);
    expect(w.turn).toBe(before + 1);
  });
});
