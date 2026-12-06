import * as THREE from 'three';
import type { GpuContext } from './gpu-context';
import { CrtPass } from './render/crtPass';
import type { InkLayer } from './render/inkLayer';
import type { GroundCache } from './render/groundCache';
import { INK_DUST_LAYER } from './render/particles/cards';
import type { PulseWave } from './render/pulse';
import { SLICE, type Piece } from './render/stepped';
import { PERF } from '../data/perf';
import { PulseWavePass, waveFrame } from './render/pulseWave';
import { TUNING, tuningVersion } from './render/inkTuning';

export class ShaderBuildFailed extends Error {
  constructor(detail: string) {
    super(`ShaderBuildFailed: ${detail}`);
    this.name = 'ShaderBuildFailed';
  }
}

const patchKeyOf = (cacheKey: string) => cacheKey.slice(cacheKey.lastIndexOf('}') + 1);

const materialOf = (renderer: THREE.WebGLRenderer, program: WebGLProgram) =>
  patchKeyOf(renderer.info.programs?.find((p) => p.program === program)?.cacheKey ?? '') || 'unknown';

const stageLog = (gl: WebGLRenderingContext, shader: WebGLShader, stage: string) => `${stage}: ${gl.getShaderInfoLog(shader) || 'no log'}`;

export const SHADER_LOSS_GRACE_MS = 1000;

type Held = { detail: string; epoch: number; atMs: number };

export class ShaderVerdicts {
  private held: Held[] = [];

  hold(detail: string, epoch: number, atMs: number): void {
    this.held.push({ detail, epoch, atMs });
  }

  settle(gpu: GpuContext, nowMs: number): void {
    this.held = this.held.filter((h) => h.epoch === gpu.epoch() && !gpu.lost());
    const due = this.held.find((h) => nowMs - h.atMs >= SHADER_LOSS_GRACE_MS);
    if (!due) return;
    this.held = this.held.filter((h) => h !== due);
    throw new ShaderBuildFailed(due.detail);
  }
}

export function failLoudOnShaderError(renderer: THREE.WebGLRenderer, gpu: GpuContext, verdicts: ShaderVerdicts): void {
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    const lost = gpu.lost();
    const limit = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
    const detail = [
      `material ${materialOf(renderer, program)}`,
      `sampler limit ${limit}`,
      `uniform limits fragment ${gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS)} vertex ${gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS)}`,
      `varying limit ${gl.getParameter(gl.MAX_VARYING_VECTORS)}`,
      `link log: ${gl.getProgramInfoLog(program) || 'no log'}`,
      stageLog(gl, vertex, 'vertex'),
      stageLog(gl, fragment, 'fragment'),
      `context lost: ${lost ? 'yes' : 'no'}`,
    ].join(' | ');
    if (lost) console.warn(`ShaderBuildFailed ignored while the WebGL context is lost: ${detail}`);
    else verdicts.hold(detail, gpu.epoch(), performance.now());
  };
}

type Drawn = THREE.Mesh | THREE.Line | THREE.Points | THREE.Sprite;

function isDrawn(o: THREE.Object3D): o is Drawn {
  return o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points || o instanceof THREE.Sprite;
}

function materialsOf(o: Drawn): THREE.Material[] {
  return Array.isArray(o.material) ? o.material : [o.material];
}

const ATTRIBUTES = ['position', 'normal', 'uv', 'uv1', 'color', 'tangent'];

type Keyed = { geometry: THREE.BufferGeometry; position: unknown; color: boolean; shadow: boolean; variant: string };

const keyed = new WeakMap<Drawn, Keyed>();

