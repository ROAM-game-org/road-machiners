import { describe, expect, it } from 'vitest';
import { NPC_BEHAVIOR, NPCS, NPC_UPKEEP } from '../data/npcs';
import { partDef } from '../data/parts';
import { REGION } from '../data/region';
import { RULES } from '../data/rules';
import { advanceNpcKnockouts, isDefeated } from './defeat';
import { corePart, mountedParts } from './grid';
import { makePart } from './factory';
import { mountPart } from './inventory';
import { advanceJobs } from './jobs';
import { fitToHunt } from './npc-decisions';
import { createSiteActivity, pushGoal, resolveNpcActivities, thinkNpc, topGoal } from './npc-activities';
import { watchStalls } from './npc-watchdog';
import { entersHome, liesUp, releaseRearmed } from './npc-service';
import { getResources } from './resources';
import { addState, endState, stateOf } from './states';
import { playerVehicle } from './damage';
import { isSheltered, requireTruck, shelteredAt, siteGates, sitePads } from './sites';
import { addVehicle, emptyWorld, forceOption, npcBrain } from './testkit';
import { npcHomeSite } from './tow';
import type { PartInstance, Vehicle, World } from './types';
import { maxHp } from './wear';
import { cloneWorld } from './world';
import { dist, type Vec } from './vec';
import { TEST_MAP } from '../test/map';

const kiln = REGION.locations.find((l) => l.id === 'kiln')!;
const gate = siteGates(kiln)[0];

function outside(d: number): Vec {
  return { x: gate.x + ((gate.x - kiln.pos.x) / kiln.radius) * d, y: gate.y + ((gate.y - kiln.pos.y) / kiln.radius) * d };
}

function raider(): { w: World; v: Vehicle } {
  const w = emptyWorld({ x: 30, y: 30 });
  const v = addVehicle(w, 'scrapjaw', 'buggy', ['mg', 'stockEngine', 'plates'], outside(20));
  v.brain = npcBrain('buggy', v.pos, NPCS.buggy.traits);
  return { w, v };
}

const gunsOf = (v: Vehicle): readonly PartInstance[] => mountedParts(v, 'weapon');
const armorOf = (v: Vehicle): readonly PartInstance[] => mountedParts(v, 'armor');

function crippleGear(v: Vehicle): void {
  for (const gun of gunsOf(v)) gun.hp = 0;
  for (const plate of armorOf(v)) plate.hp = Math.floor(maxHp(plate) * 0.2);
}

function parkAtCamp(v: Vehicle): void {
  v.pos = outside(1);
  v.speed = 0;
}

describe('a raider unfit to hunt', () => {
  it('drives to its camp for service when broke, with no cargo and a sound core, instead of raiding', () => {
    const { w, v } = raider();
    crippleGear(v);
    getResources(w, v).money = 0;
    forceOption('idle', 'raid');
    expect(corePart(v, 'cab').hp).toBe(maxHp(corePart(v, 'cab')));
    expect(fitToHunt(w, v)).toBe(false);
    expect(thinkNpc(w, v)).toMatchObject({ kind: 'resupply', targetId: 'kiln', reason: 'unfitToHunt' });
    expect(v.brain!.goals.map((g) => g.kind)).toEqual(['resupply']);
  });

  it('lies up for a gun when only a harpoon is left, since a harpoon alone is not a gun', () => {
    const { w, v } = raider();
    v.items = v.items.filter((item) => !(item.kind === 'part' && partDef(item.part.defId).kind === 'weapon'));
    expect(mountPart(w, v, makePart(w, 'harpoon', 0))).toBe(true);
    getResources(w, v).money = 0;
    forceOption('idle', 'raid');
    expect(fitToHunt(w, v)).toBe(false);
    expect(thinkNpc(w, v)).toMatchObject({ kind: 'resupply', targetId: 'kiln', reason: 'unfitToHunt' });
  });

  it('is repaired at camp, guns and armor included, when it can pay, and then may raid again', () => {
    const { w, v } = raider();
    crippleGear(v);
    getResources(w, v).money = 166667;
    serveAtCamp(w, v);
    for (const part of [...gunsOf(v), ...armorOf(v)]) expect(part.hp).toBe(maxHp(part));
    expect(getResources(w, v).money).toBeLessThan(166667);
    expect(topGoal(v)).toBeNull();
    expect(fitToHunt(w, v)).toBe(true);
    forceOption('idle', 'raid');
    expect(thinkNpc(w, v).kind).toBe('raid');
  });
});

