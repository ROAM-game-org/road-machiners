import { chassisDef } from '../data/chassis';
import { describe, expect, it } from 'vitest';
import { RULES } from '../data/rules';
import { PERK_NUMBERS, SKILL_EFFECTS } from '../data/skills';
import { corePart, coreParts, mountedParts } from './grid';
import type { Vehicle, World } from './types';
import { addState } from './states';
import { canOverdrive, fuelCap, groundSpeed, gunDraw, gunDrag, inOverdrive, isStranded, maxSpeedSteps, plainFuelPerTile, plainMaxSpeed, workingEngineCapacity, suppliesCap, vehicleStats, gunReach, driveStats, withSteadyStats } from './stats';
import { endTurn } from './world';
import { CHASSIS } from '../data/chassis';
import { PARTS, type EngineDef, type StoreDef, type UtilityDef } from '../data/parts';
import { makePart } from './factory';
import { mountPart, stowPart } from './inventory';
import { addVehicle, emptyWorld } from './testkit';
import { maxHp, wornDef } from './wear';

describe('worn parts in vehicle stats', () => {
  it('a worn engine gives a lower top speed and acceleration', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 40, y: 40 });
    const fresh = vehicleStats(w, v);
    mountedParts(v, 'engine')[0].wear = 2;
    const worn = vehicleStats(w, v);
    expect(worn.maxSpeed).toBeLessThan(fresh.maxSpeed);
    expect(worn.accel).toBeLessThan(fresh.accel);
  });

  it('a worn gun scatters more', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['mg', 'stockEngine'], { x: 40, y: 40 });
    const fresh = vehicleStats(w, v).weapons[0].def.spread;
    mountedParts(v, 'weapon')[0].wear = 2;
    expect(vehicleStats(w, v).weapons[0].def.spread).toBeGreaterThan(fresh);
  });
});

describe('the overdrive engine cutoff', () => {
  function wornEngine() {
    const w = emptyWorld();
    w.player.ranks.driving = 1;
    const me = w.vehicles[0];
    const engine = mountedParts(me, 'engine')[0];
    engine.wear = 2;
    engine.hp = maxHp(engine);
    const blocked = Math.floor(RULES.overdriveMinEngineShare * maxHp(engine));
    return { w, me, engine, blocked, allowed: blocked + 1 };
  }

  it('blocks at 15% of the worn max HP and below, and allows one HP above', () => {
    const { me, engine, blocked, allowed } = wornEngine();
    expect(maxHp(engine)).toBeLessThan(PARTS.stockEngine.hp);
    engine.hp = blocked;
    expect(canOverdrive(me)).toBe(false);
    engine.hp = blocked - 1;
    expect(canOverdrive(me)).toBe(false);
    engine.hp = allowed;
    expect(canOverdrive(me)).toBe(true);
  });

  it('blocks with a broken engine and with no engine', () => {
    const { w, me, engine } = wornEngine();
    engine.hp = 0;
    expect(canOverdrive(me)).toBe(false);
    const bare = addVehicle(w, 'scrapjaw', 'scout', [], { x: 40, y: 40 });
    expect(canOverdrive(bare)).toBe(false);
  });

  it('gives no boost with the flag on and a blocked engine', () => {
    const { w, me, engine, blocked, allowed } = wornEngine();
    engine.hp = blocked;
    const off = vehicleStats(w, me);
    w.player.overdrive = true;
    expect(inOverdrive(w, me)).toBe(false);
    const on = vehicleStats(w, me);
    expect(on.maxSpeed).toBe(off.maxSpeed);
    expect(on.accel).toBe(off.accel);
    engine.hp = allowed;
    expect(inOverdrive(w, me)).toBe(true);
    expect(vehicleStats(w, me).maxSpeed).toBeCloseTo(off.maxSpeed * RULES.overdriveBoost);
  });

  it('gives the plain top speed without the overdrive boost', () => {
    const { w, me } = wornEngine();
    const off = vehicleStats(w, me).maxSpeed;
    expect(plainMaxSpeed(w, me)).toBe(off);
    w.player.overdrive = true;
    expect(inOverdrive(w, me)).toBe(true);
    expect(vehicleStats(w, me).maxSpeed).toBeCloseTo(plainMaxSpeed(w, me) * RULES.overdriveBoost);
    expect(plainMaxSpeed(w, me)).toBe(off);
    const npc = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 50, y: 40 });
    expect(plainMaxSpeed(w, npc)).toBe(vehicleStats(w, npc).maxSpeed);
  });

  it('leaves plain driving on a badly worn engine as it was', () => {
    const { w, me, engine } = wornEngine();
    const healthy = vehicleStats(w, me);
    engine.hp = 4;
    const low = vehicleStats(w, me);
    expect(low.maxSpeed).toBe(healthy.maxSpeed);
    expect(low.accel).toBe(healthy.accel);
  });
});

