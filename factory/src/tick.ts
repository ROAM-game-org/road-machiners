import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { removalCandidates, sweepCardSessions, sweepLogs, sweepWork } from './cleanup';
import { cpuSets, poolOf, vitestWorkersOf } from './cpus';
import { removeStaleBuilds } from './deploy';
import { availableGb, freeGb, requireAgyLogin, requireCappedSlice, requireCodexLogin } from './health';
import { JobDiedError, JobTimeoutError, failureIssue, pruneFailures, reportFailure } from './fail';
import { intake } from './intake';
import { publicFilterWith } from './public/filter';
import { publicTick } from './public/tick-steps';
import { reviveVotes } from './public/votes';
import { chargeJobSpend } from './landing-work';
import { recordJob } from './ledger';
import { reportAttempt, reportScheduler } from './observability';
import { pruneCaptions } from './post-status';
import { isAlive, killJob, removeJobContainers, spawnJob } from './jobs';
import { repairClone } from './repair-clone';
import { clearSessions, markResumed, markTimedOut } from './sessions';
import { requeueKept } from './stages/kept-approval';
import { adoptQuestionMedia } from './stages/common';
import { candidateWanted, unrevertedMerges } from './stages/release-common';
import { nextBatchCards, waitingMerges } from './stages/merge';
import { carriedIssues, offeredIssues } from './stages/bundle';
import { labelStuckBatch, sweepStuck, type Repair } from './stuck';
import { clearQueued, isQueued, orderKey, readState, updateState } from './state';
import { sweepTranscripts } from './transcript-archive';
import { askedAt, clearAsked, isAnswered, recordAsked } from './questions';
import { CARD_JOBS } from './position';
import { ADHOC_LABEL, AGENT_QUEUES, HOTFIX_LABEL, NEEDS_INFO_LABEL, QUEUE_OF, RELEASE_LABEL, STUCK_LABEL, VOTING_LABEL } from './types';
import { nextDesktopChannel } from './desktop-bundle';
import type { Card, Column, Ctx, FactoryConfig, FactoryState, Job, JobStage, Queue, ReleaseState, Run } from './types';

export type JobPick = { stage: JobStage; issue: number | null };
type Candidate = JobPick & { pastCardLimit: boolean };
type Due = Pick<FactoryConfig, 'wasteReviewDays' | 'maxJobsPerCard' | 'triageWorkers' | 'designWorkers' | 'implementWorkers' | 'verifyWorkers' | 'testWorkers' | 'jobsMemoryGb' | 'stageMemoryGb' | 'smallJobMemoryGb'>;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MINUTE_MS = 60_000;
const NOT_CARD_LIMITED_STAGES: JobStage[] = ['approve', 'merge', 'catch-up', 'remove', 'ship', 'adhoc', 'incident', 'answer', 'dev', 'waste', 'checks', 'desktop'];
const CARD_ORDER: Card['column'][] = ['Hardening', 'Testing', 'Implementation', 'Design', 'Triage'];

function isDue(last: string | null, now: Date, everyMs: number): boolean {
  return last === null || now.getTime() - new Date(last).getTime() > everyMs;
}

const isHeld = (state: FactoryState, issue: number | null): boolean => issue !== null && String(issue) in state.held;

function queued(state: FactoryState): JobPick[] {
  const approvals = Object.keys(state.pendingApprovals).map(Number).filter((issue) => !isHeld(state, issue)).sort((a, b) => a - b);
  const ship: JobPick[] = state.pendingShip !== null && state.release ? [{ stage: 'ship', issue: state.release.issue }] : [];
  return [
    ...approvals.map((issue) => ({ stage: 'approve' as const, issue })),
    ...state.pendingRemovals.map((removal) => ({ stage: 'remove' as const, issue: removal.issue })),
    ...ship,
    ...state.pendingIncidents.slice(0, 1).map((issue) => ({ stage: 'incident' as const, issue })),
    ...(state.pendingAnswers.length > 0 ? [{ stage: 'answer' as const, issue: null }] : []),
  ];
}

function openCards(state: FactoryState, cards: Card[]): Card[] {
  const spoken = new Set([...carriedIssues(state), ...offeredIssues(state)]);
  return cards.filter((card) => !card.labels.includes(STUCK_LABEL) && !card.labels.includes(NEEDS_INFO_LABEL) && !card.labels.includes(VOTING_LABEL) && !isHeld(state, card.issue) && !spoken.has(card.issue));
}

