import { roadClassHalf } from "../../data/roads";
import { describe, expect, it } from 'vitest';
import { PHYSICS } from '../../data/physics';
import { BROKEN_WING, BROKEN_WING_POINT, REGION } from '../../data/region';
import { START_KITS } from '../../data/start';
import { TERRAIN_TYPES } from '../../data/terrain';
import { deckById } from '../bridge';
import { boxDistance, mapObstacles, propBoxes, propPose, RAMP_MODELS, rampSpan } from '../mapgen';
import { reachesFrom, route } from '../path';
import type { Obstacle } from '../types';
import type { BakedMap } from '../terrain';
import { dist, type Vec } from '../vec';
import { stampOverlay } from './astar';
import { ensureCell } from './cells';
import { buildCellsAround, CELL, CLEARANCE, climbTaste, cutTaste, bakeRouteSummary, droppableNavBytes, dropTerrainNav, dynamicBlockers, isRetired, makeTaste, navBytes, navLayer, NO_CLIMB, nightTaste, trimNav, type NightZone, tasteAt, tasted, tastedAlong, tastedCoarse, tasteKey, tasteOf, terrainNav, tileIndex, withRoutes } from './layer';
import { editableTerrain, emptyWorld, flatTerrain, npcBrain } from '../testkit';
import { newWorld } from '../world';
import { TEST_MAP } from '../../test/map';
import { budget } from '../../test/budget';
import { defaultSetup } from '../settings';

const { scale, strength } = REGION.navigation.taste;

const SMALL_SIDE = 128;

function tilesWhere(size: number, differs: (x: number, y: number) => boolean): number[] {
  const out: number[] = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (differs(x, y)) out.push(y * size + x);
  return out;
}

const OWNED_ELSEWHERE = new Set(['statics', 'decks', 'cells']);

function typedBytes(roots: object[]): number {
  const seen = new Set<object>();
  let bytes = 0;
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return;
    seen.add(value);
    if (ArrayBuffer.isView(value)) {
      bytes += value.byteLength;
      return;
    }
    if (value instanceof Map) return value.forEach((v) => visit(v));
    for (const [key, v] of Object.entries(value)) if (!OWNED_ELSEWHERE.has(key)) visit(v);
  };
  roots.forEach(visit);
  return bytes;
}

const ROOF_EDGE = 1e-9;

describe('climb taste', () => {
  let shared: ReturnType<typeof terrainNav> | null = null;
  function sloped() {
    shared ??= slopedBuild();
    return shared;
  }
  function slopedBuild() {
    const w = emptyWorld();
    const t = editableTerrain(w);
    const n = t.size + 1;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) t.heights[j * n + i] = Math.max(0, i - 50) * 0.4;
    return terrainNav(t);
  }

  it('stores the steepness of each tile', () => {
    const nav = sloped();
    expect(nav.steep[tileIndex(nav.size, 10, 10)]).toBe(0);
    expect(nav.steep[tileIndex(nav.size, 60, 10)]).toBeCloseTo(0.4, 3);
  });

  it('multiplies cost only on tiles climbed steeper than the limit', () => {
    const nav = sloped();
    const taste = climbTaste(null, nav, 0.3)!;
    expect(tastedAlong(taste, 1, 10, 10, 1, 0)).toBe(1);
    expect(tastedAlong(taste, 1, 60, 10, 1, 0)).toBe(REGION.navigation.overClimbCost);
    expect(tastedAlong(climbTaste(null, nav, 0.45), 1, 60, 10, 1, 0)).toBe(1);
  });

  it('charges a step only by the grade it climbs along its direction', () => {
    const nav = sloped();
    const over = REGION.navigation.overClimbCost;
    const taste = climbTaste(null, nav, 0.3)!;
    expect(tastedAlong(taste, 1, 60, 10, 1, 0)).toBe(over);
    expect(tastedAlong(taste, 1, 60, 10, -1, 0)).toBe(1);
    expect(tastedAlong(taste, 1, 60, 10, 0, 1)).toBe(1);
    expect(tastedAlong(taste, 1, 60, 10, 1, 1)).toBe(1);
    expect(tastedAlong(climbTaste(null, nav, 0.25)!, 1, 60, 10, 1, 1)).toBe(over);
    expect(tastedAlong(taste, 1, 60, 10, 0, 0)).toBe(1);
    expect(tastedAlong(taste, 1, 10, 10, 1, 0)).toBe(1);
  });

  it('charges coarse steps by direction and leaves a plain taste alone', () => {
    const nav = sloped();
    const taste = climbTaste(null, nav, 0.3)!;
    const block = Math.ceil(nav.size / 4) * 15 + 15;
    expect(tastedCoarse(taste, 1, 60, 60, block, block, 4, 0)).toBeGreaterThan(1);
    expect(tastedCoarse(taste, 1, 60, 60, block, block, -4, 0)).toBe(1);
    expect(tastedCoarse(taste, 1, 60, 60, block, block, 0, 4)).toBe(1);
    expect(tastedAlong(null, 3, 60, 10, 1, 0)).toBe(3);
  });

  it('leaves a truck that climbs every walkable slope with its taste untouched', () => {
    const nav = sloped();
    const taste = makeTaste(3, nav.size);
    expect(climbTaste(taste, nav, 0.6)).toBe(taste);
    expect(climbTaste(null, nav, 0.6)).toBeNull();
  });

  it('keys the route cache by the limit', () => {
    const nav = sloped();
    expect(tasteKey(climbTaste(null, nav, 0.3))).not.toBe(tasteKey(climbTaste(null, nav, 0.35)));
  });
});

