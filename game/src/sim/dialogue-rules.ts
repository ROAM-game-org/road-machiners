
import { MOMENT_IDS, type MomentId } from '../data/moments';
import { hearMoment, momentDue } from './moments';
import { owedBy } from './crime';
import { answerDemand, callsPartner, demandOpen, huntedCases, isMarshal, payHailedBounty, hearTerms } from './marshals';
import { pickLesson } from './lessons';
import { pickStory } from './road-stories';
import { canAskHelp, helpAnswer, joinPlayerFight, turnDownCall } from './help-call';
import { canHireGuard, dismissGuard, guardFee, guardTaken, hireGuard, isPlayerGuard } from './hire';
import { COLD_LINES, FAR_FROM_TOWN_TILES, TOPIC_GATES, type ConditionId, type DialogueOption, type EffectId, type LineId, type PrepareId, type TopicId } from '../data/dialogue';
import type { Mood } from '../data/personalities';
import { REFUSE_KNOWN_AT } from '../data/npc-behavior';
import { bandAtLeast, personalTerm, stanceToward } from './relations';
import { CONTRACTS } from '../data/market';
import { GAME_NOTES, isNoteId, LOCALS, WAGON_LEADS, type LocalDef, type NoteId } from '../data/locals';
import { TRADE_TIP } from '../data/npcs';
import { PERK_NUMBERS } from '../data/skills';
import { WAGON_SEVEN, WAGON_TALK } from '../data/salvage';
import { REGION, type TownDef } from '../data/region';
import { playerVehicle } from './damage';
import { discoverSite } from './locations';
import { gridSquareOf } from './map-grid';
import { awakeFoesOf, inCombat, inCombatWith, isHostile } from './combat';
import { defyThreat, patchGoal, startTow, topGoal } from './npc-activities';
import { soughtBy, noteLead } from './leads';
import { requireShop, haulBlocked, searchRefusal, isExpired, shopAt, shopState, takeContract, type Contract, goodValue, priceAtPressure, standingPrice, vehicleValue } from './market';
import { escortBlocked, heldEscort, holdEscort, releaseHold, type EscortContract } from './escort-job';
import { recall, sightingOf } from './memory';
import { askHandover, handoverWith, parcelFor } from './parcel';
import { heardRumor, siteRumor, tradeTip, type Rumor } from './rumors';
import { closeEncounter, encounterOfTopic, favorAmount, moveStory, pendingFor, requirePending, storyBeatDue, tipPrice, tipTarget } from './encounters';
import { hasBasic, hasPerk, practice } from './progress';
import { forgetLookWarning, knowsCargo, warnsOffLooker } from './look-over';
import { abandonSpill, agreeTruce, answerPlea, standDownBeggar, backOffClaims, defyClaims, guardsClaim, answersPlea, answersSurrender, offeredSurrenderBy, answersThreat, giveUpTo, handedOver, hasStrandedPrey, hasStrippable, judgedWorthOffer, offersGiveUp, pendingPlea, playerPleaded, settlePlayerPlea, settleThreat, settleCashThreat, payOff, spillClaimOn, standDownTo, yieldTo, type ThreatAnswer } from './parley';
import { answerLootWarning, answerWarning, lootsBesidePlayer, pendingWarningTo, playerWarns, warnRefusalOf, type WarnAnswer } from './loot-warning';
import { talkOf } from './dialogue';
import { cashCut, haulVar, ransomOf, showsHaul } from './haul';
import { hasCargo, hasSalvage, isStoryWreck, storyStock, type ClaimContract } from './salvage';
import { acceptClaimBid, bidData, playerBid, refuseClaimBid } from './claim-bid';
import { claimPartHeld, findClaim, leadOf, rivalRunning } from './claims';
import { agreePatch, canFixItself, canTakeWornPatch, needsPatch, patchTerms } from './patch';
import { decide, isWeak, npcProfile, wantsLoot } from './npc-decisions';
import { isStranded } from './stats';
import { addState, aidData, declareFeud, stateOf, towData } from './states';
import { agreeAid, aidHolds, aidPrice, canSpareFor, hasAid, isLow, playerAid, refuseAid, spareAid, wantedAid, type AidAmounts } from './aid';
import { spread, startTrade, tradeWith, transfer } from './economy';
import { acceptOffer, canTowNpc, isTowing, hitchNpc, isOnRope, npcTowTerms, playerTow, playerTowing, refuseOffer, releaseNpc, strandedPlayerAt, towWaitsForFight } from './tow';
import type { Call, CallVar, CallVars, DirectionTarget, GridItem, MemoryFact, MoneyReason, NpcState, Plea, TopicOutcome, Vehicle, World } from './types';
import { bearing, dist, type Vec } from './vec';
import { craterNews, giveWord, knowsTheCrater, prepareVigilCall, refuseVigil, vigilCallDue } from './sunward-crater';
import { directionsTo } from './directions';
import { fairM } from './money';

function mayDemand(world: World, npc: Vehicle): boolean {
  return world.player.talked[npc.id]?.demand === undefined && knowsCargo(world, npc, playerVehicle(world));
}

function fightsPlayer(world: World, npc: Vehicle): boolean {
  const top = topGoal(npc);
  return top?.kind === 'fight' && top.targetId === world.player.vehicleId;
}

function demandsOnTop(world: World, npc: Vehicle, cargo: boolean): boolean {
  const top = topGoal(npc);
  if (top?.kind !== 'fight' || !fightsPlayer(world, npc) || top.demands !== true) return false;
  if (!mayDemand(world, npc)) return false;
  const ransom = ransomOf(world, npc, playerVehicle(world));
  return cargo ? ransom.haul.length > 0 : ransom.haul.length === 0 && ransom.money > 0;
}

function sightingsVar(vars: CallVars): Extract<CallVar, { kind: 'sightings' }> {
  const v = vars.sighting;
  if (v?.kind !== 'sightings') throw new Error('The call has no sightings value');
  return v;
}

export type Condition = (world: World, npc: Vehicle, vars: CallVars) => boolean;
export type Effect = (world: World, npc: Vehicle, call: Call) => void;
export type Prepare = (world: World, npc: Vehicle) => CallVars;

function knownTowns(npc: Vehicle): TownDef[] {
  return npcProfile(npc).towns.map((id) => {
    const town = REGION.towns.find((t) => t.id === id);
    if (!town) throw new Error(`Unknown town ${id}`);
    return town;
  });
}

function nearestKnownTown(world: World, npc: Vehicle): TownDef {
  const me = playerVehicle(world).pos;
  const towns = knownTowns(npc);
  if (towns.length === 0) throw new Error(`${npc.id} knows no town`);
  return towns.reduce((a, b) => (dist(me, a.pos) <= dist(me, b.pos) ? a : b));
}

