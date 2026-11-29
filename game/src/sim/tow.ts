
import { chassisDef } from '../data/chassis';
import { PHYSICS } from '../data/physics';
import { ECONOMY } from '../data/goods';
import { EFFORT } from '../data/market';
import { NPC_BEHAVIOR, NPCS } from '../data/npcs';
import { BEACON, TOW } from '../data/tow';
import { inCombat, inCombatWith, inCombatWithOther, isHostile } from './combat';
import { axlesOf, frontBody, isRig } from './body';
import { bendField, followPose, hitchAxle, hitchOverhang, hitchPoint, noseOverhang, poseOf, tractrix } from './rig';
import { playerVehicle, vehicleById } from './damage';
import { isDefeated, isKnockedOut } from './defeat';
import { contactsOf, hearsBeacon } from './detect';
import { dutyPrice } from './duty';
import { estimateTurns } from './market';
import { route, routeLength } from './path';
import { decide, getKnownSite, getUpkeepReserve, isWeak, npcProfile } from './npc-decisions';
import { placeBase, popGoal } from './npc-activities';
import { fuelForWay, knowsPump, SERVICE_STALLS, serviceStops } from './npc-service';
import { needsTownEngine } from './economy';
import { skillEffect } from './progress';
import { canUseSite, nearestPad, parkedOn, reachedSite, type Site } from './sites';
import { addState, endState, stateOf, towData, towPromiseData } from './states';
import { fuelTopSpeed } from './far';
import { isStranded, vehicleStats } from './stats';
import { modeRules } from './settings';
import { getResources } from './resources';
import type { GameEvent, GoalReason, NpcActivity, NpcState, Pose, StateData, StateEnding, Vehicle, World } from './types';
import { bearing, dist, type Vec } from './vec';
import { canVehicleSee } from './vision';
import { playerCommand, update } from './world';
import { atlasOf } from './atlas';
import { followersOf, followingOf, joinCompany } from './companies';
import { bandAtLeast, bandToward, isAlly, isRaider, reportIncident } from './relations';
import { fairM, requireWholeM } from './money';

export function inTowReach(tower: Vehicle, towed: Vehicle): boolean {
  const radii = chassisDef(tower.chassisId).radius + chassisDef(towed.chassisId).radius;
  return dist(tower.pos, towed.pos) <= (radii + ECONOMY.useRange) * ECONOMY.interactionScale;
}

type DropReason = Exclude<Extract<GameEvent, { t: 'towDropped' }>['reason'], 'gone'>;

export function towOf(world: World, clientId: string): NpcState | null {
  const tows = world.states.filter((s) => s.kind === 'tow' && s.other === clientId);
  if (tows.length > 1) throw new Error(`${clientId} has ${tows.length} tows`);
  return tows[0] ?? null;
}

export function towHeldBy(world: World, towerId: string): NpcState | null {
  const tows = world.states.filter((s) => s.kind === 'tow' && s.holder === towerId);
  if (tows.length > 1) throw new Error(`${towerId} holds ${tows.length} tows`);
  return tows[0] ?? null;
}

export function playerTow(world: World): NpcState | null {
  return towOf(world, world.player.vehicleId);
}

export function playerTowing(world: World): NpcState | null {
  return towHeldBy(world, world.player.vehicleId);
}

export function isTowed(world: World): boolean {
  return isOnRope(world, world.player.vehicleId);
}

function hitchedTows(world: World): NpcState[] {
  return world.states.filter((s) => s.kind === 'tow' && towData(s).hitched);
}

function ropes(world: World): NpcState[] {
  return world.states.filter((s) => s.kind === 'drag' || (s.kind === 'tow' && towData(s).hitched));
}

export function getHitchedTowIds(world: World): Set<string> {
  return new Set(ropes(world).map((s) => s.other));
}

export function isOnRope(world: World, id: string): boolean {
  return ropes(world).some((s) => s.other === id);
}

export function ropeClientOf(world: World, towerId: string): string | null {
  return ropes(world).find((s) => s.holder === towerId)?.other ?? null;
}

export function isTowing(world: World, id: string): boolean {
  return ropes(world).some((s) => s.holder === id);
}

export function dragOf(world: World, victimId: string): NpcState | null {
  return world.states.find((s) => s.kind === 'drag' && s.other === victimId) ?? null;
}

export function dragHeldBy(world: World, draggerId: string): NpcState | null {
  return world.states.find((s) => s.kind === 'drag' && s.holder === draggerId) ?? null;
}

