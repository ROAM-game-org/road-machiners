import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseStage } from './jobs';
import { solidPng } from './media-fixtures';
import { appendUsage, readLedger } from './ledger';
import { readObservation, type SchedulerData } from './observability';
import { resumedStage, timedOutMinutes } from './sessions';
import { checkJobs, chooseJobs, evaluateSchedule, playtestDue, tick, timeoutOf, type TickDeps } from './tick';
import { ROOMY_MEMORY } from './schedule-fakes';
import { EMPTY_STATE, clearQueued, newPlaytest, readState, updateState, writeState } from './state';
import { HOTFIX_LABEL, NEEDS_INFO_LABEL, STUCK_LABEL, VOTING_LABEL, type Card, type IssueMerge, type ReleaseState, type Ctx, type IssueComment, type FactoryConfig, type FactoryState, type Job } from './types';

const NOW = new Date('2026-01-10T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const CFG = { wasteReviewDays: 7, maxJobsPerCard: 2, triageWorkers: 3, designWorkers: 3, implementWorkers: 3, verifyWorkers: 1, testWorkers: 1, ...ROOMY_MEMORY };
const ONE = { ...CFG, triageWorkers: 1, designWorkers: 1, implementWorkers: 1 };
const DEV = 'dev0001';
const FRESH = { lastRelease: '2026-01-09T12:00:00Z', devBuild: DEV };

const RELEASE: ReleaseState = { issue: 20, day: '2026-01-05', postId: null, candidate: null, removed: [], playtest: newPlaytest('2026-01-05') };
const merged = (issue: number, sha = `m${issue}`): IssueMerge => ({ issue, title: `Card ${issue}`, sha, into: 'dev', reverted: [] });
const state = (over: Partial<FactoryState> = {}): FactoryState => ({ ...structuredClone(EMPTY_STATE), ...FRESH, release: RELEASE, devMerges: [merged(3)], ...over });
const card = (issue: number, column: Card['column'], labels: string[] = []): Card => ({ itemId: `i${issue}`, issue, column, labels });
const running = (stage: Job['stage'], issue: number | null): Job => ({ id: `${stage}-${issue}`, stage, issue, pid: 1, startedAt: '', log: '' });

const starts = (...hoursAgo: number[]): string[] => hoursAgo.map((h) => new Date(NOW.getTime() - h * 3_600_000).toISOString());

describe('chooseJobs card budget', () => {

  it('holds a card at its budget and leaves other cards running', () => {
    const spent = state({ cardStarts: { 4: starts(23, 5) } });
    expect(chooseJobs(spent, [card(4, 'Design'), card(5, 'Design')], NOW, CFG)).toEqual([{ stage: 'design', issue: 5 }]);
  });

  it('frees a slot when the oldest start leaves the window', () => {
    const aged = state({ cardStarts: { 4: starts(25, 5) } });
    expect(chooseJobs(aged, [card(4, 'Design')], NOW, CFG)).toEqual([{ stage: 'design', issue: 4 }]);
  });

  it('does not charge checks, and lets a hotfix run at the budget', () => {
    const spent = state({ cardStarts: { 4: starts(5, 3), 6: starts(5, 3) }, postOnly: [4] });
    expect(chooseJobs(spent, [card(4, 'Testing')], NOW, CFG)).toEqual([{ stage: 'checks', issue: 4 }]);
    expect(chooseJobs(spent, [card(6, 'Implementation', [HOTFIX_LABEL])], NOW, CFG)).toEqual([{ stage: 'implement', issue: 6 }]);
  });
});

describe('chooseJobs with no daily cap', () => {
  const busy = state({ cardStarts: { 1: starts(23, 5), 2: starts(23, 5), 3: starts(23, 5) } });

  it('fills every queue slot however many jobs started in the last day', () => {
    const cards = [card(4, 'Design'), card(5, 'Design'), card(6, 'Design'), card(7, 'Design')];
    expect(chooseJobs(busy, cards, NOW, CFG)).toEqual([{ stage: 'design', issue: 4 }, { stage: 'design', issue: 5 }, { stage: 'design', issue: 6 }]);
  });

  it('never reports a daily cap wait', () => {
    const report = evaluateSchedule(busy, [card(4, 'Design')], NOW, CFG);
    expect(report.decisions.flatMap((item) => item.reasons)).toEqual([]);
    expect('nextCapAt' in report).toBe(false);
  });

  it('still runs committee-driven jobs', () => {
    expect(chooseJobs({ ...busy, pendingApprovals: { '4': 'u' } }, [], NOW, CFG)).toEqual([{ stage: 'approve', issue: 4 }]);
    expect(chooseJobs(busy, [card(6, 'Implementation', ['adhoc'])], NOW, CFG)).toEqual([{ stage: 'adhoc', issue: 6 }]);
  });

  it('queues one incident job for the whole batch, led by the oldest pending issue', () => {
    const decisions = evaluateSchedule({ ...busy, pendingIncidents: [7, 8, 9] }, [], NOW, CFG).decisions;
    expect(decisions.filter((decision) => decision.stage === 'incident')).toEqual([{ stage: 'incident', issue: 7, reasons: [] }]);
  });

  it('runs one incident job at a time, since each appends to the same incident log, beside a queued ship', () => {
    const queuedIncident = { ...busy, pendingIncidents: [7, 8] };
    expect(chooseJobs(queuedIncident, [], NOW, CFG)).toEqual([{ stage: 'incident', issue: 7 }]);
    expect(chooseJobs({ ...queuedIncident, pendingShip: 'u', release: { ...RELEASE, issue: 3, postId: 1 } }, [], NOW, CFG)).toEqual([{ stage: 'ship', issue: 3 }, { stage: 'incident', issue: 7 }]);
  });

  it('starts a merge for a dev card while a ship runs', () => {
    const shipping = { ...busy, jobs: [{ id: 'ship-3-x', stage: 'ship' as const, issue: 3, pid: 1, startedAt: NOW.toISOString(), log: '' }] };
    expect(chooseJobs(shipping, [card(7, 'Merging')], NOW, CFG)).toEqual([{ stage: 'merge', issue: null }]);
  });
});

const tracking = (labels: string[] = ['release']): Card => card(20, 'Approval', labels);

const MOVED = { dev: DEV, main: null };
const PASS = { sha: 'rel0001', features: [merged(3)] };

describe('playtestDue', () => {
  const at = (over: Partial<ReleaseState['playtest']>, pending: string | null = null): FactoryState => state({ pendingPlaytest: pending, release: { ...RELEASE, playtest: { ...RELEASE.playtest, ...over } } });
  const old = { sha: 'dev0001', at: hoursAgo(13) };

  it('is due on a member order, never on a moved dev tip or the time since the last start alone', () => {
    expect(playtestDue(at({ lastStart: old }))).toBe(false);
    expect(playtestDue(at({}))).toBe(false);
    expect(playtestDue(at({ lastStart: { sha: 'dev0001', at: hoursAgo(24 * 30) } }))).toBe(false);
    expect(playtestDue(at({ lastStart: old }, 'Ann'))).toBe(true);
    expect(playtestDue(at({}, 'Ann'))).toBe(true);
  });

  it('is due again while kept work of a dead playtest waits, with no new order', () => {
    const work = { start: 'dev0001', baseline: 'main01', features: [], session: 's', plays: 1 };
    expect(playtestDue(at({ lastStart: { sha: 'dev0002', at: hoursAgo(1) }, work }))).toBe(true);
    expect(playtestDue(at({ work, blocked: { sha: 'x', reason: 'r' } }))).toBe(false);
    expect(playtestDue(at({ work, fixes: 'fix0001' }))).toBe(false);
  });

  it('starts on an order also while dev holds no unshipped merge', () => {
    expect(playtestDue({ ...at({ lastStart: old }, 'Ann'), devMerges: [] })).toBe(true);
  });

  it('is not due while playtest fixes wait to land on dev, also on an order', () => {
    expect(playtestDue(at({ lastStart: old, fixes: 'fix0001' }))).toBe(false);
    expect(playtestDue(at({ lastStart: old, fixes: 'fix0001' }, 'Ann'))).toBe(false);
  });

  it('is never due with no release or a block, but an order overrides a block', () => {
    expect(playtestDue(state({ release: null, pendingPlaytest: 'Ann' }))).toBe(false);
    expect(playtestDue(at({ blocked: { sha: 'x', reason: 'r' } }))).toBe(false);
    expect(playtestDue(at({ blocked: { sha: 'x', reason: 'r' }, lastStart: { sha: 'dev0002', at: hoursAgo(1) } }, 'Ann'))).toBe(true);
  });
});

describe('chooseJobs during a release', () => {
  const open = state({ release: RELEASE, lastRelease: null });
  const passed = state({ release: { ...RELEASE, playtest: { ...RELEASE.playtest, passed: PASS } }, lastRelease: null });
  const started = (sha: string, ago: number): ReleaseState => ({ ...RELEASE, playtest: { ...RELEASE.playtest, lastStart: { sha, at: hoursAgo(ago) } } });

  it('opens a release only when none is open, and not again after a failed attempt', () => {
    expect(chooseJobs(state({ release: null }), [], NOW, CFG)).toEqual([{ stage: 'release', issue: null }]);
    expect(chooseJobs(open, [], NOW, CFG)).toEqual([]);
    const failed = state({ release: null, failures: [{ stage: 'release', issue: null, error: 'e', cause: null, log: null, at: hoursAgo(1) }] });
    expect(chooseJobs(failed, [], NOW, CFG)).toEqual([]);
  });

  it('runs the release job on an open release while cleanup cards of a shipped release are due', () => {
    expect(chooseJobs({ ...open, pendingCleanup: '2026-09-20' }, [], NOW, CFG)).toEqual([{ stage: 'release', issue: null }]);
  });

  it('starts the candidate when the playtest passed a commit the candidate lacks', () => {
    expect(chooseJobs(passed, [tracking()], NOW, CFG)).toEqual([{ stage: 'candidate', issue: 20 }]);
    const posted = state({ release: { ...passed.release!, postId: 7, candidate: PASS } });
    expect(chooseJobs(posted, [tracking()], NOW, CFG)).toEqual([]);
    expect(evaluateSchedule(posted, [tracking()], NOW, CFG).release.reason).toBe('ship-approval');
  });

  it('replaces a posted candidate when a newer commit passed, unless a ship is queued', () => {
    const newer = state({ release: { ...passed.release!, postId: 7, candidate: { sha: 'rel0000', features: [] } } });
    expect(chooseJobs(newer, [tracking()], NOW, CFG)).toEqual([{ stage: 'candidate', issue: 20 }]);
    expect(chooseJobs({ ...newer, pendingShip: 'Ann' }, [tracking()], NOW, CFG)).toEqual([{ stage: 'ship', issue: 20 }]);
  });

  it('builds no candidate from a pass that holds a removed feature', () => {
    const removed = state({ release: { ...passed.release!, removed: [3] } });
    expect(chooseJobs(removed, [tracking()], NOW, CFG)).toEqual([]);
  });

  it('starts no playtest and makes no candidate on dev merges and timer ticks without an order', () => {
    const merges = [merged(3), merged(4), merged(5)];
    for (const release of [RELEASE, started('dev0000', 13), started('dev0000', 24 * 30)]) {
      for (const hours of [0, 12, 48, 24 * 14]) {
        const later = new Date(NOW.getTime() + hours * 3_600_000);
        const ticked = state({ release, devMerges: merges, lastRelease: null });
        expect(chooseJobs(ticked, [tracking()], later, CFG, { dev: 'dev0009', main: null })).toEqual([{ stage: 'dev', issue: null }]);
        expect(evaluateSchedule(ticked, [tracking()], later, CFG, { dev: 'dev0009', main: null }).release.reason).toBe('playtest');
      }
    }
  });

  it('starts the playtest on a member order, and its pass then makes the candidate', () => {
    const ordered = state({ release: started('dev0000', 1), pendingPlaytest: 'Ann' });
    expect(chooseJobs(ordered, [tracking()], NOW, CFG, MOVED)).toEqual([{ stage: 'playtest', issue: 20 }]);
    expect(chooseJobs({ ...ordered, release: started(DEV, 1) }, [tracking()], NOW, CFG, MOVED)).toEqual([{ stage: 'playtest', issue: 20 }]);
    expect(chooseJobs(ordered, [tracking()], NOW, CFG)).toEqual([{ stage: 'playtest', issue: 20 }]);
    const pass = state({ release: { ...ordered.release!, playtest: { ...ordered.release!.playtest, passed: PASS } } });
    expect(chooseJobs(pass, [tracking()], NOW, CFG, MOVED)).toEqual([{ stage: 'candidate', issue: 20 }]);
  });

  it('keeps a posted candidate through dev merges and ticks, and replaces it only after an ordered pass', () => {
    const release = { ...started('dev0000', 13), postId: 7, candidate: PASS, playtest: { ...started('dev0000', 13).playtest, passed: PASS } };
    const posted = state({ release, devMerges: [merged(3), merged(4)] });
    expect(chooseJobs(posted, [tracking()], new Date(NOW.getTime() + 48 * 3_600_000), CFG, { dev: 'dev0009', main: null })).toEqual([{ stage: 'dev', issue: null }]);
    expect(evaluateSchedule(posted, [tracking()], NOW, CFG, MOVED).release.reason).toBe('ship-approval');
    expect(chooseJobs({ ...posted, pendingShip: 'Ann' }, [tracking()], NOW, CFG, MOVED)).toEqual([{ stage: 'ship', issue: 20 }]);
    expect(chooseJobs({ ...posted, pendingPlaytest: 'Ann' }, [tracking()], NOW, CFG, MOVED)).toEqual([{ stage: 'playtest', issue: 20 }]);
  });

  it('runs a candidate before the next playtest', () => {
    expect(chooseJobs({ ...passed, pendingPlaytest: 'Ann' }, [tracking()], NOW, CFG, MOVED)).toEqual([{ stage: 'candidate', issue: 20 }]);
  });

  it('runs no playtest while it is blocked, until an order lifts it', () => {
    const blocked = state({ release: { ...RELEASE, playtest: { ...RELEASE.playtest, blocked: { sha: 'rel0002', reason: 'r' } } } });
    expect(chooseJobs(blocked, [tracking()], NOW, CFG, MOVED)).toEqual([]);
    expect(evaluateSchedule(blocked, [tracking()], NOW, CFG, MOVED).release.reason).toBe('playtest-blocked');
    expect(chooseJobs({ ...blocked, pendingPlaytest: 'Ann' }, [tracking()], NOW, CFG, MOVED)).toEqual([{ stage: 'playtest', issue: 20 }]);
  });

  it('runs the playtest in the verify queue, beside a branch job', () => {
    const ordered = { ...open, pendingPlaytest: 'Ann' };
    const busy = { ...ordered, pendingApprovals: { '4': 'u' } };
    expect(chooseJobs(busy, [tracking()], NOW, CFG, MOVED)).toEqual([{ stage: 'approve', issue: 4 }, { stage: 'playtest', issue: 20 }]);
    expect(chooseJobs({ ...open, pendingApprovals: { '4': 'u' } }, [tracking()], NOW, CFG, MOVED)).toEqual([{ stage: 'approve', issue: 4 }]);
    expect(chooseJobs({ ...ordered, jobs: [running('verify', 9)] }, [tracking()], NOW, CFG, MOVED)).toEqual([]);
  });

  it('does not wait for open work cards', () => {
    expect(chooseJobs({ ...open, pendingPlaytest: 'Ann' }, [tracking(), card(21, 'Testing')], NOW, { ...CFG, verifyWorkers: 2 }, MOVED)).toEqual([{ stage: 'playtest', issue: 20 }, { stage: 'verify', issue: 21 }]);
    expect(chooseJobs(passed, [tracking(), card(21, 'Approval')], NOW, CFG)).toEqual([{ stage: 'candidate', issue: 20 }]);
  });

  it('waits when the tracking issue is stuck or missing', () => {
    expect(chooseJobs({ ...open, pendingPlaytest: 'Ann' }, [tracking(['release', STUCK_LABEL])], NOW, CFG, MOVED)).toEqual([]);
    expect(chooseJobs({ ...open, pendingPlaytest: 'Ann' }, [], NOW, CFG, MOVED)).toEqual([]);
  });

  it('counts the playtest and the candidate toward the limit of the tracking card', () => {
    expect(chooseJobs({ ...open, cardStarts: { 20: starts(23, 5) } }, [tracking()], NOW, CFG, MOVED)).toEqual([]);
    expect(chooseJobs({ ...passed, cardStarts: { 20: starts(23, 5) } }, [tracking()], NOW, CFG)).toEqual([]);
  });

  it('runs cards furthest along first', () => {
    const cards = [tracking(), card(30, 'Implementation'), card(21, 'Design'), card(22, 'Implementation')];
    expect(chooseJobs(open, cards, NOW, ONE)).toEqual([{ stage: 'implement', issue: 22 }, { stage: 'design', issue: 21 }]);
    expect(chooseJobs(open, cards, NOW, CFG)).toEqual([{ stage: 'implement', issue: 22 }, { stage: 'implement', issue: 30 }, { stage: 'design', issue: 21 }]);
  });

  it('never gives the tracking issue card a card job', () => {
    expect(chooseJobs(state(), [card(20, 'Design', ['release'])], NOW, CFG)).toEqual([]);
  });

  it('runs one branch job at a time, a removal before a ship, beside ad hoc work', () => {
    const queuedState = { ...open, release: { ...RELEASE, postId: 5 }, pendingShip: 'Ann', pendingRemovals: [{ issue: 8, by: 'Ann', text: 't' }] };
    const adhoc = [card(6, 'Implementation', ['adhoc'])];
    expect(chooseJobs(queuedState, adhoc, NOW, CFG)).toEqual([{ stage: 'remove', issue: 8 }, { stage: 'adhoc', issue: 6 }]);
    expect(chooseJobs({ ...queuedState, pendingRemovals: [] }, adhoc, NOW, CFG)).toEqual([{ stage: 'ship', issue: 20 }, { stage: 'adhoc', issue: 6 }]);
  });

  it('runs an approval beside a removal', () => {
    const s = { ...open, pendingApprovals: { '4': 'u' }, pendingRemovals: [{ issue: 8, by: 'Ann', text: 't' }] };
    expect(chooseJobs(s, [], NOW, CFG)).toEqual([{ stage: 'approve', issue: 4 }, { stage: 'remove', issue: 8 }]);
  });

  it('never runs a removal beside a ship, since both change the release', () => {
    const s = { ...open, jobs: [running('ship', open.release!.issue)], pendingRemovals: [{ issue: 8, by: 'Ann', text: 't' }] };
    expect(chooseJobs(s, [], NOW, CFG)).toEqual([]);
  });

  it('ignores a queued ship when no release is open', () => {
    expect(chooseJobs(state({ release: null, pendingShip: 'Ann' }), [], NOW, CFG)).toEqual([{ stage: 'release', issue: null }]);
  });
});

const HOLD = { by: 'Ann', reason: 'hold for review', at: '2026-01-10T11:00:00Z', stage: 'implement' as const };

describe('chooseJobs with held cards', () => {
  it('starts no job on a held card, and gives the freed worker to the next card', () => {
    const cards = [card(5, 'Implementation'), card(6, 'Implementation'), card(7, 'Implementation')];
    expect(chooseJobs(state({ held: { 5: HOLD } }), cards, NOW, ONE)).toEqual([{ stage: 'implement', issue: 6 }]);
    expect(chooseJobs(state({ held: { 5: HOLD, 6: HOLD } }), cards, NOW, ONE)).toEqual([{ stage: 'implement', issue: 7 }]);
  });

  it('gives a voting Triage card no triage job and the wait reason voting', () => {
    const cards = [card(1, 'Triage', [VOTING_LABEL]), card(2, 'Triage')];
    expect(chooseJobs(state(), cards, NOW, ONE)).toEqual([{ stage: 'triage', issue: 2 }]);
    const report = evaluateSchedule(state(), [card(1, 'Triage', [VOTING_LABEL])], NOW, CFG);
    expect(report.picks).toEqual([]);
    expect(report.decisions).toEqual([{ stage: 'triage', issue: 1, reasons: ['voting'] }]);
  });

  it('starts no job on a card a bundle carries, or on one offered to a running design', () => {
    const cards = [card(8, 'Design'), card(9, 'Design'), card(10, 'Design')];
    const running = { id: 'j5', issue: 5, stage: 'design' as const, startedAt: '2026-09-30T09:00:00Z', log: 'j5.log', pid: 1 };
    expect(chooseJobs(state({ bundles: { 7: [8] }, designOffers: { 5: [9] }, jobs: [running] }), cards, NOW, CFG)).toEqual([{ stage: 'design', issue: 10 }]);
    expect(chooseJobs(state({ designOffers: { 5: [9] } }), [card(9, 'Design')], NOW, ONE)).toEqual([{ stage: 'design', issue: 9 }]);
  });

  it('reports a held card as waiting with the reason held', () => {
    const report = evaluateSchedule(state({ held: { 5: HOLD } }), [card(5, 'Testing')], NOW, CFG);
    expect(report.picks).toEqual([]);
    expect(report.decisions).toEqual([{ stage: 'verify', issue: 5, reasons: ['held'] }]);
  });

  it('keeps a queued approval of a held card waiting, and runs the next approval', () => {
    const s = state({ pendingApprovals: { 4: 'u', 9: 'u' }, held: { 4: { ...HOLD, stage: null } } });
    expect(chooseJobs(s, [card(4, 'Approval'), card(9, 'Approval')], NOW, CFG)).toEqual([{ stage: 'approve', issue: 9 }]);
    const report = evaluateSchedule(s, [card(4, 'Approval')], NOW, CFG);
    expect(report.decisions).toContainEqual({ stage: 'approve', issue: 4, reasons: ['approval', 'held'] });
  });

  it('starts the card again once the hold is gone', () => {
    expect(chooseJobs(state({ interrupted: [5] }), [card(5, 'Implementation')], NOW, CFG)).toEqual([{ stage: 'implement', issue: 5 }]);
  });
});

describe('chooseJobs', () => {
  it('picks the lowest ad hoc card before other agent work, beside a branch job', () => {
    const cards = [card(8, 'Implementation', ['adhoc']), card(6, 'Implementation', ['adhoc']), card(5, 'Implementation'), card(7, 'Implementation', ['adhoc', 'factory-stuck'])];
    expect(chooseJobs(state(), cards, NOW, ONE)).toEqual([{ stage: 'adhoc', issue: 6 }]);
    expect(chooseJobs(state(), cards, NOW, CFG)).toEqual([{ stage: 'adhoc', issue: 6 }, { stage: 'adhoc', issue: 8 }, { stage: 'implement', issue: 5 }]);
  });

  it('runs a hotfix card before ad hoc work and other cards, past the card limit too', () => {
    const cards = [card(2, 'Implementation', ['adhoc']), card(3, 'Testing'), card(9, 'Design', ['bug', 'hotfix']), card(8, 'Design', ['hotfix', 'factory-stuck'])];
    expect(chooseJobs(state(), cards, NOW, ONE)).toEqual([{ stage: 'design', issue: 9 }, { stage: 'adhoc', issue: 2 }, { stage: 'verify', issue: 3 }]);
    expect(chooseJobs(state({ cardStarts: { 9: starts(23, 5), 3: starts(23, 5) } }), cards, NOW, CFG)).toEqual([{ stage: 'design', issue: 9 }, { stage: 'adhoc', issue: 2 }]);
  });

  it('skips ad hoc cards in the normal implement pick', () => {
    expect(chooseJobs(state(), [card(2, 'Implementation', ['adhoc', 'factory-stuck']), card(3, 'Implementation')], NOW, CFG)).toEqual([{ stage: 'implement', issue: 3 }]);
  });

  it('fills each queue up to its limit beside running jobs, never twice on one issue', () => {
    const s = state({ jobs: [running('design', 1), running('verify', 7), running('approve', 9)], pendingIncidents: [3] });
    const cards = [card(1, 'Design'), card(2, 'Design'), card(8, 'Testing'), card(4, 'Triage'), card(5, 'Triage')];
    expect(chooseJobs(s, cards, NOW, CFG)).toEqual([{ stage: 'incident', issue: 3 }, { stage: 'design', issue: 2 }, { stage: 'triage', issue: 4 }, { stage: 'triage', issue: 5 }]);
    const idle = state({ jobs: [running('design', 1)] });
    expect(chooseJobs(idle, cards, NOW, { ...CFG, testWorkers: 2, designWorkers: 1 })).toEqual([{ stage: 'verify', issue: 8 }, { stage: 'triage', issue: 4 }, { stage: 'triage', issue: 5 }]);
  });

  it('runs every pending approval, lowest first', () => {
    const s = state({ pendingApprovals: { '9': 'u', '4': 'u' } });
    expect(chooseJobs(s, [], NOW, CFG)).toEqual([{ stage: 'approve', issue: 4 }, { stage: 'approve', issue: 9 }]);
  });

  it('starts a merge for playtest fixes with no card waiting, but not after a failed merge', () => {
    const fixed = state({ release: { ...RELEASE, playtest: { ...RELEASE.playtest, fixes: 'fix0001' } } });
    expect(chooseJobs(fixed, [], NOW, CFG)).toEqual([{ stage: 'merge', issue: null }]);
    const failed = { ...fixed, failures: [{ stage: 'merge' as const, issue: null, error: 'e', cause: null, log: null, at: hoursAgo(1) }] };
    expect(chooseJobs(failed, [], NOW, CFG)).toEqual([]);
    const batchFailed = { ...fixed, failures: [{ ...failed.failures[0], batch: [8] }] };
    expect(chooseJobs(batchFailed, [], NOW, CFG)).toEqual([{ stage: 'merge', issue: null }]);
  });

  it('opens a release on the switch and after a ship, with no order', () => {
    expect(chooseJobs(state({ release: null }), [], NOW, CFG)).toEqual([{ stage: 'release', issue: null }]);
    const shipped = state({ release: null, lastRelease: '2026-01-01T00:00:00Z', pendingShip: null });
    expect(chooseJobs(shipped, [], NOW, CFG)).toEqual([{ stage: 'release', issue: null }]);
  });

  it('opens no release beside a running ship or removal', () => {
    expect(chooseJobs(state({ release: null, jobs: [running('ship', 20)] }), [], NOW, CFG)).toEqual([]);
  });

  it('a ship order opens no release', () => {
    expect(chooseJobs(state({ release: RELEASE, pendingShip: 'ann' }), [tracking()], NOW, CFG).map((job) => job.stage)).not.toContain('release');
  });

  it('picks the card furthest along, lowest issue first, per queue', () => {
    const cards = [card(1, 'Design'), card(5, 'Implementation'), card(7, 'Testing'), card(6, 'Testing')];
    expect(chooseJobs(state(), cards, NOW, ONE)).toEqual([{ stage: 'verify', issue: 6 }, { stage: 'implement', issue: 5 }, { stage: 'design', issue: 1 }]);
    expect(chooseJobs(state(), cards.slice(0, 1), NOW, ONE)).toEqual([{ stage: 'design', issue: 1 }]);
  });

  it('runs Triage cards in their own queue beside a long design, and skips needs-info and stuck ones', () => {
    const cards = [card(1, 'Triage'), card(2, 'Triage', [NEEDS_INFO_LABEL]), card(3, 'Design')];
    expect(chooseJobs(state(), cards, NOW, ONE)).toEqual([{ stage: 'design', issue: 3 }, { stage: 'triage', issue: 1 }]);
    expect(chooseJobs(state({ jobs: [running('design', 5)] }), cards, NOW, ONE)).toEqual([{ stage: 'triage', issue: 1 }]);
    expect(chooseJobs(state(), cards.slice(0, 2), NOW, ONE)).toEqual([{ stage: 'triage', issue: 1 }]);
    expect(chooseJobs(state(), [card(2, 'Triage', [NEEDS_INFO_LABEL]), card(4, 'Triage', [STUCK_LABEL])], NOW, CFG)).toEqual([]);
  });

  it('rebuilds /dev/ when dev moved, after queued work, beside cards', () => {
    const cards = [card(6, 'Implementation', ['adhoc']), card(4, 'Design')];
    expect(chooseJobs(state(), cards, NOW, CFG, { dev: 'dev0002', main: null })).toEqual([{ stage: 'dev', issue: null }, { stage: 'adhoc', issue: 6 }, { stage: 'design', issue: 4 }]);
    expect(chooseJobs(state({ pendingApprovals: { '4': 'u' } }), [], NOW, CFG, { dev: 'dev0002', main: null })).toEqual([{ stage: 'approve', issue: 4 }, { stage: 'dev', issue: null }]);
    expect(chooseJobs(state({ jobs: [running('approve', 4)] }), [], NOW, CFG, { dev: 'dev0002', main: null })).toEqual([{ stage: 'dev', issue: null }]);
    expect(chooseJobs(state({ jobs: [running('dev', null)] }), [], NOW, CFG, { dev: 'dev0002', main: null })).toEqual([]);
  });

  it('leaves /dev/ alone when it serves dev or dev failed to build', () => {
    expect(chooseJobs(state(), [], NOW, CFG, { dev: DEV, main: null })).toEqual([]);
    expect(chooseJobs(state({ devFailed: 'dev0002' }), [], NOW, CFG, { dev: 'dev0002', main: null })).toEqual([]);
    expect(chooseJobs(state({ devFailed: 'dev0002' }), [], NOW, CFG, { dev: 'dev0003', main: null })).toEqual([{ stage: 'dev', issue: null }]);
  });

  it('starts a desktop job for a waiting bundle and skips a sha that failed', () => {
    const waiting = { dev: { sha: 'e'.repeat(40), archive: '/h/desktop/dev/x.tar.gz' } };
    const heads = { dev: DEV, main: null };
    expect(chooseJobs(state({ desktopWaiting: waiting }), [], NOW, CFG, heads)).toEqual([{ stage: 'desktop', issue: null }]);
    expect(chooseJobs(state({ desktopWaiting: waiting, desktopFailed: { dev: 'e'.repeat(40) } }), [], NOW, CFG, heads)).toEqual([]);
    expect(chooseJobs(state({ desktopWaiting: waiting, jobs: [running('desktop', null)] }), [], NOW, CFG, heads)).toEqual([]);
  });

  it('lets branch jobs start beside a running desktop job and never starts a second desktop job', () => {
    const waiting = { dev: { sha: 'e'.repeat(40), archive: '/h/desktop/dev/x.tar.gz' } };
    const busy = state({ desktopWaiting: waiting, jobs: [running('desktop', null)], pendingApprovals: { '4': 'u' } });
    expect(chooseJobs(busy, [], NOW, CFG, { dev: 'dev0002', main: null })).toEqual([{ stage: 'approve', issue: 4 }, { stage: 'dev', issue: null }]);
  });

  it('skips stuck cards, Approval and Done', () => {
    const cards = [card(1, 'Testing', [STUCK_LABEL]), card(2, 'Approval'), card(3, 'Done'), card(4, 'Design')];
    expect(chooseJobs(state(), cards, NOW, CFG)).toEqual([{ stage: 'design', issue: 4 }]);
    expect(chooseJobs(state(), cards.slice(0, 3), NOW, CFG)).toEqual([]);
  });
});

type Harness = { ctx: Ctx; sent: string[]; labels: string[]; removed: string[]; deps: TickDeps; killed: string[]; spawned: string[][]; pinned: string[] };

function harness(job: Job | null, alive: boolean, cards: Card[] = [], comments: IssueComment[] = [], devHead = DEV): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'tick-'));
  mkdirSync(join(dir, 'codex'));
  writeFileSync(join(dir, 'codex/auth.json'), '{}');
  mkdirSync(join(dir, 'agy'));
  writeFileSync(join(dir, 'agy/antigravity-oauth-token'), '{}');
  const statePath = join(dir, 'state.json');
  writeState(statePath, state({ jobs: job ? [job] : [] }));
  const sent: string[] = [];
  const labels: string[] = [];
  const removed: string[] = [];
  const killed: string[] = [];
  const spawned: string[][] = [];
  const pinned: string[] = [];
  const github = { cards: async () => cards, card: async (n: number) => cards.find((row) => row.issue === n) ?? null, candidates: async () => [], addLabel: async (n: number, l: string) => { labels.push(`${n}:${l}`); }, comments: async () => comments, removeLabel: async (n: number, l: string) => { removed.push(`${n}:${l}`); } };
  const telegram = { sendMessage: async (_chat: string, text: string) => { sent.push(text); return 1; } };
  const cfg = { home: dir, webRoot: join(dir, 'web'), repo: 'o/r', committeeChat: 'c', triageTimeoutMinutes: 30, designTimeoutMinutes: 30, implementTimeoutMinutes: 120, verifyTimeoutMinutes: 30, testTimeoutMinutes: 30, branchTimeoutMinutes: 30, mergeTimeoutMinutes: 30, replyRouteMinutes: 15, needsInfoHours: 24, minFreeGb: 0.001, minAvailableGb: 1, logDays: 14, transcriptDays: 10,cpuLight: 0.25, cpuImplement: 0.25, cpuTest: 0.5, vitestWorkersImplement: 2, vitestWorkersTest: 4, jobsSlice: null, ...CFG };
  const repo = { fetch: async () => {},headHash: async (branch: string) => { if (branch === 'main') return 'main0001'; if (branch !== 'dev') throw new Error(`unexpected branch ${branch}`); return devHead; } };
  const ctx = { cfg, github, telegram, repo, statePath, now: () => NOW, log: () => undefined } as unknown as Ctx;
  const deps: TickDeps = { isAlive: () => alive, kill: async (_run, pid, id) => { killed.push(`${pid} ${id}`); }, removeContainers: async (_run, id) => { killed.push(`containers ${id}`); }, spawn: (args, _cwd, _log, id, cpus, testWorkers) => { parseStage(args[0]); spawned.push([...args, id]); pinned.push(`${args[0]} ${cpus} ${testWorkers}`); return 77; }, cores: () => 4, availableGb: () => null, repair: async () => { throw new Error('no repair expected'); }, publicTick: async () => undefined };
  return { ctx, sent, labels, removed, deps, killed, spawned, pinned };
}