describe('driving on rough ground', () => {
  it('keeps the full ground penalty at rank 0', () => {
    const w = emptyWorld();
    expect(groundSpeed(vehicleStats(w, w.vehicles[0]), 0.5)).toBeCloseTo(0.5);
  });

  it('cuts the ground penalty for the player at rank 5', () => {
    const w = emptyWorld();
    w.player.ranks.driving = 5;
    const cut = 5 * SKILL_EFFECTS.driving.roughSpeed;
    expect(groundSpeed(vehicleStats(w, w.vehicles[0]), 0.5)).toBeCloseTo(1 - 0.5 * (1 - cut));
  });

  it('leaves road speed at full', () => {
    const w = emptyWorld();
    w.player.ranks.driving = 5;
    expect(groundSpeed(vehicleStats(w, w.vehicles[0]), 1)).toBe(1);
  });

  it('leaves an NPC truck with the full penalty', () => {
    const w = emptyWorld();
    w.player.ranks.driving = 5;
    const npc = addVehicle(w, 'scrapjaw', 'buggy', ['mg', 'stockEngine'], { x: 40, y: 30 });
    expect(groundSpeed(vehicleStats(w, npc), 0.5)).toBeCloseTo(0.5);
  });
});

describe('crawling when stranded', () => {
  it('crawls at limp speed at rank 0', () => {
    const w = emptyWorld();
    const me = w.vehicles[0];
    mountedParts(me, 'engine')[0].hp = 0;
    expect(vehicleStats(w, me).maxSpeed).toBeCloseTo(RULES.limpSpeed);
  });

  it('crawls faster without an engine at rank 5', () => {
    const w = emptyWorld();
    const me = w.vehicles[0];
    mountedParts(me, 'engine')[0].hp = 0;
    w.player.ranks.driving = 5;
    expect(vehicleStats(w, me).maxSpeed).toBeCloseTo(RULES.limpSpeed * (1 + 5 * SKILL_EFFECTS.driving.crawl));
  });

  it('crawls faster with a broken transmission at rank 5', () => {
    const w = emptyWorld();
    const me = w.vehicles[0];
    corePart(me, 'transmission').hp = 0;
    w.player.ranks.driving = 5;
    expect(vehicleStats(w, me).maxSpeed).toBeCloseTo(RULES.limpSpeed * (1 + 5 * SKILL_EFFECTS.driving.crawl));
  });

  it('leaves a stranded NPC truck at limp speed', () => {
    const w = emptyWorld();
    w.player.ranks.driving = 5;
    const npc = addVehicle(w, 'scrapjaw', 'buggy', ['mg', 'stockEngine'], { x: 40, y: 30 });
    mountedParts(npc, 'engine')[0].hp = 0;
    expect(vehicleStats(w, npc).maxSpeed).toBeCloseTo(RULES.limpSpeed);
  });
});


