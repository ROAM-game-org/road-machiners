import * as THREE from "three";
import { HIGHWAY } from "../../data/modes";
import { PHYSICS } from "../../data/physics";
import { REGION } from "../../data/region";
import { glassOf,GROUND_MATERIAL_IDS, groundLooks, groundMaterialIndex, LOOK_DESERT, LOOK_NAMES, shownLooks, type PaintCanvas } from "../../render/groundPaint";
import { ownsPixel, paintRoadWear, wearHalf } from "../../render/roadWear";
import { paintRoadDetail, joinedRoadEnds, paintRoadMask, paintRoadTone, roadRuns, SQUARE_END_STEEPNESS, ROAD_DETAIL_SIDE, ROAD_TONE_PIXELS, ROAD_TONE_SIDE, type RoadHole, type RoadImage, type RoadRun } from "../../render/roadPaint";
import { atlasOf, atlasSites } from "../../sim/atlas";
import { dist, type Vec } from "../../sim/vec";
import { fromRoad } from "../../sim/highway";
import { windowCraters } from "../../sim/road-hazards";
import { sitePads, type Site } from "../../sim/sites";
import type { Terrain } from "../../sim/terrain";
import { fieldTurns } from "./groundFieldTurns";
import { SURROUND_CELL_TILES, surroundTexture } from "./groundSurround";

const S = PHYSICS.metersPerTile;
const PIXEL_SPLIT = 3;
const PAD_BORDER = 2;
const ROAD_FIELD_REACH = 10;
const ICARUS_WEAR_SEED = 1877;
const TILE_MATERIAL = 0;
const TILE_DESERT = 1;
const TILE_GLASS = 2;
const TILE_FIELD_TURN = 3;
export const TILE_LAYER = { tiles: 0, blockLead: 1, blockRest: 2 } as const;
const TILE_LAYERS = Object.keys(TILE_LAYER).length;
export const BLOCK_SIDE = 4;
export const BLOCK_SLOTS = 3;
export const BLOCK_COUNT_SHIFT = 5;
const BLOCK_ROWS_PER_TASK = 32;

export function* groundFieldPieces(newMask: () => PaintCanvas, t: Terrain, shelters: readonly Site[]) {
  yield "painting the road mask";
  const mask = newMask();
  paintRoadMask(mask, atlasOf(t), roadHoles(t));
  const roadMask = maskTexture(mask);
  const pixel = S / mask.res / PIXEL_SPLIT;
  yield "building the ground tiles";
  const { tiles, materials } = tilesOf(t);
  yield "blending the ground surround";
  const surround = surroundTexture(materials, t.size);
  yield "building the road field";
  const roadField = roadFieldTexture(t);
  const uniforms = {
    roadMask: { value: roadMask },
    roadDetail: { value: imageTexture(paintRoadDetail(), THREE.NearestFilter, THREE.SRGBColorSpace) },
    roadTone: { value: imageTexture(paintRoadTone(), THREE.LinearFilter, THREE.NoColorSpace) },
    facetSide: { value: S },
    roadField: { value: roadField },
    heightSide: { value: t.size + 1 },
    groundTiles: { value: tiles.texture },
    groundBlocksReady: tiles.ready,
    groundTileSide: { value: t.size },
    groundSurround: { value: surround },
    groundSurroundMeters: { value: surround.image.width * SURROUND_CELL_TILES * S },
    groundTileMeters: { value: t.size * S },
    mapUvPerMeter: { value: mask.res / mask.size / S },
    roadOrigin: { value: mask.from * S },
    roadMaskMeters: { value: (mask.size / mask.res) * S },
    roadDetailMeters: { value: ROAD_DETAIL_SIDE * pixel },
    roadToneMeters: { value: ROAD_TONE_SIDE * ROAD_TONE_PIXELS * pixel },
    ...padUniforms([...atlasSites(atlasOf(t)), ...shelters], pixel),
    highwayWear: { value: wearTexture(mask, t) },
  };
  return { uniforms, tilesFilled: tiles.filled };
}