function downed(world: World, v: Vehicle): boolean {
  return isPlayer(world, v) ? world.player.state === 'knockedOut' : isKnockedOut(v);
}

function beatenBySide(world: World, victim: Vehicle, side: (v: Vehicle) => boolean): boolean {
  const foes = victim.defeat?.foes ?? [];
  return world.vehicles.some((v) => foes.includes(v.id) && side(v));
}

function foughtBySide(world: World, victim: Vehicle, side: (v: Vehicle) => boolean): boolean {
  return world.vehicles.some((v) => side(v) && inCombatWith(world, v, victim));
}

export function canDrag(world: World, dragger: Vehicle, victim: Vehicle, side: (v: Vehicle) => boolean): boolean {
  if (!dragFree(world, dragger, victim, side)) return false;
  if (downed(world, victim)) return beatenBySide(world, victim, side);
  return isStranded(world, victim) && foughtBySide(world, victim, side);
}

function dragFree(world: World, dragger: Vehicle, victim: Vehicle, side: (v: Vehicle) => boolean): boolean {
  return dragger.id !== victim.id && !side(victim) && !isDefeated(dragger) && !isOnRope(world, victim.id) && !towOf(world, victim.id);
}

export function startDrag(world: World, dragger: Vehicle, victim: Vehicle, drop: Vec, side: (v: Vehicle) => boolean): NpcState {
  if (!canDrag(world, dragger, victim, side)) throw new Error(`${dragger.id} cannot drag ${victim.id}: a drag takes only a knocked-out or stranded truck its side fought`);
  const s = addState(world, 'drag', dragger.id, victim.id, { kind: 'drag', drop: { ...drop } });
  victim.order = null;
  victim.speed = 0;
  reportIncident(world, { aggressor: dragger, victim, deed: 'robbed', victimFights: false });
  return s;
}

export function checkDrag(world: World, s: NpcState): StateEnding | null {
  const dragger = world.vehicles.find((v) => v.id === s.holder);
  const victim = world.vehicles.find((v) => v.id === s.other);
  if (!dragger || !victim) return null;
  if (isDefeated(dragger) || isStranded(world, dragger) || inCombatWithOther(world, dragger, victim.id)) return 'broken';
  if (!isPlayer(world, victim) && !isKnockedOut(victim) && !isStranded(world, victim)) return 'broken';
  return null;
}

export function releaseDragged(world: World, s: NpcState): void {
  const victim = world.vehicles.find((v) => v.id === s.other);
  if (victim) victim.order = { kind: 'brake' };
}

export function towsClient(world: World, tower: Vehicle, client: Vehicle): boolean {
  return stateOf(world, 'tow', tower.id, client.id) !== null || stateOf(world, 'answering', tower.id, client.id) !== null;
}

function isPlayer(world: World, v: Vehicle): boolean {
  return v.id === world.player.vehicleId;
}

function towAllowed(world: World, tower: Vehicle, client: Vehicle): boolean {
  if (isPlayer(world, tower)) return true;
  if (isRaider(tower) !== isRaider(client)) return false;
  if (isPlayer(world, client)) return bandToward(world, tower, client) !== 'hostile';
  return bandAtLeast(bandToward(world, tower, client), 'neutral') && bandAtLeast(bandToward(world, client, tower), 'neutral');
}

function canTow(world: World, tower: Vehicle, client: Vehicle): boolean {
  return canPull(world, tower, client) && ropesFree(world, tower, client) && unclaimed(world, tower, client)
    && awake(world, client) && towerHasFuel(world, tower, client);
}

function towerHasFuel(world: World, tower: Vehicle, client: Vehicle): boolean {
  const site = towDestination(world, tower, client);
  if (!site) return false;
  if (isPlayer(world, tower)) return true;
  const profile = npcProfile(tower);
  return knowsPump(profile) && getResources(world, tower).fuel > fuelForWay(world, tower, profile, [client.pos, site.pos]);
}

function canPull(world: World, tower: Vehicle, client: Vehicle): boolean {
  if (tower.id === client.id || !isStranded(world, client) || isStranded(world, tower)) return false;
  return towAllowed(world, tower, client) && !isHostile(world, tower, client);
}

function ropesFree(world: World, tower: Vehicle, client: Vehicle): boolean {
  return !towOf(world, client.id) && !towOf(world, tower.id) && !towHeldBy(world, client.id)
    && !awaitsPatch(world, client) && !busyElsewhere(world, tower, client);
}

