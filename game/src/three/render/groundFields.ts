import * as THREE from "three";
import { HIGHWAY } from "../../data/modes";
import { PHYSICS } from "../../data/physics";
import { REGION } from "../../data/region";
import { glassOf,GROUND_MATERIAL_IDS, groundLooks, groundMaterialIndex, LOOK_DESERT, LOOK_NAMES, shownLooks, type PaintCanvas } from "../../render/groundPaint";
import { sampleCornerSteps, seamFieldSteps, type CornerField, type SeamField } from "../../render/roadSeams";
import { RoadSurface } from "../../render/roadSurface";
import { paintRoadWearSteps } from "../../render/roadWear";
import { paintRoadDetail, paintRoadMask, paintRoadTone, roadRuns, ROAD_DETAIL_SIDE, ROAD_TONE_PIXELS, ROAD_TONE_SIDE, type RoadHole, type RoadImage, type RoadRun } from "../../render/roadPaint";
import { atlasOf, atlasSites } from "../../sim/atlas";
import { dist, type Vec } from "../../sim/vec";
import { fromRoad } from "../../sim/highway";
import { windowCraters } from "../../sim/road-hazards";
import { sitePads, type Site } from "../../sim/sites";
import type { Terrain } from "../../sim/terrain";
import { fieldTurns } from "./groundFieldTurns";
import { sliced } from "./stepped";
import { finishSteps } from "../../perf";
import { memory } from "../../memory-ledger";
import { keepUntil, ownTexture, releaseCopy, uploadOnce } from './upload-once';
import { SURROUND_CELL_TILES, surroundTexture } from "./groundSurround";
import { sessionShape } from "../memory-tier";

const S = PHYSICS.metersPerTile;
const PIXEL_SPLIT = 3;
const PAD_BORDER = 2;
const ROAD_FIELD_REACH = 10;
const SEAM_CAP = 12;
const ICARUS_WEAR_SEED = 1877;
const TILE_MATERIAL = 0;
const TILE_DESERT = 1;
const TILE_GLASS = 2;
const TILE_FIELD_TURN = 3;
export const TILE_LAYER = { tiles: 0, blockLead: 1, blockRest: 2 } as const;
export const TILE_LAYERS = Object.keys(TILE_LAYER).length;
export const BLOCK_SIDE = 4;
export const BLOCK_SLOTS = 3;
export const BLOCK_COUNT_SHIFT = 5;
const BLOCK_ROWS_PER_TASK = 32;

export function* groundFieldPieces(newMask: () => PaintCanvas, t: Terrain, shelters: readonly Site[]) {
  yield "painting the road mask";
  const mask = paintedMask(newMask, t);
  const roadMask = uploadOnce(keepUntil(maskTexture(mask)), 'ground.roadMask', () => paintedMask(newMask, t).ctx.canvas);
  const pixel = S / mask.res / PIXEL_SPLIT;
  yield "blending the ground surround";
  const materials = materialsOf(t);
  const surround = uploadOnce(surroundTexture(materials, t.size), 'ground.surround', () => surroundTexture(materialsOf(t), t.size).image);
  yield "building the road field";
  holdBake(yield* sliced(roadBakeSteps(t)));
  const roadField = uploadOnce(roadFieldTexture(t), 'ground.roadField', () => roadFieldTexture(t).image);
  const roadWear = uploadOnce(yield* sliced(wearTextureSteps(mask, t)), 'ground.roadWear', () => finishSteps(wearTextureSteps(paintedMask(newMask, t), t)).image);
  releaseCopy(roadMask);
  yield "building the ground tiles";
  const tiles = tileTexture(t, materials, sessionShape().groundBlocks);
  const uniforms = {
    roadMask: { value: roadMask },
    roadDetail: { value: ownTexture(imageTexture(paintRoadDetail(), THREE.NearestFilter, THREE.SRGBColorSpace), 'ground.roadDetail') },
    roadTone: { value: ownTexture(imageTexture(paintRoadTone(), THREE.LinearFilter, THREE.NoColorSpace), 'ground.roadTone') },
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
    roadWear: { value: roadWear },
  };
  return { uniforms, tilesFilled: tiles.filled };
}

const MATERIAL_OF_LOOK = Uint8Array.from(LOOK_NAMES, groundMaterialIndex);

function paintedMask(newMask: () => PaintCanvas, t: Terrain): PaintCanvas {
  const mask = newMask();
  paintRoadMask(mask, atlasOf(t), roadHoles(t));
  return mask;
}

function materialsOf(t: Terrain): Uint8Array {
  return Uint8Array.from(shownLooks(t), (code) => MATERIAL_OF_LOOK[code]);
}

function roadHoles(t: Terrain): RoadHole[] {
  const key = t.atlas;
  if (key.kind !== "highway") return [];
  const inset = HIGHWAY.road.paint.holeInset;
  return windowCraters(key.seed, key.window).map((c) => ({ pos: fromRoad(key.seed, key.window, c.at.n, c.at.u), radius: Math.max(inset, c.radius - inset) }));
}

