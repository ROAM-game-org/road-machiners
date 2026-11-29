
import { roadClassHalf } from "../data/roads";
import { REGION } from "../data/region";
import { HIGHWAY } from "../data/modes";
import { atlasSites, type Atlas, type AtlasRoad } from "../sim/atlas";
import { bridgeCut, deckAt } from "../sim/bridge";
import { isTerritory, siteGap } from "../sim/sites";
import { fullRoadEnds, territoryTracks, type TrackLine } from "../sim/territory";
import { dist, type Vec } from "../sim/vec";
import type { PaintCanvas } from "./groundPaint";
import { hash2 } from "./noise";
import { PAL, mix, shade } from "./palette";

export const ROAD_DETAIL_SIDE = 256;
export const ROAD_TONE_SIDE = 64;
export const ROAD_TONE_PIXELS = 12;
export const TRACK_FIELD_REACH = 4;
export const PAVED_ROAD_HALF = roadClassHalf("road");
export const DRAWN_ROAD_HALF = roadClassHalf("road") + HIGHWAY.road.paint.bandSpread;
export const TRACK_MOUTH = { tiles: 3, inset: 0.25 };
const TRACK_FIELD_MID = 128;
const TRACK_FIELD_SPAN = 127;
const TRACK_FIELD_OUTSIDE = 255;
const STEP = 0.5;
const CRACK_MIX = 0.3;
const CRACK_CELL = 16;
const POTHOLES = 4;
const STONE_SHARE = 0.012;

export type RoadImage = { side: number; pixels: Uint8ClampedArray };

export type RoadHole = { pos: Vec; radius: number };

export type RoadRun = { points: Vec[]; half: number; from: number; road: number };

export function drawnHalf(road: Pick<AtlasRoad, "width">): number {
  return road.width / 2 + HIGHWAY.road.paint.bandSpread;
}

export function roadRuns(atlas: Atlas): RoadRun[] {
  return atlas.roads.flatMap((road, index) => {
    const points = evenPoints(road.points);
    const runs = atlas.landforms ? runsWhere(points, (p) => drawn(atlas, p)) : [{ points, from: 0 }];
    return runs.map((run) => ({ points: run.points, half: drawnHalf(road), from: run.from, road: index }));
  });
}

export function paintRoadMask(c: PaintCanvas, atlas: Atlas, holes: readonly RoadHole[] = []): void {
  const ctx = c.ctx;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, c.size, c.size);
  ctx.lineJoin = "round";
  paintAsphalt(c, roadRuns(atlas));
  ctx.globalCompositeOperation = "source-over";
  paintHoles(c, holes);
  writeTrackField(c, drawnTrackLines(atlas), (p) => deckAt(atlas.decks, p.x, p.y) === null);
}

export const SQUARE_END_STEEPNESS = 8;

export function joinedRoadEnds(atlas: Atlas): Vec[] {
  return atlas.landforms ? REGION.locations.filter(isTerritory).flatMap(fullRoadEnds) : [];
}

export function drawnTrackLines(atlas: Atlas): TrackLine[] {
  return atlas.landforms ? REGION.locations.filter(isTerritory).flatMap(territoryTracks) : [];
}

export function trackEdgeAt(lines: readonly TrackLine[], p: Vec): number {
  let best = Infinity;
  for (const line of lines) {
    const left = tilesToEnd(line.points);
    for (let i = 1; i < line.points.length; i++) best = Math.min(best, segmentEdge(line, left, i, p));
  }
  return best;
}

function segmentEdge(line: TrackLine, left: readonly number[], i: number, p: Vec): number {
  const a = line.points[i - 1];
  const b = line.points[i];
  const length = dist(a, b);
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (length * length)));
  const at = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  const remaining = left[i - 1] - t * length;
  const taper = line.fade > 0 ? Math.min(1, remaining / line.fade) : 1;
  return dist(p, at) - mouthHalf(line, left[0] - remaining, remaining) * taper;
}

export function mouthHalf(line: TrackLine, fromStart: number, fromEnd: number): number {
  const lane = line.width / 2;
  const open = (along: number) => PAVED_ROAD_HALF - TRACK_MOUTH.inset + (lane - PAVED_ROAD_HALF + TRACK_MOUTH.inset) * smooth(Math.min(1, along / TRACK_MOUTH.tiles));
  const atStart = line.joins.start ? open(fromStart) : lane;
  const atEnd = line.joins.end ? open(fromEnd) : lane;
  return Math.max(atStart, atEnd);
}

function trackCode(edge: number): number {
  const k = Math.max(-1, Math.min(1, edge / TRACK_FIELD_REACH));
  return Math.round(TRACK_FIELD_MID + k * TRACK_FIELD_SPAN);
}

