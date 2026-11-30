import { describe, expect, it } from 'vitest';
import { REGION } from '../data/region';
import { addGoods } from './inventory';
import { thinkNpc } from './npc-activities';
import { optionWeights } from './npc-decisions';
import { leavesFixedLoot, scavengeGoal, seesStock, takeableStocks, visibleDowned, visibleSalvage, workableSpots } from './loot-picks';
import { isFixedSpot, oldStockId } from './salvage';
import { territorySpots } from './territory';
import { addVehicle, emptyWorld, forceOption, npcBrain } from './testkit';
import type { SalvageStock, Vehicle, World } from './types';
import { emptyHidden } from './salvage';
import { refreshVision } from './vision';

const orchard = REGION.locations.find((l) => l.id === 'orchard')!;

function driver(template: 'vulture' | 'scavenger'): { w: World; npc: Vehicle; spot: SalvageStock } {
  const w = emptyWorld({ x: 50, y: 50 });
  const npc = addVehicle(w, 'independent', 'scout', ['mg', 'stockEngine'], { ...orchard.pos });
  npc.brain = npcBrain(template, npc.pos, [template]);
  addGoods(w, npc, 'scrap', 1);
  const spot = territorySpots(w, 'orchard').reduce((a, b) => (Math.hypot(b.pos.x - npc.pos.x, b.pos.y - npc.pos.y) < Math.hypot(a.pos.x - npc.pos.x, a.pos.y - npc.pos.y) ? b : a));
  npc.pos = { x: spot.pos.x + spot.radius + 3, y: spot.pos.y };
  npc.speed = 0;
  refreshVision(w);
  return { w, npc, spot };
}

function carrionAt(w: World, id: string, at: { x: number; y: number }, extra: Partial<SalvageStock> = {}): SalvageStock {
  const stock: SalvageStock = { id, pos: at, radius: 0.6, goods: { scrap: 2 }, parts: [], hidden: emptyHidden(), ...extra };
  w.salvage.push(stock);
  return stock;
}