const RAIDER_LIE_UP = NPCS.buggy.cap * NPCS.buggy.interval;

const itemIds = (v: Vehicle): string[] => v.items.map((it) => it.id).sort();
const goalKinds = (v: Vehicle): string[] => v.brain!.goals.map((g) => g.kind);

function arrive(w: World, v: Vehicle): void {
  const top = topGoal(v);
  if (top?.kind === 'rearm') {
    const home = [...REGION.towns, ...REGION.locations].find((site) => site.id === top.targetId)!;
    v.pos = entersHome(w, v, top) ? { ...sitePads(home)[0] } : { ...top.destination! };
  }
  if (top?.kind === 'retreat') v.pos = { ...sitePads(npcHomeSite(TEST_MAP, v)!)[0] };
  v.speed = 0;
}

function npcTurn(w: World, v: Vehicle): void {
  w.events = [];
  w.turn++;
  if (!isSheltered(w, v.id)) {
    thinkNpc(w, v);
    arrive(w, v);
    advanceJobs(w);
    resolveNpcActivities(w);
  }
  releaseRearmed(w);
  watchStalls(w);
  expect(w.events.filter((e) => e.t === 'stall')).toEqual([]);
}

function lieUpUntil(w: World, v: Vehicle, turn: number): void {
  const items = itemIds(v);
  while (w.turn < turn - 1) {
    npcTurn(w, v);
    expect(isSheltered(w, v.id)).toBe(true);
    expect(goalKinds(v)).toEqual(['rearm']);
    expect(itemIds(v)).toEqual(items);
  }
}

function serveAtCamp(w: World, v: Vehicle): void {
  expect(thinkNpc(w, v)).toMatchObject({ kind: 'resupply', targetId: 'kiln' });
  parkAtCamp(v);
  resolveNpcActivities(w);
  expect(v.job).toMatchObject({ kind: 'business', deal: 'resupply' });
  const deadline = w.turn + NPC_UPKEEP.businessTurns + 2;
  while (topGoal(v)?.kind === 'resupply' && w.turn < deadline) npcTurn(w, v);
  expect(topGoal(v)?.kind).not.toBe('resupply');
}

