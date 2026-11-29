import type { Vec } from "../sim/vec";

export type SurfaceRun = { points: readonly Vec[]; half: number; from?: number };

export type SurfacePoint = { union: number; second: number; owner: number; along: number; across: number };

export const SURFACE_CELL = 8;

type Best = { edge: number; segment: number };

export class RoadSurface {
  private readonly ax: Float64Array;
  private readonly ay: Float64Array;
  private readonly dx: Float64Array;
  private readonly dy: Float64Array;
  private readonly length: Float64Array;
  private readonly start: Float64Array;
  private readonly run: Int32Array;
  private readonly first: Uint8Array;
  private readonly last: Uint8Array;
  private readonly halves: Float64Array;
  private readonly runFirst: Int32Array;
  private readonly runLast: Int32Array;
  private readonly maxHalf: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly cells: Int32Array[];
  private readonly seen: Uint32Array;
  private readonly runStamp: Uint32Array;
  private readonly runBest: Best[];
  private stamp = 0;

  constructor(readonly runs: readonly SurfaceRun[], private readonly cell: number = SURFACE_CELL) {
    const count = runs.reduce((sum, run) => sum + Math.max(run.points.length - 1, 0), 0);
    for (const run of runs) if (run.points.length < 2 || !(run.half > 0)) throw new Error("A road run needs two points and a half width above 0");
    this.ax = new Float64Array(count);
    this.ay = new Float64Array(count);
    this.dx = new Float64Array(count);
    this.dy = new Float64Array(count);
    this.length = new Float64Array(count);
    this.start = new Float64Array(count);
    this.run = new Int32Array(count);
    this.first = new Uint8Array(count);
    this.last = new Uint8Array(count);
    this.halves = Float64Array.from(runs, (run) => run.half);
    this.runFirst = new Int32Array(runs.length);
    this.runLast = new Int32Array(runs.length);
    this.maxHalf = Math.max(...this.halves);
    this.runStamp = new Uint32Array(runs.length);
    this.runBest = runs.map(() => ({ edge: Infinity, segment: -1 }));
    this.seen = new Uint32Array(count);
    const bounds = this.fill(runs);
    this.minX = bounds.minX;
    this.minY = bounds.minY;
    this.cols = Math.floor((bounds.maxX - bounds.minX) / cell) + 1;
    this.rows = Math.floor((bounds.maxY - bounds.minY) / cell) + 1;
    this.cells = this.bucket(count);
  }

  private fill(runs: readonly SurfaceRun[]) {
    let s = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    runs.forEach((run, r) => {
      let along = run.from ?? 0;
      for (let i = 1; i < run.points.length; i++, s++) {
        const a = run.points[i - 1];
        const b = run.points[i];
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        this.ax[s] = a.x;
        this.ay[s] = a.y;
        this.length[s] = length;
        this.dx[s] = length === 0 ? 1 : (b.x - a.x) / length;
        this.dy[s] = length === 0 ? 0 : (b.y - a.y) / length;
        this.start[s] = along;
        this.run[s] = r;
        if (i === 1) this.runFirst[r] = s;
        this.runLast[r] = s;
        this.first[s] = i === 1 ? 1 : 0;
        this.last[s] = i === run.points.length - 1 ? 1 : 0;
        along += length;
        minX = Math.min(minX, a.x, b.x);
        minY = Math.min(minY, a.y, b.y);
        maxX = Math.max(maxX, a.x, b.x);
        maxY = Math.max(maxY, a.y, b.y);
      }
    });
    return { minX, minY, maxX, maxY };
  }

