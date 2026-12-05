
import { REGION } from "../data/region";
import { TERRAIN, TERRAIN_TYPES, type Basin, type TerrainTypeId } from "../data/terrain";
import { TERRITORIES } from "../data/territory";
import { atlasOf, atlasSites } from "../sim/atlas";
import { siteGap } from "../sim/sites";
import { type AtlasKey, type GroundTiles } from "../sim/terrain";
import { basinUnder, isTerritory } from "../sim/territory";
import { type Vec } from "../sim/vec";
import { holdArray } from "../memory-ledger";
import { hash2 } from "./noise";
import { PAL, mix, shade } from "./palette";
import { drawnTrackLines, trackEdgeAt } from "./roadPaint";

export const TERRAIN_MARGIN = 10;
const TYPE_JITTER = 0.6;
const JITTER_GRID = 6;
const PATCH_TILES = 24;
const PATCH_MIX = 0.15;
const SAND_WARM = 0.85;
const DESERT_CALM = 0.85;
const PATCH_OFFSET = 41.5;
const YARD_FADE_TILES = 4;
const TRACK_COVER_TILES = 3;

const DESERT_WEIGHT: Record<LookType, number> = {
  hardpan: 1,
  sand: 0.6,
  scrub: 0.5,
  gravel: 0.4,
  scree: 0.3,
  field: 0,
  asphalt: 0,
  ash: 0,
  saltCrust: 0,
  mud: 0,
  dirtyWater: 0,
  toxic: 0,
  track: 0,
  canal: 0,
  concrete: 0,
  glass: 0,
  blackMud: 0,
};

export const ROAD_PLAIN = mix(TERRAIN_TYPES.hardpan.color, PAL.sand[3], 0.1);
export const ROAD_SAND = mix(ROAD_PLAIN, PAL.desertSand, SAND_WARM);

export type LookType = Exclude<TerrainTypeId, "road">;

export function desertWeight(type: LookType): number {
  return DESERT_WEIGHT[type];
}

export const LOOK_NAMES = Object.keys(DESERT_WEIGHT) as LookType[];
const UNSET_LOOK = 255;
const HARDPAN_CODE = LOOK_NAMES.indexOf("hardpan");
const GLASS_CODE = LOOK_NAMES.indexOf("glass");
export const LOOK_DESERT = Float32Array.from(LOOK_NAMES, (name) => DESERT_WEIGHT[name]);

const LOOK_CODES: Readonly<Record<string, number>> = Object.fromEntries(LOOK_NAMES.map((name, code) => [name, code]));

export function lookCode(name: LookType, tile: number): number {
  const code = LOOK_CODES[name];
  if (code === undefined) throw new Error(`Look type ${name} at tile ${tile} has no look code`);
  return code;
}

export function lookName(code: number, tile = -1): LookType {
  const name = LOOK_NAMES[code];
  if (name === undefined) throw new Error(`Look code ${code} at tile ${tile} is outside the look table`);
  return name;
}

export const MARK_KINDS = ["none", "cracks", "saltCracks", "puddles", "waves", "pebbles", "tufts", "ashSmudge", "seams", "windRipples", "furrows", "ruts"] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

export type EdgeStyle = "smudge" | "pepper" | "gritty" | "hard" | "shore" | "straight";
export type EdgeLook = { wave: number; fine: number; pepper: number; grit: number; round: number };

export const EDGE_LOOKS: Record<EdgeStyle, EdgeLook> = {
  smudge: { wave: 1, fine: 0, pepper: 0, grit: 0, round: 1 },
  pepper: { wave: 0.5, fine: 1, pepper: 1, grit: 0, round: 1 },
  gritty: { wave: 1, fine: 0, pepper: 0, grit: 1, round: 1 },
  hard: { wave: 0.15, fine: 0.5, pepper: 0.08, grit: 0.5, round: 1 },
  shore: { wave: 0.4, fine: 0, pepper: 0, grit: 0, round: 1 },
  straight: { wave: 0, fine: 0, pepper: 0, grit: 0, round: 0 },
};

type MaterialRow = { mark: MarkKind; edge: EdgeStyle; spill: number; warm: number; stand: number };
export type GroundMaterial = MaterialRow & { color: number };