describe('the lie-up for fresh gear', () => {
  it('holds a raider still unfit after a camp service it could not pay for until its camp refill time, then refits it', () => {
    const { w, v } = raider();
    crippleGear(v);
    getResources(w, v).money = 0;
    serveAtCamp(w, v);
    expect(topGoal(v)).toMatchObject({ kind: 'rearm', targetId: 'kiln', until: w.turn + RAIDER_LIE_UP });
    expect(fitToHunt(w, v)).toBe(false);
    const until = topGoal(v)!.until!;
    const items = itemIds(v);
    lieUpUntil(w, v, until);
    expect(shelteredAt(w, 'kiln')).toEqual([v]);
    expect(w.vehicles).not.toContain(v);
    npcTurn(w, v);
    expect(isSheltered(w, v.id)).toBe(false);
    expect(w.vehicles).toContain(v);
    expect(sitePads(kiln).some((pad) => dist(pad, v.pos) < RULES.arriveRadius * 2)).toBe(true);
    expect(itemIds(v)).not.toEqual(items);
    expect(fitToHunt(w, v)).toBe(true);
    expect(getResources(w, v).money).toBe(0);
    expect(goalKinds(v)).not.toContain('rearm');
  });

  it('goes in past its refill turn without being refitted at the gate', () => {
    const { w, v } = raider();
    crippleGear(v);
    getResources(w, v).money = 0;
    serveAtCamp(w, v);
    const items = itemIds(v);
    w.turn = topGoal(v)!.until! + 5;
    resolveNpcActivities(w);
    expect(itemIds(v)).toEqual(items);
    expect(isSheltered(w, v.id)).toBe(true);
  });

  it('holds a raider with junk guns that camp service cannot rebuild', () => {
    const { w, v } = raider();
    for (const gun of gunsOf(v)) { gun.wear = 5; gun.hp = 0; }
    getResources(w, v).money = 166667;
    serveAtCamp(w, v);
    for (const plate of armorOf(v)) expect(plate.hp).toBe(maxHp(plate));
    expect(topGoal(v)).toMatchObject({ kind: 'rearm', until: w.turn + RAIDER_LIE_UP });
    const until = topGoal(v)!.until!;
    w.turn = until - 1;
    npcTurn(w, v);
    expect(gunsOf(v).every((gun) => gun.wear <= 4 && gun.hp > 0)).toBe(true);
    expect(goalKinds(v)).not.toContain('rearm');
  });

  it('waits at a random free spot beyond the camp edge and off its pad, apart from a truck already waiting, while a feud keeps it outside, then goes in', () => {
    const { w, v } = raider();
    crippleGear(v);
    getResources(w, v).money = 0;
    serveAtCamp(w, v);
    const foe = w.vehicles.find((x) => x.id === w.player.vehicleId)!;
    const feud = addState(w, 'feud', v.id, foe.id, { kind: 'feud', robbery: false });
    const first = topGoal(v)!.destination!;
    v.pos = { ...first };
    const other = addVehicle(w, 'scrapjaw', 'buggy', ['mg', 'stockEngine', 'plates'], outside(20));
    other.brain = npcBrain('buggy', other.pos, NPCS.buggy.traits);
    crippleGear(other);
    getResources(w, other).money = 0;
    serveAtCamp(w, other);
    const second = topGoal(other)!.destination!;

    for (const spot of [first, second]) {
      expect(sitePads(kiln).some((pad) => dist(pad, spot) < 0.01)).toBe(false);
      expect(dist(spot, kiln.pos) - kiln.radius).toBeGreaterThanOrEqual(NPC_BEHAVIOR.lieUp.gap.min);
      expect(dist(spot, kiln.pos) - kiln.radius).toBeLessThanOrEqual(NPC_BEHAVIOR.lieUp.gap.max);
    }
    expect(dist(first, second)).toBeGreaterThanOrEqual(2 * RULES.arriveRadius + NPC_BEHAVIOR.lieUp.spacing);
    expect(liesUp(v)).toBe(true);
    expect(liesUp(other)).toBe(false);
    for (let turn = 0; turn < 3; turn++) npcTurn(w, v);
    expect(isSheltered(w, v.id)).toBe(false);
    expect(sitePads(kiln).some((pad) => dist(pad, v.pos) < RULES.arriveRadius)).toBe(false);
    endState(w, feud, 'expired');
    for (let turn = 0; turn < 2; turn++) npcTurn(w, v);
    expect(isSheltered(w, v.id)).toBe(true);
  });

  it('goes in holding a revenge grudge on the player, out of sight and reach, and comes out holding it', () => {
    const { w, v } = raider();
    crippleGear(v);
    getResources(w, v).money = 0;
    serveAtCamp(w, v);
    const me = playerVehicle(w);
    const grudge = addState(w, 'revenge', v.id, me.id, { kind: 'none' });
    npcTurn(w, v);

    expect(isSheltered(w, v.id)).toBe(true);
    expect(w.vehicles).not.toContain(v);
    expect(stateOf(w, 'revenge', v.id, me.id)).toBe(grudge);

    lieUpUntil(w, v, topGoal(v)!.until!);
    npcTurn(w, v);
    expect(isSheltered(w, v.id)).toBe(false);
    expect(stateOf(w, 'revenge', v.id, me.id)).toBe(grudge);
  });

  it('ends without fresh gear once the driver is fit again', () => {
    const { w, v } = raider();
    getResources(w, v).health = RULES.maxHealth * 0.4;
    getResources(w, v).money = 166667;
    serveAtCamp(w, v);
    expect(topGoal(v)?.kind).toBe('rearm');
    const items = itemIds(v);
    npcTurn(w, v);
    expect(topGoal(v)?.kind).toBe('rearm');
    expect(isSheltered(w, v.id)).toBe(true);
    getResources(w, v).health = RULES.maxHealth * 0.6;
    npcTurn(w, v);
    expect(goalKinds(v)).not.toContain('rearm');
    expect(w.events).toContainEqual(expect.objectContaining({ t: 'activity', previous: 'rearm', reason: 'fitAgain' }));
    expect(itemIds(v)).toEqual(items);
  });

  it('survives a save and reload while inside, refitting on the same turn with the same items', () => {
    const { w, v } = raider();
    crippleGear(v);
    getResources(w, v).money = 0;
    serveAtCamp(w, v);
    const until = topGoal(v)!.until!;
    expect(Number.isFinite(until)).toBe(true);
    npcTurn(w, v);
    expect(isSheltered(w, v.id)).toBe(true);
    w.turn = until - 3;
    const reloaded = cloneWorld(w);
    const runToRefit = (world: World): { turn: number; items: string[] } => {
      const npc = requireTruck(world, v.id);
      const before = itemIds(npc);
      while (itemIds(npc).join() === before.join() && world.turn < until) npcTurn(world, npc);
      expect(itemIds(npc)).not.toEqual(before);
      return { turn: world.turn, items: itemIds(npc) };
    };
    const live = runToRefit(w);
    expect(live.turn).toBe(until);
    expect(runToRefit(reloaded)).toEqual(live);
  });

  it('takes a legacy open-air lie-up in through the gate and refits it once on the way out', () => {
    const { w, v } = raider();
    crippleGear(v);
    getResources(w, v).money = 0;
    v.pos = outside(6);
    v.brain!.goals = [{ kind: 'rearm', targetId: 'kiln', destination: { ...v.pos }, phase: 'act', reason: 'lieUp', until: w.turn + 10 }];
    const items = itemIds(v);
    for (let turn = 0; turn < 3; turn++) npcTurn(w, v);
    expect(isSheltered(w, v.id)).toBe(true);
    expect(itemIds(v)).toEqual(items);
    while (w.turn < 12) npcTurn(w, v);
    expect(isSheltered(w, v.id)).toBe(false);
    expect(itemIds(v)).not.toEqual(items);
    expect(goalKinds(v)).not.toContain('rearm');
  });

  it('lies up a stranded-for-good trader at a town instead of refitting it at once', () => {
    const w = emptyWorld({ x: 30, y: 30 });
    const pad = sitePads(REGION.towns[0])[0];
    const trader = addVehicle(w, 'independent', 'hauler', ['mg', 'stockEngine'], pad);
    trader.brain = npcBrain('trader', pad, NPCS.trader.traits);
    for (const engine of mountedParts(trader, 'engine')) { engine.wear = 5; engine.hp = 0; }
    getResources(w, trader).money = 0;
    const items = itemIds(trader);
    thinkNpc(w, trader);
    expect(topGoal(trader)).toMatchObject({ kind: 'rearm', targetId: REGION.towns[0].id, until: w.turn + NPCS.trader.cap * NPCS.trader.interval });
    expect(itemIds(trader)).toEqual(items);
    npcTurn(w, trader);
    expect(isSheltered(w, trader.id)).toBe(true);
    lieUpUntil(w, trader, topGoal(trader)!.until!);
    npcTurn(w, trader);
    expect(isSheltered(w, trader.id)).toBe(false);
    expect(itemIds(trader)).not.toEqual(items);
    expect(goalKinds(trader)).not.toContain('rearm');
  });

  it('comes out of a lie-up after a tow with no stale resupply and no stall', () => {
    const w = emptyWorld({ x: 30, y: 30 });
    const pad = sitePads(REGION.towns[0])[0];
    const trader = addVehicle(w, 'independent', 'hauler', ['mg', 'stockEngine'], pad);
    trader.brain = npcBrain('trader', pad, NPCS.trader.traits);
    for (const engine of mountedParts(trader, 'engine')) { engine.wear = 5; engine.hp = 0; }
    getResources(w, trader).money = 0;
    pushGoal(w, trader, createSiteActivity('resupply', REGION.towns[0].id, 'needsRepairs'));
    watchStalls(w);
    expect(NPCS.trader.cap * NPCS.trader.interval).toBeGreaterThan(NPC_BEHAVIOR.stallTurns);
    thinkNpc(w, trader);
    expect(goalKinds(trader)).toEqual(['rearm']);
    expect(w.events).toContainEqual(expect.objectContaining({ t: 'activity', reason: 'finishedService' }));
    npcTurn(w, trader);
    lieUpUntil(w, trader, topGoal(trader)!.until!);
    npcTurn(w, trader);
    expect(isSheltered(w, trader.id)).toBe(false);
    expect(goalKinds(trader)).not.toContain('resupply');
  });
});

