import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { World } from '../../sim/types';
import { FogView } from './fog';
import { MESH_STEPS } from '../../sim/surface';
import { SightLimit } from './scope';
import { TERRAIN_CHUNK, type TerrainChunk } from './terrain';
import { memory } from '../../memory-ledger';

const SIZE = 70;

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function fogWorld(visible: number[], explored: Uint8Array): World {
  const heights = Array.from({ length: (SIZE + 1) ** 2 }, (_, i) => (i % 7) * 0.1);
  return { size: SIZE, terrain: { size: SIZE, heights, types: [] }, player: { visible, explored } } as unknown as World;
}

function groundChunks(): TerrainChunk[] {
  const material = new THREE.MeshLambertMaterial();
  const out: TerrainChunk[] = [];
  for (let y = 0; y < SIZE; y += TERRAIN_CHUNK) for (let x = 0; x < SIZE; x += TERRAIN_CHUNK) {
    const width = Math.min(TERRAIN_CHUNK, SIZE - x);
    const depth = Math.min(TERRAIN_CHUNK, SIZE - y);
    out.push({ x, y, width, depth, mesh: new THREE.Mesh(new THREE.PlaneGeometry(1, 1, width, depth), material) });
  }
  if (out.length !== 9) throw new Error(`Expected 9 ground chunks, found ${out.length}`);
  return out;
}

function fogOn(world: World, ground: TerrainChunk[], limit: SightLimit, props: readonly number[]): FogView {
  const view = new FogView(world, ground[0].mesh.material as THREE.MeshLambertMaterial, limit, props);
  for (const chunk of ground) view.attach(chunk);
  return view;
}

function lookAttributes(ground: TerrainChunk[]): THREE.BufferAttribute[] {
  return ground.map((g) => g.mesh.geometry.getAttribute('fogLook') as THREE.BufferAttribute);
}

function looks(ground: TerrainChunk[]): number[][] {
  return lookAttributes(ground).map((a) => Array.from(a.array as Float32Array));
}

function fresh(world: World): number[][] {
  const ground = groundChunks();
  fogOn(world, ground, new SightLimit(SIZE), []);
  return looks(ground);
}

function disk(cx: number, cy: number, r: number): number[] {
  const out: number[] = [];
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (Math.hypot(x - cx, y - cy) <= r) out.push(y * SIZE + x);
  return out;
}

