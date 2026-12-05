import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readMemoryBudgets(dist, tier) {
  const budgets = JSON.parse(readFileSync(join(dist, 'memory-budgets.json'), 'utf8'));
  if (!budgets[tier]) throw new Error(`${dist}/memory-budgets.json has no ${tier} budgets; it has ${Object.keys(budgets).join(', ')}`);
  return budgets[tier];
}