function unclaimed(world: World, tower: Vehicle, client: Vehicle): boolean {
  return isPlayer(world, tower) || !answeredByOther(world, tower, client);
}

function awake(world: World, client: Vehicle): boolean {
  return isPlayer(world, client) ? world.player.state === 'active' : !isKnockedOut(client);
}

function busyElsewhere(world: World, tower: Vehicle, client: Vehicle): boolean {
  return world.states.some((s) => (s.kind === 'tow' || s.kind === 'answering') && s.holder === tower.id && s.other !== client.id);
}

function awaitsPatch(world: World, v: Vehicle): boolean {
  return world.states.some((s) => s.kind === 'patch' && (s.holder === v.id || s.other === v.id));
}

function answeredByOther(world: World, tower: Vehicle, client: Vehicle): boolean {
  return otherClaims(world, tower, client).some((claim) => !givesWay(world, claim, tower, client));
}

function otherClaims(world: World, tower: Vehicle, client: Vehicle): NpcState[] {
  return world.states.filter((s) => s.kind === 'answering' && s.other === client.id && s.holder !== tower.id);
}

export function claimantSees(world: World, claim: NpcState): boolean {
  return canVehicleSee(world, vehicleById(world, claim.holder), vehicleById(world, claim.other).pos);
}

function givesWay(world: World, claim: NpcState, tower: Vehicle, client: Vehicle): boolean {
  return !claimantSees(world, claim) && canVehicleSee(world, tower, client.pos);
}

export function claimClient(world: World, tower: Vehicle, client: Vehicle): void {
  const claims = otherClaims(world, tower, client);
  const stubborn = claims.find((claim) => !givesWay(world, claim, tower, client));
  if (stubborn) throw new Error(`${tower.id} cannot take ${client.id} from ${stubborn.holder}, which sees it`);
  for (const claim of claims) endState(world, claim, 'broken');
  addState(world, 'answering', tower.id, client.id, { kind: 'none' });
}

function towDestination(world: World, tower: Vehicle, client: Vehicle): Site | null {
  if (!isPlayer(world, client) && !client.brain) return null;
  const site = nearestSite(towStops(world, tower, client), client.pos);
  return site && !canUseSite(client.pos, site) ? site : null;
}

function towStops(world: World, tower: Vehicle, client: Vehicle): readonly string[] {
  if (isPlayer(world, client)) return playerTowStops(world, tower, client);
  if (atlasOf(world.terrain).towns.length === 0) return [];
  const profile = npcProfile(client);
  return knowsPump(profile) ? serviceStops(world, client, profile) : [];
}

function playerTowStops(world: World, tower: Vehicle, client: Vehicle): readonly string[] {
  const towns = npcProfile(tower).towns;
  return towns.length > 0 && !needsTownEngine(world, client) ? [...towns, ...SERVICE_STALLS] : towns;
}

export function npcHomeSite(world: Pick<World, 'terrain'>, v: Vehicle): Site | null {
  if (atlasOf(world.terrain).towns.length === 0) return null;
  const profile = npcProfile(v);
  return nearestSite(profile.bases.length > 0 ? profile.bases : profile.towns, v.pos);
}

function nearestSite(ids: readonly string[], from: Vec): Site | null {
  const sites = ids.map(getKnownSite).sort((a, b) => dist(from, a.pos) - dist(from, b.pos));
  return sites[0] ?? null;
}

export function towSite(world: World, tower: Vehicle, client: Vehicle): Site {
  const site = towDestination(world, tower, client);
  if (!site) throw new Error(`${tower.id} has nowhere to tow ${client.id}`);
  return site;
}

export function canTowNpc(world: World, npc: Vehicle): boolean {
  const me = playerVehicle(world);
  return canTow(world, me, npc) && inTowReach(me, npc);
}

export function npcTowTerms(world: World, npc: Vehicle): { site: Site; fee: number; full: number } {
  const me = playerVehicle(world);
  const site = towSite(world, me, npc);
  const full = towFee(world, me, npc, site);
  return { site, fee: Math.min(full, Math.max(0, getResources(world, npc).money)), full };
}

export function hitchNpc(world: World, npc: Vehicle, free: boolean): void {
  if (!canTowNpc(world, npc)) throw new Error(`The player cannot tow ${npc.id}`);
  const { site, fee, full } = npcTowTerms(world, npc);
  const terms = free ? { fee: 0, waived: full } : { fee, waived: 0 };
  addState(world, 'tow', world.player.vehicleId, npc.id, { kind: 'tow', site: site.id, ...terms, hitched: true });
  npc.order = null;
  npc.speed = 0;
  delete npc.brain!.farRoute;
}

