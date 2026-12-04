import { describe, expect, it } from 'vitest';
import { ECONOMY, GOODS } from '../data/goods';
import { partDef } from '../data/parts';
import { REGION } from '../data/region';
import OLD_SPOTS_FILE from '../data/old-spots.json';
import { DIRECTIONS } from '../data/directions';
import { OLD_PLACE_TYPES, OLD_TABLES, SALVAGE, type LootTable } from '../data/salvage';
import { BOATS, TERRAIN } from '../data/terrain';
import { START_KITS } from '../data/start';
import { TEST_MAP } from '../test/map';
import { clearOfSites, mapObstacles, propReach } from './mapgen';
import { navLayer } from './nav/layer';
import { makeOldSpotPicks, MAX_RADIUS, meanLootValue, oldPlaces, salvagePlace, oldSpotOf, oldSpotPicks, oldStockId, offRoad, placeSpot, reachable } from './salvage';
import { isLootSpot, spotTable, territoryAt } from './territory';
import type { PropKind } from './terrain';
import type { Obstacle, SalvageStock } from './types';
import { partValue } from './wear';
import { defaultSetup } from './settings';
import { newWorld } from './world';
import { polylineDist, type Vec } from './vec';
import { icarusAtlas } from './atlas';

const baked = mapObstacles(TEST_MAP);
const layer = navLayer(TEST_MAP.terrain, baked, MAX_RADIUS);

function openGround(): Vec {
  for (let y = 50; y < TEST_MAP.terrain.size - 50; y += 5)
    for (let x = 50; x < TEST_MAP.terrain.size - 50; x += 5) {
      const pos = { x, y };
      if (territoryAt(pos) === null && clearOfSites(icarusAtlas(), pos, 30) && offRoad(landmark('ruin', pos, 0)) && reachable(layer, landmark('ruin', pos, 0), REGION.navigation.reachClimb) && baked.every((o) => Math.hypot(o.pos.x - x, o.pos.y - y) > 20)) return pos;
    }
  throw new Error('No open ground on the map');
}

function landmark(look: Exclude<PropKind, 'rock'>, pos: Vec, k: number): Obstacle {
  return { id: `${look}-${90000 + k}`, pos, r: 1, kind: 'landmark', look, yaw: 0 };
}

const at = (o: Vec, dx: number, dy: number): Vec => ({ x: o.x + dx, y: o.y + dy });

describe('roadside props', () => {
  const roadside: readonly string[] = ['roadSign', 'routeSign', 'barrel', 'drums'];

  it('make no old place and no direction cue', () => {
    const looks = oldPlaces(baked).flatMap((p) => p.props.map((o) => (o.kind === 'landmark' ? o.look : o.kind)));

    expect(looks.filter((look) => roadside.includes(look))).toEqual([]);
    expect(DIRECTIONS.cueLooks.filter((look) => roadside.includes(look))).toEqual([]);
    expect(baked.some((o) => o.kind === 'landmark' && o.look === 'roadSign')).toBe(true);
  });
});

