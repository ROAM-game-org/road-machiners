import { ROAD_CLASS_MAX_SHOULDER } from '../data/roads';
import { deckAt, ICARUS_DECKS } from './bridge';
import { ROAD_INDEX } from './road-index';
import type { Vec } from './vec';

const DECK_PROBES: readonly Vec[] = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => ({ x: x * (ROAD_CLASS_MAX_SHOULDER + 0.5), y: y * (ROAD_CLASS_MAX_SHOULDER + 0.5) })));

export function onShoulder(c: Vec): boolean {
  if (ROAD_INDEX.edgeWithin(c.x, c.y, ROAD_CLASS_MAX_SHOULDER) === Infinity) return false;
  return !DECK_PROBES.some((o) => deckAt(ICARUS_DECKS, c.x + o.x, c.y + o.y) !== null);
}