describe('fog diff update', () => {
  it('matches a full recompute after random vision changes', () => {
    const rnd = random(3);
    const explored = new Uint8Array(SIZE * SIZE);
    const ground = groundChunks();
    const view = new FogView(fogWorld([], explored.slice()), ground[0].mesh.material as THREE.MeshLambertMaterial, new SightLimit(SIZE), []);
    const late = ground.slice(7);
    for (const chunk of ground.slice(0, 7)) view.attach(chunk);
    for (let step = 0; step < 40; step++) {
      const visible = disk(rnd() * SIZE, rnd() * SIZE, 1 + rnd() * 12);
      for (const t of visible) explored[t] = 1;
      if (step % 2 === 1 && step % 5 === 4) for (let i = 0; i < 50; i++) explored[Math.floor(rnd() * SIZE * SIZE)] = 0;
      if (step % 2 === 1 && step % 7 === 6) explored.fill(1, rnd() * SIZE * SIZE, rnd() * SIZE * SIZE);
      const world = fogWorld(visible, explored.slice());
      if (step % 2 === 0) view.updateSight(world, []);
      else view.update(world, []);
      if (step === 10) for (const chunk of late) view.attach(chunk);
      if (step >= 10) expect(looks(ground)).toEqual(fresh(world));
    }
  });

  it('a sight change inside one chunk uploads only its rows', () => {
    const explored = new Uint8Array(SIZE * SIZE).fill(1);
    const ground = groundChunks();
    const view = fogOn(fogWorld([40 * SIZE + 40], explored), ground, new SightLimit(SIZE), []);
    for (const a of lookAttributes(ground)) a.clearUpdateRanges();
    const world = fogWorld([40 * SIZE + 40, 41 * SIZE + 40], explored);
    view.updateSight(world, []);
    const ranges = lookAttributes(ground).map((a) => a.updateRanges);
    expect(ranges.filter((r) => r.length > 0).length).toBe(1);
    const row = TERRAIN_CHUNK * MESH_STEPS + 1;
    const middle = ranges[4];
    expect(middle).toEqual([{ start: 8 * MESH_STEPS * row * 2, count: 3 * MESH_STEPS * row * 2 }]);
    expect(looks(ground)).toEqual(fresh(world));
  });

  it('an unchanged sight writes nothing', () => {
    const explored = new Uint8Array(SIZE * SIZE);
    const ground = groundChunks();
    const view = fogOn(fogWorld(disk(20, 20, 5), explored), ground, new SightLimit(SIZE), []);
    for (const a of lookAttributes(ground)) a.clearUpdateRanges();
    const before = looks(ground);
    const versions = lookAttributes(ground).map((a) => a.version);
    view.updateSight(fogWorld(disk(20, 20, 5), explored), []);
    expect(lookAttributes(ground).flatMap((a) => a.updateRanges)).toEqual([]);
    expect(lookAttributes(ground).map((a) => a.version)).toEqual(versions);
    expect(looks(ground)).toEqual(before);
  });

  it('greys tiles a chart reveals out of sight', () => {
    const explored = new Uint8Array(SIZE * SIZE);
    const ground = groundChunks();
    const view = fogOn(fogWorld(disk(5, 5, 3), explored.slice()), ground, new SightLimit(SIZE), []);
    for (let y = 40; y < 50; y++) explored.fill(1, y * SIZE + 41, y * SIZE + 53);
    const world = fogWorld(disk(5, 5, 3), explored.slice());
    view.update(world, []);
    expect(looks(ground)).toEqual(fresh(world));
  });

  it('dirties neighbouring chunks when a tile on a chunk border changes', () => {
    const explored = new Uint8Array(SIZE * SIZE);
    const ground = groundChunks();
    const view = fogOn(fogWorld([], explored), ground, new SightLimit(SIZE), []);
    for (const [x, y] of [[31, 31], [32, 32], [31, 32], [63, 0], [64, 69], [0, 31]]) {
      const world = fogWorld([y * SIZE + x], explored);
      view.update(world, []);
      expect(looks(ground)).toEqual(fresh(world));
    }
  });

  it('leaves chunks without changed tiles untouched', () => {
    const explored = new Uint8Array(SIZE * SIZE);
    const ground = groundChunks();
    const view = fogOn(fogWorld([], explored), ground, new SightLimit(SIZE), []);
    const before = lookAttributes(ground).map((a) => a.version);
    view.update(fogWorld(disk(5, 5, 3), explored), []);
    const changed = lookAttributes(ground).map((a, i) => a.version !== before[i]);
    expect(changed.filter(Boolean).length).toBe(1);
  });

  it('hands the props the rule tiles and the seen-prop tiles, and the ground fog only the rule tiles', () => {
    const explored = new Uint8Array(SIZE * SIZE);
    const limit = new SightLimit(SIZE);
    const shown: number[][] = [];
    const showVisible = limit.showVisible.bind(limit);
    vi.spyOn(limit, 'showVisible').mockImplementation((tiles) => {
      const all = [...tiles];
      shown.push(all);
      showVisible(all);
    });
    const ground = groundChunks();
    const rule = disk(5, 5, 3);
    const view = fogOn(fogWorld(rule, explored.slice()), ground, limit, []);
    const props = [40 * SIZE + 40, 40 * SIZE + 41];
    view.update(fogWorld(rule, explored.slice()), props);

    expect(shown.at(-1)).toEqual([...rule, ...props]);
    expect(looks(ground)).toEqual(fresh(fogWorld(rule, explored.slice())));
  });

  it('gives a chunk attached after vision changes the same look as one attached at the start', () => {
    const explored = new Uint8Array(SIZE * SIZE);
    const ground = groundChunks();
    const view = new FogView(fogWorld(disk(5, 5, 3), explored.slice()), ground[0].mesh.material as THREE.MeshLambertMaterial, new SightLimit(SIZE), []);
    view.attach(ground[0]);
    for (let y = 30; y < 50; y++) explored.fill(1, y * SIZE + 20, y * SIZE + 60);
    const world = fogWorld(disk(40, 40, 6), explored.slice());
    view.update(world, []);
    for (const chunk of ground.slice(1)) view.attach(chunk);
    expect(looks(ground)).toEqual(fresh(world));
  });

  it('rejects a seen-prop tile outside the map', () => {
    const view = fogOn(fogWorld([], new Uint8Array(SIZE * SIZE)), groundChunks(), new SightLimit(SIZE), []);
    expect(() => view.update(fogWorld([], new Uint8Array(SIZE * SIZE)), [SIZE * SIZE])).toThrow('outside');
  });
});

describe('the explored grid the fog holds', () => {
  it('lets go of the grid it held when a turn hands it a new one, so the ledger counts one grid', () => {
    const ground = groundChunks();
    const first = new Uint8Array(SIZE * SIZE);
    const view = fogOn(fogWorld([], first), ground, new SightLimit(SIZE), []);
    const second = first.slice();
    view.update(fogWorld([], second), []);

    expect([memory.isHeld(first), memory.isHeld(second)]).toEqual([false, true]);
    memory.release(second);
  });

  it('holds one grid through a turn that shows the playback copy before the new world', () => {
    const ground = groundChunks();
    const first = new Uint8Array(SIZE * SIZE);
    const view = fogOn(fogWorld([], first), ground, new SightLimit(SIZE), []);
    const playback = first.slice();
    const after = first.slice();
    view.updateSight(fogWorld([], playback), []);
    view.update(fogWorld([], after), []);

    expect([first, playback, after].map((grid) => memory.isHeld(grid))).toEqual([false, false, true]);
    memory.release(after);
  });

  it('keeps a grid it did not take, since another owner holds it', () => {
    const ground = groundChunks();
    const first = new Uint8Array(SIZE * SIZE);
    memory.hold('test.explored', 'arrays', first, first.byteLength);
    const view = fogOn(fogWorld([], first), ground, new SightLimit(SIZE), []);
    const second = first.slice();
    view.update(fogWorld([], second), []);

    expect(memory.isHeld(first)).toBe(true);
    memory.release(first);
    memory.release(second);
  });
});
