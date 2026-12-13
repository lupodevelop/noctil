import { expect, it } from 'vitest';
import { Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene, SpotLight } from 'three/webgpu';
import { LightField } from './LightField.js';
import { NoctilLighting } from './NoctilLighting.js';
import { SIZE, around, difference, drawsInto, makeRenderer, nextFrame } from '../test/render.js';

const modes = [
  { mode: 'tiled', webgl: true },
  { mode: 'tiled', webgl: false },
  { mode: 'reference', webgl: true },
  { mode: 'reference', webgl: false },
] as const;

it.each(modes)('moves a light over a static material, $mode, WebGL $webgl', async ({ mode, webgl }) => {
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

it.each(modes)('uses the cone on the first frame with a spot light, $mode, WebGL $webgl', async ({ mode, webgl }) => {
  const lighting = await NoctilLighting.create({ mode, shadows: false });
  const renderer = await makeRenderer(lighting, webgl);
  const scene = new Scene();
  const camera = new PerspectiveCamera(90, 1, 0.1, 20);
  camera.position.z = 4;
  const point = new PointLight(0xffffff, 5, 6);
  const spot = new SpotLight(0xffffff, 5, 6, 0.4);
  point.position.set(0, 0, 2);
  spot.position.copy(point.position);
  scene.add(new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial()), point);
  const frame = drawsInto(renderer);
  try {
    const before = await frame(scene, camera);
    expect(around(before, SIZE / 4, SIZE / 2)).toBeGreaterThan(0.01);
    scene.remove(point);
    scene.add(spot);
    await nextFrame();
    const after = await frame(scene, camera);
    expect(around(after, SIZE / 2, SIZE / 2)).toBeGreaterThan(0.1);
    expect(around(after, SIZE / 4, SIZE / 2)).toBeLessThan(1e-4);
  } finally {
    lighting.dispose();
    await renderer.dispose();
  }
});

it.each(['object', 'field'])('updates attenuation immediately when the %s needs a different decay', async (source) => {
  const lighting = await NoctilLighting.create({ shadows: false });
  const renderer = await makeRenderer(lighting);
  const reference = await NoctilLighting.create({ mode: 'reference', shadows: false });
  const baseline = await makeRenderer(reference);
  const scene = new Scene();
  const camera = new PerspectiveCamera(90, 1, 0.1, 20);
  camera.position.z = 4;
  const point = new PointLight(0xffffff, 5, 6);
  point.position.z = 2;
  scene.add(new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial()), point);
  const frame = drawsInto(renderer);
  const truth = drawsInto(baseline);
  const field = new LightField(1);
  try {
    for (const decay of [2, 1, 0, 2]) {
      if (source === 'field' && decay === 1) {
        scene.remove(point);
        lighting.fields.push(field);
        reference.fields.push(field);
      }
      point.decay = decay;
      field.set(0, { position: [0, 0, 2], intensity: 5, distance: 6, decay });
      await nextFrame();
      const pixels = await frame(scene, camera);
      const expected = await truth(scene, camera);
      expect(around(expected, SIZE / 2, SIZE / 2)).toBeGreaterThan(0.1);
      expect(difference(pixels, expected).max).toBeLessThan(1e-4);
    }
  } finally {
    lighting.dispose();
    reference.dispose();
    await renderer.dispose();
    await baseline.dispose();
  }
});
