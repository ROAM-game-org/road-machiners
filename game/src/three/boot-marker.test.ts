import { describe, expect, it } from 'vitest';
import { FrameGaps } from '../session-budget';
import { beat, clearMark, deathKindOf, markMemory, markPlaying, markStep, markWaiting, pageMemory, PageDied, SlowStart, slowStartOf, StartLeft, startUnfinished, takeUnfinished, watchBootFrames, type UnfinishedBoot, unfinishedReport, wasDiscarded, watchBootEnd } from './boot-marker';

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

    expect(takeUnfinished(storage, 'roam')).toEqual({ step: 'building the ground', request: 'new', version: '2.1.0', startedAt: 5_000, beatAt: 5_000, gapMs: 0, settled: false });
    expect(takeUnfinished(storage, 'roam')).toBeNull();
  });

  it('hands back the shape the page ran in and its declared peak', () => {
    const storage = session();
    markStep(storage, 'roam', 'building the ground', 'new', '2.1.0', 5_000, later, undefined, undefined, { shape: 'lean', declaredMb: 780 });

    expect(takeUnfinished(storage, 'roam')).toMatchObject({ step: 'building the ground', shape: 'lean', declaredMb: 780 });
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
    const error = new PageDied({ step: 'building the ground', request: 'new', version: '2.1.0' }, 0);

    expect(error.message).toBe('The page of 2.1.0 died in boot/new/building-the-ground with no unload.');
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
    const message = (now: number) => unfinishedReport(takeUnfinished(storage, 'roam')!, now, false).message;
    return { storage, leave: () => window.fire('pagehide'), hide, show, at, message };
  }

  it('says the page was closed or reloaded, and how long into the step', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the first cells', 'new', '2.1.0', 10_000, later);
    boot.at(16_400);
    boot.hide();
    boot.leave();

    expect(boot.message(90_000)).toBe('The start of 2.1.0 was left in boot/new/building-the-first-cells. It ended with page-hide 6 s into the step and never finished. The page last answered 6 s before it stopped. The longest gap between two answers was 0 s.');
  });

  it('says the page stopped with no unload when nothing fired', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the HUD', 'new', '2.1.0', 10_000, later);

    expect(boot.message(41_000)).toContain('The page of 2.1.0 died in boot/new/building-the-HUD with no unload. The next start came 31 s after the step began.');
  });

  it('says the page was hidden when it went hidden and never unloaded', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the HUD', 'new', '2.1.0', 10_000, later);
    boot.at(12_000);
    boot.hide();

    expect(boot.message(60_000)).toContain('It ended with tab-hidden 2 s into the step and never finished.');
  });

  it('forgets a hide when the page came back before it stopped', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the HUD', 'new', '2.1.0', 10_000, later);
    boot.at(12_000);
    boot.hide();
    boot.show();

    expect(boot.message(20_000)).toContain('with no unload. The next start came 10 s after the step began.');
  });

  it('starts a new step with no ending', () => {
    const boot = watched();
    markStep(boot.storage, 'roam', 'building the HUD', 'new', '2.1.0', 10_000, later);
    boot.hide();
    markStep(boot.storage, 'roam', 'running', 'new', '2.1.0', 11_000, later);

    expect(takeUnfinished(boot.storage, 'roam')).toEqual({ step: 'running', request: 'new', version: '2.1.0', startedAt: 11_000, beatAt: 11_000, gapMs: 1_000, settled: false });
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

    expect(boot.message(1_000)).toBe('The page of 2.0.0 died in boot/new/starting-the-game with no unload.');
  });

  it('ignores a mark with a previous step or settled flag it cannot read', () => {
    const boot = watched();
    boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.0.0', previous: { step: 3 } }));
    expect(takeUnfinished(boot.storage, 'roam')).toBeNull();

    boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.0.0', settled: 'yes' }));
    expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
  });

  describe('a leave queued while a step held the page', () => {
    const lateSentence = 'The page took the leave only after the next step, boot/menu/building-the-crest, was marked.';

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

      expect(boot.message(90_000)).toBe(`The start of 2.1.0 was left in boot/menu/shaping-the-land. It ended with page-hide 3 s into the step and never finished. ${lateSentence} The page last answered 0 s before it stopped. The longest gap between two answers was 3 s.`);
    });

    it('files a hide the same way', () => {
      const { boot } = twoSteps();
      boot.hide();

      expect(boot.message(90_000)).toContain('was left in boot/menu/shaping-the-land.');
    });

    it('files a leave after the settle task under the newest step', () => {
      const { boot, queue } = twoSteps();
      queue.runAll();
      boot.at(3_000);
      boot.leave();

      expect(boot.message(90_000)).toBe('The start of 2.1.0 was left in boot/menu/building-the-crest. It ended with page-hide 0 s into the step and never finished. The page last answered 0 s before it stopped. The longest gap between two answers was 3 s.');
    });

    it('keeps the blame through a hide and a return', () => {
      const { boot } = twoSteps();
      boot.hide();
      boot.show();
      boot.leave();

      expect(boot.message(90_000)).toContain('was left in boot/menu/shaping-the-land.');
    });

    it('keeps the blame when the settle task runs after the page was hidden', () => {
      const { boot, queue } = twoSteps();
      boot.hide();
      queue.runAll();

      expect(boot.message(90_000)).toContain('was left in boot/menu/shaping-the-land.');
    });

    it('files a later leave under the newest step once the settle task ran in between', () => {
      const { boot, queue } = twoSteps();
      boot.hide();
      queue.runAll();
      boot.show();
      boot.at(3_500);
      boot.leave();

      expect(boot.message(90_000)).toContain('was left in boot/menu/building-the-crest.');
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
      expect(new StartLeft(unfinished!, 3_000).message).toContain('was left in boot/menu/a.');
    });

    it('names its own step when the page stopped with no unload', () => {
      const { boot } = twoSteps();

      expect(boot.message(9_000)).toContain('died in boot/menu/building-the-crest with no unload.');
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
      const report = unfinishedReport(unfinished!, 40_000, false);

      expect(startUnfinished(unfinished)).toBeNull();
      expect(report.name).toBe('PageDied');
      expect(report.message).toBe('The page of 2.1.0 died in play/new/starting-the-turn-worker with no unload. The next start came 28 s after the step began. The page last answered 28 s before it stopped. The longest gap between two answers was 2 s.');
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

      expect(startUnfinished(unfinished)).toBe("left");
      expect(unfinishedReport(unfinished!, 20_000, false).name).toBe('StartLeft');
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

      expect(boot.message(60_000)).toBe('The page of 2.1.0 died in boot/new/building-the-crest with no unload. The next start came 50 s after the step began. The page last answered 40 s before it stopped. The longest gap between two answers was 10 s.');
    });

    it('measures a leave from the last answer to the leave', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'building the crest', 'new', '2.1.0', 10_000, later);
      beat(boot.storage, 'roam', 15_000, {});
      boot.at(27_000);
      boot.leave();

      expect(boot.message(90_000)).toContain('It ended with page-hide 17 s into the step and never finished. The page last answered 12 s before it stopped.');
    });

    it('names the memory the page held at its last answer, and keeps it across a new step', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'running', 'new', '2.1.0', 10_000, later);
      markPlaying(boot.storage, 'roam');
      beat(boot.storage, 'roam', 14_000, memory);
      markStep(boot.storage, 'roam', 'starting the turn worker', 'new', '2.1.0', 15_000, later);

      expect(unfinishedReport(takeUnfinished(boot.storage, 'roam')!, 45_000, false).message).toBe('The page of 2.1.0 died in play/new/starting-the-turn-worker with no unload. The next start came 30 s after the step began. The page last answered 30 s before it stopped. The longest gap between two answers was 4 s. Memory: 1840 of 4096 MB, device 8 GB.');
    });

    it('leaves out the memory the browser does not give', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'building the crest', 'new', '2.1.0', 10_000, later);
      beat(boot.storage, 'roam', 12_000, { deviceGb: 4 });

      expect(boot.message(20_000)).toMatch(/two answers was 2 s\. Memory: device 4 GB\.$/);
    });

    it('gives a mark from an older build the same message as before', () => {
      const old = { step: 'building the HUD', request: 'new', version: '2.0.0', startedAt: 10_000, settled: true };

      expect(new PageDied(old, 41_000).message).toBe('The page of 2.0.0 died in boot/new/building-the-HUD with no unload. The next start came 31 s after the step began.');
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

    it('says what the game held by category, before the heap, and keeps it across a new step', () => {
      const boot = watched();
      const held = { gpuMb: 600, arraysMb: 200, soundMb: 150, workerMb: 210, peakMb: 1300 };
      markStep(boot.storage, 'roam', 'running', 'new', '2.1.0', 10_000, later);
      beat(boot.storage, 'roam', 14_000, { ...memory, held });
      markStep(boot.storage, 'roam', 'starting the turn worker', 'new', '2.1.0', 15_000, later);

      expect(boot.message(45_000)).toMatch(/4 s\. Held: 600 MB on the GPU, 200 MB in arrays, 150 MB of sound, 210 MB in the worker, peak 1300 MB\. Memory: 1840 of 4096 MB, device 8 GB\.$/);
    });

    it('takes a fresh reading of what the game held with each new step', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'baking the ground', 'new', '2.1.0', 10_000, later, { gpuMb: 1, arraysMb: 2, soundMb: 3, workerMb: 4, peakMb: 10 });

      expect(boot.message(20_000)).toMatch(/Held: 1 MB on the GPU, 2 MB in arrays, 3 MB of sound, 4 MB in the worker, peak 10 MB\.$/);
    });

    it('ignores a mark whose held reading it cannot read', () => {
      const boot = watched();
      boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.1.0', held: { gpuMb: 'lots' } }));

      expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
    });

    it('reads what the game held from the ledger, with its peak total', () => {
      const ledger = { snapshot: () => ({ gpuMb: 5, arraysMb: 6, soundMb: 7, workerMb: 8, totalMb: 26 }), peak: () => ({ gpuMb: 9, arraysMb: 9, soundMb: 9, workerMb: 9, totalMb: 36 }) };

      expect(pageMemory({}, {}, ledger)).toEqual({ held: { gpuMb: 5, arraysMb: 6, soundMb: 7, workerMb: 8, peakMb: 36 } });
    });

    it('names each owner over its share after what the game held, leaving out steps out of order', () => {
      const ledger = { snapshot: () => ({ gpuMb: 1, arraysMb: 2, soundMb: 3, workerMb: 4, totalMb: 10 }), peak: () => ({ gpuMb: 1, arraysMb: 2, soundMb: 3, workerMb: 4, totalMb: 10 }) };
      const budget = { overruns: () => [{ kind: 'over', owner: 'ground.tiles.copy', mb: 54.4, shareMb: 40.1 }, { kind: 'undeclared', owner: 'ground.mystery', mb: 3 }, { kind: 'order', owner: 'building the renderer', mb: 0 }] };
      const boot = watched();

      markStep(boot.storage, 'roam', 'uploading', 'new', '2.1.0', 10_000, later, markMemory(ledger, budget));

      expect(boot.message(20_000)).toMatch(/peak 10 MB\. Over: ground\.tiles\.copy 54 of 40 MB, ground\.mystery 3 MB\.$/);
    });

    it('ignores a mark whose over list it cannot read', () => {
      const boot = watched();
      boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.1.0', held: { gpuMb: 1, arraysMb: 2, soundMb: 3, workerMb: 4, peakMb: 10, over: [{ owner: 7 }] } }));

      expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
    });

    it('reads the memory from the browser where it gives it', () => {
      const mb = 1024 * 1024;

      expect(pageMemory({ memory: { usedJSHeapSize: 1840 * mb, jsHeapSizeLimit: 4096 * mb } }, { deviceMemory: 8 })).toEqual(memory);
      expect(pageMemory({}, {})).toEqual({});
    });
  });

  describe('one kind per death', () => {
    const serviceMask = (message: string) => message
      .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, 'URL')
      .replace(/\S*[A-Za-z]\S*?[_./-]\S*[A-Za-z0-9]/g, 'NAME')
      .replace(/-?\d+(\.\d+)?/g, 'N');

    function died(step: string, request: string, version: string, playing: boolean, startedAt: number) {
      const boot = watched();
      markStep(boot.storage, 'roam', 'running', request, version, startedAt - 2_000, later);
      if (playing) markPlaying(boot.storage, 'roam');
      markStep(boot.storage, 'roam', step, request, version, startedAt, later);
      beat(boot.storage, 'roam', startedAt + 5_000, { memory: { usedMb: 900 + startedAt / 100, limitMb: 4096 }, deviceGb: 8 });
      return unfinishedReport(takeUnfinished(boot.storage, 'roam')!, startedAt + 33_000, false);
    }

    function left(step: string, startedAt: number) {
      const boot = watched();
      markStep(boot.storage, 'roam', step, 'new', '2.1.0', startedAt, later);
      boot.at(startedAt + 4_000);
      boot.leave();
      return unfinishedReport(takeUnfinished(boot.storage, 'roam')!, startedAt + 60_000, false);
    }

    it('gives a death in any step, phase or request one name and one masked message', () => {
      const a = died('building the road field', 'new', '2.1.0', false, 10_000);
      const b = died('building the tiles', 'slot', '2.1.3', true, 70_000);

      expect(a.name).toBe('PageDied');
      expect(b.name).toBe('PageDied');
      expect(a.message).not.toBe(b.message);
      expect(serviceMask(a.message)).toBe(serviceMask(b.message));
    });

    it('gives a leave in any step one name and one masked message', () => {
      const a = left('building the road field', 10_000);
      const b = left('painting the minimap', 50_000);

      expect(a.name).toBe('StartLeft');
      expect(serviceMask(a.message)).toBe(serviceMask(b.message));
    });

    it('keeps a slow start someone left apart from a death', () => {
      const a = left('building the tiles', 10_000);
      const b = died('building the tiles', 'new', '2.1.0', false, 10_000);

      expect(a.name).not.toBe(b.name);
      expect(serviceMask(a.message)).not.toBe(serviceMask(b.message));
    });

    it('names a page the browser discarded, whatever ended it', () => {
      const leaving: UnfinishedBoot = { step: 'building the tiles', request: 'new', version: '2.1.0', startedAt: 0, ended: 'hidden', endedAt: 3_000 };
      const report = unfinishedReport(leaving, 40_000, true);

      expect(report.name).toBe('PageDiscarded');
      expect(report.message).toBe('The browser discarded the page of 2.1.0 in boot/new/building-the-tiles. The next start came 40 s after the step began.');
    });

    it('sorts every mark into one of three kinds', () => {
      const mark: UnfinishedBoot = { step: 'running', request: 'new', version: '2.1.0' };

      expect(deathKindOf(mark, false)).toBe('died');
      expect(deathKindOf({ ...mark, ended: 'left' }, false)).toBe('left');
      expect(deathKindOf({ ...mark, ended: 'hidden' }, false)).toBe('left');
      expect(deathKindOf({ ...mark, ended: 'left' }, true)).toBe('discarded');
    });

    it('never names memory or a hang as the cause of a death', () => {
      const message = died('building the tiles', 'new', '2.1.0', false, 10_000).message.split(' Memory:')[0];

      expect(message).not.toMatch(/memory|hang|hung|froze|killed|crash/i);
    });

    it('reads the discard flag only where the browser sets it true', () => {
      expect(wasDiscarded({ wasDiscarded: true })).toBe(true);
      expect(wasDiscarded({ wasDiscarded: false })).toBe(false);
      expect(wasDiscarded({})).toBe(false);
    });
  });

  describe('the longest gap between two answers', () => {
    it('keeps the longest gap across beats and steps', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'building the tiles', 'new', '2.1.0', 0, later);
      beat(boot.storage, 'roam', 5_000, {});
      beat(boot.storage, 'roam', 17_000, {});
      markStep(boot.storage, 'roam', 'building the road field', 'new', '2.1.0', 19_000, later);
      beat(boot.storage, 'roam', 24_000, {});

      expect(boot.message(60_000)).toContain('The longest gap between two answers was 12 s.');
    });

    it('takes the longest gap between two frames once frames have run', () => {
      const boot = watched();
      markStep(boot.storage, 'roam', 'building the tiles', 'new', '2.1.0', 0, later, undefined, 1_400);
      beat(boot.storage, 'roam', 17_000, {}, 6_200);

      expect(boot.message(60_000)).toContain('The longest gap between two answers was 6 s.');
    });

    it('ignores a mark with a gap it cannot read', () => {
      const boot = watched();
      boot.storage.setItem('roam.boot-mark', JSON.stringify({ step: 'running', request: 'new', version: '2.1.0', gapMs: 'long' }));

      expect(takeUnfinished(boot.storage, 'roam')).toBeNull();
    });
  });
});

