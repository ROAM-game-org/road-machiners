import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { readBudget, tabVerdict } from '../../scripts/tab-memory.mjs';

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

describe('boot-memory', () => {
  it('reads a positive budget for every gate', () => {
    const budget = readBudget();
    for (const key of ['bootMb', 'runMb', 'chromiumRunMb', 'tabMb'] as const) expect(budget[key]).toBeGreaterThan(0);
  });

  it('loads, parses its arguments and reads its budgets without a browser', () => {
    const run = spawnSync(process.execPath, ['scripts/boot-memory.mjs', '--check'], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });
});
