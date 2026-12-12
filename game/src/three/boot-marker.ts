import type { MemoryTierId } from '../data/perf';
import type { FrameGaps } from '../session-budget';
import type { PieceTimer } from './render/stepped';

export type BootEnding = 'left' | 'hidden';
export type StartEnding = 'killed' | BootEnding;

export type BootPhase = 'play';

export interface StepStart {
  step: string;
  startedAt?: number;
}

export interface UnfinishedBoot {
  step: string;
  request: string;
  version: string;
  startedAt?: number;
  ended?: BootEnding;
  endedAt?: number;
  settled?: boolean;
  endedUnsettled?: boolean;
  previous?: StepStart;
  phase?: BootPhase;
  beatAt?: number;
  memory?: HeapMemory;
  held?: HeldMemory;
  deviceGb?: number;
  gapMs?: number;
  shape?: MemoryTierId;
  declaredMb?: number;
}

export interface ShapeMark {
  shape: MemoryTierId;
  declaredMb: number;
}

export interface HeapMemory {
  usedMb: number;
  limitMb: number;
}

export interface OverHeld {
  owner: string;
  mb: number;
  shareMb?: number;
}

export interface HeldMemory {
  gpuMb: number;
  arraysMb: number;
  soundMb: number;
  workerMb: number;
  peakMb: number;
  over?: OverHeld[];
}

export interface PageMemory {
  memory?: HeapMemory;
  held?: HeldMemory;
  deviceGb?: number;
}

export const BEAT_MS = 5000;

interface Blame {
  step: string;
  startedAt?: number;
  after?: string;
}

function blamed(unfinished: UnfinishedBoot): Blame {
  const { previous, endedUnsettled, ended } = unfinished;
  if (ended && endedUnsettled && previous) return { step: previous.step, startedAt: previous.startedAt, after: unfinished.step };
  return { step: unfinished.step, startedAt: unfinished.startedAt };
}

export type DeathKind = 'discarded' | 'left' | 'died';

export function deathKindOf(mark: UnfinishedBoot, discarded: boolean): DeathKind {
  if (discarded) return 'discarded';
  return mark.ended ? 'left' : 'died';
}

export function wasDiscarded(doc: object): boolean {
  return 'wasDiscarded' in doc && doc.wasDiscarded === true;
}

export function stepToken(mark: Pick<UnfinishedBoot, 'phase' | 'request'>, step: string): string {
  const words = (text: string) => text.trim().split(/\s+/).join('-') || 'none';
  return [mark.phase === 'play' ? 'play' : 'boot', words(mark.request), words(step)].join('/');
}

function details(mark: UnfinishedBoot, now: number): (string | null)[] {
  return [answeredLine(mark, now), gapLine(mark), heldLine(mark), memoryLine(mark)];
}

function sentences(parts: (string | null)[]): string {
  return parts.filter(Boolean).join(' ');
}

function nextStartLine(startedAt: number | undefined, now: number): string | null {
  return startedAt === undefined ? null : `The next start came ${secondsBetween(startedAt, now)} s after the step began.`;
}

export class PageDied extends Error {
  constructor(readonly mark: UnfinishedBoot, now: number) {
    const blame = blamed(mark);
    super(sentences([`The page of ${mark.version} died in ${stepToken(mark, blame.step)} with no unload.`, nextStartLine(blame.startedAt, now), ...details(mark, now)]));
    this.name = 'PageDied';
  }
}

export class StartLeft extends Error {
  constructor(readonly mark: UnfinishedBoot, now: number) {
    const blame = blamed(mark);
    super(sentences([`The start of ${mark.version} was left in ${stepToken(mark, blame.step)}.`, endingOf(mark, blame, now), lateMark(mark, blame), ...details(mark, now)]));
    this.name = 'StartLeft';
  }
}

export interface SlowGap {
  ms: number;
  step: string;
  piece?: string;
}

export interface SlowBoot {
  request: string;
  version: string;
  held?: HeldMemory;
}

function slowPieceLine(gap: SlowGap): string | null {
  return gap.piece === undefined || gap.piece === gap.step ? null : `The slowest piece in it was ${gap.piece}.`;
}

export class SlowStart extends Error {
  constructor(readonly gap: SlowGap, boot: SlowBoot) {
    const mark = { request: boot.request };
    super(sentences([`The start of ${boot.version} froze the page for ${(gap.ms / 1000).toFixed(1)} s in ${stepToken(mark, gap.step)}.`, slowPieceLine(gap), heldLine(boot)]));
    this.name = 'SlowStart';
  }
}

