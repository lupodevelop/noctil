import { describe, expect, it } from 'vitest';
import { OrthographicCamera, PerspectiveCamera, PointLight, SpotLight, Vector3 } from 'three/webgpu';
import { DepthBinner } from './DepthBinner.js';
import { GpuBinner } from './GpuBinner.js';
import { loadWasm } from '../wasm.js';
import { NoctilLighting } from '../lighting/NoctilLighting.js';
import { LightField } from '../lighting/LightField.js';
import { brightness, difference, draw, litScene, makeRenderer, nextFrame } from '../test/render.js';

/** The same scene drawn with lights binned on the CPU and on the GPU, from a few views. */
async function compare(setup: (scene: ReturnType<typeof litScene>['scene'], lighting: NoctilLighting) => void, shadows: boolean) {
  const results: { error: ReturnType<typeof difference>; lit: number; gpuLit: number }[] = [];
  const make = async (binning: 'cpu' | 'gpu') => {
    const world = litScene(8, 40, 8);
    // Every shadow at once: both sides must compare finished shadows, whatever frames they see.
    const lighting = await NoctilLighting.create({ binning, shadows: shadows ? { sourceRadius: 0, facesPerFrame: 1000 } : false });
    setup(world.scene, lighting);
    return { world, renderer: await makeRenderer(lighting) };
  };
  const cpu = await make('cpu');
  const gpu = await make('gpu');
  // The last view leaves most lights behind the camera.
  for (const [x, y, z, tx] of [
    [0, 9, 13, 0],
    [-9, 3, 2, 8],
    [6, 1.5, -6, 12],
  ] as const) {
    for (const { world } of [cpu, gpu]) {
      world.camera.position.set(x, y, z);
      world.camera.lookAt(tx, 0, 0);
      world.camera.updateMatrixWorld();
    }
    for (let i = 0; i < 2; i++) {
      await nextFrame();
      await draw(cpu.renderer, cpu.world.scene, cpu.world.camera);
      await draw(gpu.renderer, gpu.world.scene, gpu.world.camera);
    }
    const a = await draw(cpu.renderer, cpu.world.scene, cpu.world.camera);
    const b = await draw(gpu.renderer, gpu.world.scene, gpu.world.camera);
    results.push({ error: difference(b, a), lit: brightness(a), gpuLit: brightness(b) });
  }
  return results;
}

describe('lights binned on the GPU', () => {
  it('light the scene as lights binned on the CPU do', async () => {
    for (const { error, lit } of await compare(() => {}, false)) {
      expect(lit).toBeGreaterThan(0.005);
      expect(error.mean).toBeLessThan(1e-4);
      expect(error.max).toBeLessThan(1e-2);
    }
  });

  it('keep each light with its shadow', async () => {
    const results = await compare((scene) => {
      scene.traverse((o) => {
        const light = o as (PointLight | SpotLight) & { isPointLight?: boolean; isSpotLight?: boolean };
        if (light.isPointLight || light.isSpotLight) light.castShadow = true;
        if ((o as { isMesh?: boolean }).isMesh) o.castShadow = true;
      });
    }, true);
    for (const { error } of results) {
      expect(error.mean).toBeLessThan(1e-4);
      expect(error.max).toBeLessThan(2e-2);
    }
  });

  it('take lights of fields too', async () => {
    const results = await compare((_, lighting) => {
      const field = new LightField(16);
      for (let i = 0; i < 16; i++) field.set(i, { position: [(i % 4) * 3 - 4.5, 0.5, Math.floor(i / 4) * 3 - 4.5], intensity: 3, distance: 4 });
      lighting.fields.push(field);
    }, false);
    for (const { error } of results) {
      expect(error.mean).toBeLessThan(1e-4);
      expect(error.max).toBeLessThan(1e-2);
    }
  });

  it('keep the lights the CPU keeps when the quality is lowered', async () => {
    const results = await compare((_, lighting) => {
      const field = new LightField(400);
      for (let i = 0; i < 400; i++) field.set(i, { position: [(i % 20) * 0.7 - 7, 0.2, Math.floor(i / 20) * 0.7 - 7], intensity: 3, distance: 1.5 });
      lighting.fields.push(field);
      lighting.quality = 'low';
    }, false);
    // Past the lights both keep, the GPU fills its last importance bucket in
    // its own order: the same light overall, spread a little differently.
    for (const { lit, gpuLit } of results) expect(Math.abs(gpuLit - lit)).toBeLessThan(lit * 0.03);
  });
});