describe('a truck under power versus pushed', () => {
  const crushed = () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 40, y: 40 });
    for (let i = 0; i < 400; i++) v.items.push({ id: `g${i}`, x: 0, y: 0, rot: 0, kind: 'good', good: 'scrap' });
    return { w, v };
  };

  it('is never slower than the pace it would have if pushed', () => {
    const { w, v } = crushed();
    expect(vehicleStats(w, v).maxSpeed).toBeGreaterThanOrEqual(RULES.limpSpeed);
    expect(maxSpeedSteps(w, v).some((step) => step.kind === 'floor' && step.speed >= RULES.limpSpeed)).toBe(true);
  });

  it('keeps the driver crawl bonus in its floor', () => {
    const w = emptyWorld();
    const me = w.vehicles[0];
    for (let i = 0; i < 400; i++) me.items.push({ id: `g${i}`, x: 0, y: 0, rot: 0, kind: 'good', good: 'scrap' });
    w.player.ranks.driving = 3;
    expect(vehicleStats(w, me).maxSpeed).toBeGreaterThanOrEqual(RULES.limpSpeed * (1 + 3 * SKILL_EFFECTS.driving.crawl) - 1e-9);
  });
});

describe('a stalled engine', () => {
  it('crawls at limp speed while stalled, but is not stranded', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 40, y: 40 });
    v.stalledUntil = w.turn;
    const stats = vehicleStats(w, v);
    expect(stats.maxSpeed).toBeCloseTo(RULES.limpSpeed);
    expect(stats.accel).toBeCloseTo(RULES.limpSpeed * chassisDef('scout').accel);
    expect(stats.fuelPerTile).toBe(0);
    expect(isStranded(w, v)).toBe(false);
  });

  it('drives again after its last stalled turn', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 40, y: 40 });
    const fresh = vehicleStats(w, v).maxSpeed;
    v.stalledUntil = w.turn - 1;
    expect(vehicleStats(w, v).maxSpeed).toBe(fresh);
  });

  it('stalls the drive of exactly the turn after the ram', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 40, y: 40 });
    const fresh = vehicleStats(w, v).maxSpeed;
    v.stalledUntil = w.turn + PERK_NUMBERS.rammer.stallTurns;
    const speeds: number[] = [];
    const drive = (d: typeof w) => void speeds.push(vehicleStats(d, d.vehicles.find((x) => x.id === v.id)!).maxSpeed);
    endTurn(endTurn(w, drive), drive);
    expect(speeds[0]).toBeCloseTo(RULES.limpSpeed);
    expect(speeds[1]).toBe(fresh);
  });
});


describe('store capacity', () => {
  const jerrycans = PARTS.jerrycans as StoreDef;
  const locker = PARTS.supplyLocker as StoreDef;

  it('a bare truck holds the chassis tank and the base supplies', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 40, y: 40 });
    expect(fuelCap(v)).toBe(CHASSIS.scout.fuelCap);
    expect(suppliesCap(v)).toBe(RULES.baseSupplies);
  });

  it('each mounted store adds its room to its own cap', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'hauler', ['stockEngine', 'jerrycans', 'jerrycans', 'supplyLocker'], { x: 40, y: 40 });
    expect(mountedParts(v, 'store')).toHaveLength(3);
    expect(fuelCap(v)).toBe(CHASSIS.hauler.fuelCap + 2 * jerrycans.amount);
    expect(suppliesCap(v)).toBe(RULES.baseSupplies + locker.amount);
  });

  it('a broken store keeps its room', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine', 'jerrycans'], { x: 40, y: 40 });
    mountedParts(v, 'store')[0].hp = 0;
    expect(fuelCap(v)).toBe(CHASSIS.scout.fuelCap + jerrycans.amount);
  });

  it('a store stowed off a deck mount adds nothing', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 40, y: 40 });
    expect(stowPart(w, v, makePart(w, 'jerrycans', 0))).toBe(true);
    expect(mountedParts(v, 'store')).toHaveLength(0);
    expect(fuelCap(v)).toBe(CHASSIS.scout.fuelCap);
    expect(mountPart(w, v, makePart(w, 'supplyLocker', 0))).toBe(true);
    expect(suppliesCap(v)).toBe(RULES.baseSupplies + locker.amount);
  });
});

