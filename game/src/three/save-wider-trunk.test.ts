import { describe, expect, it } from 'vitest';
import { TEST_MAP } from '../test/map';
import { loadWorld } from './save';
import { memoryBackend, SaveSlots } from './save-db';
import OLD_ROAMING from './save-fixtures/anchors/2-150-roaming.json';

describe('a Roaming save made before the 4-lane trunk road', () => {
  it('loads on the rebaked map and awards nothing', () => {
    const slots = new SaveSlots(memoryBackend(), new Map());
    slots.put('auto', { ...OLD_ROAMING, savedAt: 1000, runId: 'run-old' });
    const saved = OLD_ROAMING as unknown as { world: { player: { xp: unknown; money: number } } };

    const world = loadWorld(slots, 'auto', TEST_MAP);

    expect(world).not.toBeNull();
    expect(world!.events).toEqual([]);
    expect(world!.player.money).toEqual(saved.world.player.money);
    expect(world!.player.xp).toEqual(saved.world.player.xp);
  });
});
