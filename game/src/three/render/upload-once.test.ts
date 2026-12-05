import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { memory } from '../../memory-ledger';
import { holdArray, ownTexture } from './upload-once';

function ownerBytes(owner: string): number {
  return memory.ownerBytes().get(owner)?.bytes ?? 0;
}

describe('a texture with an owner', () => {
  it('holds its data copy in arrays under the owner', () => {
    const data = new Float32Array(16);
    const texture = ownTexture(new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat, THREE.FloatType), 'test.field');

    expect(ownerBytes('test.field.copy')).toBe(64);
    expect(memory.ownerBytes().get('test.field.copy')?.category).toBe('arrays');
    memory.release(texture.image.data as object);
  });

  it('counts a canvas copy at four bytes a pixel', () => {
    const canvas = { width: 8, height: 4 };
    ownTexture(new THREE.Texture(canvas), 'test.canvas');

    expect(ownerBytes('test.canvas.copy')).toBe(128);
    memory.release(canvas);
  });

  it('holds an array once when two owners share it', () => {
    const form = new Float32Array(10);
    holdArray('test.form', form);
    holdArray('test.form', form);

    expect(ownerBytes('test.form')).toBe(40);
    memory.release(form);
  });
});