export function releaseNpc(world: World, npc: Vehicle): void {
  const tow = playerTowing(world);
  if (tow?.other !== npc.id) throw new Error(`The player does not tow ${npc.id}`);
  endState(world, tow, 'broken');
}

export function strandingOver(world: World, s: NpcState): StateEnding | null {
  const client = world.vehicles.find((v) => v.id === s.other);
  return client && !isStranded(world, client) ? 'broken' : null;
}

export function checkPlayerTow(world: World, s: NpcState): StateEnding | null {
  const me = world.vehicles.find((v) => v.id === s.holder);
  const npc = world.vehicles.find((v) => v.id === s.other);
  if (!me || !npc) return null;
  if (isHostile(world, me, npc)) return 'broken';
  return canUseSite(me.pos, getKnownSite(towData(s).site)) ? 'fulfilled' : null;
}

export function towGoal(world: World, vehicle: Vehicle): NpcActivity {
  const tow = towHeldBy(world, vehicle.id);
  if (!tow) throw new Error(`${vehicle.id} holds no tow`);
  const data = towData(tow);
  if (!data.hitched) return { kind: 'tow', targetId: tow.other, destination: null, phase: 'act', reason: 'waitTowAnswer' };
  const site = getKnownSite(data.site);
  const reason = tow.other === world.player.vehicleId ? 'towPlayer' : 'towStranded';
  return { kind: 'tow', targetId: site.id, destination: { ...site.pos }, phase: 'travel', reason };
}

export function towStop(world: World, vehicle: Vehicle, site: Site): Vec {
  const clientId = ropeClientOf(world, vehicle.id);
  const client = clientId === null ? null : vehicleById(world, clientId);
  const delivered = client !== null && canUseSite(client.pos, site);
  return delivered && parkedOn(vehicle, site) ? { ...vehicle.pos } : towSpot(vehicle, site, client);
}

function towSpot(vehicle: Vehicle, site: Site, client: Vehicle | null): Vec {
  const pad = nearestPad(site, vehicle.pos);
  const pull = client && dist(client.pos, pad) > 0 ? { from: client.pos, to: pad } : { from: pad, to: site.pos };
  const angle = Math.atan2(pull.to.y - pull.from.y, pull.to.x - pull.from.x);
  return { x: pad.x + Math.cos(angle) * TOW.gap / 2, y: pad.y + Math.sin(angle) * TOW.gap / 2 };
}

export function strandedAt(world: World, vehicle: Vehicle, client: Vehicle): Vec | null {
  if ((!isPlayer(world, client) && inCombatWithOther(world, client, vehicle.id)) || !canTow(world, vehicle, client)) return null;
  if (canVehicleSee(world, vehicle, client.pos)) return client.pos;
  return isPlayer(world, client) ? beaconCenter(world, vehicle, client) : null;
}

export function refusesTows(world: World, tower: Vehicle, client: Vehicle): boolean {
  return world.states.some((s) => s.kind === 'turnedDown' && s.other === client.id) && !hearsBeacon(world, tower, client);
}

export function canCatch(world: World, tower: Vehicle, client: Vehicle): boolean {
  return topSpeed(world, tower) > topSpeed(world, client);
}

function topSpeed(world: World, v: Vehicle): number {
  const stats = vehicleStats(world, v);
  return fuelTopSpeed(world, v, stats, stats.fuelPerTile > 0);
}

export function steerToStranded(world: World, vehicle: Vehicle, goal: NpcActivity): void {
  const at = strandedAt(world, vehicle, vehicleById(world, goal.targetId!));
  if (at) goal.destination = { ...at };
}

export function strandedPlayerAt(world: World, vehicle: Vehicle): Vec | null {
  return strandedAt(world, vehicle, playerVehicle(world));
}

function beaconCenter(world: World, listener: Vehicle, me: Vehicle): Vec | null {
  if (!hearsBeacon(world, listener, me)) return null;
  const contact = contactsOf(world, listener, BEACON.range).find((c) => c.vehicleId === me.id);
  if (!contact) throw new Error(`${listener.id} hears the beacon but has no contact for it`);
  return contact.center;
}

export function setBeacon(world: World, on: boolean): World {
  return playerCommand(world, (w) => {
    if (on && !modeRules(w).rescue) throw new Error('No one answers a beacon in this game mode');
    if (on && !isStranded(w, playerVehicle(w))) throw new Error('The beacon needs a stranded truck');
    w.player.beacon = on;
  });
}

