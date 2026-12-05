import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { memory } from '../../memory-ledger';
import { holdArray, keepUntil, ownTexture, refillCopies, releaseCopy, uploadOnce } from './upload-once';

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

function uploaded(texture: THREE.Texture): void {
  texture.onUpdate?.(texture);
}

describe('a texture uploaded once', () => {
  it('drops a data copy after its upload and keeps its size', () => {
    const texture = uploadOnce(new THREE.DataTexture(new Float32Array(16), 2, 2, THREE.RGBAFormat, THREE.FloatType), 'test.once', () => ({ data: new Float32Array(16), width: 2, height: 2 }));

    uploaded(texture);

    expect(texture.image).toMatchObject({ data: null, width: 2, height: 2 });
    expect(ownerBytes('test.once.copy')).toBe(0);
  });

  it('shrinks a canvas copy to nothing after its upload', () => {
    const canvas = { width: 8, height: 4, getContext: () => null };
    const texture = uploadOnce(new THREE.Texture(canvas), 'test.oncecanvas', () => ({ width: 8, height: 4, getContext: () => null }));

    uploaded(texture);

    expect(canvas).toMatchObject({ width: 0, height: 0 });
    expect(ownerBytes('test.oncecanvas.copy')).toBe(0);
  });

  it('keeps a copy a later writer needs until it is released, then drops it at the next upload', () => {
    const texture = keepUntil(uploadOnce(new THREE.DataTexture(new Uint8Array(16), 2, 2), 'test.kept', () => ({ data: new Uint8Array(16), width: 2, height: 2 })));

    uploaded(texture);
    expect(ownerBytes('test.kept.copy')).toBe(16);

    releaseCopy(texture);
    uploaded(texture);
    expect(ownerBytes('test.kept.copy')).toBe(0);
  });

  it('refills a dropped copy for a fresh upload after the context comes back', () => {
    const texture = uploadOnce(new THREE.DataTexture(new Uint8Array(16), 2, 2), 'test.refill', () => ({ data: new Uint8Array(16).fill(7), width: 2, height: 2 }));
    uploaded(texture);
    const version = texture.version;

    refillCopies();

    expect((texture.image.data as Uint8Array)[0]).toBe(7);
    expect(texture.version).toBe(version + 1);
    expect(ownerBytes('test.refill.copy')).toBe(16);
    uploaded(texture);
    expect(ownerBytes('test.refill.copy')).toBe(0);
  });

  it('leaves a disposed texture empty', () => {
    const texture = uploadOnce(new THREE.DataTexture(new Uint8Array(16), 2, 2), 'test.gone', () => ({ data: new Uint8Array(16), width: 2, height: 2 }));
    uploaded(texture);
    texture.dispose();

    refillCopies();
    expect(texture.image.data).toBeNull();
  });
});