function settleDemand(world: World, npc: Vehicle, outcome: TopicOutcome): void {
  world.player.talked[npc.id] = { ...world.player.talked[npc.id], demand: outcome };
}

function settle(world: World, npc: Vehicle, call: Call, outcome: TopicOutcome): void {
  if (!call.topic) throw new Error('Only a topic can be settled');
  world.player.talked[npc.id] = { ...world.player.talked[npc.id], [call.topic]: outcome };
}

function answerOf(vars: CallVars): string | null {
  const v = vars.answer;
  if (v === undefined) return null;
  if (v.kind !== 'answer') throw new Error(`The answer value holds a ${v.kind}`);
  return v.option;
}

function namesHaul(vars: CallVars): boolean {
  const v = vars.haul;
  return v?.kind === 'haul' && (v.parts.length > 0 || Object.keys(v.goods).length > 0);
}

function priceOf(vars: CallVars): number {
  const v = vars.price;
  return v?.kind === 'money' ? v.amount : 0;
}

function priceVars(money: number): CallVars {
  return money > 0 ? { price: { kind: 'money', amount: money } } : {};
}

function shownPrice(world: World, npc: Vehicle, call: Call): number {
  const named = priceOf(call.vars);
  if (named <= 0 || named !== ransomOf(world, npc, playerVehicle(world)).money) throw new Error(`${npc.id} named a different price than the one the player pays`);
  return named;
}

function ransomVars(world: World, npc: Vehicle): CallVars {
  const ransom = ransomOf(world, npc, playerVehicle(world));
  return { haul: haulVar(ransom.haul), ...priceVars(ransom.money) };
}

function shownHaul(world: World, npc: Vehicle, call: Call): GridItem[] {
  const me = playerVehicle(world);
  const haul = handedOver(world, me, npc);
  if (!showsHaul(call.vars.haul, haul)) throw new Error(`${npc.id} named a different haul than the one the player drops`);
  return haul;
}

function settleOpen(world: World, npc: Vehicle, call: Call, outcome: TopicOutcome): void {
  if (!call.topic) throw new Error('Only a topic can be settled');
  if (world.player.talked[npc.id]?.[call.topic] === undefined) settle(world, npc, call, outcome);
}

function settleTopic(world: World, npc: Vehicle, topic: TopicId, outcome: TopicOutcome): void {
  world.player.talked[npc.id] = { ...world.player.talked[npc.id], [topic]: outcome };
}

function momentOfCall(call: Call): MomentId {
  const topic = call.topic;
  if (!topic || !(MOMENT_IDS as readonly string[]).includes(topic)) throw new Error(`The call on ${topic} is no moment`);
  return topic as MomentId;
}

function closeCall(world: World, npc: Vehicle, call: Call): void {
  if (!call.topic) throw new Error('Only a topic can end an encounter');
  closeEncounter(world, npc, encounterOfTopic(call.topic));
}

function rumorVars(world: World, rumor: Rumor): CallVars {
  const me = playerVehicle(world).pos;
  if (rumor.site) return { site: { kind: 'site', id: rumor.id }, way: wayVar(world, me, { kind: 'site', id: rumor.id }) };
  return { way: wayVar(world, me, { kind: 'spot', pos: rumor.pos, clue: 'wreck' }), square: { kind: 'square', ...gridSquareOf(rumor.pos) } };
}

function discoverNewsSite(world: World, call: Call): void {
  const v = call.vars.site;
  if (v?.kind !== 'site' || world.player.discovered.includes(v.id)) return;
  const site = [...REGION.towns, ...REGION.locations].find((s) => s.id === v.id);
  if (!site) throw new Error(`Unknown site ${v.id}`);
  discoverSite(world, site);
}

function markNewsWreck(world: World, npc: Vehicle, call: Call): void {
  const rumor = heardRumor(world, npc);
  if (call.vars.site === undefined && call.vars.way !== undefined && rumor && !rumor.site) world.player.rumored.push(rumor.id);
}

function angerCourier(world: World, npc: Vehicle): void {
  declareFeud(world, npc, world.player.vehicleId);
  addState(world, 'revenge', npc.id, world.player.vehicleId, { kind: 'none' });
}

function payOnRadio(world: World, from: Vehicle, to: Vehicle, amount: number, reason: MoneyReason): void {
  transfer(world, from, to, amount);
  world.events.push({ t: 'money', amount: to.id === world.player.vehicleId ? amount : -amount, reason });
}

function backOff(world: World, npc: Vehicle): void {
  addState(world, 'backedOff', npc.id, world.player.vehicleId, { kind: 'none' });
}

function answerChallenge(world: World, npc: Vehicle, call: Call): void {
  const answer = threatAnswer(call);
  if (answer === 'comply') {
    backOff(world, npc);
    practice(world, 'deal', 1, null, npc.id);
  } else defyThreat(world, npc, playerVehicle(world), answer, answer === 'fightBack' ? 'calledOut' : undefined);
  settle(world, npc, call, answer === 'comply' ? 'agreed' : 'refused');
}

function playerPlea(call: Call): Plea {
  if (call.topic === 'truce') return 'truce';
  if (call.topic === 'mercy') return 'mercy';
  throw new Error(`Topic ${call.topic} holds no plea`);
}

function threatAnswer(call: Call): ThreatAnswer {
  const option = answerOf(call.vars);
  if (option !== 'comply' && option !== 'fightBack' && option !== 'flee') throw new Error(`Bad threat answer ${option}`);
  return option;
}

function warnAnswer(call: Call): WarnAnswer {
  const option = answerOf(call.vars);
  if (option !== 'comply' && option !== 'refuse' && option !== 'fightBack') throw new Error(`Bad warning answer ${option}`);
  return option;
}

function warnRefusal(call: Call): 'leave' | 'fight' {
  const option = answerOf(call.vars);
  if (option !== 'leave' && option !== 'fight') throw new Error(`Bad warning refusal ${option}`);
  return option;
}

function inPatch(world: World, id: string): boolean {
  return world.states.some((s) => s.kind === 'patch' && (s.holder === id || s.other === id));
}

function bidFrom(world: World, npc: Vehicle) {
  const bid = playerBid(world);
  return bid?.holder === npc.id && !bidData(bid).accepted ? bid : null;
}

function offerBy(world: World, npc: Vehicle) {
  const tow = playerTow(world);
  return tow?.holder === npc.id && !towData(tow).hitched ? tow : null;
}

type PriceFact = Extract<MemoryFact, { kind: 'prices' }>;