export function checkBeacon(world: World): void {
  if (!world.player.beacon) return;
  if (isTowed(world) || !isStranded(world, playerVehicle(world))) world.player.beacon = false;
}

export function runTow(world: World, vehicle: Vehicle, activity: NpcActivity): GoalReason | null {
  const held = towHeldBy(world, vehicle.id);
  if (held && !towData(held).hitched) {
    if (inTowReach(vehicle, vehicleById(world, held.other))) return null;
    leaveOffer(world, vehicle, held);
    return 'towOfferLeft';
  }
  if (held) {
    if (!canUseSite(vehicleById(world, held.other).pos, getKnownSite(towData(held).site))) return null;
    activity.phase = 'act';
    endState(world, held, 'fulfilled');
    return held.other === world.player.vehicleId ? 'towedPlayer' : 'towedStranded';
  }
  return reachClient(world, vehicle, activity, vehicleById(world, activity.targetId!));
}

function reachClient(world: World, tower: Vehicle, activity: NpcActivity, client: Vehicle): GoalReason | null {
  if (!isStranded(world, client) || !towDestination(world, tower, client)) return 'towNotNeeded';
  if (!stateOf(world, 'answering', tower.id, client.id)) return 'towUnanswered';
  if (!readyToTow(world, tower, client)) return null;
  activity.phase = 'act';
  if (isPlayer(world, client)) offer(world, tower, client);
  else hitch(world, tower, client);
  return null;
}

function towerTerms(world: World, tower: Vehicle, client: Vehicle): { site: string; fee: number } {
  const promise = stateOf(world, 'towPromise', tower.id, client.id);
  if (promise) {
    const kept = towPromiseData(promise);
    endState(world, promise, 'fulfilled');
    return kept;
  }
  const site = towSite(world, tower, client);
  return { site: site.id, fee: towFee(world, tower, client, site) };
}

function leftForDanger(world: World, tower: Vehicle, client: Vehicle): boolean {
  const promise = stateOf(world, 'towPromise', tower.id, client.id);
  return promise !== null && world.turn - promise.born < TOW.dangerWait;
}

function readyToTow(world: World, tower: Vehicle, client: Vehicle): boolean {
  if (towOf(world, client.id) || !inTowReach(tower, client) || leftForDanger(world, tower, client)) return false;
  return !towWaitsForFight(world, client);
}

export function towWaitsForFight(world: World, client: Vehicle): boolean {
  return isPlayer(world, client) && inCombat(world, client);
}

function endClaim(world: World, tower: Vehicle, client: Vehicle): void {
  const claim = stateOf(world, 'answering', tower.id, client.id);
  if (!claim) throw new Error(`${tower.id} tows ${client.id} it never answered`);
  endState(world, claim, 'fulfilled');
}

function offer(world: World, tower: Vehicle, me: Vehicle): void {
  const terms = towerTerms(world, tower, me);
  const { site } = terms;
  const fee = getResources(world, me).money <= 0 ? 0 : terms.fee;
  endClaim(world, tower, me);
  addState(world, 'tow', tower.id, me.id, { kind: 'tow', site, fee, waived: 0, hitched: false });
  world.events.push({ t: 'towOffer', by: tower.id, town: site, fee });
}

function hitch(world: World, tower: Vehicle, client: Vehicle): void {
  const { site, fee } = towerTerms(world, tower, client);
  endClaim(world, tower, client);
  const paid = Math.min(fee, Math.max(0, getResources(world, client).money));
  addState(world, 'tow', tower.id, client.id, { kind: 'tow', site, fee: paid, waived: 0, hitched: true });
  client.order = null;
  client.speed = 0;
  delete client.brain!.farRoute;
  world.events.push({ t: 'towHitched', by: tower.id, client: client.id, site });
}

function towFee(world: World, tower: Vehicle, client: Vehicle, site: Site): number {
  const pad = nearestPad(site, client.pos);
  const length = routeLength(client.pos, route(world, client.pos, pad, vehicleStats(world, tower).radius, [], tower));
  const involved = isPlayer(world, tower) || isPlayer(world, client);
  const cut = involved ? 1 - skillEffect(world, playerVehicle(world), 'social', 'towFee') : 1;
  return fairM(Math.min(TOW.maxFee, TOW.base + TOW.perTile * length) * cut);
}

