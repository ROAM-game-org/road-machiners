import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { addVehicle, emptyWorld, partHp } from '../sim/testkit';
import type { World } from '../sim/types';
import { getResources } from '../sim/resources';
import { isStranded, vehicleStats } from '../sim/stats';
import { corePart, mountedParts } from '../sim/grid';
import { addState } from '../sim/states';
import { START_KITS } from '../data/start';
import { defaultSetup } from '../sim/settings';
import { TEST_MAP } from '../test/map';
import { refreshVision } from '../sim/vision';
import { LIVE_SPREAD, newWorld, update } from '../sim/world';
import { spawnNpcs } from '../sim/spawn';
import { advanceEngineHeat } from '../sim/engine-heat';
import { give } from '../sim/cheats';
import { wreckVehicle } from '../sim/combat';
import { initPhysics } from './drive';
import { TURN_STEPS } from './frames';
import { NPCS } from '../data/npcs';
import { WEAR } from '../data/wear';
import { gearKey, generateNpcLoadout, openGear } from '../sim/npc-loadout';
import { applyWorldPatch, streamedWorld, bodyOf, GearPool, LiveGame, LiveWorker, rollGear, worldPatch, type LiveReply, type LiveRequest, type LiveStepEntry } from './live-game';

beforeAll(async () => {
  await initPhysics();
});

const GAS = { throttle: 1, steer: 0 } as const;
const spreadStep = (system: (typeof LIVE_SPREAD)[number]) => Math.floor(((LIVE_SPREAD.indexOf(system) + 0.5) * TURN_STEPS) / LIVE_SPREAD.length);
let game: LiveGame | null = null;

afterEach(() => {
  game?.free();
  game = null;
});

function scene(): World {
  const w = emptyWorld();
  const mine = w.vehicles[0];
  mine.pos = { x: 30, y: 30 };
  const other = addVehicle(w, 'independent', 'jeep', ['stockEngine'], { x: 36, y: 34 });
  other.order = { kind: 'through', dest: { x: 120, y: 34 }, pace: 3 };
  w.vehicles = [mine, other];
  return w;
}

function started(w: World): LiveGame {
  game = new LiveGame(w);
  return game;
}