const MATERIAL_OF_LOOK = Uint8Array.from(LOOK_NAMES, groundMaterialIndex);

function tilesOf(t: Terrain): { tiles: ReturnType<typeof tileTexture>; materials: Uint8Array } {
  const shown = shownLooks(t);
  const materials = Uint8Array.from(shown, (code) => MATERIAL_OF_LOOK[code]);
  return { tiles: tileTexture(t, shown, materials), materials };
}

function roadHoles(t: Terrain): RoadHole[] {
  const key = t.atlas;
  if (key.kind !== "highway") return [];
  const inset = HIGHWAY.road.paint.holeInset;
  return windowCraters(key.seed, key.window).map((c) => ({ pos: fromRoad(key.seed, key.window, c.at.n, c.at.u), radius: Math.max(inset, c.radius - inset) }));
}

function tileTexture(t: Terrain, shown: Uint8Array, materials: Uint8Array): { texture: THREE.DataArrayTexture; ready: { value: boolean }; filled: Promise<void> } {
  const layer = t.size * t.size * 4;
  const data = new Uint8Array(layer * TILE_LAYERS);
  const look = groundLooks(t);
  const glass = glassOf(t);
  const turns = fieldTurns(shown, t.size);
  for (let tile = 0; tile < shown.length; tile++) {
    data[tile * 4 + TILE_MATERIAL] = materials[tile];
    data[tile * 4 + TILE_DESERT] = Math.round(LOOK_DESERT[look[tile]] * 255);
    data[tile * 4 + TILE_GLASS] = glass[tile];
    data[tile * 4 + TILE_FIELD_TURN] = turns[tile];
  }
  const texture = linear(new THREE.DataArrayTexture(data, t.size, t.size, TILE_LAYERS));
  const ready = { value: false };
  const filled = fillBlocksLater(materials, t.size, texture, ready);
  filled.catch(() => undefined);
  return { texture, ready, filled };
}

function fillBlocksLater(materials: Uint8Array, side: number, texture: THREE.DataArrayTexture, ready: { value: boolean }): Promise<void> {
  const layer = side * side * 4;
  const data = texture.image.data as Uint8Array;
  const write = blockWriter(materials, side, data.subarray(layer * TILE_LAYER.blockLead, layer * TILE_LAYER.blockRest), data.subarray(layer * TILE_LAYER.blockRest));
  let row = 0;
  return new Promise((resolve, reject) => {
    const step = (): void => {
      try {
        const end = Math.min(side, row + BLOCK_ROWS_PER_TASK);
        write(row, end);
        row = end;
        if (row < side) return void setTimeout(step, 0);
        texture.addLayerUpdate(TILE_LAYER.blockLead);
        texture.addLayerUpdate(TILE_LAYER.blockRest);
        texture.needsUpdate = true;
        ready.value = true;
        resolve();
      } catch (error) {
        reject(error);
      }
    };
    setTimeout(step, 0);
  });
}

export function blockWriter(materials: Uint8Array, side: number, lead: Uint8Array, rest: Uint8Array): (fromRow: number, toRow: number) => void {
  if (GROUND_MATERIAL_IDS.length > 1 << BLOCK_COUNT_SHIFT) throw new Error(`${GROUND_MATERIAL_IDS.length} ground materials do not fit the ${BLOCK_COUNT_SHIFT} id bits of a tile block`);
  const block = new Uint8Array(BLOCK_SIDE * BLOCK_SIDE);
  const slots = new Uint8Array(BLOCK_SLOTS + 1);
  const masks = new Uint16Array(BLOCK_SLOTS);
  const reach = Int32Array.from({ length: side + BLOCK_SIDE }, (_, k) => Math.min(side - 1, Math.max(0, k - 1)));
  return (fromRow, toRow) => {
    for (let y = fromRow; y < toRow; y++)
      for (let x = 0; x < side; x++) {
        const at = (y * side + x) * 4;
        gatherBlock(materials, side, reach, x, y, block);
        if (plainBlock(block)) writePlainBlock(lead, rest, at, block[0]);
        else writeBlock(lead, rest, at, sortBlock(block, slots, masks), slots, masks);
      }
  };
}

