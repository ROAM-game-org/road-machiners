import { describe, expect, it } from 'vitest';
import { beat, BootUnfinished, clearMark, markPlaying, markStep, markWaiting, pageMemory, startUnfinished, takeUnfinished, unfinishedReport, watchBootEnd } from './boot-marker';

const later = () => undefined;

function tasks() {
  const queue: (() => void)[] = [];
  return { later: (run: () => void) => void queue.push(run), runAll: () => queue.splice(0).forEach((run) => run()) };
}

function session(): Storage {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  } as unknown as Storage;
}

describe('the boot marker', () => {
  it('hands back a boot left at a step, once', () => {
    const storage = session();
    markStep(storage, 'roam', 'building the ground', 'new', '2.1.0', 5_000, later);

    expect(takeUnfinished(storage, 'roam')).toEqual({ step: 'building the ground', request: 'new', version: '2.1.0', startedAt: 5_000, beatAt: 5_000, settled: false });
    expect(takeUnfinished(storage, 'roam')).toBeNull();
  });

  it('does not count a menu wait, a cleared mark or a fresh visit', () => {
    const storage = session();
    expect(takeUnfinished(storage, 'roam')).toBeNull();

    markStep(storage, 'roam', 'loading the save', 'menu', '2.1.0', 0, later);
    markWaiting(storage, 'roam');
    expect(takeUnfinished(storage, 'roam')).toBeNull();

    markStep(storage, 'roam', 'running', 'menu', '2.1.0', 0, later);
    clearMark(storage, 'roam');
    expect(takeUnfinished(storage, 'roam')).toBeNull();
  });

  it('ignores a mark it cannot read', () => {
    const storage = session();
    storage.setItem('roam.boot-mark', '{not json');

    expect(takeUnfinished(storage, 'roam')).toBeNull();
  });

  it('keeps the quest view and the main game apart', () => {
    const storage = session();
    markStep(storage, 'roam-quest-view', 'running', 'menu', '2.1.0', 0, later);

    expect(takeUnfinished(storage, 'roam')).toBeNull();
  });

  it('names the step and the version in its error', () => {
    const error = new BootUnfinished({ step: 'building the ground', request: 'new', version: '2.1.0' }, 0);

    expect(error.message).toBe('The last start of 2.1.0 did not finish. It died in the step: building the ground, started from: new');
  });
});

function page() {
  const listeners = new Map<string, (() => void)[]>();
  const target = {
    visibilityState: 'visible',
    addEventListener: (name: string, fn: () => void) => listeners.set(name, [...(listeners.get(name) ?? []), fn]),
  } as unknown as EventTarget & { visibilityState: string };
  const fire = (name: string) => (listeners.get(name) ?? []).forEach((fn) => fn());
  return { target, fire };
}