describe('LiveGame', () => {
  it('runs the rule tick once per 60 steps and raises the turn by one each time', () => {
    const live = started(scene());
    const turn = live.world.turn;
    const closed = [0, 1, 2].map(() => live.advance(TURN_STEPS, GAS).closed.length);
    expect(closed).toEqual([1, 1, 1]);
    expect(live.world.turn).toBe(turn + 3);
  });

  it('fires a weapon order given mid-second within that second, and a target switch after the shot waits for the next second', () => {
    const w = emptyWorld();
    const shooter = addVehicle(w, 'player', 'hauler', ['stockEngine', 'cannon'], { x: 38, y: 24 });
    const victim = addVehicle(w, 'independent', 'jeep', ['stockEngine'], { x: 38, y: 30 });
    w.vehicles = [shooter, victim];
    w.player.vehicleId = shooter.id;
    const gun = vehicleStats(w, shooter).weapons[0];
    shooter.heading = Math.PI / 2 - (gun.facing * Math.PI) / 180;
    refreshVision(w);
    const live = started(w);
    const launches = (news: ReturnType<LiveGame['advance']>) => news.records.filter((r) => r.kind === 'launch' && r.flight?.shooterId === shooter.id).length;
    live.advance(20, null);
    live.command((x) => update(x, (d) => void (d.vehicles[0].weaponOrders = { [gun.part.id]: { targetId: victim.id, aim: 'body' } })));
    const fired = launches(live.advance(TURN_STEPS - 21, null));
    live.command((x) => update(x, (d) => void (d.vehicles[0].weaponOrders = { [gun.part.id]: { targetId: victim.id, aim: 'engine' } })));
    const after = launches(live.advance(1, null));
    expect(fired).toBe(gun.def.rounds);
    expect(after).toBe(0);
  });

  it('fires a late order at the gun\'s normal interval and drops the rounds that no longer fit in the second', () => {
    const w = emptyWorld();
    const shooter = addVehicle(w, 'player', 'hauler', ['stockEngine', 'mg'], { x: 38, y: 24 });
    const victim = addVehicle(w, 'independent', 'jeep', ['stockEngine'], { x: 38, y: 30 });
    w.vehicles = [shooter, victim];
    w.player.vehicleId = shooter.id;
    const gun = vehicleStats(w, shooter).weapons[0];
    shooter.heading = Math.PI / 2 - (gun.facing * Math.PI) / 180;
    refreshVision(w);
    const live = started(w);
    const steps: number[] = [];
    live.advance(TURN_STEPS - 15, null);
    live.command((x) => update(x, (d) => void (d.vehicles[0].weaponOrders = { [gun.part.id]: { targetId: victim.id, aim: 'body' } })));
    for (let step = 0; step < 15; step++) if (live.advance(1, null).records.some((r) => r.kind === 'launch' && r.flight?.shooterId === shooter.id)) steps.push(step);
    const interval = TURN_STEPS / gun.def.rounds;
    expect(steps).toEqual(Array.from({ length: Math.ceil(15 / interval) }, (_, i) => Math.round(i * interval)));
  });

  it('removes a truck shot dead mid-second on the step of the hit, drops its body and ends a feud against it there', () => {
    const w = emptyWorld();
    const shooter = addVehicle(w, 'player', 'hauler', ['stockEngine', 'cannon'], { x: 38, y: 24 });
    const victim = addVehicle(w, 'independent', 'jeep', ['stockEngine'], { x: 38, y: 30 });
    const rival = addVehicle(w, 'independent', 'jeep', ['stockEngine'], { x: 60, y: 60 });
    w.vehicles = [shooter, victim, rival];
    w.player.vehicleId = shooter.id;
    getResources(w, victim).health = 0;
    const feud = addState(w, 'feud', rival.id, victim.id, { kind: 'feud', robbery: false });
    const gun = vehicleStats(w, shooter).weapons[0];
    shooter.heading = Math.PI / 2 - (gun.facing * Math.PI) / 180;
    refreshVision(w);
    const live = started(w);
    live.advance(20, null);
    live.command((x) => update(x, (d) => void (d.vehicles[0].weaponOrders = { [gun.part.id]: { targetId: victim.id, aim: 'body' } })));
    for (let step = 21; step < TURN_STEPS; step++) {
      const news = live.advance(1, null);
      const hit = news.records.some((r) => r.kind === 'impact' && r.event?.target === victim.id);
      if (!hit) continue;
      expect(news.closed).toEqual([]);
      expect(live.world.vehicles.some((v) => v.id === victim.id)).toBe(false);
      expect(Object.keys(live.latestFrames())).not.toContain(victim.id);
      expect(live.world.states.some((x) => x.id === feud.id)).toBe(false);
      expect(news.events.some((e) => e.t === 'stateEnded' && e.state.id === feud.id && e.ending === 'fulfilled')).toBe(true);
      expect(live.advance(TURN_STEPS, null).closed).toHaveLength(1);
      return;
    }
    throw new Error('The shot never landed before the second closed');
  });

  it('damages both trucks on the step they crash, before the second closes', () => {
    const w = scene();
    const [me, other] = w.vehicles;
    me.heading = 0;
    other.pos = { x: me.pos.x + 6, y: me.pos.y };
    other.order = null;
    other.speed = 0;
    const live = started(w);
    const hp = () => live.world.vehicles.map(partHp);
    const start = hp();
    for (let step = 1; step < 3 * TURN_STEPS; step++) {
      const news = live.advance(1, GAS);
      if (news.crashes.length === 0) continue;
      expect(news.closed).toEqual([]);
      expect(news.events.some((e) => e.t === 'collision')).toBe(true);
      expect(hp().every((now, i) => now < start[i])).toBe(true);
      return;
    }
    throw new Error('The trucks never crashed');
  });

  it('wrecks a truck that a crash kills on the step of the crash, and drops its body there', () => {
    const w = scene();
    const [me, other] = w.vehicles;
    me.heading = 0;
    other.pos = { x: me.pos.x + 6, y: me.pos.y };
    other.order = null;
    other.speed = 0;
    const live = started(w);
    live.advance(2 * TURN_STEPS + 1, GAS);
    live.command((x) => update(x, (d) => void (getResources(d, d.vehicles.find((v) => v.id === other.id)!).health = 0)));
    for (let step = 2 * TURN_STEPS + 2; step < 3 * TURN_STEPS; step++) {
      const news = live.advance(1, GAS);
      if (news.crashes.length === 0) continue;
      expect(news.closed).toEqual([]);
      expect(live.world.vehicles.some((v) => v.id === other.id)).toBe(false);
      expect(Object.keys(live.latestFrames())).not.toContain(other.id);
      expect(news.events.some((e) => e.t === 'destroyed' && e.vehicle === other.id)).toBe(true);
      return;
    }
    throw new Error('The trucks never crashed within the third second');
  });

  it('wears a driving truck on the step it drives, before the second closes', () => {
    const odds = WEAR.chancePerTile;
    WEAR.chancePerTile = 1e6;
    try {
      const w = scene();
      w.vehicles[1].order = null;
      const live = started(w);
      const me = () => live.world.vehicles[0];
      const start = partHp(me());
      let wornAt: number | null = null;
      for (let step = 1; step < TURN_STEPS && wornAt === null; step++) {
        live.advance(1, GAS);
        if (partHp(me()) < start) wornAt = step;
      }
      expect(wornAt).not.toBeNull();
    } finally {
      WEAR.chancePerTile = odds;
    }
  });

  it('spawns new trucks at their own step of the second, apart from the rule tick at its end', () => {
    const w = newWorld(1337, START_KITS.standard, TEST_MAP, defaultSetup('roaming'));
    expect(w.spawnQueue.length).toBeGreaterThan(0);
    const live = started(w);
    const grewAt: number[] = [];
    for (let step = 1; step <= 2 * TURN_STEPS; step++) {
      const before = live.world.vehicles.length;
      live.advance(1, null);
      if (live.world.vehicles.length > before) grewAt.push((step - 1) % TURN_STEPS);
    }
    expect(grewAt.length).toBeGreaterThan(0);
    expect(new Set(grewAt)).toEqual(new Set([spreadStep(spawnNpcs)]));
  });

  it('drops the body of a truck a command removes mid-second, and closes the second without it', () => {
    const live = started(scene());
    const other = live.world.vehicles[1].id;
    live.advance(20, GAS);
    expect(Object.keys(live.latestFrames())).toContain(other);
    live.command((w) => update(w, (d) => wreckVehicle(d, d.vehicles.find((v) => v.id === other)!)));
    live.advance(1, GAS);
    expect(Object.keys(live.latestFrames())).not.toContain(other);
    expect(live.advance(TURN_STEPS, GAS).closed).toHaveLength(1);
  });

  it('cools the engine at its own step of the second and not in the rule tick at its end', () => {
    const w = scene();
    w.player.engineHeat = 0.9;
    const live = started(w);
    const changedAt: number[] = [];
    for (let step = 0; step < 2 * TURN_STEPS; step++) {
      const before = live.world.player.engineHeat;
      live.advance(1, null);
      if (live.world.player.engineHeat !== before) changedAt.push(step % TURN_STEPS);
    }
    expect(changedAt).toEqual([spreadStep(advanceEngineHeat), spreadStep(advanceEngineHeat)]);
  });

  it('gives every spread rule its own step, clear of the first and last step of the second', () => {
    const steps = LIVE_SPREAD.map(spreadStep);
    expect(new Set(steps).size).toBe(LIVE_SPREAD.length);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(Math.max(...steps)).toBeLessThan(TURN_STEPS - 1);
  });

  it('moves the truck body with a mid-second teleport, so the next tick keeps the new spot', () => {
    const live = started(scene());
    live.advance(20, GAS);
    live.command((w) => update(w, (d) => {
      d.vehicles[0].pos = { x: 60, y: 50 };
      d.vehicles[0].speed = 0;
    }));
    live.advance(TURN_STEPS, null);
    const at = live.world.vehicles[0].pos;
    expect(Math.hypot(at.x - 60, at.y - 50)).toBeLessThan(1);
  });

  it('drives the player along an order while no key is held, and a key press takes over and drops the order', () => {
    const live = started(scene());
    const start = { ...live.world.vehicles[0].pos };
    live.advance(10, null);
    live.command((w) => update(w, (d) => void (d.vehicles[0].order = { kind: 'stopAt', dest: { x: start.x + 30, y: start.y } })));
    live.advance(3 * TURN_STEPS, { throttle: 0, steer: 0 });
    expect(live.world.vehicles[0].pos.x).toBeGreaterThan(start.x + 5);
    live.advance(1, { throttle: -1, steer: 0 });
    expect(live.world.vehicles[0].order).toBeNull();
  });

  it('drives the player to a clicked spot with no stick at all, clears the order there and then stands still', () => {
    const live = started(scene());
    const start = { ...live.world.vehicles[0].pos };
    const dest = { x: start.x + 20, y: start.y };
    live.command((w) => update(w, (d) => void (d.vehicles[0].order = { kind: 'stopAt', dest })));
    live.advance(12 * TURN_STEPS, null);
    const me = live.world.vehicles[0];
    expect(Math.hypot(me.pos.x - dest.x, me.pos.y - dest.y)).toBeLessThan(3);
    expect(me.order).toBeNull();
    const parked = { ...me.pos };
    live.advance(2 * TURN_STEPS, null);
    expect(Math.hypot(live.world.vehicles[0].pos.x - parked.x, live.world.vehicles[0].pos.y - parked.y)).toBeLessThan(0.2);
  });

  it('sets the truck down at a spot a command moved it by less than a tile, as Get Unstuck does', () => {
    const live = started(scene());
    live.advance(20, null);
    const at = { ...live.world.vehicles[0].pos };
    live.command((w) => update(w, (d) => {
      d.vehicles[0].pos = { x: at.x + 0.3, y: at.y + 0.2 };
      d.vehicles[0].speed = 0;
    }));
    live.advance(TURN_STEPS, null);
    const now = live.world.vehicles[0].pos;
    expect(Math.hypot(now.x - at.x - 0.3, now.y - at.y - 0.2)).toBeLessThan(0.1);
  });

  it('keeps moving the player between ticks, so a second boundary is not a stop', () => {
    const live = started(scene());
    live.advance(TURN_STEPS - 1, GAS);
    const before = { ...live.world.vehicles[0].pos };
    live.advance(2, GAS);
    expect(live.world.vehicles[0].pos.x).not.toBe(before.x);
  });

  it('keeps the events of the open second when a UI command lands mid-second, and steps the new world after it', () => {
    const live = started(scene());
    live.advance(30, GAS);
    live.world.events.push({ t: 'info', note: { id: 'overdriveCutOut' } });
    const old = live.world;
    const next = live.command((w) => update(w, () => {}));
    expect(next).not.toBe(old);
    expect(next.events).toContainEqual({ t: 'info', note: { id: 'overdriveCutOut' } });
    const oldPos = { ...old.vehicles[0].pos };
    live.advance(10, GAS);
    expect(old.vehicles[0].pos).toEqual(oldPos);
    expect(next.vehicles[0].pos).not.toEqual(oldPos);
  });

  it('closes the second after a command that handed over a cloned world', () => {
    const live = started(scene());
    live.advance(30, GAS);
    live.command((w) => update(w, () => {}));
    const turn = live.world.turn;
    expect(live.advance(TURN_STEPS, GAS).closed).toHaveLength(1);
    expect(live.world.turn).toBe(turn + 1);
  });

  it.each([
    ['an empty tank', (w: World) => (getResources(w, w.vehicles[0]).fuel = 0)],
    ['a broken engine', (w: World) => (mountedParts(w.vehicles[0], 'engine')[0].hp = 0)],
    ['a broken transmission', (w: World) => (corePart(w.vehicles[0], 'transmission').hp = 0)],
  ])('lets the stick crawl a truck stranded by %s at its limp speed', (_cause, strand) => {
    const w = scene();
    strand(w);
    expect(isStranded(w, w.vehicles[0])).toBe(true);
    const limp = vehicleStats(w, w.vehicles[0]).limpSpeed;
    const live = started(w);
    live.advance(2 * TURN_STEPS, GAS);
    const start = { ...live.world.vehicles[0].pos };
    live.advance(2 * TURN_STEPS, GAS);
    const crawled = Math.hypot(live.world.vehicles[0].pos.x - start.x, live.world.vehicles[0].pos.y - start.y) / 2;
    expect(crawled).toBeGreaterThan(limp * 0.5);
    expect(crawled).toBeLessThan(limp * 1.1);
  });

  it('does not drive the player with the stick while a rope holds the truck', () => {
    const w = scene();
    w.vehicles[1].order = null;
    addState(w, 'drag', w.vehicles[1].id, w.vehicles[0].id, { kind: 'drag', drop: { ...w.vehicles[0].pos } });
    const live = started(w);
    const start = { ...live.world.vehicles[0].pos };
    live.advance(TURN_STEPS, GAS);
    expect(Math.hypot(live.world.vehicles[0].pos.x - start.x, live.world.vehicles[0].pos.y - start.y)).toBeLessThan(0.3);
  });

  it('moves a towed player behind the tower every step, with a frame for the screen, and does not jump it at the close', () => {
    const w = scene();
    const [me, tower] = w.vehicles;
    tower.pos = { x: me.pos.x + 4, y: me.pos.y };
    tower.heading = 0;
    me.heading = 0;
    tower.order = { kind: 'through', dest: { x: 120, y: me.pos.y }, pace: 3 };
    addState(w, 'drag', tower.id, me.id, { kind: 'drag', drop: { x: 120, y: me.pos.y } });
    const live = started(w);
    live.advance(TURN_STEPS, null);
    let moves = 0;
    let last = { ...live.world.vehicles[0].pos };
    for (let step = 1; step < TURN_STEPS; step++) {
      live.advance(1, null);
      const now = live.world.vehicles[0].pos;
      if (now.x !== last.x || now.y !== last.y) moves++;
      expect(Object.keys(live.latestFrames())).toContain(me.id);
      last = { ...now };
    }
    expect(moves).toBeGreaterThan(TURN_STEPS / 2);
    const beforeClose = { ...live.world.vehicles[0].pos };
    expect(live.advance(1, null).closed).toHaveLength(1);
    const afterClose = live.world.vehicles[0].pos;
    expect(Math.hypot(afterClose.x - beforeClose.x, afterClose.y - beforeClose.y)).toBeLessThan(0.5);
  });

  it('burns fuel every step while driving, before the second closes', () => {
    const live = started(scene());
    const fuel = () => getResources(live.world, live.world.vehicles[0]).fuel;
    live.advance(10, GAS);
    const drops: number[] = [];
    for (let step = 0; step < 20; step++) {
      const before = fuel();
      live.advance(1, GAS);
      drops.push(before - fuel());
    }
    expect(drops.every((d) => d > 0)).toBe(true);
  });

  it('stops stepping while a radio call is open and resumes once it ends', () => {
    const w = scene();
    const live = started(w);
    live.advance(TURN_STEPS, GAS);
    live.world.player.call = { kind: 'test' } as unknown as World['player']['call'];
    expect(live.advance(5, GAS).steps).toBe(0);
    live.world.player.call = null;
    expect(live.advance(5, GAS).steps).toBe(5);
  });
});

