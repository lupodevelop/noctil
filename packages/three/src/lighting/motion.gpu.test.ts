import { describe, expect, it } from 'vitest';
import { vec3 } from 'three/tsl';
import { NoctilLighting } from './NoctilLighting.js';
import { LightField } from './LightField.js';
import type { TslNode } from './tsl.js';
import { brightness, difference, draw, litScene, makeRenderer, nextFrame } from '../test/render.js';

const grid = (shift: number) => {
  const field = new LightField(16);
  for (let i = 0; i < 16; i++) field.set(i, { position: [(i % 4) * 3 - 4.5 + shift, 0.6, Math.floor(i / 4) * 3 - 4.5], intensity: 3, distance: 4 });
  return field;
};

describe('a field moved on the GPU', () => {
  it('lights the scene as the same lights placed where it moves them', async () => {
    const placed = litScene(9, 0, 0);
    const moved = litScene(9, 0, 0);
    const a = await NoctilLighting.create({ binning: 'gpu', shadows: false });
    a.fields.push(grid(1.5));
    const b = await NoctilLighting.create({ binning: 'gpu', shadows: false });
    const field = grid(0);
    field.motion = (_index: TslNode, position: TslNode) => position.add(vec3(1.5, 0, 0));
    b.fields.push(field);
    const expected = await draw(await makeRenderer(a), placed.scene, placed.camera);
    const renderer = await makeRenderer(b);
    await draw(renderer, moved.scene, moved.camera);
    await nextFrame();
    const actual = await draw(renderer, moved.scene, moved.camera);
    expect(brightness(expected)).toBeGreaterThan(0.005);
    const error = difference(actual, expected);
    expect(error.mean).toBeLessThan(1e-4);
    expect(error.max).toBeLessThan(1e-2);
  });

  it('keeps the CPU from moving it: its lights stay where it set them', async () => {
    const field = grid(0);
    field.motion = (_index: TslNode, position: TslNode) => position.add(vec3(1.5, 0, 0));
    const [x, y, z] = field.data;
    expect([x, y, z]).toEqual([-4.5, Math.fround(0.6), -4.5]);
  });

  it('takes up changes made to its lights after the first frame', async () => {
    const placed = litScene(9, 0, 0);
    const moved = litScene(9, 0, 0);
    const a = await NoctilLighting.create({ binning: 'gpu', shadows: false });
    a.fields.push(grid(-2));
    const b = await NoctilLighting.create({ binning: 'gpu', shadows: false });
    const field = grid(0);
    field.motion = (_index: TslNode, position: TslNode) => position;
    b.fields.push(field);
    const expected = await draw(await makeRenderer(a), placed.scene, placed.camera);
    const renderer = await makeRenderer(b);
    await draw(renderer, moved.scene, moved.camera);
    for (let i = 0; i < 16; i++) field.setPosition(i, (i % 4) * 3 - 6.5, 0.6, Math.floor(i / 4) * 3 - 4.5);
    await nextFrame();
    const actual = await draw(renderer, moved.scene, moved.camera);
    expect(difference(actual, expected).mean).toBeLessThan(1e-4);
  });
});

describe('fields past maxLights on the GPU', () => {
  it('are taken in the order of lighting.fields, moved on the GPU or not', async () => {
    const { scene, camera } = litScene(9, 0, 0);
    const a = await NoctilLighting.create({ binning: 'gpu', shadows: false, maxLights: 16 });
    a.fields.push(grid(0));
    const b = await NoctilLighting.create({ binning: 'gpu', shadows: false, maxLights: 16 });
    const first = grid(0);
    first.motion = (_index: TslNode, position: TslNode) => position;
    b.fields.push(first, grid(1.5));
    const expected = await draw(await makeRenderer(a), scene, camera);
    const renderer = await makeRenderer(b);
    await draw(renderer, scene, camera);
    await nextFrame();
    const actual = await draw(renderer, scene, camera);
    expect(brightness(expected)).toBeGreaterThan(0.005);
    expect(difference(actual, expected).mean).toBeLessThan(1e-4);
  });
});
