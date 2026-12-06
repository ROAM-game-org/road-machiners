import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeGpu } from '../test/fake-gpu';
import { TUNING } from './render/inkTuning';
import { runNow, SLICE } from './render/stepped';
import { failLoudOnShaderError, SHADER_LOSS_GRACE_MS, ShaderBuildFailed, ShaderVerdicts, ShaderWarmup } from './shader-errors';

describe('failLoudOnShaderError', () => {
  const program = {} as WebGLProgram;
  const renderer = () => ({
    debug: { onShaderError: null },
    info: { programs: [{ program, cacheKey: 'MeshLambertMaterial,0,1,before(shader) {\n    shader.uniforms.roadMask = mask;\n  }|roads|facets' }] },
  }) as unknown as THREE.WebGLRenderer;
  const gl = {
    MAX_TEXTURE_IMAGE_UNITS: 1,
    MAX_FRAGMENT_UNIFORM_VECTORS: 2,
    MAX_VERTEX_UNIFORM_VECTORS: 3,
    MAX_VARYING_VECTORS: 4,
    getParameter: (name: number) => ({ 1: 16, 2: 224, 3: 256, 4: 8 })[name],
    getProgramInfoLog: () => 'too many samplers',
    getShaderInfoLog: () => '',
  } as unknown as WebGLRenderingContext;
  const link = (r: THREE.WebGLRenderer) => r.debug.onShaderError?.(gl, program as never, {} as WebGLShader, {} as WebGLShader);

  it('throws a named error with the material patches, the sampler limit and the GL log once the grace has passed, without the patch source', () => {
    const r = renderer();
    const gpu = fakeGpu();
    const verdicts = new ShaderVerdicts();
    failLoudOnShaderError(r, gpu, verdicts);
    link(r);
    expect(() => verdicts.settle(gpu, performance.now())).not.toThrow();
    const settle = () => verdicts.settle(gpu, performance.now() + SHADER_LOSS_GRACE_MS + 1);
    expect(settle).toThrow(ShaderBuildFailed);
    link(r);
    expect(settle).toThrow(/material \|roads\|facets \| sampler limit 16 \| uniform limits fragment 224 vertex 256 \| varying limit 8.*too many samplers.*context lost: no/);
    link(r);
    expect(settle).not.toThrow(/before\(shader/);
  });

  it('never throws for a failed link that a context loss follows inside the grace, as Firefox orders them', () => {
    const r = renderer();
    const gpu = fakeGpu();
    const verdicts = new ShaderVerdicts();
    failLoudOnShaderError(r, gpu, verdicts);
    link(r);
    gpu.blackout();
    gpu.recover();
    expect(() => verdicts.settle(gpu, performance.now() + 10 * SHADER_LOSS_GRACE_MS)).not.toThrow();
  });

  it('only warns for a failed link while the context is lost', () => {
    const r = renderer();
    const gpu = fakeGpu();
    const verdicts = new ShaderVerdicts();
    failLoudOnShaderError(r, gpu, verdicts);
    gpu.blackout();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => link(r)).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    gpu.recover();
    expect(() => verdicts.settle(gpu, performance.now() + 10 * SHADER_LOSS_GRACE_MS)).not.toThrow();
  });
});

function warmupRenderer() {
  const programs = new WeakMap<THREE.Material, { currentProgram?: object }>();
  const drawn: boolean[] = [];
  let waiting: (() => void)[] = [];
  const renderer = {
    ...targetSwitch(),
    debug: { onShaderError: null },
    info: { programs: [] },
    properties: { get: (m: THREE.Material) => programs.get(m) ?? programs.set(m, {}).get(m)! },
    compileAsync: (o: THREE.Mesh) => {
      programs.get(o.material as THREE.Material)!.currentProgram = {};
      return new Promise<void>((resolve) => waiting.push(resolve));
    },
    render: (scene: THREE.Scene) => drawn.push(scene.children[0].visible),
    getSize: (target: THREE.Vector2) => target.copy(size),
  };
  const size = new THREE.Vector2(800, 600);
  const finish = () => {
    for (const resolve of waiting) resolve();
    waiting = [];
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, drawn, size, finish };
}

function targetSwitch() {
  let target: THREE.WebGLRenderTarget | null = null;
  return {
    getRenderTarget: () => target,
    setRenderTarget: (next: THREE.WebGLRenderTarget | null) => (target = next),
  };
}

const compilesSettle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function sceneWith(mesh: THREE.Mesh): THREE.Scene {
  const scene = new THREE.Scene();
  scene.add(mesh);
  return scene;
}