describe('a slow start', () => {
  const boot = { request: 'new', version: '2.1.0' };

  it('names the step, the slowest piece and what the page held', () => {
    const held = { gpuMb: 300, arraysMb: 200, soundMb: 100, workerMb: 150, peakMb: 760 };
    const report = new SlowStart({ ms: 6_240, step: 'building the road field', piece: 'building the ground tiles' }, { ...boot, held });

    expect(report.name).toBe('SlowStart');
    expect(report.message).toBe('The start of 2.1.0 froze the page for 6.2 s in boot/new/building-the-road-field. The slowest piece in it was building the ground tiles. Held: 300 MB on the GPU, 200 MB in arrays, 100 MB of sound, 150 MB in the worker, peak 760 MB.');
  });

  it('files only a gap over the main-thread limit', () => {
    expect(slowStartOf({ ms: 4_500, step: 'baking the ground' }, 4_500, boot)).toBeNull();
    expect(slowStartOf(null, 4_500, boot)).toBeNull();
    expect(slowStartOf({ ms: 6_000, step: 'baking the ground', piece: 'baking the ground' }, 4_500, boot)?.message).toBe('The start of 2.1.0 froze the page for 6.0 s in boot/new/baking-the-ground.');
  });

  it('is never one of the death kinds', () => {
    const report = slowStartOf({ ms: 6_000, step: 'baking the ground' }, 4_500, boot);

    expect(report).not.toBeInstanceOf(PageDied);
    expect(report).not.toBeInstanceOf(StartLeft);
  });
});