describe('a defeated raider', () => {
  function retreating(): { w: World; v: Vehicle } {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'buggy', ['mg', 'stockEngine'], { x: 150, y: 150 });
    v.brain = npcBrain('buggy', v.pos, ['raider']);
    strip(v);
    return { w, v };
  }

  function strip(v: Vehicle): void {
    v.items = v.items.filter((it) => !(it.kind === 'part' && it.part.defId === 'mg'));
    v.defeat = { phase: 'retreat', turns: 3, unseen: 0, foes: [], gaveUp: true };
  }

  it('lies up still defeated when it reaches home, and refits only at the end', () => {
    const { w, v } = retreating();
    v.pos = { ...sitePads(npcHomeSite(TEST_MAP, v)!)[0] };
    npcTurn(w, v);
    expect(topGoal(v)).toMatchObject({ kind: 'rearm', until: w.turn + RAIDER_LIE_UP });
    expect(goalKinds(v)).not.toContain('retreat');
    expect(isDefeated(v)).toBe(true);
    const until = topGoal(v)!.until!;
    lieUpUntil(w, v, until);
    expect(isDefeated(v)).toBe(true);
    npcTurn(w, v);
    expect(isDefeated(v)).toBe(false);
    expect(fitToHunt(w, v)).toBe(true);
  });

  it('appears at home unrefitted, then lies up there', () => {
    const { w, v } = retreating();
    const items = itemIds(v);
    for (let turn = 0; turn < RULES.retreatTeleportTurns; turn++) advanceNpcKnockouts(w);
    expect(sitePads(npcHomeSite(TEST_MAP, v)!).some((pad) => dist(pad, v.pos) < 0.01)).toBe(true);
    expect(isDefeated(v)).toBe(true);
    expect(itemIds(v)).toEqual(items);
    npcTurn(w, v);
    expect(topGoal(v)?.kind).toBe('rearm');
    const at = { ...v.pos };
    for (let turn = 0; turn < RULES.retreatTeleportTurns * 2; turn++) advanceNpcKnockouts(w);
    expect(v.pos).toEqual(at);
    expect(itemIds(v)).toEqual(items);
  });

  it('walks from its home pad to its lie-up spot unseen without being pulled back to the pad', () => {
    const { w, v } = retreating();
    const pad = sitePads(npcHomeSite(TEST_MAP, v)!)[0];
    v.pos = { ...pad };
    v.defeat!.unseen = RULES.retreatTeleportTurns;
    thinkNpc(w, v);
    resolveNpcActivities(w);
    const spot = topGoal(v)!.destination!;
    expect(topGoal(v)?.kind).toBe('rearm');
    expect(dist(pad, spot)).toBeGreaterThan(NPC_BEHAVIOR.lieUp.reach + 1);
    for (let turn = 0; turn < 100 && !liesUp(v); turn++) {
      const before = { ...v.pos };
      advanceNpcKnockouts(w);
      expect(v.pos).toEqual(before);
      const left = dist(v.pos, spot);
      const step = Math.min(1, left);
      v.pos = { x: v.pos.x + ((spot.x - v.pos.x) / left) * step, y: v.pos.y + ((spot.y - v.pos.y) / left) * step };
      w.turn++;
      thinkNpc(w, v);
      resolveNpcActivities(w);
    }
    expect(liesUp(v)).toBe(true);
    expect(isDefeated(v)).toBe(true);
  });

  it('is not pulled back to its pad while it drives to its lie-up spot', () => {
    const { w, v } = retreating();
    for (let turn = 0; turn < RULES.retreatTeleportTurns; turn++) advanceNpcKnockouts(w);
    npcTurn(w, v);
    const destination = topGoal(v)!.destination!;
    v.pos = { x: (v.pos.x + destination.x) / 2 + 0.5, y: (v.pos.y + destination.y) / 2 + 0.5 };
    const at = { ...v.pos };
    for (let turn = 0; turn < RULES.retreatTeleportTurns * 2; turn++) advanceNpcKnockouts(w);
    expect(v.pos).toEqual(at);
  });

  it('mints at most one fresh loadout per camp refill time however often it is knocked out and stripped', () => {
    const { w, v } = retreating();
    v.pos = { ...sitePads(npcHomeSite(TEST_MAP, v)!)[0] };
    let minted = 0;
    let held = new Set(itemIds(v));
    for (let turn = 0; turn < RAIDER_LIE_UP * 2; turn++) {
      if (!isDefeated(v) && topGoal(v)?.kind !== 'rearm') strip(v);
      npcTurn(w, v);
      if (itemIds(v).some((id) => !held.has(id))) minted++;
      held = new Set(itemIds(v));
      if (goalKinds(v).includes('raid') || goalKinds(v).includes('patrol')) expect(fitToHunt(w, v)).toBe(true);
    }
    expect(minted).toBeGreaterThanOrEqual(1);
    expect(minted).toBeLessThanOrEqual(2);
  });
});
