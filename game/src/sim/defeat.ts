
import { reportLostTruck } from './road-news';
import { NPC_BEHAVIOR, NPCS } from "../data/npcs";
import { chassisDef } from "../data/chassis";
import { RULES } from "../data/rules";
import { isJunk, maxHp, restorePart } from "./wear";
import { haulerOf, playerVehicle } from "./damage";
import { beatenBy, crashOnly, isHostile } from "./combat";
import { rollCabKnock, cabDamageThisTurn } from "./cab-knock";
import { openCoreDeath, openFirstFall } from "./quests";
import { corePart, mountedParts } from "./grid";
import { cancelJob } from "./jobs";
import { practice, vehicleHasPerk } from "./progress";
import { maxHealthOf } from "./health";
import { PERK_NUMBERS } from "../data/skills";
import { addState, endState, stateOf } from "./states";
import { makeVehicle } from "./factory";
import { generateNpcLoadout } from "./npc-loadout";
import { getResources } from "./resources";
import { chance } from "./rng";
import { sitePads, type Site } from "./sites";
import { isFree } from "./spawn";
import { npcHomeSite, towOf } from "./tow";
import { dropGoal, pushGoal } from "./npc-activities";
import { holdsRearm } from "./npc-service";
import { isWeak, wantsLoot } from "./npc-decisions";
import { endRun } from "./chaos-highway";
import { modeRules } from "./settings";
import type { Defeat, GameEvent, SalvageStock, Vehicle, World } from "./types";
import { setToLoot, wreckStockId } from "./salvage";
import { dist, type Vec } from "./vec";
import { canVehicleSee, grayRadius } from "./vision";
import { isRaider, noteDefeat } from "./relations";
import { isSunwardMember } from "./sunward";
import { noteKnockout } from "./crime";

export function checkDeath(world: World): void {
  const p = world.player;
  if (p.health > 0 || p.state === "dead") return;
  p.state = "dead";
  const cause = world.events.some((e) => e.t === "coreBurn" && e.vehicle === p.vehicleId) ? "core" : "injury";
  world.events.push({ t: "death", cause });
  if (cause === "core") openCoreDeath(world);
}

export function checkKnockout(world: World, events?: readonly GameEvent[]): void {
  const me = playerVehicle(world);
  if (world.player.state !== "active") return;
  if (knockedNow(world, me, events)) {
    if (modeRules(world).playerKnockouts) knockOutPlayer(world, me);
    else endRun(world, "wrecked");
    return;
  }
  if (world.chaosHighway && knockedNow(world, haulerOf(world), events)) endRun(world, "haulerLost");
}

function knockOutPlayer(world: World, me: Vehicle): void {
  const watchers = world.vehicles.filter((v) => isHostile(world, v, me) && canVehicleSee(world, v, me.pos));
  if (watchers.length > 0) practice(world, "knockout", 1, null, "driver");
  layPlayerDown(world, me, withLastHitter(world, me, watchers.map((v) => v.id)), false);
  world.player.knockouts++;
  noteKnockout(world, me);
  settleRevenge(world, me);
  world.events.push({ t: "knockout", crash: crashOnly(world, me.id) });
}

function layPlayerDown(world: World, me: Vehicle, foes: string[], gaveUp: boolean): void {
  const p = world.player;
  me.defeat = { phase: "out", turns: 0, unseen: 0, foes, gaveUp };
  p.state = "knockedOut";
  p.knockoutTurns = 0;
  stopKnockedOut(world, me);
  me.trail = [];
  for (const s of world.states.filter((x) => x.kind === "feud" && x.other === me.id))
    endState(world, s, "fulfilled");
  for (const s of world.states.filter((x) => x.kind === "combat" && (x.holder === me.id || x.other === me.id)))
    endState(world, s, "broken");
  sendToLoot(world, me, robbersOf(world, me));
}