function byProgress(state: FactoryState, cards: Card[]): JobPick[] {
  return CARD_ORDER.flatMap((column) =>
    cards
      .filter((card) => card.column === column)
      .sort((a, b) => a.issue - b.issue)
      .map((card) => ({ stage: cardStage(state, card), issue: card.issue })),
  );
}

const COLUMN_STAGE: Partial<Record<Card['column'], (state: FactoryState, issue: number) => JobStage>> = {
  Hardening: () => 'harden',
  Testing: (state, issue) => (state.postOnly.includes(issue) ? 'checks' : 'verify'),
  Implementation: () => 'implement',
  Design: () => 'design',
};

function cardStage(state: FactoryState, card: Card): JobStage {
  return COLUMN_STAGE[card.column]?.(state, card.issue) ?? 'triage';
}

function mergeJob(state: FactoryState, cards: Card[]): JobPick | null {
  const ready = waitingMerges(state, openCards(state, cards)).filter((card) => !state.jobs.some((job) => job.issue === card.issue));
  const fixesWait = state.release?.playtest.fixes != null && !state.failures.some((failure) => failure.stage === 'merge' && (failure.batch ?? []).length === 0);
  return ready.length > 0 || fixesWait ? { stage: 'merge', issue: null } : null;
}

function catchUpJobs(state: FactoryState, cards: Card[], heads: Heads): JobPick[] {
  const failed = (card: Card): boolean => state.failures.some((failure) => failure.stage === 'catch-up' && failure.issue === card.issue);
  const behind = (card: Card): boolean => {
    const head = heads[baseOf(card)];
    return head !== null && state.caughtUpTo[String(card.issue)] !== head;
  };
  const merging = state.jobs.some((job) => job.stage === 'merge' && job.batch !== undefined);
  const taken = [...(merging ? [] : nextBatchCards(state, cards, baseOf).map((card) => card.issue)), ...(state.landings.merge?.cards ?? [])];
  return openCards(state, waitingMerges(state, cards)).filter((card) => behind(card) && !failed(card) && !taken.includes(card.issue)).map((card) => ({ stage: 'catch-up' as const, issue: card.issue }));
}

function forgetCaughtUp(ctx: Ctx, cards: Card[]): void {
  const merging = new Set(cards.filter((card) => card.column === 'Merging').map((card) => String(card.issue)));
  if (Object.keys(readState(ctx.statePath).caughtUpTo).every((issue) => merging.has(issue))) return;
  updateState(ctx.statePath, (state) => ({ ...state, caughtUpTo: Object.fromEntries(Object.entries(state.caughtUpTo).filter(([issue]) => merging.has(issue))) }));
}

function baseOf(card: Card): keyof Heads {
  return card.labels.includes(HOTFIX_LABEL) ? 'main' : 'dev';
}

const has =
  (label: string) =>
  (card: Card): boolean =>
    card.labels.includes(label);
const lacks =
  (label: string) =>
  (card: Card): boolean =>
    !card.labels.includes(label);

function cardCandidates(state: FactoryState, cards: Card[]): Candidate[] {
  const open = openCards(state, cards).filter(lacks(RELEASE_LABEL));
  const hotfix = byProgress(state, open.filter(has(HOTFIX_LABEL))).map((pick) => ({ ...pick, pastCardLimit: true }));
  const rest = open.filter(lacks(HOTFIX_LABEL));
  const adhoc = rest
    .filter((card) => card.column === 'Implementation' && has(ADHOC_LABEL)(card))
    .sort((a, b) => a.issue - b.issue)
    .map((card) => ({ stage: 'adhoc' as const, issue: card.issue }));
  const work = rest.filter(lacks(ADHOC_LABEL));
  const normal = [...adhoc, ...byProgress(state, work)];
  return [...hotfix, ...normal.map((pick) => ({ ...pick, pastCardLimit: false }))];
}

export type ReleaseGate = { reason: 'unopened' | 'tracking-missing' | 'failed' | 'playtest-blocked' | 'playtest' | 'candidate' | 'ship-approval'; issues: number[] };
export function readReleaseGate(state: FactoryState, cards: Card[]): ReleaseGate {
  const release = state.release;
  if (release === null) return { reason: 'unopened', issues: [] };
  return trackingGate(release, cards) ?? workGate(state, release);
}

function trackingGate(release: ReleaseState, cards: Card[]): ReleaseGate | null {
  const tracking = cards.find((card) => card.issue === release.issue);
  if (!tracking) return { reason: 'tracking-missing', issues: [] };
  return tracking.labels.includes(STUCK_LABEL) ? { reason: 'failed', issues: [release.issue] } : null;
}

