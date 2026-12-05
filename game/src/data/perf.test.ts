import { describe, expect, it } from 'vitest';
import { MEMORY_CATEGORIES } from '../memory-ledger';
import { HANDHELD_KILLS, HANDHELD_LIMIT_SHARE, SESSION_SHAPES, type MemoryTierId } from './perf';

const CEILINGS_MB: Record<MemoryTierId, Record<string, number>> = {
  desktop: { gpu: 600, arrays: 300, sound: 300, worker: 250 },
  handheld: { gpu: 600, arrays: 250, sound: 300, worker: 250 },
};

function totalOf(tier: MemoryTierId): number {
  return MEMORY_CATEGORIES.reduce((sum, category) => sum + SESSION_SHAPES[tier].budgetsMb[category], 0);
}

describe('the memory shape', () => {
  it('keeps the handheld budgets within the limit share of the smallest handheld death', () => {
    const smallest = Math.min(...HANDHELD_KILLS.map((kill) => kill.totalMb));

    if (HANDHELD_KILLS.length > 0) expect(totalOf('handheld')).toBeLessThanOrEqual(smallest * HANDHELD_LIMIT_SHARE);
    expect(HANDHELD_LIMIT_SHARE).toBeLessThanOrEqual(0.8);
  });

  it('never raises a budget over its pinned ceiling', () => {
    for (const tier of Object.keys(CEILINGS_MB) as MemoryTierId[])
      for (const category of MEMORY_CATEGORIES) expect(SESSION_SHAPES[tier].budgetsMb[category], `${tier} ${category}`).toBeLessThanOrEqual(CEILINGS_MB[tier][category]);
  });

  it('gives a handheld less than a desktop in every category', () => {
    for (const category of MEMORY_CATEGORIES) expect(SESSION_SHAPES.handheld.budgetsMb[category]).toBeLessThanOrEqual(SESSION_SHAPES.desktop.budgetsMb[category]);
  });
});
