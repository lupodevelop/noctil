import { describe, expect, it } from 'vitest';
import { Mesh, MeshToonMaterial, OrthographicCamera, PointLight } from 'three/webgpu';
import { NoctilLighting } from './NoctilLighting.js';
import { brightness, difference, draw, litScene, makeRenderer } from '../test/render.js';

// The same scenes shaded three ways: by Three.js, by noctil shading every
// light everywhere, and by noctil culling lights per tile and depth bin.
describe.each([1, 2, 3])('scene %i', (seed) => {
  const { scene, camera } = litScene(seed, 48, 8);

  it('noctil shades every light as Three.js does', async () => {
    const three = await draw(await makeRenderer(), scene, camera);
    const reference = await draw(await makeRenderer(await NoctilLighting.create({ mode: 'reference' })), scene, camera);
    expect(brightness(three)).toBeGreaterThan(0.01);
    const error = difference(reference, three);
    expect(error.mean).toBeLessThan(1e-4);
    expect(error.max).toBeLessThan(1e-2);
  });

  it('culling per tile and depth bin drops no light that reaches a pixel', async () => {
    const reference = await draw(await makeRenderer(await NoctilLighting.create({ mode: 'reference' })), scene, camera);
    const tiled = await draw(await makeRenderer(await NoctilLighting.create({ mode: 'tiled', shadows: false })), scene, camera);
    const error = difference(tiled, reference);
    expect(error.mean).toBeLessThan(1e-4);
    expect(error.max).toBeLessThan(1e-2);
  });
});

describe('toon materials', () => {
  // Their gradient lights a surface even from behind its normal.
  it.each(['reference', 'tiled'] as const)('are shaded as Three.js shades them, %s', async (mode) => {
    const { scene, camera } = litScene(9, 48, 8);
    scene.traverse((object) => {
      if (object instanceof Mesh) object.material = new MeshToonMaterial({ color: 0x88aacc });
    });
    const three = await draw(await makeRenderer(), scene, camera);
    const noctil = await draw(await makeRenderer(await NoctilLighting.create({ mode, shadows: false })), scene, camera);
    expect(brightness(three)).toBeGreaterThan(0.01);
    // The gradient's step is smoothed with screen derivatives, which differ
    // where neighbouring pixels walk different lights per tile.
    expect(difference(noctil, three).mean).toBeLessThan(mode === 'tiled' ? 1e-3 : 1e-4);
  });
});

describe('a light with no range that casts a shadow', () => {
  // A cube shadow needs a far plane: Three.js shades and shadows it.
  it('is shadowed as Three.js shadows it', async () => {
    const { scene, camera } = litScene(8, 0, 0);
    scene.traverse((object) => {
      object.castShadow = object.receiveShadow = true;
    });
    const light = new PointLight(0xffffff, 40, 0);
    light.position.set(1, 3, 1);
    light.castShadow = true;
    scene.add(light);
    // The second frame: shadow maps are drawn in the first.
    const shadowed = async (lighting?: NoctilLighting) => {
      const renderer = await makeRenderer(lighting);
      renderer.shadowMap.enabled = true;
      await draw(renderer, scene, camera);
      return draw(renderer, scene, camera);
    };
    const three = await shadowed();
    const noctil = await shadowed(await NoctilLighting.create());
    expect(brightness(three)).toBeGreaterThan(0.01);
    expect(difference(noctil, three).mean).toBeLessThan(1e-4);
  });
});

describe('a frame that grows', () => {
  // Past the room kept for growth, the tile masks move to a larger buffer:
  // the shaders must read the new one.
  const { scene, camera } = litScene(7, 48, 8);
  it.each([false, true])('is still culled right, WebGL %s', async (webgl) => {
    const reference = await draw(await makeRenderer(await NoctilLighting.create({ mode: 'reference' }), webgl), scene, camera, 256);
    const renderer = await makeRenderer(await NoctilLighting.create({ mode: 'tiled', shadows: false }), webgl);
    await draw(renderer, scene, camera, 64);
    const tiled = await draw(renderer, scene, camera, 256);
    expect(brightness(reference)).toBeGreaterThan(0.01);
    expect(difference(tiled, reference).mean).toBeLessThan(1e-4);
  });
});

describe('through an orthographic camera', () => {
  const { scene } = litScene(6, 48, 8);
  const camera = new OrthographicCamera(-9, 9, 9, -9, 0.1, 100);
  camera.position.set(4, 12, 9);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const ways = [
    { binning: 'cpu', webgl: false },
    { binning: 'gpu', webgl: false },
    { binning: 'cpu', webgl: true },
  ] as const;

  it.each(ways)('culling per tile drops no light, $binning binning, WebGL $webgl', async ({ binning, webgl }) => {
    const reference = await draw(await makeRenderer(await NoctilLighting.create({ mode: 'reference' }), webgl), scene, camera);
    const tiled = await draw(await makeRenderer(await NoctilLighting.create({ mode: 'tiled', binning, shadows: false }), webgl), scene, camera);
    expect(brightness(reference)).toBeGreaterThan(0.01);
    expect(difference(tiled, reference).mean).toBeLessThan(1e-4);
  });
});

describe('on WebGL 2', () => {
  const { scene, camera } = litScene(5, 48, 0);
  const ways = [
    { mode: 'reference', binning: 'cpu' },
    { mode: 'tiled', binning: 'cpu' },
    // No compute there: the CPU bins.
    { mode: 'tiled', binning: 'gpu' },
  ] as const;

  it.each(ways)('noctil shades every light as Three.js does, $mode, $binning binning', async ({ mode, binning }) => {
    const three = await draw(await makeRenderer(undefined, true), scene, camera);
    const noctil = await draw(await makeRenderer(await NoctilLighting.create({ mode, binning, shadows: false }), true), scene, camera);
    expect(brightness(three)).toBeGreaterThan(0.01);
    const error = difference(noctil, three);
    expect(error.mean).toBeLessThan(1e-4);
    expect(error.max).toBeLessThan(1e-2);
  });

  it('leaves lights that cast a shadow to Three.js', async () => {
    const { scene, camera } = litScene(4, 16, 4);
    // Spot lights and meshes: cube shadows of every point light would take
    // more textures than WebGL 2 binds.
    scene.traverse((object) => {
      if (!('isPointLight' in object)) object.castShadow = object.receiveShadow = true;
    });
    // The second frame: shadow maps are drawn in the first.
    const shadowed = async (lighting?: NoctilLighting) => {
      const renderer = await makeRenderer(lighting, true);
      renderer.shadowMap.enabled = true;
      await draw(renderer, scene, camera);
      return draw(renderer, scene, camera);
    };
    const three = await shadowed();
    const noctil = await shadowed(await NoctilLighting.create());
    expect(brightness(three)).toBeGreaterThan(0.01);
    expect(difference(noctil, three).mean).toBeLessThan(1e-4);
  });
});
