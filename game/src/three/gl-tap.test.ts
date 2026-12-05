import { describe, expect, it } from 'vitest';
import { MemoryLedger } from '../memory-ledger';
import { GlTap, bytesPerTexel, mipChainTexels } from './gl-tap';

const TEXTURE0 = 0x84c0;
const TEXTURE_2D = 0x0de1;
const TEXTURE_2D_ARRAY = 0x8c1a;
const TEXTURE_CUBE_MAP = 0x8513;
const RENDERBUFFER = 0x8d41;
const ARRAY_BUFFER = 0x8892;
const RGBA8 = 0x8058;
const RGBA32F = 0x8814;
const RGBA = 0x1908;
const UNSIGNED_BYTE = 0x1401;
const DEPTH24_STENCIL8 = 0x88f0;

function fakeContext(width = 100, height = 50, samples = 0) {
  const noop = () => {};
  return {
    drawingBufferWidth: width,
    drawingBufferHeight: height,
    getParameter: () => samples,
    getContextAttributes: () => ({ depth: true, stencil: true }),
    activeTexture: noop,
    bindTexture: noop,
    bindRenderbuffer: noop,
    bindBuffer: noop,
    viewport: noop,
    texStorage2D: noop,
    texStorage3D: noop,
    texImage2D: noop,
    texImage3D: noop,
    compressedTexImage2D: noop,
    deleteTexture: noop,
    renderbufferStorage: noop,
    renderbufferStorageMultisample: noop,
    deleteRenderbuffer: noop,
    bufferData: noop,
    deleteBuffer: noop,
  };
}

function tapped(width = 100, height = 50, samples = 0) {
  const gl = fakeContext(width, height, samples);
  const ledger = new MemoryLedger();
  const tap = new GlTap(gl as unknown as WebGL2RenderingContext, ledger);
  return { gl: gl as unknown as WebGL2RenderingContext, ledger, tap };
}

function gpuBytes(ledger: MemoryLedger, owner: string): number {
  return ledger.ownerBytes().get(owner)?.bytes ?? 0;
}

