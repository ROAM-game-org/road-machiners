import type { MemoryLedger } from '../memory-ledger';

export const GL = {
  TEXTURE0: 0x84c0,
  TEXTURE_2D: 0x0de1,
  TEXTURE_CUBE_MAP: 0x8513,
  CUBE_FIRST_FACE: 0x8515,
  CUBE_LAST_FACE: 0x851a,
  TEXTURE_3D: 0x806f,
  TEXTURE_2D_ARRAY: 0x8c1a,
  SAMPLES: 0x80a9,
} as const;

const SIZED_BYTES: Record<number, number> = {
  0x8229: 1, 0x8f94: 1, 0x8232: 1, 0x8231: 1, 0x8d48: 1,
  0x822d: 2, 0x8234: 2, 0x8233: 2, 0x822b: 2, 0x8f95: 2, 0x8238: 2, 0x8237: 2,
  0x8d62: 2, 0x8057: 2, 0x8056: 2, 0x81a5: 2,
  0x822e: 4, 0x8236: 4, 0x8235: 4, 0x822f: 4, 0x823a: 4, 0x8239: 4,
  0x8051: 4, 0x8c41: 4, 0x8f96: 4, 0x8d7d: 4, 0x8059: 4, 0x8c3a: 4, 0x8c3d: 4,
  0x8058: 4, 0x8c43: 4, 0x8d7c: 4, 0x8d8e: 4, 0x8f97: 4,
  0x81a6: 4, 0x8cac: 4, 0x88f0: 4,
  0x8230: 8, 0x823c: 8, 0x823b: 8, 0x881b: 8, 0x881a: 8, 0x8d76: 8, 0x8d88: 8, 0x8cad: 8,
  0x8815: 16, 0x8814: 16, 0x8d70: 16, 0x8d82: 16,
};

const UNSIZED_CHANNELS: Record<number, number> = { 0x1908: 4, 0x1907: 4, 0x1906: 1, 0x1909: 1, 0x190a: 2, 0x1902: 1, 0x84f9: 1 };

const TYPE_BYTES: Record<number, number> = { 0x1401: 1, 0x1403: 2, 0x1405: 4, 0x1406: 4, 0x140b: 2, 0x8d61: 2, 0x84fa: 4, 0x8363: 2, 0x8033: 2, 0x8034: 2 };

const PACKED_TYPES = new Set([0x84fa, 0x8363, 0x8033, 0x8034]);

function hex(value: number): string {
  return `0x${value.toString(16)}`;
}

function unknownFormat(format: number, type?: number): Error {
  return new Error(`Unknown GL format ${hex(format)}${type === undefined ? '' : ` with type ${hex(type)}`}`);
}

function unsizedBytes(format: number, type: number): number {
  const channels = UNSIZED_CHANNELS[format];
  const typeBytes = TYPE_BYTES[type];
  if (channels === undefined || typeBytes === undefined) throw unknownFormat(format, type);
  return PACKED_TYPES.has(type) ? typeBytes : channels * typeBytes;
}

export function bytesPerTexel(format: number, type?: number): number {
  const sized = SIZED_BYTES[format];
  if (sized !== undefined) return sized;
  if (type === undefined) throw unknownFormat(format);
  return unsizedBytes(format, type);
}

export function mipChainTexels(width: number, height: number, levels: number): number {
  let texels = 0;
  for (let level = 0; level < levels; level++) texels += Math.max(1, width >> level) * Math.max(1, height >> level);
  return texels;
}

type Sized = { width: number; height: number };

function sizeOfSource(source: unknown): Sized {
  const s = source as { width?: number; height?: number; videoWidth?: number; videoHeight?: number; displayWidth?: number; displayHeight?: number };
  const width = [s.videoWidth, s.displayWidth, s.width].find(Boolean);
  const height = [s.videoHeight, s.displayHeight, s.height].find(Boolean);
  if (typeof width !== 'number' || typeof height !== 'number') throw new Error('texImage2D got a source with no size');
  return { width, height };
}