export function slowStartOf(gap: SlowGap | null, longTaskMs: number, boot: SlowBoot): SlowStart | null {
  return gap !== null && gap.ms > longTaskMs ? new SlowStart(gap, boot) : null;
}

export class PageDiscarded extends Error {
  constructor(readonly mark: UnfinishedBoot, now: number) {
    const blame = blamed(mark);
    super(sentences([`The browser discarded the page of ${mark.version} in ${stepToken(mark, blame.step)}.`, nextStartLine(blame.startedAt, now), ...details(mark, now)]));
    this.name = 'PageDiscarded';
  }
}

function answeredLine(mark: UnfinishedBoot, now: number): string | null {
  if (mark.beatAt === undefined) return null;
  const stoppedAt = mark.ended ? (mark.endedAt ?? now) : now;
  return `The page last answered ${secondsBetween(mark.beatAt, stoppedAt)} s before it stopped.`;
}

function gapLine({ gapMs }: UnfinishedBoot): string | null {
  return gapMs === undefined ? null : `The longest gap between two answers was ${secondsBetween(0, gapMs)} s.`;
}

function heldLine({ held }: { held?: HeldMemory }): string | null {
  if (!held) return null;
  return sentences([`Held: ${held.gpuMb} MB on the GPU, ${held.arraysMb} MB in arrays, ${held.soundMb} MB of sound, ${held.workerMb} MB in the worker, peak ${held.peakMb} MB.`, overLine(held.over)]);
}

function overHeldText({ owner, mb, shareMb }: OverHeld): string {
  return shareMb === undefined ? `${owner} ${mb} MB` : `${owner} ${mb} of ${shareMb} MB`;
}

function overLine(over: readonly OverHeld[] | undefined): string | null {
  return over?.length ? `Over: ${over.map(overHeldText).join(', ')}.` : null;
}

function memoryLine({ memory, deviceGb }: UnfinishedBoot): string | null {
  const parts = [memory && `${memory.usedMb} of ${memory.limitMb} MB`, deviceGb !== undefined && `device ${deviceGb} GB`].filter(Boolean);
  return parts.length ? `Memory: ${parts.join(', ')}.` : null;
}

function lateMark(mark: UnfinishedBoot, blame: Blame): string | null {
  return blame.after === undefined ? null : `The page took the leave only after the next step, ${stepToken(mark, blame.after)}, was marked.`;
}

const ENDING_TOKENS: Record<BootEnding, string> = { left: 'page-hide', hidden: 'tab-hidden' };

function endingOf(mark: UnfinishedBoot, blame: Blame, now: number): string | null {
  if (!mark.ended) return null;
  const into = blame.startedAt === undefined ? '' : ` ${secondsBetween(blame.startedAt, mark.endedAt ?? now)} s into the step`;
  return `It ended with ${ENDING_TOKENS[mark.ended]}${into} and never finished.`;
}

function secondsBetween(from: number, to: number): number {
  return Math.max(0, Math.round((to - from) / 1000));
}

type Mark = UnfinishedBoot | 'waiting';

function markKey(base: string): string {
  return `${base}.boot-mark`;
}

function store(session: Storage, base: string, mark: Mark): void {
  try {
    session.setItem(markKey(base), JSON.stringify(mark));
  } catch (error) {
    console.warn('The boot marker was not written:', error);
  }
}

function read(session: Storage, base: string): Mark | null {
  const text = session.getItem(markKey(base));
  if (text === null) return null;
  try {
    const mark: unknown = JSON.parse(text);
    return isMark(mark) ? mark : null;
  } catch {
    return null;
  }
}

const MARK_FIELDS: Record<string, (value: unknown) => boolean> = {
  step: (value) => typeof value === 'string',
  request: (value) => typeof value === 'string',
  version: (value) => typeof value === 'string',
  startedAt: (value) => optional(value, 'number'),
  endedAt: (value) => optional(value, 'number'),
  settled: (value) => optional(value, 'boolean'),
  endedUnsettled: (value) => optional(value, 'boolean'),
  previous: (value) => value === undefined || isStepStart(value),
  ended: (value) => value === undefined || value === 'left' || value === 'hidden',
  phase: (value) => value === undefined || value === 'play',
  beatAt: (value) => optional(value, 'number'),
  memory: (value) => value === undefined || isHeapMemory(value),
  held: (value) => value === undefined || isHeldMemory(value),
  deviceGb: (value) => optional(value, 'number'),
  gapMs: (value) => optional(value, 'number'),
};