function tileData(t: Terrain, materials: Uint8Array, layers: number): Uint8Array {
  const shown = shownLooks(t);
  const data = new Uint8Array(t.size * t.size * 4 * layers);
  const look = groundLooks(t);
  const glass = glassOf(t);
  const turns = fieldTurns(shown, t.size);
  for (let tile = 0; tile < shown.length; tile++) {
    data[tile * 4 + TILE_MATERIAL] = materials[tile];
    data[tile * 4 + TILE_DESERT] = Math.round(LOOK_DESERT[look[tile]] * 255);
    data[tile * 4 + TILE_GLASS] = glass[tile];
    data[tile * 4 + TILE_FIELD_TURN] = turns[tile];
  }
  return data;
}

function blockWriterOn(materials: Uint8Array, side: number, data: Uint8Array): (fromRow: number, toRow: number) => void {
  const layer = side * side * 4;
  return blockWriter(materials, side, data.subarray(layer * TILE_LAYER.blockLead, layer * TILE_LAYER.blockRest), data.subarray(layer * TILE_LAYER.blockRest));
}

function filledTileImage(t: Terrain, blocks: boolean): { data: Uint8Array; width: number; height: number; depth: number } {
  const materials = materialsOf(t);
  const layers = tileLayerCount(blocks);
  const data = tileData(t, materials, layers);
  if (blocks) blockWriterOn(materials, t.size, data)(0, t.size);
  return { data, width: t.size, height: t.size, depth: layers };
}

function tileLayerCount(blocks: boolean): number {
  return blocks ? TILE_LAYERS : 1;
}

export type TileTexture = { texture: THREE.DataArrayTexture; ready: { value: boolean }; filled: Promise<void> };

export function tileTexture(t: Terrain, materials: Uint8Array, blocks: boolean): TileTexture {
  const data = tileData(t, materials, tileLayerCount(blocks));
  const texture = linear(new THREE.DataArrayTexture(data, t.size, t.size, tileLayerCount(blocks)));
  const ready = { value: false };
  if (!blocks) return { texture: uploadOnce(texture, 'ground.tiles', () => filledTileImage(t, false)), ready, filled: Promise.resolve() };
  uploadOnce(keepUntil(texture), 'ground.tiles', () => filledTileImage(t, true));
  const filled = fillBlocksLater(materials, t.size, texture, ready);
  filled.catch(() => undefined);
  return { texture, ready, filled };
}

function fillBlocksLater(materials: Uint8Array, side: number, texture: THREE.DataArrayTexture, ready: { value: boolean }): Promise<void> {
  const write = blockWriterOn(materials, side, texture.image.data as Uint8Array);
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
        releaseCopy(texture);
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

type RoadBake = { runs: RoadRun[]; surface: RoadSurface; corners: CornerField; seams: SeamField };

const bakes = new WeakMap<Terrain, RoadBake>();

function bakeBytes(bake: RoadBake): number {
  const { union, along, across, owner } = bake.corners;
  return union.byteLength + along.byteLength + across.byteLength + owner.byteLength + bake.seams.distance.byteLength;
}

function holdBake(bake: RoadBake): void {
  if (!memory.isHeld(bake)) memory.hold('ground.roadBake', 'arrays', bake, bakeBytes(bake));
}

function forgetBake(t: Terrain): void {
  const bake = bakes.get(t);
  if (bake && memory.isHeld(bake)) memory.release(bake);
  bakes.delete(t);
}

export function roadBakeOf(t: Terrain): RoadBake {
  return finishSteps(roadBakeSteps(t));
}

function* roadBakeSteps(t: Terrain): Generator<void, RoadBake> {
  const held = bakes.get(t);
  if (held) return held;
  const runs = roadRuns(atlasOf(t));
  const surface = new RoadSurface(runs);
  const corners = yield* sampleCornerSteps(surface, t.size + 1, ROAD_FIELD_REACH);
  const bake = { runs, surface, corners, seams: yield* seamFieldSteps(corners, SEAM_CAP) };
  bakes.set(t, bake);
  return bake;
}

export function roadFieldTexture(t: Terrain): THREE.DataTexture {
  const side = t.size + 1;
  const { corners } = roadBakeOf(t);
  const data = new Float32Array(side * side * 4);
  for (let i = 0; i < side * side; i++) {
    data[i * 4] = corners.union[i];
    data[i * 4 + 1] = corners.along[i];
    data[i * 4 + 2] = corners.across[i];
    data[i * 4 + 3] = t.heights[i];
  }
  return linear(new THREE.DataTexture(data, side, side, THREE.RGBAFormat, THREE.FloatType));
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

function* wearTextureSteps(mask: PaintCanvas, t: Terrain): Generator<void, THREE.DataTexture> {
  const seed = t.atlas.kind === "highway" ? t.atlas.seed : ICARUS_WEAR_SEED;
  const { runs, surface, seams } = roadBakeOf(t);
  const pixels = yield* paintRoadWearSteps(mask, runs, surface, seams, seed);
  forgetBake(t);
  return linear(new THREE.DataTexture(pixels, mask.size, mask.size, THREE.RGBAFormat));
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
