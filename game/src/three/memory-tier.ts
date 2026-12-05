import type { MemoryTierId } from '../data/perf';

export function memoryTier(media: (query: string) => boolean, touchPoints: number, params: URLSearchParams): MemoryTierId {
  if (params.get('tier') === 'handheld') return 'handheld';
  return media('(pointer: coarse)') && touchPoints > 0 ? 'handheld' : 'desktop';
}
