import { describe, expect, it, vi } from 'vitest';
import { resolve } from '../text/resolve';
import { autosaveOf, autosaveSlot, envelopeRunId, hasListedSave, isSlotId, listSaves, manualSlots, requestBoot, savedGroups, slotKey, slotLabel, takeBootRequest } from './save-slots';
import { memoryBackend, SaveSlots } from './save-db';

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

const save = (turn: number, savedAt?: number, mode = 'roaming') => ({ format: { major: 2, minor: 3 }, savedAt, world: { turn, setup: { mode } } });
const makeSlots = () => new SaveSlots(memoryBackend(), new Map());

describe('save slots', () => {
  it('keeps the old key for the autosave and adds the slot to the others', () => {
    expect(slotKey('roam.save', 'auto')).toBe('roam.save');
    expect(slotKey('roam.save', 'day')).toBe('roam.save:day');
    expect(slotKey('roam.save.factory', 'slot2')).toBe('roam.save.factory:slot2');
  });

  it('lists the autosaves first, then the manual slots, with labels', () => {
    expect(manualSlots(3)).toEqual(['slot1', 'slot2', 'slot3']);
    expect(['auto', 'day', 'auto-abc', 'day-abc', 'slot3'].map((s) => resolve(slotLabel(s as 'auto'), 'en'))).toEqual(['Autosave', 'Day start', 'Autosave', 'Day start', 'Slot 3']);
    expect(resolve(slotLabel('slot3'), 'ru')).toBe('Ячейка 3');
  });

  it('lists filled slots newest first, counts a missing savedAt as 0 and flags an unreadable row', () => {
    const slots = makeSlots();
    slots.put('auto-r1', { ...save(40), runId: 'r1' });
    slots.put('slot1', save(30, 500));
    slots.put('slot2', '{');
    slots.put('day-r2', { ...save(20, 900, 'furyRoad'), runId: 'r2' });
    slots.put('slot9', save(1, 5));
    slots.put('auto', save(2, 7));

    expect(listSaves(slots, 3)).toEqual([
      { slot: 'day-r2', savedAt: 900, turn: 20, mode: 'chaosHighway', run: 'r2' },
      { slot: 'slot1', savedAt: 500, turn: 30, mode: 'roaming', run: null },
      { slot: 'auto-r1', savedAt: 0, turn: 40, mode: 'roaming', run: 'r1' },
      { slot: 'slot2', savedAt: 0, turn: null, mode: null, run: null },
    ]);
    expect(listSaves(makeSlots(), 3)).toEqual([]);
  });

  it('names an autosave slot after its playthrough and refuses a run id that does not fit', () => {
    expect(autosaveSlot('auto', 'abc_-9')).toBe('auto-abc_-9');
    expect(autosaveOf('day-legacy--5')).toEqual({ kind: 'day', runId: 'legacy--5' });
    expect(autosaveOf('auto')).toBeNull();
    expect(() => autosaveSlot('auto', '../x')).toThrow('cannot name an autosave slot');
    expect(() => autosaveSlot('day', '')).toThrow();
    expect(() => autosaveSlot('day', 'a'.repeat(65))).toThrow();
    expect(['auto', 'day', 'slot3', 'auto-ab', 'day-a.b', 'auto-', 'slot0'].map(isSlotId)).toEqual([true, true, true, true, false, false, false]);
    expect(envelopeRunId({ runId: 'a b' })).toBeNull();
    expect(envelopeRunId({ world: { seed: -5 } })).toBe('legacy--5');
  });

  it('groups saves by playthrough, newest group first, with an unnamed save alone', () => {
    const info = (slot: string, savedAt: number, run: string | null) => ({ slot: slot as 'auto', savedAt, turn: 1, mode: null, run });
    const groups = savedGroups([info('auto-b', 90, 'b'), info('slot1', 80, 'a'), info('auto-a', 70, 'a'), info('slot2', 60, null), info('slot3', 50, null), info('day-b', 100, 'b')]);
    expect(groups.map((group) => group.map((i) => i.slot))).toEqual([['day-b', 'auto-b'], ['slot1', 'auto-a'], ['slot2'], ['slot3']]);
  });

  it('accepts the menu boot request', () => {
    const session = makeStorage();
    requestBoot(session, 'roam.save', 'menu');
    expect(takeBootRequest(session, 'roam.save')).toBe('menu');
  });

  it('removes the boot request when it is read', () => {
    const session = makeStorage();
    expect(takeBootRequest(session, 'roam.save')).toBeNull();
    requestBoot(session, 'roam.save', 'slot2');
    expect(takeBootRequest(session, 'roam.save')).toBe('slot2');
    expect(takeBootRequest(session, 'roam.save')).toBeNull();
  });

  it('throws on an unknown boot request', () => {
    const session = makeStorage();
    session.setItem('roam.save.boot', 'bogus');
    expect(() => takeBootRequest(session, 'roam.save')).toThrow(/bogus/);
  });

  it('carries a new game setup through the reload exactly once, with its exact values', () => {
    const session = makeStorage();
    const setup = { mode: 'roaming' as const, settings: { damage: 1.5, fuelUse: 2, supplyUse: 0.75, enemyGearGrowth: 1 } };
    requestBoot(session, 'roam.save', { new: setup, intro: false });

    expect(takeBootRequest(session, 'roam.save')).toEqual({ new: setup, intro: false });
    expect(takeBootRequest(session, 'roam.save')).toBeNull();
  });

  it('refuses a new game request that does not say whether the intro plays', () => {
    const session = makeStorage();
    session.setItem('roam.save.boot', JSON.stringify({ new: { mode: 'roaming', settings: { damage: 1, fuelUse: 1, supplyUse: 1, enemyGearGrowth: 1 } } }));

    expect(() => takeBootRequest(session, 'roam.save')).toThrow(/intro/);
  });

  it('carries a road boot of a slot through the reload exactly once', () => {
    const session = makeStorage();
    requestBoot(session, 'roam.save', { slot: 'auto', reason: 'road' });

    expect(takeBootRequest(session, 'roam.save')).toEqual({ slot: 'auto', reason: 'road' });
    expect(takeBootRequest(session, 'roam.save')).toBeNull();
  });

  it.each([
    ['a setting out of bounds', JSON.stringify({ new: { mode: 'roaming', settings: { damage: 5, fuelUse: 1, supplyUse: 1, enemyGearGrowth: 1 } } })],
    ['broken JSON', '{"new":'],
    ['a road boot of no slot', JSON.stringify({ slot: 'garage', reason: 'road' })],
    ['JSON with no new game', JSON.stringify({ old: 1 })],
    ['the old plain new request', 'new'],
  ])('removes a request with %s and throws', (_, value) => {
    const session = makeStorage();
    session.setItem('roam.save.boot', value);

    expect(() => takeBootRequest(session, 'roam.save')).toThrow();
    expect(session.getItem('roam.save.boot')).toBeNull();
  });
});

describe('hasListedSave', () => {
  it('answers without copying any saved game', async () => {
    const slots = makeSlots();
    const copies = vi.spyOn(slots, 'get');
    expect(hasListedSave(slots, 3)).toBe(false);
    await slots.put(autosaveSlot('auto', 'run-a'), { savedAt: 1, world: { turn: 1 } });
    expect(hasListedSave(slots, 3)).toBe(true);
    expect(copies).not.toHaveBeenCalled();
  });
});
