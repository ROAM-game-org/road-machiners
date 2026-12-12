import { describe, expect, it } from 'vitest';
import { START_TRIES } from '../data/perf';
import { AssetUnreachable, BuildGone, DownloadFailed } from '../fetch-asset';
import { PackRangeRefused } from '../public-url';
import type { UnfinishedBoot } from './boot-marker';
import { beginChosen, closeStart, endStart, failureOf, openStart, pendingRequest, requestBoot, retryLine, StartCommit, startNotice, type StartInput, type StartMenu, type StartRun } from './start-attempt';
import { WebGLUnavailable } from './webgl';

const BASE = 'roam.save';
const SETUP = { mode: 'roaming' as const, settings: { damage: 1, fuelUse: 1, supplyUse: 1, enemyGearGrowth: 1 } };
const NEW_GAME = { new: SETUP, intro: false };

function session() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

function died(more: Partial<UnfinishedBoot> = {}): UnfinishedBoot {
  return { step: 'building the renderer', request: 'new', version: '2.160.0', ...more };
}

function input(more: Partial<StartInput> = {}): StartInput {
  let draws = 0;
  return { unfinished: null, discarded: false, diedAtFloor: false, lighter: false, draw: () => ({ seed: 100 + draws++, runId: `run-${draws}` }), report: () => {}, ...more };
}

const run = (plan: ReturnType<typeof openStart>): StartRun => {
  if ('menu' in plan) throw new Error(`Expected a run, got the menu with ${plan.notice}`);
  return plan;
};
const menu = (plan: ReturnType<typeof openStart>): StartMenu => {
  if (!('menu' in plan)) throw new Error('Expected the menu');
  return plan;
};

describe('opening a start', () => {
  it('runs a fresh request as try 1 and draws a new game seed and run id once', () => {
    const store = session();
    requestBoot(store, BASE, NEW_GAME);

    const plan = run(openStart(store, BASE, input()));

    expect(plan).toMatchObject({ run: NEW_GAME, try: 1, of: START_TRIES, seed: 100, runId: 'run-1', lighter: false });
  });

  it('keeps the request, seed and run id for the next try after a page died', () => {
    const store = session();
    requestBoot(store, BASE, NEW_GAME);
    const first = run(openStart(store, BASE, input()));

    const second = run(openStart(store, BASE, input({ unfinished: died() })));

    expect(second).toMatchObject({ run: NEW_GAME, try: 2, seed: first.seed, runId: first.runId });
  });

  it('says the second try is lighter when the shape stepped down', () => {
    const store = session();
    requestBoot(store, BASE, 'slot1');
    openStart(store, BASE, input());

    const second = run(openStart(store, BASE, input({ unfinished: died(), lighter: true })));

    expect(second.lighter).toBe(true);
  });

  it('gives up after the last allowed try died and names memory', () => {
    const store = session();
    requestBoot(store, BASE, 'slot1');
    openStart(store, BASE, input());
    for (let attempt = 2; attempt <= START_TRIES; attempt++) expect(run(openStart(store, BASE, input({ unfinished: died() }))).try).toBe(attempt);

    const last = menu(openStart(store, BASE, input({ unfinished: died(), diedAtFloor: true })));

    expect(last.notice).toBe('memory');
    expect(pendingRequest(store, BASE)).toBeNull();
  });

  it('names the lightest graphics only when the last death ran at the floor', () => {
    const giveUp = (diedAtFloor: boolean) => {
      const store = session();
      requestBoot(store, BASE, 'slot1');
      openStart(store, BASE, input());
      for (let attempt = 2; attempt <= START_TRIES; attempt++) openStart(store, BASE, input({ unfinished: died() }));
      return menu(openStart(store, BASE, input({ unfinished: died(), diedAtFloor }))).notice;
    };

    expect(giveUp(false)).toBe('killed');
    expect(giveUp(true)).toBe('memory');
  });

  it('gives up on files after the last try ended in a cut file', () => {
    const store = session();
    requestBoot(store, BASE, 'slot1');
    for (let attempt = 1; attempt <= START_TRIES; attempt++) {
      openStart(store, BASE, input());
      endStart(store, BASE, failureOf(new PackRangeRefused('models/a.glb', '360 bytes instead of 72236')));
    }

    expect(menu(openStart(store, BASE, input())).notice).toBe('files');
  });

  it('retries a lost connection and gives up naming the files', () => {
    const store = session();
    requestBoot(store, BASE, 'slot1');
    openStart(store, BASE, input());
    endStart(store, BASE, failureOf(new DownloadFailed('Map', '/maps/icarus.bin', 3, 'offline')));

    expect(run(openStart(store, BASE, input())).try).toBe(2);
    endStart(store, BASE, failureOf(new DownloadFailed('Map', '/maps/icarus.bin', 3, 'offline')));
    openStart(store, BASE, input());
    endStart(store, BASE, failureOf(new DownloadFailed('Map', '/maps/icarus.bin', 3, 'offline')));

    expect(menu(openStart(store, BASE, input())).notice).toBe('files');
  });

  it('never retries a bug and shows the failed notice', () => {
    const store = session();
    requestBoot(store, BASE, 'slot1');
    openStart(store, BASE, input());
    endStart(store, BASE, failureOf(new Error('boom')));

    expect(menu(openStart(store, BASE, input())).notice).toBe('error');
    expect(pendingRequest(store, BASE)).toBeNull();
  });

  it('never retries a browser with no WebGL 2', () => {
    const store = session();
    requestBoot(store, BASE, 'slot1');
    openStart(store, BASE, input());
    endStart(store, BASE, failureOf(new WebGLUnavailable(null)));

    expect(menu(openStart(store, BASE, input())).notice).toBeNull();
  });

  it('shows the menu for a menu request and removes it', () => {
    const store = session();
    requestBoot(store, BASE, 'menu');

    expect(openStart(store, BASE, input())).toEqual({ menu: true, asked: true, notice: null });
    expect(pendingRequest(store, BASE)).toBeNull();
  });

  it('shows the killed notice on the menu after a page with no request died', () => {
    expect(menu(openStart(session(), BASE, input({ unfinished: died() }))).notice).toBe('killed');
  });

  it('reads a plain request an older tab wrote as a fresh request', () => {
    const store = session();
    store.setItem(`${BASE}.boot`, 'slot2');

    expect(run(openStart(store, BASE, input())).run).toBe('slot2');
  });

  it('removes a record that does not parse, reports it and shows the menu', () => {
    const store = session();
    const reported: unknown[] = [];
    store.setItem(`${BASE}.boot`, 'bogus');

    const plan = menu(openStart(store, BASE, input({ report: (err) => reported.push(err) })));

    expect(plan.notice).toBeNull();
    expect(reported).toHaveLength(1);
    expect(store.getItem(`${BASE}.boot`)).toBeNull();
  });

  it('throws on a record past the bound', () => {
    const store = session();
    store.setItem(`${BASE}.boot`, JSON.stringify({ request: 'slot1', try: START_TRIES + 1, seed: null, runId: null, ended: null }));

    expect(() => openStart(store, BASE, input())).toThrow(/tries/);
  });

  it('draws a seed for a chosen new game and keeps it for the next try', () => {
    const store = session();
    const chosen = beginChosen(store, BASE, NEW_GAME, input().draw);

    const next = run(openStart(store, BASE, input({ unfinished: died() })));

    expect(chosen.try).toBe(1);
    expect(next).toMatchObject({ try: 2, seed: chosen.seed, runId: chosen.runId });
  });

  it('removes the request when the start closes', () => {
    const store = session();
    requestBoot(store, BASE, 'slot1');
    closeStart(store, BASE);

    expect(pendingRequest(store, BASE)).toBeNull();
  });
});