function lastTownMemory(npc: Vehicle): PriceFact | null {
  const memory = recall(npc, 'prices').find((m) => REGION.towns.some((t) => t.id === m.fact.shop));
  return memory?.fact ?? null;
}

function rememberedPrices(world: World, fact: PriceFact): { good: string; buy: number; sell: number }[] {
  const margin = spread(world);
  return Object.entries(fact.pressure).map(([good, pressure]) => ({
    good,
    buy: priceAtPressure(fact.shop, good, pressure, 'buy', margin),
    sell: priceAtPressure(fact.shop, good, pressure, 'sell', margin),
  }));
}

function trucePrice(npc: Vehicle): number {
  return fairM(vehicleValue(npc) * PERK_NUMBERS.paidTruce.share);
}

function aidVar(a: AidAmounts): CallVar {
  return { kind: 'aid', fuel: a.fuel, supplies: a.supplies };
}

function namedAid(call: Call): AidAmounts {
  const v = call.vars.aid;
  if (v?.kind !== 'aid') throw new Error('The topic named no fuel or supplies');
  return { fuel: v.fuel, supplies: v.supplies };
}

function namedPrice(call: Pick<Call, 'vars'>): number {
  const v = call.vars.price;
  if (v?.kind !== 'money') throw new Error('The topic named no price');
  return v.amount;
}

function pendingAid(world: World, npc: Vehicle): NpcState | null {
  const s = stateOf(world, 'aid', npc.id, world.player.vehicleId);
  return s && !aidData(s).agreed ? s : null;
}

function requirePendingAid(world: World, npc: Vehicle): NpcState {
  const s = pendingAid(world, npc);
  if (!s) throw new Error(`${npc.id} has no aid offer pending`);
  return s;
}

function aidAnswer(world: World, npc: Vehicle): CallVars {
  const gives = canSpareFor(world, npc) && decide(world, npc, 'aidAsked', world.player.vehicleId, null) === 'give';
  if (!gives) return { answer: { kind: 'answer', option: 'refuse' } };
  return { answer: { kind: 'answer', option: 'give' }, aid: aidVar(spareAid(world, npc)) };
}

export const HELP_OFFERS: readonly TopicId[] = ['offerAid', 'offerTow', 'offerPatch', 'offerPatchWorn'];

const HELP_TOPICS: readonly TopicId[] = [...HELP_OFFERS, 'patchRequest'];

export function helpedByPlayer(world: World, npc: Vehicle): boolean {
  const talked = world.player.talked[npc.id];
  return HELP_TOPICS.some((topic) => talked?.[topic] === 'done' || talked?.[topic] === 'agreed');
}

export function opensHelp(world: World, npc: Vehicle): boolean {
  return helpedByPlayer(world, npc) || bandAtLeast(stanceToward(world, npc), 'friendly');
}

export function talksTo(world: World, npc: Vehicle): boolean {
  return bandAtLeast(stanceToward(world, npc), 'neutral');
}

export function gateOpen(world: World, npc: Vehicle, topic: TopicId): boolean {
  const gate = TOPIC_GATES[topic];
  if (gate === 'service') return talksTo(world, npc);
  return gate !== 'rescue' || stanceToward(world, npc) !== 'hostile';
}

export function coldLine(world: World, npc: Vehicle, topics: readonly TopicId[]): LineId | null {
  if (inCombatWith(world, npc, playerVehicle(world)) || talksTo(world, npc) || !topics.some((id) => TOPIC_GATES[id] === 'service')) return null;
  return personalTerm(npc, world.player.vehicleId) <= REFUSE_KNOWN_AT ? COLD_LINES.known : COLD_LINES.kind;
}

function farFromKnownTowns(world: World, npc: Vehicle): boolean {
  if (npcProfile(npc).towns.length === 0) return false;
  return dist(playerVehicle(world).pos, nearestKnownTown(world, npc).pos) > FAR_FROM_TOWN_TILES;
}

export function moodOf(world: World, npc: Vehicle): Mood | null {
  const me = playerVehicle(world);
  if (fightsPlayer(world, npc)) return 'attacking';
  const foes = awakeFoesOf(world, me);
  if (inCombat(world, me) && foes.length > 0 && !foes.some((foe) => foe.id === npc.id)) return 'underFire';
  if (isStranded(world, me)) return 'stranded';
  if (inCombat(world, me)) return 'justFought';
  return dealMood(world, npc);
}

function dealMood(world: World, npc: Vehicle): Mood | null {
  if (heldEscort(world)?.client === npc.id) return 'escorted';
  if (playerTowing(world)?.other === npc.id) return 'towed';
  return isPlayerGuard(world, npc) ? 'guarded' : null;
}