function isHeapMemory(value: unknown): value is HeapMemory {
  if (typeof value !== 'object' || value === null) return false;
  const memory = value as Record<string, unknown>;
  return typeof memory.usedMb === 'number' && typeof memory.limitMb === 'number';
}

const HELD_FIELDS = ['gpuMb', 'arraysMb', 'soundMb', 'workerMb', 'peakMb'] as const;

function isHeldMemory(value: unknown): value is HeldMemory {
  if (typeof value !== 'object' || value === null) return false;
  const held = value as Record<string, unknown>;
  return HELD_FIELDS.every((field) => typeof held[field] === 'number') && (held.over === undefined || (Array.isArray(held.over) && held.over.every(isOverHeld)));
}

function isOverHeld(value: unknown): value is OverHeld {
  if (typeof value !== 'object' || value === null) return false;
  const over = value as Record<string, unknown>;
  return typeof over.owner === 'string' && typeof over.mb === 'number' && optional(over.shareMb, 'number');
}

function isMark(value: unknown): value is Mark {
  if (value === 'waiting') return true;
  if (typeof value !== 'object' || value === null) return false;
  const mark = value as Record<string, unknown>;
  return Object.entries(MARK_FIELDS).every(([field, fits]) => fits(mark[field]));
}

function isStepStart(value: unknown): value is StepStart {
  if (typeof value !== 'object' || value === null) return false;
  const start = value as Record<string, unknown>;
  return typeof start.step === 'string' && optional(start.startedAt, 'number');
}

function optional(value: unknown, type: 'number' | 'boolean'): boolean {
  return value === undefined || typeof value === type;
}

function previousOf(mark: Mark | null): StepStart | undefined {
  if (typeof mark !== 'object' || mark === null) return undefined;
  if (mark.settled === false) return mark.previous;
  return { step: mark.step, startedAt: mark.startedAt };
}

function settle(session: Storage, base: string, step: string, startedAt: number): void {
  const mark = read(session, base);
  if (typeof mark !== 'object' || mark === null || mark.step !== step || mark.startedAt !== startedAt) return;
  store(session, base, { ...mark, settled: true });
}

function carried(mark: Mark | null): Pick<UnfinishedBoot, 'phase' | 'memory' | 'held' | 'deviceGb' | 'shape' | 'declaredMb'> {
  if (typeof mark !== 'object' || mark === null) return {};
  const { phase, memory, held, deviceGb, shape, declaredMb } = mark;
  return { ...(phase && { phase }), ...pageMemoryOf({ memory, held, deviceGb }), ...(shape && { shape }), ...(declaredMb !== undefined && { declaredMb }) };
}

function pageMemoryOf({ memory, held, deviceGb }: PageMemory): PageMemory {
  return { ...(memory && { memory }), ...(held && { held }), ...(deviceGb !== undefined && { deviceGb }) };
}

function gapUntil(mark: Mark | null, now: number): number {
  if (typeof mark !== 'object' || mark === null) return 0;
  const since = mark.beatAt === undefined ? 0 : Math.max(0, now - mark.beatAt);
  return Math.max(mark.gapMs ?? 0, since);
}

export function markStep(session: Storage, base: string, step: string, request: string, version: string, now: number, nextTask: (run: () => void) => void, held?: HeldMemory, frameGapMs?: number, shape?: ShapeMark): void {
  const stored = read(session, base);
  const previous = previousOf(stored);
  store(session, base, { step, request, version, startedAt: now, beatAt: now, gapMs: frameGapMs ?? gapUntil(stored, now), settled: false, ...(previous && { previous }), ...carried(stored), ...(held && { held }), ...shape });
  nextTask(() => settle(session, base, step, now));
}

export function beat(session: Storage, base: string, now: number, memory: PageMemory, frameGapMs?: number): void {
  const mark = read(session, base);
  if (typeof mark !== 'object' || mark === null || mark.ended) return;
  store(session, base, { ...mark, beatAt: now, gapMs: frameGapMs ?? gapUntil(mark, now), ...memory });
}

export type HeapReader = { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } };

const MB = 1024 * 1024;

export type DeviceReader = { deviceMemory?: number };

export type HeldReading = { gpuMb: number; arraysMb: number; soundMb: number; workerMb: number; totalMb: number };