  private bucket(count: number): Int32Array[] {
    const lists: number[][] = Array.from({ length: this.cols * this.rows }, () => []);
    for (let s = 0; s < count; s++) {
      const bx = this.ax[s] + this.dx[s] * this.length[s];
      const by = this.ay[s] + this.dy[s] * this.length[s];
      const c0 = Math.floor((Math.min(this.ax[s], bx) - this.minX) / this.cell);
      const c1 = Math.floor((Math.max(this.ax[s], bx) - this.minX) / this.cell);
      const r0 = Math.floor((Math.min(this.ay[s], by) - this.minY) / this.cell);
      const r1 = Math.floor((Math.max(this.ay[s], by) - this.minY) / this.cell);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) lists[r * this.cols + c].push(s);
    }
    return lists.map((list) => Int32Array.from(list));
  }

  mayTouch(x0: number, y0: number, x1: number, y1: number, reach: number): boolean {
    const span = reach + this.maxHalf;
    const c0 = Math.max(0, Math.floor((x0 - span - this.minX) / this.cell));
    const c1 = Math.min(this.cols - 1, Math.floor((x1 + span - this.minX) / this.cell));
    const r0 = Math.max(0, Math.floor((y0 - span - this.minY) / this.cell));
    const r1 = Math.min(this.rows - 1, Math.floor((y1 + span - this.minY) / this.cell));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (this.cells[r * this.cols + c].length > 0) return true;
    return false;
  }

  at(x: number, y: number, reach: number): SurfacePoint | null {
    return this.atAmong(this.near(x, y, x, y, reach), x, y, reach);
  }

  near(x0: number, y0: number, x1: number, y1: number, reach: number): Int32Array {
    const stamp = this.nextStamp();
    const c0 = Math.max(0, Math.floor((x0 - reach - this.maxHalf - this.minX) / this.cell));
    const c1 = Math.min(this.cols - 1, Math.floor((x1 + reach + this.maxHalf - this.minX) / this.cell));
    const r0 = Math.max(0, Math.floor((y0 - reach - this.maxHalf - this.minY) / this.cell));
    const r1 = Math.min(this.rows - 1, Math.floor((y1 + reach + this.maxHalf - this.minY) / this.cell));
    const found: number[] = [];
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        const list = this.cells[r * this.cols + c];
        for (let k = 0; k < list.length; k++) {
          const s = list[k];
          if (this.seen[s] === stamp) continue;
          this.seen[s] = stamp;
          if (this.boxGap(s, x0, y0, x1, y1) < reach + this.halves[this.run[s]]) found.push(s);
        }
      }
    return Int32Array.from(found);
  }

  private boxGap(s: number, x0: number, y0: number, x1: number, y1: number): number {
    const bx = this.ax[s] + this.dx[s] * this.length[s];
    const by = this.ay[s] + this.dy[s] * this.length[s];
    const gx = Math.max(Math.min(this.ax[s], bx) - x1, x0 - Math.max(this.ax[s], bx), 0);
    const gy = Math.max(Math.min(this.ay[s], by) - y1, y0 - Math.max(this.ay[s], by), 0);
    return Math.hypot(gx, gy);
  }

  atAmong(segments: Int32Array, x: number, y: number, reach: number): SurfacePoint | null {
    if (segments.length === 0) return null;
    const stamp = this.nextStamp();
    const touched: number[] = [];
    for (let k = 0; k < segments.length; k++) this.note(segments[k], this.segmentEdge(segments[k], x, y), stamp, touched);
    for (const run of touched) this.runBest[run].edge = this.capped(run, x, y);
    let owner = touched[0];
    let second = Infinity;
    for (let i = 1; i < touched.length; i++) {
      const run = touched[i];
      if (this.beats(run, owner)) {
        second = Math.min(second, this.runBest[owner].edge);
        owner = run;
      } else second = Math.min(second, this.runBest[run].edge);
    }
    const union = this.runBest[owner].edge;
    if (union >= reach) return null;
    const frame = this.frameOf(this.runBest[owner].segment, x, y);
    return { union, second: second >= reach ? Infinity : second, owner, along: frame.along, across: frame.across };
  }

  private nextStamp(): number {
    if (this.stamp === 0xffffffff) {
      this.seen.fill(0);
      this.runStamp.fill(0);
      this.stamp = 0;
    }
    return ++this.stamp;
  }

  private note(s: number, edge: number, stamp: number, touched: number[]): void {
    const run = this.run[s];
    if (this.runStamp[run] !== stamp) {
      this.runStamp[run] = stamp;
      this.runBest[run].edge = edge;
      this.runBest[run].segment = s;
      touched.push(run);
    } else if (edge < this.runBest[run].edge - TIE || (edge <= this.runBest[run].edge + TIE && s < this.runBest[run].segment)) {
      this.runBest[run].edge = edge;
      this.runBest[run].segment = s;
    }
  }

  private segmentEdge(s: number, x: number, y: number): number {
    const rx = x - this.ax[s];
    const ry = y - this.ay[s];
    const t = rx * this.dx[s] + ry * this.dy[s];
    const clamped = Math.min(Math.max(t, 0), this.length[s]);
    const round = Math.hypot(rx - this.dx[s] * clamped, ry - this.dy[s] * clamped) - this.halves[this.run[s]];
    return round;
  }

  private capped(run: number, x: number, y: number): number {
    const first = this.runFirst[run];
    const last = this.runLast[run];
    const best = this.runBest[run].segment;
    const reach = this.halves[run] + CAP_MARGIN;
    let edge = this.runBest[run].edge;
    if (this.start[best] - this.start[first] < reach) edge = Math.max(edge, -((x - this.ax[first]) * this.dx[first] + (y - this.ay[first]) * this.dy[first]));
    if (this.start[last] + this.length[last] - this.start[best] - this.length[best] < reach) edge = Math.max(edge, (x - this.ax[last]) * this.dx[last] + (y - this.ay[last]) * this.dy[last] - this.length[last]);
    return edge;
  }

  private beats(candidate: number, owner: number): boolean {
    const gap = this.runBest[candidate].edge - this.runBest[owner].edge;
    if (Math.abs(gap) > TIE) return gap < 0;
    if (this.halves[candidate] !== this.halves[owner]) return this.halves[candidate] > this.halves[owner];
    return candidate < owner;
  }

  private frameOf(s: number, x: number, y: number): { along: number; across: number } {
    const rx = x - this.ax[s];
    const ry = y - this.ay[s];
    const t = rx * this.dx[s] + ry * this.dy[s];
    const upper = this.last[s] ? Infinity : this.length[s];
    const lower = this.first[s] ? -Infinity : 0;
    return { along: this.start[s] + Math.min(Math.max(t, lower), upper), across: ry * this.dx[s] - rx * this.dy[s] };
  }
}

const TIE = 1e-9;
const CAP_MARGIN = 2;
