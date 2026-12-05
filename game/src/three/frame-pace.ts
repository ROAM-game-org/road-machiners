import type { WebGLRenderer } from 'three';
import { PERF } from '../data/perf';
import { followRenderScale } from '../ui/camera-setting';
import { rendererOf } from './webgl';
import { sessionShape } from './memory-tier';

export const PACE_FRAMES = 600;
export const PACE_SLICE_MS = 10_000;
export const PACE_SLICES = 30;
const SLOW_FRAME_MS = 50;

export type FramePaceSummary = { count: number; medianMs: number | null; p95Ms: number | null; over50: number };

export type PaceSlice = { ageS: number; frames: number; slowestMs: number; over50: number; programsBuilt: number; turnWaitMs: number };

export class FramePace {
  private readonly gaps = new Float32Array(PACE_FRAMES);
  private next = 0;
  private noted = 0;
  private readonly frames = new Uint32Array(PACE_SLICES);
  private readonly slowest = new Float32Array(PACE_SLICES);
  private readonly slow = new Uint32Array(PACE_SLICES);
  private readonly built = new Uint32Array(PACE_SLICES);
  private readonly waits = new Float32Array(PACE_SLICES);
  private current = -1;
  private lastPrograms = -1;

  note(gapMs: number, nowMs = 0, programs = 0): void {
    this.gaps[this.next] = gapMs;
    this.next = (this.next + 1) % PACE_FRAMES;
    this.noted++;
    const at = this.advance(nowMs);
    this.frames[at]++;
    if (gapMs > this.slowest[at]) this.slowest[at] = gapMs;
    if (gapMs > SLOW_FRAME_MS) this.slow[at]++;
    if (this.lastPrograms >= 0 && programs > this.lastPrograms) this.built[at] += programs - this.lastPrograms;
    this.lastPrograms = programs;
  }

  noteTurnWait(ms: number, nowMs: number): void {
    const at = this.advance(nowMs);
    if (ms > this.waits[at]) this.waits[at] = ms;
  }

  timeline(nowMs: number): PaceSlice[] {
    if (this.current < 0) return [];
    const now = Math.floor(nowMs / PACE_SLICE_MS);
    const slices: PaceSlice[] = [];
    for (let back = PACE_SLICES - 1; back >= 0; back--) {
      const index = this.current - back;
      if (index < 0) continue;
      const at = index % PACE_SLICES;
      if (this.frames[at] === 0 && this.waits[at] === 0 && this.built[at] === 0) continue;
      const ageS = Math.round(((now - index) * PACE_SLICE_MS) / 1000);
      if (ageS >= (PACE_SLICES * PACE_SLICE_MS) / 1000) continue;
      slices.push({
        ageS,
        frames: this.frames[at],
        slowestMs: Math.round(this.slowest[at]),
        over50: this.slow[at],
        programsBuilt: this.built[at],
        turnWaitMs: Math.round(this.waits[at]),
      });
    }
    return slices;
  }

  summary(): FramePaceSummary {
    const count = Math.min(this.noted, PACE_FRAMES);
    if (count === 0) return { count: 0, medianMs: null, p95Ms: null, over50: 0 };
    const sorted = this.gaps.slice(0, count).sort();
    let over50 = 0;
    for (const gap of sorted) if (gap > SLOW_FRAME_MS) over50++;
    return { count, medianMs: percentile(sorted, 0.5), p95Ms: percentile(sorted, 0.95), over50 };
  }

  private advance(nowMs: number): number {
    const index = Math.floor(nowMs / PACE_SLICE_MS);
    if (this.current < 0) {
      this.current = index;
      this.clear(index % PACE_SLICES);
    } else if (index > this.current) {
      const skipped = Math.min(index - this.current, PACE_SLICES);
      for (let step = 1; step <= skipped; step++) this.clear((this.current + step) % PACE_SLICES);
      this.current = index;
    }
    return this.current % PACE_SLICES;
  }

  private clear(at: number): void {
    this.frames[at] = 0;
    this.slowest[at] = 0;
    this.slow[at] = 0;
    this.built[at] = 0;
    this.waits[at] = 0;
  }
}