describe('route taste', () => {
  it('multiplies cost by 1 - strength / 2 to 1 + strength / 2 everywhere on the map', () => {
    const t = makeTaste(7, 600);
    for (let y = 0; y <= 600; y += 3.7)
      for (let x = 0; x <= 600; x += 3.7) {
        const v = tasteAt(t, x, y);
        expect(v).toBeGreaterThanOrEqual(1 - strength / 2);
        expect(v).toBeLessThanOrEqual(1 + strength / 2);
      }
  });

  it('changes smoothly, so neighbouring tiles cost nearly the same', () => {
    const t = makeTaste(7, 600);
    let biggest = 0;
    for (let x = 0; x < 600; x += 0.5) biggest = Math.max(biggest, Math.abs(tasteAt(t, x + 0.5, 123) - tasteAt(t, x, 123)));
    expect(biggest).toBeLessThanOrEqual((1.5 * strength * 0.5) / scale);
  });

  it('differs between drivers and stays the same for one driver', () => {
    const w = emptyWorld();
    const brain = npcBrain('trader', { x: 0, y: 0 }, ['trader']);
    const a = tasteOf(w, { id: 'v12', brain })!;
    const b = tasteOf(w, { id: 'v13', brain })!;
    expect(tasteOf(w, { id: 'v12', brain })!.values).toEqual(a.values);
    expect(b.values).not.toEqual(a.values);
  });

  it('gives the player and brainless vehicles no taste', () => {
    expect(tasteOf(emptyWorld(), { id: 'v1', brain: null })).toBeNull();
  });
});

describe('cut taste', () => {
  const nav = () => {
    const w = emptyWorld();
    const t = editableTerrain(w);
    for (let i = 0; i < t.types.length; i++) t.types[i] = i % t.size < 100 ? 'road' : 'hardpan';
    return terrainNav(t);
  };

  it('keeps open ground between the road cost and the plain open cost, never under a road tile', () => {
    const { offRoadCost, shortcutCost } = REGION.navigation;
    const openSpeeds = Object.values(TERRAIN_TYPES).filter((type) => type.id !== 'road').map((type) => type.speed);
    expect(shortcutCost).toBeGreaterThanOrEqual(Math.max(...openSpeeds));
    expect(shortcutCost).toBeLessThan(offRoadCost);
  });

  it('prices open tiles at the shortcut share of the plain price and leaves road tiles alone', () => {
    const n = nav();
    const plain = makeTaste(3, n.size);
    const cut = cutTaste(plain, n);
    const open = tasted(cut, 10, 150.5, 20.5) / tasted(plain, 10, 150.5, 20.5);
    expect(open).toBeCloseTo(REGION.navigation.shortcutCost / REGION.navigation.offRoadCost, 6);
    expect(tasted(cut, 10, 50.5, 20.5)).toBe(tasted(plain, 10, 50.5, 20.5));
  });

  it('prices every tile as the old whole-map cut mask did', () => {
    const t = flatTerrain(SMALL_SIDE);
    t.types.forEach((_, i) => (t.types[i] = i % 7 < 3 ? 'road' : 'hardpan'));
    const n = terrainNav(t);
    const plain = makeTaste(3, n.size);
    const cut = cutTaste(plain, n);
    const mask = oldCutMask(n);
    expect(tilesWhere(n.size, (x, y) => tasted(cut, 10, x + 0.5, y + 0.5) !== 10 * tasteAt(plain, x + 0.5, y + 0.5) * mask[y * n.size + x])).toEqual([]);
  });

  it('reads the open tiles in place and keeps cut routes apart in the cache', () => {
    const n = nav();
    const plain = makeTaste(3, n.size);
    expect(cutTaste(plain, n).cut).toBe(cutTaste(plain, n).cut);
    expect(tasteKey(cutTaste(plain, n))).not.toBe(tasteKey(plain));
  });
});