function workGate(state: FactoryState, release: ReleaseState): ReleaseGate {
  if (release.playtest.blocked !== null && state.pendingPlaytest === null) return { reason: 'playtest-blocked', issues: [] };
  if (candidateWanted(release)) return { reason: 'candidate', issues: [] };
  return { reason: release.postId !== null ? 'ship-approval' : 'playtest', issues: [] };
}

export function playtestDue(state: FactoryState): boolean {
  const release = state.release;
  if (release === null || release.playtest.fixes !== null) return false;
  if (state.pendingPlaytest !== null) return true;
  return release.playtest.blocked === null && release.playtest.work !== null;
}

function openReleaseJob(state: FactoryState): JobPick | null {
  return state.failures.some((failure) => failure.stage === 'release') ? null : { stage: 'release', issue: null };
}

const PLAYTEST_WAITS: ReleaseGate['reason'][] = ['playtest', 'ship-approval'];

const opensRelease = (state: FactoryState): boolean => state.release === null || state.pendingCleanup !== null;

function releaseJob(state: FactoryState, cards: Card[]): JobPick | null {
  if (opensRelease(state)) return openReleaseJob(state);
  return state.release === null ? null : openReleaseStep(state, state.release, cards);
}

function openReleaseStep(state: FactoryState, release: ReleaseState, cards: Card[]): JobPick | null {
  const reason = readReleaseGate(state, cards).reason;
  if (reason === 'candidate') return state.pendingShip === null ? { stage: 'candidate', issue: release.issue } : null;
  return PLAYTEST_WAITS.includes(reason) && playtestDue(state) ? { stage: 'playtest', issue: release.issue } : null;
}

function wasteReview(state: FactoryState, now: Date, cfg: Due): Candidate[] {
  if (state.lastWasteReview === null || !isDue(state.lastWasteReview, now, cfg.wasteReviewDays * DAY_MS)) return [];
  if (state.failures.some((failure) => failure.stage === 'waste')) return [];
  return [{ stage: 'waste', issue: null, pastCardLimit: false }];
}

function devJob(state: FactoryState, devHead: string | null): JobPick | null {
  if (devHead === null || devHead === state.devBuild || devHead === state.devFailed) return null;
  return { stage: 'dev', issue: null };
}

function desktopJob(state: FactoryState): JobPick | null {
  return nextDesktopChannel(state) === null ? null : { stage: 'desktop', issue: null };
}

function branchCandidates(state: FactoryState, cards: Card[], now: Date, cfg: Due, heads: Heads): Candidate[] {
  const picks = [...queued(state), mergeJob(state, cards), ...catchUpJobs(state, cards, heads),devJob(state, heads.dev), desktopJob(state), releaseJob(state, cards)];
  return picks.filter((pick) => pick !== null).map((pick) => ({ ...pick, pastCardLimit: false }));
}

export function countsTowardCardLimit(stage: JobStage): boolean {
  return !NOT_CARD_LIMITED_STAGES.includes(stage);
}

export function recentCardStarts(state: FactoryState, now: Date, issue: number): string[] {
  return (state.cardStarts[issue] ?? []).filter((start) => now.getTime() - new Date(start).getTime() < DAY_MS);
}

function recentCardStartsAll(state: FactoryState, now: Date): Record<string, string[]> {
  const entries = Object.keys(state.cardStarts).map((issue) => [issue, recentCardStarts(state, now, Number(issue))] as const);
  return Object.fromEntries(entries.filter(([, starts]) => starts.length > 0));
}

function limits(cfg: Due): Record<Queue, number> {
  return {
    branch: Infinity,
    triage: cfg.triageWorkers,
    design: cfg.designWorkers,
    implement: cfg.implementWorkers,
    verify: cfg.verifyWorkers,
    test: cfg.testWorkers,
  };
}

