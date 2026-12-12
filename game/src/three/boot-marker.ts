export type BootEnding = 'left' | 'hidden';
export type StartEnding = 'killed' | BootEnding;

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
}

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
    super([message, lateMark(blame)].filter(Boolean).join(' '));
    this.name = 'BootUnfinished';
  }
}

function lateMark(blame: Blame): string | null {
  return blame.after === undefined ? null : `The page took the leave only after the next step, ${blame.after}, was marked.`;
}

export function startEnding(unfinished: UnfinishedBoot): StartEnding {
  return unfinished.ended ?? 'killed';
}

function endingOf(unfinished: UnfinishedBoot, blame: Blame, now: number): string | null {
  const { startedAt } = blame;
  const { endedAt } = unfinished;
  const ending = startEnding(unfinished);
  if (startedAt === undefined) return null;
  if (ending === 'left') return `The page was closed or reloaded ${secondsBetween(startedAt, endedAt ?? now)} s into the step.`;
  if (ending === 'hidden') return `The page was hidden ${secondsBetween(startedAt, endedAt ?? now)} s into the step and never came back to finish it.`;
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

function isMark(value: unknown): value is Mark {
  if (value === 'waiting') return true;
  if (typeof value !== 'object' || value === null) return false;
  const mark = value as Record<string, unknown>;
  return (
    typeof mark.step === 'string' &&
    typeof mark.request === 'string' &&
    typeof mark.version === 'string' &&
    optional(mark.startedAt, 'number') &&
    optional(mark.endedAt, 'number') &&
    (mark.settled === undefined || typeof mark.settled === 'boolean') &&
    (mark.endedUnsettled === undefined || typeof mark.endedUnsettled === 'boolean') &&
    (mark.previous === undefined || isStepStart(mark.previous)) &&
    (mark.ended === undefined || mark.ended === 'left' || mark.ended === 'hidden')
  );
}

function isStepStart(value: unknown): value is StepStart {
  if (typeof value !== 'object' || value === null) return false;
  const start = value as Record<string, unknown>;
  return typeof start.step === 'string' && optional(start.startedAt, 'number');
}

function optional(value: unknown, type: 'number'): boolean {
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

export function markStep(session: Storage, base: string, step: string, request: string, version: string, now: number, nextTask: (run: () => void) => void): void {
  const previous = previousOf(read(session, base));
  store(session, base, { step, request, version, startedAt: now, settled: false, ...(previous && { previous }) });
  nextTask(() => settle(session, base, step, now));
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
  return typeof mark === 'object' && mark !== null ? mark : null;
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