export const CONDITIONS: Record<ConditionId, Condition> = {
  attacksPlayer: (world, npc) => fightsPlayer(world, npc),
  farFromTown: (world, npc) => farFromKnownTowns(world, npc),
  bountyDemandOpen: (world, npc) => isMarshal(npc) && demandOpen(world, npc, playerVehicle(world)) !== null,
  huntsPlayer: (world, npc) => isMarshal(npc) && huntedCases(world, npc, world.player.vehicleId).length > 0,
  callsPartner: (world, npc) => callsPartner(world, npc),
  trucesForGood: (world, npc) => !callsPartner(world, npc),
  firstVigilCall: (world, npc) => vigilCallDue(world, npc, 1),
  secondVigilCall: (world, npc) => vigilCallDue(world, npc, 2),
  lastVigilCall: (world, npc) => vigilCallDue(world, npc, 3),
  knowsTheCrater: (world, npc) => knowsTheCrater(world, npc),
  canPayTalk: (world, _npc, vars) => world.player.money >= namedPrice({ vars }),
  helpAskable: (world, npc) => canAskHelp(world, npc),
  helpComes: (_world, _npc, vars) => answerOf(vars) === 'help',
  helpRefuses: (_world, _npc, vars) => answerOf(vars) === 'refuse',
  helpOutgunned: (_world, _npc, vars) => answerOf(vars) === 'outgunned',
  mercForHire: (world, npc) => world.player.talked[npc.id]?.hireGuard !== 'refused' && canHireGuard(world, npc),
  takesGuard: (_world, _npc, vars) => answerOf(vars) === 'take',
  refusesGuard: (_world, _npc, vars) => answerOf(vars) === 'decline',
  canPayGuard: (world, _npc, vars) => world.player.money >= namedPrice({ vars }),
  guardOfMine: (world, npc) => isPlayerGuard(world, npc),
  knowsTown: (_world, npc) => knownTowns(npc).length > 0,
  bidsForClaim: (world, npc) => bidFrom(world, npc) !== null,
  offersPaidTow: (world, npc) => {
    const tow = offerBy(world, npc);
    return tow !== null && towData(tow).fee > 0;
  },
  offersFreeTow: (world, npc) => {
    const tow = offerBy(world, npc);
    return tow !== null && towData(tow).fee === 0;
  },
  canTowPlayer: (world, npc) => strandedPlayerAt(world, npc) !== null && topGoal(npc)?.kind !== 'tow',
  playerNeedsPatch: (world) => needsPatch(world, playerVehicle(world)) && !inPatch(world, world.player.vehicleId),
  npcNeedsPatch: (world, npc) => needsPatch(world, npc) && !canFixItself(world, npc) && !inPatch(world, npc.id),
  npcWorn: (world, npc) => canTakeWornPatch(world, npc) && !canFixItself(world, npc) && !inPatch(world, npc.id) && !isTowing(world, npc.id) && !isStranded(world, playerVehicle(world)),
  npcOffRope: (world, npc) => !isOnRope(world, npc.id),
  playerPatches: (world) => hasBasic(world, 'patching'),
  lookWarned: (world, npc) => warnsOffLooker(world, npc),
  escortFollowed: (world, npc) => {
    const job = heldEscort(world);
    return job !== null && job.client === npc.id && job.holdUntil === null;
  },
  escortHeld: (world, npc) => {
    const job = heldEscort(world);
    return job !== null && job.client === npc.id && job.holdUntil !== null;
  },
  noTrade: (world, npc) => tradeWith(world, npc) === null,
  npcCalm: (world, npc) => !inCombat(world, npc),
  playerCalm: (world) => !towWaitsForFight(world, playerVehicle(world)),
  hasDeal: (_world, _npc, vars) => vars.deal !== undefined,
  noDeal: (_world, _npc, vars) => vars.deal === undefined,
  hasHaul: (_world, _npc, vars) => namesHaul(vars),
  noHaul: (_world, _npc, vars) => !namesHaul(vars),
  demandsCargo: (world, npc) => !isStranded(world, npc) && !hasStrandedPrey(world, npc) && demandsOnTop(world, npc, true),
  demandsCut: (world, npc) => !isStranded(world, npc) && !hasStrandedPrey(world, npc) && demandsOnTop(world, npc, false),
  namesPrice: (_world, _npc, vars) => priceOf(vars) > 0,
  noPrice: (_world, _npc, vars) => priceOf(vars) <= 0,
  canPayPrice: (world, _npc, vars) => priceOf(vars) > 0 && world.player.money >= priceOf(vars),
  noCargoRob: (world, npc) => world.player.talked[npc.id]?.rob === undefined,
  noCutRob: (world, npc) => world.player.talked[npc.id]?.robCut === undefined,
  demandsSurrender: (world, npc) => hasStrandedPrey(world, npc) && wantsLoot(world, npc, playerVehicle(world)) && hasStrippable(world, npc, playerVehicle(world)),
  demandsGiveUp: (world, npc) => offersGiveUp(world, npc) && judgedWorthOffer(world, npc),
  npcBeaten: (world, npc) => isWeak(world, npc),
  notOfferedYield: (world, npc) => !offeredSurrenderBy(world, npc, playerVehicle(world)),
  guardsClaim: (world, npc) => guardsClaim(world, npc),
  claimsSpill: (world, npc) => spillClaimOn(world, npc) !== null,
  atOdds: (world, npc) => isHostile(world, npc, playerVehicle(world)),
  atPeace: (world, npc) => !isHostile(world, npc, playerVehicle(world)),
  noPlayerPlea: (world, npc) => !playerPleaded(world, npc),
  npcHasCargo: (_world, npc) => hasCargo(npc),
  offersTruce: (world, npc) => pendingPlea(world, npc) === 'truce',
  begsMercy: (world, npc) => pendingPlea(world, npc) === 'mercy',
  demandsToll: (_world, _npc, vars) => answerOf(vars) === 'demand',
  accepts: (_world, _npc, vars) => answerOf(vars) === 'yes',
  refuses: (_world, _npc, vars) => answerOf(vars) === 'no',
  complies: (_world, _npc, vars) => answerOf(vars) === 'comply',
  resists: (_world, _npc, vars) => answerOf(vars) === 'fightBack',
  runs: (_world, _npc, vars) => answerOf(vars) === 'flee',
  claimsPlayerLoot: (world, npc) => lootsBesidePlayer(world, npc),
  holdsOn: (_world, _npc, vars) => answerOf(vars) === 'refuse',
  warnsPlayerOff: (world, npc) => pendingWarningTo(world, npc) !== null,
  yieldsLoot: (_world, _npc, vars) => answerOf(vars) === 'leave',
  fightsForLoot: (_world, _npc, vars) => answerOf(vars) === 'fight',
  canTowNpc: (world, npc) => canTowNpc(world, npc),
  towedByPlayer: (world, npc) => playerTowing(world)?.other === npc.id,
  knowsLastTown: (world, npc) => hasPerk(world, 'marketEars') && lastTownMemory(npc) !== null,
  hearsRumor: (world, npc) => hasPerk(world, 'rumorMill') && heardRumor(world, npc) !== null,
  rumorOfSite: (_world, _npc, vars) => vars.site !== undefined,
  rumorOfWreck: (_world, _npc, vars) => vars.site === undefined,
  canPayTruce: (world, npc) => hasPerk(world, 'paidTruce') && world.player.money >= trucePrice(npc),
  npcLow: (world, npc) => hasAid(wantedAid(world, npc)),
  playerLow: (world) => isLow(world, playerVehicle(world)),
  noAid: (world) => playerAid(world) === null,
  aidHolds: (world, npc) => aidHolds(world, npc, playerVehicle(world)),
  aidGiven: (_world, _npc, vars) => answerOf(vars) === 'give',
  aidRefused: (_world, _npc, vars) => answerOf(vars) === 'refuse',
  offersAid: (world, npc) => pendingAid(world, npc) !== null,
  offersTale: (world, npc) => pendingFor(world, npc, 'tale'),
  offersTip: (world, npc) => pendingFor(world, npc, 'tip') && tipTarget(world, npc) !== null,
  callsOut: (world, npc) => pendingFor(world, npc, 'challenge'),
  asksCourierAid: (world, npc) => pendingFor(world, npc, 'courier'),
  newsOfSite: (_world, _npc, vars) => vars.site !== undefined,
  newsOfWreck: (_world, _npc, vars) => vars.site === undefined && vars.way !== undefined,
  newsOfTip: (_world, _npc, vars) => vars.tip !== undefined,
  courierThanksDue: (world, npc) => storyBeatDue(world, npc) === 'courierThanks',
  courierSquareDue: (world, npc) => storyBeatDue(world, npc) === 'courierSquare',
  courierColdDue: (world, npc) => storyBeatDue(world, npc) === 'courierCold',
  courierGrudgeDue: (world, npc) => storyBeatDue(world, npc) === 'courierGrudge',
  courierFavorDue: (world, npc) => storyBeatDue(world, npc) === 'courierFavor',
  fromTheWestDue: (world, npc) => momentDue(world, npc, 'fromTheWest'),
  eightToNineDue: (world, npc) => momentDue(world, npc, 'eightToNine'),
  crucibleDue: (world, npc) => momentDue(world, npc, 'crucible'),
  seeksSomeone: (world, npc) => soughtBy(world, npc).length > 0,
  hasParcelFor: (world, npc) => parcelFor(world, npc) !== null,
  noHandover: (world, npc) => handoverWith(world, npc) === null,
  sawSought: (_world, _npc, vars) => sightingsVar(vars).told.some((t) => t.seen !== null),
  missedSought: (_world, _npc, vars) => sightingsVar(vars).told.every((t) => t.seen === null),
  heardWagonNearby: (world, npc) => WAGON_LEADS.some((note) => holdsNote(world, note)) && dist(npc.pos, storyStock(world, WAGON_SEVEN).pos) <= WAGON_TALK.reach,
  nearClaimWreck: (world, npc) => claimSeenBy(world, npc) !== null,
  rivalAsked: (world, npc) => rivalNearWreck(world, requireClaimSeen(world, npc)),
  noRivalAsked: (world, npc) => !rivalNearWreck(world, requireClaimSeen(world, npc)),
};

