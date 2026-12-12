import type { MemoryCategory } from '../memory-ledger';

const LONE_THINK_EVERY = 4;

export const PERF = {
  liveMargin: 40,
  farFireReachInRanges: 2,
  lone: { every: LONE_THINK_EVERY, playerReach: 300 },
  stream: { budgetMs: 4, leadTiles: 32 },
  boot: { modelsAtOnce: 6, compileSliceMs: 50 },
  routes: { idleSliceMs: 8 },
  autoScale: { factors: [1, 0.85, 0.7, 0.5], windowMs: 1000, minFrames: 20, slowestFrameMs: 1000 / 60, gpuBoundShare: 0.75, raiseRoomShare: 0.6, holdMs: 30_000, pendingQueriesLimit: 30 },
};

export type MemoryTierId = 'desktop' | 'handheld' | 'lean' | 'floor';

export const START_TRIES = 3;

export const SHAPE_LADDER: readonly MemoryTierId[] = ['desktop', 'handheld', 'lean', 'floor'];

export type ShadowCap = 1024 | 2048 | 4096;

export type ShadowDefault = 'full' | 'low';

export type ReferenceScreen = { width: number; height: number; pixelRatio: number };

export type SessionShape = {
  groundSideDivisor: 1 | 2 | 4;
  shadowDefault: ShadowDefault;
  shadowCap: ShadowCap;
  pixelRatioCap: number;
  combatKit: boolean;
  musicShelf: boolean;
  multisample: boolean;
  spotShadows: boolean;
  groundBlocks: boolean;
  budgetsMb: Record<MemoryCategory, number>;
  untrackedMb: number;
  heapMb: number;
  longTaskMs: number;
  referenceScreen: ReferenceScreen;
};

export type HandheldKill = { build: string; report: number; step: string; totalMb: number };

const UNTRACKED_MB = 64;
const HEAP_MB = 1188;
const LONG_TASK_MS = 4500;
const HANDHELD_BUDGETS_MB: Record<MemoryCategory, number> = { gpu: 600, arrays: 250, sound: 300, worker: 250 };
const PHONE_SCREEN: ReferenceScreen = { width: 844, height: 390, pixelRatio: 2 };
export const CANVAS_SAMPLES = 4;
export const MUSIC_TRACKS_IN_A_SWAP = 2;

export const SESSION_SHAPES: Record<MemoryTierId, SessionShape> = {
  desktop: {
    groundSideDivisor: 1,
    shadowDefault: 'full',
    shadowCap: 4096,
    pixelRatioCap: Infinity,
    combatKit: true,
    musicShelf: true,
    multisample: true,
    spotShadows: true,
    groundBlocks: true,
    budgetsMb: { gpu: 600, arrays: 300, sound: 300, worker: 250 },
    untrackedMb: UNTRACKED_MB,
    heapMb: HEAP_MB,
    longTaskMs: LONG_TASK_MS,
    referenceScreen: { width: 1280, height: 720, pixelRatio: 1 },
  },
  handheld: {
    groundSideDivisor: 2,
    shadowDefault: 'low',
    shadowCap: 2048,
    pixelRatioCap: 2,
    combatKit: true,
    musicShelf: true,
    multisample: true,
    spotShadows: true,
    groundBlocks: true,
    budgetsMb: HANDHELD_BUDGETS_MB,
    untrackedMb: UNTRACKED_MB,
    heapMb: HEAP_MB,
    longTaskMs: LONG_TASK_MS,
    referenceScreen: PHONE_SCREEN,
  },
  lean: {
    groundSideDivisor: 2,
    shadowDefault: 'low',
    shadowCap: 1024,
    pixelRatioCap: 1,
    combatKit: false,
    musicShelf: true,
    multisample: true,
    spotShadows: false,
    groundBlocks: true,
    budgetsMb: HANDHELD_BUDGETS_MB,
    untrackedMb: UNTRACKED_MB,
    heapMb: HEAP_MB,
    longTaskMs: LONG_TASK_MS,
    referenceScreen: PHONE_SCREEN,
  },
  floor: {
    groundSideDivisor: 4,
    shadowDefault: 'low',
    shadowCap: 1024,
    pixelRatioCap: 1,
    combatKit: false,
    musicShelf: false,
    multisample: false,
    spotShadows: false,
    groundBlocks: false,
    budgetsMb: HANDHELD_BUDGETS_MB,
    untrackedMb: UNTRACKED_MB,
    heapMb: HEAP_MB,
    longTaskMs: LONG_TASK_MS,
    referenceScreen: PHONE_SCREEN,
  },
};

