import { SESSION_SHAPES, type MemoryTierId } from '../data/perf';
import { declaredPeakMb, fitOf, longestSong, referencePixels, unitsOf, type SessionUnits } from '../session-budget';
import { groundSide } from './render/terrain';

export type ScreenSize = { width: number; height: number };

export function sessionUnits(tier: MemoryTierId, mapSide: number, screen: ScreenSize, devicePixelRatio: number): SessionUnits {
  const shape = SESSION_SHAPES[tier];
  const ratio = Math.min(devicePixelRatio, shape.pixelRatioCap);
  const drawn = Math.max(referencePixels(shape), screen.width * screen.height * ratio * ratio);
  return unitsOf(shape, mapSide, groundSide(mapSide, tier), longestSong(), drawn);
}

export function declaredShapeMb(tier: MemoryTierId, mapSide: number, screen: ScreenSize, devicePixelRatio: number): number {
  return declaredPeakMb(fitOf(SESSION_SHAPES[tier], sessionUnits(tier, mapSide, screen, devicePixelRatio)));
}