export const EFFECTS: Record<EffectId, Effect> = {
  payBounty: (world, npc) => answerDemand(world, npc, playerVehicle(world), 'pay'),
  refuseBounty: (world, npc) => { if (demandOpen(world, npc, playerVehicle(world))) answerDemand(world, npc, playerVehicle(world), 'refuse'); },
  payBountyHail: (world, npc) => payHailedBounty(world, npc, playerVehicle(world)),
  acceptOffering: (world, npc) => { giveWord(world, playerVehicle(world), npc); },
  refuseVigil: (world, npc) => refuseVigil(world, npc),
  payTalk: (world, npc, call) => payOnRadio(world, playerVehicle(world), npc, namedPrice(call), { kind: 'talkFee', vehicle: npc.id }),
  revealTown: (world, _npc, call) => {
    const v = call.vars.town;
    if (v?.kind !== 'town') throw new Error('revealTown needs a town value');
    const town = REGION.towns.find((t) => t.id === v.id)!;
    if (!world.player.discovered.includes(town.id)) discoverSite(world, town);
  },
  acceptClaimBid: (world) => acceptClaimBid(world),
  refuseClaimBid: (world) => refuseClaimBid(world),
  acceptTow: (world) => acceptOffer(world),
  refuseTow: (world) => refuseOffer(world),
  askTow: (world, npc) => startTow(world, npc, playerVehicle(world), strandedPlayerAt(world, npc)!),
  startTrade: (world, npc) => startTrade(world, npc),
  holdEscort: (world) => holdEscort(world, requireEscort(world)),
  releaseHold: (world) => releaseHold(requireEscort(world)),
  agreePatch: (world, npc, call) => {
    const terms = call.vars.deal;
    if (terms?.kind !== 'deal') throw new Error('agreePatch needs deal terms');
    const deal = agreePatch(world, npc, terms);
    patchGoal(world, npc, playerVehicle(world), deal.holder === npc.id);
    settle(world, npc, call, 'agreed');
  },
  handOver: (world, npc, call) => {
    yieldTo(world, playerVehicle(world), npc, shownHaul(world, npc, call));
    settle(world, npc, call, 'agreed');
    practice(world, 'deal', 1, null, npc.id);
  },
  abandonSpill: (world, npc, call) => {
    const stock = spillClaimOn(world, npc);
    if (!stock) throw new Error(`${npc.id} claims no spilled cargo of the player`);
    abandonSpill(world, playerVehicle(world), npc, stock);
    settle(world, npc, call, 'agreed');
    practice(world, 'deal', 1, null, npc.id);
  },
  surrender: (world, npc, call) => {
    standDownTo(world, playerVehicle(world), npc);
    settle(world, npc, call, 'agreed');
    practice(world, 'deal', 1, null, npc.id);
  },
  yieldToPlayer: (world, npc, call) => {
    standDownTo(world, npc, playerVehicle(world));
    settle(world, npc, call, 'agreed');
    practice(world, 'deal', 1, null, npc.id);
  },
  askStandDown: (world, npc, call) => { call.vars = PREPARES.yieldAnswer(world, npc); },
  standDownPlea: (world, npc) => {
    standDownBeggar(world, npc);
    practice(world, 'deal', 1, null, npc.id);
  },
  giveUp: (world, npc, call) => {
    giveUpTo(world, playerVehicle(world), npc);
    settle(world, npc, call, 'agreed');
    practice(world, 'deal', 1, null, npc.id);
  },
  backOffClaim: (world, npc) => backOffClaims(world, npc),
  defyClaim: (world, npc, call) => {
    defyClaims(world, npc);
    settle(world, npc, call, 'refused');
  },
  acceptPlea: (world, npc) => answerPlea(world, npc, true),
  refusePlea: (world, npc) => answerPlea(world, npc, false),
  settlePlea: (world, npc, call) => {
    if (playerPlea(call) === 'mercy' && answerOf(call.vars) === 'yes') shownHaul(world, npc, call);
    settlePlayerPlea(world, npc, playerPlea(call), answerOf(call.vars) === 'yes');
  },
  paySpared: (world, npc, call) => {
    if (playerPlea(call) !== 'mercy' || answerOf(call.vars) !== 'yes') throw new Error('paySpared needs a granted mercy');
    settlePlayerPlea(world, npc, 'mercy', true, shownPrice(world, npc, call));
  },
  payDemand: (world, npc, call) => {
    payOff(world, playerVehicle(world), npc, shownPrice(world, npc, call));
    settleDemand(world, npc, 'agreed');
    practice(world, 'deal', 1, null, npc.id);
  },
  payTollMoney: (world, npc, call) => {
    if (answerOf(call.vars) !== 'demand') throw new Error('payTollMoney needs a demand answer');
    settlePlayerPlea(world, npc, 'truce', false);
    payOff(world, playerVehicle(world), npc, shownPrice(world, npc, call));
    settleDemand(world, npc, 'agreed');
    practice(world, 'deal', 1, null, npc.id);
  },
  settleDemandRefused: (world, npc) => settleDemand(world, npc, 'refused'),
  settleRobCut: (world, npc, call) => {
    const answer = threatAnswer(call);
    if (answer === 'comply' && priceOf(call.vars) !== cashCut(world, npc)) throw new Error(`${npc.id} named a different cut than the one it pays`);
    settleCashThreat(world, npc, answer);
    settle(world, npc, call, answer === 'comply' ? 'agreed' : 'refused');
    if (answer === 'comply') practice(world, 'deal', 1, null, npc.id);
  },
  withdrawPlea: (world, npc, call) => {
    settlePlayerPlea(world, npc, playerPlea(call), false);
    if (answerOf(call.vars) === 'demand') settleDemand(world, npc, 'refused');
  },
  payToll: (world, npc, call) => {
    if (answerOf(call.vars) !== 'demand') throw new Error('payToll needs a demand answer');
    settlePlayerPlea(world, npc, 'truce', false);
    yieldTo(world, playerVehicle(world), npc, shownHaul(world, npc, call));
    settleDemand(world, npc, 'agreed');
    practice(world, 'deal', 1, null, npc.id);
  },
  refuseToll: (world, npc, call) => {
    if (answerOf(call.vars) !== 'demand') throw new Error('refuseToll needs a demand answer');
    settlePlayerPlea(world, npc, 'truce', false);
    settleDemand(world, npc, 'refused');
  },
  hitchNpc: (world, npc) => hitchNpc(world, npc, false),
  hitchNpcFree: (world, npc) => hitchNpc(world, npc, true),
  releaseNpc: (world, npc) => releaseNpc(world, npc),
  endLookWarning: (world, npc) => forgetLookWarning(world, npc),
  answerLoadThreat: (world, npc, call) => {
    const answer = threatAnswer(call);
    settleThreat(world, npc, answer);
    world.player.talked[npc.id] = { ...world.player.talked[npc.id], rob: answer === 'comply' ? 'agreed' : 'refused' };
    if (answer === 'comply') practice(world, 'deal', 1, null, npc.id);
  },
  settleThreat: (world, npc, call) => {
    const answer = threatAnswer(call);
    settleThreat(world, npc, answer);
    settle(world, npc, call, answer === 'comply' ? 'agreed' : 'refused');
    if (answer === 'comply') practice(world, 'deal', 1, null, npc.id);
  },
  settleWarning: (world, npc, call) => {
    const answer = warnAnswer(call);
    playerWarns(world, npc, answer);
    settle(world, npc, call, answer === 'comply' ? 'agreed' : 'refused');
  },
  leaveLootWarning: (world, npc, call) => {
    answerLootWarning(world, npc, 'comply', warnRefusal(call));
    settle(world, npc, call, 'agreed');
  },
  refuseLootWarning: (world, npc, call) => {
    answerLootWarning(world, npc, 'refuse', warnRefusal(call));
    settle(world, npc, call, 'refused');
  },
  fightLootWarning: (world, npc, call) => {
    answerLootWarning(world, npc, 'fightBack', warnRefusal(call));
    settle(world, npc, call, 'refused');
  },
  hangUpLootWarning: (world, npc, call) => {
    if (pendingWarningTo(world, npc)) EFFECTS.refuseLootWarning(world, npc, call);
  },
  revealRumor: (world, npc, call) => {
    const rumor = heardRumor(world, npc);
    if (!rumor || (rumor.site !== null) !== (call.vars.site !== undefined)) throw new Error(`${npc.id} has no rumor to reveal`);
    if (rumor.site) discoverSite(world, rumor.site);
    else world.player.rumored.push(rumor.id);
  },
  joinFight: (world, npc) => joinPlayerFight(world, npc),
  turnDownCall: (world, npc) => turnDownCall(world, npc),
  hireGuard: (world, npc, call) => hireGuard(world, npc, namedPrice(call)),
  dismissGuard: (world, npc) => {
    if (!isPlayerGuard(world, npc)) throw new Error(`${npc.id} guards no one the player can dismiss`);
    dismissGuard(world);
  },
  payTruce: (world, npc, call) => {
    const price = call.vars.price;
    if (price?.kind !== 'money') throw new Error('payTruce needs a price');
    transfer(world, playerVehicle(world), npc, price.amount);
    agreeTruce(world, playerVehicle(world), npc, price.amount);
  },
  giveAidPaid: (world, npc, call) => { agreeAid(world, npc, { giver: 'player', ...namedAid(call), price: namedPrice(call), free: false }); },
  giveAidFree: (world, npc, call) => { agreeAid(world, npc, { giver: 'player', ...namedAid(call), price: 0, free: true }); },
  takeAid: (world, npc, call) => { agreeAid(world, npc, { giver: 'npc', ...namedAid(call), price: 0, free: true }); },
  acceptAidOffer: (world, npc) => {
    const { giver, fuel, supplies, price, free } = aidData(requirePendingAid(world, npc));
    agreeAid(world, npc, { giver, fuel, supplies, price, free });
  },
  refuseAidOffer: (world, npc) => refuseAid(world, npc),
  noteWagonRoad: (world) => learnNote(world, GAME_NOTES.wagonRoad),
  noteLead: (world, npc, call) => {
    for (const told of sightingsVar(call.vars).told) {
      if (told.seen === null) continue;
      const sought = soughtBy(world, npc).find((s) => s.contract === told.contract);
      const memory = sought && sightingOf(npc, sought.vehicle);
      if (!memory || told.seen.turns !== world.turn - memory.turn) throw new Error(`${npc.id} no longer remembers the sighting it told`);
      noteLead(world, told.contract, memory.fact.at, memory.turn);
    }
  },
  startHandover: (world, npc) => askHandover(world, npc),
  noteClaimLead: (world, npc) => noteClaimLead(world, npc),
  tellTale: (world, npc, call) => {
    requirePending(world, npc, 'tale');
    discoverNewsSite(world, call);
    settle(world, npc, call, 'done');
  },
  buyTip: (world, npc, call) => {
    requirePending(world, npc, 'tip');
    const target = tipTarget(world, npc);
    if (!target) throw new Error(`${npc.id} has no wreck to sell`);
    payOnRadio(world, playerVehicle(world), npc, namedPrice(call), { kind: 'tip', vehicle: npc.id });
    world.player.rumored.push(target.id);
    settle(world, npc, call, 'done');
  },
  declineEncounter: (world, npc, call) => {
    settleOpen(world, npc, call, 'refused');
    closeCall(world, npc, call);
  },
  endEncounter: (world, npc, call) => {
    settleOpen(world, npc, call, 'done');
    closeCall(world, npc, call);
  },
  backDown: (world, npc, call) => {
    backOff(world, npc);
    settle(world, npc, call, 'agreed');
    closeCall(world, npc, call);
  },
  answerChallenge: (world, npc, call) => answerChallenge(world, npc, call),
  acceptChallenge: (world, npc, call) => {
    defyThreat(world, npc, playerVehicle(world), 'fightBack', 'calledOut');
    settle(world, npc, call, 'refused');
    closeCall(world, npc, call);
  },
  courierFree: (world, npc, call) => {
    EFFECTS.giveAidFree(world, npc, call);
    moveStory(world, npc, ['asked'], 'promised', true);
    settle(world, npc, call, 'agreed');
    closeCall(world, npc, call);
  },
  courierPaid: (world, npc, call) => {
    EFFECTS.giveAidPaid(world, npc, call);
    moveStory(world, npc, ['asked'], 'promised', false);
    settle(world, npc, call, 'agreed');
    closeCall(world, npc, call);
  },
  courierRefuse: (world, npc, call) => {
    moveStory(world, npc, ['asked'], 'refused');
    settleOpen(world, npc, call, 'refused');
    closeCall(world, npc, call);
  },
  courierThank: (world, npc, call) => {
    discoverNewsSite(world, call);
    markNewsWreck(world, npc, call);
    moveStory(world, npc, ['helped'], 'owed');
    settle(world, npc, call, 'done');
  },
  courierSquareUp: (world, npc, call) => {
    moveStory(world, npc, ['paid'], 'ended');
    settle(world, npc, call, 'done');
  },
  courierColdShoulder: (world, npc, call) => {
    moveStory(world, npc, ['refused'], 'ended');
    settleTopic(world, npc, 'askAid', 'refused');
    settle(world, npc, call, 'done');
  },
  courierCallEven: (world, npc, call) => {
    const peace = answerOf(call.vars) === 'yes';
    settlePlayerPlea(world, npc, 'truce', peace);
    if (!peace) angerCourier(world, npc);
  },
  courierFight: (world, npc) => angerCourier(world, npc),
  courierEnd: (world, npc, call) => {
    moveStory(world, npc, ['helped', 'paid', 'refused', 'owed'], 'ended');
    settleOpen(world, npc, call, 'done');
  },
  courierPayFavor: (world, npc, call) => {
    const amount = favorAmount(world, npc);
    if (amount > 0) payOnRadio(world, npc, playerVehicle(world), amount, { kind: 'favor', vehicle: npc.id });
    moveStory(world, npc, ['owed'], 'ended');
    settle(world, npc, call, 'done');
  },
  hearMoment: (world, npc, call) => {
    hearMoment(world, npc, momentOfCall(call));
    settle(world, npc, call, 'done');
  },
  honkGoodbye: (world, npc) => void world.events.push({ t: 'honk', vehicle: npc.id }),
  settleDone: (world, npc, call) => settle(world, npc, call, 'done'),
  settleRefused: (world, npc, call) => settle(world, npc, call, 'refused'),
};

