import { describe, expect, it } from 'vitest';
import { TERRAIN } from '../data/terrain';
import { sightFactor } from './chassis-features';
import { mountedParts } from './grid';
import { MAX_PERISCOPE_SIGHT } from './utility';
import { addVehicle, emptyWorld } from './testkit';
import { autoOrders, fireWeapons } from './combat';
import { canVehicleSee, sightRadius } from './vision';

it('can see a rock spire itself without seeing through it', () => {
  const w = emptyWorld();
  const npc = addVehicle(w, 'independent', 'scout', [], { x: 13, y: 12 });
  w.obstacles = [...w.obstacles, { id: 'crag-0', pos: { x: 16, y: 12 }, r: 1.2, kind: 'landmark', look: 'crag', yaw: 0 }];
  expect(canVehicleSee(w, npc, { x: 16, y: 12 })).toBe(true);
  expect(canVehicleSee(w, npc, { x: 18, y: 12 })).toBe(false);
});

it('NPCs cannot target or fire through an occluding rock', () => {
  const w = emptyWorld({ x: 10, y: 10 });
  const npc = addVehicle(w, 'scrapjaw', 'buggy', ['mg'], { x: 14, y: 10 });
  w.obstacles = [...w.obstacles, { id: 'screen', pos: { x: 12, y: 10 }, r: 1, kind: 'rock' }];
  autoOrders(w, npc);
  expect(npc.weaponOrders).toEqual({});
  const weapon = npc.items.find((item) => item.kind === 'part' && item.part.defId === 'mg')!;
  if (weapon.kind !== 'part') throw new Error('Missing test weapon');
  npc.weaponOrders[weapon.part.id] = { targetId: w.player.vehicleId, aim: 'body' };
  fireWeapons(w);
  expect(w.events.filter((event) => event.t === 'shot')).toEqual([]);
});

describe('an NPC with a periscope', () => {
  const scoutWith = (loadout: string[], broken = false) => {
    const w = emptyWorld({ x: 400, y: 380 });
    const npc = addVehicle(w, 'independent', 'scout', loadout, { x: 10, y: 10 });
    if (broken) for (const part of mountedParts(npc, 'utility')) part.hp = 0;
    return { w, npc, reach: sightRadius(w, npc) };
  };

  it('sees a truck just inside its widened radius and not one just past it', () => {
    const { w, npc, reach } = scoutWith(['stockEngine', 'periscope']);
    expect(reach).toBeGreaterThan(sightRadius(w, addVehicle(w, 'independent', 'scout', ['stockEngine'], { x: 10, y: 30 })));
    expect(canVehicleSee(w, npc, { x: 10 + reach - 0.5, y: 10 })).toBe(true);
    expect(canVehicleSee(w, npc, { x: 10 + reach + 0.5, y: 10 })).toBe(false);
  });

  it('falls back to the base radius when the periscope is broken', () => {
    const { w, npc, reach } = scoutWith(['stockEngine', 'periscope'], true);
    expect(canVehicleSee(w, npc, { x: 10 + reach - 0.5, y: 10 })).toBe(true);
    expect(canVehicleSee(w, npc, { x: 10 + reach + 0.5, y: 10 })).toBe(false);
    expect(reach).toBeCloseTo(sightRadius(w, addVehicle(w, 'independent', 'scout', ['stockEngine'], { x: 10, y: 30 })));
  });

  it('never reads the periscope for a target past the widest possible radius', () => {
    const { npc, w } = scoutWith(['stockEngine', 'periscope']);
    expect(canVehicleSee(w, npc, { x: 10 + TERRAIN.vision.radius * sightFactor(npc.chassisId) * MAX_PERISCOPE_SIGHT + 1, y: 10 })).toBe(false);
  });
});
