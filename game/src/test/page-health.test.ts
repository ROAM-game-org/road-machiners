import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSessionShape } from '../../scripts/memory-budgets.mjs';
import { coverageVerdict, DEATH, gapTable, gapVerdict, healthVerdict, ledgerPeaks, ledgerVerdict, overrunVerdict, ownProcesses, peakStep, PHONE_SHAPES, sessionVerdict, stepSamplesOf, tabVerdict, type LedgerSampler, type LedgerSnapshot, type Overrun } from '../../scripts/page-health.mjs';
import { sourceSessionShape, tierOfUrl } from '../../scripts/session-shape.mjs';
import { SESSION_SHAPES } from '../data/perf';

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

  it('fails on the largest sample over the heap allowance and names it apart from the readings', () => {
    const verdict = tabVerdict([
      { when: 'after the first frame', threads: [page] },
      { when: 'after 4 turns', threads: [page, turnWorker, turnWorker] },
    ], 1500);
    expect(verdict.ok).toBe(false);
    expect(verdict.over).toEqual(['tab memory peak 1600 MB of heap and buffers is over the 1500 MB heapMb of the session shape']);
    expect(verdict.lines.join('\n')).not.toContain('heapMb');
  });

  it('passes a tab at its heap allowance', () => {
    expect(tabVerdict([{ when: 'after 4 turns', threads: [page, turnWorker] }], 1200)).toMatchObject({ ok: true, over: [] });
  });
});

const LIMITS = { longTaskMs: 4000 };

function run(change: Partial<Parameters<typeof healthVerdict>[0]> = {}) {
  return { engine: 'chromium' as const, deaths: [], lastMb: 900, hostFreeMb: 3000, longestTaskMs: 300, ...change };
}