export type WaitReason = 'queue-full' | 'issue-running' | 'card-budget' | 'memory' | 'needs-info' | 'voting' | 'failed' | 'approval' | 'held' | 'hotfix-verify';
export type ScheduleDecision = JobPick & { reasons: WaitReason[] };
export type ScheduleReport = { picks: JobPick[]; decisions: ScheduleDecision[]; release: ReleaseGate };
function findCapacityReasons(state: FactoryState, pick: JobPick, running: JobPick[], cfg: Due): WaitReason[] {
  const queue = QUEUE_OF[pick.stage];
  const reasons: WaitReason[] = isHeld(state, pick.issue) ? ['held'] : [];
  if (running.filter((job) => QUEUE_OF[job.stage] === queue).length >= limits(cfg)[queue]) reasons.push('queue-full');
  if (running.some((job) => job.issue === pick.issue && (pick.issue !== null || job.stage === pick.stage))) reasons.push('issue-running');
  const group = ONE_AT_A_TIME.find((stages) => stages.includes(pick.stage));
  if (group !== undefined && running.some((job) => group.includes(job.stage))) reasons.push('issue-running');
  return reasons;
}
function reservedGb(cfg: Due, stage: JobStage): number {
  return Math.min(cfg.stageMemoryGb[stage], cfg.jobsMemoryGb);
}
function wholeSliceFirst<T extends { stage: JobStage }>(cfg: Due, candidates: T[]): T[] {
  const whole = (candidate: T): boolean => reservedGb(cfg, candidate.stage) >= cfg.jobsMemoryGb;
  return [...candidates.filter(whole), ...candidates.filter((candidate) => !whole(candidate))];
}
function waitForMemory(pick: JobPick, running: JobPick[], waiting: JobPick[], cfg: Due): WaitReason[] {
  const fits = isSmall(cfg, pick) ? smallFits(pick, running, waiting, cfg) : fitsIn(cfg, [...running, ...waiting, pick]);
  if (fits) return [];
  waiting.push(pick);
  return ['memory'];
}
function sumGb(cfg: Due, jobs: JobPick[]): number {
  return Math.round(jobs.reduce((sum, job) => sum + reservedGb(cfg, job.stage), 0) * 100) / 100;
}
function fitsIn(cfg: Due, jobs: JobPick[]): boolean {
  return sumGb(cfg, jobs) <= cfg.jobsMemoryGb;
}
function isSmall(cfg: Due, job: JobPick): boolean {
  return reservedGb(cfg, job.stage) < cfg.smallJobMemoryGb;
}
function smallFits(pick: JobPick, running: JobPick[], waiting: JobPick[], cfg: Due): boolean {
  const small = [...running.filter((job) => isSmall(cfg, job)), pick];
  return fitsIn(cfg, [...running, pick]) && waiting.every((waiter) => fitsIn(cfg, [waiter, ...small]));
}
function readHotfixVerifyReasons(pick: JobPick, running: JobPick[], hotfixes: Set<number>): WaitReason[] {
  const inVerify = (job: JobPick): boolean => QUEUE_OF[job.stage] === 'verify' && job.issue !== null && hotfixes.has(job.issue);
  return inVerify(pick) && running.some(inVerify) ? ['hotfix-verify'] : [];
}
const ONE_AT_A_TIME: JobStage[][] = [['ship', 'remove', 'release', 'candidate'], ['incident'], ['catch-up']];
const LABEL_WAITS: [string, WaitReason][] = [[STUCK_LABEL, 'failed'], [NEEDS_INFO_LABEL, 'needs-info'], [VOTING_LABEL, 'voting']];
function readCardWait(state: FactoryState, card: Card): ScheduleDecision[] {
  const reasons: WaitReason[] = LABEL_WAITS.filter(([label]) => card.labels.includes(label)).map(([, reason]) => reason);
  if (card.column === 'Approval') reasons.push('approval');
  if (isHeld(state, card.issue)) reasons.push('held');
  return reasons.length ? [{ stage: readWaitingStage(state, card), issue: card.issue, reasons }] : [];
}
function readWaitingStage(state: FactoryState, card: Card): JobStage {
  return card.column === 'Approval' ? 'approve' : cardStage(state, card);
}
function readCardLeft(state: FactoryState, now: Date, cfg: Due, picked: Map<number, number>, issue: number | null): number {
  if (issue === null) return Infinity;
  return cfg.maxJobsPerCard - recentCardStarts(state, now, issue).length - (picked.get(issue) ?? 0);
}
function readCardReasons(limited: boolean, cardLeft: number): WaitReason[] {
  return limited && cardLeft < 1 ? ['card-budget'] : [];
}
function countCardPick(picked: Map<number, number>, limited: boolean, issue: number | null): void {
  if (limited && issue !== null) picked.set(issue, (picked.get(issue) ?? 0) + 1);
}

export type Heads = { dev: string | null; main: string | null };
const NO_HEADS: Heads = { dev: null, main: null };

