import { describe, expect, it } from 'vitest';
import { partDef } from '../data/parts';
import { PERK_NUMBERS } from '../data/skills';
import { STRIP } from '../data/salvage';
import { playerVehicle } from './damage';
import { makePart } from './factory';
import { goodsCount, mountedParts } from './grid';
import { addGoods, removeGoods, stowPart } from './inventory';
import { advanceJobs, benchTurns, patchTurns, startRepair, startStrip, startWeld, stripTurns, stripYield, weldTurns } from './jobs';
import { siteOf } from './market';
import { repairPlan } from './repair';
import { sitePads } from './sites';
import { driveOn } from './chaos-highway';
import { emptyWorld, parkedAtOutpost, practiceOf, startCombat, addVehicle } from './testkit';
import type { World } from './types';

function atTownGarage(): World {
  return emptyWorld(sitePads(siteOf('bowl'))[0]);
}

function armor(w: World) {
  return mountedParts(playerVehicle(w)).find((p) => partDef(p.defId).kind === 'armor')!;
}

function holds(w: World, partId: string): boolean {
  return playerVehicle(w).items.some((it) => it.kind === 'part' && it.part.id === partId);
}

describe('strip at a garage', () => {
  it('finishes at once in a town garage, with the same yield and no job event', () => {
    const w = atTownGarage();
    const me = playerVehicle(w);
    const spare = makePart(w, 'mg', 0);
    stowPart(w, me, spare);
    const held = goodsCount(me).parts ?? 0;
    const units = stripYield(me, spare);
    expect(stripTurns(w, me, spare.id)).toBe(0);

    const next = startStrip(w, spare.id);

    expect(playerVehicle(next).job).toBeNull();
    expect(holds(next, spare.id)).toBe(false);
    expect((goodsCount(playerVehicle(next)).parts ?? 0) - held).toBe(units);
    expect(next.events.some((e) => e.t === 'job')).toBe(false);
  });

  it('strips a mounted plate at once at a garage', () => {
    const w = atTownGarage();
    const plate = armor(w);
    const next = startStrip(w, plate.id);
    expect(playerVehicle(next).job).toBeNull();
    expect(holds(next, plate.id)).toBe(false);
  });

  it('still takes its turns off a garage', () => {
    const w = emptyWorld();
    const me = playerVehicle(w);
    const spare = makePart(w, 'mg', 0);
    stowPart(w, me, spare);
    expect(stripTurns(w, me, spare.id)).toBe(STRIP.turns);
    expect(playerVehicle(startStrip(w, spare.id)).job).toMatchObject({ kind: 'strip', total: STRIP.turns });
  });

  it('leaves the gate-shut outpost with nothing pending after a strip and Drive on', () => {
    const w = parkedAtOutpost();
    const me = playerVehicle(w);
    const spare = makePart(w, 'mg', 0);
    stowPart(w, me, spare);
    const stripped = startStrip(w, spare.id);
    expect(stripped.vehicles.every((v) => v.job === null)).toBe(true);
    expect(holds(stripped, spare.id)).toBe(false);
    const driven = driveOn(stripped);
    expect(driven.vehicles.every((v) => v.job === null)).toBe(true);
  });

  it('still refuses in combat, with a running job and without cargo room', () => {
    const w = atTownGarage();
    const me = playerVehicle(w);
    const spare = makePart(w, 'mg', 0);
    stowPart(w, me, spare);
    const foe = addVehicle(w, 'scrapjaw', 'buggy', ['mg'], { x: me.pos.x + 5, y: me.pos.y });
    startCombat(w, foe, me);
    expect(() => startStrip(w, spare.id)).toThrow('Refused: inCombat');
  });

  it('still refuses while another job runs', () => {
    const w = atTownGarage();
    const me = playerVehicle(w);
    const spare = makePart(w, 'mg', 0);
    stowPart(w, me, spare);
    me.job = { kind: 'search', stockId: 'x', turnsLeft: 2, total: 2 };
    expect(() => startStrip(w, spare.id)).toThrow('Refused: busy');
  });

  it('refuses a built-in part at a garage', () => {
    const w = atTownGarage();
    const core = playerVehicle(w).items.find((it) => it.kind === 'part' && partDef(it.part.defId).kind === 'core');
    expect(core?.kind).toBe('part');
    expect(() => startStrip(w, core?.kind === 'part' ? core.part.id : '')).toThrow();
  });
});

describe('weld at a garage', () => {
  function weldWorld(w: World): void {
    w.player.perks = ['welder'];
    const me = playerVehicle(w);
    removeGoods(me, 'scrap', goodsCount(me).scrap ?? 0);
    addGoods(w, me, 'scrap', PERK_NUMBERS.welder.scrap + 1);
  }

  it('stows the plate at once and spends the scrap', () => {
    const w = atTownGarage();
    weldWorld(w);
    expect(weldTurns(w, playerVehicle(w))).toBe(0);
    const next = startWeld(w);
    const me = playerVehicle(next);
    expect(me.job).toBeNull();
    expect(goodsCount(me).scrap).toBe(1);
    expect(me.items.some((it) => it.kind === 'part' && it.part.defId === PERK_NUMBERS.welder.part)).toBe(true);
  });

  it('keeps its turns off a garage', () => {
    const w = emptyWorld();
    weldWorld(w);
    expect(weldTurns(w, playerVehicle(w))).toBe(PERK_NUMBERS.welder.turns);
    expect(playerVehicle(startWeld(w)).job).toMatchObject({ kind: 'weld' });
  });
});

describe('patch at a garage', () => {
  function hurt(w: World) {
    const cage = armor(w);
    cage.hp = 1;
    addGoods(w, playerVehicle(w), 'parts', 20);
    return cage;
  }

  it('restores the same HP at once and practices the field turns of a timed patch', () => {
    const garage = atTownGarage();
    const field = emptyWorld();
    const cageG = hurt(garage);
    const cageF = hurt(field);
    const plan = repairPlan(garage, playerVehicle(garage), cageG.id);
    expect(patchTurns(garage, playerVehicle(garage), plan)).toBe(0);

    const instant = startRepair(garage, cageG.id);
    const timed = startRepair(field, cageF.id);
    for (let i = 0; i < plan.turns; i++) advanceJobs(timed);

    expect(playerVehicle(instant).job).toBeNull();
    expect(armor(instant).hp).toBe(armor(timed).hp);
    expect(goodsCount(playerVehicle(instant)).parts).toBe(goodsCount(playerVehicle(timed)).parts);
    expect(instant.events.some((e) => e.t === 'job')).toBe(false);
    expect(practiceOf(instant, 'fieldJob').map((e) => e.amount)).toEqual(practiceOf(timed, 'fieldJob').map((e) => e.amount));
  });

  it('keeps its turns off a garage', () => {
    const w = emptyWorld();
    const cage = hurt(w);
    const plan = repairPlan(w, playerVehicle(w), cage.id);
    expect(benchTurns(w, playerVehicle(w), plan.turns)).toBe(plan.turns);
    expect(playerVehicle(startRepair(w, cage.id)).job).toMatchObject({ kind: 'repair', total: plan.turns });
  });
});
