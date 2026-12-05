import { SESSION_SHAPES } from '../src/data/perf.ts';

export function sourceSessionShape(tier) {
  if (!Object.hasOwn(SESSION_SHAPES, tier)) throw new Error(`SESSION_SHAPES has no ${tier} shape; it has ${Object.keys(SESSION_SHAPES).join(', ')}`);
  return SESSION_SHAPES[tier];
}

export function tierOfUrl(url) {
  return new URL(url).searchParams.get('tier') === 'handheld' ? 'handheld' : 'desktop';
}