function plainBlock(block: Uint8Array): boolean {
  for (let k = 1; k < block.length; k++) if (block[k] !== block[0]) return false;
  return true;
}

function writePlainBlock(lead: Uint8Array, rest: Uint8Array, at: number, material: number): void {
  lead[at] = material | (1 << BLOCK_COUNT_SHIFT);
  lead[at + 1] = material;
  lead[at + 2] = 0xff;
  lead[at + 3] = 0xff;
  rest[at] = material;
}

function gatherBlock(materials: Uint8Array, side: number, reach: Int32Array, x: number, y: number, block: Uint8Array): Uint8Array {
  for (let j = 0; j < BLOCK_SIDE; j++) {
    const row = reach[y + j] * side;
    for (let i = 0; i < BLOCK_SIDE; i++) block[j * BLOCK_SIDE + i] = materials[row + reach[x + i]];
  }
  return block;
}

function sortBlock(block: Uint8Array, slots: Uint8Array, masks: Uint16Array): number {
  let count = 0;
  masks.fill(0);
  for (let k = 0; k < block.length && count <= BLOCK_SLOTS; k++) {
    let slot = slotOf(slots, count, block[k]);
    if (slot === count) slots[count++] = block[k];
    if (slot < BLOCK_SLOTS) masks[slot] |= 1 << k;
  }
  return count;
}

function slotOf(slots: Uint8Array, count: number, material: number): number {
  let slot = 0;
  while (slot < count && slots[slot] !== material) slot++;
  return slot;
}

function writeBlock(lead: Uint8Array, rest: Uint8Array, at: number, count: number, slots: Uint8Array, masks: Uint16Array): void {
  lead[at] = slots[0] | (count << BLOCK_COUNT_SHIFT);
  lead[at + 1] = count > 1 ? slots[1] : slots[0];
  lead[at + 2] = masks[0] & 0xff;
  lead[at + 3] = masks[0] >> 8;
  rest[at] = count > 2 ? slots[2] : slots[0];
  rest[at + 2] = masks[1] & 0xff;
  rest[at + 3] = masks[1] >> 8;
}

export function roadFieldTexture(t: Terrain): THREE.DataTexture {
  const side = t.size + 1;
  const data = new Float32Array(side * side * 4);
  const owner = new Float32Array(side * side);
  for (let i = 0; i < side * side; i++) {
    data[i * 4] = ROAD_FIELD_REACH * 2;
    data[i * 4 + 2] = ROAD_FIELD_REACH * 2;
    data[i * 4 + 3] = t.heights[i];
  }
  const atlas = atlasOf(t);
  const runs = roadRuns(atlas);
  for (const run of runs) markRun(run, side, data, owner);
  const joined = joinedRoadEnds(atlas);
  for (const run of runs) squareJoinedEnds(run, joined, side, data);
  return linear(new THREE.DataTexture(data, side, side, THREE.RGBAFormat, THREE.FloatType));
}

function markRun(run: RoadRun, side: number, data: Float32Array, owner: Float32Array): void {
  const { points, half } = run;
  let along = 0;
  points.forEach((p, n) => {
    const next = points[Math.min(n + 1, points.length - 1)];
    const last = points[Math.max(n - 1, 0)];
    const length = Math.hypot(next.x - last.x, next.y - last.y);
    const dir = { x: (next.x - last.x) / length, y: (next.y - last.y) / length };
    for (let y = Math.max(0, Math.floor(p.y - ROAD_FIELD_REACH)); y <= Math.min(side - 1, Math.ceil(p.y + ROAD_FIELD_REACH)); y++)
      for (let x = Math.max(0, Math.floor(p.x - ROAD_FIELD_REACH)); x <= Math.min(side - 1, Math.ceil(p.x + ROAD_FIELD_REACH)); x++) {
        const dx = x - p.x;
        const dy = y - p.y;
        const far = Math.hypot(dx, dy);
        const k = y * side + x;
        const heldHalf = owner[k];
        if (heldHalf !== 0 && !ownsPixel(half, far, heldHalf, data[k * 4] + heldHalf)) continue;
        owner[k] = half;
        data[k * 4] = far - half;
        data[k * 4 + 1] = along + dx * dir.x + dy * dir.y;
        data[k * 4 + 2] = dx * -dir.y + dy * dir.x;
      }
    if (n < points.length - 1) along += Math.hypot(next.x - p.x, next.y - p.y);
  });
}

