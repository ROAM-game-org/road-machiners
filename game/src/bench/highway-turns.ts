import { createHash } from 'node:crypto';
import { takePerf, type PerfStat } from '../perf';
import { computePreview, computeTurn, driveSnapshotOf, type PreparedTurn } from '../phys/turn';
import { playerVehicle } from '../sim/damage';
import type { World } from '../sim/types';
import { highwayHostiles, highwaySceneCheck, laneAhead, lateStretchWorld } from './highway-scene';

export type HighwayTurns = { stretch: number; turnMs: number[]; previewMs: number[]; hostiles: number[]; shots: number; digest: string; timers: Record<string, PerfStat> };

const AIM_AHEAD_TILES = 40;
const TAIL_STEPS = 30;
const DIGEST_LENGTH = 16;

function driveAhead(world: World): World {
  const meId = world.player.vehicleId;
  const dest = laneAhead(world, AIM_AHEAD_TILES);
  return { ...world, vehicles: world.vehicles.map((v) => (v.id === meId ? { ...v, order: { kind: 'through', dest } } : v)) };
}

function stopwatch<T>(fn: () => T): { value: T; ms: number } {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
}

function shotsIn(turn: PreparedTurn): number {
  return turn.world.events.filter((e) => e.t === 'shot').length;
}

export function timeHighwayTurns(seed: number, stretch: number, turns: number, warm: number): HighwayTurns {
  const { terrain, ...start } = lateStretchWorld(seed, stretch);
  highwaySceneCheck({ ...start, terrain });
  let state = start;
  let drive = driveSnapshotOf({ ...state, terrain });
  const hash = createHash('sha256');
  const played: HighwayTurns = { stretch, turnMs: [], previewMs: [], hostiles: [], shots: 0, digest: '', timers: {} };
  for (let i = 0; i < warm + turns; i++) {
    if (i === warm) takePerf();
    const { terrain: _, ...ordered } = driveAhead({ ...state, terrain });
    const turn = stopwatch(() => computeTurn({ world: ordered, drive, questLanguage: 'en', tailSteps: TAIL_STEPS }, terrain));
    state = turn.value.world;
    drive = turn.value.result.next;
    const preview = stopwatch(() => computePreview({ world: state, drive, questLanguage: 'en', meId: playerVehicle({ ...state, terrain }).id }, terrain));
    hash.update(JSON.stringify([state.vehicles.map((v) => [v.id, v.pos, v.heading, v.speed]), turn.value.sight]));
    if (i < warm) continue;
    played.turnMs.push(turn.ms);
    played.previewMs.push(preview.ms);
    played.hostiles.push(highwayHostiles({ ...state, terrain }).length);
    played.shots += shotsIn(turn.value);
  }
  return { ...played, digest: hash.digest('hex').slice(0, DIGEST_LENGTH), timers: takePerf() };
}
