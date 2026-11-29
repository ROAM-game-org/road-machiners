import { describe, expect, it } from 'vitest';
import { HIGHWAY_SCENE, highwayHostiles, highwaySceneCheck, lateStretchWorld } from './highway-scene';

describe('the late-stretch highway scene', () => {
  it('reaches the stretch through the run and holds a fight of at least four hostiles, the same on every build', () => {
    const world = lateStretchWorld(HIGHWAY_SCENE.seed, HIGHWAY_SCENE.stretch);
    const again = lateStretchWorld(HIGHWAY_SCENE.seed, HIGHWAY_SCENE.stretch);

    expect(world.chaosHighway?.window).toBe(HIGHWAY_SCENE.stretch - 1);
    expect(world.chaosHighway?.outposts.map((o) => o.milestone)).toEqual([HIGHWAY_SCENE.stretch - 1, HIGHWAY_SCENE.stretch]);
    expect(highwayHostiles(world).length).toBeGreaterThanOrEqual(HIGHWAY_SCENE.minHostiles);
    expect(() => highwaySceneCheck(world)).not.toThrow();
    expect(again.vehicles.map((v) => [v.id, v.chassisId, v.pos])).toEqual(world.vehicles.map((v) => [v.id, v.chassisId, v.pos]));
  });
});