function oldCutMask(nav: ReturnType<typeof terrainNav>): Float32Array {
  const open = REGION.navigation.shortcutCost / REGION.navigation.offRoadCost;
  const mask = new Float32Array(nav.size * nav.size);
  for (let i = 0; i < mask.length; i++) mask[i] = nav.openTile[i] === 1 ? open : 1;
  return mask;
}

function oldNightMask(nav: ReturnType<typeof terrainNav>, zone: NightZone): Float32Array {
  const mask = new Float32Array(nav.size * nav.size).fill(1);
  const lo = (v: number) => Math.max(0, Math.floor(v - zone.reach));
  const hi = (v: number) => Math.min(nav.size - 1, Math.ceil(v + zone.reach));
  for (let y = lo(zone.center.y); y <= hi(zone.center.y); y++) for (let x = lo(zone.center.x); x <= hi(zone.center.x); x++) if (zone.inside(x + 0.5, y + 0.5)) mask[y * nav.size + x] = zone.cost;
  return mask;
}

describe('night taste', () => {
  const zoneAt = (center: Vec, reach: number): NightZone => ({ center, reach, cost: 1.7, inside: (x, y) => Math.hypot(x - center.x, y - center.y) < reach });

  it('prices every tile as the old whole-map night mask did, also for a zone over the map edge', () => {
    const nav = terrainNav(flatTerrain(SMALL_SIDE));
    const plain = makeTaste(5, nav.size);
    for (const zone of [zoneAt({ x: 60.3, y: 41.7 }, 12.5), zoneAt({ x: 3, y: nav.size - 2 }, 9)]) {
      const night = nightTaste(plain, nav, zone);
      const mask = oldNightMask(nav, zone);
      expect(tilesWhere(nav.size, (x, y) => tasted(night, 1, x + 0.5, y + 0.5) !== tasteAt(plain, x + 0.5, y + 0.5) * mask[y * nav.size + x])).toEqual([]);
    }
  });

  it('holds a box the size of the zone, not the map', () => {
    const nav = terrainNav(flatTerrain(SMALL_SIDE));
    const night = nightTaste(makeTaste(5, nav.size), nav, zoneAt({ x: 60, y: 40 }, 5));
    expect(night.night!.values.length).toBeLessThan(13 * 13);
  });
});