function knockedNow(world: World, truck: Vehicle, events: readonly GameEvent[] | undefined): boolean {
  if (fightsThrough(world, truck)) return false;
  if (corePart(truck, "cab").hp <= 0) return true;
  return getResources(world, truck).health < RULES.cabKnock.playerHealth && rollCabKnock(world, truck, cabDamageThisTurn(world, truck, events));
}

function fightsThrough(world: World, truck: Vehicle): boolean {
  return vehicleHasPerk(world, truck, "fightThrough") && getResources(world, truck).health > maxHealthOf(world) * PERK_NUMBERS.fightThrough.health;
}

export function advanceKnockout(world: World): string[] | null {
  const p = world.player;
  if (p.state !== "knockedOut") return null;
  p.knockoutTurns++;
  const me = playerVehicle(world);
  if (!me.defeat) throw new Error("A knocked-out player truck has no defeat");
  const foes = me.defeat.foes;
  if (foesHoldDown(world, me, me.defeat) && p.knockoutTurns < RULES.knockoutMaxTurns) return null;
  const gaveUp = me.defeat.gaveUp;
  patchBrokenCore(me);
  delete me.defeat;
  p.state = "active";
  world.events.push({ t: "wake", gaveUp });
  if (!gaveUp) openFirstFall(world, foes);
  return foes;
}

export function patchBrokenCore(me: Vehicle): void {
  const cab = corePart(me, "cab");
  const broken = mountedParts(me, "core").filter((part) => part.hp === 0 && (part === cab || !isJunk(part)));
  for (const part of broken)
    restorePart(part, Math.max(1, Math.round(maxHp(part) * RULES.defeatPatch)));
}

export function isDefeated(v: Vehicle): boolean {
  return v.defeat !== undefined;
}

export function isKnockedOut(v: Vehicle): boolean {
  return v.defeat?.phase === "out";
}

export function gaveUp(v: Vehicle): boolean {
  return isKnockedOut(v) && v.defeat!.gaveUp;
}

function layDown(world: World, v: Vehicle, foes: string[], gaveUp: boolean): void {
  v.defeat = { phase: "out", turns: 0, unseen: 0, foes, gaveUp };
  stopKnockedOut(world, v);
  endDangerGoals(world, v);
}

function endDangerGoals(world: World, v: Vehicle): void {
  for (const goal of v.brain!.goals.filter((g) => g.kind === "fight" || g.kind === "flee")) dropGoal(world, v, goal, "defeated");
}

export function standDown(world: World, v: Vehicle, winnerId: string): void {
  if (v.id === world.player.vehicleId) return standDownPlayer(world, v, winnerId);
  if (!modeRules(world).npcKnockouts) throw new Error(`${v.id} cannot stand down where nobody is knocked out`);
  layDown(world, v, [...new Set([...foesOf(world, v), winnerId])], true);
  const winner = world.vehicles.find((x) => x.id === winnerId);
  if (winner?.brain && wantsLoot(world, winner, v)) sendToLoot(world, v, [winner]);
}

function standDownPlayer(world: World, me: Vehicle, winnerId: string): void {
  if (!modeRules(world).playerKnockouts) throw new Error("The player cannot stand down where nobody is knocked out");
  if (world.player.state !== "active") throw new Error("Only an active player can stand down");
  const watchers = world.vehicles.filter((v) => isHostile(world, v, me) && canVehicleSee(world, v, me.pos));
  layPlayerDown(world, me, [...new Set([...watchers.map((v) => v.id), winnerId])], true);
}

export function knockOutNpc(world: World, v: Vehicle): void {
  layOutNpc(world, v, false);
}

export function giveUpNpc(world: World, v: Vehicle): void {
  layOutNpc(world, v, true);
}

