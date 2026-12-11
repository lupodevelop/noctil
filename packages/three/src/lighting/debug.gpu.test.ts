import { describe, expect, it } from 'vitest';
import { FloatType, Mesh, MeshStandardMaterial, RenderTarget, PerspectiveCamera, PlaneGeometry, PointLight, Scene } from 'three/webgpu';
import { NoctilLighting } from './NoctilLighting.js';
import { bundleStatic } from '../scene/bundleStatic.js';
import { countFromHeat } from './heat.js';
import { SIZE, difference, draw, drawsInto, makeRenderer, nextFrame } from '../test/render.js';

// A floor seen from above, three small lights together on its right half
// and one on its left. The far corners are out of every light's reach.
function floor() {
  const scene = new Scene();
  const plane = new Mesh(new PlaneGeometry(20, 20), new MeshStandardMaterial({ roughness: 1 }));
  plane.rotation.x = -Math.PI / 2;
  scene.add(plane);
  for (const [x, z] of [[3, 0], [3.2, 0.2], [2.8, -0.2], [-3, 0]] as const) {
    const light = new PointLight(0xffffff, 4, 1.5, 2);
    light.position.set(x, 0.3, z);
    scene.add(light);
  }
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.set(0, 10, 0);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { scene, camera };
}

/** Light count read back at the pixel where world point (x, 0, z) lands. */
function countAt(pixels: Float32Array, camera: PerspectiveCamera, x: number, z: number): number {
  const ndc = new (camera.position.constructor as typeof import('three/webgpu').Vector3)(x, 0, z).project(camera);
  const px = Math.round((ndc.x * 0.5 + 0.5) * (SIZE - 1));
  const py = Math.round((ndc.y * 0.5 + 0.5) * (SIZE - 1));
  const i = (py * SIZE + px) * 4;
  return countFromHeat([pixels[i]!, pixels[i + 1]!, pixels[i + 2]!]);
}

describe('light count view', () => {
  it('paints each pixel by the lights it walks', async () => {
    const lighting = await NoctilLighting.create({ shadows: false });
    lighting.debug = 'lights';
    const { scene, camera } = floor();
    const pixels = await draw(await makeRenderer(lighting), scene, camera);
    expect(countAt(pixels, camera, 0, 7)).toBe(0);
    expect(countAt(pixels, camera, 3, 0)).toBeGreaterThanOrEqual(3);
    expect(countAt(pixels, camera, -3, 0)).toBeGreaterThanOrEqual(1);
    let most = 0;
    for (let i = 0; i < pixels.length; i += 4) most = Math.max(most, countFromHeat([pixels[i]!, pixels[i + 1]!, pixels[i + 2]!]));
    expect(most).toBeLessThanOrEqual(4);
  });

  it.each([false, true])('can be turned on and off after the first frame, WebGL %s', async (webgl) => {
    const lighting = await NoctilLighting.create({ shadows: false });
    const { scene, camera } = floor();
    const frame = drawsInto(await makeRenderer(lighting, webgl));
    const lit = await frame(scene, camera);
    lighting.debug = 'lights';
    await nextFrame();
    const heat = await frame(scene, camera);
    expect(difference(heat, lit).mean).toBeGreaterThan(0.1);
    expect(countAt(heat, camera, 3, 0)).toBeGreaterThanOrEqual(3);
    lighting.debug = null;
    await nextFrame();
    expect(difference(await frame(scene, camera), lit).mean).toBeLessThan(1e-4);
  });

  it('reaches meshes recorded in a render bundle', async () => {
    const lighting = await NoctilLighting.create({ shadows: false });
    const { scene, camera } = floor();
    expect(bundleStatic(scene).meshes).toBe(1);
    const renderer = await makeRenderer(lighting);
    // One target throughout: a new one would record the bundle anew.
    const target = new RenderTarget(SIZE, SIZE, { type: FloatType });
    const frame = async () => {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Float32Array;
    };
    const second = async () => {
      await nextFrame();
      return frame();
    };
    const lit = await frame();
    lighting.debug = 'lights';
    expect(countAt(await second(), camera, 3, 0)).toBeGreaterThanOrEqual(3);
    lighting.debug = null;
    expect(difference(await second(), lit).mean).toBeLessThan(1e-4);
  });
});