const MATERIAL_ROWS: Record<LookType, MaterialRow> = {
  hardpan: { mark: "cracks", edge: "smudge", spill: 0.45, warm: 1, stand: 0 },
  sand: { mark: "windRipples", edge: "smudge", spill: 1, warm: 1, stand: 0.3 },
  field: { mark: "furrows", edge: "smudge", spill: 0.3, warm: 1, stand: 0.5 },
  track: { mark: "ruts", edge: "hard", spill: 0.3, warm: 1, stand: 0 },
  mud: { mark: "puddles", edge: "shore", spill: 0, warm: 1, stand: -0.5 },
  blackMud: { mark: "puddles", edge: "shore", spill: 0, warm: 1, stand: -0.5 },
  saltCrust: { mark: "saltCracks", edge: "smudge", spill: 0.5, warm: 1, stand: 0 },
  dirtyWater: { mark: "waves", edge: "shore", spill: 0, warm: 1, stand: -0.5 },
  toxic: { mark: "waves", edge: "shore", spill: 0, warm: 1, stand: -0.5 },
  ash: { mark: "ashSmudge", edge: "smudge", spill: 0.3, warm: 1, stand: 0 },
  gravel: { mark: "pebbles", edge: "gritty", spill: 0, warm: 0.2, stand: 0.4 },
  scrub: { mark: "tufts", edge: "pepper", spill: 0, warm: 1, stand: 1 },
  scree: { mark: "pebbles", edge: "hard", spill: 0, warm: 0.4, stand: 0.4 },
  glass: { mark: "none", edge: "hard", spill: 0, warm: 1, stand: 0 },
  canal: { mark: "waves", edge: "straight", spill: 0, warm: 1, stand: -0.5 },
  concrete: { mark: "seams", edge: "straight", spill: 0, warm: 1, stand: 0 },
  asphalt: { mark: "cracks", edge: "straight", spill: 0, warm: 1, stand: 0 },
};

export const GROUND_MATERIAL_IDS = Object.keys(MATERIAL_ROWS) as LookType[];

function materialColor(type: LookType): number {
  const plain = type === "glass" ? "hardpan" : type;
  return mix(TERRAIN_TYPES[plain].color, PAL.desertSand, desertWeight(plain) * SAND_WARM * MATERIAL_ROWS[type].warm);
}

export function groundMaterial(type: LookType): GroundMaterial {
  return { ...MATERIAL_ROWS[type], color: materialColor(type) };
}

export function groundMaterialIndex(type: LookType): number {
  return GROUND_MATERIAL_IDS.indexOf(type);
}

const lookCache = new WeakMap<GroundTiles, Uint8Array>();
const yardCache = new WeakMap<GroundTiles, YardLook>();

type YardLook = { fade: Float32Array; natural: Uint8Array };

export function lookTypes(t: GroundTiles): Uint8Array {
  const cached = lookCache.get(t);
  if (cached) return cached;
  const result = floodLook(t, () => false);
  holdArray("ground.looks", result);
  lookCache.set(t, result);
  return result;
}

const groundLookCache = new WeakMap<GroundTiles, Uint8Array>();

export function groundLooks(t: GroundTiles): Uint8Array {
  const cached = groundLookCache.get(t);
  if (cached) return cached;
  const lines = drawnTrackLines(atlasOf(t));
  const covered = (tile: number) => t.types[tile] === "track" && trackEdgeAt(lines, { x: (tile % t.size) + 0.5, y: Math.floor(tile / t.size) + 0.5 }) < TRACK_COVER_TILES;
  const result = lines.length === 0 ? lookTypes(t) : floodLook(t, covered);
  holdArray("ground.looks", result);
  groundLookCache.set(t, result);
  return result;
}

function floodLook(t: GroundTiles, skipped: (tile: number) => boolean): Uint8Array {
  const look = new Uint8Array(t.size * t.size).fill(UNSET_LOOK);
  const queue = new Int32Array(look.length);
  flood(look, queue, seedOffRoad(t, look, queue, skipped), t.size);
  for (let i = 0; i < look.length; i++) if (look[i] === UNSET_LOOK) look[i] = HARDPAN_CODE;
  return look;
}

export function yardLook(t: GroundTiles): YardLook {
  const cached = yardCache.get(t);
  if (cached) return cached;
  const fade = yardFade(t);
  const look = { fade, natural: floodLook(t, (i) => fade[i] > 0) };
  holdArray("ground.yard", look.fade);
  holdArray("ground.yard", look.natural);
  yardCache.set(t, look);
  return look;
}