const job = (startedAt: string, stage: Job['stage'] = 'design', issue: number | null = 5): Job => ({ id: `${stage}-job`, stage, issue, pid: 42, startedAt, log: '/l.log' });
const args = (h: Harness): string[][] => h.spawned.map((call) => call.slice(0, 2));

describe('timeoutOf', () => {
  it('gives the release playtest its own limit, the merge and ship the merge limit, and every other stage its queue limit', () => {
    const cfg = { verifyTimeoutMinutes: 240, branchTimeoutMinutes: 60, playtestTimeoutMinutes: 330, mergeTimeoutMinutes: 180 } as FactoryConfig;
    expect([timeoutOf(cfg, 'playtest'), timeoutOf(cfg, 'verify'), timeoutOf(cfg, 'merge'), timeoutOf(cfg, 'ship'), timeoutOf(cfg, 'approve')]).toEqual([330, 240, 180, 180, 60]);
  });
});

describe('tick', () => {
  it('records a dead catch-up job as a failure of its issue, with no stuck label and no retry', async () => {
    const dead = job('2026-01-10T11:50:00Z', 'catch-up', 8);
    const h = harness(dead, false, [card(8, 'Merging')]);
    await checkJobs(h.ctx, h.deps);
    expect(h.labels).toEqual([]);
    expect(h.killed).toEqual(['containers catch-up-job']);
    expect(readState(h.ctx.statePath)).toMatchObject({ jobs: [], retried: [], failures: [{ stage: 'catch-up', issue: 8, error: 'job process died without finishing' }] });
  });

  it('keeps the queued ship of a ship job past its timeout once, and clears it on the second timeout', async () => {
    const ship = job('2026-01-10T08:00:00Z', 'ship', 20);
    const h = harness(ship, true);
    writeState(h.ctx.statePath, state({ jobs: [ship], pendingShip: 'Ann' }));
    await checkJobs(h.ctx, h.deps);
    expect(h.killed).toEqual(['42 ship-job']);
    expect(readState(h.ctx.statePath)).toMatchObject({ jobs: [], pendingShip: 'Ann', retried: ['ship:20'], failures: [] });
    updateState(h.ctx.statePath, (s) => ({ ...s, jobs: [ship] }));
    await checkJobs(h.ctx, h.deps);
    expect(readState(h.ctx.statePath)).toMatchObject({ jobs: [], pendingShip: null, retried: [], failures: [{ stage: 'ship' }] });
  });

  it('reports a dead approve whose approval is no longer queued, instead of retrying nothing', async () => {
    const approve = job('2026-01-10T11:50:00Z', 'approve', 5);
    const h = harness(approve, false);
    writeState(h.ctx.statePath, state({ jobs: [approve], pendingApprovals: {} }));
    await checkJobs(h.ctx, h.deps);
    expect(readState(h.ctx.statePath)).toMatchObject({ jobs: [], retried: [], failures: [{ stage: 'approve' }] });
  });

  it('clears the retry mark of an order whose job ends', () => {
    expect(clearQueued(state({ pendingShip: 'Ann', retried: ['ship:20', 'approve:5'] }), 'ship', 20).retried).toEqual(['approve:5']);
  });

  it('labels the batch of a merge job past its timeout stuck, so it does not start again', async () => {
    const merge = { ...job('2026-01-10T06:00:00Z', 'merge', null), batch: [6, 7] };
    const h = harness(merge, true);
    writeState(h.ctx.statePath, state({ jobs: [merge] }));
    await checkJobs(h.ctx, h.deps);
    expect(h.labels).toEqual([`6:${STUCK_LABEL}`, `7:${STUCK_LABEL}`]);
    expect(readState(h.ctx.statePath).failures).toMatchObject([{ stage: 'merge', issue: null, error: 'timed out after 30 minutes', batch: [6, 7] }]);
  });

  it('leaves a batch card that reached Done meanwhile unlabeled when its merge job dies', async () => {
    const merge = { ...job('2026-01-10T06:00:00Z', 'merge', null), batch: [6, 7] };
    const h = harness(merge, false, [card(6, 'Done'), card(7, 'Merging')]);
    writeState(h.ctx.statePath, state({ jobs: [merge] }));
    await checkJobs(h.ctx, h.deps);
    expect(h.labels).toEqual([`7:${STUCK_LABEL}`]);
  });

  it('forgets the caught-up base head of a card that left Merging', async () => {
    const h = harness(null, false, [card(5, 'Merging', [STUCK_LABEL]), card(9, 'Done')]);
    writeState(h.ctx.statePath, state({ caughtUpTo: { 5: DEV, 9: DEV } }));
    await tick(h.ctx, '/code', h.deps);
    expect(readState(h.ctx.statePath).caughtUpTo).toEqual({ 5: DEV });
  });

  it('releases half of a timed-out merge batch and starts its merge in the same tick, with every stuck card recorded', async () => {
    const cards = [card(6, 'Merging', [STUCK_LABEL]), card(7, 'Merging', [STUCK_LABEL]), card(8, 'Testing', [STUCK_LABEL])];
    const h = harness(null, false, cards);
    writeState(h.ctx.statePath, state({ failures: [{ stage: 'merge', issue: null, error: 'timed out after 30 minutes', cause: 'timeout' as const, log: '/m.log', at: hoursAgo(1), batch: [6, 7] }] }));
    await tick(h.ctx, '/code', h.deps);
    expect(h.removed).toEqual([`6:${STUCK_LABEL}`]);
    expect(args(h)).toEqual([['merge', '-']]);
    expect(readState(h.ctx.statePath).stuck).toMatchObject({ 6: { kind: 'merge-batch', tries: 1 }, 7: { kind: 'merge-batch', tries: 0 }, 8: { kind: 'unrecorded' } });
  });

  it('removes the voting label of a Triage card with no proposal after the stuck sweep, and reports a failed revival as a public failure', async () => {
    const h = harness(null, false, [card(3, 'Triage', [VOTING_LABEL])]);
    await tick(h.ctx, '/code', h.deps);
    expect(h.removed).toEqual([`3:${VOTING_LABEL}`]);
    const failing = harness(null, false, [card(3, 'Triage', [VOTING_LABEL])]);
    failing.ctx.github.removeLabel = async () => { throw new Error('gh issue edit failed'); };
    await tick(failing.ctx, '/code', failing.deps);
    expect(readState(failing.ctx.statePath).failures).toMatchObject([{ stage: 'public', issue: null, error: 'gh issue edit failed' }]);
  });

  it('kills a job past the timeout by its id, clears it and reports, when it already resumed once', async () => {
    const h = harness(job('2026-01-10T11:00:00Z'), true);
    writeState(h.ctx.statePath, state({ jobs: [job('2026-01-10T11:00:00Z')], interrupted: [5] }));
    await tick(h.ctx, '/code', h.deps);
    expect(h.killed).toEqual(['42 design-job']);
    expect(h.labels).toEqual([`5:${STUCK_LABEL}`]);
    expect(readState(h.ctx.statePath).failures[0].error).toBe('timed out after 30 minutes');
    expect(h.sent).toEqual([]);
    expect(readState(h.ctx.statePath).jobs).toEqual([]);
    expect(readLedger(h.ctx.cfg.home, new Date(0)).filter((line) => line.kind === 'job')).toEqual([{ kind: 'job', retryOf: null, id: 'design-job', stage: 'design', issue: 5, startedAt: '2026-01-10T11:00:00Z', endedAt: NOW.toISOString(), outcome: 'timeout', log: '/l.log', agents: [], parts: [] }]);
  });

  it('times a job by the limit of its own queue', async () => {
    const h = harness(job('2026-01-10T11:00:00Z', 'implement'), true);
    await tick(h.ctx, '/code', h.deps);
    expect(h.killed).toEqual([]);
    expect(readState(h.ctx.statePath).jobs.map((j) => j.stage)).toEqual(['implement']);
  });

  it('leaves a job in time alone and starts another beside it', async () => {
    const h = harness(job('2026-01-10T11:50:00Z'), true, [card(5, 'Design'), card(8, 'Design')]);
    await tick(h.ctx, '/code', h.deps);
    expect(h.killed).toEqual([]);
    expect(args(h)).toEqual([['design', '8']]);
    expect(readState(h.ctx.statePath).jobs.map((j) => [j.issue, j.pid])).toEqual([[5, 42], [8, 77]]);
  });

  it('starts each job on the CPUs and test workers of its pool, verify beside implement and checks alone on the test pool', async () => {
    const h = harness(null, true, [card(3, 'Implementation'), card(4, 'Testing'), card(5, 'Testing')]);
    writeState(h.ctx.statePath, state({ postOnly: [5] }));
    await tick(h.ctx, '/code', h.deps);
    expect(h.pinned.sort()).toEqual(['checks 2-3 4', 'implement 1 2', 'verify 1 2']);
  });

  it('starts a catch-up beside a running merge job on the light pool, and keeps the merge alive', async () => {
    const merging: Job = { ...job('2026-01-10T11:50:00Z', 'merge', null), batch: [5, 6, 7] };
    const h = harness(merging, true, [5, 6, 7, 8, 9].map((issue) => card(issue, 'Merging')));
    await tick(h.ctx, '/code', h.deps);
    expect(args(h)).toEqual([['catch-up', '8']]);
    expect(h.pinned).toEqual(['catch-up 0 null']);
    expect(readState(h.ctx.statePath).jobs.map((j) => [j.stage, j.issue])).toEqual([['merge', null], ['catch-up', 8]]);
  });

  it('starts no job while free disk is under the minimum, and still cleans', async () => {
    const h = harness(null, true, [card(8, 'Design'), card(9, 'Done')]);
    mkdirSync(join(h.ctx.cfg.home, 'work', 'issue-9'), { recursive: true });
    h.ctx.cfg.minFreeGb = Number.MAX_SAFE_INTEGER;
    await tick(h.ctx, '/code', h.deps);
    expect(h.spawned).toEqual([]);
    expect(existsSync(join(h.ctx.cfg.home, 'work', 'issue-9'))).toBe(false);
  });

  it('starts no job while available memory is under the minimum, and still cleans and checks running jobs', async () => {
    const h = harness(null, true, [card(8, 'Design'), card(9, 'Done')]);
    mkdirSync(join(h.ctx.cfg.home, 'work', 'issue-9'), { recursive: true });
    h.ctx.cfg.minAvailableGb = 1;
    h.deps.availableGb = () => 0.7;
    await tick(h.ctx, '/code', h.deps);
    expect(h.spawned).toEqual([]);
    expect(existsSync(join(h.ctx.cfg.home, 'work', 'issue-9'))).toBe(false);
    expect(readObservation(h.ctx.cfg.home, 'scheduler')?.data).toMatchObject({ type: 'scheduler', status: 'memory-low' });
    h.deps.availableGb = () => 2.5;
    await tick(h.ctx, '/code', h.deps);
    expect(h.spawned.map((args) => args[0])).toEqual(['design']);
  });

  it('starts jobs as usual on a host that reports no available memory', async () => {
    const h = harness(null, true, [card(8, 'Design')]);
    h.ctx.cfg.minAvailableGb = 1;
    h.deps.availableGb = () => null;
    await tick(h.ctx, '/code', h.deps);
    expect(h.spawned.map((args) => args[0])).toEqual(['design']);
  });

  it('keeps the clone of a card the board list omits, since its own issue shows it open', async () => {
    const h = harness(null, true, [card(8, 'Design')]);
    mkdirSync(join(h.ctx.cfg.home, 'work', 'issue-9'), { recursive: true });
    h.ctx.github.card = async (n: number) => (n === 9 ? card(9, 'Design') : null);
    await tick(h.ctx, '/code', h.deps);
    expect(existsSync(join(h.ctx.cfg.home, 'work', 'issue-9'))).toBe(true);
  });

  it('keeps the clone of a card whose own issue cannot be read', async () => {
    const h = harness(null, true, [card(8, 'Design'), card(5, 'Done')]);
    mkdirSync(join(h.ctx.cfg.home, 'work', 'issue-9'), { recursive: true });
    h.ctx.github.card = async () => { throw new Error('HTTP 502'); };
    await tick(h.ctx, '/code', h.deps);
    expect(existsSync(join(h.ctx.cfg.home, 'work', 'issue-9'))).toBe(true);
  });

  it('stops the tick before it starts a job when Codex has no login', async () => {
    const h = harness(null, true, [card(8, 'Design')]);
    rmSync(join(h.ctx.cfg.home, 'codex'), { recursive: true });
    await expect(tick(h.ctx, '/code', h.deps)).rejects.toThrow('codex/auth.json is missing');
    expect(h.spawned).toEqual([]);
  });

  it('stops the tick before it starts a job when agy has no login', async () => {
    const h = harness(null, true, [card(8, 'Design')]);
    rmSync(join(h.ctx.cfg.home, 'agy'), { recursive: true });
    await expect(tick(h.ctx, '/code', h.deps)).rejects.toThrow('agy/antigravity-oauth-token is missing');
    expect(h.spawned).toEqual([]);
  });

  it('keeps the clone of a running job and removes the clone of a Done card', async () => {
    const h = harness(job('2026-01-10T11:50:00Z', 'checks', 5), true, [card(5, 'Done'), card(9, 'Done')]);
    for (const name of ['issue-5', 'check-issue-5', 'issue-9']) mkdirSync(join(h.ctx.cfg.home, 'work', name), { recursive: true });
    await tick(h.ctx, '/code', h.deps);
    expect(['issue-5', 'check-issue-5', 'issue-9'].map((name) => existsSync(join(h.ctx.cfg.home, 'work', name)))).toEqual([true, true, false]);
  });


  it('starts the chosen jobs and records each with its id', async () => {
    const h = harness(null, false, [card(8, 'Implementation'), card(9, 'Testing')]);
    await tick(h.ctx, '/code', h.deps);
    expect(h.spawned).toEqual([['verify', '9', 'verify-9-2026-01-10T120000.000Z'], ['implement', '8', 'implement-8-2026-01-10T120000.000Z']]);
    const started = readState(h.ctx.statePath).jobs;
    expect(started[1]).toMatchObject({ id: 'implement-8-2026-01-10T120000.000Z', stage: 'implement', issue: 8, pid: 77 });
    expect(started[1].log).toMatch(/logs\/implement-8-2026-01-10T120000\.000Z\.log$/);
  });

  it('starts a harden job for a Hardening card, with a stage the CLI accepts', async () => {
    const h = harness(null, false, [card(5, 'Hardening')]);
    await tick(h.ctx, '/code', h.deps);
    expect(args(h)).toEqual([['harden', '5']]);
  });

  it('accepts every job stage on the CLI and refuses an unknown one', () => {
    for (const stage of ['harden', 'playtest', 'verify', 'ship']) expect(parseStage(stage)).toBe(stage);
    expect(() => parseStage('hardening')).toThrow('Unknown stage "hardening"');
  });

  it('skips build cleanup while a Testing, checks or branch job runs, since each publishes before it records, not while an implement agent runs', async () => {
    for (const stage of ['verify', 'checks', 'merge'] as const) {
      const h = harness(job('2026-01-10T11:50:00Z', stage, 9), true, []);
      mkdirSync(join(h.ctx.cfg.webRoot, 'fresh01'), { recursive: true });
      await tick(h.ctx, '/code', h.deps);
      expect(existsSync(join(h.ctx.cfg.webRoot, 'fresh01'))).toBe(true);
    }
    const agent = harness(job('2026-01-10T11:50:00Z', 'implement', 9), true, []);
    mkdirSync(join(agent.ctx.cfg.webRoot, 'fresh01'), { recursive: true });
    await tick(agent.ctx, '/code', agent.deps);
    expect(existsSync(join(agent.ctx.cfg.webRoot, 'fresh01'))).toBe(false);
  });

  it('picks verify for a Testing card, and checks for one a control move sent to a post', () => {
    const cards = [card(1, 'Testing'), card(2, 'Testing')];
    const picks = chooseJobs(state({ postOnly: [2] }), cards, NOW, { ...CFG, verifyWorkers: 2, testWorkers: 2 });
    expect(picks).toEqual([{ stage: 'verify', issue: 1 }, { stage: 'checks', issue: 2 }]);
  });

  it('gives a second verify worker to a normal card when two hotfixes wait for verify', () => {
    const cards = [card(4, 'Testing', [HOTFIX_LABEL]), card(5, 'Testing', [HOTFIX_LABEL]), card(6, 'Testing')];
    expect(chooseJobs(state(), cards, NOW, { ...CFG, verifyWorkers: 2 })).toEqual([{ stage: 'verify', issue: 4 }, { stage: 'verify', issue: 6 }]);
  });

  it('holds a second hotfix while one hotfix runs in verify, and lets a normal card start', () => {
    const s = state({ jobs: [running('verify', 4)] });
    const cards = [card(4, 'Testing', [HOTFIX_LABEL]), card(5, 'Testing', [HOTFIX_LABEL]), card(6, 'Testing'), card(7, 'Design', [HOTFIX_LABEL])];
    const report = evaluateSchedule(s, cards, NOW, { ...CFG, verifyWorkers: 2 });
    expect(report.picks).toEqual([{ stage: 'design', issue: 7 }, { stage: 'verify', issue: 6 }]);
    expect(report.decisions.find((item) => item.issue === 5)?.reasons).toEqual(['hotfix-verify']);
  });

  it('picks harden for a Hardening card, ahead of Testing', () => {
    const cards = [card(1, 'Testing'), card(5, 'Hardening'), card(6, 'Hardening')];
    const picks = chooseJobs(state({}), cards, NOW, { ...CFG, verifyWorkers: 3, testWorkers: 2 });
    expect(picks).toEqual([{ stage: 'harden', issue: 5 }, { stage: 'harden', issue: 6 }, { stage: 'verify', issue: 1 }]);
  });

  it('starts one merge job with no issue for every Merging card, beside queued approvals', () => {
    const cards = [card(5, 'Merging'), card(6, 'Merging'), card(7, 'Approval')];
    expect(chooseJobs(state({ pendingApprovals: { 7: 'Ann' } }), cards, NOW, CFG)).toEqual([{ stage: 'approve', issue: 7 }, { stage: 'merge', issue: null }]);
    expect(chooseJobs(state(), cards, NOW, CFG)).toEqual([{ stage: 'merge', issue: null }]);
    expect(chooseJobs(state({ jobs: [running('merge', null)] }), cards, NOW, CFG)).toEqual([]);
  });

  it('starts no merge job while every Merging card is stuck or held', () => {
    const cards = [card(5, 'Merging', [STUCK_LABEL]), card(6, 'Merging')];
    expect(chooseJobs(state({ held: { 6: { by: 'Ann', reason: 'r', at: 'a', stage: null } } }), cards, NOW, CFG)).toEqual([]);
  });

  describe('merge catch-up', () => {
    const merging = (batch: number[] | undefined): Job => ({ ...running('merge', null), batch });
    const queue = [5, 6, 7, 8, 9, 10, 11, 12, 13].map((issue) => card(issue, 'Merging'));
    const HEADS = { dev: DEV, main: 'main0002' };
    const caughtUp = (issues: number[], head = DEV): Record<string, string> => Object.fromEntries(issues.map((issue) => [String(issue), head]));

    it('catches up every waiting card whose base moved, oldest first, one at a time, never a card of the running batch', () => {
      const s = state({ jobs: [merging([5, 6, 7])] });
      expect(chooseJobs(s, queue, NOW, CFG, HEADS)).toEqual([{ stage: 'catch-up', issue: 8 }]);
      const report = evaluateSchedule(s, queue, NOW, CFG, HEADS);
      expect(report.decisions.filter((d) => d.stage === 'catch-up').map((d) => d.issue)).toEqual([8, 9, 10, 11, 12, 13]);
    });

    it('catches up with no merge job running, but not the cards the merge job it starts will take', () => {
      expect(chooseJobs(state(), queue, NOW, CFG, HEADS)).toEqual([{ stage: 'merge', issue: null }, { stage: 'catch-up', issue: 8 }]);
      expect(chooseJobs(state({ jobs: [merging(undefined)] }), queue, NOW, CFG, HEADS)).toEqual([{ stage: 'catch-up', issue: 8 }]);
      expect(chooseJobs(state(), [card(5, 'Merging')], NOW, CFG, HEADS)).toEqual([{ stage: 'merge', issue: null }]);
    });

    it('never catches up a card of the kept merge work, so its branch head keeps matching the kept clone', () => {
      const kept = { into: 'dev', sources: [], cards: [8, 9], session: 's', spentUsd: 0, job: null, jobUsd: 0, merged: true, merges: [], since: '' };
      expect(chooseJobs(state({ jobs: [merging([5, 6, 7])], landings: { merge: kept } }), queue, NOW, CFG, HEADS)).toEqual([{ stage: 'catch-up', issue: 10 }]);
    });

    it('starts no catch-up for a card that holds its base head already', () => {
      expect(chooseJobs(state({ jobs: [merging([5, 6, 7])], caughtUpTo: caughtUp([8, 9, 10, 11, 12, 13]) }), queue, NOW, CFG, HEADS)).toEqual([]);
      expect(chooseJobs(state({ jobs: [merging([5, 6, 7])], caughtUpTo: caughtUp([8, 9, 10, 11, 12, 13], 'dev0000') }), queue, NOW, CFG, HEADS)).toEqual([{ stage: 'catch-up', issue: 8 }]);
    });

    it('compares a hotfix card with main', () => {
      const hotfix = [card(8, 'Merging', [HOTFIX_LABEL])];
      expect(chooseJobs(state({ jobs: [merging([5])], caughtUpTo: { 8: DEV } }), hotfix, NOW, CFG, HEADS)).toEqual([{ stage: 'catch-up', issue: 8 }]);
      expect(chooseJobs(state({ jobs: [merging([5])], caughtUpTo: { 8: 'main0002' } }), hotfix, NOW, CFG, HEADS)).toEqual([]);
    });

    it('skips stuck, held or busy cards', () => {
      const cards = [...queue.slice(0, 4), card(9, 'Merging', [STUCK_LABEL]), card(10, 'Merging'), card(11, 'Merging')];
      const s = state({ jobs: [merging([5, 6, 7]), running('approve', 11)], caughtUpTo: caughtUp([8]), held: { 10: { by: 'Ann', reason: 'r', at: 'a', stage: null } } });
      expect(chooseJobs(s, cards, NOW, CFG, HEADS)).toEqual([]);
    });

    it('skips a card whose catch-up failed within the day, so a failing merge costs no agent round per base move', () => {
      const failure = { stage: 'catch-up' as const, issue: 8, error: 'e', cause: 'error' as const, log: null, at: NOW.toISOString() };
      expect(chooseJobs(state({ jobs: [merging([5, 6, 7])], failures: [failure] }), queue, NOW, CFG, HEADS)).toEqual([{ stage: 'catch-up', issue: 9 }]);
    });

    it('waits for a running catch-up before the next one', () => {
      expect(chooseJobs(state({ jobs: [merging([5, 6, 7]), running('catch-up', 8)] }), queue, NOW, CFG, HEADS)).toEqual([]);
    });

    it('starts no merge job for a card whose catch-up still runs', () => {
      expect(chooseJobs(state({ jobs: [running('catch-up', 5)] }), [card(5, 'Merging')], NOW, CFG, HEADS)).toEqual([]);
      expect(chooseJobs(state({ jobs: [running('catch-up', 5)] }), [card(5, 'Merging'), card(6, 'Merging')], NOW, CFG, HEADS)).toEqual([{ stage: 'merge', issue: null }]);
    });

    it('does not count a catch-up toward the card job limit', () => {
      const spent = state({ jobs: [merging([5])], cardStarts: { 6: starts(5, 3) } });
      expect(chooseJobs(spent, [card(5, 'Merging'), card(6, 'Merging')], NOW, CFG, HEADS)).toEqual([{ stage: 'catch-up', issue: 6 }]);
    });
  });

  it('hands a reply Hermes left unrouted past the limit to Hermes as an incident with no stuck label, and keeps a fresh one', async () => {
    const h = harness(null, false);
    const old = new Date(NOW.getTime() - 20 * 60_000).toISOString();
    const fresh = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    writeState(h.ctx.statePath, state({ unroutedReplies: { 3: { issue: 4, postId: 42, text: 'show the atlas', at: old }, 6: { issue: 5, postId: 43, text: 'x', at: fresh } } }));
    await tick(h.ctx, '/code', h.deps);
    const after = readState(h.ctx.statePath);
    expect(after.unroutedReplies).toEqual({ 6: { issue: 5, postId: 43, text: 'x', at: fresh } });
    expect(after.failures).toMatchObject([{ stage: 'feedback', issue: null, error: expect.stringContaining('issue #4 on your best reading, unrouted for 15 minutes: show the atlas') }]);
    expect(h.labels).toEqual([]);
  });

  it('reports an unrouted private proposal reply once and preserves its exact words for a later route', async () => {
    const h = harness(null, false);
    const reply = { issue: 4, postId: 77, text: 'оба предложения хуевые, иди переделывай', at: hoursAgo(1), proposal: true };
    writeState(h.ctx.statePath, state({ unroutedReplies: { 3: reply } }));
    await tick(h.ctx, '/code', h.deps);
    await tick(h.ctx, '/code', h.deps);
    expect(readState(h.ctx.statePath).unroutedReplies['3']).toEqual({ ...reply, reported: true });
    expect(readState(h.ctx.statePath).failures.filter((failure) => failure.error.includes('private proposal post 77'))).toHaveLength(1);
  });

  it('starts the waste review when its period passed, before card work in the triage queue', () => {
    const due = state({ lastWasteReview: '2026-01-02T12:00:00Z' });
    expect(chooseJobs(due, [card(5, 'Triage')], NOW, { ...CFG, triageWorkers: 1 })).toEqual([{ stage: 'waste', issue: null }]);
    expect(chooseJobs(state({ lastWasteReview: '2026-01-05T12:00:00Z' }), [], NOW, CFG)).toEqual([]);
  });

  it('starts no waste review while its failure stands, so a broken review does not run again each tick', () => {
    const failure = { stage: 'waste' as const, issue: null, error: 'gh issue view failed', cause: 'github' as const, log: null, at: '2026-01-05T11:00:00Z' };
    const due = state({ lastWasteReview: '2026-01-02T12:00:00Z', failures: [failure] });
    expect(chooseJobs(due, [], NOW, CFG)).toEqual([]);
    expect(chooseJobs({ ...due, failures: [{ ...failure, stage: 'dev' }] }, [], NOW, CFG)).toEqual([{ stage: 'waste', issue: null }]);
  });

  it('never starts a review the first time it sees no review, and starts the period then', async () => {
    expect(chooseJobs(state({ lastWasteReview: null }), [], NOW, CFG)).toEqual([]);
    const h = harness(null, false);
    writeState(h.ctx.statePath, state({ lastWasteReview: null }));
    await tick(h.ctx, '/code', h.deps);
    expect(readState(h.ctx.statePath).lastWasteReview).toBe(NOW.toISOString());
    expect(args(h)).toEqual([]);
  });

  it('runs a checks job beside a verify agent, one per queue', () => {
    const picks = chooseJobs(state({ postOnly: [2, 3] }), [card(1, 'Testing'), card(2, 'Testing'), card(3, 'Testing'), card(5, 'Testing')], NOW, CFG);
    expect(picks).toEqual([{ stage: 'verify', issue: 1 }, { stage: 'checks', issue: 2 }]);
  });

  it('starts a /dev/ rebuild when origin dev moved past the build', async () => {
    const h = harness(null, false, [card(8, 'Implementation')], [], 'dev0002');
    await tick(h.ctx, '/code', h.deps);
    expect(args(h)).toEqual([['dev', '-'], ['implement', '8']]);
    expect(readState(h.ctx.statePath).cardStarts).toEqual({ 8: [NOW.toISOString()] });
  });

  it('removes needs-info from an answered Triage card, forgets its ask time and starts its triage', async () => {
    const h = harness(null, false, [card(8, 'Triage', [NEEDS_INFO_LABEL])], [{ login: 'anna', body: 'This', createdAt: hoursAgo(0.5), byFactory: false }]);
    writeState(h.ctx.statePath, state({ asked: { 8: hoursAgo(1) } }));
    await tick(h.ctx, '/code', h.deps);
    expect(h.removed).toEqual([`8:${NEEDS_INFO_LABEL}`]);
    expect(args(h)).toEqual([['triage', '8']]);
    expect(readState(h.ctx.statePath).asked).toEqual({});
  });

  it('takes the image a member sent to the questions post into the issue media when the questions are answered on GitHub', async () => {
    const h = harness(null, false, [card(8, 'Triage', [NEEDS_INFO_LABEL])], [{ login: 'anna', body: 'This', createdAt: hoursAgo(0.5), byFactory: false }]);
    writeState(h.ctx.statePath, state({ asked: { 8: hoursAgo(1) }, questionPosts: { 77: 8 } }));
    const photo = solidPng(2, 3, [7, 7, 7]);
    Object.assign(h.ctx.telegram, { downloadFile: async () => photo });
    mkdirSync(join(h.ctx.cfg.home, 'inbox', 'media', 'post-77'), { recursive: true });
    writeFileSync(join(h.ctx.cfg.home, 'inbox', 'media', 'post-77', '3600-1.telegram'), JSON.stringify({ fileId: 'AgAC', by: '1', byName: 'Ann', text: 'This but with closed cabin' }));
    await tick(h.ctx, '/code', h.deps);
    const sha = createHash('sha256').update(photo).digest('hex');
    expect(readFileSync(join(h.ctx.cfg.home, 'media', 'issue-8', 'committee', `${sha.slice(0, 16)}.png`))).toEqual(photo);
    expect(existsSync(join(h.ctx.cfg.home, 'inbox', 'media', 'post-77'))).toBe(false);
    expect(readState(h.ctx.statePath).questionPosts).toEqual({});
  });

  it('keeps needs-info while only the factory or an earlier comment is on the issue and starts nothing', async () => {
    const h = harness(null, false, [card(8, 'Triage', [NEEDS_INFO_LABEL])], [{ login: 'anna', body: 'before', createdAt: hoursAgo(2), byFactory: false }, { login: 'bot', body: 'x', createdAt: hoursAgo(0.5), byFactory: true }]);
    writeState(h.ctx.statePath, state({ asked: { 8: hoursAgo(1) } }));
    await tick(h.ctx, '/code', h.deps);
    expect(h.removed).toEqual([]);
    expect(h.spawned).toEqual([]);
    expect(readState(h.ctx.statePath).asked).toEqual({ 8: hoursAgo(1) });
  });

  it('removes needs-info from a Triage card whose questions passed the time limit and starts its triage', async () => {
    const h = harness(null, false, [card(8, 'Triage', [NEEDS_INFO_LABEL])]);
    writeState(h.ctx.statePath, state({ asked: { 8: hoursAgo(25) } }));
    await tick(h.ctx, '/code', h.deps);
    expect(h.removed).toEqual([`8:${NEEDS_INFO_LABEL}`]);
    expect(args(h)).toEqual([['triage', '8']]);
    expect(readState(h.ctx.statePath).asked).toEqual({});
  });

  it('keeps needs-info on a question inside the time limit', async () => {
    const h = harness(null, false, [card(8, 'Triage', [NEEDS_INFO_LABEL])]);
    writeState(h.ctx.statePath, state({ asked: { 8: hoursAgo(23) } }));
    await tick(h.ctx, '/code', h.deps);
    expect(h.removed).toEqual([]);
    expect(h.spawned).toEqual([]);
  });

  it('starts the wait for a needs-info card with no ask record at now, and keeps the card waiting', async () => {
    const h = harness(null, false, [card(8, 'Triage', [NEEDS_INFO_LABEL])], [{ login: 'anna', body: 'old', createdAt: hoursAgo(30), byFactory: false }]);
    await tick(h.ctx, '/code', h.deps);
    expect(h.removed).toEqual([]);
    expect(h.spawned).toEqual([]);
    expect(readState(h.ctx.statePath).asked).toEqual({ 8: NOW.toISOString() });
  });

  it('counts and prunes card starts, not committee-driven ones', async () => {
    const h = harness(null, false, [card(8, 'Implementation')]);
    writeState(h.ctx.statePath, state({ cardStarts: { 3: starts(30), 8: starts(30, 2) } }));
    await tick(h.ctx, '/code', h.deps);
    expect(readState(h.ctx.statePath).cardStarts).toEqual({ 8: [...starts(2), NOW.toISOString()] });
    const c = harness(null, false, []);
    writeState(c.ctx.statePath, state({ cardStarts: { 3: starts(2) }, pendingApprovals: { '3': 'u' } }));
    await tick(c.ctx, '/code', c.deps);
    expect(args(c)).toEqual([['approve', '3']]);
    expect(readState(c.ctx.statePath).cardStarts).toEqual({ 3: starts(2) });
  });

  it('holds a card at its limit without a chat message, and starts it when the window rolls', async () => {
    const h = harness(null, false, [card(8, 'Design')]);
    const scheduler = () => readObservation(h.ctx.cfg.home, 'scheduler')?.data as SchedulerData;
    writeState(h.ctx.statePath, state({ cardStarts: { 8: starts(23, 5) } }));
    await tick(h.ctx, '/code', h.deps);
    await tick(h.ctx, '/code', h.deps);
    expect(h.spawned).toEqual([]);
    expect(scheduler().report?.decisions.find((item) => item.issue === 8)?.reasons).toEqual(['card-budget']);
    expect(readState(h.ctx.statePath).cardStarts).toEqual({ 8: starts(23, 5) });
    writeState(h.ctx.statePath, state({ cardStarts: { 8: starts(25, 5) } }));
    await tick(h.ctx, '/code', h.deps);
    expect(args(h)).toEqual([['design', '8']]);
    expect(h.sent).toEqual([]);
  });

  it('starts jobs before intake, so a failed intake still fails the tick but holds back no job', async () => {
    const h = harness(null, true, [card(8, 'Design')]);
    h.ctx.github.candidates = async () => { throw new Error('HTTP 403: API rate limit exceeded'); };
    await expect(tick(h.ctx, '/code', h.deps)).rejects.toThrow('rate limit');
    expect(args(h)).toEqual([['design', '8']]);
  });

  it('deletes builds of cards that left work unmerged, keeping dev', async () => {
    const h = harness(null, false, [card(8, 'Approval'), card(9, 'Done')]);
    const web = h.ctx.cfg.webRoot;
    for (const name of ['dev', 'aaa1111', 'bbb2222', 'ccc3333']) mkdirSync(join(web, name), { recursive: true });
    writeState(h.ctx.statePath, state({ builds: { '8': 'aaa1111', '9': 'bbb2222' } }));
    await tick(h.ctx, '/code', h.deps);
    expect(['dev', 'aaa1111', 'bbb2222', 'ccc3333'].filter((name) => existsSync(join(web, name)))).toEqual(['dev', 'aaa1111']);
  });

  it('keeps the build of a card from approval until its release ships', async () => {
    const h = harness(null, false, [card(8, 'Hardening'), card(9, 'Merging'), card(10, 'Done'), card(11, 'Done'), card(12, 'Done')]);
    const web = h.ctx.cfg.webRoot;
    const names = ['dev', 'h8', 'm9', 'd10', 'r11', 'old12'];
    for (const name of names) mkdirSync(join(web, name), { recursive: true });
    const merge = (issue: number) => ({ issue, title: 't', sha: 'a'.repeat(40), into: 'dev', reverted: [] });
    writeState(h.ctx.statePath, state({ devMerges: [merge(10), merge(11)], builds: { '8': 'h8', '9': 'm9', '10': 'd10', '11': 'r11', '12': 'old12' } }));
    await tick(h.ctx, '/code', h.deps);
    expect(names.filter((name) => existsSync(join(web, name)))).toEqual(['dev', 'h8', 'm9', 'd10', 'r11']);
  });

  it('deletes the build of a card whose dev merge was reverted, since that merge never ships', async () => {
    const h = harness(null, false, [card(10, 'Done'), card(11, 'Done')]);
    const web = h.ctx.cfg.webRoot;
    const names = ['dev', 'kept10', 'reverted11'];
    for (const name of names) mkdirSync(join(web, name), { recursive: true });
    const merge = (issue: number, reverted: string[]) => ({ issue, title: 't', sha: 'a'.repeat(40), into: 'dev', reverted });
    writeState(h.ctx.statePath, state({ devMerges: [merge(10, []), merge(11, ['dev'])], builds: { '10': 'kept10', '11': 'reverted11' } }));
    await tick(h.ctx, '/code', h.deps);
    expect(names.filter((name) => existsSync(join(web, name)))).toEqual(['dev', 'kept10']);
  });

  it('keeps the rc build while the tracking card waits in Approval', async () => {
    const h = harness(null, false, [card(20, 'Approval', ['release']), card(9, 'Done')]);
    const web = h.ctx.cfg.webRoot;
    for (const name of ['dev', 'rc', 'bbb2222']) mkdirSync(join(web, name), { recursive: true });
    writeState(h.ctx.statePath, state({ release: { ...RELEASE, postId: 7, candidate: { sha: 'rel0001', features: [] } }, builds: { '20': 'rc', '9': 'bbb2222' } }));
    await tick(h.ctx, '/code', h.deps);
    expect(['dev', 'rc', 'bbb2222'].filter((name) => existsSync(join(web, name)))).toEqual(['dev', 'rc']);
  });

  it('labels the tracking issue when a playtest job runs past the verify time limit, so the release stays blocked', async () => {
    const h = harness(job('2026-01-10T11:00:00Z', 'playtest', 20), true);
    writeState(h.ctx.statePath, state({ jobs: [job('2026-01-10T11:00:00Z', 'playtest', 20)], interrupted: [20] }));
    await tick(h.ctx, '/code', h.deps);
    expect(h.killed).toContain('42 playtest-job');
    expect(h.labels).toEqual([`20:${STUCK_LABEL}`]);
  });

  it('labels the tracking issue when a candidate job dies', async () => {
    const h = harness(job('2026-01-10T11:50:00Z', 'candidate', 20), false);
    await tick(h.ctx, '/code', h.deps);
    expect(h.labels).toEqual([`20:${STUCK_LABEL}`]);
  });

  it('labels the tracking issue when the release job dies after it opened one, and no issue before', async () => {
    const after = harness(job('2026-01-10T11:50:00Z', 'release', null), false);
    writeState(after.ctx.statePath, state({ jobs: [job('2026-01-10T11:50:00Z', 'release', null)], release: RELEASE }));
    await tick(after.ctx, '/code', after.deps);
    expect(after.labels).toEqual([`20:${STUCK_LABEL}`]);
    const before = harness(job('2026-01-10T11:50:00Z', 'release', null), false);
    writeState(before.ctx.statePath, state({ jobs: [job('2026-01-10T11:50:00Z', 'release', null)], release: null }));
    await tick(before.ctx, '/code', before.deps);
    expect(before.labels).toEqual([]);
  });

  it('runs a removal that dies once more, and labels the removed feature when it dies again', async () => {
    const remove = job('2026-01-10T11:50:00Z', 'remove', 8);
    const h = harness(remove, false);
    writeState(h.ctx.statePath, state({ jobs: [remove], pendingRemovals: [{ issue: 8, by: 'Ann', text: 't' }] }));
    await checkJobs(h.ctx, h.deps);
    expect(h.labels).toEqual([]);
    expect(readState(h.ctx.statePath)).toMatchObject({ pendingRemovals: [{ issue: 8 }], retried: ['remove:8'] });
    updateState(h.ctx.statePath, (s) => ({ ...s, jobs: [remove] }));
    await checkJobs(h.ctx, h.deps);
    expect(h.labels).toEqual([`8:${STUCK_LABEL}`]);
    expect(readState(h.ctx.statePath)).toMatchObject({ pendingRemovals: [], retried: [] });
  });

  describe('a job whose process died', () => {
    const IN_TIME = '2026-01-10T11:50:00Z';
    const sessions = (h: Harness): string => join(h.ctx.cfg.home, 'sessions', 'issue-5');

    it('resumes an agent job once: removes its containers, marks the issue, reports nothing and starts it again', async () => {
      const h = harness(job(IN_TIME), false, [card(5, 'Design')]);
      writeState(h.ctx.statePath, state({ jobs: [job(IN_TIME)], cardStarts: { 5: [IN_TIME] } }));
      await tick(h.ctx, '/code', h.deps);
      expect(h.killed).toEqual(['containers design-job']);
      expect(args(h)).toEqual([['design', '5']]);
      expect(resumedStage(h.ctx.cfg.home, 5)).toBe('design');
      const after = readState(h.ctx.statePath);
      expect(after.interrupted).toEqual([5]);
      expect(after.failures).toEqual([]);
      expect(h.labels).toEqual([]);
      expect(after.jobs.map((j) => j.pid)).toEqual([77]);
      expect(readLedger(h.ctx.cfg.home, new Date(0)).filter((line) => line.kind === 'job')).toMatchObject([{ id: 'design-job', outcome: 'died' }]);
    });

    it('is reaped by a paused tick, which starts nothing', async () => {
      const h = harness(job(IN_TIME), false, [card(5, 'Design'), card(6, 'Design')]);
      writeState(h.ctx.statePath, state({ jobs: [job(IN_TIME)], interrupted: [5] }));
      await checkJobs(h.ctx, h.deps);
      expect(h.spawned).toEqual([]);
      const after = readState(h.ctx.statePath);
      expect(after.jobs).toEqual([]);
      expect(after.failures).toMatchObject([{ stage: 'design', issue: 5, error: 'job process died without finishing' }]);
    });

    it('resumes a test job too', async () => {
      const h = harness(job(IN_TIME, 'verify', 5), false);
      writeState(h.ctx.statePath, state({ jobs: [job(IN_TIME, 'verify', 5)] }));
      await tick(h.ctx, '/code', h.deps);
      expect(readState(h.ctx.statePath)).toMatchObject({ interrupted: [5], failures: [], jobs: [] });
    });

    it('frees the card slot of the dead job, so the restart does not count twice', async () => {
      const h = harness(job(IN_TIME), false, [card(5, 'Design')]);
      const other = starts(20);
      writeState(h.ctx.statePath, state({ jobs: [job(IN_TIME)], cardStarts: { 5: [other[0], IN_TIME] } }));
      await tick(h.ctx, '/code', h.deps);
      expect(readState(h.ctx.statePath).cardStarts).toEqual({ 5: [other[0], NOW.toISOString()] });
    });

    it('takes no card slot from a job outside the limit that resumes', async () => {
      const h = harness(job(IN_TIME, 'adhoc', 5), false);
      writeState(h.ctx.statePath, state({ jobs: [job(IN_TIME, 'adhoc', 5)], cardStarts: { 5: [IN_TIME] } }));
      await tick(h.ctx, '/code', h.deps);
      expect(readState(h.ctx.statePath).cardStarts).toEqual({ 5: [IN_TIME] });
      expect(readState(h.ctx.statePath).interrupted).toEqual([5]);
    });

    it('fails a second death, clears the mark, keeps the sessions for the next start of the stage, and reports', async () => {
      const h = harness(job(IN_TIME), false);
      writeState(h.ctx.statePath, state({ jobs: [job(IN_TIME)], interrupted: [5, 6] }));
      mkdirSync(sessions(h), { recursive: true });
      await tick(h.ctx, '/code', h.deps);
      expect(h.killed).toEqual(['containers design-job']);
      expect(h.labels).toEqual([`5:${STUCK_LABEL}`]);
      const after = readState(h.ctx.statePath);
      expect(after.failures).toMatchObject([{ stage: 'design', issue: 5, error: 'job process died without finishing' }]);
      expect(after.interrupted).toEqual([6]);
      expect(after.jobs).toEqual([]);
      expect(existsSync(sessions(h))).toBe(true);
      expect(resumedStage(h.ctx.cfg.home, 5)).toBe('design');
    });

    it('kills a card job past the timeout and resumes it once, with a timeout ledger line', async () => {
      const late = '2026-01-10T11:00:00Z';
      const h = harness(job(late), true, [card(5, 'Design')]);
      writeState(h.ctx.statePath, state({ jobs: [job(late)], cardStarts: { 5: [late] } }));
      const logs: string[] = [];
      h.ctx.log = (_scope, _issue, message) => { logs.push(message); };
      await tick(h.ctx, '/code', h.deps);
      expect(h.killed).toEqual(['42 design-job']);
      expect(logs).toContain('design timed out after 30 minutes, it resumes once on the next start');
      expect(args(h)).toEqual([['design', '5']]);
      expect(resumedStage(h.ctx.cfg.home, 5)).toBe('design');
      expect(timedOutMinutes(h.ctx.cfg.home, 5)).toBe(30);
      const after = readState(h.ctx.statePath);
      expect(after).toMatchObject({ interrupted: [5], failures: [] });
      expect(after.cardStarts).toEqual({ 5: [NOW.toISOString()] });
      expect(h.labels).toEqual([]);
      expect(readLedger(h.ctx.cfg.home, new Date(0)).filter((line) => line.kind === 'job')).toMatchObject([{ id: 'design-job', outcome: 'timeout' }]);
    });

    it('fails a second timeout of the same card job', async () => {
      const late = '2026-01-10T11:00:00Z';
      const h = harness(job(late), true, [card(5, 'Design')]);
      writeState(h.ctx.statePath, state({ jobs: [job(late)], interrupted: [5] }));
      await checkJobs(h.ctx, h.deps);
      expect(h.killed).toEqual(['42 design-job']);
      expect(h.labels).toEqual([`5:${STUCK_LABEL}`]);
      expect(readState(h.ctx.statePath)).toMatchObject({ interrupted: [], jobs: [], failures: [{ error: 'timed out after 30 minutes' }] });
    });

    it('fails a branch job that times out a second time, or a job without an issue', async () => {
      const late = '2026-01-10T11:00:00Z';
      const branch = harness(job(late, 'approve', 5), true);
      updateState(branch.ctx.statePath, (s) => ({ ...s, retried: ['approve:5'] }));
      await checkJobs(branch.ctx, branch.deps);
      expect(readState(branch.ctx.statePath)).toMatchObject({ interrupted: [], jobs: [], failures: [{ stage: 'approve', error: 'timed out after 30 minutes' }] });
      const bare = harness(job(late, 'merge', null), true);
      await checkJobs(bare.ctx, bare.deps);
      expect(readState(bare.ctx.statePath)).toMatchObject({ interrupted: [], jobs: [], failures: [{ stage: 'merge', error: 'timed out after 30 minutes' }] });
    });

    it('charges the kept merge work with what a timed-out merge job spent beyond its finished fix rounds', async () => {
      const late = '2026-01-10T11:00:00Z';
      const h = harness(job(late, 'merge', null), true);
      const kept = { into: 'dev', sources: [], cards: [5], session: 's', spentUsd: 3, job: 'merge-job', jobUsd: 1, merged: true, merges: [], since: late };
      updateState(h.ctx.statePath, (s) => ({ ...s, landings: { merge: kept } }));
      appendUsage(h.ctx.cfg.home, 'merge-job', { model: 'sonnet', costUsd: 1, minutes: 5 });
      appendUsage(h.ctx.cfg.home, 'merge-job', { model: 'sonnet', costUsd: 2.5, minutes: 90, fromTranscript: true });
      await checkJobs(h.ctx, h.deps);
      expect(readState(h.ctx.statePath).landings.merge).toMatchObject({ spentUsd: 5.5, jobUsd: 3.5 });
    });

    it('resumes a dead card job found past the timeout once, and removes its containers', async () => {
      const dead = harness(job('2026-01-10T11:00:00Z'), false);
      await checkJobs(dead.ctx, dead.deps);
      expect(dead.killed).toEqual(['containers design-job']);
      expect(readState(dead.ctx.statePath)).toMatchObject({ jobs: [], interrupted: [5], failures: [] });
      expect(timedOutMinutes(dead.ctx.cfg.home, 5)).toBe(null);
    });

    it('clears a lingering mark of a timed out job and keeps its sessions for the next start of the stage', async () => {
      const h = harness(job('2026-01-10T11:00:00Z'), true);
      writeState(h.ctx.statePath, state({ jobs: [job('2026-01-10T11:00:00Z')], interrupted: [5] }));
      mkdirSync(sessions(h), { recursive: true });
      await tick(h.ctx, '/code', h.deps);
      expect(readState(h.ctx.statePath).interrupted).toEqual([]);
      expect(existsSync(sessions(h))).toBe(true);
      expect(resumedStage(h.ctx.cfg.home, 5)).toBe('design');
    });

    it('fails a dead branch job that already ran its order twice, and touches no mark or sessions of its issue', async () => {
      const h = harness(job(IN_TIME, 'approve', 5), false);
      writeState(h.ctx.statePath, state({ jobs: [job(IN_TIME, 'approve', 5)], interrupted: [5], retried: ['approve:5'] }));
      mkdirSync(sessions(h), { recursive: true });
      await checkJobs(h.ctx, h.deps);
      expect(h.killed).toEqual(['containers approve-job']);
      expect(readState(h.ctx.statePath)).toMatchObject({ interrupted: [5], failures: [{ stage: 'approve' }], jobs: [] });
      expect(existsSync(sessions(h))).toBe(true);
    });
  });

  it('starts a queued ship without counting it toward a card limit', async () => {
    const h = harness(null, false, []);
    writeState(h.ctx.statePath, state({ release: { ...RELEASE, postId: 7, candidate: { sha: 'rel0001', features: [] } }, pendingShip: 'Ann', cardStarts: { 20: starts(2) } }));
    await tick(h.ctx, '/code', h.deps);
    expect(args(h)).toEqual([['ship', '20']]);
    expect(readState(h.ctx.statePath).cardStarts).toEqual({ 20: starts(2) });
  });

  it('keeps the candidate post while a ship runs, since the ship moves the release itself', async () => {
    const h = harness(job('2026-01-10T11:50:00Z', 'ship', 20), true, [card(20, 'Approval', ['release'])]);
    writeState(h.ctx.statePath, state({ jobs: [job('2026-01-10T11:50:00Z', 'ship', 20)], release: { ...RELEASE, postId: 7, candidate: { sha: 'rel0000', features: [] } }, pendingShip: 'Ann' }));
    await tick(h.ctx, '/code', h.deps);
    expect(readState(h.ctx.statePath).release?.postId).toBe(7);
    expect(readState(h.ctx.statePath).pendingShip).toBe('Ann');
  });

  it('keeps the candidate post and a queued ship when dev moves past the posted commit, and ships the posted commit', async () => {
    const h = harness(null, false, [card(20, 'Approval', ['release'])]);
    const passed = { sha: 'rel0000', features: [] };
    writeState(h.ctx.statePath, state({ release: { ...RELEASE, postId: 7, candidate: passed, playtest: { ...RELEASE.playtest, passed } }, pendingShip: 'Ann' }));
    await tick(h.ctx, '/code', h.deps);
    const after = readState(h.ctx.statePath);
    expect(after.release?.postId).toBe(7);
    expect(after.pendingShip).toBe('Ann');
    expect(args(h)).toEqual([['ship', '20']]);
  });

  it('starts no playtest on a dev that moved long after the last start, until a member orders one', async () => {
    const h = harness(null, false, [card(20, 'Approval', ['release'])]);
    const moved = state({ release: { ...RELEASE, playtest: { ...RELEASE.playtest, lastStart: { sha: 'dev0000', at: hoursAgo(24 * 7) } } } });
    writeState(h.ctx.statePath, moved);
    await tick(h.ctx, '/code', h.deps);
    expect(args(h)).toEqual([]);
    writeState(h.ctx.statePath, { ...moved, pendingPlaytest: 'Ann' });
    await tick(h.ctx, '/code', h.deps);
    expect(args(h)).toEqual([['playtest', '20']]);
  });
});