export const SESSION_MARKS = [
  'loading physics and models',
  'loading the map',
  'loading the save',
  'building the renderer',
  'reading the ground cache',
  'baking the ground',
  'painting the ground texture',
  'reading the ground looks',
  'painting the road mask',
  'blending the ground surround',
  'building the road field',
  'building the ground tiles',
  'painting the landforms',
  'shaping the land',
  'building the crest',
  'starting the game',
  'building the scopes',
  'building the ground material',
  'building the fog',
  'building the site lights',
  'placing the props',
  'placing the scatter',
  'building the first cells',
  'building the HUD',
  'painting the minimap',
  'uploading',
  'compiling the shaders',
  'placing the first view',
  'drawing the ground cache',
  'drawing the first frame',
  'running',
  'blocks filled',
] as const;

export type SessionMark = (typeof SESSION_MARKS)[number];

export type ShareUnit = 'tile' | 'tileLayer' | 'corner' | 'groundTexel' | 'screenPixel' | 'samplePixel' | 'shadowTexel' | 'spotShadowMap' | 'songSecond' | 'musicTrack' | 'fixed';

export type ShareTerm = { per: ShareUnit; bytes: number };

export type MemoryShare = ShareTerm & { category: MemoryCategory; also?: readonly ShareTerm[]; from: SessionMark; to: SessionMark | 'end' };

const MIB = 1024 * 1024;
const PORTRAIT_TARGETS_BYTES = 11 * MIB;
const BLOCK_TILE_LAYERS = 3;
export const SPOT_SHADOW_MAPS = 6;
const SPOT_SHADOW_SIDE = 1024;
export const SHADOW_TEXEL_BYTES = 8;
export const SPOT_SHADOW_BYTES = SHADOW_TEXEL_BYTES * SPOT_SHADOW_SIDE * SPOT_SHADOW_SIDE;

export function tileLayersOf(shape: SessionShape): 1 | typeof BLOCK_TILE_LAYERS {
  return shape.groundBlocks ? BLOCK_TILE_LAYERS : 1;
}
const MIPPED = 4 / 3;
const ROAD_PICTURE_BYTES = 2048 * 2048 * 4;
const ROAD_DETAIL_BYTES = 256 * 256 * 4;
const ROAD_TONE_BYTES = 0.03 * MIB;
const POOL_PICTURE_BYTES = 4 * MIB;
const DECODED_BYTES_PER_SECOND = 48000 * 2 * 4;
export const LONGEST_MUSIC_TRACK_S = 92;

export const NAV_CACHE_BYTES = 64 * MIB;
export const NAV_REQUEST_BYTES = 20 * MIB;
export const NAV_GROUND_BYTES_PER_TILE = 31;