describe('ShaderWarmup', () => {
  beforeEach(() => {
    TUNING.crt.value = 0;
  });

  it('holds a mesh with an uncompiled material out of the frame until its shader is ready, then draws it', async () => {
    const { renderer, drawn, finish } = warmupRenderer();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const warmup = new ShaderWarmup(renderer, sceneWith(mesh), new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());
    warmup.render(false);
    warmup.render(false);
    expect(drawn).toEqual([false, false]);
    expect(mesh.visible).toBe(true);
    finish();
    await compilesSettle();
    warmup.render(false);
    expect(drawn).toEqual([false, false, true]);
  });

  it('compiles a material once for the screen and once for a render target, even when three leaves it without a program', async () => {
    const outputs: (THREE.WebGLRenderTarget | null)[] = [];
    const targets = targetSwitch();
    const renderer = {
      ...targets,
      debug: { onShaderError: null },
      info: { programs: [] },
      properties: { get: () => ({}) },
      compileAsync: () => {
        outputs.push(targets.getRenderTarget());
        return Promise.resolve();
      },
      render: () => {},
      getSize: (target: THREE.Vector2) => target.set(800, 600),
    } as unknown as THREE.WebGLRenderer;
    const warmup = new ShaderWarmup(renderer, sceneWith(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())), new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());
    warmup.render(false);
    await compilesSettle();
    warmup.render(false);
    warmup.render(false);
    expect(outputs).toHaveLength(2);
    expect(outputs[0]).toBeNull();
    expect(outputs[1]).toBeInstanceOf(THREE.WebGLRenderTarget);
    expect(targets.getRenderTarget()).toBeNull();
  });

  it('compiles the whole scene for the screen and a render target in the background after a frame that built a program', async () => {
    const programs: object[] = [];
    const roots: (THREE.WebGLRenderTarget | null)[] = [];
    const targets = targetSwitch();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const scene = sceneWith(mesh);
    const renderer = {
      ...targets,
      debug: { onShaderError: null },
      info: { programs },
      properties: { get: () => ({}) },
      compileAsync: (root: THREE.Object3D) => {
        if (root === scene) roots.push(targets.getRenderTarget());
        return Promise.resolve();
      },
      render: () => programs.push({}),
      getSize: (target: THREE.Vector2) => target.set(800, 600),
    } as unknown as THREE.WebGLRenderer;
    const warmup = new ShaderWarmup(renderer, scene, new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());
    warmup.render(false);
    await compilesSettle();
    expect(roots).toHaveLength(2);
    expect(roots[0]).toBeNull();
    expect(roots[1]).toBeInstanceOf(THREE.WebGLRenderTarget);
  });

  it('holds an instanced mesh whose material only has the plain shader, since instancing needs its own program', async () => {
    const { renderer, drawn, finish } = warmupRenderer();
    const material = new THREE.MeshBasicMaterial();
    const plain = new THREE.Mesh(new THREE.BoxGeometry(), material);
    const scene = sceneWith(plain);
    const warmup = new ShaderWarmup(renderer, scene, new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());
    warmup.render(false);
    finish();
    await compilesSettle();
    const instanced = new THREE.InstancedMesh(new THREE.BoxGeometry(), material, 2);
    scene.children.unshift(instanced);
    warmup.render(false);
    expect(drawn.at(-1)).toBe(false);
    expect(instanced.visible).toBe(true);
    finish();
    await compilesSettle();
    warmup.render(false);
    expect(drawn.at(-1)).toBe(true);
  });

  it('holds a mesh again once a patch changed its material after it compiled, since the patch needs a new program', async () => {
    const { renderer, drawn, finish } = warmupRenderer();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const warmup = new ShaderWarmup(renderer, sceneWith(mesh), new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());
    warmup.render(false);
    finish();
    await compilesSettle();
    warmup.render(false);
    expect(drawn.at(-1)).toBe(true);
    mesh.material.needsUpdate = true;
    warmup.render(false);
    expect(drawn.at(-1)).toBe(true);
    mesh.material.customProgramCacheKey = () => 'patched';
    warmup.render(false);
    expect(drawn.at(-1)).toBe(false);
  });

  it('trusts a program three built before the warmup only when it was built with the material as it is now', () => {
    const { renderer, drawn } = warmupRenderer();
    const material = new THREE.MeshBasicMaterial();
    (renderer.properties.get(material) as { currentProgram?: object }).currentProgram = { cacheKey: `basic,${material.customProgramCacheKey()}` };
    new ShaderWarmup(renderer, sceneWith(new THREE.Mesh(new THREE.BoxGeometry(), material)), new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu()).render(false);
    expect(drawn.at(-1)).toBe(true);
    const patched = new THREE.MeshBasicMaterial();
    (renderer.properties.get(patched) as { currentProgram?: object }).currentProgram = { cacheKey: `basic,${patched.customProgramCacheKey()}` };
    patched.customProgramCacheKey = () => 'sight-grey';
    new ShaderWarmup(renderer, sceneWith(new THREE.Mesh(new THREE.BoxGeometry(), patched)), new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu()).render(false);
    expect(drawn.at(-1)).toBe(false);
  });

  it('redraws a frozen world only when the camera or the view size changed', () => {
    const { renderer, drawn, size } = warmupRenderer();
    const camera = new THREE.PerspectiveCamera();
    const warmup = new ShaderWarmup(renderer, sceneWith(new THREE.Mesh()), camera, (e) => { throw e; }, fakeGpu());
    warmup.render(false);
    warmup.render(true);
    expect(drawn).toHaveLength(1);
    camera.position.x += 1;
    warmup.render(true);
    warmup.render(true);
    expect(drawn).toHaveLength(2);
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    warmup.render(true);
    expect(drawn).toHaveLength(3);
    size.set(640, 480);
    warmup.render(true);
    expect(drawn).toHaveLength(4);
    warmup.render(false);
    expect(drawn).toHaveLength(5);
  });

  it('leaves a mesh the game hid hidden', () => {
    const { renderer } = warmupRenderer();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mesh.visible = false;
    new ShaderWarmup(renderer, sceneWith(mesh), new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu()).render(false);
    expect(mesh.visible).toBe(false);
  });

  it('forgets what it compiled after a restore, and a compile that resolves late marks nothing', async () => {
    const { renderer, finish } = warmupRenderer();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const gpu = fakeGpu();
    const warmup = new ShaderWarmup(renderer, sceneWith(mesh), new THREE.PerspectiveCamera(), (e) => { throw e; }, gpu);
    warmup.render(false);
    gpu.blackout();
    gpu.recover();
    finish();
    await compilesSettle();
    expect(warmup.ready(mesh)).toBe(false);
  });

  it('draws nothing while the context is lost', () => {
    const { renderer, drawn } = warmupRenderer();
    const gpu = fakeGpu();
    const warmup = new ShaderWarmup(renderer, sceneWith(new THREE.Mesh()), new THREE.PerspectiveCamera(), (e) => { throw e; }, gpu);
    gpu.blackout();
    warmup.render(false);
    expect(drawn).toEqual([]);
  });

  it('makes shader build errors fail loud', () => {
    const { renderer } = warmupRenderer();
    new ShaderWarmup(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());
    expect(renderer.debug.onShaderError).not.toBeNull();
  });

  describe('a prepared group', () => {
    function groupRenderer(shown: THREE.Object3D[]) {
      const seen: boolean[][] = [];
      const renderer = {
        debug: { onShaderError: null },
        info: { programs: [] },
        properties: { get: () => ({}) },
        ...targetSwitch(),
        compile: () => {},
        getContext: () => ({}),
        compileAsync: () => Promise.resolve(),
        render: () => seen.push(shown.map((o) => o.visible)),
        getSize: (target: THREE.Vector2) => target.set(800, 600),
      } as unknown as THREE.WebGLRenderer;
      return { renderer, seen };
    }

    function countedMeshes(group: THREE.Group, count: number): { reads: () => number } {
      let reads = 0;
      const material = new THREE.MeshBasicMaterial();
      for (let i = 0; i < count; i++) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
        Object.defineProperty(mesh, 'material', { get: () => { reads++; return material; } });
        group.add(mesh);
      }
      return { reads: () => reads };
    }

    it('is not walked again while its shaders are compiled and its children stay the same', async () => {
      const scene = new THREE.Scene();
      const group = new THREE.Group();
      const counted = countedMeshes(group, 40);
      const { renderer } = groupRenderer([group]);
      const warmup = new ShaderWarmup(renderer, scene, new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());
      runNow(warmup.warmSteps([]));
      scene.add(group);
      warmup.prepare(group);
      await compilesSettle();
      warmup.render(false);
      const before = counted.reads();
      warmup.render(false);
      warmup.render(false);
      expect(counted.reads()).toBe(before);
    });

    it('holds a mesh added after it was sealed until that mesh compiles', async () => {
      const scene = new THREE.Scene();
      const group = new THREE.Group();
      countedMeshes(group, 3);
      const late = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
      const { renderer, seen } = groupRenderer([late]);
      const warmup = new ShaderWarmup(renderer, scene, new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());
      runNow(warmup.warmSteps([]));
      scene.add(group);
      warmup.prepare(group);
      await compilesSettle();
      warmup.render(false);
      group.add(late);
      warmup.render(false);
      expect(seen.at(-1)).toEqual([false]);
      await compilesSettle();
      warmup.render(false);
      expect(seen.at(-1)).toEqual([true]);
    });

    it('is walked again once a child is removed and added back with a changed material', async () => {
      const scene = new THREE.Scene();
      const group = new THREE.Group();
      const kept = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
      group.add(kept);
      const { renderer, seen } = groupRenderer([kept]);
      const warmup = new ShaderWarmup(renderer, scene, new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());
      runNow(warmup.warmSteps([]));
      scene.add(group);
      warmup.prepare(group);
      await compilesSettle();
      warmup.render(false);
      expect(seen.at(-1)).toEqual([true]);
      group.remove(kept);
      kept.material = new THREE.MeshBasicMaterial();
      group.add(kept);
      warmup.render(false);
      expect(seen.at(-1)).toEqual([false]);
    });
  });
});

