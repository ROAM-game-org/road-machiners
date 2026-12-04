import { afterEach, describe, expect, it } from 'vitest';
import { NPCS } from '../data/npcs';
import { partDef } from '../data/parts';
import { gunLayoutScore, gunLayoutScoreWith, gunSpanFacts, gunSpans, openArcShares } from './armor';
import { makeVehicle } from './factory';
import { gridOf, mountCellsOf, mountedItems, mountSpots } from './grid';
import { setLoadoutMemo } from './loadout-memo';
import { generateNpcLoadout } from './npc-loadout';
import { fallbackFaction } from './spawn';
import { emptyWorld } from './testkit';
import type { GridItem, Vehicle, World } from './types';

afterEach(() => setLoadoutMemo(true));

const TEMPLATES = Object.values(NPCS);
const SEED = 4242;

const BASE = emptyWorld();

function worldAt(seed: number): World {
  return { ...BASE, rngState: seed, nextId: BASE.nextId };
}

const cachedRuns = new Map<string, ReturnType<typeof run>>();

function run(template: (typeof TEMPLATES)[number], memo: boolean) {
  setLoadoutMemo(memo);
  const world = worldAt(SEED);
  const loadout = generateNpcLoadout(world, template);
  return { loadout, rngState: world.rngState, world };
}

function generated(template: (typeof TEMPLATES)[number], memo: boolean) {
  if (!memo) return run(template, false);
  setLoadoutMemo(true);
  const known = cachedRuns.get(template.id);
  if (known) return known;
  const fresh = run(template, true);
  cachedRuns.set(template.id, fresh);
  return fresh;
}

function truckOf(world: World, template: (typeof TEMPLATES)[number], loadout: ReturnType<typeof generateNpcLoadout>): Vehicle {
  return makeVehicle(world, { ...loadout, faction: fallbackFaction(template), brain: null, pos: { x: 50, y: 50 }, heading: 0 });
}

function gunItem(v: Vehicle): Extract<GridItem, { kind: 'part' }> | undefined {
  return v.items.find((it): it is Extract<GridItem, { kind: 'part' }> => it.kind === 'part' && partDef(it.part.defId).kind === 'weapon');
}

describe('NPC gear search with its layout caches', () => {
  it.each(TEMPLATES)('rolls the same $id loadout and random state with the caches off', (template) => {
    const cached = generated(template, true);
    const again = run(template, true);
    const plain = generated(template, false);
    expect(again.loadout).toEqual(cached.loadout);
    expect(plain.loadout).toEqual(cached.loadout);
    expect(plain.rngState).toBe(cached.rngState);
    expect(again.rngState).toBe(cached.rngState);
  });

  it.each(TEMPLATES)('gives the same gun facts on a $id truck with the caches off', (template) => {
    const { loadout, world } = generated(template, true);
    const v = truckOf(world, template, loadout);
    const guns = mountedItems(v, 'weapon');
    const cached = { shares: openArcShares(v), score: gunLayoutScore(v), spans: guns.map((g) => gunSpans(v, g)) };
    setLoadoutMemo(false);
    expect(openArcShares(v)).toEqual(cached.shares);
    expect(gunLayoutScore(v)).toBe(cached.score);
    expect(guns.map((g) => gunSpans(v, g))).toEqual(cached.spans);
  });

  it.each(TEMPLATES)('scores each free gun spot on a $id truck like the whole candidate truck', (template) => {
    const { loadout, world } = generated(template, true);
    const v = truckOf(world, template, loadout);
    const gun = gunItem(v);
    if (!gun) return;
    const others = { ...v, items: v.items.filter((it) => it.id !== gun.id) };
    const spots = mountSpots(gridOf(others), others.items, gun, mountCellsOf(gun.part.defId)).filter((s) => s.rot < 4);
    const cached = spots.map((spot) => gunLayoutScoreWith(others, { ...gun, ...spot }));
    setLoadoutMemo(false);
    const whole = spots.map((spot) => gunLayoutScore({ ...others, items: [...others.items, { ...gun, ...spot }] }));
    expect(cached).toEqual(whole);
  });

  it('hands out gun facts that nobody can change', () => {
    const template = NPCS.gunwagon;
    const { loadout, world } = generated(template, true);
    const v = truckOf(world, template, loadout);
    const gun = gunItem(v);
    if (!gun) throw new Error('A gunwagon carries a gun');
    const facts = gunSpanFacts(v, gun);
    expect(() => (facts.spans as { from: number; to: number }[]).push({ from: 0, to: 1 })).toThrow();
    expect(() => { (facts as { share: number }).share = 0; }).toThrow();
    expect(gunSpans(v, gun)).toEqual(facts.spans);
    const copy = gunSpans(v, gun);
    copy.push({ from: 0, to: 1 });
    expect(gunSpanFacts(v, gun).spans).toEqual(facts.spans);
  });
});
