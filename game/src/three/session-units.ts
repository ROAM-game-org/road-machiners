import type { SessionShape } from '../data/perf';
import { longestSong, referencePixels, unitsOf, type SessionUnits } from '../session-budget';
import { sessionTier } from './memory-tier';
import { groundSide } from './render/terrain';

export type ScreenSize = { width: number; height: number };

export function sessionUnits(shape: SessionShape, mapSide: number, screen: ScreenSize, devicePixelRatio: number): SessionUnits {
  const ratio = Math.min(devicePixelRatio, shape.pixelRatioCap);
  const drawn = Math.max(referencePixels(shape), screen.width * screen.height * ratio * ratio);
  return unitsOf(shape, mapSide, groundSide(mapSide, sessionTier()), longestSong(), drawn);
}