describe('chooseJobs memory', () => {
  const MEMORY = { ...CFG, jobsMemoryGb: 10, stageMemoryGb: { ...ROOMY_MEMORY.stageMemoryGb, verify: 4, implement: 4, design: 1, merge: 6, playtest: 14 } };
  const ordered = state({ release: RELEASE, lastRelease: null, pendingPlaytest: 'Ann' });
  const SMALL = { ...MEMORY, stageMemoryGb: { ...MEMORY.stageMemoryGb, design: 0.4, triage: 0.2 } };

  it('starts jobs while their reserved memory fits, and makes the next one wait for memory', () => {
    const cards = [card(1, 'Testing'), card(2, 'Implementation'), card(3, 'Implementation')];
    const report = evaluateSchedule(state(), cards, NOW, MEMORY);
    expect(report.picks).toEqual([{ stage: 'verify', issue: 1 }, { stage: 'implement', issue: 2 }]);
    expect(report.decisions.find((item) => item.issue === 3)?.reasons).toEqual(['memory']);
  });

  it('counts the memory of jobs already running', () => {
    const busy = state({ jobs: [running('merge', null)] });
    const report = evaluateSchedule(busy, [card(1, 'Testing'), card(2, 'Implementation')], NOW, MEMORY);
    expect(report.picks).toEqual([{ stage: 'verify', issue: 1 }]);
    expect(report.decisions.find((item) => item.issue === 2)?.reasons).toEqual(['memory']);
  });

  it('keeps the memory of a waiting job, so a job of 1 GB or more behind it cannot take its place even when it fits alone', () => {
    const busy = state({ jobs: [running('implement', 8), running('implement', 9)] });
    const report = evaluateSchedule(busy, [card(4, 'Testing'), card(2, 'Implementation')], NOW, { ...MEMORY, stageMemoryGb: { ...MEMORY.stageMemoryGb, verify: 7, implement: 2 } });
    expect(report.picks).toEqual([]);
    expect(report.decisions.map((item) => [item.issue, item.reasons])).toEqual([[4, ['memory']], [2, ['memory']]]);
  });

  it('starts a small job past a waiting larger one when it fits beside the running jobs, like Design behind Implement on Nov 10 (#1591)', () => {
    const busy = state({ jobs: [running('verify', 9), running('implement', 8)] });
    const report = evaluateSchedule(busy, [card(2, 'Implementation'), card(4, 'Design')], NOW, SMALL);
    expect(report.picks).toEqual([{ stage: 'design', issue: 4 }]);
    expect(report.decisions.find((item) => item.issue === 2)?.reasons).toEqual(['memory']);
  });

  it('starts no small job that does not fit beside the running jobs', () => {
    const full = state({ jobs: [running('verify', 9), running('implement', 8), running('design', 7), running('design', 6), running('triage', 5)] });
    const report = evaluateSchedule(full, [card(4, 'Design')], NOW, { ...SMALL, jobsMemoryGb: 9.2, designWorkers: 3 });
    expect(report.decisions.find((item) => item.issue === 4)?.reasons).toEqual(['memory']);
  });

  it('keeps small jobs from passing a waiter that would no longer fit beside every small job once the large ones end', () => {
    const busy = state({ jobs: [running('merge', null), running('design', 7)] });
    const report = evaluateSchedule(busy, [card(2, 'Implementation'), card(4, 'Design')], NOW, { ...SMALL, stageMemoryGb: { ...SMALL.stageMemoryGb, implement: 9.4 } });
    expect(report.decisions.map((item) => [item.issue, item.reasons])).toEqual([[2, ['memory']], [4, ['memory']]]);
  });

  it('starts no small job while a job that needs the whole slice waits, so the slice drains for it', () => {
    const draining = evaluateSchedule({ ...ordered, jobs: [running('catch-up', 7)] }, [tracking(), card(4, 'Design')], NOW, SMALL, MOVED);
    expect(draining.picks).toEqual([]);
    expect(draining.decisions.find((item) => item.issue === 4)?.reasons).toEqual(['memory']);
  });

  it('starts a job that needs more than the whole cap only when no job runs', () => {
    const beside = evaluateSchedule({ ...ordered, jobs: [running('design', 9)] }, [tracking()], NOW, MEMORY, MOVED);
    expect(beside.picks).toEqual([]);
    expect(beside.decisions.find((item) => item.stage === 'playtest')?.reasons).toEqual(['memory']);
    expect(chooseJobs(ordered, [tracking(), card(4, 'Design')], NOW, MEMORY, MOVED)).toEqual([{ stage: 'playtest', issue: 20 }]);
  });

  it('lets the slice drain for a job that needs all of it, so branch jobs ahead of it cannot keep it out', () => {
    const draining = evaluateSchedule({ ...ordered, jobs: [running('catch-up', 7)] }, [tracking(), card(5, 'Merging')], NOW, MEMORY, MOVED);
    expect(draining.picks).toEqual([]);
    expect(draining.decisions.filter((item) => item.stage === 'playtest' || item.stage === 'merge').map((item) => [item.stage, item.reasons])).toEqual([['playtest', ['memory']], ['merge', ['memory']]]);
    expect(chooseJobs(ordered, [tracking(), card(5, 'Merging')], NOW, MEMORY, MOVED)).toEqual([{ stage: 'playtest', issue: 20 }]);
  });

  it('shows memory only when nothing else holds the job', () => {
    const busy = state({ jobs: [running('implement', 8), running('verify', 9)] });
    const report = evaluateSchedule(busy, [card(2, 'Implementation')], NOW, { ...MEMORY, implementWorkers: 1 });
    expect(report.decisions.find((item) => item.issue === 2)?.reasons).toEqual(['queue-full']);
  });
});
