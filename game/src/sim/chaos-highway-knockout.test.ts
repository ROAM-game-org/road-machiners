import { describe, expect, it } from 'vitest';
import { fireBlock, resolveDestroyed } from './combat';
import { playerVehicle } from './damage';
import { advanceNpcKnockouts, checkKnockout, gaveUp, isKnockedOut, knockOutNpc } from './defeat';
import { advanceChaosHighway, driveOn, hurtShare, planStretch } from './chaos-highway';
import { CHAOS_HIGHWAY } from '../data/modes';
import { vehicleStats } from './stats';
import { damagePart, maxHp } from './wear';
import { corePart, mountedParts } from './grid';
import { downedListNear, downedHere } from './locations';
import { topGoal } from './npc-activities';
import { getResources } from './resources';
import { canLootTruck, takeFromTruck } from './salvage';
import { chaosHighwayWorld, parkInYard } from './testkit';
import type { ChaosHighwayRun, Vehicle, WaveGroup, World } from './types';
import { endTurn } from './world';

const still = () => {};

function runOf(w: World): ChaosHighwayRun {
  if (!w.chaosHighway) throw new Error('No run');
  return w.chaosHighway;
}

function spawnGroup(w: World, i = 0): WaveGroup {
  runOf(w).groups[i].at = 0;
  advanceChaosHighway(w);
  const group = runOf(w).groups[i];
  if (!group.spawned) throw new Error(`Group ${i} did not spawn`);
  return group;
}

function trucksOf(w: World, g: WaveGroup): Vehicle[] {
  return w.vehicles.filter((v) => g.vehicles.includes(v.id));
}

function beside(w: World, v: Vehicle): void {
  const me = playerVehicle(w);
  v.pos = { x: me.pos.x + 4, y: me.pos.y };
  v.speed = 0;
}

function knockOut(w: World, v: Vehicle): void {
  corePart(v, 'cab').hp = 0;
  knockOutNpc(w, v);
}

function shakeNerve(v: Vehicle): void {
  const cab = corePart(v, 'cab');
  for (const part of mountedParts(v)) if (part !== cab) damagePart(part, part.hp * 0.6, 0);
}

function gunOf(w: World, v: Vehicle) {
  const gun = vehicleStats(w, v).weapons[0];
  if (!gun) throw new Error(`${v.id} has no gun`);
  return gun;
}

function wreck(w: World, v: Vehicle): void {
  w.events = [];
  getResources(w, v).health = 0;
  resolveDestroyed(w);
}

function nextLevel(w: World): World {
  parkInYard(w, runOf(w).window + 1);
  return driveOn(endTurn(w, still));
}

describe('a Chaos Highway truck past its nerve line', () => {
  it('lies down as a driver who gave up, with its cab whole, and counts beaten once', () => {
    const w = chaosHighwayWorld();
    const group = spawnGroup(w);
    const v = trucksOf(w, group).find((x) => vehicleStats(w, x).weapons.length > 0)!;
    const cab = corePart(v, 'cab');
    shakeNerve(v);
    expect(hurtShare(v)).toBeGreaterThanOrEqual(CHAOS_HIGHWAY.nerve);
    w.events = [];

    advanceChaosHighway(w);

    expect(cab.hp).toBe(maxHp(cab));
    expect(isKnockedOut(v)).toBe(true);
    expect(gaveUp(v)).toBe(true);
    expect(w.events).toContainEqual({ t: 'npcKnockout', vehicle: v.id, by: expect.any(String), gaveUp: true });
    expect(fireBlock(w, v, gunOf(w, v), playerVehicle(w))).toBe('gaveUp');
    advanceChaosHighway(w);
    expect(group.counted).toEqual([v.id]);
    expect(group.wrecked).toBe(1);
  });

  it('still reads as knocked out when its cab broke', () => {
    const w = chaosHighwayWorld();
    const v = trucksOf(w, spawnGroup(w)).find((x) => vehicleStats(w, x).weapons.length > 0)!;
    w.events = [];

    knockOut(w, v);

    expect(gaveUp(v)).toBe(false);
    expect(w.events).toContainEqual(expect.objectContaining({ t: 'npcKnockout', vehicle: v.id, gaveUp: false }));
    expect(fireBlock(w, v, gunOf(w, v), playerVehicle(w))).toBe('out');
  });
});

