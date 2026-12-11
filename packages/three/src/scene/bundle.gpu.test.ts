import { describe, expect, it } from 'vitest';
import { NoctilLighting } from '../lighting/NoctilLighting.js';
import { brightness, difference, draw, litScene, makeRenderer, nextFrame } from '../test/render.js';
import { bundleStatic } from './bundleStatic.js';

describe('a scene with its still meshes in a bundle', () => {
  it('draws as without it, from every view, frame after frame', async () => {
    const plain = litScene(5, 24, 4);
    const bundled = litScene(5, 24, 4);
    expect(bundleStatic(bundled.scene).meshes).toBeGreaterThan(10);
    const plainRenderer = await makeRenderer(await NoctilLighting.create());
    const bundledRenderer = await makeRenderer(await NoctilLighting.create());
    // The first view looks away from the spheres: a bundle recorded with
    // culling would leave them out of every later view.
    for (const [x, z, tx] of [
      [0, 13, 60],
      [0, 13, 0],
      [-12, 4, 6],
      [10, -9, -4],
    ] as const) {
      for (const { camera } of [plain, bundled]) {
        camera.position.set(x, 6, z);
        camera.lookAt(tx, 0, 0);
        camera.updateMatrixWorld();
      }
      await nextFrame();
      const a = await draw(plainRenderer, plain.scene, plain.camera);
      const b = await draw(bundledRenderer, bundled.scene, bundled.camera);
      if (tx !== 60) expect(brightness(a)).toBeGreaterThan(0.01);
      const error = difference(b, a);
      let off = 0;
      for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 1e-3 * Math.max(Math.abs(a[i]!), 1e-3)) off++;
      // The bundle draws in its recorded order: where two surfaces touch, a
      // few edge pixels may come out a hair apart.
      expect(error.mean).toBeLessThan(1e-5);
      expect(error.max).toBeLessThan(0.05);
      expect(off).toBeLessThan(a.length * 1e-3);
    }
  });
});
