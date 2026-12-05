import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readSessionShape(dist, tier) {
  const shapes = JSON.parse(readFileSync(join(dist, 'memory-budgets.json'), 'utf8'));
  if (!shapes[tier]) throw new Error(`${dist}/memory-budgets.json has no ${tier} session shape; it has ${Object.keys(shapes).join(', ')}`);
  return shapes[tier];
}
