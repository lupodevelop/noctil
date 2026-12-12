import { describe, expect, it } from 'vitest';
import { DataTexture, FloatType, LinearFilter, Mesh, MeshStandardMaterial, RGBAFormat } from 'three/webgpu';
import { NoctilLighting } from './NoctilLighting.js';
import { brightness, difference, draw, litScene, makeRenderer } from '../test/render.js';

/** A scene of point and spot lights whose meshes also carry a 2 × 2 light map of four colours. */
function bakedScene(seed: number) {
  const { scene, camera } = litScene(seed, 8, 2);
  const map = new DataTexture(new Float32Array([0.8, 0.2, 0.1, 1, 0.1, 0.6, 0.2, 1, 0.2, 0.3, 0.9, 1, 0.5, 0.5, 0.5, 1]), 2, 2, RGBAFormat, FloatType);
  map.magFilter = map.minFilter = LinearFilter;
  map.channel = 0;
  map.needsUpdate = true;
  const materials: MeshStandardMaterial[] = [];
  scene.traverse((object) => {
    if (object instanceof Mesh && object.material instanceof MeshStandardMaterial) {
      object.material = object.material.clone();
      object.material.lightMap = map;
      materials.push(object.material);
    }
  });
  /** Sets how strong the baked light is. */
  const bake = (intensity: number) => materials.forEach((material) => (material.lightMapIntensity = intensity));
  bake(2);
  return { scene, camera, bake };
}

// Baked light comes in through the material, the moving lights through
// the lights node: both must add up as they do in Three.js.
describe('baked light maps', () => {
  const { scene, camera } = bakedScene(4);
  const ways = [
    { mode: 'reference', webgl: false },
    { mode: 'tiled', webgl: false },
    { mode: 'reference', webgl: true },
    { mode: 'tiled', webgl: true },
  ] as const;

  it.each(ways)('add to the lights noctil shades, $mode, WebGL $webgl', async ({ mode, webgl }) => {
    const three = await draw(await makeRenderer(undefined, webgl), scene, camera);
    const noctil = await draw(await makeRenderer(await NoctilLighting.create({ mode, shadows: false }), webgl), scene, camera);
    expect(brightness(three)).toBeGreaterThan(0.01);
    expect(difference(noctil, three).mean).toBeLessThan(1e-4);
  });

  it('add the same light under noctil shadows as without them', async () => {
    /** The moving lights alone, and the baked light alone, as a renderer draws them once its shadows have settled. */
    const baked = async (shadows: boolean) => {
      // r186 shares material update tracking across renderers. Give each
      // renderer its own copy of the same seeded scene.
      const { scene, camera, bake } = bakedScene(6);
      scene.traverse((object) => {
        object.castShadow = object.receiveShadow = !('isSpotLight' in object);
      });
      const renderer = await makeRenderer(await NoctilLighting.create({ mode: 'tiled', shadows: shadows && { facesPerFrame: 48 } }));
      const frame = async () => {
        await draw(renderer, scene, camera);
        return draw(renderer, scene, camera);
      };
      bake(2);
      const lit = await frame();
      bake(0);
      const unlit = await frame();
      bake(2);
      return { lights: unlit, baked: lit.map((value, i) => value - unlit[i]!) };
    };
    const shadowed = await baked(true);
    const plain = await baked(false);
    expect(difference(shadowed.lights, plain.lights).mean).toBeGreaterThan(0.05);
    expect(brightness(plain.baked)).toBeGreaterThan(0.01);
    expect(difference(shadowed.baked, plain.baked).mean).toBeLessThan(1e-4);
  });
});
