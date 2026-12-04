import { describe, expect, it } from 'vitest';
import FORMAT_2_138 from './save-fixtures/format-2-138.json';
import { START_KITS } from '../data/start';
import { TEST_MAP } from '../test/map';
import { playerVehicle } from '../sim/damage';
import { setThinning } from '../sim/fidelity';
import { watchStalls } from '../sim/npc-watchdog';
import { defaultSetup } from '../sim/settings';
import { addVehicle, npcBrain } from '../sim/testkit';
import { newWorld } from '../sim/world';
import { loadWorld, saveOf } from './save';
import { memoryBackend, SaveSlots } from './save-db';
import { FOLDED_AND_TINY_STEPS as TINY_STEPS, type SavedJson } from './save-migrations';

const rateStep = TINY_STEPS.find((s) => s.name === 'withProgressRate')!;

describe('save migration withProgressRate, a stall record may name its think rate', () => {
  it('leaves the world as it was', () => {
    expect(rateStep.step(structuredClone(FORMAT_2_138) as SavedJson)).toEqual(FORMAT_2_138);
  });
});

describe('a stall record across a save', () => {
  it('load gives back the same record and awards nothing', () => {
    setThinning(true);
    const w = newWorld(1337, START_KITS.standard, TEST_MAP, defaultSetup('roaming'));
    const me = playerVehicle(w);
    const truck = addVehicle(w, 'independent', 'scout', ['mg', 'stockEngine'], { x: me.pos.x + 400, y: me.pos.y });
    truck.brain = npcBrain('buggy', truck.pos, ['trader']);
    truck.brain.goals = [];
    watchStalls(w);
    setThinning(false);
    w.events = [];
    const slots = new SaveSlots(memoryBackend(), new Map());
    slots.put('auto', { ...saveOf(w), savedAt: 1000, runId: 'run-1' });
    const loaded = loadWorld(slots, 'auto', TEST_MAP)!;
    expect(loaded.vehicles.find((v) => v.id === truck.id)!.brain!.progress).toEqual(truck.brain.progress);
    expect(loaded.player.money).toBe(w.player.money);
    expect(loaded.player.xp).toBe(w.player.xp);
    expect(loaded.events).toEqual([]);
  });
});
