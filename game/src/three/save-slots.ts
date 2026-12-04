
import { chaosHighwayMode_113_114 } from './save-steps-late';
import type { SaveSlots } from './save-db';

import { QUESTS, startQuest } from '../sim/quests';
import { isMode, parseSetup } from '../sim/settings';
import type { GameModeId, World, WorldSetup } from '../sim/types';

import { t, type Msg } from '../text/msg';

export type LegacyAutosave = 'auto' | 'day';
export type AutosaveKind = LegacyAutosave;
export type SlotId = LegacyAutosave | `slot${number}` | `${AutosaveKind}-${string}`;

const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isRunId(value: string): boolean {
  return RUN_ID.test(value);
}

export function manualSlots(count: number): SlotId[] {
  return Array.from({ length: count }, (_, i) => `slot${i + 1}` as const);
}

export function autosaveSlot(kind: AutosaveKind, runId: string): SlotId {
  if (!isRunId(runId)) throw new Error(`Run id ${JSON.stringify(runId)} cannot name an autosave slot`);
  return `${kind}-${runId}`;
}

export function autosaveOf(slot: SlotId): { kind: AutosaveKind; runId: string } | null {
  const found = /^(auto|day)-(.+)$/.exec(slot);
  return found && isRunId(found[2]) ? { kind: found[1] as AutosaveKind, runId: found[2] } : null;
}

export function isSlotId(value: string): value is SlotId {
  return value === 'auto' || value === 'day' || /^slot[1-9]\d*$/.test(value) || autosaveOf(value as SlotId) !== null;
}

export function envelopeRunId(envelope: unknown): string | null {
  const save = envelope as { runId?: unknown; world?: { seed?: unknown } } | null;
  if (typeof save?.runId === 'string') return isRunId(save.runId) ? save.runId : null;
  if (typeof save?.world?.seed === 'number') {
    const legacy = `legacy-${save.world.seed}`;
    return isRunId(legacy) ? legacy : null;
  }
  return null;
}

export function slotKey(base: string, slot: SlotId): string {
  return slot === 'auto' ? base : `${base}:${slot}`;
}

export function slotLabel(slot: SlotId): Msg {
  const kind = autosaveOf(slot)?.kind ?? slot;
  if (kind === 'auto') return t('save.slot.auto');
  if (kind === 'day') return t('save.slot.day');
  return t('save.slot.manual', { n: Number(slot.slice('slot'.length)) });
}

export type SlotInfo = { slot: SlotId; savedAt: number; turn: number | null; mode: GameModeId | null; run: string | null };

function numberOr(value: unknown, fallback: number | null): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : fallback;
}

function infoOf(slot: SlotId, envelope: unknown): SlotInfo {
  const { savedAt, world } = (typeof envelope === 'object' && envelope !== null ? envelope : {}) as { savedAt?: unknown; world?: SavedWorld };
  return { slot, savedAt: numberOr(savedAt, 0) ?? 0, turn: numberOr(world?.turn, null), mode: savedMode(world), run: envelopeRunId(envelope) };
}

type SavedWorld = { turn?: unknown; setup?: { mode?: unknown } };

function savedMode(world: SavedWorld | undefined): GameModeId | null {
  const mode = chaosHighwayMode_113_114(world?.setup?.mode);
  return isMode(mode) ? mode : null;
}

function listedSlots(slots: SaveSlots, count: number): SlotId[] {
  const wanted = new Set(manualSlots(count));
  return slots.ids().filter((slot) => wanted.has(slot) || autosaveOf(slot) !== null);
}

export function hasListedSave(slots: SaveSlots, count: number): boolean {
  return listedSlots(slots, count).length > 0;
}

export function listSaves(slots: SaveSlots, count: number): SlotInfo[] {
  const infos = listedSlots(slots, count).map((slot) => infoOf(slot, slots.get(slot)));
  return infos.sort((a, b) => b.savedAt - a.savedAt);
}

export function savedGroups(infos: readonly SlotInfo[]): SlotInfo[][] {
  const groups = new Map<string, SlotInfo[]>();
  infos.forEach((info, i) => {
    const key = info.run ?? `unnamed-${i}`;
    groups.set(key, [...(groups.get(key) ?? []), info]);
  });
  const newest = (group: SlotInfo[]) => Math.max(...group.map((info) => info.savedAt));
  return [...groups.values()].map((group) => group.sort((a, b) => b.savedAt - a.savedAt)).sort((a, b) => newest(b) - newest(a));
}

export type RoadBoot = { slot: SlotId; reason: 'road' };
export type NewRequest = { new: WorldSetup; intro: boolean };
export type BootRequest = SlotId | 'menu' | NewRequest | RoadBoot;

function requestKey(base: string): string {
  return `${base}.boot`;
}

export function requestBoot(session: Storage, base: string, request: BootRequest): void {
  session.setItem(requestKey(base), typeof request === 'string' ? request : JSON.stringify(request));
}

export function takeBootRequest(session: Storage, base: string): BootRequest | null {
  const value = session.getItem(requestKey(base));
  if (value === null) return null;
  session.removeItem(requestKey(base));
  if (value === 'menu' || isSlotId(value)) return value;
  const request = parsedRequest(value);
  if ('new' in request) return { new: parseSetup(request.new), intro: introOf(request.intro, value) };
  if (isRoadBoot(request)) return { slot: request.slot, reason: 'road' };
  throw new Error(`Unknown boot request ${value}`);
}

function introOf(intro: unknown, value: string): boolean {
  if (typeof intro !== 'boolean') throw new Error(`Boot request has no intro choice: ${value}`);
  return intro;
}

function isRoadBoot(request: { slot?: unknown; reason?: unknown }): request is { slot: SlotId; reason: 'road' } {
  return request.reason === 'road' && typeof request.slot === 'string' && isSlotId(request.slot);
}

function parsedRequest(value: string): { new?: unknown; intro?: unknown; slot?: unknown; reason?: unknown } {
  let request: unknown;
  try {
    request = JSON.parse(value);
  } catch {
    throw new Error(`Unknown boot request ${value}`);
  }
  if (typeof request !== 'object' || request === null) throw new Error(`Unknown boot request ${value}`);
  return request;
}

export interface QuestJump {
  quest: string;
  checkpoint: string | null;
  picks: number[];
  page: number;
}

export function questJumpOf(search: string): QuestJump | null {
  const params = new URLSearchParams(search);
  const quest = params.get('quest');
  if (quest === null) return null;
  const picks = params.get('picks');
  const page = params.get('page');
  return { quest, checkpoint: params.get('checkpoint'), picks: picks ? picks.split(',').map((p) => countFromOne('picks', p) - 1) : [], page: page ? countFromOne('page', page) - 1 : 0 };
}

function countFromOne(param: string, text: string): number {
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`?${param} holds ${text}, which is no number from 1`);
  return Number(text);
}

export function jumpToQuest(world: World, jump: QuestJump): World {
  const known = QUESTS.quests[jump.quest];
  if (!known) throw new Error(`?quest=${jump.quest} names no quest. Known: ${Object.keys(QUESTS.quests).join(', ')}`);
  return startQuest(world, QUESTS, jump.quest, jump.checkpoint ?? known.checkpoints[0]);
}
