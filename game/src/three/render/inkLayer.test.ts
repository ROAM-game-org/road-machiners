import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FRAGMENT, InkLayer } from './inkLayer';
import type { Card } from './particles/cards';

const CARD: Card = { x: 0, y: 0, z: 0, size: 1, spin: 0, shape: 0, r: 1, g: 1, b: 1, alpha: 1, sx: 0, sy: 0, sz: 0 };

function layerWith(...held: ('dust' | 'bank' | 'fire' | 'smoke')[]): InkLayer {
  const layer = new InkLayer(new THREE.Texture(), { dust: 4, bank: 4, fire: 4, smoke: 4 }, 32);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  for (const name of ['dust', 'bank', 'fire', 'smoke'] as const) {
    if (held.includes(name)) layer[name].push(CARD);
    layer[name].flush(camera);
  }
  return layer;
}

describe('ink composite live flags', () => {
  it('marks only the masses that hold cards', () => {
    expect(layerWith('dust').markLive().toArray()).toEqual([1, 0, 0, 0]);
    expect(layerWith('dust', 'fire').markLive().toArray()).toEqual([1, 0, 1, 0]);
    expect(layerWith('bank', 'smoke').markLive().toArray()).toEqual([0, 1, 0, 1]);
    expect(layerWith().markLive().toArray()).toEqual([0, 0, 0, 0]);
  });

  it('guards each painter by its own flag', () => {
    expect(FRAGMENT).toContain('if (inkLive.x > 0.5) base = dustPaint(base, toSun);');
    expect(FRAGMENT).toContain('if (inkLive.y > 0.5) base = bankPaint(base, toSun);');
    expect(FRAGMENT).toContain('if (inkLive.z > 0.5) base = paintFire(base, vUv / uvPerMeter);');
    expect(FRAGMENT).toContain('if (inkLive.w > 0.5) base = smokePaint(base, toSun);');
  });
});
