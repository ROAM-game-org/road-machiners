import type { MemoryTierId, SessionShape } from '../src/data/perf';

export function sourceSessionShape(tier: string): SessionShape;
export function tierOfUrl(url: string): MemoryTierId;