describe('old-world places', () => {
  it('types places by what stands in them, and keeps hulks apart from buildings', () => {
    const o = openGround();
    const farm = at(o, -120, 0);
    const hamlet = at(o, -60, 0);
    const props = [
      landmark('silo', farm, 1),
      landmark('ruin', at(farm, 6, 0), 2),
      landmark('ruin', hamlet, 3),
      landmark('ruin', at(hamlet, 5, 0), 4),
      landmark('house', at(hamlet, 0, 5), 5),
      landmark('house', o, 6),
      landmark('tank', at(o, 4, 0), 7),
      landmark('tank', at(o, 8, 0), 8),
      landmark('tank', at(o, 12, 0), 9),
    ].filter((p) => territoryAt(p.pos) === null && clearOfSites(icarusAtlas(), p.pos, p.r));
    expect(props).toHaveLength(9);
    const places = oldPlaces(props).map((p) => ({ type: p.type, ids: p.props.map((q) => q.id).sort() }));
    expect(places).toEqual([
      { type: 'homestead', ids: ['ruin-90002', 'silo-90001'] },
      { type: 'hamlet', ids: ['house-90005', 'ruin-90003', 'ruin-90004'] },
      { type: 'lookout', ids: ['house-90006'] },
      { type: 'hulks', ids: ['tank-90007', 'tank-90008', 'tank-90009'] },
    ]);
  });

  it('makes one boats place of a linked group of boats, apart from tanks', () => {
    const o = openGround();
    const props = [landmark('fishingBoat', o, 1), landmark('skiff', at(o, 6, 0), 2), landmark('riverBarge', at(o, 12, 0), 3), landmark('tank', at(o, 0, 30), 4)];
    expect(props.every((p) => territoryAt(p.pos) === null && clearOfSites(icarusAtlas(), p.pos, p.r))).toBe(true);
    const places = oldPlaces(props).map((p) => ({ type: p.type, ids: p.props.map((q) => q.id).sort() }));
    expect(places).toEqual([
      { type: 'hulks', ids: ['tank-90004'] },
      { type: 'boats', ids: ['fishingBoat-90001', 'riverBarge-90003', 'skiff-90002'] },
    ]);
  });

  it('reads a boat spot id back as a boats place, and prompts Search the wreck', () => {
    for (const look of ['fishingBoat', 'riverBarge', 'skiff'] as const) {
      const id = `${look}-1234`;
      expect(oldSpotOf({ id: `old-boats-${id}` })).toEqual({ type: 'boats', propId: id });
    }
    const pick = oldSpotPicks(TEST_MAP).find((p) => p.type === 'boats')!;
    const stock = { id: oldStockId(pick), pos: pick.pos } as SalvageStock;
    expect(salvagePlace(stock)).toBe('wreck');
  });

  it('stocks boats about as richly as tank hulks, with the same Ship Metal chance', () => {
    expect(Math.abs(meanLootValue(OLD_TABLES.boats) / meanLootValue(OLD_TABLES.hulks) - 1)).toBeLessThanOrEqual(0.1);
    expect(OLD_TABLES.boats.relicChance).toBe(OLD_TABLES.hulks.relicChance);
  });

  it('skips a building ringed by rocks, so a place with only it gets no spot', () => {
    const o = openGround();
    const house = landmark('house', o, 1);
    const rocks: Obstacle[] = Array.from({ length: 16 }, (_, k) => {
      const a = (k / 16) * 2 * Math.PI;
      return { id: `rock${900000 + k}`, pos: at(o, Math.cos(a) * 6, Math.sin(a) * 6), r: 1.2, kind: 'rock' };
    });
    const open = navLayer(TEST_MAP.terrain, [...baked, house], MAX_RADIUS);
    const ringed = navLayer(TEST_MAP.terrain, [...baked, house, ...rocks], MAX_RADIUS);
    expect(reachable(open, house, REGION.navigation.reachClimb)).toBe(true);
    expect(reachable(ringed, house, REGION.navigation.reachClimb)).toBe(false);
    const [lookout] = oldPlaces([house]);
    expect(placeSpot(TEST_MAP, ringed, lookout)).toBeNull();
    expect(placeSpot(TEST_MAP, open, lookout)?.id).toBe(house.id);
  });

  it('never picks a gas station at a road bend', () => {
    const stations = baked.filter((o) => o.kind === 'landmark' && o.look === 'gasStation');
    expect(stations.length).toBeGreaterThan(0);
    for (const s of stations) expect(offRoad(s), s.id).toBe(false);
    expect(oldSpotPicks(TEST_MAP).some((p) => p.propId.startsWith('gasStation-'))).toBe(false);
  });
});