describe('prop footprints', () => {
  const S = PHYSICS.metersPerTile;
  const radius = 0.2;
  const cellAt = (n: number, p: Vec) => Math.floor(p.y / CELL) * n + Math.floor(p.x / CELL);
  const center = (p: Vec) => ({ x: (Math.floor(p.x / CELL) + 0.5) * CELL, y: (Math.floor(p.y / CELL) + 0.5) * CELL });

  const ruin: Obstacle = { id: 'ruin-0', pos: { x: 40.2, y: 40.3 }, r: 2.4, kind: 'landmark', look: 'ruin', yaw: 0 };
  const courtyard = center({ x: 40.2 + (-1.8 * 2) / S, y: 40.3 - (0.75 * 2) / S });
  const westWall = center({ x: 40.2 + (-4 * 2) / S, y: 40.3 });

  it('stamps a ruin by its walls, so its courtyard stays open where a circle would close it', () => {
    const w = emptyWorld();
    w.obstacles = [ruin];
    const layer = navLayer(w.terrain, w.obstacles, radius);

    expect(dist(courtyard, ruin.pos)).toBeLessThan(ruin.r);
    expect(layer.blocked.at(cellAt(layer.n, courtyard))).toBe(0);
    expect(layer.blocked.at(cellAt(layer.n, westWall))).toBe(1);
  });

  it('stamps a road or kill wreck by its boxes too', () => {
    const w = emptyWorld();
    w.obstacles = [{ id: 'wreck9', pos: { x: 40.2, y: 40.3 }, r: 1.2, kind: 'wreck' }];
    const layer = navLayer(w.terrain, w.obstacles, radius);
    const overlay = stampOverlay(layer, dynamicBlockers(w.obstacles, w.terrain, []), radius);
    const boxes = propBoxes(w.obstacles[0]);
    const near = (p: Vec) => boxes.some((b) => boxDistance(b, p) < radius + CLEARANCE);

    let stamped = 0;
    const wrong: number[] = [];
    for (let c = 0; c < layer.n * layer.n; c++) {
      const p = { x: ((c % layer.n) + 0.5) * CELL, y: (Math.floor(c / layer.n) + 0.5) * CELL };
      const isNear = near(p);
      if ((overlay.stamp.at(c) === overlay.gen) !== isNear) wrong.push(c);
      if (isNear) stamped++;
    }
    expect(wrong).toEqual([]);
    expect(stamped).toBeGreaterThan(0);
  });

  it('leaves the Broken Wing road under the hoop and along the deck open, and blocks the hoop feet and the deck rails', () => {
    const w = newWorld(1337, START_KITS.standard, TEST_MAP, defaultSetup('roaming'));
    const layer = navLayer(w.terrain, w.obstacles, radius);
    const hoop = w.obstacles.find((o) => o.kind === 'landmark' && o.look === 'shipWing');
    if (hoop === undefined) throw new Error('The baked map has no hoop');
    const roof = propBoxes(hoop).filter((b) => b.z0 >= PHYSICS.truckClearance);
    const open = roadClassHalf("road") - radius - CLEARANCE;
    for (const along of [-1, 0, 1]) {
      for (const across of [-open, 0, open]) {
        const spot = center(BROKEN_WING_POINT(BROKEN_WING.hoopAt + along, across));
        expect(roof.some((b) => boxDistance(b, spot) < ROOF_EDGE)).toBe(true);
        expect(layer.blocked.at(cellAt(layer.n, spot))).toBe(0);
      }
    }
    for (const foot of [{ x: -4, y: -19 }, { x: 4, y: 17 }]) {
      expect(layer.blocked.at(cellAt(layer.n, { x: hoop.pos.x + foot.x / S, y: hoop.pos.y - foot.y / S }))).toBe(1);
    }
    const deck = deckById('broken-wing');
    for (let along = -BROKEN_WING.deckHalf + 1; along <= BROKEN_WING.deckHalf - 1; along += 1) {
      expect(layer.blocked.at(cellAt(layer.n, BROKEN_WING_POINT(along, 0)))).toBe(0);
      for (const side of [-1, 1]) expect(layer.blocked.at(cellAt(layer.n, BROKEN_WING_POINT(along, (side * deck.width) / 2)))).toBe(1);
    }
  }, budget(60_000));

  it('leaves the ground under a canopy open', () => {
    const w = emptyWorld();
    const spot = { x: 40.25, y: 40.25 };
    const station: Obstacle = { id: 'gasStation-0', pos: { x: spot.x + 3.1 / S, y: spot.y - 4.8 / S }, r: (7.2 * 3) / S, kind: 'landmark', look: 'gasStation', yaw: 0 };
    w.obstacles = [station];
    const layer = navLayer(w.terrain, w.obstacles, radius);
    const roof = propBoxes(station).filter((b) => b.z0 >= PHYSICS.truckClearance);

    expect(roof.some((b) => boxDistance(b, spot) === 0)).toBe(true);
    expect(layer.blocked.at(cellAt(layer.n, spot))).toBe(0);
  });

  describe('a wing shard', () => {
    const real = mapObstacles(TEST_MAP).find((o) => o.kind === 'landmark' && o.look === 'wingShard');
    if (real === undefined) throw new Error('The baked map has no wing shard');
    const shard: Obstacle = { ...real, pos: { x: 40.2, y: 40.3 } };
    const pose = propPose(shard);
    const span = rampSpan(RAMP_MODELS.wing_shard, pose.scale.x);
    const along = (a: number, across: number): Vec => ({
      x: shard.pos.x + (a * Math.cos(pose.yaw) + across * Math.sin(pose.yaw)) / S,
      y: shard.pos.y + (a * Math.sin(pose.yaw) - across * Math.cos(pose.yaw)) / S,
    });
    const shardWorld = () => {
      const w = emptyWorld();
      w.obstacles = [shard];
      return w;
    };

    it('closes its sides and its tall end', () => {
      const w = shardWorld();
      const layer = navLayer(w.terrain, w.obstacles, radius);
      const blockedAt = (a: number, across: number) => layer.blocked.at(cellAt(layer.n, center(along(a, across))));
      for (const side of [-1, 1]) expect(blockedAt((span.toe.x + span.tip.x) / 2, side * (span.half + 0.1))).toBe(1);
      expect(blockedAt(span.tip.x - 0.1, 0)).toBe(1);
    });

    it('routes a truck straight up the slab from the low end and round it from the tall end', () => {
      const w = shardWorld();
      const dest = along((span.toe.x + span.tip.x) / 2, 0);
      expect(route(w, along(span.toe.x - 10, 0), dest, radius, [])).toEqual([dest]);
      const fromTall = route(w, along(span.tip.x + 10, 0), dest, radius, []);
      expect(fromTall.length).toBeGreaterThan(1);
    });
  });

  it('changes the layer when a prop turns in place', () => {
    const w = emptyWorld();
    w.obstacles = [ruin];
    const before = navLayer(w.terrain, w.obstacles, radius).id;
    w.obstacles = [{ ...ruin, yaw: 1 }];

    expect(navLayer(w.terrain, w.obstacles, radius).id).not.toBe(before);
  });
});