describe('the boot warmup', () => {
  const day = { hold: () => () => {} };

  function bootRenderer(events: string[], ready: () => boolean = () => true) {
    const programs: { program: object; isReady: () => boolean }[] = [];
    const renderer = {
      ...targetSwitch(),
      debug: { onShaderError: null },
      info: { programs },
      properties: { get: () => ({}) },
      compile: (o: THREE.Mesh) => {
        events.push(`compile ${o.name}`);
        programs.push({ program: { name: o.name }, isReady: ready });
      },
      getContext: () => ({
        LINK_STATUS: 1,
        getProgramParameter: (program: { name: string }) => events.push(`link ${program.name}`),
      }),
      getSize: (target: THREE.Vector2) => target.set(800, 600),
    };
    return renderer as unknown as THREE.WebGLRenderer;
  }

  function sceneOf(...names: string[]): THREE.Scene {
    const scene = new THREE.Scene();
    for (const name of names) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
      mesh.name = name;
      scene.add(mesh);
    }
    return scene;
  }

  const warmupOf = (renderer: THREE.WebGLRenderer, scene: THREE.Scene) => new ShaderWarmup(renderer, scene, new THREE.PerspectiveCamera(), (e) => { throw e; }, fakeGpu());

  it('links each program before it compiles the next one', () => {
    const events: string[] = [];
    runNow(warmupOf(bootRenderer(events), sceneOf('a', 'b')).warmSteps([day]));
    expect(events.slice(0, 4)).toEqual(['compile a', 'link a', 'compile b', 'link b']);
  });

  it('compiles the scene for the screen and again for a render target, for every light variant', () => {
    const events: string[] = [];
    const night = { hold: () => { events.push('hold night'); return () => events.push('release night'); } };
    runNow(warmupOf(bootRenderer(events), sceneOf('a')).warmSteps([day, night]));
    expect(events.filter((e) => e.startsWith('compile') || e.endsWith('night'))).toEqual(['compile a', 'hold night', 'compile a', 'release night', 'compile a', 'hold night', 'compile a', 'release night']);
  });

  it('yields a paint when a program is still linking, and when a batch took longer than the slice budget', () => {
    let linking = 2;
    const steps = [...warmupOf(bootRenderer([], () => linking-- <= 0), sceneOf('a')).warmSteps([day])];
    expect(steps.filter((s) => s === SLICE).length).toBeGreaterThanOrEqual(2);
    let clock = 0;
    const slow = [...warmupOf(bootRenderer([]), sceneOf('a', 'b')).warmSteps([day], () => (clock += 1000))];
    expect(slow.filter((s) => s === SLICE).length).toBeGreaterThanOrEqual(2);
  });

  it('releases the light variant and the render target when it is stopped halfway', () => {
    const events: string[] = [];
    const renderer = bootRenderer(events);
    const night = { hold: () => { events.push('hold'); return () => events.push('release'); } };
    const steps = warmupOf(renderer, sceneOf('a', 'b')).warmSteps([night], () => 1e9);
    steps.next();
    steps.return();
    expect(events).toContain('release');
    expect(renderer.getRenderTarget()).toBeNull();
  });

  it('queues no compile in prepare until the boot warmup is done, and compiles after it', async () => {
    const events: string[] = [];
    const renderer = Object.assign(bootRenderer(events), { compileAsync: () => { events.push('compileAsync'); return Promise.resolve(); } });
    const scene = new THREE.Scene();
    const warmup = warmupOf(renderer, scene);
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    scene.add(group);
    warmup.prepare(group);
    expect(events).toEqual([]);
    runNow(warmup.warmSteps([day]));
    events.length = 0;
    group.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    warmup.prepare(group);
    expect(events.filter((e) => e === 'compileAsync').length).toBeGreaterThan(0);
  });
});
