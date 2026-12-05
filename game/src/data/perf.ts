import type { MemoryCategory } from '../memory-ledger';

const LONE_THINK_EVERY = 4;

export const PERF = {
  liveMargin: 40,
  farFireReachInRanges: 2,
  lone: { every: LONE_THINK_EVERY, playerReach: 300 },
  stream: { budgetMs: 4, leadTiles: 32 },
  boot: { modelsAtOnce: 6 },
  routes: { idleSliceMs: 8 },
  autoScale: { factors: [1, 0.85, 0.7, 0.5], windowMs: 1000, minFrames: 20, slowestFrameMs: 1000 / 60, gpuBoundShare: 0.75, raiseRoomShare: 0.6, holdMs: 30_000, pendingQueriesLimit: 30 },
};

export type MemoryTierId = 'desktop' | 'handheld';

export type ShadowDefault = 'full' | 'low';

export type MemoryTier = {
  groundSideDivisor: 1 | 2;
  shadowDefault: ShadowDefault;
  pixelRatioCap: number;
  budgetsMb: Record<MemoryCategory, number>;
};

export type HandheldKill = { build: string; report: number; step: string; totalMb: number };

export const MEMORY_TIERS: Record<MemoryTierId, MemoryTier> = {
  desktop: {
    groundSideDivisor: 1,
    shadowDefault: 'full',
    pixelRatioCap: Infinity,
    budgetsMb: { gpu: 1500, arrays: 700, sound: 400, worker: 600 },
  },
  handheld: {
    groundSideDivisor: 2,
    shadowDefault: 'low',
    pixelRatioCap: 2,
    budgetsMb: { gpu: 600, arrays: 250, sound: 300, worker: 250 },
  },
};

export const HANDHELD_KILLS: readonly HandheldKill[] = [];

export const HANDHELD_LIMIT_SHARE = 0.8;