function variantOf(o: Drawn): string {
  const mesh = o as Partial<THREE.InstancedMesh & THREE.SkinnedMesh & THREE.BatchedMesh>;
  const color = Boolean(mesh.instanceColor);
  const known = keyed.get(o);
  if (known && known.geometry === o.geometry && known.position === o.geometry.attributes.position && known.color === color && known.shadow === o.receiveShadow) return known.variant;
  const attributes = ATTRIBUTES.map((name) => name in o.geometry.attributes);
  const variant = [mesh.isInstancedMesh, color, mesh.isSkinnedMesh, mesh.isBatchedMesh, o.receiveShadow, Object.keys(o.geometry.morphAttributes).join('+'), ...attributes].join('|');
  keyed.set(o, { geometry: o.geometry, position: o.geometry.attributes.position, color, shadow: o.receiveShadow, variant });
  return variant;
}

class Variants {
  private readonly byMaterial = new WeakMap<THREE.Material, Map<string, THREE.Material['customProgramCacheKey']>>();

  has(material: THREE.Material, variant: string): boolean {
    return this.byMaterial.get(material)?.get(variant) === material.customProgramCacheKey;
  }

  known(material: THREE.Material): boolean {
    return this.byMaterial.has(material);
  }

  add(material: THREE.Material, variant: string): void {
    const patches = this.byMaterial.get(material) ?? new Map<string, THREE.Material['customProgramCacheKey']>();
    patches.set(variant, material.customProgramCacheKey);
    this.byMaterial.set(material, patches);
  }

  delete(material: THREE.Material, variant: string): void {
    this.byMaterial.get(material)?.delete(variant);
  }
}

const READY_BUDGET_MS = 2;

export function compileForEveryOutput<T>(renderer: THREE.WebGLRenderer, offscreen: THREE.WebGLRenderTarget, compile: () => T): T[] {
  const before = renderer.getRenderTarget();
  try {
    renderer.setRenderTarget(null);
    const screen = compile();
    renderer.setRenderTarget(offscreen);
    return [screen, compile()];
  } finally {
    renderer.setRenderTarget(before);
  }
}

export type LightVariant = { hold: () => () => void };

type Linkable = { program?: unknown; isReady?: () => boolean };

