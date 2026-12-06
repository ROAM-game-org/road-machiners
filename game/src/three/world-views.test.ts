import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { firstFramePieces, groundTextures, type FirstFrameHost } from './world-views';
import { runStepped } from './render/stepped';
import { ownTexture } from './render/upload-once';

function fakeTexture(name: string): THREE.Texture {
  return { isTexture: true, name } as unknown as THREE.Texture;
}

function recordingHost(events: string[]): FirstFrameHost {
  return {
    upload: (texture) => events.push(`upload ${texture.name}`),
    warm: function* () {
      events.push('warm');
    },
    placeView: () => events.push('place view'),
    fillGroundCache: () => events.push('fill ground cache'),
    drawFirstFrame: () => events.push('draw first frame'),
  };
}

describe('the first frame boot pieces', () => {
  it('marks each piece before doing it and draws the frame last', async () => {
    const events: string[] = [];
    const textures: [string, THREE.Texture][] = [['heights', fakeTexture('heights')], ['tints', fakeTexture('tints')]];

    await runStepped(
      firstFramePieces(textures, recordingHost(events)),
      async (piece) => {
        events.push(`mark ${piece}`);
      },
      async () => {
        events.push('slice');
      },
    );

    expect(events).toEqual([
      'mark uploading heights',
      'upload heights',
      'mark uploading tints',
      'upload tints',
      'mark compiling the shaders',
      'warm',
      'mark placing the first view',
      'place view',
      'mark drawing the ground cache',
      'fill ground cache',
      'mark drawing the first frame',
      'draw first frame',
    ]);
  });

  it('skips the textures their own boot step already uploaded', async () => {
    const events: string[] = [];
    const built = ownTexture(new THREE.DataTexture(new Uint8Array(4), 1, 1), 'test.built');
    built.name = 'built';
    built.needsUpdate = true;
    built.onUpdate?.(built);
    const textures: [string, THREE.Texture][] = [['built', built], ['tints', fakeTexture('tints')]];

    await runStepped(firstFramePieces(textures, recordingHost(events)), async (piece) => void events.push(`mark ${piece}`), async () => undefined);

    expect(events.slice(0, 2)).toEqual(['mark uploading tints', 'upload tints']);
  });

  it('uploads only the textures among the ground uniforms and extras', () => {
    const heights = fakeTexture('heights');
    const pools = fakeTexture('pools');

    const named = groundTextures({ heights: { value: heights }, span: { value: 3 }, empty: { value: null } }, { pools, missing: null });

    expect(named).toEqual([
      ['heights', heights],
      ['pools', pools],
    ]);
  });
});