describe('vultures and fixed loot spots', () => {
  it('a vulture leaves fixed loot and a scavenger takes it', () => {
    expect(leavesFixedLoot(driver('vulture').npc)).toBe(true);
    expect(leavesFixedLoot(driver('scavenger').npc)).toBe(false);
  });

  it('classifies territory spots and old spots as fixed, and wrecks and piles as not', () => {
    const { w, spot } = driver('vulture');
    expect(isFixedSpot(spot)).toBe(true);
    expect(isFixedSpot(carrionAt(w, oldStockId({ type: 'hulks', propId: 'x1' }), { x: 1, y: 1 }))).toBe(true);
    expect(isFixedSpot(carrionAt(w, 'wreck900', { x: 2, y: 2 }))).toBe(false);
    expect(isFixedSpot(carrionAt(w, 'wreck-truck1', { x: 3, y: 3 }))).toBe(false);
    expect(isFixedSpot(carrionAt(w, 'pile-1', { x: 4, y: 4 }, { pile: { turn: 0 } as never }))).toBe(false);
  });

  it('a vulture does not see a territory spot or an old spot, but a scavenger does', () => {
    const vulture = driver('vulture');
    const scavenger = driver('scavenger');
    expect(visibleSalvage(scavenger.w, scavenger.npc).map((s) => s.id)).toContain(scavenger.spot.id);
    expect(visibleSalvage(vulture.w, vulture.npc).map((s) => s.id)).not.toContain(vulture.spot.id);
    expect(seesStock(vulture.w, vulture.npc, vulture.spot)).toBe(false);
    expect(seesStock(scavenger.w, scavenger.npc, scavenger.spot)).toBe(true);
    const old = carrionAt(vulture.w, oldStockId({ type: 'hulks', propId: 'x1' }), { x: vulture.npc.pos.x + 1, y: vulture.npc.pos.y });
    expect(takeableStocks(vulture.w, vulture.npc, [old, vulture.spot])).toEqual([]);
  });

  it('a vulture still sees a wreck, a fight wreck and a pile inside the territory, and the spot does not hide them', () => {
    const { w, npc } = driver('vulture');
    const at = (dx: number) => ({ x: npc.pos.x + dx, y: npc.pos.y });
    carrionAt(w, 'wreck900', at(1));
    carrionAt(w, 'wreck-truck7', at(1.5));
    carrionAt(w, 'pile-1', at(2), { pile: { turn: 0 } as never });
    expect(visibleSalvage(w, npc).map((s) => s.id).sort()).toEqual(['pile-1', 'wreck-truck7', 'wreck900']);
  });

  it('a vulture still sees a knocked-out truck inside the territory', () => {
    const { w, npc } = driver('vulture');
    const downed = addVehicle(w, 'independent', 'scout', ['mg', 'stockEngine'], { x: npc.pos.x + 2, y: npc.pos.y });
    downed.defeat = { phase: 'out', turns: 0, unseen: 0, foes: [], gaveUp: false };
    addGoods(w, downed, 'scrap', 1);
    refreshVision(w);
    expect(visibleDowned(w, npc).map((v) => v.id)).toContain(downed.id);
  });

  it('keeps the stop chance for a wreck and gives no stop chance for a spot', () => {
    const vulture = driver('vulture');
    const wreck = carrionAt(vulture.w, 'wreck900', { x: vulture.npc.pos.x + 1, y: vulture.npc.pos.y });
    expect(optionWeights(vulture.w, vulture.npc, 'salvageSeen', wreck.id, null)).toHaveProperty('loot');
    expect(optionWeights(vulture.w, vulture.npc, 'salvageSeen', vulture.spot.id, null)).not.toHaveProperty('loot');
  });

  it('does no spot work in a territory it stands in', () => {
    const vulture = driver('vulture');
    const scavenger = driver('scavenger');
    expect(workableSpots(scavenger.w, scavenger.npc).length).toBeGreaterThan(0);
    expect(workableSpots(vulture.w, vulture.npc)).toEqual([]);
  });

  it('picks the wreck behind a nearer spot when it scavenges', () => {
    const { w, npc, spot } = driver('vulture');
    const wreck = carrionAt(w, 'wreck900', { x: npc.pos.x - 9, y: npc.pos.y });
    expect(Math.hypot(spot.pos.x - npc.pos.x, spot.pos.y - npc.pos.y)).toBeLessThan(9);
    const goal = scavengeGoal(w, npc);
    expect(goal.targetId).toBe(wreck.id);
  });

  it('a scavenger in the same place goes for the nearer spot', () => {
    const { w, npc, spot } = driver('scavenger');
    carrionAt(w, 'wreck900', { x: npc.pos.x - 9, y: npc.pos.y });
    expect(scavengeGoal(w, npc).targetId).toBe(spot.id);
  });

  it('with no carrion in sight the vulture has no scavenge option', () => {
    const { w, npc } = driver('vulture');
    expect(optionWeights(w, npc, 'idle', null, null)).not.toHaveProperty('scavenge');
    carrionAt(w, 'wreck900', { x: npc.pos.x + 1, y: npc.pos.y });
    expect(optionWeights(w, npc, 'idle', null, null)).toHaveProperty('scavenge');
  });

  it('the stop for salvage seen on the way never targets a spot', () => {
    const { w, npc, spot } = driver('vulture');
    forceOption('salvageSeen', 'loot');
    thinkNpc(w, npc);
    expect(npc.brain!.goals.map((g) => g.targetId)).not.toContain(spot.id);
    carrionAt(w, 'wreck900', { x: npc.pos.x + 1, y: npc.pos.y });
    thinkNpc(w, npc);
    expect(npc.brain!.goals.map((g) => g.targetId)).toContain('wreck900');
  });

  it('drops a saved scavenge goal on a territory spot and a loot goal on an old spot as changed plans', () => {
    const { w, npc, spot } = driver('vulture');
    const old = carrionAt(w, oldStockId({ type: 'hulks', propId: 'x1' }), { x: npc.pos.x + 2, y: npc.pos.y });
    for (const [kind, target, reason] of [['scavenge', spot, 'searchSpot'], ['loot', old, 'searchOldHulks']] as const) {
      npc.brain!.goals = [{ kind, targetId: target.id, destination: { ...target.pos }, phase: 'travel', reason }];
      w.events = [];
      thinkNpc(w, npc);
      expect(npc.brain!.goals.map((g) => g.targetId)).not.toContain(target.id);
      expect(w.events).toContainEqual(expect.objectContaining({ t: 'activity', vehicle: npc.id, reason: 'choseNew' }));
      expect(w.events.some((e) => e.t === 'stall')).toBe(false);
    }
  });

  it('keeps a scavenger goal on a spot', () => {
    const { w, npc, spot } = driver('scavenger');
    npc.brain!.goals = [{ kind: 'scavenge', targetId: spot.id, destination: { ...spot.pos }, phase: 'travel', reason: 'searchSpot' }];
    thinkNpc(w, npc);
    expect(npc.brain!.goals.map((g) => g.targetId)).toContain(spot.id);
  });
});