describe('a knocked-out Chaos Highway truck', () => {
  it('can be looted by nobody', () => {
    const w = chaosHighwayWorld();
    const v = trucksOf(w, spawnGroup(w))[0];
    beside(w, v);
    knockOut(w, v);

    expect(isKnockedOut(v)).toBe(true);
    expect(canLootTruck(w, playerVehicle(w), v)).toBe(false);
    expect(downedListNear(w)).toEqual([]);
    expect(downedHere(w)).toBeNull();
    const item = v.items[0];
    expect(() => takeFromTruck(w, v.id, item.id, { x: 0, y: 0, rot: 0 })).toThrow(/loot/);
  });

  it('counts once when knocked out and then shot to a wreck', () => {
    const w = chaosHighwayWorld();
    const group = spawnGroup(w);
    const v = trucksOf(w, group)[0];
    knockOut(w, v);
    advanceChaosHighway(w);
    expect(group.wrecked).toBe(1);
    expect(group.counted).toEqual([v.id]);

    wreck(w, v);
    expect(w.events).toContainEqual(expect.objectContaining({ t: 'destroyed', vehicle: v.id }));
    advanceChaosHighway(w);

    expect(group.wrecked).toBe(1);
  });

  it('counts a plain wreck once', () => {
    const w = chaosHighwayWorld();
    const group = spawnGroup(w);
    wreck(w, trucksOf(w, group)[0]);
    advanceChaosHighway(w);

    expect(group.wrecked).toBe(1);
  });

  it('is not hunted back into the fight', () => {
    const w = chaosHighwayWorld();
    const v = trucksOf(w, spawnGroup(w))[0];
    beside(w, v);
    knockOut(w, v);

    advanceChaosHighway(w);

    expect(topGoal(v)?.kind).not.toBe('fight');
  });

  it('does not hold the next group back, which comes once the hauler reaches its place', () => {
    let w = chaosHighwayWorld(4);
    w = nextLevel(w);
    const waves = [0, 1e6].map((at) => ({ at, template: 'buggy', size: 1, money: 10000, elites: 0 }));
    runOf(w).groups = planStretch(w.seed, runOf(w).window + 1, waves);
    const first = spawnGroup(w);
    for (const v of trucksOf(w, first)) {
      beside(w, v);
      knockOut(w, v);
    }
    advanceChaosHighway(w);
    expect(runOf(w).groups[1].spawned).toBe(false);

    runOf(w).groups[1].at = 0;
    advanceChaosHighway(w);

    expect(runOf(w).groups[1].spawned).toBe(true);
  });

  it('leaves the road when it wakes, and the run plays on', () => {
    let w = chaosHighwayWorld();
    const group = spawnGroup(w);
    const v = trucksOf(w, group)[0];
    knockOut(w, v);
    v.pos = { x: playerVehicle(w).pos.x + 200, y: playerVehicle(w).pos.y };
    advanceChaosHighway(w);

    advanceNpcKnockouts(w);
    expect(v.defeat?.phase).toBe('retreat');
    advanceChaosHighway(w);

    expect(w.vehicles.some((x) => x.id === v.id)).toBe(false);
    expect(w.removed.some((x) => x.id === v.id)).toBe(true);
    expect(w.states.some((s) => s.holder === v.id || s.other === v.id)).toBe(false);
    expect(group.wrecked).toBe(1);
    for (let t = 0; t < 50; t++) w = endTurn(w, still);
    expect(group.wrecked).toBe(1);
  });

  it('ends the run when the player is the one knocked out', () => {
    const w = chaosHighwayWorld();
    corePart(playerVehicle(w), 'cab').hp = 0;

    checkKnockout(w);

    expect(w.player.state).toBe('dead');
  });
});
