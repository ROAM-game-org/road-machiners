import type { SessionShape } from '../data/perf';
import { longestSong, unitsOf, type SessionUnits } from '../session-budget';
import { sessionTier } from './memory-tier';
import { groundSide } from './render/terrain';

export type ScreenSize = { width: number; height: number };

export function sessionUnits(shape: SessionShape, mapSide: number, screen: ScreenSize, devicePixelRatio: number): SessionUnits {
  const units = unitsOf(shape, mapSide, groundSide(mapSide, sessionTier()), longestSong());
  const ratio = Math.min(devicePixelRatio, shape.pixelRatioCap);
  return { ...units, screenPixels: Math.max(units.screenPixels, screen.width * screen.height * ratio * ratio) };
}