describe('how an unfinished start ended', () => {
  function watched() {
    const storage = session();
    const window = page();
    const document = page();
    let clock = 0;
    watchBootEnd(window.target, document.target, storage, 'roam', () => clock);
    const at = (ms: number) => (clock = ms);
    const hide = () => {
      document.target.visibilityState = 'hidden';
      document.fire('visibilitychange');
    };
    const show = () => {
      document.target.visibilityState = 'visible';
      document.fire('visibilitychange');
    };
    const message = (now: number) => new BootUnfinished(takeUnfinished(storage, 'roam')!, now).message;
    return { storage, leave: () => window.fire('pagehide'), hide, show, at, message };
  }

  it('says the page was closed or reloaded, and how long into the step', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the first cells', 'new', '2.1.0', 10_000, later);
    boot.at(16_400);
    boot.hide();
    boot.leave();

    expect(boot.message(90_000)).toBe('The last start of 2.1.0 did not finish. It died in the step: building the first cells, started from: new. The page was closed or reloaded 6 s into the step. The page last answered 6 s before it stopped.');
  });

  it('says the page stopped with no unload when nothing fired', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the HUD', 'new', '2.1.0', 10_000, later);

    expect(boot.message(41_000)).toContain('The page stopped with no unload; the next start came 31 s after the step began.');
  });

  it('says the page was hidden when it went hidden and never unloaded', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the HUD', 'new', '2.1.0', 10_000, later);
    boot.at(12_000);
    boot.hide();

    expect(boot.message(60_000)).toContain('The page was hidden 2 s into the step and never came back to finish it.');
  });

  it('forgets a hide when the page came back before it stopped', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the HUD', 'new', '2.1.0', 10_000, later);
    boot.at(12_000);
    boot.hide();
    boot.show();

    expect(boot.message(20_000)).toContain('The page stopped with no unload; the next start came 10 s after the step began.');
  });

  it('starts a new step with no ending', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the HUD', 'new', '2.1.0', 10_000, later);
    boot.hide();
    markStep(boot.storage, 'roam', 'running', 'new', '2.1.0', 11_000, later);

    expect(takeUnfinished(boot.storage, 'roam')).toEqual({ step: 'running', request: 'new', version: '2.1.0', startedAt: 11_000, beatAt: 11_000, settled: false });
  });

  it('leaves a menu wait, a cleared mark and a fresh visit alone', () => {
    const boot = watched();
    boot.leave();
    expect(takeUnfinished(boot.storage, 'roam')).toBeNull();

    markWaiting(boot.storage, 'roam');
    boot.leave();
    expect(takeUnfinished(boot.storage, 'roam')).toBeNull();

    markStep(boot.storage, 'roam', 'running', 'menu', '2.1.0', 0, later);
    clearMark(boot.storage, 'roam');
    boot.hide();
    boot.leave();
    expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
  });

  it('reads a mark from an older build as before', () => {
    const boot = watched();
    boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'starting the game', request: 'new', version: '2.0.0' }));

    expect(boot.message(1_000)).toBe('The last start of 2.0.0 did not finish. It died in the step: starting the game, started from: new');
  });

  it('ignores a mark with a previous step or settled flag it cannot read', () => {
    const boot = watched();
    boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.0.0', previous: { step: 3 } }));
    expect(takeUnfinished(boot.storage, 'roam')).toBeNull();

    boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.0.0', settled: 'yes' }));
    expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
  });

  describe('a leave queued while a step held the page', () => {
    const lateSentence = 'The page took the leave only after the next step, building the crest, was marked.';

    function twoSteps() {
      const boot = watched();
      const queue = tasks();
      markStep(boot.storage, 'roam', 'shaping the land', 'menu', '2.1.0', 0, queue.later);
      queue.runAll();
      markStep(boot.storage, 'roam', 'building the crest', 'menu', '2.1.0', 3_000, queue.later);
      boot.at(3_000);
      return { boot, queue };
    }

    it('files it under the step marked before, timed from that step', () => {
      const { boot } = twoSteps();
      boot.leave();

      expect(boot.message(90_000)).toBe(`The last start of 2.1.0 did not finish. It died in the step: shaping the land, started from: menu. The page was closed or reloaded 3 s into the step. ${lateSentence} The page last answered 0 s before it stopped.`);
    });

    it('files a hide the same way', () => {
      const { boot } = twoSteps();
      boot.hide();

      expect(boot.message(90_000)).toContain('It died in the step: shaping the land');
    });

    it('files a leave after the settle task under the newest step', () => {
      const { boot, queue } = twoSteps();
      queue.runAll();
      boot.at(3_000);
      boot.leave();

      expect(boot.message(90_000)).toBe('The last start of 2.1.0 did not finish. It died in the step: building the crest, started from: menu. The page was closed or reloaded 0 s into the step. The page last answered 0 s before it stopped.');
    });

    it('keeps the blame through a hide and a return', () => {
      const { boot } = twoSteps();
      boot.hide();
      boot.show();
      boot.leave();

      expect(boot.message(90_000)).toContain('It died in the step: shaping the land');
    });

    it('keeps the blame when the settle task runs after the page was hidden', () => {
      const { boot, queue } = twoSteps();
      boot.hide();
      queue.runAll();

      expect(boot.message(90_000)).toContain('It died in the step: shaping the land');
    });

    it('files a later leave under the newest step once the settle task ran in between', () => {
      const { boot, queue } = twoSteps();
      boot.hide();
      queue.runAll();
      boot.show();
      boot.at(3_500);
      boot.leave();

      expect(boot.message(90_000)).toContain('It died in the step: building the crest');
    });

    it('points back to the last settled step across a chain of marks in one task', () => {
      const boot = watched();
      const queue = tasks();
      markStep(boot.storage, 'roam', 'a', 'menu', '2.1.0', 0, queue.later);
      queue.runAll();
      markStep(boot.storage, 'roam', 'b', 'menu', '2.1.0', 1_000, queue.later);
      markStep(boot.storage, 'roam', 'c', 'menu', '2.1.0', 1_000, queue.later);
      boot.at(2_000);
      boot.leave();

      const unfinished = takeUnfinished(boot.storage, 'roam');
      expect(unfinished?.previous).toEqual({ step: 'a', startedAt: 0 });
      expect(new BootUnfinished(unfinished!, 3_000).message).toContain('It died in the step: a');
    });

    it('names its own step when the page stopped with no unload', () => {
      const { boot } = twoSteps();

      expect(boot.message(9_000)).toContain('It died in the step: building the crest');
    });

    it('gives a mark after a menu wait no previous step, and ignores a settle after a clear', () => {
      const boot = watched();
      const queue = tasks();
      markStep(boot.storage, 'roam', 'a', 'menu', '2.1.0', 0, queue.later);
      markWaiting(boot.storage, 'roam');
      markStep(boot.storage, 'roam', 'b', 'menu', '2.1.0', 1_000, queue.later);
      clearMark(boot.storage, 'roam');
      queue.runAll();

      expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
      markWaiting(boot.storage, 'roam');
      markStep(boot.storage, 'roam', 'c', 'menu', '2.1.0', 2_000, queue.later);
      expect(takeUnfinished(boot.storage, 'roam')?.previous).toBeUndefined();
    });

    it('leaves a newer mark alone when an older settle runs', () => {
      const boot = watched();
      const queue = tasks();
      markStep(boot.storage, 'roam', 'a', 'menu', '2.1.0', 0, queue.later);
      markStep(boot.storage, 'roam', 'b', 'menu', '2.1.0', 5, queue.later);
      queue.runAll();

      expect(takeUnfinished(boot.storage, 'roam')).toMatchObject({ step: 'b', settled: true });
    });
  });

  it('ignores a mark with an ending it does not know', () => {
    const boot = watched();
    boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.0.0', startedAt: 0, ended: 'crashed' }));

    expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
  });

  describe('after the start reached play', () => {
    function playing() {
      const boot = watched();
      markStep(boot.storage, 'roam', 'running', 'new', '2.1.0', 10_000, later);
      markPlaying(boot.storage, 'roam');
      markStep(boot.storage, 'roam', 'starting the turn worker', 'new', '2.1.0', 12_000, later);
      return boot;
    }

    it('does not count a close or reload as an unfinished start', () => {
      const boot = playing();
      boot.at(20_000);
      boot.leave();

      expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
    });

    it('does not count a hidden page as an unfinished start', () => {
      const boot = playing();
      boot.at(20_000);
      boot.hide();

      expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
    });

    it('reports a page that died with no unload as a death after the start, with no start notice', () => {
      const boot = playing();
      const unfinished = takeUnfinished(boot.storage, 'roam');
      const report = unfinishedReport(unfinished!, 40_000);

      expect(startUnfinished(unfinished)).toBe(false);
      expect(report.name).toBe('AfterBootDied');
      expect(report.message).toBe('The game of 2.1.0 died after its start finished, in the step: starting the turn worker, started from: new. The page stopped with no unload; the next start came 28 s after the step began. The page last answered 28 s before it stopped.');
    });

    it('keeps the play phase on every later step', () => {
      const boot = playing();
      markStep(boot.storage, 'roam', 'filling the ground tiles', 'new', '2.1.0', 30_000, later);

      expect(takeUnfinished(boot.storage, 'roam')).toMatchObject({ step: 'filling the ground tiles', phase: 'play' });
    });

    it('still reports a start that never reached play, with the start notice', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'building the road field', 'new', '2.1.0', 10_000, later);
      boot.at(15_000);
      boot.leave();
      const unfinished = takeUnfinished(boot.storage, 'roam');

      expect(startUnfinished(unfinished)).toBe(true);
      expect(unfinishedReport(unfinished!, 20_000).name).toBe('BootUnfinished');
    });

    it('ignores a mark with a phase it does not know', () => {
      const boot = watched();
      boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.0.0', phase: 'later' }));

      expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
    });
  });

  describe('when the page last answered and how much memory it held', () => {
    const memory = { memory: { usedMb: 1840, limitMb: 4096 }, deviceGb: 8 };

    it('says how long before the next start a page with no unload last answered', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'building the crest', 'new', '2.1.0', 10_000, later);
      beat(boot.storage, 'roam', 20_000, {});

      expect(boot.message(60_000)).toBe('The last start of 2.1.0 did not finish. It died in the step: building the crest, started from: new. The page stopped with no unload; the next start came 50 s after the step began. The page last answered 40 s before it stopped.');
    });

    it('measures a leave from the last answer to the leave', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'building the crest', 'new', '2.1.0', 10_000, later);
      beat(boot.storage, 'roam', 15_000, {});
      boot.at(27_000);
      boot.leave();

      expect(boot.message(90_000)).toContain('The page was closed or reloaded 17 s into the step. The page last answered 12 s before it stopped.');
    });

    it('names the memory the page held at its last answer, and keeps it across a new step', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'running', 'new', '2.1.0', 10_000, later);
      markPlaying(boot.storage, 'roam');
      beat(boot.storage, 'roam', 14_000, memory);
      markStep(boot.storage, 'roam', 'starting the turn worker', 'new', '2.1.0', 15_000, later);

      expect(unfinishedReport(takeUnfinished(boot.storage, 'roam')!, 45_000).message).toBe('The game of 2.1.0 died after its start finished, in the step: starting the turn worker, started from: new. The page stopped with no unload; the next start came 30 s after the step began. The page last answered 30 s before it stopped. Memory: 1840 of 4096 MB, device 8 GB.');
    });

    it('leaves out the memory the browser does not give', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'building the crest', 'new', '2.1.0', 10_000, later);
      beat(boot.storage, 'roam', 12_000, { deviceGb: 4 });

      expect(boot.message(20_000)).toMatch(/before it stopped\. Memory: device 4 GB\.$/);
    });

    it('gives a mark from an older build the same message as before', () => {
      const old = { step: 'building the HUD', request: 'new', version: '2.0.0', startedAt: 10_000, settled: true };

      expect(new BootUnfinished(old, 41_000).message).toBe('The last start of 2.0.0 did not finish. It died in the step: building the HUD, started from: new. The page stopped with no unload; the next start came 31 s after the step began.');
    });

    it('writes no beat when no start is marked', () => {
      const storage = session();
      beat(storage, 'roam', 1_000, memory);
      markWaiting(storage, 'roam');
      beat(storage, 'roam', 2_000, memory);

      expect(storage.getItem('roam.boot-mark')).toBe('"waiting"');
      expect(takeUnfinished(storage, 'roam')).toBeNull();
    });

    it('ignores a mark with a beat or memory it cannot read', () => {
      const boot = watched();
      boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.1.0', memory: { usedMb: 'lots' } }));

      expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
    });

    it('reads the memory from the browser where it gives it', () => {
      const mb = 1024 * 1024;

      expect(pageMemory({ memory: { usedJSHeapSize: 1840 * mb, jsHeapSizeLimit: 4096 * mb } }, { deviceMemory: 8 })).toEqual(memory);
      expect(pageMemory({}, {})).toEqual({});
    });
  });
});
