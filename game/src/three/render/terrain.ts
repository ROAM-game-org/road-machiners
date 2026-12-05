import { modeRules } from "../../sim/settings";
import { inkGround } from "./inkPaint";
import * as THREE from "three";
import { HIGHWAY } from "../../data/modes";
import { PHYSICS } from "../../data/physics";
import {
  paintCanvasOn,
  paintGroundCanvas,
  paintLandformCanvas,
  takeBakedPixels,
  TERRAIN_MARGIN,
  type PaintCanvas,
} from "../../render/groundPaint";
import { atlasOf } from "../../sim/atlas";
import { hollowSitesFor } from "../../sim/hollow-layout";
import { deckAt, railOffset, type Deck } from "../../sim/bridge";
import { MESH_STEPS, surfaceTriangles } from "../../sim/surface";
import { deckHeight, deckSegments, groundAt, groundSurface, type DeckSegment, type Terrain } from "../../sim/terrain";
import type { GroundSurface } from "../../sim/surface";
import type { World } from "../../sim/types";
import { runNow, type Piece } from "./stepped";
import { drawGround, drawnGroundPieces, landUniforms, readGroundCache, writeGroundCache, type DrawnGround, type GroundCacheUniforms } from "./groundShader";
import { NIGHT_POOLS } from "./lightPools";
import type { RenderScope } from "./scope";
import { uploadOnce } from './upload-once';
import { SESSION_SHAPES, type MemoryTierId } from '../../data/perf';
import { sessionTier } from '../memory-tier';
import { finishSteps, streamKind } from '../../perf';

const S = PHYSICS.metersPerTile;
const TEXTURE_SIDE = 2048;
const DENSITY_REFERENCE_TILES = 600;
const GROUND_PIXELS_PER_TILE = TEXTURE_SIDE / (DENSITY_REFERENCE_TILES + 2 * TERRAIN_MARGIN);
export const TERRAIN_CHUNK = 32;

export function groundSide(size: number, tier: MemoryTierId): number {
  return Math.round(fullGroundSide(size) / SESSION_SHAPES[tier].groundSideDivisor);
}

function fullGroundSide(size: number): number {
  if (size > HIGHWAY.size) return TEXTURE_SIDE;
  return GROUND_PIXELS_PER_TILE * (size + 2 * TERRAIN_MARGIN);
}

function mapCanvas(mapSize: number, side: number): PaintCanvas {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Could not get terrain canvas context");
  return paintCanvasOn(ctx, side, mapSize);
}

const groundTextures = new WeakMap<Terrain, THREE.Texture>();

export function groundTexture(w: World): THREE.Texture {
  let texture = groundTextures.get(w.terrain);
  if (!texture) {
    texture = paintTexture(w);
    groundTextures.set(w.terrain, texture);
  }
  return texture;
}

function paintTexture(w: World): THREE.Texture {
  const side = groundSide(w.size, sessionTier());
  const terrain = w.terrain;
  const baked = takeBakedPixels(terrain);
  const texture = baked ? bakedTexture(baked, side) : new THREE.CanvasTexture(paintedGroundCanvas(terrain, side));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  texture.magFilter = THREE.NearestFilter;
  const refill = baked ? () => paintedGroundPixels(terrain, side) : () => paintedGroundCanvas(terrain, side);
  return uploadOnce(texture, 'ground.baked', refill);
}

function paintedGround(terrain: Terrain, side: number): PaintCanvas {
  const c = mapCanvas(terrain.size, side);
  paintGroundCanvas(c, terrain);
  return c;
}

function paintedGroundCanvas(terrain: Terrain, side: number): HTMLCanvasElement {
  return paintedGround(terrain, side).ctx.canvas as HTMLCanvasElement;
}

function paintedGroundPixels(terrain: Terrain, side: number): { data: Uint8Array; width: number; height: number } {
  const pixels = paintedGround(terrain, side).ctx.getImageData(0, 0, side, side).data;
  return { data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength), width: side, height: side };
}