describe('the bytes the nav holds for a terrain', () => {
  it('holds nothing for a terrain it never built and counts a shared array once across layers', () => {
    const w = emptyWorld();
    const terrain = editableTerrain(w);
    expect(navBytes(terrain)).toBe(0);
    const nav = terrainNav(terrain);
    const terrainOnly = navBytes(terrain);
    expect(terrainOnly).toBeGreaterThanOrEqual(nav.tileCost.byteLength + nav.steep.byteLength);

    navLayer(terrain, w.obstacles, CLEARANCE);
    const oneLayer = navBytes(terrain);
    navLayer(terrain, w.obstacles, CLEARANCE * 2);
    const twoLayers = navBytes(terrain);

    expect(oneLayer).toBeGreaterThan(terrainOnly);
    expect(twoLayers - oneLayer).toBeLessThan(oneLayer);
  });

  it('counts every typed array the nav of a terrain and its layers hold, after routes and a warm', () => {
    const w = emptyWorld();
    const terrain = editableTerrain(w);
    for (let i = 0; i < terrain.types.length; i++) terrain.types[i] = i % terrain.size < 6 ? 'road' : 'sand';
    route(w, { x: 20, y: 20 }, { x: 90, y: 70 }, 0.9, []);
    route(w, { x: 20, y: 20 }, { x: 90, y: 70 }, 0.55, []);
    climbTaste(null, terrainNav(terrain), 0.2);
    while (buildCellsAround(terrain, { x: 40, y: 40 }, { until: Infinity, budget: Infinity }, 1, [0.9, 0.55]));
    const held = [terrainNav(terrain), navLayer(terrain, w.obstacles, 0.9), navLayer(terrain, w.obstacles, 0.55)];
    expect(navBytes(terrain)).toBe(typedBytes(held));
    expect(droppableNavBytes(terrain)).toBeLessThan(navBytes(terrain));
  });
});