function yardFade(t: GroundTiles): Float32Array {
  const fade = new Float32Array(t.size * t.size);
  const margin = TERRAIN.types.siteMargin;
  const reach = margin + YARD_FADE_TILES;
  for (const site of atlasSites(atlasOf(t)).filter((s) => !isTerritory(s))) {
    const span = site.radius + reach;
    for (let y = Math.max(0, Math.floor(site.pos.y - span)); y < Math.min(t.size, Math.ceil(site.pos.y + span)); y++) {
      for (let x = Math.max(0, Math.floor(site.pos.x - span)); x < Math.min(t.size, Math.ceil(site.pos.x + span)); x++) {
        const i = y * t.size + x;
        if (t.types[i] !== "hardpan") continue;
        const gap = siteGap(site, { x: x + 0.5, y: y + 0.5 });
        fade[i] = Math.max(fade[i], smooth(Math.min(1, Math.max(0, (margin - gap) / reach))));
      }
    }
  }
  return fade;
}

function seedOffRoad(t: GroundTiles, look: Uint8Array, queue: Int32Array, skipped: (tile: number) => boolean): number {
  let tail = 0;
  for (let i = 0; i < look.length; i++) {
    const type = t.types[i];
    if (type === "road" || skipped(i)) continue;
    look[i] = lookCode(type, i);
    queue[tail++] = i;
  }
  return tail;
}

function flood(look: Uint8Array, queue: Int32Array, tail: number, size: number): void {
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % size;
    if (x > 0) tail = spread(look, queue, tail, i, i - 1);
    if (x < size - 1) tail = spread(look, queue, tail, i, i + 1);
    if (i >= size) tail = spread(look, queue, tail, i, i - size);
    if (i < size * (size - 1)) tail = spread(look, queue, tail, i, i + size);
  }
}

function spread(look: Uint8Array, queue: Int32Array, tail: number, i: number, n: number): number {
  if (look[n] !== UNSET_LOOK) return tail;
  look[n] = look[i];
  queue[tail] = n;
  return tail + 1;
}

export type PaintCanvas = {
  ctx: CanvasRenderingContext2D;
  size: number;
  res: number;
  from: number;
  toPx: (tiles: number) => number;
};

export function paintGroundCanvas(c: PaintCanvas, t: GroundTiles): void {
  paintGround(c, t);
  paintLandformCanvas(c, t);
}

export function paintLandformCanvas(c: PaintCanvas, t: GroundTiles): void {
  if (atlasOf(t).landforms) paintLandforms(c);
}

function paintLandforms(c: PaintCanvas): void {
  const { canyon, dryRiver } = TERRAIN.features;
  stroke(
    c,
    canyon.path,
    (canyon.width + canyon.bank) * 2,
    css(PAL.rust.dark, 0.35),
    0,
  );
  stroke(c, canyon.path, canyon.width * 2, css(PAL.sand[3], 0.7), 0);
  stroke(
    c,
    dryRiver.path,
    (dryRiver.width + dryRiver.bank) * 2,
    css(PAL.sand[3], 0.35),
    0,
  );
  stroke(c, dryRiver.path, dryRiver.width * 2, css(PAL.road, 0.65), 0);
  paintScree(c);
}

const SCREE_BANDS = 4;
const SCREE_BAND_ALPHA = 0.3;
const SCREE_REACH = 8;

function paintScree(c: PaintCanvas): void {
  for (const t of REGION.locations.filter(isTerritory)) {
    const scree = TERRITORIES[t.id].wreck?.scree;
    if (scree) paintScreeArc(c, basinUnder(t), scree);
  }
}

function paintScreeArc(c: PaintCanvas, b: Basin, scree: { from: number; to: number }): void {
  const n = b.floor.length;
  if (!isVertex(scree.from, n) || !isVertex(scree.to, n)) throw new Error(`Scree arc ${scree.from}..${scree.to} is not on a basin of ${n} floor points`);
  const arc = Array.from({ length: ((scree.to - scree.from + n) % n) + 1 }, (_, i) => (scree.from + i) % n);
  const foot = arc.map((k) => ({ x: b.center.x + b.floor[k].x, y: b.center.y + b.floor[k].y }));
  const out = arc.map((k) => outward(b.floor, k));
  for (let band = 1; band <= SCREE_BANDS; band++) {
    const top = arc.map((k, i) => {
      const end = i === 0 || i === arc.length - 1;
      const reach = end ? 0 : (Math.min(b.bank[k], SCREE_REACH) * band) / SCREE_BANDS;
      return { x: foot[i].x + out[i].x * reach, y: foot[i].y + out[i].y * reach };
    });
    polygon(c, [...foot, ...top.reverse()], css(PAL.scree, SCREE_BAND_ALPHA));
  }
}