describe('gun power draw', () => {
  const speedWith = (chassis: string, parts: string[]) => {
    const w = emptyWorld();
    return vehicleStats(w, addVehicle(w, 'scrapjaw', chassis, parts, { x: 40, y: 40 })).maxSpeed;
  };

  it('a gun draws 1 plus half per extra cell, times 1 plus a quarter per tier above 1', () => {
    for (const def of Object.values(PARTS)) {
      if (def.kind === 'weapon') expect(def.draw, def.id).toBeCloseTo((1 + 0.5 * (def.bulk.w * def.bulk.h - 1)) * (1 + 0.25 * (def.tier - 1)));
    }
  });

  it('every engine has a capacity, and a higher tier engine at least matches a lower tier one', () => {
    const engines = Object.values(PARTS).filter((d) => d.kind === 'engine');
    for (const e of engines) expect(e.capacity, e.id).toBeGreaterThan(0);
    const capacityOf = (id: string) => (PARTS[id] as EngineDef).capacity;
    expect(capacityOf('heavyDiesel')).toBeGreaterThan(capacityOf('stockEngine'));
  });

  it('no guns cost no speed', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 40, y: 40 });
    expect(gunDrag(v, 7)).toBe(1);
  });

  it('two light guns on a stock engine cost between 5 and 15 percent', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine', 'mg', 'mg'], { x: 40, y: 40 });
    expect(1 - gunDrag(v, 7)).toBeGreaterThan(0.05);
    expect(1 - gunDrag(v, 7)).toBeLessThan(0.15);
  });

  it('draw at or past the capacity caps the loss at 60 percent', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'hauler', ['stockEngine'], { x: 40, y: 40 });
    for (let i = 0; i < 6; i++) expect(mountPart(w, v, makePart(w, 'mg', 0))).toBe(true);
    expect(gunDrag(v, 7)).toBeCloseTo(1 - RULES.gunDragMax);
  });

  it('a broken gun draws nothing', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine', 'mg', 'mg'], { x: 40, y: 40 });
    const both = gunDrag(v, 7);
    mountedParts(v, 'weapon')[0].hp = 0;
    expect(gunDrag(v, 7)).toBeGreaterThan(both);
  });

  it('guns lower top speed and acceleration, and a bigger engine loses less', () => {
    const w = emptyWorld();
    const bare = vehicleStats(w, addVehicle(w, 'scrapjaw', 'hauler', ['stockEngine'], { x: 40, y: 40 }));
    const armed = vehicleStats(w, addVehicle(w, 'scrapjaw', 'hauler', ['stockEngine', 'cannon'], { x: 40, y: 40 }));
    expect(armed.maxSpeed).toBeLessThan(bare.maxSpeed);
    expect(armed.accel).toBeLessThan(bare.accel);
    const share = (engine: string) => speedWith('hauler', [engine, 'cannon']) / speedWith('hauler', [engine]);
    expect(share('heavyDiesel')).toBeGreaterThan(share('stockEngine'));
  });
});

const HAULER_TEN_GUNS: { x: number; y: number; rot: 0 | 1 }[] = [
  { x: 2, y: 1, rot: 0 },
  { x: 2, y: 4, rot: 0 },
  { x: 5, y: 4, rot: 0 },
  { x: 1, y: 6, rot: 0 },
  { x: 6, y: 6, rot: 0 },
  { x: 2, y: 7, rot: 0 },
  { x: 3, y: 7, rot: 1 },
  { x: 2, y: 10, rot: 0 },
  { x: 3, y: 12, rot: 1 },
  { x: 1, y: 13, rot: 1 },
];