export const PREPARES: Record<PrepareId, Prepare> = {
  bountyOwed: (world) => hearTerms(world),
  roadLesson: (world, npc) => ({ lesson: { kind: 'line', line: pickLesson(world, npc, playerVehicle(world)) } }),
  vigilCall: (world) => prepareVigilCall(world),
  craterNews: (world, npc) => craterNews(world, npc),
  truceAnswer: (world, npc) => ({ answer: { kind: 'answer', option: answersPlea(world, npc, playerVehicle(world), 'truce') }, ...ransomVars(world, npc) }),
  mercyAnswer: (world, npc) => ({ answer: { kind: 'answer', option: answersPlea(world, npc, playerVehicle(world), 'mercy') }, ...ransomVars(world, npc) }),
  demandHaul: (world, npc) => ransomVars(world, npc),
  demandCut: (world, npc) => priceVars(ransomOf(world, npc, playerVehicle(world)).money),
  robCutAnswer: (world, npc) => ({ answer: { kind: 'answer', option: answersThreat(world, npc) }, ...priceVars(cashCut(world, npc)) }),
  yieldAnswer: (world, npc) => ({ answer: { kind: 'answer', option: answersSurrender(world, npc, playerVehicle(world)) ? 'yes' : 'no' } }),
  threatAnswer: (world, npc) => ({ answer: { kind: 'answer', option: answersThreat(world, npc) } }),
  warnAnswer: (world, npc) => ({ answer: { kind: 'answer', option: answerWarning(world, npc, playerVehicle(world)) } }),
  lootWarningTerms: (world, npc) => ({
    warnLine: { kind: 'line', line: talkOf(npc).warnOff },
    answer: { kind: 'answer', option: warnRefusalOf(world, npc, playerVehicle(world)) },
  }),
  npcTowTerms: (world, npc) => {
    const { site, fee } = npcTowTerms(world, npc);
    return { site: { kind: 'site', id: site.id }, fee: { kind: 'money', amount: fee } };
  },
  patchTerms: (world, npc): CallVars => {
    const deal = patchTerms(world, npc);
    return deal ? { deal } : {};
  },
  claimBidTerms: (world, npc) => {
    const bid = bidFrom(world, npc);
    if (!bid) throw new Error(`${npc.id} made no claim bid`);
    const claim = findClaim(world, bidData(bid).contract);
    if (!claim) throw new Error(`Claim bid ${bid.id} names no live claim`);
    return { town: { kind: 'town', id: claim.shop }, fee: { kind: 'money', amount: bidData(bid).price } };
  },
  towOffer: (world, npc) => {
    const tow = offerBy(world, npc);
    if (!tow) throw new Error(`${npc.id} made no tow offer`);
    const { site, fee } = towData(tow);
    return { town: { kind: 'town', id: site }, fee: { kind: 'money', amount: fee } };
  },
  lastTownPrices: (world, npc) => {
    const memory = lastTownMemory(npc);
    if (!memory) throw new Error(`${npc.id} remembers no town`);
    const town = memory.shop;
    return { town: { kind: 'town', id: town }, prices: { kind: 'prices', town, goods: rememberedPrices(world, memory) } };
  },
  nearestRumor: (world, npc): CallVars => {
    const rumor = heardRumor(world, npc);
    if (!rumor) throw new Error(`${npc.id} knows no rumor`);
    return rumorVars(world, rumor);
  },
  taleNews: (world, npc): CallVars => {
    const site = siteRumor(world, npc);
    const story: CallVar = { kind: 'line', line: pickStory(world, npc) };
    return site ? { ...rumorVars(world, site), story } : { tip: { kind: 'tip', tip: tradeTip(npc) }, story };
  },
  tipTerms: (world, npc): CallVars => {
    const target = tipTarget(world, npc);
    if (!target) throw new Error(`${npc.id} has no wreck to sell`);
    return { price: { kind: 'money', amount: tipPrice() }, ...rumorVars(world, target) };
  },
  courierNews: (world, npc): CallVars => {
    const rumor = heardRumor(world, npc);
    return rumor ? rumorVars(world, rumor) : { tip: { kind: 'tip', tip: tradeTip(npc) } };
  },
  courierFavorTerms: (world, npc): CallVars => ({ price: { kind: 'money', amount: favorAmount(world, npc) } }),
  lastSighting: (world, npc) => {
    const me = playerVehicle(world).pos;
    const told = soughtBy(world, npc).map((s) => {
      const memory = sightingOf(npc, s.vehicle);
      const seen = memory && { bearing: bearing(me, memory.fact.at), tiles: dist(me, memory.fact.at), turns: world.turn - memory.turn, heading: memory.fact.heading };
      return { contract: s.contract, driver: s.driver, seen };
    });
    return { sighting: { kind: 'sightings', told } };
  },
  tradeTip: (_world, npc) => ({ tip: { kind: 'tip', tip: tradeTip(npc) } }),
  trucePrice: (_world, npc) => ({ price: { kind: 'money', amount: trucePrice(npc) } }),
  helpAnswer: (world, npc) => ({ answer: { kind: 'answer', option: helpAnswer(world, npc) } }),
  guardOffer: (world, npc) => ({
    answer: { kind: 'answer', option: guardTaken(world, npc) ? 'take' : 'decline' },
    price: { kind: 'money', amount: guardFee(world, npc) },
  }),
  courierNeed: (world, npc) => {
    const wanted = wantedAid(world, npc, true);
    return { aid: aidVar(wanted), price: { kind: 'money', amount: aidPrice(world, npc, wanted) } };
  },
  aidWanted: (world, npc) => {
    const wanted = wantedAid(world, npc);
    return { aid: aidVar(wanted), price: { kind: 'money', amount: aidPrice(world, npc, wanted) } };
  },
  aidAnswer,
  aidOffered: (world, npc) => ({ aid: aidVar(aidData(requirePendingAid(world, npc))) }),
  claimWreckBearing: (world, npc) => {
    const claim = requireClaimSeen(world, npc);
    const lead = leadOf(claim.at, playerVehicle(world).pos);
    return { bearing: { kind: 'bearing', rad: lead.angle }, distance: { kind: 'distance', tiles: lead.distance } };
  },
  nearestTown: (world, npc) => {
    const town = nearestKnownTown(world, npc);
    return { town: { kind: 'town', id: town.id }, way: wayVar(world, playerVehicle(world).pos, { kind: 'site', id: town.id }) };
  },
};