export function trackFieldCodes(c: Pick<PaintCanvas, "size" | "res" | "from">, lines: readonly TrackLine[], onGround: (p: Vec) => boolean): Uint8Array {
  const codes = new Uint8Array(c.size * c.size).fill(TRACK_FIELD_OUTSIDE);
  const toTile = (px: number) => px / c.res + c.from;
  const toPx = (tile: number) => (tile - c.from) * c.res;
  for (const line of lines) {
    const left = tilesToEnd(line.points);
    for (let i = 1; i < line.points.length; i++) {
      const a = line.points[i - 1];
      const b = line.points[i];
      const reach = (line.joins.start || line.joins.end ? DRAWN_ROAD_HALF : line.width / 2) + TRACK_FIELD_REACH;
      const x0 = Math.max(0, Math.floor(toPx(Math.min(a.x, b.x) - reach)));
      const x1 = Math.min(c.size - 1, Math.ceil(toPx(Math.max(a.x, b.x) + reach)));
      const y0 = Math.max(0, Math.floor(toPx(Math.min(a.y, b.y) - reach)));
      const y1 = Math.min(c.size - 1, Math.ceil(toPx(Math.max(a.y, b.y) + reach)));
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const p = { x: toTile(x + 0.5), y: toTile(y + 0.5) };
          const code = trackCode(segmentEdge(line, left, i, p));
          if (code < codes[y * c.size + x] && onGround(p)) codes[y * c.size + x] = code;
        }
    }
  }
  return codes;
}

function writeTrackField(c: PaintCanvas, lines: readonly TrackLine[], onGround: (p: Vec) => boolean): void {
  const image = c.ctx.getImageData(0, 0, c.size, c.size);
  const codes = trackFieldCodes(c, lines, onGround);
  for (let i = 0; i < codes.length; i++) image.data[i * 4 + 1] = codes[i];
  c.ctx.putImageData(image, 0, 0);
}

export const ASPHALT_STYLE = `rgb(0, 0, ${Math.round(HIGHWAY.road.paint.band * 255)})`;

function paintAsphalt(c: PaintCanvas, runs: readonly RoadRun[]): void {
  const ctx = c.ctx;
  ctx.globalCompositeOperation = "lighten";
  ctx.strokeStyle = ASPHALT_STYLE;
  for (const run of runs) strokeRuns(c, [run.points], run.half * 2);
}

function paintHoles(c: PaintCanvas, holes: readonly RoadHole[]): void {
  const ctx = c.ctx;
  ctx.fillStyle = "#000";
  for (const hole of holes) {
    ctx.beginPath();
    ctx.arc(c.toPx(hole.pos.x), c.toPx(hole.pos.y), hole.radius * c.res, 0, Math.PI * 2);
    ctx.fill();
  }
}

function strokeRuns(c: PaintCanvas, runs: Vec[][], width: number): void {
  const ctx = c.ctx;
  ctx.globalAlpha = 1;
  ctx.lineWidth = width * c.res;
  ctx.lineCap = "butt";
  const lines = runs.map((run) => run.map((p) => ({ x: c.toPx(p.x), y: c.toPx(p.y) })));
  ctx.beginPath();
  for (const line of lines) line.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.stroke();
}

function tilesToEnd(points: readonly Vec[]): number[] {
  const out = new Array<number>(points.length).fill(0);
  for (let i = points.length - 2; i >= 0; i--) out[i] = out[i + 1] + dist(points[i], points[i + 1]);
  return out;
}

function runsWhere(points: Vec[], keep: (p: Vec) => boolean): { points: Vec[]; from: number }[] {
  const runs: { points: Vec[]; from: number }[] = [{ points: [], from: 0 }];
  let along = 0;
  points.forEach((p, i) => {
    if (i > 0) along += dist(points[i - 1], p);
    const open = runs[runs.length - 1];
    if (!keep(p)) runs.push({ points: [], from: along });
    else {
      if (open.points.length === 0) open.from = along;
      open.points.push(p);
    }
  });
  return runs.filter((run) => run.points.length > 1);
}

function drawn(atlas: Atlas, p: Vec): boolean {
  if (deckAt(atlas.decks, p.x, p.y) !== null || bridgeCut(atlas.decks, p.x, p.y) > 0) return false;
  return !atlasSites(atlas).some((site) => !isTerritory(site) && siteGap(site, p) < 0);
}

function evenPoints(road: readonly Vec[]): Vec[] {
  const out: Vec[] = [road[0]];
  let carry = 0;
  for (let i = 1; i < road.length; i++) {
    const a = road[i - 1];
    const b = road[i];
    const d = dist(a, b);
    for (let s = STEP - carry; s <= d; s += STEP) out.push({ x: a.x + ((b.x - a.x) * s) / d, y: a.y + ((b.y - a.y) * s) / d });
    carry = (carry + d) % STEP;
  }
  if (dist(out[out.length - 1], road[road.length - 1]) > 1e-6) out.push(road[road.length - 1]);
  return out;
}