function host() {
  let next: ((now: number) => void) | null = null;
  let hidden: (() => void) | null = null;
  let visible = true;
  return {
    host: {
      requestAnimationFrame: (run: (now: number) => void) => void (next = run),
      visible: () => visible,
      onHidden: (run: () => void) => void (hidden = run),
    },
    paint: (now: number) => {
      const run = next;
      next = null;
      run?.(now);
    },
    hide: () => {
      visible = false;
      hidden?.();
    },
    show: () => void (visible = true),
    waiting: () => next !== null,
  };
}

describe('the boot frames', () => {
  it('measures each gap between painted frames under the step it began in', () => {
    const gaps = new FrameGaps();
    const page = host();
    let step = 'loading the map';
    watchBootFrames(gaps, () => step, page.host, () => 0);

    page.paint(0);
    step = 'baking the ground';
    page.paint(16);
    page.paint(5_016);

    expect(gaps.longest()).toEqual({ ms: 5_000, step: 'baking the ground' });
  });

  it('leaves the time the tab was hidden out of every gap', () => {
    const gaps = new FrameGaps();
    const page = host();
    watchBootFrames(gaps, () => 'baking the ground', page.host, () => 0);

    page.paint(0);
    page.hide();
    page.show();
    page.paint(60_000);
    page.paint(60_016);

    expect(gaps.longest()).toEqual({ ms: 16, step: 'baking the ground' });
  });

  it('asks for no frame once stopped', () => {
    const page = host();
    const frames = watchBootFrames(new FrameGaps(), () => 'running', page.host, () => 0);

    frames.stop();
    page.paint(0);

    expect(page.waiting()).toBe(false);
  });

  it('times a piece with no name under the current step', () => {
    const gaps = new FrameGaps();
    const page = host();
    const frames = watchBootFrames(gaps, () => 'building the renderer', page.host, () => 0);

    page.paint(0);
    frames.timer.took('', 5_000);
    page.paint(5_100);

    expect(gaps.longest()).toEqual({ ms: 5_100, step: 'building the renderer', piece: 'building the renderer' });
  });
});

describe('how a start is classed for the start menu', () => {
  const base = { step: 'running', request: 'new', version: '2.0.0' };

  it('reads a mark with no ending as killed', () => {
    expect(startUnfinished(base)).toBe('killed');
  });

  it('keeps the ending the page recorded', () => {
    expect(startUnfinished({ ...base, ended: 'left' })).toBe('left');
    expect(startUnfinished({ ...base, ended: 'hidden' })).toBe('hidden');
  });

  it('keeps the ending when the report blames the previous step', () => {
    const unsettled = { ...base, ended: 'hidden' as const, endedUnsettled: true, previous: { step: 'loading the map' } };
    expect(startUnfinished(unsettled)).toBe('hidden');
  });
});