function wayVar(world: World, from: Vec, target: DirectionTarget): CallVar {
  return { kind: 'directions', steps: directionsTo(world, from, target) };
}

export function localsAt(town: string): LocalDef[] {
  return Object.values(LOCALS).filter((l) => l.town === town);
}

export function localsIn(town: string, section: LocalDef['section']): LocalDef[] {
  return localsAt(town).filter((l) => l.section === section);
}

export function localOfQuest(questId: string): LocalDef | null {
  return Object.values(LOCALS).find((l) => l.quest === questId) ?? null;
}

export function boardFull(world: World): boolean {
  return world.player.contracts.length >= CONTRACTS.maxActive;
}

export function townOffers(world: World): Contract[] {
  const town = shopAt(world);
  if (!town) throw new Error('Not parked at a town, so no board is in reach');
  return shopState(world, town).contracts.filter((c) => !isExpired(world, c));
}

export function townWork(world: World): Contract | null {
  const open = townOffers(world).filter((c) => !haulBlocked(world, c) && !(c.kind === 'escort' && escortBlocked(world, c)) && searchRefusal(world, c) === null);
  if (boardFull(world)) return null;
  return open.reduce<Contract | null>((best, c) => (best === null || c.reward > best.reward ? c : best), null);
}

export function takeTownWork(world: World): void {
  const offer = townWork(world);
  if (!offer) throw new Error('The board offers no work to take');
  takeContract(world, offer.id);
}