describe('max speed steps', () => {
  type Scenario = { build: () => { w: World; v: Vehicle }; kinds: string[] };
  const base = (parts: string[], chassis = 'scout') => {
    const w = emptyWorld();
    return { w, v: addVehicle(w, 'scrapjaw', chassis, parts, { x: 40, y: 40 }) };
  };
  const SCENARIOS: Record<string, Scenario> = {
    bare: { build: () => base([]), kinds: ['limp'] },
    stock: { build: () => base(['stockEngine']), kinds: ['chassis', 'engine', 'load', 'guns'] },
    manyGuns: { build: () => base(['stockEngine', 'mg', 'mg', 'mg'], 'hauler'), kinds: ['chassis', 'engine', 'load', 'guns'] },
    brokenGun: {
      build: () => {
        const s = base(['stockEngine', 'mg', 'mg']);
        mountedParts(s.v, 'weapon')[0].hp = 0;
        return s;
      },
      kinds: ['chassis', 'engine', 'load', 'guns'],
    },
    overload: {
      build: () => {
        const s = base(['stockEngine'], 'hauler');
        HAULER_TEN_GUNS.forEach((at, i) => {
          s.v.items.push({ id: `mg${i}`, ...at, kind: 'part', part: makePart(s.w, 'mg', 0) });
        });
        return s;
      },
      kinds: ['chassis', 'engine', 'load', 'guns'],
    },
    heavy: {
      build: () => {
        const s = base(['stockEngine']);
        for (let i = 0; i < 400; i++) s.v.items.push({ id: `g${i}`, x: 0, y: 0, rot: 0, kind: 'good', good: 'scrap' });
        return s;
      },
      kinds: ['chassis', 'engine', 'load', 'guns', 'floor'],
    },
    worn: {
      build: () => {
        const s = base(['stockEngine']);
        mountedParts(s.v, 'engine')[0].wear = 2;
        return s;
      },
      kinds: ['chassis', 'engine', 'load', 'guns'],
    },
    wheels: {
      build: () => {
        const s = base(['stockEngine']);
        coreParts(s.v, 'wheel').slice(0, 2).forEach((p) => (p.hp = 0));
        return s;
      },
      kinds: ['chassis', 'engine', 'load', 'wheels', 'guns'],
    },
    overdrive: {
      build: () => {
        const s = base(['stockEngine']);
        s.w.player.vehicleId = s.v.id;
        s.w.player.ranks.driving = 1;
        s.w.player.overdrive = true;
        return s;
      },
      kinds: ['chassis', 'engine', 'load', 'guns', 'overdrive'],
    },
    transmission: {
      build: () => {
        const s = base(['stockEngine']);
        corePart(s.v, 'transmission').hp = 0;
        return s;
      },
      kinds: ['chassis', 'engine', 'load', 'guns', 'transmission'],
    },
    brokenEngine: {
      build: () => {
        const s = base(['stockEngine']);
        mountedParts(s.v, 'engine')[0].hp = 0;
        return s;
      },
      kinds: ['limp'],
    },
    stalled: {
      build: () => {
        const s = base(['stockEngine']);
        s.v.stalledUntil = s.w.turn + 3;
        return s;
      },
      kinds: ['limp'],
    },
    storm: {
      build: () => {
        const s = base(['stockEngine']);
        s.w.weather = [{ id: 'w1', kind: 'storm', pos: { ...s.v.pos }, radius: 20, vel: { x: 0, y: 0 }, turnsLeft: 10, born: s.w.turn }];
        s.v.stormExposure = { w1: 1 };
        return s;
      },
      kinds: ['chassis', 'engine', 'load', 'guns', 'weather'],
    },
    towing: {
      build: () => {
        const s = base(['stockEngine']);
        const other = addVehicle(s.w, 'scrapjaw', 'scout', ['stockEngine'], { x: 44, y: 40 });
        addState(s.w, 'tow', s.v.id, other.id, { kind: 'tow', site: 'bowl', fee: 10, waived: 0, hitched: true });
        return s;
      },
      kinds: ['chassis', 'engine', 'load', 'guns', 'towing'],
    },
  };

  const FROZEN: Record<string, number> = {
    bare: 1.04, stock: 7.381464820803751, manyGuns: 4.906412009420447, brokenGun: 6.504975563928644, overload: 3.0835660446258495,
    heavy: 1.04, worn: 6.723083739016797, wheels: 5.33310833303071, overdrive: 9.81734821166899, transmission: 1.04,
    brokenEngine: 1.04, stalled: 1.04, storm: 4.428878892482251, towing: 4.428878892482251,
  };

  it('keeps every max speed bit for bit and ends the steps on it', () => {
    for (const [name, sc] of Object.entries(SCENARIOS)) {
      const { w, v } = sc.build();
      const steps = maxSpeedSteps(w, v);
      expect(vehicleStats(w, v).maxSpeed, name).toBeCloseTo(FROZEN[name], 10);
      expect(steps[steps.length - 1].speed, name).toBe(vehicleStats(w, v).maxSpeed);
    }
  });

  it('lists the expected step kinds in order', () => {
    for (const [name, sc] of Object.entries(SCENARIOS)) {
      const { w, v } = sc.build();
      const kinds = maxSpeedSteps(w, v).map((s) => s.kind);
      expect(kinds, name).toEqual(sc.kinds);
    }
  });

  it('each step follows from the one before', () => {
    for (const [name, sc] of Object.entries(SCENARIOS)) {
      const { w, v } = sc.build();
      const steps = maxSpeedSteps(w, v);
      steps.forEach((s, i) => {
        const before = i === 0 ? 0 : steps[i - 1].speed;
        if (s.kind === 'load' || s.kind === 'guns' || s.kind === 'wheels' || s.kind === 'overdrive' || s.kind === 'weather' || s.kind === 'towing') {
          expect(s.speed, `${name} ${s.kind}`).toBeCloseTo(before * s.factor, 10);
        }
        if (s.kind === 'engine') expect(s.speed, name).toBeCloseTo(steps[0].speed + wornDef<EngineDef>(mountedParts(v, 'engine')[0]).speedBonus, 10);
        if (s.kind === 'floor') expect(s.speed, name).toBe(Math.max(RULES.minSpeedCap, RULES.limpSpeed));
        if (s.kind === 'transmission') expect(s.speed, name).toBeLessThan(before);
      });
    }
  });

  it('starts with the chassis, or limp with the cause', () => {
    const cause = (name: string) => {
      const { w, v } = SCENARIOS[name].build();
      const first = maxSpeedSteps(w, v)[0];
      return first.kind === 'limp' ? first.cause : first.kind;
    };
    expect(cause('stock')).toBe('chassis');
    expect(cause('bare')).toBe('noEngine');
    expect(cause('brokenEngine')).toBe('brokenEngine');
    expect(cause('stalled')).toBe('stalled');
  });

  it('gun draw ignores broken guns, and a broken or missing engine gives no capacity', () => {
    const { v } = SCENARIOS.brokenGun.build();
    const one = SCENARIOS.stock.build().v;
    expect(gunDraw(v)).toBeGreaterThan(0);
    const both = base(['stockEngine', 'mg', 'mg']).v;
    expect(gunDraw(v)).toBeCloseTo(gunDraw(both) / 2);
    expect(gunDraw(one)).toBe(0);
    expect(workingEngineCapacity(v)).toBe((PARTS.stockEngine as EngineDef).capacity);
    expect(workingEngineCapacity(SCENARIOS.bare.build().v)).toBeNull();
    expect(workingEngineCapacity(SCENARIOS.brokenEngine.build().v)).toBeNull();
  });
});

