import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { DEATH, healthVerdict, ownProcesses, readBudget, tabVerdict } from '../../scripts/page-health.mjs';

function thread(url: string, heapMb: number, buffersMb: number) {
  return { url, heapMb, buffersMb };
}

const page = thread('http://localhost:5173/?play', 600, 200);
const turnWorker = thread('http://localhost:5173/src/phys/turn-worker.ts?worker_file&type=module', 250, 150);

describe('tabVerdict', () => {
  it('adds heap and buffers over every thread of a sample', () => {
    const verdict = tabVerdict([{ when: 'after 4 turns', threads: [page, turnWorker] }], 2000);
    expect(verdict.peakMb).toBe(1200);
    expect(verdict.lines[0]).toBe('tab memory after 4 turns: 1200 MB in 2 threads');
    expect(verdict.lines).toContain('  turn-worker.ts: heap 250 MB, buffers 150 MB');
  });

  it('fails on the largest sample over the budget and names it', () => {
    const verdict = tabVerdict([
      { when: 'after the first frame', threads: [page] },
      { when: 'after 4 turns', threads: [page, turnWorker, turnWorker] },
    ], 1500);
    expect(verdict.ok).toBe(false);
    expect(verdict.lines.at(-1)).toBe('tab memory peak 1600 MB is over the 1500 MB budget');
  });

  it('passes a tab at its budget', () => {
    expect(tabVerdict([{ when: 'after 4 turns', threads: [page, turnWorker] }], 1200).ok).toBe(true);
  });
});

const LIMITS = { longTaskMs: 4000 };

function run(change: Partial<Parameters<typeof healthVerdict>[0]> = {}) {
  return { engine: 'chromium' as const, deaths: [], lastMb: 900, hostFreeMb: 3000, longestTaskMs: 300, peakMb: 1100, budgetMb: 1188, ...change };
}

describe('healthVerdict', () => {
  it('passes a run with no death, within its budget and with short tasks', () => {
    expect(healthVerdict(run(), LIMITS, { gateLongTask: true })).toEqual({ ok: true, lines: [], notes: ['chromium longest main-thread task 300 ms, page process 900 MB, host free 3000 MB'] });
  });

  it.each(Object.values(DEATH))('fails on a %s and names the kind first, with the memory at the death', (kind) => {
    const verdict = healthVerdict(run({ deaths: [{ kind, at: 0, detail: 'in turn 3', mb: 1500 }] }), LIMITS, { gateLongTask: false });
    expect(verdict.ok).toBe(false);
    expect(verdict.lines).toEqual([`${kind}: in turn 3 (chromium, page process 1500 MB, host free 3000 MB)`]);
  });

  it('fails a tab over its budget', () => {
    const verdict = healthVerdict(run({ engine: 'webkit', peakMb: 3200, budgetMb: 3011 }), LIMITS, { gateLongTask: false });
    expect(verdict.lines).toEqual(['tab memory: webkit peak 3200 MB is over the 3011 MB budget (webkit, page process 900 MB, host free 3000 MB)']);
  });

  it('fails a long task only where the frame rate is gated, and prints it everywhere', () => {
    const long = run({ longestTaskMs: 4500 });
    expect(healthVerdict(long, LIMITS, { gateLongTask: true }).lines).toEqual(['long task: the longest main-thread task took 4500 ms, over the 4000 ms limit (chromium, page process 900 MB, host free 3000 MB)']);
    const printed = healthVerdict(long, LIMITS, { gateLongTask: false });
    expect(printed.ok).toBe(true);
    expect(printed.notes[0]).toContain('4500 ms');
  });

  it('says when the engine measures no long tasks', () => {
    expect(healthVerdict(run({ engine: 'webkit', longestTaskMs: null }), LIMITS, { gateLongTask: true }).notes).toEqual(['webkit measures no long tasks, page process 900 MB, host free 3000 MB']);
  });
});

describe('ownProcesses', () => {
  it('keeps only the processes this one started, at any depth', () => {
    const parents = new Map([[11, 10], [12, 11], [13, 12], [20, 1], [21, 20]]);
    expect([...ownProcesses(parents, 10)].sort()).toEqual([11, 12, 13]);
  });
});

describe('boot-memory', () => {
  it('reads a positive budget for every gate', () => {
    const budget = readBudget();
    for (const key of ['bootMb', 'runMb', 'chromiumRunMb', 'tabMb', 'longTaskMs'] as const) expect(budget[key]).toBeGreaterThan(0);
  });

  it('loads, parses its arguments and reads its budgets without a browser', () => {
    const run = spawnSync(process.execPath, ['scripts/boot-memory.mjs', '--check'], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });
});
