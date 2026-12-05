import { describe, expect, it } from 'vitest';
import { MEMORY_CATEGORIES } from '../memory-ledger';
import { HANDHELD_KILLS, HANDHELD_LIMIT_SHARE, SESSION_SHAPES, type MemoryTierId } from './perf';

function totalOf(tier: MemoryTierId): number {
  return MEMORY_CATEGORIES.reduce((sum, category) => sum + SESSION_SHAPES[tier].budgetsMb[category], 0);
}

describe('the memory shape', () => {
  it('keeps the handheld budgets within the limit share of the smallest handheld death', () => {
    const smallest = Math.min(...HANDHELD_KILLS.map((kill) => kill.totalMb));

    if (HANDHELD_KILLS.length > 0) expect(totalOf('handheld')).toBeLessThanOrEqual(smallest * HANDHELD_LIMIT_SHARE);
    expect(HANDHELD_LIMIT_SHARE).toBeLessThanOrEqual(0.8);
  });
});
