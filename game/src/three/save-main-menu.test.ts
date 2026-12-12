import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyWorld } from '../sim/testkit';
import { GameSaves, SAVE_HELD_NOTE, SAVE_KEY, saveStore, type Run } from './save';
import { memoryBackend, SaveSlots } from './save-db';
import { pendingRequest as takeBootRequest } from './start-attempt';
import type { RunLog } from './run-log';

const reloads = vi.hoisted(() => vi.fn());
vi.mock('./crash', async (original) => ({ ...(await original<typeof import('./crash')>()), reloadPage: reloads }));

function memoryStorage(): Storage {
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

const flushed: string[] = [];
const log = { flush: async () => { flushed.push('log'); } } as unknown as RunLog;

beforeEach(() => {
  reloads.mockClear();
  flushed.length = 0;
});

describe('Main menu', () => {
  it('writes the running playthrough Autosave from the given world, then reloads into the start menu', async () => {
    const slots = new SaveSlots(memoryBackend(), new Map());
    const session = memoryStorage();
    const store = saveStore(slots, log, session, () => ({ ...emptyWorld(), turn: 37 }), 'run-a', 3);

    expect(store.mainMenu()).toBe(true);
    await vi.waitFor(() => expect(reloads).toHaveBeenCalledOnce());

    expect(slots.ids()).toEqual(['auto-run-a']);
    expect((slots.get('auto-run-a') as { world: { turn: number }; runId: string })).toMatchObject({ runId: 'run-a', world: { turn: 37 } });
    expect(flushed).toEqual(['log']);
    expect(takeBootRequest(session, SAVE_KEY)).toBe('menu');
  });

  it('does not touch another playthrough Autosave', () => {
    const slots = new SaveSlots(memoryBackend(), new Map());
    slots.put('auto-run-b', { savedAt: 1, runId: 'run-b', world: { turn: 5 } });
    saveStore(slots, log, memoryStorage(), () => emptyWorld(), 'run-a', 3).mainMenu();
    expect(slots.get('auto-run-b')).toEqual({ savedAt: 1, runId: 'run-b', world: { turn: 5 } });
  });

  it('writes nothing and stays when saves are held, and gives the held note as the reason', () => {
    vi.stubGlobal('window', { sessionStorage: memoryStorage() });
    const slots = new SaveSlots(memoryBackend(), new Map());
    const notes: unknown[] = [];
    const run: Run = { slots, runId: 'run-a', log, mapHash: 'm', importSave: vi.fn() };
    const saves = new GameSaves(run, (text) => notes.push(text), () => {});
    const actions = saves.menuActions(() => emptyWorld());
    expect(actions.mainMenuReason()).toBeNull();

    saves.noteError();
    expect(actions.mainMenuReason()).toBe(SAVE_HELD_NOTE);
    actions.mainMenu();

    expect(slots.ids()).toEqual([]);
    expect(reloads).not.toHaveBeenCalled();
    expect(notes).toEqual([SAVE_HELD_NOTE]);
    vi.unstubAllGlobals();
  });
});