describe('world patch', () => {
  it('keeps the damage the sim made meanwhile and adds the weapon order', () => {
    const before = scene();
    const ordered = update(before, (w) => {
      w.vehicles[0].weaponOrders = { gun: { targetId: before.vehicles[1].id, aim: 'body' } };
      w.events.push({ t: 'info', note: { id: 'overdriveCutOut' } });
    });
    const patch = worldPatch(before, ordered);
    expect(patch.ops).toEqual([{ path: ['vehicles', before.vehicles[0].id, 'weaponOrders', 'gun'], value: { targetId: before.vehicles[1].id, aim: 'body' } }]);
    const live = structuredClone(before);
    live.vehicles[0].lastHitBy = 'raider';
    live.vehicles[1].pos = { x: 99, y: 99 };
    live.events.push({ t: 'info', note: { id: 'setDown' } });
    applyWorldPatch(live, patch);
    expect(live.vehicles[0].lastHitBy).toBe('raider');
    expect(live.vehicles[1].pos).toEqual({ x: 99, y: 99 });
    expect(live.vehicles[0].weaponOrders.gun.targetId).toBe(before.vehicles[1].id);
    expect(live.events.map((e) => e.t)).toEqual(['info', 'info']);
  });

  it('matches vehicles by id, adds new ones, removes gone ones and skips a gone vehicle edit', () => {
    const before = scene();
    const [mine, other] = before.vehicles;
    const after = update(before, (w) => {
      w.vehicles = [w.vehicles[1], addVehicle(w, 'independent', 'jeep', ['stockEngine'], { x: 50, y: 50 })];
    });
    const fresh = after.vehicles[1];
    const patch = worldPatch(before, after);
    const live = structuredClone(before);
    live.vehicles = [live.vehicles[1], live.vehicles[0]];
    applyWorldPatch(live, patch);
    expect(live.vehicles.map((v) => v.id)).toEqual([other.id, fresh.id]);
    const edit = update(before, (w) => void (w.vehicles[0].heading = 2));
    const gone = structuredClone(before);
    gone.vehicles = gone.vehicles.filter((v) => v.id !== mine.id);
    applyWorldPatch(gone, worldPatch(before, edit));
    expect(gone.vehicles.map((v) => v.id)).toEqual([other.id]);
  });

  it('carries a changed obstacle list whole and refuses a changed terrain', () => {
    const before = scene();
    const after = { ...structuredClone(before), terrain: before.terrain, obstacles: [] };
    expect(worldPatch(before, after).ops).toContainEqual({ path: ['obstacles'], value: [] });
    expect(() => worldPatch(before, { ...after, terrain: structuredClone(before.terrain) })).toThrow('terrain');
  });

  it('gives the ids a stale command made new numbers past the ones the sim made meanwhile', () => {
    const before = scene();
    const given = give(before, 'scrap', 1);
    const patch = worldPatch(before, given);
    const live = structuredClone(before);
    const own = give(live, 'scrap', 1);
    const ownIds = own.vehicles[0].items.map((it) => it.id);
    const merged = structuredClone(own);
    applyWorldPatch(merged, patch);
    const ids = merged.vehicles[0].items.map((it) => it.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ownIds) expect(ids).toContain(id);
    expect(merged.nextId).toBe(own.nextId + (given.nextId - before.nextId));
  });

  it('keeps the sim dice when a command rolled on its stale copy', () => {
    const before = scene();
    const rolled = { ...structuredClone(before), terrain: before.terrain, obstacles: before.obstacles, rngState: before.rngState + 7 };
    const live = structuredClone(before);
    live.rngState = before.rngState + 3;
    applyWorldPatch(live, worldPatch(before, rolled));
    expect(live.rngState).toBe(before.rngState + 3);
  });

  it('merges a list of things with ids item by item, keeping changes the sim made to other items', () => {
    const before = give(scene(), 'scrap', 2);
    const [first, second] = before.vehicles[0].items;
    const after = update(before, (w) => void w.vehicles[0].items.splice(0, 1));
    const live = structuredClone(before);
    live.vehicles[0].items[1] = { ...live.vehicles[0].items[1], x: 9 };
    applyWorldPatch(live, worldPatch(before, after));
    expect(live.vehicles[0].items.map((it) => it.id)).toEqual(before.vehicles[0].items.slice(1).map((it) => it.id));
    expect(live.vehicles[0].items.find((it) => it.id === second.id)).toMatchObject({ x: 9 });
    expect(live.vehicles[0].items.some((it) => it.id === first.id)).toBe(false);
  });

  it('replaces a changed array whole', () => {
    const before = scene();
    const after = { ...structuredClone(before), terrain: before.terrain, obstacles: before.obstacles };
    after.vehicles[0].trail = [{ x: 1, y: 2, heading: 0 }];
    const patch = worldPatch(before, after);
    expect(patch.ops.map((op) => op.path.join('/'))).toEqual([`vehicles/${before.vehicles[0].id}/trail`]);
  });
});