export const MEMORY_SHARES: Record<string, MemoryShare> = {
  'gpu.canvas': { category: 'gpu', per: 'samplePixel', bytes: 36 / CANVAS_SAMPLES, from: 'loading physics and models', to: 'end' },
  'gpu.targets': { category: 'gpu', per: 'fixed', bytes: PORTRAIT_TARGETS_BYTES, also: [{ per: 'screenPixel', bytes: 7 }, { per: 'samplePixel', bytes: 8 }], from: 'building the renderer', to: 'end' },
  'gpu.textures': { category: 'gpu', per: 'fixed', bytes: 28 * MIB, also: [{ per: 'screenPixel', bytes: 56 }, { per: 'shadowTexel', bytes: SHADOW_TEXEL_BYTES }, { per: 'spotShadowMap', bytes: SPOT_SHADOW_BYTES }], from: 'building the renderer', to: 'end' },
  'gpu.buffers': { category: 'gpu', per: 'fixed', bytes: 40 * MIB, from: 'building the renderer', to: 'end' },
  'ground.baked': { category: 'gpu', per: 'groundTexel', bytes: 4 * MIPPED, from: 'painting the ground texture', to: 'end' },
  'ground.roadMask': { category: 'gpu', per: 'fixed', bytes: ROAD_PICTURE_BYTES, from: 'painting the road mask', to: 'end' },
  'ground.surround': { category: 'gpu', per: 'tile', bytes: 2, from: 'blending the ground surround', to: 'end' },
  'ground.roadField': { category: 'gpu', per: 'corner', bytes: 16, from: 'building the road field', to: 'end' },
  'ground.roadWear': { category: 'gpu', per: 'fixed', bytes: ROAD_PICTURE_BYTES, from: 'building the road field', to: 'end' },
  'ground.roadDetail': { category: 'gpu', per: 'fixed', bytes: ROAD_DETAIL_BYTES * MIPPED, from: 'uploading', to: 'end' },
  'ground.roadTone': { category: 'gpu', per: 'fixed', bytes: ROAD_TONE_BYTES, from: 'uploading', to: 'end' },
  'ground.tiles': { category: 'gpu', per: 'tileLayer', bytes: 4, from: 'building the ground tiles', to: 'end' },
  'ground.landform': { category: 'gpu', per: 'groundTexel', bytes: 4 * MIPPED, from: 'painting the landforms', to: 'end' },
  'ground.halfslopes': { category: 'gpu', per: 'corner', bytes: 4, from: 'shaping the land', to: 'end' },
  'ground.crest': { category: 'gpu', per: 'corner', bytes: 8, from: 'building the crest', to: 'end' },
  'lights.pools': { category: 'gpu', per: 'fixed', bytes: POOL_PICTURE_BYTES, from: 'uploading', to: 'end' },
  'ground.bake.unsaved': { category: 'arrays', per: 'groundTexel', bytes: 4, from: 'baking the ground', to: 'end' },
  'ground.baked.copy': { category: 'arrays', per: 'groundTexel', bytes: 4, from: 'painting the ground texture', to: 'painting the ground texture' },
  'ground.looks': { category: 'arrays', per: 'tile', bytes: 2, from: 'reading the ground cache', to: 'end' },
  'ground.glass': { category: 'arrays', per: 'tile', bytes: 1, from: 'reading the ground cache', to: 'end' },
  'ground.yard': { category: 'arrays', per: 'tile', bytes: 5, from: 'reading the ground looks', to: 'end' },
  'ground.roadMask.copy': { category: 'arrays', per: 'fixed', bytes: ROAD_PICTURE_BYTES, from: 'painting the road mask', to: 'building the road field' },
  'ground.tiles.copy': { category: 'arrays', per: 'tileLayer', bytes: 4, from: 'building the ground tiles', to: 'blocks filled' },
  'ground.surround.copy': { category: 'arrays', per: 'tile', bytes: 2, from: 'blending the ground surround', to: 'blending the ground surround' },
  'ground.roadBake': { category: 'arrays', per: 'corner', bytes: 18, from: 'building the road field', to: 'building the road field' },
  'ground.roadField.copy': { category: 'arrays', per: 'corner', bytes: 16, from: 'building the road field', to: 'building the road field' },
  'ground.roadWear.copy': { category: 'arrays', per: 'fixed', bytes: ROAD_PICTURE_BYTES, from: 'building the road field', to: 'building the road field' },
  'ground.roadDetail.copy': { category: 'arrays', per: 'fixed', bytes: ROAD_DETAIL_BYTES, from: 'building the road field', to: 'end' },
  'ground.roadTone.copy': { category: 'arrays', per: 'fixed', bytes: ROAD_TONE_BYTES, from: 'building the road field', to: 'end' },
  'ground.landform.copy': { category: 'arrays', per: 'groundTexel', bytes: 4, from: 'painting the landforms', to: 'painting the landforms' },
  'ground.landformForm': { category: 'arrays', per: 'corner', bytes: 4, from: 'shaping the land', to: 'end' },
  'ground.halfslopes.copy': { category: 'arrays', per: 'corner', bytes: 4, from: 'shaping the land', to: 'shaping the land' },
  'ground.crest.copy': { category: 'arrays', per: 'corner', bytes: 8, from: 'building the crest', to: 'building the crest' },
  'world.explored': { category: 'arrays', per: 'tile', bytes: 1, from: 'building the fog', to: 'end' },
  'fog.grids': { category: 'arrays', per: 'tile', bytes: 4, from: 'building the fog', to: 'end' },
  'lights.pools.map': { category: 'arrays', per: 'fixed', bytes: 16 * MIB, from: 'building the site lights', to: 'end' },
  'lights.pools.copy': { category: 'arrays', per: 'fixed', bytes: POOL_PICTURE_BYTES, from: 'building the site lights', to: 'end' },
  'scatter.tiles': { category: 'arrays', per: 'tile', bytes: 2, from: 'placing the scatter', to: 'end' },
  'geometry.copy': { category: 'arrays', per: 'fixed', bytes: 44 * MIB, from: 'building the scopes', to: 'end' },
  'page.terrain': { category: 'arrays', per: 'tile', bytes: 18, from: 'running', to: 'end' },
  'phys.snapshot': { category: 'arrays', per: 'corner', bytes: 4, from: 'running', to: 'end' },
  'sound.bank': { category: 'sound', per: 'fixed', bytes: 37 * MIB, from: 'loading physics and models', to: 'end' },
  'sound.music': { category: 'sound', per: 'musicTrack', bytes: LONGEST_MUSIC_TRACK_S * DECODED_BYTES_PER_SECOND, from: 'loading physics and models', to: 'end' },
  'music.kit': { category: 'sound', per: 'songSecond', bytes: 0.71 * MIB, from: 'running', to: 'end' },
  'worker.bake': { category: 'worker', per: 'groundTexel', bytes: 8, from: 'baking the ground', to: 'baking the ground' },
  'worker.terrain': { category: 'worker', per: 'tile', bytes: 18, from: 'running', to: 'end' },
  'worker.nav': { category: 'worker', per: 'tile', bytes: NAV_GROUND_BYTES_PER_TILE, also: [{ per: 'fixed', bytes: NAV_CACHE_BYTES + NAV_REQUEST_BYTES }], from: 'running', to: 'end' },
};

export const HANDHELD_KILLS: readonly HandheldKill[] = [];

export const HANDHELD_LIMIT_SHARE = 0.8;
