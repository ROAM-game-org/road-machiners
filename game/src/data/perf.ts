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
