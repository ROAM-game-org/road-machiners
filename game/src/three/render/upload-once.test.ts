import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { memory } from '../../memory-ledger';
import { installUploader, isUploaded, keepUntil, ownTexture, refillCopies, releaseCopy, uploadOnce } from './upload-once';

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

function withUploader(run: (uploads: THREE.Texture[]) => void): void {
  const uploads: THREE.Texture[] = [];
  const uninstall = installUploader((texture) => {
    uploads.push(texture);
    uploaded(texture);
  });
  try {
    run(uploads);
  } finally {
    uninstall();
  }
}

describe('a texture uploaded once with an uploader installed', () => {
  it('uploads in the call that builds it and drops its copy there', () => {
    withUploader((uploads) => {
      const texture = uploadOnce(new THREE.DataTexture(new Uint8Array(16), 2, 2), 'test.now', () => ({ data: new Uint8Array(16), width: 2, height: 2 }));

      expect(uploads).toEqual([texture]);
      expect(isUploaded(texture)).toBe(true);
      expect(ownerBytes('test.now.copy')).toBe(0);
    });
  });

  it('keeps a copy a later writer needs and drops it when released', () => {
    withUploader((uploads) => {
      const texture = uploadOnce(keepUntil(new THREE.DataTexture(new Uint8Array(16), 2, 2)), 'test.keptnow', () => ({ data: new Uint8Array(16), width: 2, height: 2 }));
      expect(ownerBytes('test.keptnow.copy')).toBe(16);

      releaseCopy(texture);

      expect(uploads).toEqual([texture]);
      expect(ownerBytes('test.keptnow.copy')).toBe(0);
    });
  });

  it('uploads a released copy again when it changed since its upload', () => {
    withUploader((uploads) => {
      const texture = uploadOnce(keepUntil(new THREE.DataTexture(new Uint8Array(16), 2, 2)), 'test.changed', () => ({ data: new Uint8Array(16), width: 2, height: 2 }));
      texture.needsUpdate = true;
      expect(isUploaded(texture)).toBe(false);

      releaseCopy(texture);

      expect(uploads).toEqual([texture, texture]);
      expect(ownerBytes('test.changed.copy')).toBe(0);
    });
  });

  it('leaves the upload to the first frame once the uploader is gone', () => {
    withUploader(() => undefined);

    const texture = uploadOnce(new THREE.DataTexture(new Uint8Array(16), 2, 2), 'test.later', () => ({ data: new Uint8Array(16), width: 2, height: 2 }));

    expect(isUploaded(texture)).toBe(false);
    expect(ownerBytes('test.later.copy')).toBe(16);
    uploaded(texture);
  });
});