export type LedgerReader = { snapshot(): HeldReading; peak(): HeldReading };

export type OverrunReading = { kind: string; owner: string; mb: number; shareMb?: number };

export type BudgetReader = { overruns(): readonly OverrunReading[] };

function overHeldOf({ owner, mb, shareMb }: OverrunReading): OverHeld {
  return { owner, mb: Math.round(mb), ...(shareMb !== undefined && { shareMb: Math.round(shareMb) }) };
}

export function markMemory(ledger: LedgerReader, budget?: BudgetReader): HeldMemory {
  const { gpuMb, arraysMb, soundMb, workerMb } = ledger.snapshot();
  const over = (budget?.overruns() ?? []).filter((overrun) => overrun.kind !== 'order').map(overHeldOf);
  return { gpuMb, arraysMb, soundMb, workerMb, peakMb: ledger.peak().totalMb, ...(over.length > 0 && { over }) };
}

export function pageMemory(perf: HeapReader, nav: DeviceReader, ledger?: LedgerReader, budget?: BudgetReader): PageMemory {
  const heap = perf.memory;
  return {
    ...(ledger && { held: markMemory(ledger, budget) }),
    ...(heap && { memory: { usedMb: Math.round(heap.usedJSHeapSize / MB), limitMb: Math.round(heap.jsHeapSizeLimit / MB) } }),
    ...(nav.deviceMemory !== undefined && { deviceGb: nav.deviceMemory }),
  };
}

export function markPlaying(session: Storage, base: string): void {
  const mark = read(session, base);
  if (typeof mark === 'object' && mark !== null) store(session, base, { ...mark, phase: 'play' });
}

export function markWaiting(session: Storage, base: string): void {
  store(session, base, 'waiting');
}

export function clearMark(session: Storage, base: string): void {
  session.removeItem(markKey(base));
}

export function takeUnfinished(session: Storage, base: string): UnfinishedBoot | null {
  const mark = read(session, base);
  clearMark(session, base);
  if (typeof mark !== 'object' || mark === null) return null;
  return mark.phase === 'play' && mark.ended !== undefined ? null : mark;
}

export function startUnfinished(unfinished: UnfinishedBoot | null): StartEnding | null {
  if (unfinished === null || unfinished.phase === 'play') return null;
  return unfinished.ended ?? 'killed';
}

const REPORTS: Record<DeathKind, new (mark: UnfinishedBoot, now: number) => Error> = { discarded: PageDiscarded, left: StartLeft, died: PageDied };

export function unfinishedReport(unfinished: UnfinishedBoot, now: number, discarded: boolean): Error {
  return new REPORTS[deathKindOf(unfinished, discarded)](unfinished, now);
}

export function watchBootEnd(page: EventTarget, doc: EventTarget & { visibilityState: string }, session: Storage, base: string, now: () => number): void {
  page.addEventListener('pagehide', () => endStep(session, base, 'left', now()));
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') endStep(session, base, 'hidden', now());
    else resumeStep(session, base);
  });
}

function endStep(session: Storage, base: string, ended: BootEnding, at: number): void {
  const mark = read(session, base);
  if (typeof mark !== 'object' || mark === null || mark.ended === 'left') return;
  store(session, base, { ...mark, ended, endedAt: at, endedUnsettled: mark.settled === false });
}

function resumeStep(session: Storage, base: string): void {
  const mark = read(session, base);
  if (typeof mark !== 'object' || mark === null || mark.ended !== 'hidden') return;
  const { ended: _ended, endedAt: _endedAt, endedUnsettled: _endedUnsettled, ...resumed } = mark;
  store(session, base, resumed);
}

export type FrameHost = {
  requestAnimationFrame: (run: (now: number) => void) => unknown;
  visible: () => boolean;
  onHidden: (run: () => void) => void;
};

export type BootFrames = { stop: () => void; timer: PieceTimer };

export function watchBootFrames(gaps: FrameGaps, step: () => string, host: FrameHost, now: () => number): BootFrames {
  let running = true;
  const frame = (at: number) => {
    if (!running) return;
    gaps.frame(at, host.visible(), step());
    host.requestAnimationFrame(frame);
  };
  host.requestAnimationFrame(frame);
  host.onHidden(() => gaps.hide());
  const timer: PieceTimer = { now, took: (piece, ms) => gaps.piece(piece || step(), ms) };
  return { stop: () => void (running = false), timer };
}
