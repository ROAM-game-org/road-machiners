import { CHAOS_HIGHWAY, HIGHWAY } from '../data/modes';
import { startKit } from '../data/start';
import { advanceChaosHighway, driveOn } from '../sim/chaos-highway';
import { isHostile } from '../sim/combat';
import { haulerOf, playerVehicle } from '../sim/damage';
import { isDefeated } from '../sim/defeat';
import { alongOf, highwayMap, milestoneAt, roadHeading, roadPoint, toRoad } from '../sim/highway';
import { yardSpots } from '../sim/outpost-gates';
import { defaultSetup } from '../sim/settings';
import type { ChaosHighwayRun, Vehicle, World } from '../sim/types';
import type { Vec } from '../sim/vec';
import { refreshVision } from '../sim/vision';
import { newWorld } from '../sim/world';

export const HIGHWAY_SCENE = { seed: 1337, stretch: 6, minHostiles: 4 } as const;

const CONVOY_GAP = 6;
const SPAWN_TRIES = 40;

function runOf(world: World): ChaosHighwayRun {
  if (!world.chaosHighway) throw new Error('The highway scene needs a Chaos Highway world');
  return world.chaosHighway;
}

function stretchOf(world: World): number {
  return runOf(world).window + 1;
}

function parkInNextYard(world: World): void {
  const spots = yardSpots(world, stretchOf(world));
  for (const [truck, spot] of [[haulerOf(world), spots.hauler], [playerVehicle(world), spots.truck]] as const) {
    truck.pos = { ...spot };
    truck.speed = 0;
    truck.order = null;
  }
}

function placeConvoy(world: World, along: number): void {
  const window = runOf(world).window;
  for (const [truck, lane, ahead] of [[playerVehicle(world), 2, 0], [haulerOf(world), 1, CONVOY_GAP]] as const) {
    truck.pos = roadPoint(world.seed, window, along + ahead, HIGHWAY.road.lanes[lane]);
    truck.heading = roadHeading(world.seed, along + ahead);
    truck.speed = 0;
    truck.order = null;
  }
}

function nextStretch(world: World): World {
  parkInNextYard(world);
  advanceChaosHighway(world);
  return driveOn(world);
}

export function groupTrucks(world: World): Vehicle[] {
  const ids = new Set(runOf(world).groups.flatMap((g) => g.vehicles));
  return world.vehicles.filter((v) => ids.has(v.id) && !isDefeated(v));
}

function spawnWaves(world: World): void {
  const run = runOf(world);
  for (let i = 0; i < SPAWN_TRIES && groupTrucks(world).length < CHAOS_HIGHWAY.maxAlive; i++) {
    const next = run.groups.find((g) => !g.spawned);
    if (!next) return;
    placeConvoy(world, Math.max(next.at, milestoneAt(world.seed, run.window) + CONVOY_GAP));
    world.turn++;
    advanceChaosHighway(world);
  }
}

export function lateStretchWorld(seed: number, stretch: number): World {
  let world = driveOn(newWorld(seed, startKit('chaosHighway'), highwayMap(seed, 0), defaultSetup('chaosHighway')));
  while (stretchOf(world) < stretch) world = nextStretch(world);
  spawnWaves(world);
  refreshVision(world);
  world.events = [];
  return world;
}

export function laneAhead(world: World, tiles: number): Vec {
  const window = runOf(world).window;
  const along = alongOf(world.seed, toRoad(world.seed, window, playerVehicle(world).pos));
  return roadPoint(world.seed, window, along + tiles, HIGHWAY.road.lanes[2]);
}

export function highwayHostiles(world: World): Vehicle[] {
  const me = playerVehicle(world);
  return groupTrucks(world).filter((v) => isHostile(world, v, me));
}

export function highwaySceneCheck(world: World): void {
  const hostiles = highwayHostiles(world).length;
  if (hostiles < HIGHWAY_SCENE.minHostiles) throw new Error(`The highway scene holds ${hostiles} hostiles alive, under the ${HIGHWAY_SCENE.minHostiles} a fight needs`);
}
