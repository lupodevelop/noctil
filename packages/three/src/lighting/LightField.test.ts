import { describe, expect, it } from 'vitest';
import { Color, PointLight } from 'three/webgpu';
import { FLOATS_PER_LIGHT, packLights } from './pack.js';
import { LightField } from './LightField.js';

describe('LightField', () => {
  it('packs a light as packLights packs the same point light', () => {
    const field = new LightField(4);
    field.set(2, { position: [1, 2, 3], color: new Color(0.2, 0.5, 1), intensity: 7, distance: 9, decay: 1.5 });
    const light = new PointLight(new Color(0.2, 0.5, 1), 7, 9, 1.5);
    light.position.set(1, 2, 3);
    light.updateMatrixWorld();
    const expected = new Float32Array(FLOATS_PER_LIGHT);
    packLights([light], expected);
    expect(Array.from(field.data.subarray(2 * FLOATS_PER_LIGHT, 3 * FLOATS_PER_LIGHT))).toEqual(Array.from(expected));
  });

  it('counts the lights up to the highest one set, and no further than its capacity', () => {
    const field = new LightField(3);
    expect(field.count).toBe(0);
    field.set(1, { position: [0, 0, 0] });
    expect(field.count).toBe(2);
    field.count = 1;
    expect(field.count).toBe(1);
    expect(() => field.set(3, { position: [0, 0, 0] })).toThrow(RangeError);
    expect(() => (field.count = 4)).toThrow(RangeError);
    expect(() => (field.count = -1)).toThrow(RangeError);
    expect(() => field.set(-1, { position: [0, 0, 0] })).toThrow(RangeError);
    field.count = 0;
    expect(field.count).toBe(0);
    field.count = 3;
    expect(field.count).toBe(3);
  });

  it('moves a light without touching the rest of it, or the others', () => {
    const field = new LightField(3);
    for (let i = 0; i < 3; i++) field.set(i, { position: [i, i, i], intensity: 3, distance: 5 });
    const before = Array.from(field.data);
    field.setPosition(1, 4, 5, 6);
    const after = Array.from(field.data);
    after.splice(FLOATS_PER_LIGHT, 3, ...before.slice(FLOATS_PER_LIGHT, FLOATS_PER_LIGHT + 3));
    expect(after).toEqual(before);
    expect(Array.from(field.data.subarray(FLOATS_PER_LIGHT, FLOATS_PER_LIGHT + 3))).toEqual([4, 5, 6]);
  });

  it('clears whatever was written in a slot before', () => {
    const field = new LightField(1);
    field.data.fill(7);
    field.set(0, { position: [0, 0, 0] });
    expect(Array.from(field.data.subarray(8))).toEqual([0, 0, 0, -1, 0, 0, 0, 0]);
  });

  it('defaults to a white light of intensity 1, range 0 (unbounded) and decay 2', () => {
    const field = new LightField(1);
    field.set(0, { position: [0, 0, 0] });
    const light = new PointLight();
    light.updateMatrixWorld();
    const expected = new Float32Array(FLOATS_PER_LIGHT);
    packLights([light], expected);
    expect(Array.from(field.data)).toEqual(Array.from(expected));
  });
});
