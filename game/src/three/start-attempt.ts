import { START_TRIES } from '../data/perf';
import { AssetRefused, AssetUnreachable } from '../fetch-asset';
import { t, type Msg } from '../text/msg';
import { deathKindOf, startUnfinished, type UnfinishedBoot } from './boot-marker';
import { bootRequestText, parseBootRequest, type BootRequest } from './save-slots';
import { WebGLUnavailable } from './webgl';

type StartStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type StartCause = 'memory' | 'files' | 'left' | 'error' | 'webgl';
export type StartEnded = { kind: 'retry' | 'bug' | 'unsupported'; cause: StartCause };
export type StartNotice = 'memory' | 'files' | 'error' | 'killed' | 'unfinished';
export type Drawn = { seed: number; runId: string };

type Attempt = { request: string; try: number; seed: number | null; runId: string | null; ended: StartEnded | null };

export type StartRun = { run: BootRequest; seed: number | null; runId: string | null; try: number; of: number; lighter: boolean };
export type StartMenu = { menu: true; asked: boolean; notice: StartNotice | null };
export type StartPlan = StartRun | StartMenu;

export type StartInput = {
  unfinished: UnfinishedBoot | null;
  discarded: boolean;
  diedAtFloor: boolean;
  lighter: boolean;
  draw: () => Drawn;
  report: (err: unknown) => void;
};

function keyOf(base: string): string {
  return `${base}.boot`;
}

function write(session: StartStore, base: string, attempt: Attempt): void {
  session.setItem(keyOf(base), JSON.stringify(attempt));
}

function fresh(request: BootRequest, tryNumber: number, drawn: Drawn | null): Attempt {
  return { request: bootRequestText(request), try: tryNumber, seed: drawn?.seed ?? null, runId: drawn?.runId ?? null, ended: null };
}

function drawnFor(request: BootRequest, draw: () => Drawn): Drawn | null {
  return typeof request === 'object' && 'new' in request ? draw() : null;
}

export function requestBoot(session: StartStore, base: string, request: BootRequest): void {
  write(session, base, fresh(request, 0, null));
}

export function beginChosen(session: StartStore, base: string, request: BootRequest, draw: () => Drawn): StartRun {
  const drawn = drawnFor(request, draw);
  write(session, base, fresh(request, 1, drawn));
  return { run: request, seed: drawn?.seed ?? null, runId: drawn?.runId ?? null, try: 1, of: START_TRIES, lighter: false };
}

function isStartEnded(value: unknown): value is StartEnded {
  const ended = value as StartEnded | null;
  return typeof ended === 'object' && ended !== null && ['retry', 'bug', 'unsupported'].includes(ended.kind) && typeof ended.cause === 'string';
}

function isAttempt(value: unknown): value is Attempt {
  const attempt = value as Attempt | null;
  if (typeof attempt !== 'object' || attempt === null) return false;
  return typeof attempt.request === 'string' && Number.isInteger(attempt.try) && (attempt.ended === null || isStartEnded(attempt.ended));
}

function parsedAttempt(text: string): Attempt {
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {}
  if (typeof json === 'object' && json !== null && 'try' in json) {
    if (!isAttempt(json)) throw new Error(`Unknown boot request ${text}`);
    return json;
  }
  return fresh(parseBootRequest(text), 0, null);
}

function endingOf(attempt: Attempt, input: StartInput): StartEnded {
  if (attempt.ended) return attempt.ended;
  const mark = input.unfinished;
  if (mark === null || mark.phase === 'play') return { kind: 'retry', cause: 'left' };
  return { kind: 'retry', cause: deathKindOf(mark, input.discarded) === 'left' ? 'left' : 'memory' };
}

function noticeOf(cause: StartCause, diedAtFloor: boolean): StartNotice | null {
  if (cause === 'memory') return diedAtFloor ? 'memory' : 'killed';
  if (cause === 'files') return 'files';
  if (cause === 'left') return 'unfinished';
  if (cause === 'error') return 'error';
  return null;
}

