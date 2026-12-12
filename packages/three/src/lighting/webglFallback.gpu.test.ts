import { expect, it, vi } from 'vitest';
import { Mesh, PointLight, WebGPURenderer } from 'three/webgpu';
import { brightness, difference, draw, litScene, SIZE } from '../test/render.js';
import { NoctilLighting } from './NoctilLighting.js';

it('drops a point shadow on the frame after automatic WebGL 2 fallback', async () => {
  const lighting = await NoctilLighting.create({ binning: 'gpu' });
  const renderer = new WebGPURenderer();
  renderer.lighting = lighting;
  renderer.setSize(SIZE, SIZE, false);
  renderer.shadowMap.enabled = true;
  const adapter = vi.spyOn(navigator.gpu, 'requestAdapter').mockResolvedValue(null);
  try {
    await renderer.init();
    expect(adapter).toHaveBeenCalled();
  } finally {
    adapter.mockRestore();
  }
  expect(renderer.backend).toHaveProperty('isWebGLBackend', true);

  const { scene, camera } = litScene(4, 0, 0);
  scene.traverse((object) => {
    if (object instanceof Mesh) object.castShadow = object.receiveShadow = true;
  });
  const key = new PointLight(0xffffff, 30, 12);
  key.position.set(1, 4, 1);
  key.castShadow = true;
  const fill = new PointLight(0xff0000, 10, 10);
  fill.position.set(-2, 3, 3);
  scene.add(key, fill);

  try {
    const shadowed = await draw(renderer, scene, camera);
    expect(brightness(shadowed)).toBeGreaterThan(0.01);
    expect(key.shadow.map).not.toBeNull();
    expect(lighting.shadowUsage()?.faces ?? 0).toBe(0);

    key.castShadow = false;
    const unshadowed = await draw(renderer, scene, camera);
    expect(brightness(unshadowed)).toBeGreaterThan(brightness(shadowed));
    expect(difference(shadowed, unshadowed).mean).toBeGreaterThan(0.001);
  } finally {
    lighting.dispose();
    await renderer.dispose();
  }
});