describe('old-world loot spot picks on the committed map', () => {
  const picks = oldSpotPicks(TEST_MAP);

  it('commits the picks the map makes, the same on every read', () => {
    const made = makeOldSpotPicks(TEST_MAP);
    expect(picks, 'old-spots.json is stale. Run npm run old-spots.').toEqual(made);
    expect(makeOldSpotPicks({ ...TEST_MAP, props: TEST_MAP.props.map((p) => ({ ...p, pos: { ...p.pos } })) })).toEqual(made);
    expect(() => oldSpotPicks({ hash: 'another-map', terrain: TEST_MAP.terrain })).toThrow(/npm run old-spots/);
  });

  it('keeps every pick off the roads, outside territories and sites, and reachable', () => {
    const byId = new Map(baked.map((o) => [o.id, o]));
    for (const p of picks) {
      const o = byId.get(p.propId)!;
      expect(o, p.propId).toBeDefined();
      expect(offRoad(o), p.propId).toBe(true);
      expect(territoryAt(o.pos), p.propId).toBeNull();
      expect(clearOfSites(icarusAtlas(), o.pos, o.r), p.propId).toBe(true);
      expect(reachable(layer, o, REGION.navigation.reachClimb), p.propId).toBe(true);
      expect(p.reach).toBe(propReach(o));
    }
  });

  it('is sparse: most types hold a spot and no type holds one in every place', () => {
    const places = oldPlaces(baked);
    const picked = new Set(picks.map((p) => p.propId));
    const counts = OLD_PLACE_TYPES.map((type) => {
      const ofType = places.filter((p) => p.type === type);
      const withSpot = ofType.filter((p) => p.props.some((o) => picked.has(o.id))).length;
      return { type, places: ofType.length, withSpot };
    });
    expect(picks.length).toBeGreaterThanOrEqual(14);
    expect(picks.length).toBeLessThanOrEqual(26);
    expect(counts.filter((c) => c.withSpot > 0).length).toBeGreaterThanOrEqual(3);
    for (const c of counts) expect(c.withSpot, c.type).toBeLessThan(c.places);
  });

  it('holds boat groups of every kind, on open ground clear of roads and earlier props', () => {
    const boats = baked.filter((o) => o.kind === 'landmark' && ['fishingBoat', 'riverBarge', 'skiff'].includes(o.look));
    expect(boats.length).toBeGreaterThanOrEqual(BOATS.boatBand[0]);
    expect(boats.length).toBeLessThanOrEqual(BOATS.boatBand[1]);
    for (const b of boats) {
      expect(territoryAt(b.pos), b.id).toBeNull();
      expect(clearOfSites(icarusAtlas(), b.pos, b.r), b.id).toBe(true);
    }
    expect(new Set(boats.map((b) => b.kind === 'landmark' && b.look)).size).toBeGreaterThanOrEqual(2);
  });

  it('keeps every river boat out of the middle lane of the dry river', () => {
    const river = TERRAIN.features.dryRiver;
    const boats = baked.filter((o) => o.kind === 'landmark' && ['fishingBoat', 'riverBarge', 'skiff'].includes(o.look));
    const onFloor = boats.filter((b) => polylineDist(b.pos, river.path) <= river.width);
    expect(onFloor.length).toBeGreaterThan(0);
    for (const b of onFloor) expect(polylineDist(b.pos, river.path) - b.r, b.id).toBeGreaterThanOrEqual(BOATS.passLane / 2);
  });

  it('puts a loot spot on some boat places and not on others', () => {
    const boatPlaces = oldPlaces(baked).filter((p) => p.type === 'boats');
    expect(picks.some((p) => p.type === 'boats')).toBe(true);
    expect(picks.filter((p) => p.type === 'boats').length).toBeLessThan(boatPlaces.length);
  });

  it('keeps every spot the map held before the pick chances were raised', () => {
    const before = ['homestead-ruin-4127', 'homestead-waterTower-4145', 'homestead-house-4219', 'hamlet-house-4251', 'hamlet-house-4286', 'hamlet-house-4325', 'hulks-tank-4954', 'hulks-tank-4964', 'hulks-tank-4978', 'hulks-tank-5019', 'boats-skiff-25950', 'boats-fishingBoat-25954', 'wreckage-shipCache-22598', 'wreckage-shipCache-22603'];
    const now = new Set(OLD_SPOTS_FILE.picks.map((p) => `${p.type}-${p.propId}`));
    for (const id of before) expect(now.has(id), id).toBe(true);
  });

  it('names the place type in the stock id', () => {
    for (const p of picks) expect(oldSpotOf({ id: oldStockId(p) })).toEqual({ type: p.type, propId: p.propId });
    expect(oldSpotOf({ id: 'ruin-12' })).toBeNull();
    expect(() => oldSpotOf({ id: 'old-castle-ruin-12' })).toThrow(/old place type/);
  });
});