function leaveOffer(world: World, tower: Vehicle, tow: NpcState): void {
  dropTow(world, tow, 'refused');
  tower.brain!.noticed[`strandedSeen:${tow.other}`] = world.turn;
}

function refuse(world: World, tow: NpcState): void {
  addState(world, 'turnedDown', tow.holder, tow.other, { kind: 'none' });
  dropTow(world, tow, 'refused');
}

export function lapseClaim(world: World, claim: NpcState): void {
  world.events.push({ t: 'towDropped', by: claim.holder, client: claim.other, reason: 'blocked' });
}

export function dropTow(world: World, tow: NpcState, reason: DropReason): void {
  const data = towData(tow);
  endState(world, tow, 'broken');
  if (data.hitched && reason === 'danger') addState(world, 'towPromise', tow.holder, tow.other, { kind: 'towPromise', site: data.site, fee: data.fee });
  world.events.push({ t: 'towDropped', by: tow.holder, client: tow.other, reason });
}

export function dropStrandedTowers(world: World): void {
  for (const tow of hitchedTows(world)) {
    const tower = world.vehicles.find((v) => v.id === tow.holder);
    if (!tower || !isStranded(world, tower)) continue;
    dropTow(world, tow, 'stranded');
    if (tower.brain && popGoal(world, tower, 'cannotDrive').kind !== 'tow') throw new Error(`${tower.id} held a tow without a tow goal on top`);
  }
}

export function followTower(world: World, followed: ReadonlySet<string> = new Set()): void {
  for (const tow of ropes(world)) {
    const tower = vehicleById(world, tow.holder);
    if (!followed.has(tow.other)) follow(tower, vehicleById(world, tow.other), tower.trail);
  }
}

export function followTowerStep(world: World, pathOf: (towerId: string) => readonly Pose[] | null, followed: Set<string>): string[] {
  const moved: string[] = [];
  for (const tow of ropes(world)) {
    const path = pathOf(tow.holder);
    if (!path) continue;
    const towed = vehicleById(world, tow.other);
    const before = followed.has(towed.id) ? towed.trail : [poseOf(towed)];
    follow(vehicleById(world, tow.holder), towed, path);
    towed.trail = [...before, ...towed.trail.slice(1)];
    followed.add(towed.id);
    moved.push(towed.id);
  }
  return moved;
}

function follow(tower: Vehicle, towed: Vehicle, path: readonly Pose[]): void {
  if (path.length === 0) throw new Error(`Tower ${tower.id} has no trail to follow`);
  const axles = axlesOf(frontBody(towed.chassisId));
  const towedFront = axles.front / PHYSICS.metersPerTile;
  const towedRear = axles.rear / PHYSICS.metersPerTile;
  const towedMid = (axles.front + axles.rear) / 2 / PHYSICS.metersPerTile;
  const bar = towBar(tower.chassisId, towed.chassisId);
  if (bar <= 0) throw new Error(`Tow bar of ${tower.chassisId} and ${towed.chassisId} is ${bar} tiles, not above 0`);
  const start = poseOf(towed);
  let front = axlePoint(start, towedFront);
  let rear = axlePoint(start, towedRear);
  let prevHitch = hitchPoint(tower.chassisId, path[0]);
  let last = start;
  const trail: Pose[] = [start];
  for (let i = 1; i < path.length; i++) {
    const hitch = hitchPoint(tower.chassisId, path[i]);
    ({ front, rear } = trailerStep(front, rear, hitch, bar, TOW.takeUp * dist(hitch, prevHitch), towedFront - towedRear));
    prevHitch = hitch;
    const heading = bearing(rear, front);
    last = followPose(towed.chassisId, last, { x: (front.x + rear.x) / 2 - Math.cos(heading) * towedMid, y: (front.y + rear.y) / 2 - Math.sin(heading) * towedMid, heading });
    trail.push(last);
  }
  towed.trail = trail;
  Object.assign(towed, { pos: { x: last.x, y: last.y }, heading: last.heading, speed: tower.speed }, bendField(last.bend));
}

export function towBar(tower: string, towed: string): number {
  const plain = TOW.gap - hitchAxle(tower) - axlesOf(frontBody(towed)).front / PHYSICS.metersPerTile;
  return isRig(tower) ? Math.max(plain, hitchOverhang(tower) + noseOverhang(towed)) : plain;
}

function axlePoint(p: Pose, offset: number): Vec {
  return { x: p.x + Math.cos(p.heading) * offset, y: p.y + Math.sin(p.heading) * offset };
}

