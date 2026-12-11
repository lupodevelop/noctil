import { describe, expect, it } from 'vitest';
import { Color, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, RectAreaLight, RectAreaLightNode, Scene } from 'three/webgpu';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';
import { NoctilLighting } from './NoctilLighting.js';
import { SIZE, around, brightness, difference, draw, litScene, makeRenderer, random } from '../test/render.js';

RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());

/** Rect area lights of varied size, colour and aim over the scene. */
function addRects(scene: Scene, seed: number, count: number): RectAreaLight[] {
  const next = random(seed);
  const rects: RectAreaLight[] = [];
  for (let i = 0; i < count; i++) {
    const rect = new RectAreaLight(new Color().setHSL(next(), 0.7, 0.6), 2 + next() * 8, 0.5 + next() * 3, 0.3 + next() * 2);
    rect.position.set((next() - 0.5) * 12, 0.5 + next() * 4, (next() - 0.5) * 12);
    rect.lookAt((next() - 0.5) * 6, 0, (next() - 0.5) * 6);
    scene.add(rect);
    rects.push(rect);
  }
  scene.updateMatrixWorld();
  return rects;
}

describe.each([1, 2])('rect area lights, scene %i', (seed) => {
  const { scene, camera } = litScene(seed, 8, 2);
  addRects(scene, seed + 10, 6);

  it.each(['reference', 'tiled'] as const)('shade as Three.js shades them, %s', async (mode) => {
    const three = await draw(await makeRenderer(), scene, camera);
    const noctil = await draw(await makeRenderer(await NoctilLighting.create({ mode, shadows: false })), scene, camera);
    expect(brightness(three)).toBeGreaterThan(0.01);
    const error = difference(noctil, three);
    expect(error.mean).toBeLessThan(1e-4);
    expect(error.max).toBeLessThan(1e-2);
  });
});

describe('mirrored rect area lights', () => {
  // A negative scale turns the light's frame left-handed: Three.js then
  // lights the side its local +z points to.
  const { scene, camera } = litScene(3, 8, 2);
  for (const rect of addRects(scene, 13, 6)) rect.scale.set(-1, 1, 1);
  scene.updateMatrixWorld();

  it.each(['reference', 'tiled'] as const)('shade as Three.js shades them, %s', async (mode) => {
    const three = await draw(await makeRenderer(), scene, camera);
    const noctil = await draw(await makeRenderer(await NoctilLighting.create({ mode, shadows: false })), scene, camera);
    expect(brightness(three)).toBeGreaterThan(0.01);
    expect(difference(noctil, three).mean).toBeLessThan(1e-4);
  });
});

describe('a rect area light under a cutoff', () => {
  // A white 0.5 m square, 10 nits, 2 m above the floor facing down: its
  // light falls off as a point light of 10 × 0.25 would.
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(20, 20), new MeshStandardMaterial({ roughness: 0.8 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const rect = new RectAreaLight(0xffffff, 10, 0.5, 0.5);
  rect.position.set(0, 2, 0);
  rect.lookAt(0, 0, 0);
  scene.add(rect);
  const camera = new PerspectiveCamera(40, 1, 0.1, 50);
  camera.position.set(0, 6, 0.01);
  camera.lookAt(0, 0, 0);
  scene.updateMatrixWorld();
  const ways = [
    { mode: 'reference', binning: 'cpu' },
    { mode: 'tiled', binning: 'cpu' },
    { mode: 'tiled', binning: 'gpu' },
  ] as const;

  it.each(ways)('lights as far as its area makes it reach, from its farthest corner: $mode, $binning binning', async ({ mode, binning }) => {
    /** Floor right under the light, as noctil draws it with the cutoff that gives the light reach `reach`. */
    const below = async (reach: number) =>
      around(await draw(await makeRenderer(await NoctilLighting.create({ mode, binning, shadows: false, cutoff: 2.5 / reach ** 2 })), scene, camera), SIZE / 2, SIZE / 2);
    const three = around(await draw(await makeRenderer(), scene, camera), SIZE / 2, SIZE / 2);
    expect(three).toBeGreaterThan(0.01);
    // The floor is 2 m from its centre, within 1.7 + 0.35 of a corner.
    expect(await below(1.7)).toBeCloseTo(three, 4);
    expect(await below(1.6)).toBe(0);
  });
});

describe('a large rect area light under a cutoff', () => {
  it('lights to its range from its corners in every tile, as without tiles', async () => {
    // 4 m square, 2 m above the floor facing down, its range cut to 1 m:
    // it reaches the floor only past its centre's range, from its corners.
    const scene = new Scene();
    const floor = new Mesh(new PlaneGeometry(20, 20), new MeshStandardMaterial({ roughness: 0.8 }));
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    const rect = new RectAreaLight(0xffffff, 1, 4, 4);
    rect.position.set(0, 2, 0);
    rect.lookAt(0, 0, 0);
    scene.add(rect);
    const camera = new PerspectiveCamera(70, 1, 0.1, 50);
    camera.position.set(0, 4, 5);
    camera.lookAt(0, 0, 0);
    scene.updateMatrixWorld();
    // Luminance 1 over 16 m², at a cutoff of 16: a range of 1 m.
    const lit = (mode: 'reference' | 'tiled') => NoctilLighting.create({ mode, shadows: false, cutoff: 16 }).then(makeRenderer).then((r) => draw(r, scene, camera));
    const reference = await lit('reference');
    expect(brightness(reference)).toBeGreaterThan(0.005);
    expect(difference(await lit('tiled'), reference).mean).toBeLessThan(1e-4);
  });
});