export function learnNote(world: World, id: NoteId): void {
  if (!isNoteId(id)) throw new Error(`No note ${id}`);
  if (holdsNote(world, id)) return;
  world.player.notes.push({ id, turn: world.turn });
  world.events.push({ t: 'note', id });
}

export function holdsNote(world: World, id: NoteId): boolean {
  return world.player.notes.some((n) => n.id === id);
}

function nearWreck(v: Vehicle, claim: ClaimContract): boolean {
  return dist(v.pos, claim.at) <= PERK_NUMBERS.rumorMill.radius;
}

export function claimSeenBy(world: World, npc: Vehicle): ClaimContract | null {
  const held = world.player.contracts.filter((c): c is ClaimContract => c.kind === 'claim');
  return held.find((c) => c.rival !== npc.id && nearWreck(npc, c) && claimPartHeld(world, c) === 'stock') ?? null;
}

function requireClaimSeen(world: World, npc: Vehicle): ClaimContract {
  const claim = claimSeenBy(world, npc);
  if (!claim) throw new Error(`${npc.id} has seen no claimed wreck`);
  return claim;
}

function rivalNearWreck(world: World, claim: ClaimContract): boolean {
  const rival = rivalRunning(world, claim);
  return rival !== null && nearWreck(rival, claim);
}

function noteClaimLead(world: World, npc: Vehicle): void {
  const claim = requireClaimSeen(world, npc);
  const driver = npc.brain?.driver;
  if (!driver) throw new Error(`${npc.id} has no driver to give a lead`);
  if (claim.leads.some((l) => l.driver === driver)) return;
  claim.leads.push({ turn: world.turn, from: { ...playerVehicle(world).pos }, driver });
  world.events.push({ t: 'claimLead', contract: claim.id, driver });
}

function requireEscort(world: World): EscortContract {
  const job = heldEscort(world);
  if (!job) throw new Error('The player holds no escort job');
  return job;
}

const PRICED_BY_BOUNTY: readonly EffectId[] = ['payBounty', 'payBountyHail'];

export function optionShort(world: World, option: DialogueOption): number {
  if (!option.effects.some((e) => PRICED_BY_BOUNTY.includes(e))) return 0;
  return Math.max(0, owedBy(world, world.player.vehicleId) - world.player.money);
}
