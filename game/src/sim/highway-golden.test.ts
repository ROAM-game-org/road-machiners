import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { highwayAtlas, highwayMap } from './highway';

const BEFORE_ROAD_CLASSES: Record<string, string> = {
  '1:0': '74010dd09885e6fcccf541a27f507c53993526ee',
  '1:1': '872cf603d4519b3afc9d3f4896942a22fb71ce5a',
  '7:0': '34040f83861b14ae7b6ea7ba66557a74dbfca4e5',
  '7:1': 'bf46d6db77928c322d8065f9907927c80f81c99d',
  '42:0': 'c60d500e0b1e7bf053ad3d78b574c56466e1743c',
  '42:1': '208b75e1d7b20a142ca518bca934cf19684f5c7a',
};

function digestOf(seed: number, window: number): string {
  const map = highwayMap(seed, window);
  const terrain = map.terrain as unknown as Record<string, unknown>;
  const hash = createHash('sha1');
  for (const key of Object.keys(terrain)) {
    const value = terrain[key];
    if (ArrayBuffer.isView(value)) hash.update(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  const roads = highwayAtlas(seed, window).roads.map((r) => ({ points: r.points, width: r.width, lanes: r.lanes }));
  hash.update(JSON.stringify(roads));
  hash.update(map.hash);
  hash.update(JSON.stringify(map.props.length));
  return hash.digest('hex');
}

describe('Chaos Highway before and after the shared road classes', () => {
  for (const [name, digest] of Object.entries(BEFORE_ROAD_CLASSES)) {
    it(`gives window ${name} the same tiles, props, hash, road width and lanes`, () => {
      const [seed, window] = name.split(':').map(Number);
      expect(digestOf(seed, window)).toBe(digest);
    });
  }
});