describe('GlTap', () => {
  it('counts the drawing buffer with its depth and stencil', () => {
    const { ledger } = tapped(100, 50);

    expect(gpuBytes(ledger, 'gpu.canvas')).toBe(100 * 50 * 8);
  });

  it('counts a multisampled drawing buffer once per sample plus its resolve', () => {
    const { ledger } = tapped(100, 50, 4);

    expect(gpuBytes(ledger, 'gpu.canvas')).toBe(100 * 50 * (8 * 4 + 4));
  });

  it('counts the full mip chain of texture storage', () => {
    const { gl, ledger } = tapped();
    gl.bindTexture(TEXTURE_2D, {});

    gl.texStorage2D(TEXTURE_2D, 3, RGBA8, 8, 4);

    expect(gpuBytes(ledger, 'gpu.textures')).toBe((32 + 8 + 2) * 4);
  });

  it('counts six faces of a cube map', () => {
    const { gl, ledger } = tapped();
    gl.bindTexture(TEXTURE_CUBE_MAP, {});

    gl.texStorage2D(TEXTURE_CUBE_MAP, 1, RGBA8, 4, 4);

    expect(gpuBytes(ledger, 'gpu.textures')).toBe(6 * 16 * 4);
  });

  it('counts every layer of an array texture', () => {
    const { gl, ledger } = tapped();
    gl.bindTexture(TEXTURE_2D_ARRAY, {});

    gl.texStorage3D(TEXTURE_2D_ARRAY, 1, RGBA8, 4, 4, 5);

    expect(gpuBytes(ledger, 'gpu.textures')).toBe(5 * 16 * 4);
  });

  it('replaces a level that texImage2D uploads again instead of adding it', () => {
    const { gl, ledger } = tapped();
    gl.bindTexture(TEXTURE_2D, {});

    gl.texImage2D(TEXTURE_2D, 0, RGBA, 4, 4, 0, RGBA, UNSIGNED_BYTE, null);
    gl.texImage2D(TEXTURE_2D, 0, RGBA, 4, 4, 0, RGBA, UNSIGNED_BYTE, null);

    expect(gpuBytes(ledger, 'gpu.textures')).toBe(64);
  });

  it('reads the size of an image source', () => {
    const { gl, ledger } = tapped();
    gl.bindTexture(TEXTURE_2D, {});

    gl.texImage2D(TEXTURE_2D, 0, RGBA8, RGBA, UNSIGNED_BYTE, { width: 10, height: 10 } as unknown as ImageBitmap);

    expect(gpuBytes(ledger, 'gpu.textures')).toBe(400);
  });

  it('follows the texture bound on the active unit', () => {
    const { gl, ledger, tap } = tapped();
    const first = {};
    gl.activeTexture(TEXTURE0 + 1);
    gl.bindTexture(TEXTURE_2D, first);
    gl.activeTexture(TEXTURE0);
    gl.bindTexture(TEXTURE_2D, {});
    gl.activeTexture(TEXTURE0 + 1);

    gl.texStorage2D(TEXTURE_2D, 1, RGBA32F, 2, 2);
    tap.nameBound('ground.roads');

    expect(gpuBytes(ledger, 'ground.roads')).toBe(64);
  });

  it('subtracts a deleted texture', () => {
    const { gl, ledger, tap } = tapped();
    const texture = {};
    gl.bindTexture(TEXTURE_2D, texture);
    gl.texStorage2D(TEXTURE_2D, 1, RGBA8, 4, 4);

    gl.deleteTexture(texture);

    expect(gpuBytes(ledger, 'gpu.textures')).toBe(0);
    expect(tap.textureCount()).toBe(0);
  });

  it('counts a multisampled renderbuffer once per sample', () => {
    const { gl, ledger } = tapped();
    gl.bindRenderbuffer(RENDERBUFFER, {});

    gl.renderbufferStorageMultisample(RENDERBUFFER, 4, DEPTH24_STENCIL8, 10, 10);

    expect(gpuBytes(ledger, 'gpu.targets')).toBe(10 * 10 * 4 * 4);
  });

  it('counts buffer data and lets a delete subtract it', () => {
    const { gl, ledger } = tapped();
    const buffer = {};
    gl.bindBuffer(ARRAY_BUFFER, buffer);

    gl.bufferData(ARRAY_BUFFER, new Float32Array(256), 0x88e4);
    expect(gpuBytes(ledger, 'gpu.buffers')).toBe(1024);

    gl.deleteBuffer(buffer);
    expect(gpuBytes(ledger, 'gpu.buffers')).toBe(0);
  });

  it('holds the page copy of uploaded buffer data once, under arrays', () => {
    const { gl, ledger } = tapped();
    const vertices = new Float32Array(256);
    gl.bindBuffer(ARRAY_BUFFER, {});
    gl.bufferData(ARRAY_BUFFER, vertices, 0x88e4);
    gl.bindBuffer(ARRAY_BUFFER, {});
    gl.bufferData(ARRAY_BUFFER, vertices, 0x88e4);

    expect(ledger.ownerBytes().get('geometry.copy')).toEqual({ category: 'arrays', bytes: 1024 });
    expect(ledger.bufferMb()).toBe(0);
  });

  it('lets the page copy go when its buffer is deleted or filled with other data, and keeps it while another buffer shares it', () => {
    const { gl, ledger } = tapped();
    const vertices = new Float32Array(256);
    const first = {};
    const second = {};
    gl.bindBuffer(ARRAY_BUFFER, first);
    gl.bufferData(ARRAY_BUFFER, vertices, 0x88e4);
    gl.bindBuffer(ARRAY_BUFFER, second);
    gl.bufferData(ARRAY_BUFFER, vertices, 0x88e4);
    gl.deleteBuffer(first);
    expect(ledger.ownerBytes().get('geometry.copy')).toEqual({ category: 'arrays', bytes: 1024 });

    gl.bufferData(ARRAY_BUFFER, new Float32Array(64), 0x88e4);
    expect(ledger.ownerBytes().get('geometry.copy')).toEqual({ category: 'arrays', bytes: 256 });

    gl.deleteBuffer(second);
    expect(ledger.ownerBytes().has('geometry.copy')).toBe(false);
  });

  it('leaves buffer data another owner already holds to that owner', () => {
    const { gl, ledger } = tapped();
    const grid = new Uint8Array(64);
    ledger.hold('fog.grids', 'arrays', grid, 64);
    gl.bindBuffer(ARRAY_BUFFER, {});

    gl.bufferData(ARRAY_BUFFER, grid, 0x88e4);

    expect(ledger.ownerBytes().has('geometry.copy')).toBe(false);
  });

  it('throws on a format it has no size for, naming the enum', () => {
    const { gl } = tapped();
    gl.bindTexture(TEXTURE_2D, {});

    expect(() => gl.texStorage2D(TEXTURE_2D, 1, 0x1234, 4, 4)).toThrow('Unknown GL format 0x1234');
  });

  it('follows a resized drawing buffer at the next viewport', () => {
    const gl = fakeContext(100, 50);
    const ledger = new MemoryLedger();
    new GlTap(gl as unknown as WebGL2RenderingContext, ledger);

    gl.drawingBufferWidth = 200;
    gl.viewport();

    expect(gpuBytes(ledger, 'gpu.canvas')).toBe(200 * 50 * 8);
  });

  it('lets go of every block when the context is lost', () => {
    const { gl, ledger, tap } = tapped();
    gl.bindTexture(TEXTURE_2D, {});
    gl.texStorage2D(TEXTURE_2D, 1, RGBA8, 512, 512);

    tap.forgetAll();

    expect(gpuBytes(ledger, 'gpu.textures')).toBe(0);
    expect(tap.textureCount()).toBe(0);
  });
});

describe('texel sizes', () => {
  it('gives sized and unsized formats their bytes', () => {
    expect(bytesPerTexel(RGBA32F)).toBe(16);
    expect(bytesPerTexel(RGBA, UNSIGNED_BYTE)).toBe(4);
    expect(bytesPerTexel(RGBA, 0x1406)).toBe(16);
  });

  it('sums a mip chain down to one texel', () => {
    expect(mipChainTexels(4, 4, 3)).toBe(16 + 4 + 1);
  });
});
