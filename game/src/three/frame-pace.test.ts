import { afterEach, describe, expect, it, vi } from 'vitest';
import { PERF } from '../data/perf';
import type { WebGLRenderer } from 'three';
import { AutoScale, cappedPixelRatio, FramePace, PACE_FRAMES, PACE_SLICE_MS, RenderScaler } from './frame-pace';

describe('FramePace', () => {
  it('has no numbers before the first frame', () => {
    expect(new FramePace().summary()).toEqual({ count: 0, medianMs: null, p95Ms: null, over50: 0 });
  });

  it('keeps only the newest frames once the ring wraps', () => {
    const pace = new FramePace();
    for (let i = 0; i < PACE_FRAMES; i++) pace.note(100);
    for (let i = 0; i < PACE_FRAMES; i++) pace.note(16);
    expect(pace.summary()).toEqual({ count: PACE_FRAMES, medianMs: 16, p95Ms: 16, over50: 0 });
  });

  it('reads the median, the 95th percentile and the slow frames of a known run', () => {
    const pace = new FramePace();
    for (let i = 0; i < 95; i++) pace.note(16);
    for (let i = 0; i < 5; i++) pace.note(80);
    expect(pace.summary()).toEqual({ count: 100, medianMs: 16, p95Ms: 80, over50: 5 });
  });

  describe('timeline', () => {
    it('shows a stall that the last 600 frames no longer hold', () => {
      const pace = new FramePace();
      let now = 0;
      for (let i = 0; i < 6; i++) { pace.note(300, now); now += 300; }
      for (let i = 0; i < PACE_FRAMES; i++) { pace.note(8, now); now += 8; }
      expect(pace.summary().over50).toBe(0);
      expect(pace.timeline(now)).toEqual([{ ageS: 0, frames: PACE_FRAMES + 6, slowestMs: 300, over50: 6, programsBuilt: 0, turnWaitMs: 0 }]);
    });

    it('counts program growth as builds and ignores a drop', () => {
      const pace = new FramePace();
      pace.note(8, 0, 99);
      pace.note(8, 10, 101);
      pace.note(8, 20, 90);
      expect(pace.timeline(20)[0].programsBuilt).toBe(2);
    });

    it('keeps the longest turn wait in the slice it ended in', () => {
      const pace = new FramePace();
      pace.note(8, 0);
      pace.noteTurnWait(400, 100);
      pace.noteTurnWait(900, PACE_SLICE_MS + 5);
      pace.noteTurnWait(100, PACE_SLICE_MS + 6);
      expect(pace.timeline(PACE_SLICE_MS + 6).map((slice) => [slice.ageS, slice.turnWaitMs])).toEqual([[10, 400], [0, 900]]);
    });

    it('drops slices older than the window after a long gap', () => {
      const pace = new FramePace();
      pace.note(80, 0);
      pace.note(8, 10 * 60_000);
      expect(pace.timeline(10 * 60_000)).toEqual([{ ageS: 0, frames: 1, slowestMs: 8, over50: 0, programsBuilt: 0, turnWaitMs: 0 }]);
    });

    it('reports the age of each slice, oldest first', () => {
      const pace = new FramePace();
      pace.note(8, 0);
      pace.note(8, 3 * PACE_SLICE_MS);
      expect(pace.timeline(3 * PACE_SLICE_MS + 1).map((slice) => slice.ageS)).toEqual([30, 0]);
    });
  });
});

const WINDOW = PERF.autoScale.windowMs;

function second(scale: AutoScale, at: number, frameMs: number, gpuMs: number): boolean {
  scale.decide(at);
  for (let i = 0; i < 60; i++) {
    scale.noteFrame(frameMs);
    scale.noteGpu(gpuMs);
  }
  return scale.decide(at + WINDOW);
}

describe('auto render scale', () => {
  it('keeps full scale on a 60 Hz screen while the GPU finishes well inside each frame', () => {
    const scale = new AutoScale();
    expect(second(scale, 0, 16.7, 9.6)).toBe(false);
    expect(scale.factor()).toBe(1);
  });

  it('keeps full scale on a 60 Hz screen whose frames sometimes arrive early', () => {
    const scale = new AutoScale();
    scale.decide(0);
    for (let i = 0; i < 60; i++) {
      scale.noteFrame(i % 5 === 0 ? 9 : 16.7);
      scale.noteGpu(9);
    }
    scale.decide(WINDOW);
    second(scale, WINDOW, 16.7, 9);
    expect(scale.factor()).toBe(1);
  });

  it('steps down on a 120 Hz screen for a GPU time that a 60 Hz screen holds', () => {
    const scale = new AutoScale();
    second(scale, 0, 8.3, 4);
    second(scale, WINDOW, 12, 9.6);
    expect(scale.factor()).toBe(0.85);
  });

  it('keeps stepping down while frames stay snapped at 30 fps, though the GPU time no longer fills the frame', () => {
    const scale = new AutoScale();
    second(scale, 0, 33.3, 26);
    second(scale, WINDOW, 33.3, 21);
    expect(scale.factor()).toBe(0.7);
  });

  it('steps the scale down while the GPU is busy for most of each frame, and stops at the lowest factor', () => {
    const scale = new AutoScale();
    const factors: number[] = [];
    for (let i = 0; i < 6; i++) {
      second(scale, i * WINDOW, 25, 23);
      factors.push(scale.factor());
    }
    expect(factors).toEqual([0.85, 0.7, 0.5, 0.5, 0.5, 0.5]);
  });

  it('waits out the hold before it tries a scale that was too slow, then raises it once the GPU has room', () => {
    const scale = new AutoScale();
    second(scale, 0, 12, 10);
    expect(scale.factor()).toBe(0.85);
    second(scale, WINDOW, 8.3, 2);
    expect(scale.factor()).toBe(0.85);
    second(scale, PERF.autoScale.holdMs + 2 * WINDOW, 8.3, 2);
    expect(scale.factor()).toBe(1);
  });

  it('decides nothing from a window with too few GPU samples', () => {
    const scale = new AutoScale();
    scale.decide(0);
    for (let i = 0; i < 60; i++) scale.noteFrame(30);
    expect(scale.decide(WINDOW)).toBe(false);
    expect(scale.factor()).toBe(1);
  });
});

