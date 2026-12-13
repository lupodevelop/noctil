import { expect, it } from 'vitest';
import { Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene } from 'three/webgpu';
import { LightBudget, NoctilLighting } from '../index.js';
import { SIZE, drawsInto, makeRenderer, nextFrame } from '../test/render.js';

it.each([
  { binning: 'cpu', webgl: false },
  { binning: 'gpu', webgl: false },
  { binning: 'cpu', webgl: true },
] as const)('keeps the brighter light under load, $binning binning, WebGL $webgl', async ({ binning, webgl }) => {
  const lighting = await NoctilLighting.create({ quality: 'low', maxLights: 2, shadows: false, binning });
  const renderer = await makeRenderer(lighting, webgl);
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 20);
  camera.position.z = 4;
  const dim = new PointLight(0xff0000, 1, 6);
  const bright = new PointLight(0x00ff00, 8, 6);
  dim.position.z = bright.position.z = 2;
  scene.add(new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial()), dim, bright);
  const frame = drawsInto(renderer);
  const budget = new LightBudget({ targetMs: 1000 / 60, minLights: 1, maxLights: 2 });
  const pixel = (SIZE / 2 * SIZE + SIZE / 2) * 4;
  try {
    const full = await frame(scene, camera);
    expect(full[pixel]).toBeGreaterThan(0.01);
    expect(full[pixel + 1]).toBeGreaterThan(0.1);
    lighting.lightBudget = budget;
    for (let i = 0; i < 10; i++) budget.update(30);
    await nextFrame();
    const limited = await frame(scene, camera);
    expect(limited[pixel]).toBeLessThan(1e-5);
    expect(limited[pixel + 1]).toBeCloseTo(full[pixel + 1]!, 5);
    lighting.lightBudget = null;
    await nextFrame();
    const restored = await frame(scene, camera);
    expect(restored[pixel]).toBeCloseTo(full[pixel]!, 5);
    expect(lighting.quality).toBe('low');
  } finally {
    budget.dispose();
    lighting.dispose();
    await renderer.dispose();
  }
});