describe('healthVerdict', () => {
  it('passes a run with no death and with short tasks', () => {
    expect(healthVerdict(run(), LIMITS, { gateLongTask: true })).toEqual({ ok: true, lines: [], notes: ['chromium longest main-thread task 300 ms, page process 900 MB, host free 3000 MB'] });
  });

  it.each(Object.values(DEATH))('fails on a %s and names the kind first, with the memory at the death', (kind) => {
    const verdict = healthVerdict(run({ deaths: [{ kind, at: 0, detail: 'in turn 3', mb: 1500 }] }), LIMITS, { gateLongTask: false });
    expect(verdict.ok).toBe(false);
    expect(verdict.lines).toEqual([`${kind}: in turn 3 (chromium, page process 1500 MB, host free 3000 MB)`]);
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

describe('the session shape in the scripts', () => {
  it('reads the shape a build wrote for its tier', () => {
    const dist = mkdtempSync(join(tmpdir(), 'session-shape-'));
    try {
      writeFileSync(join(dist, 'memory-budgets.json'), JSON.stringify(SESSION_SHAPES));

      expect(readSessionShape(dist, 'handheld')).toEqual(JSON.parse(JSON.stringify(SESSION_SHAPES.handheld)));
      expect(() => readSessionShape(dist, 'tablet')).toThrow('has no tablet session shape; it has desktop, handheld');
    } finally {
      rmSync(dist, { recursive: true });
    }
  });

  it('reads the source shape of the tier an address asks for', () => {
    expect(sourceSessionShape(tierOfUrl('http://localhost:4173/?probe&tier=handheld'))).toBe(SESSION_SHAPES.handheld);
    expect(sourceSessionShape(tierOfUrl('http://localhost:5173/'))).toBe(SESSION_SHAPES.desktop);
  });
});

describe('boot-memory', () => {
  it('loads, parses its arguments and reads its session shape without a browser', () => {
    const run = spawnSync(process.execPath, ['scripts/boot-memory.mjs', '--check'], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });
});

function snapshot(gpuMb: number, arraysMb: number, top: { owner: string; mb: number }[]) {
  return { gpuMb, arraysMb, soundMb: 10, workerMb: 100, totalMb: gpuMb + arraysMb + 110, top };
}

const BUDGETS = { gpu: 600, arrays: 250, sound: 300, worker: 250 };

describe('ledgerVerdict', () => {
  it('names each category over its budget with the owners at its peak', () => {
    const peaks = ledgerPeaks([
      snapshot(500, 300, [{ owner: 'ground.tiles', mb: 120 }]),
      snapshot(1093, 200, [{ owner: 'ground.baked', mb: 208 }, { owner: 'ground.landform', mb: 208 }, { owner: 'gpu.canvas', mb: 101 }, { owner: 'lights.pools', mb: 40 }]),
    ]);

    expect(ledgerVerdict(peaks, BUDGETS)).toEqual([
      'gpu peak 1093 MB over its 600 MB budget; top ground.baked 208, ground.landform 208, gpu.canvas 101',
      'arrays peak 300 MB over its 250 MB budget; top ground.tiles 120',
    ]);
  });

  it('passes a session inside every budget', () => {
    expect(ledgerVerdict(ledgerPeaks([snapshot(600, 250, [])]), BUDGETS)).toEqual([]);
  });

  it('names the owners of the category over budget, not the largest owners overall', () => {
    const tops = { gpu: [{ owner: 'gpu.textures', mb: 236 }], arrays: [{ owner: 'page.terrain', mb: 60 }], sound: [], worker: [] };
    const peaks = ledgerPeaks([{ ...snapshot(500, 309, [{ owner: 'gpu.textures', mb: 236 }]), tops }]);

    expect(ledgerVerdict(peaks, BUDGETS)).toEqual(['arrays peak 309 MB over its 250 MB budget; top page.terrain 60']);
  });
});

describe('overrunVerdict', () => {
  it('fails each overrun and names its owner, share and mark', () => {
    const lines = overrunVerdict([
      { kind: 'undeclared', owner: 'ground.mystery', mb: 2.4, mark: 'running' },
      { kind: 'over', owner: 'gpu.canvas', mb: 50.2, shareMb: 45.2, mark: 'loading the map' },
      { kind: 'outside', owner: 'ground.crest.copy', mb: 26.8, mark: 'compiling the shaders' },
      { kind: 'order', owner: 'building the renderer', mb: 0, mark: 'building the crest' },
    ]);

    expect(lines).toEqual([
      'memory overrun: ground.mystery holds 2 MB with no share in MEMORY_SHARES, at "running"',
      'memory overrun: gpu.canvas holds 50 MB, over its 45 MB share, at "loading the map"',
      'memory overrun: ground.crest.copy holds 27 MB outside its span, at "compiling the shaders"',
      'memory overrun: the boot step "building the renderer" came after "building the crest", out of the SESSION_MARKS order',
    ]);
  });

  it('passes a run with no overrun', () => {
    expect(overrunVerdict([])).toEqual([]);
  });
});

function sampler(snapshots: LedgerSnapshot[], overruns: Overrun[]): LedgerSampler {
  return { sample: async () => {}, peaks: () => ledgerPeaks(snapshots), count: () => snapshots.length, overruns: () => overruns, gaps: () => [] };
}

describe('sessionVerdict', () => {
  it('fails each category over the shape and each overrun, by owner', () => {
    const lines = sessionVerdict(sampler([snapshot(200, 260, [{ owner: 'ground.tiles', mb: 120 }])], [{ kind: 'undeclared', owner: 'ground.mystery', mb: 2, mark: 'running' }]), SESSION_SHAPES.handheld);

    expect(lines).toEqual([
      'arrays peak 260 MB over its 250 MB budget; top ground.tiles 120',
      'memory overrun: ground.mystery holds 2 MB with no share in MEMORY_SHARES, at "running"',
    ]);
  });

  it('fails a run the ledger never read', () => {
    expect(sessionVerdict(sampler([], []), SESSION_SHAPES.handheld)).toEqual(['the ledger gave no reading, so the probe is missing from the build']);
  });
});

describe('the boot frame gaps', () => {
  const gaps = [{ ms: 5_200, step: 'building the road field', piece: 'building the ground tiles' }, { ms: 900, step: 'baking the ground', piece: 'baking the ground' }];

  it('fails the longest gap over the shape and names its step and slowest piece', () => {
    expect(gapVerdict(gaps, { longTaskMs: 4_500 })).toEqual(['main thread: the longest boot frame gap took 5200 ms in "building the road field" (slowest piece "building the ground tiles"), over the 4500 ms longTaskMs of the session shape']);
  });

  it('passes gaps within the shape and a run with no gap', () => {
    expect(gapVerdict(gaps, { longTaskMs: 5_200 })).toEqual([]);
    expect(gapVerdict([], { longTaskMs: 4_500 })).toEqual([]);
  });

  it('prints the longest gaps one per line', () => {
    expect(gapTable(gaps)).toEqual(['  5200 ms in "building the road field" (slowest piece "building the ground tiles")', '  900 ms in "baking the ground"']);
    expect(gapTable([])).toEqual(['  no frame gap measured']);
  });
});

describe('coverageVerdict', () => {
  const ledger = { ...snapshot(500, 216, []), bufferMb: 200 };

  it('passes when the ledger covers the array buffers within the untracked limit', () => {
    const verdict = coverageVerdict({ threads: [page, turnWorker], ledger, textures: { ledger: 44, three: 40 } }, 64);

    expect(verdict).toEqual({ ok: true, untrackedMb: 50, lines: [] });
  });

  it('names array buffers the ledger misses over the limit', () => {
    const verdict = coverageVerdict({ threads: [page, turnWorker], ledger: { ...ledger, bufferMb: 50 }, textures: { ledger: 44, three: 40 } }, 64);

    expect(verdict.lines).toEqual(['untracked memory: 200 MB of array buffers outside the ledger, over the 64 MB limit (buffers 350 MB, ledger arrays in buffers 50 MB and worker 100 MB)']);
  });

  it('names a texture count that differs from three.js and its four empty textures', () => {
    const verdict = coverageVerdict({ threads: [page], ledger, textures: { ledger: 42, three: 40 } }, 1000);

    expect(verdict.lines).toEqual(['untracked textures: the ledger holds 42 textures and three.js 40 plus its 4 empty ones']);
  });
});

describe('PHONE_SHAPES', () => {
  it('holds the iPhone 14 screen the reports came from, both ways round', () => {
    expect(PHONE_SHAPES.landscape).toEqual({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    expect(PHONE_SHAPES.portrait.viewport).toEqual({ width: 390, height: 844 });
  });
});

describe('peakStep', () => {
  it('names the step with the highest reading', () => {
    expect(peakStep({ 'baking the ground': 1700, 'running the first turn in the turn worker': 2600, idle: 2400 })).toEqual({ step: 'running the first turn in the turn worker', mb: 2600 });
  });

  it('gives nothing for a run with no step readings', () => {
    expect(peakStep({})).toBeNull();
  });
});

describe('stepSamplesOf', () => {
  it('files each reading under the boot step marked last before it, and under the stage once the mark is gone', () => {
    const marks = new Map<number, string | null>([[100, 'baking the ground'], [200, 'running the first turn in the turn worker'], [300, null]]);
    const samples = [{ at: 50, rss: 700.4, stage: 'new game' }, { at: 150, rss: 1500, stage: 'new game' }, { at: 250, rss: 2000, stage: 'playing' }, { at: 350, rss: 2100, stage: 'idle' }];
    expect(stepSamplesOf(samples, marks)).toEqual([
      { at: 150, step: 'baking the ground', mb: 1500 },
      { at: 250, step: 'running the first turn in the turn worker', mb: 2000 },
      { at: 350, step: 'idle', mb: 2100 },
    ]);
  });
});