function squareJoinedEnds(run: RoadRun, joined: readonly Vec[], side: number, data: Float32Array): void {
  const { points, half } = run;
  const first = points[0];
  const last = points[points.length - 1];
  if (joined.some((end) => dist(end, last) < 1e-6)) squareEnd(last, points[points.length - 2], half, side, data);
  if (joined.some((end) => dist(end, first) < 1e-6)) squareEnd(first, points[1], half, side, data);
}

function squareEnd(end: Vec, inward: Vec, half: number, side: number, data: Float32Array): void {
  const length = dist(end, inward);
  const out = { x: (end.x - inward.x) / length, y: (end.y - inward.y) / length };
  for (let y = Math.max(0, Math.floor(end.y - ROAD_FIELD_REACH)); y <= Math.min(side - 1, Math.ceil(end.y + ROAD_FIELD_REACH)); y++)
    for (let x = Math.max(0, Math.floor(end.x - ROAD_FIELD_REACH)); x <= Math.min(side - 1, Math.ceil(end.x + ROAD_FIELD_REACH)); x++) {
      const beyond = (x - end.x) * out.x + (y - end.y) * out.y;
      if (beyond <= 0) continue;
      const across = (x - end.x) * -out.y + (y - end.y) * out.x;
      const k = y * side + x;
      data[k * 4] = Math.max(data[k * 4], Math.hypot(across, beyond * SQUARE_END_STEEPNESS) - half);
    }
}

function linear<T extends THREE.DataTexture | THREE.DataArrayTexture>(texture: T): T {
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function padUniforms(sites: readonly Site[], pixel: number) {
  const centers: THREE.Vector2[] = [];
  const axes: THREE.Vector2[] = [];
  for (const site of sites)
    for (const pad of sitePads(site)) {
      centers.push(new THREE.Vector2(pad.x * S, pad.y * S));
      axes.push(new THREE.Vector2(pad.x - site.pos.x, pad.y - site.pos.y).normalize());
    }
  const { length, width } = REGION.sites.pad;
  return {
    padCenters: { value: centers },
    padAxes: { value: axes },
    padHalf: { value: new THREE.Vector2((length / 2) * S, (width / 2) * S) },
    padBorder: { value: PAD_BORDER * pixel },
  };
}

function wearTexture(mask: PaintCanvas, t: Terrain): THREE.DataTexture {
  const atlas = atlasOf(t);
  const seed = t.atlas.kind === "highway" ? t.atlas.seed : ICARUS_WEAR_SEED;
  const roads = atlas.roads.map((road) => ({ points: road.points, half: wearHalf(road.width / 2) }));
  return linear(new THREE.DataTexture(paintRoadWear(mask, roads, seed), mask.size, mask.size, THREE.RGBAFormat));
}

function maskTexture(c: PaintCanvas): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(c.ctx.canvas);
  texture.flipY = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}

function imageTexture(image: RoadImage, filter: THREE.MagnificationTextureFilter, colorSpace: THREE.ColorSpace): THREE.DataTexture {
  const texture = new THREE.DataTexture(image.pixels, image.side, image.side, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = filter;
  texture.minFilter = filter === THREE.NearestFilter ? THREE.NearestMipmapNearestFilter : THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.colorSpace = colorSpace;
  texture.needsUpdate = true;
  return texture;
}