function bakedTexture(pixels: Uint8ClampedArray, side: number): THREE.DataTexture {
  const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  const texture = new THREE.DataTexture(bytes, side, side, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function landformTexture(w: World): THREE.CanvasTexture | null {
  if (!atlasOf(w.terrain).landforms) return null;
  const terrain = w.terrain;
  const side = groundSide(w.size, sessionTier());
  const texture = new THREE.CanvasTexture(landformCanvas(terrain, side));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  return uploadOnce(texture, 'ground.landform', () => landformCanvas(terrain, side));
}

function landformCanvas(terrain: Terrain, side: number): HTMLCanvasElement {
  const c = mapCanvas(terrain.size, side);
  paintLandformCanvas(c, terrain);
  return c.ctx.canvas as HTMLCanvasElement;
}

export function groundUvPerMeter(size: number): number {
  return 1 / ((size + 2 * TERRAIN_MARGIN) * S);
}

export type TerrainChunk = {
  x: number;
  y: number;
  width: number;
  depth: number;
  mesh: THREE.Mesh;
};

const DECK_FLOOR_GAP = 0.5;

export function deckFloorCap(t: Terrain, x: number, y: number): number | null {
  const on = deckAt(atlasOf(t).decks, x, y);
  return on === null ? null : deckHeight(t, on.deck, on.along) - DECK_FLOOR_GAP / S;
}

export function drawnGroundAt(t: Terrain, x: number, y: number): number {
  const h = groundAt(t, x, y);
  const cap = deckFloorCap(t, x, y);
  return cap === null ? h : Math.min(h, cap);
}

const GROUND_BAND_ROWS = 16;

export function chunkGeometry(t: Terrain, x: number, y: number, width: number, depth: number): THREE.PlaneGeometry {
  return finishSteps(chunkGeometrySteps(t, x, y, width, depth));
}

export function* chunkGeometrySteps(t: Terrain, x: number, y: number, width: number, depth: number): Generator<void, THREE.PlaneGeometry> {
  const surface = groundSurface(t);
  const cols = width * MESH_STEPS;
  const rows = depth * MESH_STEPS;
  const geo = new THREE.PlaneGeometry(width * S, depth * S, cols, rows).rotateX(-Math.PI / 2);
  for (let first = 0; first <= rows; first += GROUND_BAND_ROWS) {
    yield;
    fillGroundRows(t, surface, geo, { x, y, cols }, first, Math.min(rows, first + GROUND_BAND_ROWS - 1));
  }
  yield;
  geo.setIndex(surfaceTriangles(surface, x, y, width, depth));
  geo.computeBoundingSphere();
  return geo;
}

function fillGroundRows(t: Terrain, surface: GroundSurface, geo: THREE.PlaneGeometry, at: { x: number; y: number; cols: number }, first: number, last: number): void {
  const pos = geo.getAttribute("position");
  const normal = geo.getAttribute("normal");
  const uv = geo.getAttribute("uv");
  const span = t.size + TERRAIN_MARGIN * 2;
  const up = new THREE.Vector3();
  for (let j = first; j <= last; j++)
    for (let i = 0; i <= at.cols; i++) {
      const k = j * (at.cols + 1) + i;
      const u = at.x + i / MESH_STEPS;
      const v = at.y + j / MESH_STEPS;
      const slope = surface.slopeAt(u, v);
      pos.setXYZ(k, u * S, drawnGroundAt(t, u, v) * S, v * S);
      normal.setXYZ(k, ...up.set(-slope.x, 1, -slope.y).normalize().toArray());
      uv.setXY(k, (u + TERRAIN_MARGIN) / span, (v + TERRAIN_MARGIN) / span);
    }
}

export function groundMaterial(w: World, drawn: DrawnGround): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ map: groundTexture(w) });
  drawGround(material, drawn);
  return litGround(material);
}

export type CachedGround = { reader: THREE.MeshLambertMaterial; writer: THREE.MeshLambertMaterial; writes: DrawnGround };

export function cachedGround(w: World, writes: DrawnGround, cache: GroundCacheUniforms): CachedGround {
  const map = groundTexture(w);
  const writer = new THREE.MeshLambertMaterial({ map });
  writeGroundCache(writer, writes);
  const reader = new THREE.MeshLambertMaterial({ map });
  readGroundCache(reader, cache, landUniforms(writes.land));
  return { reader: litGround(reader), writer, writes };
}

export function drawnGroundSteps(w: World): Generator<Piece, DrawnGround> {
  return drawnGroundPieces(() => mapCanvas(w.size, TEXTURE_SIDE), w.terrain, hollowSitesFor(w), () => landformTexture(w), modeRules(w).roadEdgeLine);
}

export function drawnGroundOf(w: World): DrawnGround {
  return runNow(drawnGroundSteps(w));
}

function litGround(material: THREE.MeshLambertMaterial): THREE.MeshLambertMaterial {
  inkGround(material);
  NIGHT_POOLS.light(material);
  return material;
}

export function terrainMesh(w: World, material: THREE.MeshLambertMaterial, scope: RenderScope, onChunk: (chunk: TerrainChunk) => void): void {
  for (let y = 0; y < w.size; y += TERRAIN_CHUNK)
    for (let x = 0; x < w.size; x += TERRAIN_CHUNK) {
      const width = Math.min(TERRAIN_CHUNK, w.size - x);
      const depth = Math.min(TERRAIN_CHUNK, w.size - y);
      scope.place({ x: x + width / 2, y: y + depth / 2 }, Math.hypot(width, depth) / 2, { steps: () => groundChunkSteps(w.terrain, material, { x, y, width, depth }, onChunk) });
    }
  for (const deck of atlasOf(w.terrain).decks.decks) deckPick(w.terrain, deck, scope);
}

type ChunkArea = { x: number; y: number; width: number; depth: number };

function* groundChunkSteps(t: Terrain, material: THREE.MeshLambertMaterial, area: ChunkArea, onChunk: (chunk: TerrainChunk) => void): Generator<void, THREE.Object3D> {
  const mesh = new THREE.Mesh(yield* chunkGeometrySteps(t, area.x, area.y, area.width, area.depth), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  yield;
  onChunk({ ...area, mesh });
  return streamKind('ground', mesh);
}

function deckPick(t: Terrain, deck: Deck, scope: RenderScope): void {
  for (const seg of deckSegments(t, deck)) piecePick(deck, seg, scope);
}

function piecePick(deck: Deck, seg: DeckSegment, scope: RenderScope): void {
  const { h0, h1 } = seg;
  const [a0, a1, b0, b1] = [-1, 1].flatMap((side) => {
    const off = railOffset(deck.axis, deck.width, side);
    return [{ x: seg.from.x + off.x, y: seg.from.y + off.y }, { x: seg.to.x + off.x, y: seg.to.y + off.y }];
  });
  const corners = [[a0, h0], [a1, h1], [b1, h1], [b0, h0]] as const;
  const geo = new THREE.BufferGeometry()
    .setAttribute("position", new THREE.Float32BufferAttribute(corners.flatMap(([p, h]) => [p.x * S, h * S, p.y * S]), 3))
    .setIndex([0, 1, 2, 0, 2, 3]);
  geo.computeBoundingSphere();
  const mid = { x: (a0.x + b1.x) / 2, y: (a0.y + b1.y) / 2 };
  scope.place(mid, seg.length / 2, () => {
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.visible = false;
    return streamKind('pick', mesh);
  });
}
