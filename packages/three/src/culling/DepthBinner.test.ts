import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { OrthographicCamera, PerspectiveCamera, PointLight } from 'three/webgpu';
import { FLOATS_PER_LIGHT, packLights } from '../lighting/pack.js';
import { loadWasmSync } from '../wasm.js';
import { DepthBinner } from './DepthBinner.js';
import { LightField } from '../lighting/LightField.js';

beforeAll(() => {
  loadWasmSync(readFileSync(new URL('../../wasm/noctil_wasm_bg.wasm', import.meta.url)));
});

function camera() {
  const c = new PerspectiveCamera(60, 1, 0.5, 100);
  c.position.set(0, 0, 0);
  c.updateMatrixWorld();
  return c;
}

function lightAtDepth(depth: number, range = 1) {
  const light = new PointLight(0xffffff, 1, range);
  light.position.set(0, 0, -depth);
  light.updateMatrixWorld();
  return light;
}

describe('DepthBinner', () => {
  it('returns the packed lights sorted from near to far', () => {
    const lights = [lightAtDepth(30), lightAtDepth(10), lightAtDepth(20)];
    const result = new DepthBinner(16).update(lights, camera());

    // The camera sits at the origin unturned: camera space is world space.
    const expected = new Float32Array(3 * FLOATS_PER_LIGHT);
    packLights([lights[1]!, lights[2]!, lights[0]!], expected);
    expect(Array.from(result.viewLights)).toEqual(Array.from(expected));
    expect(Array.from(result.order)).toEqual([1, 2, 0]);
    expect(Array.from(result.spheres)).toEqual([0, 0, -10, 1, 0, 0, -20, 1, 0, 0, -30, 1]);
  });

  it('ends unbounded lights where their light falls under the cutoff', () => {
    const light = new PointLight(0xffffff, 4, 0, 2);
    light.position.set(0, 0, -10);
    light.updateMatrixWorld();
    const { spheres } = new DepthBinner(16).update([light], camera(), [], 8, 1);
    expect(spheres[3]).toBeCloseTo(2, 5);
  });

  it('gives light positions relative to the camera', () => {
    const cam = camera();
    cam.position.set(5, 2, 0);
    cam.updateMatrixWorld();
    const light = lightAtDepth(10);
    const { viewLights } = new DepthBinner(16).update([light], cam);
    expect(Array.from(viewLights.subarray(0, 3))).toEqual([-5, -2, -10]);
  });

  it('exposes one [min, max] pair per bin, pointing at the sorted lights', () => {
    const binner = new DepthBinner(10);
    // Near 0.5, far 100: bins are 9.95 deep. Depth 25 ± 1 lies in bin 2.
    const result = binner.update([lightAtDepth(25)], camera());

    expect(result.bins.length).toBe(20);
    expect(Array.from(result.bins.subarray(4, 6))).toEqual([0, 0]);
    const empty = [0, 1, 3, 4, 5, 6, 7, 8, 9].map((b) => Array.from(result.bins.subarray(b * 2, b * 2 + 2)));
    expect(empty.every(([min, max]) => min! > max!)).toBe(true);
  });

  it('leaves out the lights the camera cannot see', () => {
    const behind = lightAtDepth(-10);
    const aside = lightAtDepth(10);
    aside.position.x = 40;
    aside.updateMatrixWorld();
    const lights = [behind, lightAtDepth(30), aside, lightAtDepth(10), lightAtDepth(200)];
    const result = new DepthBinner(16).update(lights, camera());

    expect(result.count).toBe(2);
    expect(Array.from(result.order)).toEqual([3, 1]);
    expect(result.viewLights.length).toBe(2 * FLOATS_PER_LIGHT);
    expect(Array.from(result.spheres)).toEqual([0, 0, -10, 1, 0, 0, -30, 1]);
  });

  it('follows the camera as it turns', () => {
    const cam = camera();
    const binner = new DepthBinner(16);
    const lights = [lightAtDepth(10), lightAtDepth(-10)];
    expect(Array.from(binner.update(lights, cam).order)).toEqual([0]);
    cam.rotation.y = Math.PI;
    cam.updateMatrixWorld();
    expect(Array.from(binner.update(lights, cam).order)).toEqual([1]);
  });

  it('keeps every light for a camera without perspective', () => {
    const cam = new OrthographicCamera(-1, 1, 1, -1, 0.5, 100);
    cam.updateMatrixWorld();
    const lights = [lightAtDepth(-10), lightAtDepth(10)];
    expect(new DepthBinner(16).update(lights, cam).count).toBe(2);
  });

  it('bins the lights of fields after the light objects, numbered on from them', () => {
    const field = new LightField(8);
    field.set(0, { position: [0, 0, -20], distance: 1 });
    field.set(1, { position: [0, 0, -5], distance: 1 });
    // In use but out of view: left out like any light.
    field.set(2, { position: [0, 0, 20], distance: 1 });
    const result = new DepthBinner(16).update([lightAtDepth(10)], camera(), [field]);
    expect(result.count).toBe(3);
    expect(Array.from(result.order)).toEqual([2, 0, 1]);
    expect(Array.from(result.spheres)).toEqual([0, 0, -5, 1, 0, 0, -10, 1, 0, 0, -20, 1]);
  });

  it('takes only the lights a field has in use, and no more than its own room', () => {
    const big = new LightField(4);
    for (let i = 0; i < 4; i++) big.set(i, { position: [0, 0, -2 - i], distance: 1 });
    big.count = 3;
    expect(new DepthBinner(8).update([], camera(), [big]).count).toBe(3);
    expect(new DepthBinner(8).update([lightAtDepth(10)], camera(), [big], 2).count).toBe(2);
  });

  it('gives fields only the room the light objects leave, however bright', () => {
    const bright = new LightField(3);
    for (let i = 0; i < 3; i++) bright.set(i, { position: [i, 0, -5], distance: 1, intensity: 9 });
    const dim = lightAtDepth(10);
    dim.intensity = 0.1;
    expect(Array.from(new DepthBinner(8).update([dim], camera(), [bright], 2).order).sort()).toEqual([0, 1]);
    // The room the first field takes is gone for the next one.
    const first = new LightField(2);
    for (let i = 0; i < 2; i++) first.set(i, { position: [i, 0, -8], distance: 1, intensity: 0.2 });
    expect(Array.from(new DepthBinner(8).update([dim], camera(), [first, bright], 3).order).sort()).toEqual([0, 1, 2]);
  });

  it('keeps the most important within its limit, lights of fields as well', () => {
    const bright = new LightField(3);
    for (let i = 0; i < 3; i++) bright.set(i, { position: [2 - i, 0, -6], distance: 1, intensity: 9 });
    const dim = lightAtDepth(10);
    dim.intensity = 0.1;
    expect(Array.from(new DepthBinner(8).update([dim], camera(), [bright], 8, 0, 2).order).sort()).toEqual([2, 3]);
    expect(new DepthBinner(8).update([dim], camera(), [bright], 3, 0, 8).count).toBe(3);
  });

  it('lays fields one after another', () => {
    const near = new LightField(2);
    near.set(0, { position: [0, 0, -3], distance: 1 });
    near.set(1, { position: [0, 0, -4], distance: 1 });
    const far = new LightField(1);
    far.set(0, { position: [0, 0, -30], distance: 1 });
    const result = new DepthBinner(16).update([lightAtDepth(10)], camera(), [near, far]);
    expect(Array.from(result.order)).toEqual([1, 2, 0, 3]);
    expect(Array.from(result.spheres.filter((_, i) => i % 4 === 2))).toEqual([-3, -4, -10, -30]);
  });

  it('keeps only as many light objects as there is room for', () => {
    const lights = [lightAtDepth(10), lightAtDepth(5), lightAtDepth(20)];
    const result = new DepthBinner(16).update(lights, camera(), [], 2);
    expect(Array.from(result.order)).toEqual([1, 0]);
  });

  it('fills its room with lights in view, the most important first', () => {
    const behind = lightAtDepth(-10);
    const dim = lightAtDepth(10);
    dim.intensity = 0.5;
    const bright = lightAtDepth(10);
    bright.position.x = 1;
    bright.updateMatrixWorld();
    bright.intensity = 3;
    expect(new DepthBinner(16).update([behind, dim, bright], camera(), [], 2).count).toBe(2);
    expect(Array.from(new DepthBinner(16).update([behind, dim, bright], camera(), [], 1).order)).toEqual([2]);
  });

    it('cannot be used after dispose', () => {
    const binner = new DepthBinner(4);
    binner.dispose();
    expect(() => binner.update([], camera())).toThrow();
  });

  it('keeps its views right while the light count grows and shrinks', () => {
    const binner = new DepthBinner(8);
    for (const count of [1, 600, 3, 2000, 0]) {
      const lights = Array.from({ length: count }, (_, i) => lightAtDepth(1 + (i % 90)));
      const result = binner.update(lights, camera());
      expect(result.order.length).toBe(count);
      expect(result.viewLights.length).toBe(count * FLOATS_PER_LIGHT);
      const depths = Array.from({ length: count }, (_, k) => -result.viewLights[k * FLOATS_PER_LIGHT + 2]!);
      expect(depths).toEqual([...depths].sort((a, b) => a - b));
    }
  });
});

