import { describe, expect, it } from 'vitest';
import { Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene } from 'three/webgpu';
import { LightBudget, NoctilLighting } from '../index.js';
import { SIZE, drawsInto, makeRenderer, nextFrame } from '../test/render.js';

describe.each([
  { binning: 'cpu', webgl: false },
  { binning: 'gpu', webgl: false },
  { binning: 'cpu', webgl: true },
] as const)('$binning binning, WebGL $webgl', ({ binning, webgl }) => {
  it.each([0, 4])('keeps the brighter light under load with a %i-frame fade', async (fadeFrames) => {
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
    const budget = new LightBudget({ targetMs: 1000 / 60, minLights: 1, maxLights: 2, fadeFrames });
    const pixel = (SIZE / 2 * SIZE + SIZE / 2) * 4;
    try {
      lighting.lightBudget = budget;
      const full = await frame(scene, camera);
      expect(full[pixel]).toBeGreaterThan(0.01);
      expect(full[pixel + 1]).toBeGreaterThan(0.1);
      for (let i = 0; i < 10; i++) budget.update(30);
      const check = async (weight: number) => {
        await nextFrame();
        const pixels = await frame(scene, camera);
        expect(pixels[pixel]).toBeCloseTo(full[pixel]! * weight, 5);
        expect(pixels[pixel + 1]).toBeCloseTo(full[pixel + 1]!, 5);
      };
      for (const weight of fadeFrames ? [0.75, 0.5, 0.25, 0, 0] : [0]) await check(weight);
      for (let i = 0; i < 150; i++) budget.update(10);
      for (const weight of fadeFrames ? [0.25, 0.5, 0.75, 1] : [1]) await check(weight);
      for (let i = 0; i < 10; i++) budget.update(30);
      await check(fadeFrames ? 0.75 : 0);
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
});