describe('old-world loot spot economy', () => {
  const SEEDS = 30;
  const stockValue = (stock: SalvageStock): number =>
    [stock, stock.hidden].reduce(
      (total, l) =>
        total +
        Object.entries(l.goods).reduce((sum, [id, n]) => sum + n * GOODS[id].value, 0) +
        l.parts.reduce((sum, p) => sum + partValue(p), 0) +
        (l.fuel ?? 0) * ECONOMY.supplyPrice.fuel +
        (l.supplies ?? 0) * ECONOMY.supplyPrice.supplies,
      0,
    );
  const worlds = Array.from({ length: SEEDS }, (_, k) => newWorld(k + 1, START_KITS.standard, TEST_MAP, defaultSetup('roaming'), false));
  const isRare = (stock: SalvageStock) => stock.hidden.parts.some((p) => OLD_TABLES[oldSpotOf(stock)!.type].rare?.parts.includes(p.defId) === true);
  const olds = worlds.flatMap((w) => w.salvage.filter((s) => oldSpotOf(s)));
  const others = worlds.flatMap((w) => w.salvage.filter((s) => !oldSpotOf(s)));

  it('starts with at most 15% of the value of the other salvage', () => {
    const oldValue = olds.reduce((sum, s) => sum + stockValue(s), 0) / SEEDS;
    const otherValue = others.reduce((sum, s) => sum + stockValue(s), 0) / SEEDS;
    expect(oldValue).toBeLessThanOrEqual(0.15 * otherValue);
  });

  it('refills by at most 35% of what territory spots refill, at the faster off-road share', () => {
    const daily = (table: LootTable, share: number): number => share * (midValue(table) + table.sparePartChance * meanSpareValue(table));
    const oldDaily = oldSpotPicks(TEST_MAP).reduce((sum, p) => sum + daily(OLD_TABLES[p.type], SALVAGE.offRoadRestockShare), 0);
    const w = worlds[0];
    const otherDaily = [...w.obstacles.filter(isLootSpot).map(spotTable)].reduce((sum, t) => sum + daily(t, SALVAGE.restockShare), 0);
    expect(oldDaily).toBeLessThanOrEqual(0.35 * otherDaily);
  });

  it('holds a rare car part now and then, not often', () => {
    const rare = olds.filter(isRare).length;
    expect(rare / SEEDS).toBeGreaterThanOrEqual(0.1);
    expect(rare / SEEDS).toBeLessThanOrEqual(1);
    expect(rare / olds.length).toBeGreaterThanOrEqual(0.005);
    expect(rare / olds.length).toBeLessThanOrEqual(0.05);
  });
});

function midValue(table: LootTable): number {
  const mid = ([lo, hi]: [number, number]) => (lo + hi) / 2;
  const goods = Object.entries(table.goods).reduce((sum, [id, range]) => sum + mid(range) * GOODS[id].value, 0);
  return goods + mid(table.parts) * GOODS.parts.value + mid(table.fuel) * ECONOMY.supplyPrice.fuel + mid(table.supplies) * ECONOMY.supplyPrice.supplies;
}

function meanSpareValue(table: LootTable): number {
  const mean = (ids: string[]) => ids.reduce((sum, id) => sum + partDef(id).value, 0) / ids.length;
  return table.rare ? (1 - table.rare.share) * mean(table.spareParts) + table.rare.share * mean(table.rare.parts) : mean(table.spareParts);
}
