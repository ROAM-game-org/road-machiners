import { ROAD_CLASS_MAX_HALF } from "../../data/roads";
import { REGION } from '../../data/region';
import { describe, expect, it } from 'vitest';
import { tileAt } from '../terrain';
import { addVehicle, editableTerrain, emptyWorld, npcBrain } from '../testkit';
import { NPCS } from '../../data/npcs';
import type { GameEvent, World } from '../types';
import { emptyHidden } from '../salvage';
import { measuredRewardTurns, lootTargetOf, searchEffort, worldLine, type TruckSnap, type TurnLine } from './turn-log';
import { EFFORT } from '../../data/market';

function sandWithOneRoadTile(): World {
  const w = emptyWorld();
  const terrain = editableTerrain(w);
  terrain.types.fill('sand');
  terrain.types[tileAt(terrain, { x: 40, y: 40 })] = 'road';
  w.turn = 100;
  return w;
}

function snapOf(w: World, id: string): TruckSnap {
  const trucks = worldLine(w, [])?.trucks;
  if (!trucks) throw new Error(`Turn ${w.turn} wrote no snapshot`);
  const snap = trucks.find((s) => s.id === id);
  if (!snap) throw new Error(`No snapshot of ${id}`);
  return snap;
}

describe('world log snapshot', () => {
  it('marks a truck on a road tile as on road and one on open ground as off it', () => {
    const w = sandWithOneRoadTile();
    const onRoad = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 40.5, y: 40.5 });
    const offRoad = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 50.5, y: 40.5 });

    expect(snapOf(w, onRoad.id).onRoad).toBe(true);
    expect(snapOf(w, offRoad.id).onRoad).toBe(false);
  });

  it('records the gap to the nearest road edge, rounded and capped at 20 tiles', () => {
    const w = sandWithOneRoadTile();
    const [a, b] = REGION.roads[0];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const at = (gap: number) => ({ x: a.x - ((b.y - a.y) / len) * (ROAD_CLASS_MAX_HALF + gap), y: a.y + ((b.x - a.x) / len) * (ROAD_CLASS_MAX_HALF + gap) });
    const on = addVehicle(w, 'scrapjaw', 'buggy', [], { ...a });
    const near = addVehicle(w, 'scrapjaw', 'buggy', [], at(8));
    const far = addVehicle(w, 'scrapjaw', 'buggy', [], at(60));
    expect(snapOf(w, on.id).roadGap).toBe(0);
    expect(snapOf(w, near.id).roadGap).toBeGreaterThan(0);
    expect(snapOf(w, near.id).roadGap).toBeLessThanOrEqual(8);
    expect(snapOf(w, far.id).roadGap).toBe(20);
  });
});

function line(t: number, ev: string[] = [], ledger: TurnLine['ledger'] = {}): TurnLine {
  return { t, pos: [0, 0], money: 0, nw: 0, fuel: 0, sup: 0, heat: 0, chassis: 'scout', speed: 0, v: 0, state: 'active', goods: {}, parts: [], contracts: [], order: null, job: null, flags: [], call: null, foes: [], ledger, ev };
}

describe('search effort from a turn log', () => {
  it('counts each search from accept to its end, and the running costs per turn', () => {
    const lines = [
      line(1, ['contract accepted search'], { fuel: -10 }),
      line(101, ['contract fulfilled search'], { repairs: -20 }),
      line(201, ['contract done search', 'money 9200 contract'], { supplies: -6, contracts: 9200 }),
      line(301, ['contract accepted search']),
      line(901, ['contract failed search']),
      line(950, ['contract accepted haul', 'contract accepted search']),
      line(1000),
    ];
    expect(searchEffort(lines)).toEqual({
      accepted: 3, claimed: 1, failed: 1, lapsed: 0, open: 1, efforts: [200], searchTurns: 200 + 600 + 50, runningCost: 36 / 7, turns: 7,
    });
  });

  it('sets the reward from effort, running cost and the tier 1 wage', () => {
    expect(measuredRewardTurns(246, 0.253 * 100)).toBe(Math.round((246 * (25.3 + EFFORT.wage[1])) / EFFORT.wage[1] / 10) * 10);
  });
});