function isVertex(k: number, n: number): boolean {
  return Number.isInteger(k) && k >= 0 && k < n;
}

function outward(poly: readonly Vec[], k: number): Vec {
  const n = poly.length;
  const [a, p, b] = [poly[(k + n - 1) % n], poly[k], poly[(k + 1) % n]];
  const normal = (from: Vec, to: Vec) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return { x: (to.y - from.y) / length, y: -(to.x - from.x) / length };
  };
  const [u, v] = [normal(a, p), normal(p, b)];
  const length = Math.hypot(u.x + v.x, u.y + v.y);
  return { x: (u.x + v.x) / length, y: (u.y + v.y) / length };
}

type TileLook = {
  t: GroundTiles;
  color: Int32Array;
  desert: Float32Array;
  broad: CellNoise;
  fine: CellNoise;
  patch: CellNoise;
  cell: Cell;
};

function tileLook(t: GroundTiles): TileLook {
  const count = t.size * t.size;
  const color = new Int32Array(count);
  const desert = new Float32Array(count);
  const look = groundLooks(t);
  const plain = lookTypes(t);
  const yard = yardLook(t);
  for (let i = 0; i < count; i++) {
    const natural = yard.natural[i] === GLASS_CODE ? HARDPAN_CODE : yard.natural[i];
    const own = look[i] === plain[i] ? t.types[i] : lookName(look[i], i);
    color[i] = yard.fade[i] > 0 ? mix(paintColor(lookName(natural, i)), paintColor(own), yard.fade[i]) : paintColor(own);
    desert[i] = desertAround(look[i], natural, yard.fade[i]);
  }
  return { t, color, desert, broad: new CellNoise(), fine: new CellNoise(), patch: new CellNoise(), cell: { a: 0, b: 0, c: 0, d: 0, fx: 0, fy: 0 } };
}

function desertAround(own: number, natural: number, fade: number): number {
  const ownWeight = LOOK_DESERT[own === GLASS_CODE ? HARDPAN_CODE : own];
  const naturalWeight = LOOK_DESERT[natural];
  return fade === 0 ? ownWeight : naturalWeight + (ownWeight - naturalWeight) * fade;
}

class CellNoise {
  private x0 = NaN;
  private y0 = NaN;
  private a = 0;
  private b = 0;
  private c = 0;
  private d = 0;

