import { expect } from 'vitest';
import type { SessionBudget } from './session-budget';

export function expectNoOverruns(budget: SessionBudget): void {
  const lines = budget.overruns().map((overrun) => `${overrun.kind} ${overrun.owner} ${overrun.mb.toFixed(1)} MB at ${overrun.mark}`);
  expect(lines, 'session budget overruns').toEqual([]);
}
