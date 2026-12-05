import { MEMORY_TIERS, type MemoryTier, type MemoryTierId } from '../data/perf';

export function memoryTier(media: (query: string) => boolean, touchPoints: number, params: URLSearchParams): MemoryTierId {
  if (params.get('tier') === 'handheld') return 'handheld';
  return media('(pointer: coarse)') && touchPoints > 0 ? 'handheld' : 'desktop';
}

let session: MemoryTierId = 'desktop';

export function installMemoryTier(tier: MemoryTierId): MemoryTier {
  session = tier;
  return MEMORY_TIERS[tier];
}

export function sessionTier(): MemoryTierId {
  return session;
}

export function sessionShape(): MemoryTier {
  return MEMORY_TIERS[session];
}