function percentile(sorted: Float32Array, share: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

type TimerExtension = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

export class GpuTimer {
  private readonly ext: TimerExtension | null;

  constructor(private readonly gl: WebGL2RenderingContext, enabled: boolean) {
    this.ext = enabled ? (gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null) : null;
  }

  get available(): boolean {
    return this.ext !== null;
  }

  begin(): WebGLQuery | null {
    if (this.ext === null) return null;
    const query = this.gl.createQuery();
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
    return query;
  }

  end(): void {
    if (this.ext !== null) this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
  }

  ready(query: WebGLQuery): boolean {
    return this.gl.getQueryParameter(query, this.gl.QUERY_RESULT_AVAILABLE) === true;
  }

  disjoint(): boolean {
    if (this.ext === null) throw new Error('The GPU timer is not available');
    return this.gl.getParameter(this.ext.GPU_DISJOINT_EXT) === true;
  }

  drop(query: WebGLQuery): void {
    this.gl.deleteQuery(query);
  }

  read(query: WebGLQuery): number {
    if (this.ext === null) throw new Error('The GPU timer is not available');
    if (this.disjoint()) throw new Error('The GPU timer reported a disjoint, so its results are void. Run the bench again');
    return this.elapsed(query);
  }

  elapsed(query: WebGLQuery): number {
    const ms = Number(this.gl.getQueryParameter(query, this.gl.QUERY_RESULT)) / 1e6;
    this.gl.deleteQuery(query);
    return ms;
  }
}

type Tune = typeof PERF.autoScale;

export function timerAnswers(renderer: string): boolean {
  return !/D3D11|Direct3D11/.test(renderer);
}

function quantile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

export class AutoScale {
  private level = 0;
  private frames: number[] = [];
  private gpu: number[] = [];
  private windowStart: number | null = null;
  private refreshMs = Number.POSITIVE_INFINITY;
  private readonly blockedUntil = new Map<number, number>();

  constructor(private readonly tune: Tune = PERF.autoScale) {}

  factor(): number {
    return this.tune.factors[this.level];
  }

  noteFrame(ms: number): void {
    this.frames.push(ms);
  }

  noteGpu(ms: number): void {
    this.gpu.push(ms);
  }

  decide(now: number): boolean {
    this.windowStart ??= now;
    if (now - this.windowStart < this.tune.windowMs) return false;
    const enough = this.frames.length >= this.tune.minFrames && this.gpu.length >= this.tune.minFrames;
    const next = enough ? this.chosen(now) : this.level;
    this.frames = [];
    this.gpu = [];
    this.windowStart = now;
    if (next === this.level) return false;
    this.level = next;
    return true;
  }

  stop(): boolean {
    this.frames = [];
    this.gpu = [];
    if (this.level === 0) return false;
    this.level = 0;
    return true;
  }

  private chosen(now: number): number {
    this.refreshMs = Math.min(this.refreshMs, quantile(this.frames, 0.5));
    const budget = Math.min(this.refreshMs, this.tune.slowestFrameMs);
    const gpu = quantile(this.gpu, 0.5);
    if (gpu > budget * this.tune.gpuBoundShare) return this.lowered(now);
    return this.raised(now, gpu, budget);
  }

  private lowered(now: number): number {
    if (this.level === this.tune.factors.length - 1) return this.level;
    this.blockedUntil.set(this.level, now + this.tune.holdMs);
    return this.level + 1;
  }

  private raised(now: number, gpu: number, budget: number): number {
    if (this.level === 0 || now < (this.blockedUntil.get(this.level - 1) ?? 0)) return this.level;
    const growth = (this.tune.factors[this.level - 1] / this.tune.factors[this.level]) ** 2;
    return gpu * growth < budget * this.tune.raiseRoomShare ? this.level - 1 : this.level;
  }
}

export function cappedPixelRatio(deviceRatio: number, cap: number): number {
  return Math.min(deviceRatio, cap);
}

export class RenderScaler {
  private readonly auto = new AutoScale();
  private readonly gl: WebGL2RenderingContext;
  private readonly rescale: () => void;
  private readonly refit: () => void;
  private clock: GpuTimer | null;
  private queries: WebGLQuery[] = [];
  private lastDraw: number | null = null;
  private held = false;
  private timerGaveUp = false;
  private rescaleDue = false;
  private refitDue = false;

  constructor(renderer: WebGLRenderer, refit: () => void, context: { onLost(fn: () => void): void; onRestored(fn: () => void): void }) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.refit = refit;
    this.rescale = followRenderScale(renderer, () => cappedPixelRatio(window.devicePixelRatio, sessionShape().pixelRatioCap) * this.auto.factor(), refit);
    this.clock = new GpuTimer(this.gl, timerAnswers(rendererOf(this.gl)));
    context.onLost(() => this.forgetClock());
    context.onRestored(() => {
      if (!this.held && !this.timerGaveUp) this.clock = new GpuTimer(this.gl, timerAnswers(rendererOf(this.gl)));
    });
  }

  private giveUpTimer(): void {
    console.warn(`The GPU timer left ${this.queries.length} frames unanswered on ${rendererOf(this.gl)}, so the render scale stays at the Options scale`);
    for (const query of this.queries) this.gl.deleteQuery(query);
    this.forgetClock();
    this.timerGaveUp = true;
    if (this.auto.stop()) this.rescaleDue = true;
  }

  private forgetClock(): void {
    this.clock = null;
    this.queries = [];
  }

  factor(): number {
    return this.auto.factor();
  }

  refitOn(view: HTMLElement): void {
    window.addEventListener('resize', () => (this.refitDue = true));
    new ResizeObserver(() => (this.refitDue = true)).observe(view);
  }

  hold(): void {
    this.held = true;
    for (const query of this.queries) this.gl.deleteQuery(query);
    this.forgetClock();
  }

  timed(draw: (held: boolean) => void, held: boolean): void {
    if (this.rescaleDue) this.rescale();
    else if (this.refitDue) this.refit();
    this.rescaleDue = false;
    this.refitDue = false;
    const clock = this.clock;
    const query = clock?.begin() ?? null;
    draw(held);
    if (query) {
      clock!.end();
      this.queries.push(query);
    }
    this.read();
    this.noteFrame(performance.now(), held);
  }

  private noteFrame(now: number, held: boolean): void {
    const last = this.lastDraw;
    this.lastDraw = now;
    if (!this.clock?.available || held || last === null) return;
    this.auto.noteFrame(now - last);
    if (this.auto.decide(now)) this.rescaleDue = true;
  }

  private read(): void {
    const clock = this.clock;
    if (!clock?.available) return;
    if (this.queries.length > PERF.autoScale.pendingQueriesLimit) this.giveUpTimer();
    else this.collect(clock);
  }

  private collect(clock: GpuTimer): void {
    while (this.queries.length > 0 && clock.ready(this.queries[0])) {
      const query = this.queries.shift()!;
      if (clock.disjoint()) clock.drop(query);
      else this.auto.noteGpu(clock.elapsed(query));
    }
  }
}