function trailerStep(front: Vec, rear: Vec, hitch: Vec, bar: number, maxMove: number, wheelbase: number): { front: Vec; rear: Vec } {
  const away = dist(hitch, front);
  let nextFront = front;
  if (away > 0) {
    const target = { x: hitch.x + ((front.x - hitch.x) / away) * bar, y: hitch.y + ((front.y - hitch.y) / away) * bar };
    const want = dist(front, target);
    const t = want === 0 ? 0 : Math.min(1, maxMove / want);
    nextFront = { x: front.x + (target.x - front.x) * t, y: front.y + (target.y - front.y) * t };
  }
  return { front: nextFront, rear: tractrix(nextFront, rear, wheelbase) };
}

export function acceptOffer(world: World): void {
  const tow = openOffer(world);
  towData(tow).hitched = true;
  const me = playerVehicle(world);
  me.order = null;
  me.speed = 0;
  checkBeacon(world);
}

export function refuseOffer(world: World): void {
  refuse(world, openOffer(world));
}

function openOffer(world: World): NpcState {
  const tow = playerTow(world);
  if (!tow || towData(tow).hitched) throw new Error('No open tow offer');
  return tow;
}

export function unhitch(world: World): World {
  return update(world, (w) => {
    if (w.player.state !== 'active') throw new Error(`Player is ${w.player.state}`);
    const drag = dragOf(w, w.player.vehicleId);
    if (drag) return endState(w, drag, 'broken');
    const tow = playerTow(w);
    if (!tow || !towData(tow).hitched) throw new Error('Player is not towed');
    addState(w, 'turnedDown', tow.holder, tow.other, { kind: 'none' });
    dropTow(w, tow, 'unhitched');
  });
}

export function follows(world: World, follower: Vehicle, leaderId: string): boolean {
  return followingOf(world, follower)?.other === leaderId;
}

export function followGoal(leader: Vehicle): NpcActivity {
  return { kind: 'follow', targetId: leader.id, destination: { ...leader.pos }, phase: 'travel', reason: 'followLeader' };
}

export function hireEscort(world: World, holder: Vehicle, leader: Vehicle, site: string | null, fee: number): void {
  joinCompany(world, holder, leader, 'escort', { kind: 'escort', site, fee });
}

export function startEscort(world: World, escort: Vehicle, leader: Vehicle, site: string | null, fee: number): NpcActivity {
  hireEscort(world, escort, leader, site, fee);
  const goal = followGoal(leader);
  placeBase(world, escort, goal);
  return goal;
}

export function postOf(world: World, vehicle: Vehicle): Vec | null {
  const held = followingOf(world, vehicle);
  return held ? escortPost(world, vehicle, vehicleById(world, held.other)) : null;
}

function escortPost(world: World, vehicle: Vehicle, leader: Vehicle): Vec {
  const rank = followersOf(world, leader.id).findIndex((e) => e.id === vehicle.id);
  if (rank < 0) throw new Error(`${vehicle.id} follows ${leader.id} without escorting it`);
  return followSpot(world, vehicle, leader, rank);
}

export function steerFollow(world: World, vehicle: Vehicle, goal: NpcActivity): void {
  const leader = vehicleById(world, goal.targetId!);
  const fresh = escortPost(world, vehicle, leader);
  const gap = dist(vehicle.pos, leader.pos);
  const holds = gap > NPC_BEHAVIOR.escortCatchUpGap && goal.destination !== null && dist(fresh, goal.destination) <= NPC_BEHAVIOR.followReaimShare * gap;
  if (!holds) goal.destination = fresh;
}

export function followSpot(world: World, vehicle: Vehicle, leader: Vehicle, rank: number): Vec {
  const radii = vehicleStats(world, leader).radius + vehicleStats(world, vehicle).radius;
  const side = (rank % 2 === 0 ? 1 : -1) * (radii + NPC_BEHAVIOR.followGap);
  const back = radii * (1 + 2 * Math.floor(rank / 2)) - leader.speed;
  const fx = Math.cos(leader.heading);
  const fy = Math.sin(leader.heading);
  return { x: leader.pos.x - fx * back - fy * side, y: leader.pos.y - fy * back + fx * side };
}

export function followPace(follower: Vehicle, leader: Vehicle, spot: Vec): number {
  const ahead = (spot.x - follower.pos.x) * Math.cos(leader.heading) + (spot.y - follower.pos.y) * Math.sin(leader.heading);
  return Math.max(0, ahead);
}

