import { beforeAll, describe, expect, it } from 'vitest';
import RAIDER_POSTS_FILE from '../data/raider-posts.json';
import { START_KITS } from '../data/start';
import { TEST_MAP } from '../test/map';
import { deriveRaiderPosts, raiderPosts } from './raider-threat';
import { defaultSetup } from './settings';
import type { World } from './types';
import { newWorld } from './world';

let world: World;

beforeAll(() => {
  world = newWorld(1, START_KITS.standard, TEST_MAP, defaultSetup('roaming'), false);
});

describe('baked raider posts', () => {
  it('are baked for the committed map', () => {
    expect(RAIDER_POSTS_FILE.mapHash, 'raider-posts.json is for another map. Run npm run old-spots.').toBe(TEST_MAP.hash);
  });

  it('are the posts the derivation finds now', () => {
    expect(RAIDER_POSTS_FILE.posts, 'raider-posts.json is stale. Run npm run old-spots.').toEqual(deriveRaiderPosts(world));
  });

  it('are what a world on the committed map reads, with no derivation', () => {
    const bare = { ...world, terrain: { ...world.terrain }, obstacles: [], broken: [] };
    expect(raiderPosts(bare)).toEqual(RAIDER_POSTS_FILE.posts);
  });
});