export function evaluateSchedule(state: FactoryState, cards: Card[], now: Date, cfg: Due, heads: Heads = NO_HEADS): ScheduleReport {
  const picks: JobPick[] = [];
  const waitingForMemory: JobPick[] = [];
  const pickedForCard = new Map<number, number>();
  const hotfixes = new Set(cards.filter(has(HOTFIX_LABEL)).map((card) => card.issue));
  const decisions = cards.filter((card) => card.column !== 'Done' && !card.labels.includes(RELEASE_LABEL)).flatMap((card) => readCardWait(state, card));
  for (const candidate of wholeSliceFirst(cfg, [...branchCandidates(state, cards, now, cfg, heads), ...wasteReview(state, now, cfg), ...cardCandidates(state, cards)])) {
    const pick = { stage: candidate.stage, issue: candidate.issue };
    const limited = !candidate.pastCardLimit && countsTowardCardLimit(pick.stage);
    const cardLeft = readCardLeft(state, now, cfg, pickedForCard, pick.issue);
    const running = [...state.jobs, ...picks];
    const blocked = [...findCapacityReasons(state, pick, running, cfg), ...readHotfixVerifyReasons(pick, running, hotfixes), ...readCardReasons(limited, cardLeft)];
    const reasons = blocked.length ? blocked : waitForMemory(pick, running, waitingForMemory, cfg);
    decisions.push({ ...pick, reasons });
    if (reasons.length) continue;
    countCardPick(pickedForCard, limited, pick.issue);
    picks.push(pick);
  }
  return { picks, decisions, release: readReleaseGate(state, cards) };
}
export function chooseJobs(state: FactoryState, cards: Card[], now: Date, cfg: Due, heads: Heads = NO_HEADS): JobPick[] {
  return evaluateSchedule(state, cards, now, cfg, heads).picks;
}

export type TickDeps = {
  isAlive: (pid: number) => boolean;
  kill: (run: Run, pid: number, id: string) => Promise<void>;
  removeContainers: (run: Run, id: string) => Promise<void>;
  spawn: (args: string[], cwd: string, log: string, id: string, cpus: string, testWorkers: number | null) => number;
  cores: () => number;
  availableGb: () => number | null;
  repair: Repair;
  publicTick: (ctx: Ctx) => Promise<void>;
};
export const REAL_DEPS: TickDeps = {
  isAlive,
  kill: killJob,
  removeContainers: removeJobContainers,
  spawn: spawnJob,
  cores: availableParallelism,
  availableGb: () => availableGb(),
  repair: repairClone,
  publicTick: (ctx) => publicTick(ctx, publicFilterWith(ctx.cfg, fetch)),
};

function dropJob(ctx: Ctx, job: Job): void {
  updateState(ctx.statePath, (state) => ({
    ...clearQueued(state, job.stage, job.issue),
    jobs: state.jobs.filter((other) => other.id !== job.id),
  }));
}

function retryOrder(ctx: Ctx, job: Job, alive: boolean): void {
  updateState(ctx.statePath, (state) => ({
    ...state,
    jobs: state.jobs.filter((other) => other.id !== job.id),
    retried: [...state.retried, orderKey(job.stage, job.issue)],
  }));
  ctx.log('tick', job.issue, `${job.stage} ${alive ? 'timed out' : 'died'}, its order runs once more`);
}

function minutesSince(ctx: Ctx, iso: string): number {
  return (ctx.now().getTime() - new Date(iso).getTime()) / MINUTE_MS;
}

async function checkJob(ctx: Ctx, job: Job, deps: TickDeps): Promise<void> {
  const minutes = minutesSince(ctx, job.startedAt);
  const alive = deps.isAlive(job.pid);
  const inTime = minutes <= timeoutOf(ctx.cfg, job.stage);
  if (alive && inTime) return ctx.log('tick', job.issue, `${job.stage} still running`);
  if (canResume(ctx, job)) return resumeJob(ctx, job, deps, alive ? 'timeout' : 'died');
  await failJob(ctx, job, alive, deps);
}

function retriesOrder(ctx: Ctx, job: Job): boolean {
  const state = readState(ctx.statePath);
  return isQueued(state, job.stage, job.issue) && !state.retried.includes(orderKey(job.stage, job.issue));
}

async function stopJob(ctx: Ctx, job: Job, alive: boolean, deps: TickDeps): Promise<void> {
  if (alive) await deps.kill(ctx.run, job.pid, job.id);
  else await deps.removeContainers(ctx.run, job.id);
  chargeJobSpend(ctx.statePath, job, recordJob(ctx.cfg.home, ctx.cfg.tokenPrices, ctx.now(), job, alive ? 'timeout' : 'died'));
}