describe('evicted route layers', () => {
  const RADII = [0.3, 0.33];

  function roadWorld() {
    const terrain = flatTerrain(SMALL_SIDE);
    const w = { ...emptyWorld(), terrain, obstacles: [] };
    for (let i = 0; i < terrain.types.length; i++) terrain.types[i] = i % terrain.size < 6 ? 'road' : 'sand';
    return w;
  }

  it('frees an evicted layer, fails loud when it is read again and routes the same on its rebuilt layer', () => {
    const w = roadWorld();
    const from = { x: 20, y: 20 };
    const dest = { x: 90, y: 70 };
    const before = route(w, from, dest, RADII[0], []);
    const evicted = navLayer(w.terrain, w.obstacles, RADII[0]);
    navLayer(w.terrain, w.obstacles, RADII[1]);
    trimNav(w.terrain, 0);
    expect(isRetired(evicted)).toBe(true);
    expect(evicted.blocked.bytes() + evicted.marks.bytes() + evicted.grid.local.bytes()).toBe(0);
    expect(() => ensureCell(evicted.cells, 0)).toThrow(/retired route layer/);
    const rebuilt = navLayer(w.terrain, w.obstacles, RADII[0]);
    expect(rebuilt).not.toBe(evicted);
    expect(route(w, from, dest, RADII[0], [])).toEqual(before);
  });

  it('keeps a road reach answering the same after its layer is evicted', () => {
    const w = roadWorld();
    const reaches = reachesFrom(w, { x: 3, y: 60 }, RADII[0], NO_CLIMB - 1);
    const probes = [{ x: 3, y: 10 }, { x: 60, y: 60 }, { x: 120, y: 5 }, { x: -1, y: 5 }];
    const before = probes.map(reaches);
    navLayer(w.terrain, w.obstacles, RADII[1]);
    trimNav(w.terrain, 0);
    expect(probes.map(reaches)).toEqual(before);
  });

  it('drops every layer of a terrain it lets go of', () => {
    const w = roadWorld();
    const layer = navLayer(w.terrain, w.obstacles, RADII[0]);
    dropTerrainNav(w.terrain);
    expect(isRetired(layer)).toBe(true);
    expect(navBytes(w.terrain)).toBe(0);
  });
});

describe('the route cache budget', () => {
  const RADII = [0.4, 0.55, 0.7];
  const WARM_SIDE = 256;

  function warmedWorld() {
    const terrain = flatTerrain(SMALL_SIDE);
    const w = { ...emptyWorld(), terrain, obstacles: [] };
    for (let i = 0; i < terrain.types.length; i++) terrain.types[i] = i % terrain.size < 6 ? 'road' : 'sand';
    for (const radius of RADII) route(w, { x: 20, y: 20 }, { x: 90, y: 70 }, radius, []);
    return w;
  }

  it('lets go of the shared slow pages first, then the least recently used layer, and ends at or under the budget', () => {
    const w = warmedWorld();
    const [oldest, middle, newest] = RADII.map((radius) => navLayer(w.terrain, w.obstacles, radius));
    navLayer(w.terrain, w.obstacles, RADII[0]);
    const nav = terrainNav(w.terrain);
    const shared = nav.slow.bytes() + [...nav.climbBlocks.values()].reduce((sum, counts) => sum + counts.byteLength, 0);
    const budget = droppableNavBytes(w.terrain) - shared - 1;
    trimNav(w.terrain, budget);
    expect(nav.slow.bytes()).toBe(0);
    expect([oldest, middle, newest].map(isRetired)).toEqual([false, true, false]);
    expect(droppableNavBytes(w.terrain)).toBeLessThanOrEqual(budget);
  });

  it('keeps the only layer left, lets go of the shared slow pages and climb counts and routes the same after', () => {
    const w = warmedWorld();
    const kept = navLayer(w.terrain, w.obstacles, RADII[2]);
    climbTaste(null, terrainNav(w.terrain), 0.2);
    trimNav(w.terrain, 0);
    expect(isRetired(kept)).toBe(false);
    expect(terrainNav(w.terrain).slow.bytes()).toBe(0);
    expect(terrainNav(w.terrain).climbBlocks.size).toBe(0);
    expect(route(w, { x: 20, y: 20 }, { x: 90, y: 70 }, RADII[2], [])).toEqual(route(warmedWorld(), { x: 20, y: 20 }, { x: 90, y: 70 }, RADII[2], []));
  });

  it('stops the idle warm once the cache reaches the budget', () => {
    const plain: BakedMap = { hash: 'flat', seed: 1, terrain: flatTerrain(WARM_SIDE), props: [] };
    const routes = bakeRouteSummary(plain, [], [RADII[1]]);
    const terrain = withRoutes({ ...plain, terrain: flatTerrain(WARM_SIDE) }, routes).terrain;
    const center = { x: WARM_SIDE / 2, y: WARM_SIDE / 2 };
    navLayer(terrain, [], RADII[1]);
    const budget = droppableNavBytes(terrain) + 1;
    while (buildCellsAround(terrain, center, { until: Infinity, budget }, WARM_SIDE, [RADII[1]]));
    const stopped = droppableNavBytes(terrain);
    expect(stopped).toBeGreaterThanOrEqual(budget);
    while (buildCellsAround(terrain, center, { until: Infinity, budget: Infinity }, WARM_SIDE, [RADII[1]]));
    expect(droppableNavBytes(terrain)).toBeGreaterThan(stopped);
  });
});
