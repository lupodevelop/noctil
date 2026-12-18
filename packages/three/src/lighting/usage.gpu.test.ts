import { AmbientLight, PointLight } from 'three/webgpu';
import { expect, it, onTestFinished } from 'vitest';
import { LightBudget } from '../budget/LightBudget.js';
import { draw, litScene, makeRenderer, nextFrame } from '../test/render.js';
import { LightField } from './LightField.js';
import { NoctilLighting } from './NoctilLighting.js';

it.each(['cpu', 'gpu', 'webgl', 'reference'] as const)('reports the last light selection on %s', async (path) => {
  const lighting = await NoctilLighting.create({
    maxLights: 3,
    shadows: false,
    binning: path === 'cpu' ? 'cpu' : 'gpu',
    mode: path === 'reference' ? 'reference' : 'tiled',
  });
  const renderer = await makeRenderer(lighting, path === 'webgl');
  const budget = new LightBudget({ targetMs: 16, minLights: 1, maxLights: 1 });
  lighting.lightBudget = budget;
  onTestFinished(() => {
    budget.dispose();
    lighting.dispose();
    renderer.dispose();
  });
  const { scene, camera } = litScene(1, 0, 0);
  scene.add(new AmbientLight(), new PointLight());
  const field = new LightField(3);
  field.set(0, { position: [0, 1, 0], distance: 4 });
  field.set(1, { position: [1000, 0, 0], distance: 1 });
  field.set(2, { position: [0, 0, 0] });
  lighting.fields.push(field);
  await draw(renderer, scene, camera);
  expect(lighting.lightUsage()).toBeNull();
  lighting.diagnostics = true;
  await nextFrame();
  await draw(renderer, scene, camera);
  const first = lighting.lightUsage();
  expect(first).toEqual({
    binning: path === 'webgl' ? 'cpu' : path,
    handled: 3, three: 1, fieldOverflow: 1, unbounded: 1,
    culled: path === 'gpu' ? null : path === 'reference' ? 0 : 1,
    budgetDropped: path === 'gpu' ? null : path === 'reference' ? 0 : 1,
    kept: path === 'gpu' ? null : path === 'reference' ? 3 : 1,
  });
  scene.add(new PointLight(), new PointLight(), new PointLight());
  await nextFrame();
  await draw(renderer, scene, camera);
  expect(lighting.lightUsage()).toMatchObject({ handled: 3, three: 2, fieldOverflow: 3, unbounded: 3 });
  expect(first?.three).toBe(1);
  lighting.diagnostics = false;
  expect(lighting.lightUsage()).toBeNull();
});

it('counts ranges after cutoff but keeps GPU motion fields at their original range', async () => {
  const lighting = await NoctilLighting.create({ binning: 'gpu', cutoff: 0.1, shadows: false });
  const renderer = await makeRenderer(lighting);
  const { scene, camera } = litScene(1, 0, 0);
  scene.add(new PointLight());
  const field = new LightField(1);
  field.set(0, { position: [0, 1, 0] });
  field.motion = (_, position) => position;
  lighting.fields.push(field);
  lighting.diagnostics = true;
  await nextFrame();
  await draw(renderer, scene, camera);
  expect(lighting.lightUsage()).toMatchObject({ handled: 2, unbounded: 1 });
  lighting.dispose();
  expect(lighting.lightUsage()).toBeNull();
  renderer.dispose();
});

it('includes a fading light in kept until it goes dark', async () => {
  const lighting = await NoctilLighting.create({ shadows: false });
  const renderer = await makeRenderer(lighting);
  const budget = new LightBudget({ targetMs: 16, minLights: 1, maxLights: 1, fadeFrames: 2 });
  onTestFinished(() => {
    budget.dispose();
    lighting.dispose();
    renderer.dispose();
  });
  const { scene, camera } = litScene(1, 0, 0);
  const a = new PointLight(0xffffff, 10);
  const b = new PointLight(0xffffff, 1);
  scene.add(a, b);
  lighting.lightBudget = budget;
  lighting.diagnostics = true;
  await draw(renderer, scene, camera);
  expect(lighting.lightUsage()).toMatchObject({ kept: 1, budgetDropped: 1 });
  b.intensity = 100;
  await nextFrame();
  await draw(renderer, scene, camera);
  expect(lighting.lightUsage()).toMatchObject({ kept: 2, budgetDropped: 0 });
  await nextFrame();
  await draw(renderer, scene, camera);
  expect(lighting.lightUsage()).toMatchObject({ kept: 1, budgetDropped: 1 });
});
