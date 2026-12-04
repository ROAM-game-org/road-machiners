export type BootEnding = 'left' | 'hidden';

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
  deviceGb?: number;
}

export interface HeapMemory {
  usedMb: number;
  limitMb: number;
}

export interface PageMemory {
  memory?: HeapMemory;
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

export class BootUnfinished extends Error {
  constructor(readonly unfinished: UnfinishedBoot, now: number) {
    const blame = blamed(unfinished);
    const message = [`The last start of ${unfinished.version} did not finish. It died in the step: ${blame.step}, started from: ${unfinished.request}`, endingOf(unfinished, blame, now)].filter(Boolean).join('. ');
    super([message, lateMark(blame), answeredLine(unfinished, now), memoryLine(unfinished)].filter(Boolean).join(' '));
    this.name = 'BootUnfinished';
  }
}

export class AfterBootDied extends Error {
  constructor(readonly mark: UnfinishedBoot, now: number) {
    const died = `The game of ${mark.version} died after its start finished, in the step: ${mark.step}, started from: ${mark.request}.`;
    const gap = mark.startedAt === undefined ? null : `The page stopped with no unload; the next start came ${secondsBetween(mark.startedAt, now)} s after the step began.`;
    super([died, gap, answeredLine(mark, now), memoryLine(mark)].filter(Boolean).join(' '));
    this.name = 'AfterBootDied';
  }
}

function answeredLine(mark: UnfinishedBoot, now: number): string | null {
  if (mark.beatAt === undefined) return null;
  const stoppedAt = mark.ended ? (mark.endedAt ?? now) : now;
  return `The page last answered ${secondsBetween(mark.beatAt, stoppedAt)} s before it stopped.`;
}

function memoryLine({ memory, deviceGb }: UnfinishedBoot): string | null {
  const parts = [memory && `${memory.usedMb} of ${memory.limitMb} MB`, deviceGb !== undefined && `device ${deviceGb} GB`].filter(Boolean);
  return parts.length ? `Memory: ${parts.join(', ')}.` : null;
}

function lateMark(blame: Blame): string | null {
  return blame.after === undefined ? null : `The page took the leave only after the next step, ${blame.after}, was marked.`;
}

function endingOf(unfinished: UnfinishedBoot, blame: Blame, now: number): string | null {
  const { startedAt } = blame;
  const { ended, endedAt } = unfinished;
  if (startedAt === undefined) return null;
  if (ended === 'left') return `The page was closed or reloaded ${secondsBetween(startedAt, endedAt ?? now)} s into the step.`;
  if (ended === 'hidden') return `The page was hidden ${secondsBetween(startedAt, endedAt ?? now)} s into the step and never came back to finish it.`;
  return `The page stopped with no unload; the next start came ${secondsBetween(startedAt, now)} s after the step began.`;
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
  deviceGb: (value) => optional(value, 'number'),
};

function isHeapMemory(value: unknown): value is HeapMemory {
  if (typeof value !== 'object' || value === null) return false;
  const memory = value as Record<string, unknown>;
  return typeof memory.usedMb === 'number' && typeof memory.limitMb === 'number';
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

function carried(mark: Mark | null): Pick<UnfinishedBoot, 'phase' | 'memory' | 'deviceGb'> {
  if (typeof mark !== 'object' || mark === null) return {};
  const { phase, memory, deviceGb } = mark;
  return { ...(phase && { phase }), ...(memory && { memory }), ...(deviceGb !== undefined && { deviceGb }) };
}

export function markStep(session: Storage, base: string, step: string, request: string, version: string, now: number, nextTask: (run: () => void) => void): void {
  const stored = read(session, base);
  const previous = previousOf(stored);
  store(session, base, { step, request, version, startedAt: now, beatAt: now, settled: false, ...(previous && { previous }), ...carried(stored) });
  nextTask(() => settle(session, base, step, now));
}

export function beat(session: Storage, base: string, now: number, memory: PageMemory): void {
  const mark = read(session, base);
  if (typeof mark !== 'object' || mark === null || mark.ended) return;
  store(session, base, { ...mark, beatAt: now, ...memory });
}

export type HeapReader = { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } };

const MB = 1024 * 1024;

export type DeviceReader = { deviceMemory?: number };

export function pageMemory(perf: HeapReader, nav: DeviceReader): PageMemory {
  const heap = perf.memory;
  return {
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

export function startUnfinished(unfinished: UnfinishedBoot | null): boolean {
  return unfinished !== null && unfinished.phase !== 'play';
}

export function unfinishedReport(unfinished: UnfinishedBoot, now: number): Error {
  return unfinished.phase === 'play' ? new AfterBootDied(unfinished, now) : new BootUnfinished(unfinished, now);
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