describe('LiveWorker', () => {
  const replies: LiveReply[] = [];
  const language = 'en' as const;

  function worker() {
    replies.length = 0;
    const w = scene();
    const { terrain, obstacles, ...body } = w;
    const host = new LiveWorker((reply) => void replies.push(reply), null);
    const send = (request: LiveRequest) => host.handle(request, terrain);
    send({ kind: 'live-start', world: body, obstacles, questLanguage: language });
    return { send, w };
  }

  const entries = (): LiveStepEntry[] => replies.flatMap((r) => ('entries' in r ? r.entries : []));

  it('steps whole steps for the time of each tick, keeps the remainder and numbers steps globally', () => {
    const { send } = worker();
    for (let i = 0; i < 5; i++) send({ kind: 'live-tick', ms: 25, stick: GAS, questLanguage: language });
    expect(entries().map((e) => e.step)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('owes no time across a slow tick and streams world changes at each closed second and after a new second opens', () => {
    const { send } = worker();
    send({ kind: 'live-tick', ms: 2500, stick: GAS, questLanguage: language });
    const all = entries();
    expect(all).toHaveLength(150);
    expect(all.map((e) => e.step)).toEqual(Array.from({ length: 150 }, (_, i) => i + 1));
    expect(all.filter((e) => e.closedTurn !== null).map((e) => e.step)).toEqual([TURN_STEPS, 2 * TURN_STEPS]);
    expect(all.filter((e) => e.stream).map((e) => e.step)).toEqual([TURN_STEPS, 2 * TURN_STEPS, 150]);
    expect(all.filter((e) => e.opened).map((e) => e.step)).toEqual([1, TURN_STEPS + 1, 2 * TURN_STEPS + 1]);
    expect(all[TURN_STEPS - 1].stream!.obstacles.kind).toBe('same');
    expect(Object.keys(all[0].frames)).toContain(scene().vehicles[0].id);
  });

  it('streams changes that rebuild the world as it was at each closed second, though later steps in the batch run on', () => {
    const { send, w } = worker();
    let mirror: World = { ...structuredClone(w), terrain: w.terrain, obstacles: w.obstacles };
    const start = mirror.vehicles[0].pos.x;
    const turn = mirror.turn;
    send({ kind: 'live-tick', ms: 2500, stick: GAS, questLanguage: language });
    const turns: number[] = [];
    const xs: number[] = [];
    for (const e of entries()) {
      if (e.stream) mirror = streamedWorld(mirror, e.stream.ops);
      if (e.closedTurn === null) continue;
      turns.push(mirror.turn);
      xs.push(mirror.vehicles[0].pos.x);
    }
    expect(turns).toEqual([turn + 1, turn + 2]);
    expect(xs[1]).toBeGreaterThan(xs[0]);
    expect(xs[0]).toBeGreaterThan(start);
  });

  it('streams a command to the screen at the end of the next tick, with the patch count that confirms it, and sends nothing on a quiet tick between spread rules', () => {
    const { send, w } = worker();
    send({ kind: 'live-tick', ms: 250, stick: GAS, questLanguage: language });
    send({ kind: 'live-tick', ms: 50, stick: GAS, questLanguage: language });
    const quiet = entries().at(-1)!;
    const ordered = update(w, (d) => void (d.vehicles[0].weaponOrders = { gun: { targetId: w.vehicles[1].id, aim: 'body' } }));
    send({ kind: 'live-patch', patch: worldPatch(w, ordered) });
    send({ kind: 'live-tick', ms: 50, stick: GAS, questLanguage: language });
    const last = entries().at(-1)!;
    expect(quiet.stream).toBeNull();
    expect(last.stream!.patches).toBe(1);
    expect(last.stream!.ops.map((op) => op.path.join('/'))).toContain(`vehicles/${w.vehicles[0].id}/weaponOrders/gun`);
  });

  it('streams the world after a step that ran a spread rule, though nothing else happened', () => {
    const { send } = worker();
    send({ kind: 'live-tick', ms: 250, stick: GAS, questLanguage: language });
    send({ kind: 'live-tick', ms: 50, stick: GAS, questLanguage: language });
    send({ kind: 'live-tick', ms: 1000 / 60, stick: GAS, questLanguage: language });
    const spread = entries().at(-1)!;
    expect(spread.step % TURN_STEPS).toBe(spreadStep(LIVE_SPREAD[4]) + 1);
    expect(spread.stream).not.toBeNull();
  });

  it('answers a pause with the synced world and step, and rejects a tick while paused', () => {
    const { send } = worker();
    send({ kind: 'live-tick', ms: 500, stick: GAS, questLanguage: language });
    send({ kind: 'live-pause', seq: 1 });
    const synced = replies.find((r) => 'kind' in r && r.kind === 'live-synced');
    expect(synced).toMatchObject({ step: 30, patches: 0 });
    send({ kind: 'live-tick', ms: 100, stick: GAS, questLanguage: language });
    expect(replies.at(-1)).toMatchObject({ live: true, error: expect.stringContaining('while paused') });
    send({ kind: 'live-resume', world: null });
    send({ kind: 'live-tick', ms: 100, stick: GAS, questLanguage: language });
    expect(entries().at(-1)?.step).toBe(36);
  });

  it('applies a patch without losing the damage made in the open second', () => {
    const { send, w } = worker();
    send({ kind: 'live-tick', ms: 500, stick: GAS, questLanguage: language });
    const ordered = update(w, (d) => void (d.vehicles[0].weaponOrders = { gun: { targetId: w.vehicles[1].id, aim: 'body' } }));
    send({ kind: 'live-patch', patch: worldPatch(w, ordered) });
    send({ kind: 'live-pause', seq: 1 });
    const synced = replies.at(-1);
    if (!synced || !('world' in synced)) throw new Error('no synced reply');
    expect(synced.patches).toBe(1);
    expect(synced.world.vehicles[0].weaponOrders.gun.targetId).toBe(w.vehicles[1].id);
    expect(synced.world.vehicles[0].pos.x).toBeGreaterThan(30);
  });

  it('resumes with a changed world without doubling the events of the open second', () => {
    const { send } = worker();
    send({ kind: 'live-tick', ms: 500, stick: GAS, questLanguage: language });
    send({ kind: 'live-pause', seq: 1 });
    const synced = replies.at(-1);
    if (!synced || !('world' in synced)) throw new Error('no synced reply');
    const world = { ...synced.world, obstacles: scene().obstacles, events: [...synced.world.events, { t: 'info' as const, note: { id: 'overdriveCutOut' as const } }] };
    send({ kind: 'live-resume', world });
    send({ kind: 'live-pause', seq: 2 });
    const again = replies.at(-1);
    if (!again || !('world' in again)) throw new Error('no second synced reply');
    expect(again.world.events.length).toBe(synced.world.events.length);
  });

  it('answers a failure as an error reply', () => {
    const w = new LiveWorker((reply) => void replies.push(reply), null);
    replies.length = 0;
    w.handle({ kind: 'live-tick', ms: 10, stick: null, questLanguage: language }, null);
    expect(replies).toEqual([{ live: true, error: expect.stringContaining('live-start') }]);
    vi.restoreAllMocks();
  });
});

describe('spawn gear pool', () => {
  const ask = { templateId: 'trader', chassisId: null, level: null, rules: openGear(NPCS.trader.loadout) };

  it('asks for gear up to its depth, counts gear on the way, and hands each loadout out once', () => {
    const pool = new GearPool(2);
    expect(pool.missing([ask, ask])).toHaveLength(2);
    expect(pool.missing([ask])).toHaveLength(0);
    const loadout = rollGear(bodyOf(scene()), { ask, rng: 11, market: 13 });
    pool.add(gearKey(ask), loadout);
    expect(pool.take(ask)).toBe(loadout);
    expect(pool.take(ask)).toBeNull();
    expect(pool.missing([ask])).toHaveLength(1);
  });

  it('spawns from pooled gear while a live game runs and rolls its own gear again once it stops', () => {
    const w = scene();
    const live = started(w);
    const loadout = rollGear(bodyOf(w), { ask, rng: 5, market: 7 });
    live.addGear(gearKey(ask), loadout);
    expect(generateNpcLoadout(w, NPCS.trader)).toBe(loadout);
    live.free();
    game = null;
    expect(generateNpcLoadout(w, NPCS.trader)).not.toBe(loadout);
  });

  it('answers a gear roll with one loadout per roll, keyed by its ask', () => {
    const replies: LiveReply[] = [];
    const worker = new LiveWorker((reply) => void replies.push(reply), null);
    worker.handle({ kind: 'live-gear-roll', rolls: [{ ask, rng: 3, market: 4 }], world: bodyOf(scene()) }, null);
    expect(replies).toEqual([{ live: true, kind: 'live-gear', key: gearKey(ask), loadout: expect.objectContaining({ chassisId: expect.any(String) }) }]);
  });
});