describe('DepthBinner arguments', () => {
  it('refuses no bins', () => {
    expect(() => new DepthBinner(0)).toThrow(/bin/);
  });

  it('refuses tiles of no size, and keeps working after', () => {
    const binner = new DepthBinner(16);
    binner.update([lightAtDepth(10)], camera());
    expect(() => binner.tileMasks(64, 64, 0)).toThrow(/tile/);
    expect(binner.update([lightAtDepth(10)], camera()).count).toBe(1);
    expect(binner.tileMasks(64, 64, 16).length).toBe(16);
  });
});

describe('DepthBinner tile masks', () => {
  it('set a bit for each tile a light reaches, as the GPU tile pass does', () => {
    const binner = new DepthBinner(16);
    // One light right ahead, one that reaches everywhere.
    const ahead = lightAtDepth(10, 1);
    const everywhere = new PointLight(0xffffff, 1, 0);
    everywhere.position.set(-30, 0, -10);
    everywhere.updateMatrixWorld();
    const { count, order } = binner.update([ahead, everywhere], camera());
    expect(count).toBe(2);
    const masks = binner.tileMasks(64, 64, 16);
    expect(masks.length).toBe(16);
    const bitOf = (input: number) => 1 << order.indexOf(input);
    const lit = (input: number) => Array.from(masks, (word) => (word & bitOf(input) ? 1 : 0));
    // Tiles in rows of 4: the near light covers the four in the middle.
    expect(lit(0)).toEqual([0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0]);
    expect(lit(1)).toEqual(new Array(16).fill(1));
  });

  it('use as many words a tile as 32 lights take', () => {
    const binner = new DepthBinner(16);
    const lights = Array.from({ length: 33 }, (_, i) => lightAtDepth(5 + i, 0.5));
    binner.update(lights, camera());
    expect(binner.tileMasks(32, 32, 16).length).toBe(4 * 2);
  });
});