async function failJob(ctx: Ctx, job: Job, alive: boolean, deps: TickDeps): Promise<void> {
  await stopJob(ctx, job, alive, deps);
  if (retriesOrder(ctx, job)) return retryOrder(ctx, job, alive);
  dropJob(ctx, job);
  await labelStuckBatch(ctx, job.batch ?? []);
  forgetResume(ctx, job);
  const reason = alive ? new JobTimeoutError(`timed out after ${timeoutOf(ctx.cfg, job.stage)} minutes`) : new JobDiedError('job process died without finishing');
  await reportFailure(ctx, job.stage, failureIssue(job.stage, job.issue, readState(ctx.statePath)), reason, job.log, job.batch ?? []);
}

export function timeoutOf(cfg: FactoryConfig, stage: JobStage): number {
  if (stage === 'playtest') return cfg.playtestTimeoutMinutes;
  if (stage === 'merge' || stage === 'ship') return cfg.mergeTimeoutMinutes;
  const queue = QUEUE_OF[stage];
  const minutes: Record<Queue, number> = {
    triage: cfg.triageTimeoutMinutes,
    design: cfg.designTimeoutMinutes,
    implement: cfg.implementTimeoutMinutes,
    verify: cfg.verifyTimeoutMinutes,
    test: cfg.testTimeoutMinutes,
    branch: cfg.branchTimeoutMinutes,
  };
  return minutes[queue];
}

function resumable(job: Job): job is Job & { issue: number } {
  return QUEUE_OF[job.stage] !== 'branch' && job.issue !== null;
}

function canResume(ctx: Ctx, job: Job): job is Job & { issue: number } {
  return resumable(job) && !readState(ctx.statePath).interrupted.includes(job.issue);
}

function forgetResume(ctx: Ctx, job: Job): void {
  if (!resumable(job)) return;
  updateState(ctx.statePath, (state) => ({
    ...state,
    interrupted: state.interrupted.filter((issue) => issue !== job.issue),
  }));
  if (CARD_JOBS.includes(job.stage)) markResumed(ctx.cfg.home, job.issue, job.stage);
  else clearSessions(ctx.cfg.home, job.issue);
}

async function resumeJob(ctx: Ctx, job: Job & { issue: number }, deps: TickDeps, outcome: 'died' | 'timeout'): Promise<void> {
  if (outcome === 'timeout') await deps.kill(ctx.run, job.pid, job.id);
  else await deps.removeContainers(ctx.run, job.id);
  recordJob(ctx.cfg.home, ctx.cfg.tokenPrices, ctx.now(), job, outcome);
  markResumed(ctx.cfg.home, job.issue, job.stage);
  if (outcome === 'timeout') markTimedOut(ctx.cfg.home, job.issue, timeoutOf(ctx.cfg, job.stage));
  updateState(ctx.statePath, (state) => interruptJob(state, job));
  const cause = outcome === 'timeout' ? `timed out after ${timeoutOf(ctx.cfg, job.stage)} minutes` : 'process died';
  ctx.log('tick', job.issue, `${job.stage} ${cause}, it resumes once on the next start`);
}

export function interruptJob(state: FactoryState, job: Job & { issue: number }): FactoryState {
  const cardStart = countsTowardCardLimit(job.stage) ? (state.cardStarts[job.issue] ?? []).indexOf(job.startedAt) : -1;
  const cardStarts = { ...state.cardStarts, [job.issue]: (state.cardStarts[job.issue] ?? []).filter((_, index) => index !== cardStart) };
  const interrupted = state.interrupted.includes(job.issue) ? state.interrupted : [...state.interrupted, job.issue];
  return { ...state, jobs: state.jobs.filter((other) => other.id !== job.id), cardStarts, interrupted };
}

function startJob(ctx: Ctx, codeDir: string, pick: JobPick, deps: TickDeps): void {
  const stamp = ctx.now().toISOString().replaceAll(':', '');
  const id = `${pick.stage}-${pick.issue ?? '-'}-${stamp}`;
  const log = join(ctx.cfg.home, 'logs', `${id}.log`);
  const pool = poolOf(pick.stage);
  const cpus = cpuSets(ctx.cfg, deps.cores())[pool];
  const pid = deps.spawn([pick.stage, String(pick.issue ?? '-')], codeDir, log, id, cpus, vitestWorkersOf(ctx.cfg, pool));
  const job: Job = { ...pick, id, pid, startedAt: ctx.now().toISOString(), log };
  updateState(ctx.statePath, (state) => {
    if (!countsTowardCardLimit(pick.stage)) return { ...state, jobs: [...state.jobs, job] };
    const recent = recentCardStartsAll(state, ctx.now());
    const cardStarts = pick.issue === null ? recent : { ...recent, [pick.issue]: [...(recent[pick.issue] ?? []), job.startedAt] };
    return { ...state, jobs: [...state.jobs, job], cardStarts };
  });
  reportAttempt(ctx.cfg.home, job, 'started', ctx.now());
  ctx.log('tick', pick.issue, `started ${pick.stage}, pid ${pid}, CPUs ${cpus}, log ${log}`);
}