describe('sorting a failure', () => {
  it.each([
    ['an unreachable file', new AssetUnreachable('Map', '/m', 3, 'x'), { kind: 'retry', cause: 'files' }],
    ['a failed download', new DownloadFailed('Worker', '/w.js', 3, 'x'), { kind: 'retry', cause: 'files' }],
    ['a replaced build', new BuildGone('Map', '/m', 3, Object.assign(new Error('404'), { status: 404 }) as never, '1'), { kind: 'retry', cause: 'files' }],
    ['a pack slice that came back cut', new PackRangeRefused('models/a.glb', '360 bytes instead of 72236'), { kind: 'retry', cause: 'files' }],
    ['a lost GPU context', new WebGLUnavailable('lost', { lost: true }), { kind: 'retry', cause: 'files' }],
    ['no WebGL 2', new WebGLUnavailable(null), { kind: 'unsupported', cause: 'webgl' }],
    ['any other error', new TypeError('x'), { kind: 'bug', cause: 'error' }],
  ])('sorts %s', (_, error, ended) => {
    expect(failureOf(error)).toEqual(ended);
  });
});

describe('the lines a start shows', () => {
  it('shows no retry line on the first try and one on the next', () => {
    const base: StartRun = { run: 'slot1', seed: null, runId: null, try: 1, of: 3, lighter: false };

    expect(retryLine(base)).toBeNull();
    expect(retryLine({ ...base, try: 2 })?.key).toBe('boot.retrying');
    expect(retryLine({ ...base, try: 2, lighter: true })?.key).toBe('boot.retryingLighter');
  });

  it('maps no notice to no line', () => {
    expect(startNotice(null)).toBeNull();
    expect(startNotice('memory')?.key).toBe('menu.startNoMemory');
  });
});

describe('committing a start', () => {
  const writes = (log: string[], fresh: boolean) => ({
    fresh,
    clearTips: () => void log.push('tips'),
    saveFresh: () => void log.push('save'),
    beginLog: () => void log.push('log'),
    close: () => void log.push('close'),
  });

  it('writes the new run, then the log, then closes the request', () => {
    const log: string[] = [];
    new StartCommit().run(writes(log, true));

    expect(log).toEqual(['tips', 'save', 'log', 'close']);
  });

  it('writes only the log for a load', () => {
    const log: string[] = [];
    new StartCommit().run(writes(log, false));

    expect(log).toEqual(['log', 'close']);
  });

  it('throws on a second commit and writes nothing more', () => {
    const log: string[] = [];
    const commit = new StartCommit();
    commit.run(writes(log, true));

    expect(() => commit.run(writes(log, true))).toThrow(/commits once/);
    expect(log).toHaveLength(4);
  });
});
