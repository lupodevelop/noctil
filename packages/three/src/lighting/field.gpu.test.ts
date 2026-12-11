import { describe, expect, it } from 'vitest';
import { PointLight, type Scene } from 'three/webgpu';
import { NoctilLighting } from './NoctilLighting.js';
import { LightField } from './LightField.js';
import { brightness, difference, draw, litScene, makeRenderer } from '../test/render.js';

/** The scene's point lights moved into a field: the same lights, without their objects. */
function intoField(scene: Scene): LightField {
  const points = scene.children.filter((o): o is PointLight => (o as PointLight).isPointLight === true);
  const field = new LightField(points.length);
  points.forEach((light, i) => {
    field.set(i, { position: [light.position.x, light.position.y, light.position.z], color: light.color, intensity: light.intensity, distance: light.distance, decay: light.decay });
    light.removeFromParent();
  });
  return field;
}

describe.each(['tiled', 'reference'] as const)('lights in a field, %s', (mode) => {
  it('light the scene as the same light objects do', async () => {
    const objects = litScene(6, 40, 6);
    const fielded = litScene(6, 40, 6);
    const field = intoField(fielded.scene);
    expect(field.count).toBe(40);
    const a = await draw(await makeRenderer(await NoctilLighting.create({ mode, shadows: false })), objects.scene, objects.camera);
    const lighting = await NoctilLighting.create({ mode, shadows: false });
    lighting.fields.push(field);
    const b = await draw(await makeRenderer(lighting), fielded.scene, fielded.camera);
    expect(brightness(a)).toBeGreaterThan(0.01);
    const error = difference(b, a);
    expect(error.mean).toBeLessThan(1e-4);
    expect(error.max).toBeLessThan(1e-2);
  });
});

describe('a field beyond the room left', () => {
  it('is cut at maxLights, as light objects are', async () => {
    const { scene, camera } = litScene(7, 0, 0);
    const field = new LightField(64);
    for (let i = 0; i < 64; i++) field.set(i, { position: [(i % 8) - 4, 1, Math.floor(i / 8) - 4], intensity: 4, distance: 4 });
    const all = await NoctilLighting.create({ shadows: false });
    all.fields.push(field);
    const some = await NoctilLighting.create({ shadows: false, maxLights: 8 });
    some.fields.push(field);
    const lit = brightness(await draw(await makeRenderer(all), scene, camera));
    const less = brightness(await draw(await makeRenderer(some), scene, camera));
    expect(less).toBeGreaterThan(0);
    expect(less).toBeLessThan(lit * 0.5);
  });
});