async function releaseReason(ctx: Ctx, card: Card): Promise<'answered' | 'no answer in time' | null> {
  if (card.column !== 'Triage' || !card.labels.includes(NEEDS_INFO_LABEL)) return null;
  const asked = askedAt(ctx.statePath, card.issue);
  if (asked === null) return startAskClock(ctx, card.issue);
  if (isAnswered(await ctx.github.comments(card.issue), asked)) return 'answered';
  return minutesSince(ctx, asked) > ctx.cfg.needsInfoHours * 60 ? 'no answer in time' : null;
}

function startAskClock(ctx: Ctx, issue: number): null {
  recordAsked(ctx.statePath, issue, ctx.now().toISOString());
  ctx.log('tick', issue, `${NEEDS_INFO_LABEL} has no record of when the questions came, so the wait for answers starts now`);
  return null;
}

export async function releaseAnswered(ctx: Ctx, cards: Card[]): Promise<Card[]> {
  const released: Card[] = [];
  for (const card of cards) {
    const reason = await releaseReason(ctx, card);
    if (reason === null) {
      released.push(card);
      continue;
    }
    await ctx.github.removeLabel(card.issue, NEEDS_INFO_LABEL);
    for (const entry of await adoptQuestionMedia(ctx, card.issue, 'a committee member')) ctx.log('tick', card.issue, `committee image ${entry.url} of a questions reply: ${entry.status}${entry.reason ? `, ${entry.reason}` : ''}`);
    clearAsked(ctx.statePath, card.issue);
    ctx.log('tick', card.issue, `${reason}, removed ${NEEDS_INFO_LABEL}`);
    released.push({ ...card, labels: card.labels.filter((label) => label !== NEEDS_INFO_LABEL) });
  }
  return released;
}

const AWAITING_RELEASE: Column[] = ['Approval', 'Hardening', 'Merging'];

function unreleasedIssues(state: FactoryState, cards: Card[]): number[] {
  const onBoard = cards.filter((card) => AWAITING_RELEASE.includes(card.column)).map((card) => card.issue);
  const merged = unrevertedMerges(state.devMerges).map((merge) => merge.issue);
  return [...onBoard, ...merged];
}

function cleanBuilds(ctx: Ctx, cards: Card[]): void {
  const state = readState(ctx.statePath);
  if (state.jobs.some((job) => job.stage === 'verify' || !AGENT_QUEUES.includes(QUEUE_OF[job.stage]))) return;
  const keep = unreleasedIssues(state, cards).map((issue) => state.builds[String(issue)]).filter((name) => name !== undefined);
  removeStaleBuilds(ctx.cfg.webRoot, new Set(keep), (msg) => ctx.log('tick', null, msg));
}