describe('the acceleration scale', () => {
  const rules = RULES as { accelScale: number };
  const stats = (overdrive: boolean, parts: string[]) => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', parts, { x: 40, y: 40 });
    w.player.vehicleId = v.id;
    w.player.ranks.driving = 1;
    w.player.overdrive = overdrive;
    w.player.fuel = 999;
    return vehicleStats(w, v);
  };
  const withScale = <T>(scale: number, run: () => T): T => {
    const saved = rules.accelScale;
    rules.accelScale = scale;
    try {
      return run();
    } finally {
      rules.accelScale = saved;
    }
  };

  it.each([false, true])('scales powered acceleration alone, with overdrive %s', (overdrive) => {
    const full = withScale(0.6, () => stats(overdrive, ['stockEngine']));
    const half = withScale(0.3, () => stats(overdrive, ['stockEngine']));
    expect(half.accel).toBeCloseTo(full.accel / 2);
    expect(half.maxSpeed).toBe(full.maxSpeed);
    expect(half.brake).toBe(full.brake);
    expect(half.turnSlow).toBe(full.turnSlow);
    expect(half.turnFast).toBe(full.turnFast);
    expect(half.reverseTurn).toBe(full.reverseTurn);
    expect(half.limpAccel).toBe(full.limpAccel);
  });

  it('leaves a truck without an engine as it was', () => {
    const full = withScale(0.6, () => stats(false, []));
    const half = withScale(0.3, () => stats(false, []));
    expect(half.accel).toBe(full.accel);
  });
});