describe('the GPU binner', () => {
  it('reserves the budget for visible lights when a bright spot points offscreen', async () => {
    await loadWasm();
    const renderer = await makeRenderer();
    const camera = new PerspectiveCamera(60, 1, 0.1, 100);
    camera.updateMatrixWorld();
    const field = new LightField(2);
    field.set(0, { position: [4, 0, -5], distance: 10, intensity: 1000 });
    field.set(1, { position: [0, 0, -5], distance: 1 });
    const gpu = new GpuBinner(2, 32, 12);
    const cpu = new DepthBinner(32);
    for (const [x, y, expected] of [[0, -1, 1], [1, 0, 0]] as const) {
      field.data.set([x, y, 0, Math.cos(0.05)], 8);
      const { kept, isKept } = await keep(gpu, renderer, camera, field, 1);
      expect(kept.size).toBe(1);
      expect(isKept(1)).toBe(expected === 1);
      expect([...cpu.update([], camera, [field], 2, 0, 1).order]).toEqual([expected]);
    }
    cpu.dispose();
    gpu.dispose();
    renderer.dispose();
  });

  it('skips perspective planes for lights near an orthographic camera', async () => {
    await loadWasm();
    const renderer = await makeRenderer();
    const camera = new OrthographicCamera(-10, 10, 10, -10, 0.1, 100);
    camera.updateMatrixWorld();
    const field = new LightField(2);
    field.set(0, { position: [8, 0, -0.5], distance: 0.1 });
    field.set(1, { position: [8, 0, -0.5], distance: 2 });
    field.data.set([0, -1, 0, Math.cos(0.05)], 24);
    const gpu = new GpuBinner(2, 32, 12);
    (gpu.input.array as Float32Array).set(field.data);
    gpu.update(renderer, camera, field.count);
    const count = new Uint32Array(await renderer.getArrayBufferAsync(gpu.visible));
    expect(count[0]).toBe(2);
    gpu.dispose();
    renderer.dispose();
  });

  it('sets aside the lights the camera cannot see, and covers every bin each light reaches', async () => {
    await loadWasm();
    const renderer = await makeRenderer();
    const camera = new PerspectiveCamera(60, 1, 0.5, 100);
    camera.updateMatrixWorld();
    const field = new LightField(64);
    let seed = 3;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (let i = 0; i < 64; i++) field.set(i, { position: [(random() - 0.5) * 80, (random() - 0.5) * 40, (random() - 0.6) * 120], distance: 1 + random() * 8 });
    const bins = 32;
    const gpu = new GpuBinner(64, bins, 12);
    (gpu.input.array as Float32Array).set(field.data);
    gpu.update(renderer, camera, 64);
    const spheres = new Float32Array(await renderer.getArrayBufferAsync(gpu.spheres));
    const ranges = new Uint32Array(await renderer.getArrayBufferAsync(gpu.bins));
    const cpu = new DepthBinner(bins).update([], camera, [field]);
    // The same lights kept as the Rust core keeps.
    const kept = Array.from({ length: 64 }, (_, k) => spheres[k * 4 + 3]!).filter((r) => r >= 0).length;
    expect(kept).toBe(cpu.count);
    expect(kept).toBeGreaterThan(5);
    expect(kept).toBeLessThan(60);
    // Each kept light sits inside the range of every bin its depth reaches.
    const near = 0.5;
    const far = 100;
    const binOf = (d: number) => Math.min(bins - 1, Math.max(0, Math.floor(((d - near) / (far - near)) * bins)));
    for (let k = 0; k < kept; k++) {
      const [x, y, z, r] = spheres.subarray(k * 4, k * 4 + 4);
      const depth = -new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse).z;
      for (let b = binOf(Math.max(depth - r!, near)); b <= binOf(Math.min(depth + r!, far)); b++) {
        expect(ranges[b * 2]!).toBeLessThanOrEqual(k);
        expect(ranges[b * 2 + 1]!).toBeGreaterThanOrEqual(k);
      }
    }
    gpu.dispose();
  });

  /** Lights the binner kept, as sphere centres, and the importance of each field light. */
  async function keep(gpu: GpuBinner, renderer: Awaited<ReturnType<typeof makeRenderer>>, camera: PerspectiveCamera, field: LightField, limit: number) {
    (gpu.input.array as Float32Array).set(field.data);
    gpu.limit = limit;
    gpu.update(renderer, camera, field.count);
    const spheres = new Float32Array(await renderer.getArrayBufferAsync(gpu.spheres));
    const kept = new Set<string>();
    for (let k = 0; k < field.count; k++) if (spheres[k * 4 + 3]! >= 0) kept.add(spheres.subarray(k * 4, k * 4 + 3).join());
    const eye = camera.position;
    const importance = (i: number) => {
      const d = field.data.subarray(i * 16, i * 16 + 16);
      const luminance = 0.2126 * d[4]! + 0.7152 * d[5]! + 0.0722 * d[6]!;
      const cover = d[3]! / Math.max(new Vector3(d[0], d[1], d[2]).distanceTo(eye), d[3]!);
      return luminance * cover * cover;
    };
    const isKept = (i: number) => kept.has(Array.from(field.data.subarray(i * 16, i * 16 + 3), Math.fround).join());
    return { kept, importance, isKept };
  }

  it('keeps no more than the limit, and never a light much less important than one it drops', async () => {
    await loadWasm();
    const renderer = await makeRenderer();
    const camera = new PerspectiveCamera(60, 1, 0.5, 100);
    camera.updateMatrixWorld();
    const field = new LightField(64);
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (let i = 0; i < 64; i++) field.set(i, { position: [(random() - 0.5) * 20, (random() - 0.5) * 20, -5 - random() * 40], intensity: 0.1 + random() * 50, distance: 1 + random() * 8 });
    const gpu = new GpuBinner(64, 32, 12);
    const all = await keep(gpu, renderer, camera, field, 64);
    expect(all.kept.size).toBeGreaterThan(30);
    const { kept, importance, isKept } = await keep(new GpuBinner(64, 32, 12), renderer, camera, field, 10);
    expect(kept.size).toBe(10);
    const visible = Array.from({ length: 64 }, (_, i) => i).filter(all.isKept);
    const least = Math.min(...visible.filter(isKept).map(importance));
    const most = Math.max(...visible.filter((i) => !isKept(i)).map(importance));
    // Lights within one step of the importance histogram may go either way.
    expect(most).toBeLessThanOrEqual(least * 2 ** 0.25 * 1.0001);
    const none = await keep(new GpuBinner(64, 32, 12), renderer, camera, field, 0);
    expect(none.kept.size).toBe(0);
    gpu.dispose();
  });

  it('holds a light it kept until another is half as important again', async () => {
    await loadWasm();
    const renderer = await makeRenderer();
    const camera = new PerspectiveCamera(60, 1, 0.5, 100);
    camera.updateMatrixWorld();
    const field = new LightField(2);
    const at = (i: number, intensity: number) => field.set(i, { position: [i * 2 - 1, 0, -10], intensity, distance: 4 });
    const gpu = new GpuBinner(2, 32, 12);
    at(0, 10);
    at(1, 9);
    expect((await keep(gpu, renderer, camera, field, 1)).isKept(0)).toBe(true);
    at(1, 13);
    expect((await keep(gpu, renderer, camera, field, 1)).isKept(0)).toBe(true);
    at(1, 20);
    expect((await keep(gpu, renderer, camera, field, 1)).isKept(1)).toBe(true);
    at(1, 13);
    expect((await keep(gpu, renderer, camera, field, 1)).isKept(1)).toBe(true);
    gpu.dispose();
  });
});