export class ShaderWarmup {
  private warmed = false;
  private compiled = new Variants();
  private compiling = new Variants();
  private generation = 0;
  private readonly verdicts = new ShaderVerdicts();
  private held: THREE.Object3D[] = [];
  private drawnView = '';
  private readonly watched = new WeakSet<THREE.Object3D>();
  private sealed = new WeakSet<THREE.Object3D>();
  private readonly crt: CrtPass;
  private readonly wave: PulseWavePass;
  private waves: () => readonly PulseWave[] = () => [];
  private groundCache: GroundCache | null = null;
  private inkLayer: InkLayer | null = null;
  private readonly offscreen = new THREE.WebGLRenderTarget(1, 1);

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    private readonly onError: (error: unknown) => void,
    private readonly gpu: GpuContext,
  ) {
    failLoudOnShaderError(renderer, gpu, this.verdicts);
    this.crt = new CrtPass(renderer);
    this.wave = new PulseWavePass(renderer);
    gpu.onRestored(() => this.forget());
  }

  *warmSteps(variants: readonly LightVariant[], now: () => number = () => performance.now()): Generator<Piece, void> {
    const before = this.renderer.getRenderTarget();
    let paintedAt = now();
    const settled = function* (this: ShaderWarmup, programs: number): Generator<Piece, void> {
      yield* this.settleLinks(programs);
      if (now() - paintedAt < PERF.boot.compileSliceMs) return;
      yield SLICE;
      paintedAt = now();
    }.bind(this);
    try {
      for (const output of [null, this.offscreen]) {
        for (const variant of variants) {
          const release = variant.hold();
          try {
            this.renderer.setRenderTarget(output);
            yield* this.warmScene(settled);
          } finally {
            release();
          }
        }
      }
      yield* this.warmWriter(settled);
    } finally {
      this.renderer.setRenderTarget(before);
    }
    this.markSceneCompiled();
    this.warmed = true;
  }

  private *warmScene(settled: (programs: number) => Generator<Piece, void>): Generator<Piece, void> {
    const seen = new Variants();
    const batch: Drawn[] = [];
    this.scene.traverse((o) => {
      if (!isDrawn(o)) return;
      const variant = variantOf(o);
      const fresh = materialsOf(o).filter((m) => !seen.has(m, variant));
      if (fresh.length === 0) return;
      for (const m of fresh) seen.add(m, variant);
      batch.push(o);
    });
    for (const o of batch) {
      const programs = this.programCount();
      this.renderer.compile(o, this.camera, this.scene);
      yield* settled(programs);
    }
  }

  private *warmWriter(settled: (programs: number) => Generator<Piece, void>): Generator<Piece, void> {
    if (!this.groundCache) return;
    const programs = this.programCount();
    this.groundCache.compileWriter(this.camera);
    yield* settled(programs);
  }

  private markSceneCompiled(): void {
    this.scene.traverseVisible((o) => {
      if (!isDrawn(o)) return;
      const variant = variantOf(o);
      for (const m of materialsOf(o)) this.compiled.add(m, variant);
    });
  }

  private *settleLinks(from: number): Generator<Piece, void> {
    const programs = (this.renderer.info.programs ?? []).slice(from) as Linkable[];
    const gl = this.renderer.getContext();
    for (const program of programs) {
      while (program.isReady && !program.isReady()) yield SLICE;
      if (program.program) gl.getProgramParameter(program.program as WebGLProgram, gl.LINK_STATUS);
    }
  }

  private compileAsync(root: THREE.Object3D): Promise<unknown> {
    return Promise.all(compileForEveryOutput(this.renderer, this.offscreen, () => this.renderer.compileAsync(root, this.camera, this.scene)));
  }

  drawGroundThrough(cache: GroundCache): void {
    this.groundCache = cache;
  }

  fillGroundCache(): void {
    this.groundCache?.draw(this.camera, () => {});
  }

  drawScene(): void {
    const plain = () => this.renderer.render(this.scene, this.camera);
    if (this.groundCache) this.groundCache.draw(this.camera, plain);
    else plain();
  }

  private forget(): void {
    this.generation++;
    this.compiled = new Variants();
    this.compiling = new Variants();
    this.sealed = new WeakSet();
    this.drawnView = '';
    this.groundCache?.forget();
  }

  render(worldFrozen: boolean): void {
    this.verdicts.settle(this.gpu, performance.now());
    if (this.gpu.lost()) return;
    const view = this.viewKey();
    if (worldFrozen && view === this.drawnView && !this.groundSettling()) return;
    this.drawnView = view;
    this.holdUncompiled();
    const programs = this.programCount();
    this.drawHeld();
    if (this.programCount() > programs) this.compileAsync(this.scene).catch(this.onError);
  }

  private drawHeld(): void {
    try {
      this.drawView();
    } finally {
      for (const o of this.held) o.visible = true;
      this.held = [];
    }
  }

  private programCount(): number {
    return this.renderer.info.programs?.length ?? 0;
  }

  private groundSettling(): boolean {
    return this.groundCache !== null && this.groundCache.coarse();
  }

  drawInkLayerThrough(layer: InkLayer): void {
    this.inkLayer = layer;
  }

  drawWavesFrom(source: () => readonly PulseWave[]): void {
    this.waves = source;
  }

  private drawView(): void {
    if (TUNING.crt.value > 0) this.crt.render(() => this.drawWithWave());
    else this.drawWithWave();
  }

  private drawWithWave(): void {
    const waves = this.waves();
    if (waves.length === 0) return this.drawWithInkLayer();
    const camera = this.camera;
    if (!(camera instanceof THREE.OrthographicCamera)) throw new Error('The pulse wave bends the picture from an orthographic camera');
    const frame = waveFrame(waves, camera);
    if (frame) this.wave.render(frame, () => this.drawWithInkLayer());
    else this.drawWithInkLayer();
  }

  private drawWithInkLayer(): void {
    const layer = this.inkLayer;
    if (layer && TUNING.fxInk.value >= INK_DUST_LAYER && layer.holds()) layer.render(this.renderer, this.camera, () => this.drawScene());
    else this.drawScene();
  }

  private viewKey(): string {
    const size = this.renderer.getSize(new THREE.Vector2());
    return `${tuningVersion()}|${this.camera.position.toArray()}|${this.camera.quaternion.toArray()}|${this.camera.projectionMatrix.elements}|${size.x}x${size.y}`;
  }

  ready(root: THREE.Object3D): boolean {
    let ready = true;
    const start = performance.now();
    root.traverseVisible((o) => {
      if (!isDrawn(o)) return;
      const variant = variantOf(o);
      if (materialsOf(o).every((m) => this.isCompiled(m, variant))) return;
      ready = false;
      if (performance.now() - start < READY_BUDGET_MS) this.compile(o, variant);
    });
    return ready;
  }

  prepare(root: THREE.Object3D): void {
    this.watch(root);
    if (!this.warmed) return;
    this.sealed.delete(root);
    const fresh: [THREE.Material, string][] = [];
    root.traverse((o) => {
      if (!isDrawn(o)) return;
      const variant = variantOf(o);
      for (const m of materialsOf(o)) if (!this.isCompiled(m, variant) && !this.compiling.has(m, variant)) fresh.push([m, variant]);
    });
    if (fresh.length === 0) return this.seal(root);
    for (const [m, variant] of fresh) this.compiling.add(m, variant);
    const generation = this.generation;
    this.compileAsync(root).then(() => {
      if (generation !== this.generation) return;
      for (const [m, variant] of fresh) {
        this.compiling.delete(m, variant);
        this.compiled.add(m, variant);
      }
      this.seal(root);
    }, this.onError);
  }

  private watch(root: THREE.Object3D): void {
    if (this.watched.has(root)) return;
    this.watched.add(root);
    const unseal = () => this.sealed.delete(root);
    root.addEventListener('childadded', unseal);
    root.addEventListener('childremoved', unseal);
  }

  private seal(root: THREE.Object3D): void {
    let settled = true;
    root.traverse((o) => {
      if (!isDrawn(o) || !settled) return;
      settled = this.allCompiled(o, variantOf(o));
    });
    if (settled) this.sealed.add(root);
  }

  private holdUncompiled(): void {
    this.holdIn(this.scene);
  }

  private holdIn(o: THREE.Object3D): void {
    if (!o.visible || this.sealed.has(o)) return;
    if (isDrawn(o)) this.holdIfUncompiled(o);
    for (const child of o.children) this.holdIn(child);
    if (this.watched.has(o)) this.prepare(o);
  }

  private holdIfUncompiled(o: Drawn): void {
    const variant = variantOf(o);
    if (this.allCompiled(o, variant)) return;
    this.compile(o, variant);
    o.visible = false;
    this.held.push(o);
  }

  private allCompiled(o: Drawn, variant: string): boolean {
    const material = o.material;
    if (!Array.isArray(material)) return this.isCompiled(material, variant);
    return material.every((m) => this.isCompiled(m, variant));
  }

  private isCompiled(material: THREE.Material, variant: string): boolean {
    if (this.compiled.has(material, variant)) return true;
    if (this.compiling.has(material, variant) || this.compiled.known(material) || !this.builtAsIs(material)) return false;
    this.compiled.add(material, variant);
    return true;
  }

  private builtAsIs(material: THREE.Material): boolean {
    const program = (this.renderer.properties.get(material) as { currentProgram?: { cacheKey?: string } }).currentProgram;
    return program?.cacheKey?.endsWith(material.customProgramCacheKey()) ?? false;
  }

  private compile(o: Drawn, variant: string): void {
    const fresh = materialsOf(o).filter((m) => !this.compiling.has(m, variant));
    if (fresh.length === 0) return;
    for (const m of fresh) this.compiling.add(m, variant);
    const generation = this.generation;
    this.compileAsync(o).then(() => {
      if (generation !== this.generation) return;
      for (const m of fresh) {
        this.compiling.delete(m, variant);
        this.compiled.add(m, variant);
      }
    }, this.onError);
  }
}