describe('raider aims in the world log', () => {
  it('names the player as the target of a raider that turns to flee from it', () => {
    const w = sandWithOneRoadTile();
    const raider = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 50.5, y: 40.5 });
    raider.brain = npcBrain('buggy', { x: 50, y: 40 }, NPCS.buggy.traits);
    raider.brain.goals.push({ kind: 'flee', targetId: 'player', destination: null, phase: 'travel', reason: 'avoidCostlyFight' });
    const events: GameEvent[] = [{ t: 'activity', vehicle: raider.id, previous: 'raid', activity: 'flee', reason: 'avoidCostlyFight' }];

    expect(worldLine(w, events)?.aims).toEqual([{ vehicle: raider.id, activity: 'flee', target: 'player', reason: 'avoidCostlyFight' }]);
  });

  it('writes no aims for activities that are not an aim at a truck', () => {
    const w = sandWithOneRoadTile();
    const raider = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 50.5, y: 40.5 });
    const events: GameEvent[] = [{ t: 'activity', vehicle: raider.id, previous: 'raid', activity: 'muster', reason: 'musterCrew' }];

    expect(worldLine(w, events)?.aims).toBeUndefined();
  });
});

describe('loot aims in the world log', () => {
  it('tags a scavenge aim with the kind of what it targets', () => {
    const w = sandWithOneRoadTile();
    const empty = { goods: {}, parts: [], fuel: 0, supplies: 0 };
    const stock = (id: string, extra = {}) => ({ id, pos: { x: 50, y: 40 }, radius: 1, hidden: emptyHidden(), ...empty, ...extra });
    w.salvage = [stock('old-hulks-x1'), stock('wreck-truck7'), stock('wreck12'), stock('pile-1', { pile: { turn: 0 } })] as never;
    const knocked = addVehicle(w, 'independent', 'scout', [], { x: 52, y: 40 });
    expect(lootTargetOf(w, 'old-hulks-x1')).toBe('old');
    expect(lootTargetOf(w, 'wreck12')).toBe('road');
    expect(lootTargetOf(w, 'wreck-truck7')).toBe('truckWreck');
    expect(lootTargetOf(w, 'pile-1')).toBe('pile');
    expect(lootTargetOf(w, knocked.id)).toBe('truck');
    expect(lootTargetOf(w, 'nothing')).toBeNull();
    expect(lootTargetOf(w, null)).toBeNull();
  });

  it('logs the loot kind on scavenge aims only', () => {
    const w = sandWithOneRoadTile();
    const npc = addVehicle(w, 'independent', 'scout', [], { x: 50.5, y: 40.5 });
    npc.brain = npcBrain('scavenger', { x: 50, y: 40 }, ['scavenger']);
    w.salvage = [{ id: 'old-hulks-x1', pos: { x: 50, y: 40 }, radius: 1, goods: {}, parts: [], hidden: emptyHidden() }];
    npc.brain.goals.push({ kind: 'scavenge', targetId: 'old-hulks-x1', destination: { x: 50, y: 40 }, phase: 'travel', reason: 'searchOldHulks' });
    const events: GameEvent[] = [{ t: 'activity', vehicle: npc.id, previous: null, activity: 'scavenge', reason: 'searchOldHulks' }];
    expect(worldLine(w, events)?.aims).toEqual([{ vehicle: npc.id, activity: 'scavenge', target: 'old-hulks-x1', reason: 'searchOldHulks', loot: 'old' }]);
  });
});

describe('loot left in the world log', () => {
  it('counts a stocked old spot under old and skips an empty road wreck', () => {
    const w = sandWithOneRoadTile();
    const empty = { goods: {}, parts: [], fuel: 0, supplies: 0 };
    w.salvage = [];
    w.salvage.push({ id: 'old-homestead-ruin-1', pos: { x: 60, y: 60 }, radius: 3, goods: { scrap: 2 }, parts: [], fuel: 0, supplies: 0, hidden: { ...empty, goods: { meds: 1 } } });
    w.salvage.push({ id: 'wreck7', pos: { x: 70, y: 70 }, radius: 3, goods: {}, parts: [], fuel: 0, supplies: 0, hidden: empty });

    const loot = worldLine(w, [])?.loot;

    expect(loot?.old).toEqual({ stocks: 1, value: Math.round((2 * 6.33 + 23.33) * 10) / 10 });
    expect(loot?.road).toEqual({ stocks: 0, value: 0 });
    expect(worldLine({ ...w, turn: 101 }, [{ t: 'activity', vehicle: 'x', previous: null, activity: 'wait', reason: 'idle' } as GameEvent])?.loot).toBeUndefined();
  });
});
