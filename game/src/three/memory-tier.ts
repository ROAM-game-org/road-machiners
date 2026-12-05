import { SESSION_SHAPES, type SessionShape, type MemoryTierId } from '../data/perf';

export function memoryTier(media: (query: string) => boolean, touchPoints: number, params: URLSearchParams): MemoryTierId {
  if (params.get('tier') === 'handheld') return 'handheld';
  return media('(pointer: coarse)') && touchPoints > 0 ? 'handheld' : 'desktop';
}

let session: MemoryTierId = 'desktop';

export function installMemoryTier(tier: MemoryTierId): SessionShape {
  session = tier;
  return SESSION_SHAPES[tier];
}

export function sessionTier(): MemoryTierId {
  return session;
}

export function sessionShape(): SessionShape {
  return SESSION_SHAPES[session];
}