  at(x: number, y: number): number {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    if (x0 !== this.x0 || y0 !== this.y0) {
      this.x0 = x0;
      this.y0 = y0;
      this.a = hash2(x0, y0);
      this.b = hash2(x0 + 1, y0);
      this.c = hash2(x0, y0 + 1);
      this.d = hash2(x0 + 1, y0 + 1);
    }
    const fx = smooth(x - x0);
    const fy = smooth(y - y0);
    const { a, b, c, d } = this;
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function tileIndex(size: number, x: number, y: number): number {
  const i = Math.min(Math.max(Math.floor(x), 0), size - 1);
  const j = Math.min(Math.max(Math.floor(y), 0), size - 1);
  return j * size + i;
}

function typeColor(look: TileLook, cell: Cell): number {
  const a = look.color[cell.a];
  const b = look.color[cell.b];
  const c = look.color[cell.c];
  const d = look.color[cell.d];
  if (a === b && a === c && a === d) return a;
  return mix(mix(a, b, cell.fx), mix(c, d, cell.fx), cell.fy);
}

function desertAt(look: TileLook, cell: Cell): number {
  const a = look.desert[cell.a];
  const b = look.desert[cell.b];
  const c = look.desert[cell.c];
  const d = look.desert[cell.d];
  const top = a + (b - a) * cell.fx;
  return top + (c + (d - c) * cell.fx - top) * cell.fy;
}

type Cell = { a: number; b: number; c: number; d: number; fx: number; fy: number };

function jittered(look: TileLook, x: number, y: number): Cell {
  const jx =
    x +
    (hash2(Math.floor(x * JITTER_GRID), Math.floor(y * JITTER_GRID) + 7) -
      0.5) *
      TYPE_JITTER -
    0.5;
  const jy =
    y +
    (hash2(Math.floor(x * JITTER_GRID) + 3, Math.floor(y * JITTER_GRID)) -
      0.5) *
      TYPE_JITTER -
    0.5;
  const i = Math.floor(jx);
  const j = Math.floor(jy);
  const size = look.t.size;
  const cell = look.cell;
  cell.a = tileIndex(size, i + 0.5, j + 0.5);
  cell.b = tileIndex(size, i + 1.5, j + 0.5);
  cell.c = tileIndex(size, i + 0.5, j + 1.5);
  cell.d = tileIndex(size, i + 1.5, j + 1.5);
  cell.fx = jx - i;
  cell.fy = jy - j;
  return cell;
}

function patchAt(noise: CellNoise, x: number, y: number): number {
  return noise.at(x / PATCH_TILES + PATCH_OFFSET, y / PATCH_TILES + PATCH_OFFSET);
}

function desertSand(color: number, weight: number, n: number): number {
  if (weight === 0) return color;
  const warm = weight * SAND_WARM;
  const patch = n < 0.5 ? PAL.sandShade : PAL.sandLight;
  const k = Math.abs(n - 0.5) * 2 * PATCH_MIX * weight;
  return (
    (sandChannel(color >> 16, PAL.desertSand >> 16, patch >> 16, warm, k) << 16) |
    (sandChannel(color >> 8, PAL.desertSand >> 8, patch >> 8, warm, k) << 8) |
    sandChannel(color, PAL.desertSand, patch, warm, k)
  );
}

function sandChannel(color: number, sand: number, patch: number, warm: number, k: number): number {
  const c = color & 0xff;
  const warmed = c + ((sand & 0xff) - c) * warm;
  return (warmed + ((patch & 0xff) - warmed) * k + 0.5) | 0;
}

export function shownLooks(t: GroundTiles): Uint8Array {
  const looks = groundLooks(t);
  const yard = yardLook(t);
  return looks.map((look, tile) => (yard.fade[tile] >= 0.5 ? look : yard.natural[tile]));
}

function paintColor(type: TerrainTypeId): number {
  return TERRAIN_TYPES[type === "road" || type === "glass" ? "hardpan" : type].color;
}

function groundColor(look: TileLook, x: number, y: number): number {
  const t = look.t;
  const cell = jittered(look, x, y);
  const weight = desertAt(look, cell);
  const calm = 1 - weight * DESERT_CALM;
  const n = look.broad.at(x / 7, y / 7) * 0.7 + look.fine.at(x / 2.5, y / 2.5) * 0.3 * calm;
  let color = mix(typeColor(look, cell), PAL.sand[3], n * 0.2);
  color = desertSand(color, weight, patchAt(look.patch, x, y));
  const speckle = 1 + (hash2(Math.floor(x * 3), Math.floor(y * 3)) * 0.05 - 0.03) * calm;
  color = shade(color, speckle);
  const out = Math.max(-x, -y, x - t.size, y - t.size, 0);
  if (out > 0)
    color = mix(color, PAL.sandFar, Math.min(1, 0.35 + out / TERRAIN_MARGIN));
  return color;
}

function paintGround(c: PaintCanvas, t: GroundTiles): void {
  const look = tileLook(t);
  const img = c.ctx.createImageData(c.size, c.size);
  const data = img.data;
  for (let py = 0; py < c.size; py++) {
    for (let px = 0; px < c.size; px++) {
      const color = groundColor(
        look,
        c.from + (px + 0.5) / c.res,
        c.from + (py + 0.5) / c.res,
      );
      const i = (py * c.size + px) * 4;
      data[i] = (color >> 16) & 0xff;
      data[i + 1] = (color >> 8) & 0xff;
      data[i + 2] = color & 0xff;
      data[i + 3] = 255;
    }
  }
  c.ctx.putImageData(img, 0, 0);
}

function css(color: number, alpha: number): string {
  return `rgba(${(color >> 16) & 0xff},${(color >> 8) & 0xff},${color & 0xff},${alpha})`;
}

function stroke(
  c: PaintCanvas,
  line: Vec[],
  width: number,
  style: string,
  offset: number,
): void {
  const ctx = c.ctx;
  ctx.strokeStyle = style;
  ctx.lineWidth = width * c.res;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const nx = (-(b.y - a.y) / len) * offset;
    const ny = ((b.x - a.x) / len) * offset;
    if (i === 0) ctx.moveTo(c.toPx(a.x + nx), c.toPx(a.y + ny));
    ctx.lineTo(c.toPx(b.x + nx), c.toPx(b.y + ny));
  }
  ctx.stroke();
}

function polygon(c: PaintCanvas, points: readonly Vec[], style: string): void {
  c.ctx.fillStyle = style;
  c.ctx.beginPath();
  points.forEach((p, i) => (i === 0 ? c.ctx.moveTo(c.toPx(p.x), c.toPx(p.y)) : c.ctx.lineTo(c.toPx(p.x), c.toPx(p.y))));
  c.ctx.closePath();
  c.ctx.fill();
}

const GLASS_BLUR = 0.75;
const GLASS_REACH = Math.ceil(GLASS_BLUR * 3);

export type GroundBake = { pixels: Uint8ClampedArray; glass: Uint8Array; look: Uint8Array };

export type GroundBakeRequest = { size: number; atlas: AtlasKey; types: Uint8Array; side: number };

export function paintCanvasOn(ctx: CanvasRenderingContext2D, side: number, mapSize: number): PaintCanvas {
  const from = -TERRAIN_MARGIN;
  const res = side / (mapSize + 2 * TERRAIN_MARGIN);
  return { ctx, size: side, res, from, toPx: (tile) => (tile - from) * res };
}

export function bakeGround(t: GroundTiles, ctx: CanvasRenderingContext2D, side: number): GroundBake {
  const look = lookTypes(t);
  const glass = glassField(t);
  paintGroundCanvas(paintCanvasOn(ctx, side, t.size), t);
  return { pixels: ctx.getImageData(0, 0, side, side).data, glass, look };
}

const glassBakes = new WeakMap<GroundTiles, Uint8Array>();
const pixelBakes = new WeakMap<GroundTiles, Uint8ClampedArray>();

export function groundBakeFits(t: GroundTiles, side: number, bake: GroundBake): boolean {
  const tiles = t.size * t.size;
  return bake.pixels?.length === side * side * 4 && bake.glass?.length === tiles && bake.look?.length === tiles && bake.look.every((at) => at < LOOK_NAMES.length);
}

export function adoptGroundBake(t: GroundTiles, bake: GroundBake): void {
  holdArray("ground.looks", bake.look);
  holdArray("ground.glass", bake.glass);
  lookCache.set(t, bake.look);
  glassBakes.set(t, bake.glass);
  pixelBakes.set(t, bake.pixels);
}

export function takeBakedPixels(t: GroundTiles): Uint8ClampedArray | null {
  const pixels = pixelBakes.get(t) ?? null;
  pixelBakes.delete(t);
  return pixels;
}

export function glassOf(t: GroundTiles): Uint8Array {
  return glassBakes.get(t) ?? glassField(t);
}

export function glassField(t: GroundTiles): Uint8Array {
  const size = t.size;
  const kernel = gaussian();
  const rows = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    if (!rowHasGlass(t, y)) continue;
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (let k = -GLASS_REACH; k <= GLASS_REACH; k++) if (t.types[y * size + Math.min(Math.max(x + k, 0), size - 1)] === "glass") v += kernel[k + GLASS_REACH];
      rows[y * size + x] = v;
    }
  }
  const glass = new Uint8Array(size * size);
  for (let x = 0; x < size; x++) {
    if (lineIsEmpty(rows, x, size, size)) continue;
    for (let y = 0; y < size; y++) {
      let v = 0;
      for (let k = -GLASS_REACH; k <= GLASS_REACH; k++) v += rows[Math.min(Math.max(y + k, 0), size - 1) * size + x] * kernel[k + GLASS_REACH];
      glass[y * size + x] = Math.round(Math.fround(v) * 255);
    }
  }
  return glass;
}

function rowHasGlass(t: GroundTiles, y: number): boolean {
  for (let x = 0; x < t.size; x++) if (t.types[y * t.size + x] === "glass") return true;
  return false;
}

function gaussian(): Float32Array {
  const kernel = new Float32Array(2 * GLASS_REACH + 1);
  let sum = 0;
  for (let k = -GLASS_REACH; k <= GLASS_REACH; k++) sum += kernel[k + GLASS_REACH] = Math.exp(-(k * k) / (2 * GLASS_BLUR * GLASS_BLUR));
  return kernel.map((w) => w / sum);
}

function lineIsEmpty(from: Float32Array, start: number, along: number, size: number): boolean {
  for (let i = 0; i < size; i++) if (from[start + i * along] !== 0) return false;
  return true;
}
