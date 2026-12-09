
import { stillTrail } from './rig';
import { NPC_BEHAVIOR, SPAWN } from '../data/npcs';
import { RULES } from '../data/rules';
import { vehicleById } from './damage';
import { isKnockedOut } from './defeat';
import { awaitsTower, exploreGoal, idleGoal, logChange, pushGoal, saleGoal, topGoal } from './npc-activities';
import { hasSaleCargo, npcProfile } from './npc-decisions';
import { liesUp } from './npc-service';
import { namedClients } from './rescue';
import { isShutDown } from './utility';
import { route } from './path';
import { randRange } from './rng';
import { nearestPad } from './sites';
import { hasExplorationMap, modeRules } from './settings';
import { isFree } from './spawn';
import { isStranded, vehicleStats } from './stats';
import { escortsOf, isOnRope, npcHomeSite } from './tow';
import { awaitsEscort } from './escort-job';
import { waitsForFollowers } from './company-wait';
import { holdsPost, isSunwardMember, planSunward } from './sunward';
import { keepsWordAtVigil } from './sunward-crater';
import { isMarshal } from './marshals';
import type { NpcBrain, Vehicle, World } from './types';
import { canVehicleSee } from './vision';
import { thinkEvery } from './fidelity';
import { dist, type Vec } from './vec';

export function watchStalls(world: World): void {
  const named = namedClients(world);
  for (const v of world.vehicles) {
    if (!v.brain) continue;
    rebaseProgress(world, v);
    if (madeProgress(world, v, named)) v.brain.progress = progressHere(world, v);
    else if (world.turn - v.brain.progress!.since >= NPC_BEHAVIOR.stallTurns * thinkEvery(world, v)) giveUp(world, v);
  }
  keepShelteredFresh(world);
}

function keepShelteredFresh(world: World): void {
  for (const { vehicle } of world.sheltered) if (vehicle.brain) vehicle.brain.progress = progressHere(world, vehicle);
}

function rebaseProgress(world: World, v: Vehicle): void {
  const last = v.brain!.progress;
  if (!last) return;
  const now = thinkEvery(world, v);
  if (last.every !== undefined && last.every !== now) {
    last.since = world.turn - Math.round(((world.turn - last.since) * now) / last.every);
  }
  last.every = now;
}

function madeProgress(world: World, v: Vehicle, named: ReadonlySet<string>): boolean {
  if (isKnockedOut(v) || named.has(v.id) || waits(world, v)) return true;
  const last = v.brain!.progress;
  return !last || last.key !== progressKey(v) || dist(v.pos, last.at) > NPC_BEHAVIOR.progressReach;
}

function progressHere(world: World, v: Vehicle): NonNullable<NpcBrain['progress']> {
  return { key: progressKey(v), since: world.turn, at: { ...v.pos }, every: thinkEvery(world, v) };
}

function waits(world: World, v: Vehicle): boolean {
  return isShutDown(world, v) || isOnRope(world, v.id) || awaitsTower(world, v) || liesUp(v) || waitsOnLeader(world, v) || holdsForCompany(world, v) || holdsStill(v) || leadsPlayer(world, v) || strandedForGood(world, v);
}

function holdsForCompany(world: World, v: Vehicle): boolean {
  const top = topGoal(v);
  return top !== null && waitsForFollowers(world, v, top);
}

function holdsStill(v: Vehicle): boolean {
  return awaitsEscort(v) || holdsPost(v) || keepsWordAtVigil(v);
}

function leadsPlayer(world: World, v: Vehicle): boolean {
  return escortsOf(world, v.id).some((e) => !e.brain);
}

function strandedForGood(world: World, v: Vehicle): boolean {
  return !modeRules(world).rescue && isStranded(world, v);
}

function waitsOnLeader(world: World, v: Vehicle): boolean {
  const top = topGoal(v);
  if (top?.kind !== 'follow' || top.destination === null) return false;
  return dist(v.pos, top.destination) <= RULES.arriveRadius || besideParkedLeader(world, v, top.targetId, top.destination);
}

function besideParkedLeader(world: World, v: Vehicle, leaderId: string | null, spot: Vec): boolean {
  const leader = world.vehicles.find((other) => other.id === leaderId);
  return leader !== undefined && leader.speed <= RULES.parkedSpeed && dist(v.pos, leader.pos) <= dist(spot, leader.pos) + RULES.arriveRadius;
}

function progressKey(v: Vehicle): string {
  const top = topGoal(v);
  const goal = top ? `${top.kind}:${top.targetId}:${top.reason}` : 'idle';
  return `${goal} ${v.job ? `${v.job.kind}:${v.job.turnsLeft}` : '-'}`;
}

function giveUp(world: World, v: Vehicle): void {
  const top = topGoal(v);
  world.events.push({ t: 'stall', vehicle: v.id, goal: top?.kind ?? null, reason: top?.reason ?? 'idle' });
  v.brain!.goals = [];
  logChange(world, v, top, 'noProgress');
  jumpClear(world, v);
  freshGoal(world, v);
  v.brain!.progress = progressHere(world, v);
}

function freshGoal(world: World, v: Vehicle): void {
  if (isSunwardMember(v)) return planSunward(world, v);
  if (isMarshal(v)) return;
  const next = hasSaleCargo(v) ? saleGoal(world, v, npcProfile(v)) : idleGoal(world, v);
  const goal = next.kind === 'wait' && hasExplorationMap(world) ? exploreGoal(world, v) : next;
  if (goal.kind !== 'wait') pushGoal(world, v, goal);
}

function jumpClear(world: World, v: Vehicle): void {
  const player = vehicleById(world, world.player.vehicleId);
  const home = npcHomeSite(world, v);
  if (!home || canVehicleSee(world, player, v.pos)) return;
  const spot = jumpSpot(world, v, player, nearestPad(home, v.pos));
  if (!spot) return;
  v.pos = spot;
  v.speed = 0;
  v.order = null;
  v.trail = stillTrail(v);
  delete v.brain!.farRoute;
}

function jumpSpot(world: World, v: Vehicle, player: Vehicle, pad: Vec): Vec | null {
  const radius = vehicleStats(world, v).radius;
  for (let i = 0; i < SPAWN.tries; i++) {
    const angle = randRange(world, 0, Math.PI * 2);
    const d = randRange(world, radius * 2, NPC_BEHAVIOR.stallJump);
    const spot = { x: v.pos.x + Math.cos(angle) * d, y: v.pos.y + Math.sin(angle) * d };
    if (!isFree(world, spot, radius, v.id) || canVehicleSee(world, player, spot)) continue;
    const end = route(world, spot, pad, radius, [], v).at(-1) ?? spot;
    if (dist(end, pad) <= RULES.arriveRadius * 2) return spot;
  }
  return null;
}
