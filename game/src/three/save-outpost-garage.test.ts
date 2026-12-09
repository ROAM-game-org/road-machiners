import { describe, expect, it } from 'vitest';
import { haulerOf, playerVehicle } from '../sim/damage';
import { makePart, newId } from '../sim/factory';
import { mountedParts } from '../sim/grid';
import { installSpot, takeFromStorage } from '../sim/inventory';
import { outpostBuyChassis, outpostBuyPart, outpostSellPart } from '../sim/outposts';
import { advanceChaosHighway, outpostTrucks } from '../sim/chaos-highway';
import { knockOutNpc } from '../sim/defeat';
import { resolveDestroyed } from '../sim/combat';
import { corePart } from '../sim/grid';
import { getResources } from '../sim/resources';
import { chaosHighwayWorld } from '../sim/testkit';
import { armorSpot, standAllStill, fillCargo, parkedAtOutpost, stockOfKind } from '../sim/testkit';
import type { GridItem, World } from '../sim/types';
import { endTurn } from '../sim/world';
import { TEST_MAP } from '../test/map';
import { loadWorld, writeSave } from './save';
import { memoryBackend, SaveSlots } from './save-db';

function reload(world: World): World {
  const slots = new SaveSlots(memoryBackend(), new Map());
  writeSave(slots, 'auto', world, 'run-1', 1000);
  const loaded = loadWorld(slots, 'auto', TEST_MAP);
  if (!loaded) throw new Error('Nothing loaded');
  return loaded;
}

function expectSameAndNoAward(world: World): World {
  const loaded = reload(world);
  expect(loaded).toEqual({ ...standAllStill(world), events: [], removed: [] });
  const next = endTurn(loaded, () => {});
  expect(next.player.xp).toBe(world.player.xp);
  expect(next.events.some((e) => e.t === 'money' || e.t === 'practice' || e.t === 'outpostReached')).toBe(false);
  return loaded;
}

describe('a saved outpost garage', () => {
  it('keeps armor bought into storage across a load, and fits it from storage after', () => {
    const w = parkedAtOutpost(21);
    fillCargo(w);
    const armor = stockOfKind(w, 'armor');
    const bought = outpostBuyPart(w, armor.id);

    const loaded = expectSameAndNoAward(bought);

    expect(loaded.player.storage.map((p) => p.id)).toEqual([armor.id]);
    expect(loaded.chaosHighway!.outposts[1].stock.map((p) => p.id)).not.toContain(armor.id);
    const after = takeFromStorage(loaded, armor.id, armorSpot(loaded, armor));
    expect(mountedParts(playerVehicle(after), 'armor').map((p) => p.id)).toContain(armor.id);
    expect(playerVehicle(after).job).toBeNull();
  });

  it('keeps a part sold back to the outpost in its stock across a load', () => {
    const w = parkedAtOutpost(21);
    const armor = stockOfKind(w, 'armor');
    const sold = outpostSellPart(outpostBuyPart(w, armor.id), armor.id);

    const loaded = expectSameAndNoAward(sold);

    expect(loaded.player.storage).toEqual([]);
    expect(loaded.chaosHighway!.outposts[1].stock.map((p) => p.id)).toContain(armor.id);
  });

  it('keeps the swapped truck and the outpost offer less the sold truck across a load', () => {
    const w = parkedAtOutpost(21);
    const offer = outpostTrucks(w, w.chaosHighway!.outposts[1]);
    const swapped = outpostBuyChassis(w, offer[0]);

    const loaded = expectSameAndNoAward(swapped);

    expect(playerVehicle(loaded).chassisId).toBe(offer[0]);
    expect(outpostTrucks(loaded, loaded.chaosHighway!.outposts[1])).toEqual(offer.slice(1));
  });
});

describe('a saved hauler with a gun and a utility mounted', () => {
  it('keeps both mounted where they were across a load, and the load awards nothing', () => {
    const w = parkedAtOutpost(21);
    const hauler = haulerOf(w);
    for (const defId of ['mg', 'smokeMortar']) {
      const part = makePart(w, defId, 1);
      const probe: GridItem = { id: newId(w, 'i'), kind: 'part', part, x: 0, y: 0, rot: 0 };
      const spot = installSpot(hauler, probe)!;
      hauler.items.push({ ...probe, ...spot });
    }

    const loaded = reload(w);

    expect(haulerOf(loaded).items).toEqual(hauler.items);
    expect(mountedParts(haulerOf(loaded), 'weapon').map((p) => p.defId)).toContain('mg');
    expect(mountedParts(haulerOf(loaded), 'utility').map((p) => p.defId)).toContain('smokeMortar');
    expect(loaded.player.storage).toEqual(w.player.storage);
    expect(loaded.player.money).toBe(w.player.money);
    expect(loaded.player.xp).toBe(w.player.xp);
    expect(loaded.events).toEqual([]);
    expect(reload(loaded)).toEqual(loaded);
  });
});

describe('a saved run with a knocked-out truck on the road', () => {
  it('gives back the downed truck and counts it once when it is shot to a wreck after the load', () => {
    const w = chaosHighwayWorld(21);
    w.chaosHighway!.groups[0].at = 0;
    advanceChaosHighway(w);
    const group = w.chaosHighway!.groups[0];
    const v = w.vehicles.find((x) => x.id === group.vehicles[0])!;
    corePart(v, 'cab').hp = 0;
    knockOutNpc(w, v);
    advanceChaosHighway(w);
    w.events = [];

    const loaded = expectSameAndNoAward(w);

    const downed = loaded.vehicles.find((x) => x.id === v.id)!;
    expect(downed.defeat?.phase).toBe('out');
    getResources(loaded, downed).health = 0;
    resolveDestroyed(loaded);
    advanceChaosHighway(loaded);
    expect(loaded.chaosHighway!.groups[0].wrecked).toBe(1);
  });
});