function viewBytes(data: ArrayBufferView, srcOffset = 0, length = 0): number {
  const per = (data as unknown as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
  return length ? length * per : data.byteLength - srcOffset * per;
}

function bufferBytes(data: unknown, srcOffset?: number, length?: number): number {
  if (typeof data === 'number') return data;
  if (ArrayBuffer.isView(data)) return viewBytes(data, srcOffset, length);
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (data === null) return 0;
  throw new Error('bufferData got data with no size');
}

type TapState = {
  unit: number;
  textures: Map<string, WebGLTexture>;
  renderbuffer: WebGLRenderbuffer | null;
  buffers: Map<number, WebGLBuffer>;
  levels: WeakMap<WebGLTexture, Map<string, number>>;
  held: Set<object>;
};

export class GlTap {
  private readonly copyOf = new Map<WebGLBuffer, ArrayBuffer | SharedArrayBuffer>();
  private readonly copyUsers = new Map<object, number>();
  private readonly state: TapState = { unit: 0, textures: new Map(), renderbuffer: null, buffers: new Map(), levels: new WeakMap(), held: new Set() };
  private readonly canvasBlock = {};
  private canvasSize = '';
  private readonly samples: number;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: MemoryLedger,
  ) {
    this.samples = Number(gl.getParameter(GL.SAMPLES)) || 0;
    this.wrapBindings();
    this.wrapTextures();
    this.wrapTargets();
    this.countCanvas();
  }

  textureCount(): number {
    let count = 0;
    for (const thing of this.state.held) if (this.state.levels.has(thing)) count++;
    return count;
  }

  nameBound(owner: string, target: number = GL.TEXTURE_2D): void {
    const texture = this.state.textures.get(`${this.state.unit}:${target}`);
    if (!texture || !this.state.held.has(texture)) throw new Error(`No uploaded texture is bound to name ${owner}`);
    this.ledger.rename(texture, owner);
  }

  forgetAll(): void {
    for (const thing of this.state.held) this.ledger.release(thing);
    this.state.held.clear();
    this.state.textures.clear();
    this.state.buffers.clear();
    this.state.renderbuffer = null;
  }

  countCanvas(): void {
    const { drawingBufferWidth: width, drawingBufferHeight: height } = this.gl;
    const size = `${width}x${height}`;
    if (size === this.canvasSize) return;
    const bytes = width * height * this.canvasPixelBytes();
    if (this.canvasSize) this.ledger.resize(this.canvasBlock, bytes);
    else this.ledger.hold('gpu.canvas', 'gpu', this.canvasBlock, bytes);
    this.canvasSize = size;
  }

  private canvasPixelBytes(): number {
    const attributes = this.gl.getContextAttributes();
    const perPixel = 4 + (attributes?.depth || attributes?.stencil ? 4 : 0);
    return this.samples > 1 ? perPixel * this.samples + 4 : perPixel;
  }

  private holdOrResize(thing: object, owner: string, bytes: number): void {
    if (this.state.held.has(thing)) {
      this.ledger.resize(thing, bytes);
      return;
    }
    this.state.held.add(thing);
    this.ledger.hold(owner, 'gpu', thing, bytes);
  }

  private forget(thing: object | null): void {
    if (!thing || !this.state.held.has(thing)) return;
    this.state.held.delete(thing);
    this.ledger.release(thing);
  }

  private boundTexture(target: number): WebGLTexture {
    const binding = target >= GL.CUBE_FIRST_FACE && target <= GL.CUBE_LAST_FACE ? GL.TEXTURE_CUBE_MAP : target;
    const texture = this.state.textures.get(`${this.state.unit}:${binding}`);
    if (!texture) throw new Error(`A texture upload found no texture bound to ${hex(binding)}`);
    return texture;
  }

  private setLevel(target: number, key: string, bytes: number): void {
    const texture = this.boundTexture(target);
    let levels = this.state.levels.get(texture);
    if (!levels) {
      levels = new Map();
      this.state.levels.set(texture, levels);
    }
    if (key === 'storage') levels.clear();
    levels.set(key, bytes);
    let total = 0;
    for (const level of levels.values()) total += level;
    this.holdOrResize(texture, 'gpu.textures', total);
  }

  private wrapBindings(): void {
    const gl = this.gl;
    const s = this.state;
    const activeTexture = gl.activeTexture.bind(gl);
    gl.activeTexture = (unit: number) => {
      s.unit = unit - GL.TEXTURE0;
      activeTexture(unit);
    };
    const bindTexture = gl.bindTexture.bind(gl);
    gl.bindTexture = (target: number, texture: WebGLTexture | null) => {
      if (texture) s.textures.set(`${s.unit}:${target}`, texture);
      else s.textures.delete(`${s.unit}:${target}`);
      bindTexture(target, texture);
    };
    const bindRenderbuffer = gl.bindRenderbuffer.bind(gl);
    gl.bindRenderbuffer = (target: number, renderbuffer: WebGLRenderbuffer | null) => {
      s.renderbuffer = renderbuffer;
      bindRenderbuffer(target, renderbuffer);
    };
    const bindBuffer = gl.bindBuffer.bind(gl);
    gl.bindBuffer = (target: number, buffer: WebGLBuffer | null) => {
      if (buffer) s.buffers.set(target, buffer);
      else s.buffers.delete(target);
      bindBuffer(target, buffer);
    };
    const viewport = gl.viewport.bind(gl);
    gl.viewport = (x: number, y: number, width: number, height: number) => {
      this.countCanvas();
      viewport(x, y, width, height);
    };
  }

  private wrapTextures(): void {
    const gl = this.gl;
    const texStorage2D = gl.texStorage2D.bind(gl);
    gl.texStorage2D = (target: number, levels: number, format: number, width: number, height: number) => {
      texStorage2D(target, levels, format, width, height);
      const faces = target === GL.TEXTURE_CUBE_MAP ? 6 : 1;
      this.setLevel(target, 'storage', mipChainTexels(width, height, levels) * faces * bytesPerTexel(format));
    };
    const texStorage3D = gl.texStorage3D.bind(gl);
    gl.texStorage3D = (target: number, levels: number, format: number, width: number, height: number, depth: number) => {
      texStorage3D(target, levels, format, width, height, depth);
      this.setLevel(target, 'storage', volumeTexels(width, height, depth, levels, target === GL.TEXTURE_3D) * bytesPerTexel(format));
    };
    const texImage2D = gl.texImage2D.bind(gl) as (...args: unknown[]) => void;
    (gl as unknown as { texImage2D: (...args: unknown[]) => void }).texImage2D = (...args: unknown[]) => {
      texImage2D(...args);
      const [target, level, format] = args as number[];
      const sized = args.length === 6 ? sizeOfSource(args[5]) : { width: args[3] as number, height: args[4] as number };
      const type = (args.length === 6 ? args[4] : args[7]) as number;
      this.setLevel(target, `${target}:${level}`, sized.width * sized.height * bytesPerTexel(format, type));
    };
    const texImage3D = gl.texImage3D.bind(gl) as (...args: unknown[]) => void;
    (gl as unknown as { texImage3D: (...args: unknown[]) => void }).texImage3D = (...args: unknown[]) => {
      texImage3D(...args);
      const [target, level, format, width, height, depth, , , type] = args as number[];
      this.setLevel(target, `${target}:${level}`, width * height * depth * bytesPerTexel(format, type));
    };
    const compressedTexImage2D = gl.compressedTexImage2D.bind(gl) as (...args: unknown[]) => void;
    (gl as unknown as { compressedTexImage2D: (...args: unknown[]) => void }).compressedTexImage2D = (...args: unknown[]) => {
      compressedTexImage2D(...args);
      const [target, level] = args as number[];
      this.setLevel(target, `${target}:${level}`, bufferBytes(args[6]));
    };
    const deleteTexture = gl.deleteTexture.bind(gl);
    gl.deleteTexture = (texture: WebGLTexture | null) => {
      this.forget(texture);
      deleteTexture(texture);
    };
  }

  private wrapTargets(): void {
    const gl = this.gl;
    const s = this.state;
    const renderbufferStorage = gl.renderbufferStorage.bind(gl);
    gl.renderbufferStorage = (target: number, format: number, width: number, height: number) => {
      renderbufferStorage(target, format, width, height);
      this.holdRenderbuffer(width * height * bytesPerTexel(format));
    };
    const renderbufferStorageMultisample = gl.renderbufferStorageMultisample.bind(gl);
    gl.renderbufferStorageMultisample = (target: number, samples: number, format: number, width: number, height: number) => {
      renderbufferStorageMultisample(target, samples, format, width, height);
      this.holdRenderbuffer(width * height * bytesPerTexel(format) * Math.max(1, samples));
    };
    const deleteRenderbuffer = gl.deleteRenderbuffer.bind(gl);
    gl.deleteRenderbuffer = (renderbuffer: WebGLRenderbuffer | null) => {
      this.forget(renderbuffer);
      deleteRenderbuffer(renderbuffer);
    };
    const bufferData = gl.bufferData.bind(gl) as (...args: unknown[]) => void;
    (gl as unknown as { bufferData: (...args: unknown[]) => void }).bufferData = (...args: unknown[]) => {
      bufferData(...args);
      const buffer = s.buffers.get(args[0] as number);
      if (!buffer) throw new Error(`bufferData found no buffer bound to ${hex(args[0] as number)}`);
      this.holdOrResize(buffer, 'gpu.buffers', bufferBytes(args[1], args[3] as number | undefined, args[4] as number | undefined));
      this.holdGeometryCopy(buffer, args[1]);
    };
    const deleteBuffer = gl.deleteBuffer.bind(gl);
    gl.deleteBuffer = (buffer: WebGLBuffer | null) => {
      this.forget(buffer);
      this.dropGeometryCopy(buffer);
      deleteBuffer(buffer);
    };
  }

  private holdGeometryCopy(buffer: WebGLBuffer, data: unknown): void {
    this.dropGeometryCopy(buffer);
    if (!ArrayBuffer.isView(data)) return;
    const backing = data.buffer;
    this.copyOf.set(buffer, backing);
    this.copyUsers.set(backing, (this.copyUsers.get(backing) ?? 0) + 1);
    if (this.ledger.isHeld(data) || this.ledger.isHeld(backing)) return;
    this.ledger.hold('geometry.copy', 'arrays', backing, backing.byteLength);
  }

  private dropGeometryCopy(buffer: WebGLBuffer | null): void {
    const backing = buffer ? this.copyOf.get(buffer) : undefined;
    if (!buffer || !backing) return;
    this.copyOf.delete(buffer);
    const users = (this.copyUsers.get(backing) ?? 1) - 1;
    if (users > 0) {
      this.copyUsers.set(backing, users);
      return;
    }
    this.copyUsers.delete(backing);
    if (this.ledger.isHeld(backing)) this.ledger.release(backing);
  }

  private holdRenderbuffer(bytes: number): void {
    const renderbuffer = this.state.renderbuffer;
    if (!renderbuffer) throw new Error('renderbufferStorage found no renderbuffer bound');
    this.holdOrResize(renderbuffer, 'gpu.targets', bytes);
  }
}

export function volumeTexels(width: number, height: number, depth: number, levels: number, depthShrinks: boolean): number {
  let texels = 0;
  for (let level = 0; level < levels; level++) texels += Math.max(1, width >> level) * Math.max(1, height >> level) * (depthShrinks ? Math.max(1, depth >> level) : depth);
  return texels;
}

let tapped: GlTap | null = null;

export function tapSurface(surface: { canvas: HTMLCanvasElement; context: WebGL2RenderingContext }, ledger: MemoryLedger): GlTap {
  const tap = new GlTap(surface.context, ledger);
  surface.canvas.addEventListener('webglcontextlost', () => tap.forgetAll());
  tapped = tap;
  return tap;
}

export function gameTap(): GlTap | null {
  return tapped;
}