function layOutNpc(world: World, v: Vehicle, gaveUp: boolean): void {
  noteDefeat(world, v, false);
  noteKnockout(world, v);
  reportLostTruck(world, v, "knockedOut");
  layDown(world, v, foesOf(world, v), gaveUp);
  const by = beatenBy(world, v);
  world.events.push({ t: "npcKnockout", vehicle: v.id, by, gaveUp });
  if (by === world.player.vehicleId && chance(world, NPC_BEHAVIOR.revengeChance))
    addState(world, "revenge", v.id, world.player.vehicleId, { kind: "none" });
  if (modeRules(world).looting) sendToLoot(world, v, strippers(world, v));
}

function strippers(world: World, victim: Vehicle): Vehicle[] {
  return world.vehicles.filter((v) => v.brain && victim.defeat!.foes.includes(v.id) && !isKnockedOut(v) && !isWeak(world, v) && (isRaider(v) || wantsLoot(world, v, victim)));
}

function stopKnockedOut(world: World, v: Vehicle): void {
  v.order = { kind: "brake" };
  v.weaponOrders = {};
  cancelJob(world, v);
  for (const other of world.vehicles) dropOrdersAt(other, v.id);
}

function foesOf(world: World, v: Vehicle): string[] {
  if (!v.brain) throw new Error(`${v.id} has no NPC brain to knock out`);
  return withLastHitter(world, v, Object.keys(v.brain.attackers));
}

function withLastHitter(world: World, v: Vehicle, ids: string[]): string[] {
  const foes = new Set(ids);
  if (v.lastHitBy && world.vehicles.some((x) => x.id === v.lastHitBy)) foes.add(v.lastHitBy);
  return [...foes];
}

function robbersOf(world: World, me: Vehicle): Vehicle[] {
  return world.vehicles.filter((v) => v.brain && me.defeat!.foes.includes(v.id) && (isRaider(v) || wantsLoot(world, v, me)));
}

function sendToLoot(world: World, me: Vehicle, robbers: Vehicle[]): void {
  for (const robber of robbers.filter((v) => !isLooting(v, me.id))) lootRobbed(world, robber.id, me.id);
}

function isLooting(v: Vehicle, targetId: string): boolean {
  const top = v.brain!.goals.at(-1);
  return top?.kind === "loot" && top.targetId === targetId;
}

function settleRevenge(world: World, me: Vehicle): void {
  const held = me.lastHitBy ? stateOf(world, "revenge", me.lastHitBy, me.id) : null;
  if (held) endState(world, held, "fulfilled");
}

function dropOrdersAt(shooter: Vehicle, targetId: string): void {
  for (const [weaponId, order] of Object.entries(shooter.weaponOrders))
    if (order.targetId === targetId) delete shooter.weaponOrders[weaponId];
}

export function advanceNpcKnockouts(world: World): void {
  for (const v of world.vehicles.filter((x) => x.id !== world.player.vehicleId && x.id !== world.chaosHighway?.hauler.id)) {
    if (v.defeat?.phase === "out") advanceNpcKnockout(world, v);
    else if (v.defeat?.phase === "retreat") advanceRetreat(world, v);
  }
}

function advanceNpcKnockout(world: World, v: Vehicle): void {
  const defeat = v.defeat!;
  if (heldDown(world, v)) return;
  defeat.turns++;
  if (foesHoldDown(world, v, defeat) && defeat.turns < RULES.knockoutMaxTurns) return;
  patchBrokenCore(v);
  v.defeat = { ...defeat, phase: "retreat", unseen: 0 };
  world.events.push({ t: "npcWake", vehicle: v.id, gaveUp: defeat.gaveUp });
}

function heldDown(world: World, v: Vehicle): boolean {
  const me = playerVehicle(world);
  const job = me.job;
  if (job?.kind !== "refit" || job.pickup?.from !== "truck") return false;
  return job.pickup.vehicleId === v.id && vehicleHasPerk(world, me, "teardown");
}

