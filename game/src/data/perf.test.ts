import { describe, expect, it } from 'vitest';
import { MEMORY_CATEGORIES } from '../memory-ledger';
import { HANDHELD_KILLS, HANDHELD_LIMIT_SHARE, MEMORY_TIERS, type MemoryTierId } from './perf';

const CEILINGS_MB: Record<MemoryTierId, Record<string, number>> = {
  desktop: { gpu: 1500, arrays: 700, sound: 400, worker: 600 },
  handheld: { gpu: 600, arrays: 250, sound: 300, worker: 250 },
};

function totalOf(tier: MemoryTierId): number {
  return MEMORY_CATEGORIES.reduce((sum, category) => sum + MEMORY_TIERS[tier].budgetsMb[category], 0);
}

describe('the memory shape', () => {
  it('keeps the handheld budgets within the limit share of the smallest handheld death', () => {
    const smallest = Math.min(...HANDHELD_KILLS.map((kill) => kill.totalMb));

    if (HANDHELD_KILLS.length > 0) expect(totalOf('handheld')).toBeLessThanOrEqual(smallest * HANDHELD_LIMIT_SHARE);
    expect(HANDHELD_LIMIT_SHARE).toBeLessThanOrEqual(0.8);
  });

  it('never raises a budget over its pinned ceiling', () => {
    for (const tier of Object.keys(CEILINGS_MB) as MemoryTierId[])
      for (const category of MEMORY_CATEGORIES) expect(MEMORY_TIERS[tier].budgetsMb[category], `${tier} ${category}`).toBeLessThanOrEqual(CEILINGS_MB[tier][category]);
  });

  it('gives a handheld less than a desktop in every category', () => {
    for (const category of MEMORY_CATEGORIES) expect(MEMORY_TIERS.handheld.budgetsMb[category]).toBeLessThanOrEqual(MEMORY_TIERS.desktop.budgetsMb[category]);
  });
});
