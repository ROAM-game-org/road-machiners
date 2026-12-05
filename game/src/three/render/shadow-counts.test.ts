import { describe, expect, it } from 'vitest';
import { SESSION_SHAPES, SHADOW_TEXEL_BYTES, SPOT_SHADOW_BYTES, SPOT_SHADOW_MAPS, tileLayersOf } from '../../data/perf';
import { BEAM_SHADOW_MAP, SHADOW_BEAMS } from './daylight';
import { TILE_LAYERS } from './groundFields';
import { SITE_SHADOW_MAP, SITE_SHADOW_SLOTS } from './siteLights';

describe('the texture share pays for every shadow map and tile layer the renderer can hold', () => {
  it('counts one spot shadow map for each shadowed truck beam and site slot', () => {
    expect(SPOT_SHADOW_MAPS).toBe(SHADOW_BEAMS + SITE_SHADOW_SLOTS);
  });

  it('sizes each spot shadow map at the side the beams and site lights draw', () => {
    expect(SPOT_SHADOW_BYTES).toBe(SHADOW_TEXEL_BYTES * BEAM_SHADOW_MAP * BEAM_SHADOW_MAP);
    expect(SPOT_SHADOW_BYTES).toBe(SHADOW_TEXEL_BYTES * SITE_SHADOW_MAP * SITE_SHADOW_MAP);
  });

  it('counts every tile layer the ground builds with its block cache', () => {
    expect(tileLayersOf(SESSION_SHAPES.desktop)).toBe(TILE_LAYERS);
  });
});
