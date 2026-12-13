import { expect, it } from 'vitest';
import { Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene } from 'three/webgpu';
import { NoctilLighting } from './NoctilLighting.js';
import { SIZE, around, drawsInto, makeRenderer, nextFrame } from '../test/render.js';

it.each([
  { mode: 'tiled', webgl: true },
  { mode: 'tiled', webgl: false },
  { mode: 'reference', webgl: true },
  { mode: 'reference', webgl: false },
] as const)('moves a light over a static material, $mode, WebGL $webgl', async ({ mode, webgl }) => {
  const lighting = await NoctilLighting.create({ mode, shadows: false });
  const renderer = await makeRenderer(lighting, webgl);
  const scene = new Scene();
  const camera = new PerspectiveCamera(90, 1, 0.1, 20);
  camera.position.z = 4;
  const light = new PointLight(0xffffff, 5, 1.5);
  scene.add(new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial()), light);
  const frame = drawsInto(renderer);
  try {
    for (const x of [-2, 2, -2]) {
      light.position.set(x, 0, 1);
      await nextFrame();
      const pixels = await frame(scene, camera);
      const at = (u: number) => around(pixels, SIZE * (0.5 + u / 8), SIZE / 2);
      expect(at(x), `light at x = ${x}`).toBeGreaterThan(0.1);
      expect(at(-x)).toBeLessThan(1e-4);
    }
    scene.remove(light);
    await nextFrame();
    const empty = await frame(scene, camera);
    expect(around(empty, SIZE / 4, SIZE / 2)).toBeLessThan(1e-4);
  } finally {
    lighting.dispose();
    await renderer.dispose();
  }
});