async function confirmClones(ctx: Ctx, state: FactoryState, cards: Card[]): Promise<{ cards: Card[]; unconfirmed: Set<number> }> {
  const found: Card[] = [];
  const unconfirmed = new Set<number>();
  for (const issue of removalCandidates(join(ctx.cfg.home, 'work'), state, cards)) {
    try {
      const own = await ctx.github.card(issue);
      if (own) found.push(own);
    } catch (error) {
      unconfirmed.add(issue);
      ctx.log('tick', issue, `kept work clone, its card could not be confirmed off the board: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { cards: [...cards.filter((card) => !found.some((own) => own.issue === card.issue)), ...found], unconfirmed };
}

export async function cleanWork(ctx: Ctx, listed: Card[]): Promise<void> {
  const state = readState(ctx.statePath);
  const { cards, unconfirmed } = await confirmClones(ctx, state, listed);
  const swept = sweepWork(join(ctx.cfg.home, 'work'), join(ctx.cfg.home, 'locks'), state, cards, unconfirmed);
  for (const name of swept.removed) ctx.log('tick', null, `removed work clone ${name}`);
  if (swept.stripped.length > 0) ctx.log('tick', null, `removed packages of idle clones ${swept.stripped.join(', ')}`);
  if (swept.unknown.length > 0) ctx.log('tick', null, `left unknown work folders ${swept.unknown.join(', ')}`);
  for (const name of sweepCardSessions(ctx.cfg.home, state, cards, unconfirmed)) ctx.log('tick', null, `removed the kept card session ${name}`);
  const logs = sweepLogs(join(ctx.cfg.home, 'logs'), state, ctx.now(), ctx.cfg.logDays);
  if (logs.length > 0) ctx.log('tick', null, `removed ${logs.length} job logs older than ${ctx.cfg.logDays} days`);
  cleanArchives(ctx);
}

function cleanArchives(ctx: Ctx): void {
  const transcripts = sweepTranscripts(ctx.cfg.home, ctx.now(), ctx.cfg.transcriptDays);
  if (transcripts.length > 0) ctx.log('tick', null, `removed ${transcripts.length} agent transcripts older than ${ctx.cfg.transcriptDays} days`);
}

async function expireReplies(ctx: Ctx): Promise<void> {
  const late = Object.entries(readState(ctx.statePath).unroutedReplies).filter(([, reply]) => !reply.reported && minutesSince(ctx, reply.at) > ctx.cfg.replyRouteMinutes);
  for (const [messageId, reply] of late) {
    updateState(ctx.statePath, (state) => ({ ...state, unroutedReplies: reply.proposal
      ? { ...state.unroutedReplies, [messageId]: { ...reply, reported: true } }
      : Object.fromEntries(Object.entries(state.unroutedReplies).filter(([id]) => id !== messageId)) }));
    const text = reply.text.replace(/\s+/g, ' ');
    const kind = reply.proposal ? 'private proposal' : 'approval';
    await reportFailure(ctx, 'feedback', null, `Route the reply ${messageId} to the ${kind} post ${reply.postId} of issue #${reply.issue} on your best reading, unrouted for ${ctx.cfg.replyRouteMinutes} minutes: ${text}`, null, []);
  }
}

async function settleRouting(ctx: Ctx): Promise<void> {
  await expireReplies(ctx);
  if (readState(ctx.statePath).lastWasteReview === null)
    updateState(ctx.statePath, (state) => ({
      ...state,
      lastWasteReview: ctx.now().toISOString(),
    }));
}

export async function checkJobs(ctx: Ctx, deps: TickDeps = REAL_DEPS): Promise<void> {
  for (const job of readState(ctx.statePath).jobs) await checkJob(ctx, job, deps);
}

export async function tick(ctx: Ctx, codeDir: string, deps: TickDeps = REAL_DEPS): Promise<void> {
  await checkJobs(ctx, deps);
  await settleRouting(ctx);
  await startJobs(ctx, codeDir, deps);
  await deps.publicTick(ctx);
  await intake(ctx);
}

async function revive(ctx: Ctx, cards: Card[]): Promise<void> {
  try {
    await reviveVotes(ctx, cards);
  } catch (error) {
    await reportFailure(ctx, 'public', null, error, null, []);
  }
}

async function startJobs(ctx: Ctx, codeDir: string, deps: TickDeps): Promise<void> {
  const answered = await releaseAnswered(ctx, await ctx.github.cards());
  cleanBuilds(ctx, answered);
  await cleanWork(ctx, answered);
  updateState(ctx.statePath, pruneCaptions);
  updateState(ctx.statePath, pruneFailures(ctx.now()));
  const free = freeGb(ctx.cfg.home);
  const cards = await sweepStuck(ctx, answered, free >= ctx.cfg.minFreeGb, deps.repair);
  await revive(ctx, cards);
  requeueKept(ctx, cards);
  if (free < ctx.cfg.minFreeGb) {
    reportScheduler(ctx.cfg.home, 'disk-low', ctx.now());
    return ctx.log('tick', null, `disk low: ${free} GB free, under ${ctx.cfg.minFreeGb} GB, starts nothing`);
  }
  const memory = deps.availableGb();
  if (memory !== null && memory < ctx.cfg.minAvailableGb) {
    reportScheduler(ctx.cfg.home, 'memory-low', ctx.now());
    return ctx.log('tick', null, `memory low: ${memory} GB available, under ${ctx.cfg.minAvailableGb} GB, starts nothing`);
  }
  requireCodexLogin(ctx.cfg.home);
  requireAgyLogin(ctx.cfg.home);
  requireCappedSlice(ctx.cfg.jobsSlice);
  await ctx.repo.fetch();
  const heads = { dev: await ctx.repo.headHash('dev'), main: await ctx.repo.headHash('main') };
  forgetCaughtUp(ctx, cards);
  const report = evaluateSchedule(readState(ctx.statePath), cards, ctx.now(), ctx.cfg, heads);
  reportScheduler(ctx.cfg.home, 'ready', ctx.now(), report, cards);
  if (report.picks.length === 0) return ctx.log('tick', null, 'nothing to start');
  for (const pick of report.picks) startJob(ctx, codeDir, pick, deps);
}