export function escortsOf(world: World, leaderId: string): Vehicle[] {
  return followersOf(world, leaderId, ['escort']);
}

export function unguardedLeader(world: World, guard: Vehicle): Vehicle | null {
  const tpl = NPCS[guard.brain!.templateId];
  if (!tpl || tpl.spawn.kind !== 'escort') throw new Error(`${guard.id} has no escort template`);
  const place = tpl.spawn;
  const free = world.vehicles.filter((v) => v.brain?.templateId === place.of && isAlly(world, guard, v) && !isDefeated(v) && escortsOf(world, v.id).length === 0);
  return free.sort((a, b) => dist(guard.pos, a.pos) - dist(guard.pos, b.pos))[0] ?? null;
}

function escortData(s: NpcState): Extract<StateData, { kind: 'escort' }> {
  if (s.data.kind !== 'escort') throw new Error(`State ${s.id} holds no escort`);
  return s.data;
}

export function checkEscort(w: World, s: NpcState): StateEnding | null {
  const escort = w.vehicles.find((v) => v.id === s.holder);
  const leader = w.vehicles.find((v) => v.id === s.other);
  if (!escort || !leader) return null;
  if (escortBroken(w, escort, leader)) return 'broken';
  const site = escortData(s).site;
  return site !== null && reachedSite(leader.pos, getKnownSite(site)) ? 'fulfilled' : null;
}

function escortBroken(w: World, escort: Vehicle, leader: Vehicle): boolean {
  return isDefeated(escort) || isDefeated(leader) || isHostile(w, escort, leader) || isHostile(w, leader, escort);
}

export function payEscort(w: World, s: NpcState): void {
  if (escortData(s).fee === 0) return;
  const leader = getResources(w, vehicleById(w, s.other));
  const fee = Math.min(escortData(s).fee, Math.max(0, leader.money));
  requireWholeM(fee, 'escort fee');
  leader.money -= fee;
  getResources(w, vehicleById(w, s.holder)).money += fee;
  w.events.push({ t: 'escortPaid', by: s.holder, client: s.other, fee });
}

const TRIPS: readonly NpcActivity['kind'][] = ['trade', 'sell', 'travel'];

export function tripSite(client: Vehicle): string | null {
  const base = client.brain?.goals[0];
  return base && TRIPS.includes(base.kind) ? base.targetId : null;
}

export function escortFee(world: World, client: Vehicle, merc: Vehicle, site: string): number {
  const to = getKnownSite(site).pos;
  const roundTrip = 2;
  return dutyPrice(world, merc, roundTrip * dist(client.pos, to) * EFFORT.routeFactor, roundTrip * estimateTurns(client.pos, to));
}

export function isFreeMerc(world: World, v: Vehicle): boolean {
  if (!v.brain?.traits.includes('merc') || isDefeated(v)) return false;
  return followingOf(world, v) === null;
}

export function mercsInSight(world: World, client: Vehicle): Vehicle[] {
  const mercs = world.vehicles.filter((v) => v.id !== client.id && isFreeMerc(world, v) && !inCombatWithOther(world, v, client.id) && !isHostile(world, client, v) && canVehicleSee(world, client, v.pos));
  return mercs.sort((a, b) => dist(client.pos, a.pos) - dist(client.pos, b.pos));
}

export function canHire(world: World, client: Vehicle, merc: Vehicle): boolean {
  const site = tripSite(client);
  if (site === null || escortsOf(world, client.id).length > 0) return false;
  if (getResources(world, client).money - getUpkeepReserve(client) < escortFee(world, client, merc, site)) return false;
  return mercsInSight(world, client).some((v) => v.id === merc.id);
}

export function offerEscort(world: World, client: Vehicle, merc: Vehicle): void {
  const site = tripSite(client);
  if (site === null) throw new Error(`${client.id} offers an escort with no trip`);
  if (decide(world, merc, 'hireOffered', client.id, null) === 'decline') {
    world.events.push({ t: 'escortRefused', by: merc.id, client: client.id });
    return;
  }
  const fee = escortFee(world, client, merc, site);
  startEscort(world, merc, client, site, fee);
  world.events.push({ t: 'escortHired', by: merc.id, client: client.id, site, fee });
}

export function canTakeEscort(world: World, merc: Vehicle, client: Vehicle): boolean {
  return isFreeMerc(world, merc) && !isHostile(world, merc, client);
}

export function declineFactor(world: World, merc: Vehicle): number {
  return isWeak(world, merc) ? NPC_BEHAVIOR.weakDecline : 1;
}