function menuAfter(session: StartStore, base: string, notice: StartNotice | null, asked = false): StartMenu {
  session.removeItem(keyOf(base));
  return { menu: true, asked, notice };
}

function noticeOfUnfinished(input: StartInput): StartNotice | null {
  const ending = startUnfinished(input.unfinished);
  if (ending === null) return null;
  return ending === 'killed' ? 'killed' : 'unfinished';
}

export function openStart(session: StartStore, base: string, input: StartInput): StartPlan {
  const text = session.getItem(keyOf(base));
  if (text === null) return { menu: true, asked: false, notice: noticeOfUnfinished(input) };
  let attempt: Attempt;
  try {
    attempt = parsedAttempt(text);
  } catch (err) {
    input.report(err);
    return menuAfter(session, base, null);
  }
  if (attempt.try > START_TRIES) throw new Error(`Start request ran ${attempt.try} tries, more than the ${START_TRIES} allowed: ${text}`);
  const request = parseBootRequest(attempt.request);
  if (request === 'menu') return menuAfter(session, base, noticeOfUnfinished(input), true);
  if (attempt.try === 0) return running(session, base, attempt, request, input);
  const ended = endingOf(attempt, input);
  if (ended.kind !== 'retry' || attempt.try >= START_TRIES) return menuAfter(session, base, noticeOf(ended.cause, input.diedAtFloor));
  return running(session, base, attempt, request, input);
}

function running(session: StartStore, base: string, previous: Attempt, request: BootRequest, input: StartInput): StartRun {
  const drawn = previous.seed !== null && previous.runId !== null ? { seed: previous.seed, runId: previous.runId } : drawnFor(request, input.draw);
  const next = { ...fresh(request, previous.try + 1, drawn) };
  write(session, base, next);
  return { run: request, seed: next.seed, runId: next.runId, try: next.try, of: START_TRIES, lighter: previous.try > 0 && input.lighter };
}

export function failureOf(err: unknown): StartEnded {
  if (err instanceof WebGLUnavailable) return err.lost ? { kind: 'retry', cause: 'files' } : { kind: 'unsupported', cause: 'webgl' };
  if (err instanceof AssetUnreachable || err instanceof AssetRefused) return { kind: 'retry', cause: 'files' };
  return { kind: 'bug', cause: 'error' };
}

export function endStart(session: StartStore, base: string, ended: StartEnded): void {
  const text = session.getItem(keyOf(base));
  if (text === null) return;
  write(session, base, { ...parsedAttempt(text), ended });
}

export function closeStart(session: StartStore, base: string): void {
  session.removeItem(keyOf(base));
}

export function pendingRequest(session: StartStore, base: string): BootRequest | null {
  const text = session.getItem(keyOf(base));
  return text === null ? null : parseBootRequest(parsedAttempt(text).request);
}

const NOTICE_TEXT = {
  memory: 'menu.startNoMemory',
  files: 'menu.startNoFiles',
  error: 'menu.startFailed',
  killed: 'menu.bootKilled',
  unfinished: 'menu.bootUnfinished',
} as const;

export function startNotice(notice: StartNotice | null): Msg | null {
  return notice === null ? null : t(NOTICE_TEXT[notice]);
}

export function retryLine(run: StartRun): Msg | null {
  if (run.try < 2) return null;
  return t(run.lighter ? 'boot.retryingLighter' : 'boot.retrying', { try: run.try, tries: run.of });
}

export class StartCommit {
  private done = false;

  run(writes: { fresh: boolean; clearTips: () => void; saveFresh: () => void; beginLog: () => void; close: () => void }): void {
    if (this.done) throw new Error('A start commits once. It already did.');
    this.done = true;
    if (writes.fresh) {
      writes.clearTips();
      writes.saveFresh();
    }
    writes.beginLog();
    writes.close();
  }
}