describe('the pixel ratio cap', () => {
  it('caps a dense screen and leaves a lighter one as it is', () => {
    expect(cappedPixelRatio(3, 2)).toBe(2);
    expect(cappedPixelRatio(1.5, 2)).toBe(1.5);
    expect(cappedPixelRatio(3, Infinity)).toBe(3);
  });
});

describe('render scaler', () => {
  afterEach(() => vi.unstubAllGlobals());

  type FakeGl = ReturnType<typeof fakeGl>;

  function fakeGl(renderer: string, answers: boolean) {
    const made: object[] = [];
    const deleted: object[] = [];
    const gl = {
      made,
      deleted,
      QUERY_RESULT_AVAILABLE: 1,
      QUERY_RESULT: 2,
      RENDERER: 5,
      getExtension: (name: string) => (name === 'EXT_disjoint_timer_query_webgl2' ? { TIME_ELAPSED_EXT: 3, GPU_DISJOINT_EXT: 4 } : null),
      createQuery: () => {
        const query = {};
        made.push(query);
        return query;
      },
      beginQuery: () => {},
      endQuery: () => {},
      deleteQuery: (query: object) => deleted.push(query),
      getParameter: (name: number) => (name === 5 ? renderer : false),
      getQueryParameter: (_query: unknown, name: number) => (name === 1 ? answers : 15e6),
    };
    return gl;
  }

  function scalerOn(gl: FakeGl, log: string[]): { scaler: RenderScaler; frame: () => void } {
    const renderer = { getContext: () => gl, setPixelRatio: (ratio: number) => log.push(`ratio ${ratio}`) } as unknown as WebGLRenderer;
    let now = 0;
    vi.stubGlobal('window', { devicePixelRatio: 2 });
    vi.stubGlobal('performance', { now: () => now });
    const scaler = new RenderScaler(renderer, () => log.push('resize'), { onLost: () => {}, onRestored: () => {} });
    return {
      scaler,
      frame: () => {
        now += 8.3;
        scaler.timed(() => log.push('draw'), false);
      },
    };
  }

  it('starts no GPU timer on ANGLE D3D11, where a timer query can stay open for good', () => {
    const gl = fakeGl('ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)', true);
    const { scaler, frame } = scalerOn(gl, []);
    for (let i = 0; i < 300; i++) frame();
    expect(gl.made).toHaveLength(0);
    expect(scaler.factor()).toBe(1);
  });

  it('gives up a timer that never answers, deletes every query it made and keeps the Options scale', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gl = fakeGl('ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro)', false);
    const { scaler, frame } = scalerOn(gl, []);
    for (let i = 0; i < 600; i++) frame();
    expect(gl.made.length).toBe(PERF.autoScale.pendingQueriesLimit + 1);
    expect(gl.deleted).toEqual(gl.made);
    expect(scaler.factor()).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('resizes the canvas before a draw, never between a draw and the screen showing it', () => {
    const log: string[] = [];
    const gl = {
      QUERY_RESULT_AVAILABLE: 1,
      QUERY_RESULT: 2,
      getExtension: () => ({ TIME_ELAPSED_EXT: 3, GPU_DISJOINT_EXT: 4 }),
      createQuery: () => ({}),
      beginQuery: () => {},
      endQuery: () => {},
      deleteQuery: () => {},
      getParameter: () => false,
      getQueryParameter: (_query: unknown, name: number) => (name === 1 ? true : 15e6),
    };
    const renderer = { getContext: () => gl, setPixelRatio: (ratio: number) => log.push(`ratio ${ratio}`) } as unknown as WebGLRenderer;
    const context = { onLost: () => {}, onRestored: () => {} };
    let now = 0;
    vi.stubGlobal('window', { devicePixelRatio: 2 });
    vi.stubGlobal('performance', { now: () => now });
    const scaler = new RenderScaler(renderer, () => log.push('resize'), context);
    for (let frame = 0; frame < 200 && scaler.factor() === 1; frame++) {
      now += 8.3;
      scaler.timed(() => log.push('draw'), false);
    }
    log.length = 0;
    now += 8.3;
    scaler.timed(() => log.push('draw'), false);
    expect(scaler.factor()).toBe(0.85);
    expect(log.slice(-2)).toEqual(['resize', 'draw']);
  });
});