describe('gunReach', () => {
  it('is the longest weapon range, and the arrive radius for a gunless truck', () => {
    const w = emptyWorld();
    const armed = addVehicle(w, 'scrapjaw', 'scout', ['mg', 'stockEngine'], { x: 40, y: 40 });
    const bare = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 50, y: 40 });
    expect(gunReach(w, armed)).toBe(Math.max(...vehicleStats(w, armed).weapons.map((mw) => mw.def.range)));
    expect(gunReach(w, bare)).toBe(RULES.arriveRadius);
  });
});

describe('the battery', () => {
  const truckWith = (parts: string[]) => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'hauler', ['stockEngine', ...parts], { x: 40, y: 40 });
    return { w, v, battery: mountedParts(v, 'utility').find((p) => p.defId === 'gunBattery') };
  };
  const effectOf = () => (PARTS.gunBattery as UtilityDef).effect as { power: number; fuel: number };

  it('adds its power to the gun capacity and its share to the fuel per tile while it works', () => {
    const plain = truckWith([]);
    const { w, v } = truckWith(['gunBattery']);
    expect(workingEngineCapacity(v)! - workingEngineCapacity(plain.v)!).toBeCloseTo(effectOf().power);
    expect(plainFuelPerTile(w, v) / plainFuelPerTile(plain.w, plain.v)).toBeCloseTo(1 + effectOf().fuel);
  });

  it('two batteries add twice', () => {
    const plain = truckWith([]);
    const { w, v } = truckWith(['gunBattery', 'gunBattery']);
    expect(workingEngineCapacity(v)! - workingEngineCapacity(plain.v)!).toBeCloseTo(2 * effectOf().power);
    expect(plainFuelPerTile(w, v) / plainFuelPerTile(plain.w, plain.v)).toBeCloseTo(1 + 2 * effectOf().fuel);
  });

  it('a worn battery adds less power', () => {
    const plain = truckWith([]);
    const { v, battery } = truckWith(['gunBattery']);
    battery!.wear = 3;
    const added = workingEngineCapacity(v)! - workingEngineCapacity(plain.v)!;
    expect(added).toBeGreaterThan(0);
    expect(added).toBeLessThan(effectOf().power);
  });

  it('a broken battery gives no power and costs no fuel', () => {
    const plain = truckWith([]);
    const { w, v, battery } = truckWith(['gunBattery']);
    battery!.hp = 0;
    expect(workingEngineCapacity(v)).toBeCloseTo(workingEngineCapacity(plain.v)!);
    expect(plainFuelPerTile(w, v)).toBeCloseTo(plainFuelPerTile(plain.w, plain.v));
  });
});

describe('steady stats for one decision', () => {
  it('gives the same stats as a fresh read, to copies that only moved, and fresh stats to a truck with other items', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['mg', 'stockEngine'], { x: 40, y: 40 });
    const fresh = vehicleStats(w, v);
    const moved = { ...v, pos: { x: 50, y: 44 }, heading: 1, speed: 3 };
    const stripped = { ...v, items: v.items.filter((it) => it.kind !== 'part' || it.part.defId !== 'mg') };
    const read = withSteadyStats(w, () => ({ first: vehicleStats(w, v), moved: vehicleStats(w, moved), drive: driveStats(w, moved), stripped: vehicleStats(w, stripped) }));
    expect(read.first).toEqual(fresh);
    expect(read.moved).toBe(read.first);
    expect(read.drive).toEqual(driveStats(w, v));
    expect(read.stripped.weapons).toHaveLength(0);
    expect(vehicleStats(w, v)).not.toBe(read.first);
  });

  it('refuses to answer for a later turn than the one it began on', () => {
    const w = emptyWorld();
    const v = addVehicle(w, 'scrapjaw', 'scout', ['stockEngine'], { x: 40, y: 40 });
    expect(() => withSteadyStats(w, () => {
      w.turn += 1;
      return driveStats(w, v);
    })).toThrow(/turn/);
  });
});
