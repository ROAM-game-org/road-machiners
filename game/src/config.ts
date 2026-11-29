
declare const __GAME_VERSION__: string;
export const GAME_VERSION = __GAME_VERSION__;

declare const __ERROR_REPORT_URL__: string;
declare const __ERROR_REPORT_BUILD__: string;
export const ERROR_REPORT_URL = __ERROR_REPORT_URL__;
export const ERROR_REPORT_BUILD = __ERROR_REPORT_BUILD__;

export const TOUCH = {
  slopPx: 10,
  longPressMs: 500,
};

export const PAD = {
  deadzone: 0.2,
  triggerAt: 0.5,
  holdMs: TOUCH.longPressMs,
  cursorPxPerS: 1100,
  cursorSlowNear: 0.4,
  snapPx: 36,
  panPxPerS: 900,
  scrollPxPerS: 900,
  zoomStep: 240,
  radialPick: 0.5,
  sampleMs: 8,
  targetRefreshMs: 150,
  worldRefreshMs: 500,
};

declare const __SFX_BYTES__: Record<string, number>;
export const SFX_BYTES = __SFX_BYTES__;
declare const __PUBLIC_HASHES__: Record<string, string>;
export const PUBLIC_HASHES = __PUBLIC_HASHES__;
declare const __PUBLIC_PACKS__: Record<string, { pack: string; offset: number; length: number }>;
export const PUBLIC_PACKS = __PUBLIC_PACKS__;
declare const __FEEDBACK_URL__: string;
export const FEEDBACK_URL = __FEEDBACK_URL__;

export const DOWNLOAD = { tries: 3, waitMs: [1000, 3000], stallMs: 20000 };

export const CONFIG = {
  startKit: 'arrival',
  seed: null as number | null,
  combatReadMs: 1100,
  playEaseMs: 350,
  callBeatMs: 500,
  turnStopMs: 1000,
  turnStopFolds: 3,
  fxFillScreens: 8,
  saveTurns: 20,
  saveSlots: 3,
  travelHoldMs: 250,
  travelFastSpeed: 4,
  travelSpeeds: [1, 2, 4, 8],
  turnPrepSamples: 5,
  fightPlanSettleMs: 400,
  playbackHitchMs: 250,
  questCharMs: 25,
  questWordMs: 125,
  questLineMs: 300,
  questPauseMs: 700,
};

export const PLAY_EASE = { stopMs: CONFIG.turnStopMs, startMs: CONFIG.playEaseMs, stopFolds: CONFIG.turnStopFolds };

export const OUTPOST_GATE = { slideSeconds: 2.5 };

export function steppedSpeedIndex(index: number, delta: 1 | -1): number {
  const next = index + delta;
  return next >= 0 && next < CONFIG.travelSpeeds.length ? next : index;
}