export function paintRoadDetail(): RoadImage {
  const side = ROAD_DETAIL_SIDE;
  const pixels = new Uint8ClampedArray(side * side * 4);
  const cracks = crackCenters();
  const holes = potholes();
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const color = detailColor(x, y, cracks, holes);
      const i = (y * side + x) * 4;
      pixels[i] = (color >> 16) & 0xff;
      pixels[i + 1] = (color >> 8) & 0xff;
      pixels[i + 2] = color & 0xff;
      pixels[i + 3] = Math.floor(hash2(x + 911, y + 373) * 256);
    }
  return { side, pixels };
}

type Pothole = { x: number; y: number; r: number };

function detailColor(x: number, y: number, cracks: Vec[], holes: Pothole[]): number {
  const mottle = 0.94 + 0.08 * loopNoise(x / 16, y / 16, ROAD_DETAIL_SIDE / 16) + 0.04 * loopNoise(x / 8, y / 8, ROAD_DETAIL_SIDE / 8);
  let color = shade(PAL.road, mottle * (0.975 + 0.05 * hash2(x, y)));
  if (loopNoise(x / 32, y / 32, ROAD_DETAIL_SIDE / 32) > 0.64) color = mix(color, PAL.sand[3], 0.15);
  if (cracked(x, y, cracks)) color = mix(color, PAL.roadCrack, CRACK_MIX);
  color = potholeColor(x, y, holes) ?? color;
  return stoneColor(x, y) ?? color;
}

function cracked(x: number, y: number, centers: Vec[]): boolean {
  if (loopNoise(x / 32 + 3, y / 32 + 5, ROAD_DETAIL_SIDE / 32) < 0.62 || hash2(x + 61, y + 67) < 0.25) return false;
  const cells = ROAD_DETAIL_SIDE / CRACK_CELL;
  const ci = Math.floor(x / CRACK_CELL);
  const cj = Math.floor(y / CRACK_CELL);
  const near: number[] = [];
  for (let j = cj - 1; j <= cj + 1; j++)
    for (let i = ci - 1; i <= ci + 1; i++) {
      const c = centers[wrap(j, cells) * cells + wrap(i, cells)];
      near.push(wrappedDist(x + 0.5, y + 0.5, c.x, c.y));
    }
  near.sort((a, b) => a - b);
  return near[1] - near[0] < 0.9;
}

function crackCenters(): Vec[] {
  const cells = ROAD_DETAIL_SIDE / CRACK_CELL;
  const out: Vec[] = [];
  for (let j = 0; j < cells; j++)
    for (let i = 0; i < cells; i++) out.push({ x: (i + 0.15 + 0.7 * hash2(i, j + 51)) * CRACK_CELL, y: (j + 0.15 + 0.7 * hash2(i + 83, j)) * CRACK_CELL });
  return out;
}

function potholes(): Pothole[] {
  return Array.from({ length: POTHOLES }, (_, k) => ({ x: hash2(k, 401) * ROAD_DETAIL_SIDE, y: hash2(k, 402) * ROAD_DETAIL_SIDE, r: 2 + 2 * hash2(k, 403) }));
}

function potholeColor(x: number, y: number, holes: Pothole[]): number | null {
  for (const h of holes) {
    const d = wrappedDist(x + 0.5, y + 0.5, h.x, h.y);
    if (d < h.r) return shade(PAL.roadCrack, 0.92);
    if (d < h.r + 1 && y + 0.5 > h.y) return mix(PAL.road, PAL.sand[3], 0.3);
  }
  return null;
}

function stoneColor(x: number, y: number): number | null {
  if (hash2(x + 17, y + 29) >= STONE_SHARE) return null;
  return mix(PAL.road, hash2(x + 5, y + 3) < 0.5 ? PAL.sand[3] : PAL.rock.side, 0.5);
}

export function paintRoadTone(): RoadImage {
  const side = ROAD_TONE_SIDE;
  const pixels = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const i = (y * side + x) * 4;
      pixels[i] = Math.floor(255 * (0.65 * loopNoise(x / 8, y / 8, side / 8) + 0.35 * loopNoise(x / 4, y / 4, side / 4)));
      pixels[i + 3] = 255;
    }
  return { side, pixels };
}

function loopNoise(x: number, y: number, period: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = smooth(x - x0);
  const fy = smooth(y - y0);
  const at = (i: number, j: number) => hash2(wrap(i, period), wrap(j, period));
  const a = at(x0, y0);
  const b = at(x0 + 1, y0);
  const c = at(x0, y0 + 1);
  const d = at(x0 + 1, y0 + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

function wrap(i: number, period: number): number {
  return ((i % period) + period) % period;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function wrappedDist(ax: number, ay: number, bx: number, by: number): number {
  const side = ROAD_DETAIL_SIDE;
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return Math.hypot(Math.min(dx, side - dx), Math.min(dy, side - dy));
}