function foesHoldDown(world: World, v: Vehicle, defeat: Defeat): boolean {
  return foeWatches(world, v, defeat.foes) || (defeat.gaveUp && robberComing(world, v, defeat.foes));
}

function foeWatches(world: World, v: Vehicle, foes: string[]): boolean {
  return world.vehicles.some((x) => foes.includes(x.id) && canVehicleSee(world, x, v.pos));
}

function robberComing(world: World, v: Vehicle, foes: string[]): boolean {
  return world.vehicles.some((x) => foes.includes(x.id) && setToLoot(x, v.id));
}

function advanceRetreat(world: World, v: Vehicle): void {
  const defeat = v.defeat!;
  defeat.unseen = inPlayerView(world, v.pos) ? 0 : defeat.unseen + 1;
  if (defeat.unseen < RULES.retreatTeleportTurns || staysPut(world, v)) return;
  const spot = hiddenHomeSpot(world, v);
  if (spot) teleportHome(world, v, spot);
}

function staysPut(world: World, v: Vehicle): boolean {
  return holdsRearm(v) || towOf(world, v.id) !== null || answered(world, v) || isSunwardMember(v);
}

function answered(world: World, v: Vehicle): boolean {
  return world.states.some((s) => s.kind === "answering" && s.other === v.id);
}

function inPlayerView(world: World, pos: Vec): boolean {
  return dist(playerVehicle(world).pos, pos) <= grayRadius(world);
}

function hiddenHomeSpot(world: World, v: Vehicle): Vec | null {
  const home = homeOf(world, v);
  const radius = chassisDef(v.chassisId).radius;
  const pads = [...sitePads(home)].sort((a, b) => dist(v.pos, a) - dist(v.pos, b));
  return pads.find((pad) => !inPlayerView(world, pad) && isFree(world, pad, radius, v.id)) ?? null;
}

function homeOf(world: World, v: Vehicle): Site {
  const home = npcHomeSite(world, v);
  if (!home) throw new Error(`${v.id} knows no home to retreat to`);
  return home;
}

function teleportHome(world: World, v: Vehicle, spot: Vec): void {
  v.pos = { ...spot };
  v.speed = 0;
  v.order = null;
  v.trail = [];
  delete v.brain!.farRoute;
}

export function refitAtHome(world: World, v: Vehicle): void {
  const template = NPCS[v.brain!.templateId];
  const loadout = generateNpcLoadout(world, template, v.chassisId);
  const fresh = makeVehicle(world, { faction: v.faction, ...loadout, pos: v.pos, heading: v.heading, brain: null });
  v.items = fresh.items;
  v.resources = { ...fresh.resources!, money: getResources(world, v).money };
  v.job = null;
  delete v.defeat;
}

function robbedLoot(w: World, victimId: string): Vehicle | SalvageStock | undefined {
  const victim = w.vehicles.find((v) => v.id === victimId);
  if (victim && isKnockedOut(victim)) return victim;
  return w.salvage.find((s) => s.id === wreckStockId(victimId));
}

export function lootRobbed(w: World, robberId: string, victimId: string): void {
  const robber = w.vehicles.find((v) => v.id === robberId);
  if (!robber) return;
  const stock = robbedLoot(w, victimId);
  if (!stock) throw new Error(`${robberId} won a robbery, but ${victimId} left no stock`);
  pushGoal(w, robber, { kind: 'loot', targetId: stock.id, destination: { ...stock.pos }, phase: 'travel', reason: 'lootRobbed' });
  for (const pile of spilledBy(w, victimId)) pushGoal(w, robber, { kind: 'loot', targetId: pile.id, destination: { ...pile.pos }, phase: 'travel', reason: 'takeSpilledCargo' });
}

function spilledBy(w: World, victimId: string): SalvageStock[] {
  return w.salvage.filter((s) => s.id.startsWith(`spill-${victimId}-`) && (Object.values(s.goods).some((n) => n > 0) || s.parts.length > 0));
}
