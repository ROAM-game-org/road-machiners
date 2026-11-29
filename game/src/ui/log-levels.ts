import { isPlayerTruckId } from '../sim/damage';
import type { GameEvent, SimNote, World } from '../sim/types';
import { eventText, type LogLine } from './format';

export type LogLevel = 'info' | 'notable' | 'attention' | 'critical';
export type LogReach = 'both' | 'verbose';
export type LogEntry = LogLine & { level: LogLevel; reach: LogReach };

type Leveled<K extends GameEvent['t']> = LogLevel | ((world: World, e: Extract<GameEvent, { t: K }>) => LogLevel);

const ATTENTION_NOTES = new Set<SimNote['id']>(['engineHot', 'engineOverheat', 'fuelLow', 'stranded', 'stormEntered', 'hazard', 'core', 'overdriveCutOut', 'setDown', 'tankLeak']);

function involvesPlayer(world: World, ...ids: (string | null | undefined)[]): LogLevel {
  return ids.some((id) => typeof id === 'string' && isPlayerTruckId(world, id)) ? 'notable' : 'info';
}

function onPlayerTruck(world: World, vehicle: string): LogLevel {
  return isPlayerTruckId(world, vehicle) ? 'attention' : 'info';
}

function infoLevel(e: Extract<GameEvent, { t: 'info' }>): LogLevel {
  if (e.debug) return 'info';
  return ATTENTION_NOTES.has(e.note.id) ? 'attention' : 'notable';
}

function supplyLevel(e: Extract<GameEvent, { t: 'supply' }>): LogLevel {
  if (e.note.id === 'outOfSupplies') return 'attention';
  return e.note.id === 'filledSupplies' ? 'info' : 'notable';
}

function jobLevel(_: World, e: Extract<GameEvent, { t: 'job' }>): LogLevel {
  const quiet = e.outcome === 'started' || e.outcome === 'stopped' || e.outcome === 'skipped' || (e.outcome === 'cancelled' && e.job.kind === 'repair');
  return quiet ? 'info' : 'notable';
}

const EVENT_LEVELS: { [K in GameEvent['t']]: Leveled<K> } = {
  roadHorn: 'info',
  activity: 'info',
  followEnded: 'notable',
  stall: 'info',
  preyPassed: 'info',
  info: (_, e) => infoLevel(e),
  townPatch: 'notable',
  siteEvent: 'info',
  engineCredit: 'notable',
  scrapPatch: 'notable',
  npcKnockout: (world, e) => involvesPlayer(world, e.vehicle, e.by),
  npcWake: 'info',
  stateEnded: 'info',
  lookedOver: 'info',
  empty: 'info',
  utility: 'info',
  caltrops: 'info',
  lineTorn: 'info',
  pulse: (world, e) => (e.vehicle === world.player.vehicleId ? 'info' : 'attention'),
  claymore: 'info',
  claymoreCookOff: 'info',
  found: 'notable',
  say: 'info',
  job: jobLevel,
  weather: 'info',
  honk: 'info',
  patch: (world, e) => (e.outcome === 'broken' ? 'info' : involvesPlayer(world, e.patcher, e.client)),
  aid: (world, e) => (e.fuel === 0 && e.supplies === 0 ? 'info' : involvesPlayer(world, e.giver, e.receiver)),
  aidStarted: (world, e) => involvesPlayer(world, e.giver, e.receiver),
  towOffer: 'notable',
  towHitched: (world, e) => involvesPlayer(world, e.by, e.client),
  towDone: (world, e) => involvesPlayer(world, e.client),
  towDropped: (world, e) => involvesPlayer(world, e.by, e.client),
  call: 'info',
  plea: 'info',
  cargoSpilled: (world, e) => involvesPlayer(world, e.vehicle),
  escortPaid: 'info',
  guardPaid: 'info',
  shopMoney: 'info',
  transfer: 'info',
  holdUp: 'notable',
  escortHired: 'info',
  escortRefused: 'info',
  crewAsked: 'info',
  crewFormed: 'info',
  crewFailed: 'info',
  crewLeft: 'info',
  crewLed: 'info',
  crewDisbanded: 'info',
  guardHired: 'notable',
  guardEnded: 'notable',
  note: 'notable',
  lootArgument: (world, e) => involvesPlayer(world, e.warner, e.looter),
  collision: 'info',
  shot: 'info',
  partDisabled: (world, e) => onPlayerTruck(world, e.vehicle),
  destroyed: (world, e) => involvesPlayer(world, e.vehicle, e.by),
  hostile: 'info',
  truce: (world, e) => involvesPlayer(world, e.a, e.b),
  standDown: (world, e) => involvesPlayer(world, e.loser, e.winner),
  joins: 'notable',
  standing: 'notable',
  practice: 'info',
  skillUp: 'notable',
  money: (_, e) => (e.reason.kind === 'contract' ? 'info' : 'notable'),
  outpostReached: 'notable',
  roadOpened: 'info',
  runLost: 'critical',
  bountyFiled: 'info',
  bountyClosed: 'notable',
  settlement: 'notable',
  asked: 'info',
  huntWithdrawn: 'info',
  discover: 'notable',
  encounter: 'info',
  supply: (_, e) => supplyLevel(e),
  death: 'critical',
  coreBurn: 'info',
  sunwardFallen: 'notable',
  knockout: 'critical',
  wake: 'notable',
  searched: 'info',
  contract: (_, e) => (e.outcome === 'expiring' || e.outcome === 'overdue' ? 'attention' : 'notable'),
  claimRival: 'notable',
  claimRivalQuit: 'notable',
  claimLead: 'notable',
  escortEnded: 'notable',
  breakdown: (world, e) => onPlayerTruck(world, e.vehicle),
  spawn: 'info',
  despawn: 'info',
  enteredSite: 'info',
  leftSite: 'info',
  arrived: 'info',
};

export function eventLevel(world: World, e: GameEvent): LogLevel {
  const level = EVENT_LEVELS[e.t] as Leveled<GameEvent['t']>;
  return typeof level === 'function' ? (level as (world: World, e: GameEvent) => LogLevel)(world, e) : level;
}

export function leveled(line: LogLine, level: LogLevel): LogEntry {
  return { ...line, level, reach: level === 'info' ? 'verbose' : 'both' };
}

export function eventEntry(world: World, e: GameEvent): LogEntry | null {
  const line = eventText(world, e);
  return line ? leveled(line, eventLevel(world, e)) : null;
}
