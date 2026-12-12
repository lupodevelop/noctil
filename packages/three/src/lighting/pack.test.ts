import { describe, expect, it } from 'vitest';
import { DataTexture, Group, IESSpotLight, PointLight, RectAreaLight, SpotLight, Vector3 } from 'three/webgpu';
import { FLOATS_PER_LIGHT, castsShadow, limitReach, packLights } from './pack.js';

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

function slot(out: Float32Array, light: number, row: number) {
  const o = light * FLOATS_PER_LIGHT + row * 4;
  return Array.from(out.subarray(o, o + 4));
}

describe('packLights', () => {
  it('writes half of a tube light, along its local x axis, in world space', () => {
    const parent = new Group();
    parent.rotation.z = Math.PI / 2;
    const light = new PointLight();
    light.userData.tubeLength = 0.8;
    light.rotation.y = Math.PI / 2;
    parent.add(light);
    parent.updateMatrixWorld();
    const out = new Float32Array(FLOATS_PER_LIGHT);
    packLights([light], out);
    const half = new Vector3(1, 0, 0).transformDirection(light.matrixWorld).multiplyScalar(0.4);
    const [x, y, z, w] = slot(out, 0, 3);
    expect(x).toBeCloseTo(half.x);
    expect(y).toBeCloseTo(half.y);
    expect(z).toBeCloseTo(half.z);
    expect(Math.hypot(x!, y!, z!)).toBeCloseTo(0.4);
    expect(w).toBe(0);
  });

  // A mirrored light has its back on the side of local -z, so that back ×
  // width is still along its local +y, as Three.js takes its height.
  it.each([1, -1])('writes a rect light as its back, half its width and its shape, which give its corners in world space, x scale %i', (mirror) => {
    const parent = new Group();
    parent.rotation.set(0.3, -1.1, 0.7);
    parent.scale.set(2 * mirror, 2, 2);
    const rect = new RectAreaLight(0xff8040, 3, 1.5, 0.6);
    rect.position.set(1, 2, -3);
    rect.lookAt(4, -1, 2);
    parent.add(rect);
    parent.updateMatrixWorld();
    const out = new Float32Array(FLOATS_PER_LIGHT).fill(7);
    packLights([rect], out);
    const world = (x: number, y: number, z: number) => new Vector3(x, y, z).transformDirection(rect.matrixWorld);
    const position = new Vector3().setFromMatrixPosition(rect.matrixWorld);
    expect(slot(out, 0, 0)).toEqual([position.x, position.y, position.z, 0].map(Math.fround));
    expect(slot(out, 0, 1)).toEqual([rect.color.r * 3, rect.color.g * 3, rect.color.b * 3, -1].map(Math.fround));
    const [bx, by, bz, bw] = slot(out, 0, 2) as [number, number, number, number];
    const back = new Vector3(bx, by, bz);
    expect(back.distanceTo(world(0, 0, mirror))).toBeLessThan(1e-6);
    expect(bw).toBe(0);
    const [hx, hy, hz, ratio] = slot(out, 0, 3) as [number, number, number, number];
    const half = new Vector3(hx, hy, hz);
    // Width and height are in the light's own units, as Three.js takes them.
    expect(half.distanceTo(world(1, 0, 0).multiplyScalar(0.75))).toBeLessThan(1e-6);
    expect(back.clone().cross(half).multiplyScalar(ratio).distanceTo(world(0, 1, 0).multiplyScalar(0.3))).toBeLessThan(1e-6);
  });

  it('writes an IES spot light as its back, the side its profile turns from, and its layer', () => {
    const light = new IESSpotLight(0xffffff, 5, 10, 0.6);
    light.iesMap = new DataTexture();
    light.shadow.mapSize.set(512, 256);
    light.position.set(1, 2, 3);
    light.target.position.set(-2, 0.5, 4);
    light.updateMatrixWorld();
    light.target.updateMatrixWorld();
    const out = new Float32Array(FLOATS_PER_LIGHT).fill(7);
    packLights([light], out, (profile) => (profile === light.iesMap ? 4 : -1));
    // Its back, and a cone of every angle: Three.js lights it all by the profile.
    const [bx, by, bz, bw] = slot(out, 0, 2) as [number, number, number, number];
    const back = new Vector3(3, 1.5, -1).normalize();
    expect(new Vector3(bx, by, bz).distanceTo(back)).toBeLessThan(1e-6);
    expect(bw).toBe(-1);
    // The side of its shadow camera, stretched as the camera's frame is.
    light.shadow.updateMatrices(light);
    const camera = light.shadow.camera;
    const side = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize().multiplyScalar(camera.projectionMatrix.elements[0]! / camera.projectionMatrix.elements[5]!);
    const [sx, sy, sz, layer] = slot(out, 0, 3) as [number, number, number, number];
    expect(new Vector3(sx, sy, sz).distanceTo(side)).toBeLessThan(1e-6);
    expect(Math.hypot(sx, sy, sz)).toBeCloseTo(0.5, 5);
    expect(layer).toBe(5);
    // Without layers, every profile is the first.
    packLights([light], out);
    expect(out[15]).toBe(1);
  });

  it('packs an IES spot light with no profile as a spot', () => {
    const ies = new IESSpotLight(0xffffff, 5, 10, 0.6, 0.3);
    const spot = new SpotLight(0xffffff, 5, 10, 0.6, 0.3);
    const out = new Float32Array(2 * FLOATS_PER_LIGHT);
    for (const l of [ies, spot]) l.updateMatrixWorld();
    packLights([ies, spot], out);
    expect(out.subarray(0, FLOATS_PER_LIGHT)).toEqual(out.subarray(FLOATS_PER_LIGHT));
  });

  it('gives a rect with no width no shape', () => {
    const rect = new RectAreaLight(0xffffff, 1, 0, 2);
    rect.updateMatrixWorld();
    const out = new Float32Array(FLOATS_PER_LIGHT).fill(7);
    packLights([rect], out);
    expect(slot(out, 0, 3)).toEqual([0, 0, 0, 0]);
  });

  it('keeps a tube its length on a scaled light', () => {
    const light = new PointLight();
    light.userData.tubeLength = 0.8;
    light.scale.setScalar(3);
    light.updateMatrixWorld();
    const out = new Float32Array(FLOATS_PER_LIGHT);
    packLights([light], out);
    expect(Math.hypot(...slot(out, 0, 3).slice(0, 3))).toBeCloseTo(0.4);
  });

  it('writes every float of a slot, whatever was there before', () => {
    const lights = [new PointLight(), new SpotLight(), new PointLight()];
    for (const l of lights) l.updateMatrixWorld();
    const out = new Float32Array(3 * FLOATS_PER_LIGHT).fill(7);
    packLights(lights, out);
    expect(slot(out, 2, 2)).toEqual([0, 0, 0, -1]);
    expect(slot(out, 1, 3)).toEqual([0, 0, 0, 0]);
  });

  it('gives other lights no tube, and spot lights none even when asked', () => {
    const point = new PointLight();
    const spot = new SpotLight();
    spot.userData.tubeLength = 2;
    point.userData.tubeLength = 'long';
    for (const l of [point, spot, new PointLight()]) {
      l.updateMatrixWorld();
      const out = new Float32Array(FLOATS_PER_LIGHT).fill(7);
      packLights([l], out);
      expect(slot(out, 0, 3)).toEqual([0, 0, 0, 0]);
    }
  });

  it('writes world position, cutoff distance, radiant color and decay of a point light', () => {
    const light = new PointLight(0xff8040, 3, 9, 1.5);
    light.position.set(1, 2, 3);
    light.updateMatrixWorld();
    const out = new Float32Array(FLOATS_PER_LIGHT);

    packLights([light], out);

    expect(slot(out, 0, 0)).toEqual([1, 2, 3, 9]);
    const [r, g, b, decay] = slot(out, 0, 1);
    expect(r).toBeCloseTo(light.color.r * 3);
    expect(g).toBeCloseTo(light.color.g * 3);
    expect(b).toBeCloseTo(light.color.b * 3);
    expect(decay).toBe(1.5);
  });

  it('gives point lights a spot term that always evaluates to 1', () => {
    const light = new PointLight();
    light.updateMatrixWorld();
    const out = new Float32Array(FLOATS_PER_LIGHT);

    packLights([light], out);

    const [dx, dy, dz, offset] = slot(out, 0, 2);
    const random = mulberry32(7);
    for (let i = 0; i < 50; i++) {
      const l = new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
      expect(smoothstep(0, 1, l.x * dx! + l.y * dy! + l.z * dz! - offset!)).toBe(1);
    }
  });

  it('encodes the spot cone so one smoothstep reproduces the Three.js attenuation', () => {
    const random = mulberry32(42);
    for (let n = 0; n < 20; n++) {
      const light = new SpotLight(0xffffff, 1, 10, 0.1 + random() * 1.3, random());
      light.position.set(random() * 10 - 5, random() * 10, random() * 10 - 5);
      light.target.position.set(random() * 4 - 2, random() * 4 - 2, random() * 4 - 2);
      light.updateMatrixWorld();
      light.target.updateMatrixWorld();
      const out = new Float32Array(FLOATS_PER_LIGHT);

      packLights([light], out);

      const [dx, dy, dz, offset] = slot(out, 0, 2);
      const coneCos = Math.cos(light.angle);
      const penumbraCos = Math.cos(light.angle * (1 - light.penumbra));
      // Direction from the light towards its target: the cone axis.
      const axis = light.target.position.clone().sub(light.position).normalize();
      for (let i = 0; i < 50; i++) {
        // Unit vector from a surface point to the light.
        const toLight = new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
        const expected = smoothstep(coneCos, penumbraCos, -toLight.dot(axis));
        const actual = smoothstep(0, 1, toLight.x * dx! + toLight.y * dy! + toLight.z * dz! - offset!);
        expect(actual).toBeCloseTo(expected, 4);
      }
    }
  });

  it('uses world space, not the local transform', () => {
    const group = new Group();
    group.position.set(10, 0, 0);
    const light = new PointLight();
    light.position.set(1, 0, 0);
    group.add(light);
    group.updateMatrixWorld();
    const out = new Float32Array(FLOATS_PER_LIGHT);

    packLights([light], out);

    expect(slot(out, 0, 0).slice(0, 3)).toEqual([11, 0, 0]);
  });

  it('packs lights one after another in input order', () => {
    const lights = [1, 2, 3].map((x) => {
      const light = new PointLight();
      light.position.set(x, 0, 0);
      light.updateMatrixWorld();
      return light;
    });
    const out = new Float32Array(FLOATS_PER_LIGHT * 3);

    packLights(lights, out);

    expect([0, 1, 2].map((i) => slot(out, i, 0)[0])).toEqual([1, 2, 3]);
  });

  it('refuses a buffer that cannot hold every light', () => {
    const lights = [new PointLight(), new PointLight()];
    expect(() => packLights(lights, new Float32Array(FLOATS_PER_LIGHT))).toThrow(RangeError);
  });
});

describe('limitReach', () => {
  const packed = (lights: PointLight[]) => {
    for (const l of lights) l.updateMatrixWorld();
    const out = new Float32Array(lights.length * FLOATS_PER_LIGHT);
    packLights(lights, out);
    return out;
  };

  it('ends a light where its illuminance falls under the cutoff', () => {
    // Luminance 4 with inverse square falloff falls to 0.01 at 20 m.
    const out = packed([new PointLight(0xffffff, 4, 0, 2)]);
    limitReach(out, 1, 0.01);
    expect(out[3]).toBeCloseTo(20, 4);
  });

  it('uses the same culling radius with either fade and leaves the default tag clear', () => {
    const normal = packed([new PointLight(0xffffff, 4, 20)]);
    const edge = normal.slice();
    limitReach(normal, 1, 0.04);
    limitReach(edge, 1, 0.04, true);
    expect(normal[15]).toBe(0);
    expect(normal.slice(0, 15)).toEqual(edge.slice(0, 15));
  });

  it('keeps the original range ratio only for plain shortened points and spots', () => {
    const tube = new PointLight(0xffffff, 4, 20);
    tube.userData.tubeLength = 2;
    const spot = new SpotLight(0xffffff, 4, 20);
    spot.position.set(0, 3, 0);
    const out = packed([new PointLight(0xffffff, 4, 20), tube, new PointLight(0xffffff, 4, 8)]);
    const cone = new Float32Array(FLOATS_PER_LIGHT);
    spot.updateMatrixWorld();
    packLights([spot], cone);
    limitReach(cone, 1, 0.04, true);
    limitReach(out, 3, 0.04, true);
    expect(out[3]).toBe(10);
    expect(out[15]).toBe(-0.5);
    expect(cone[15]).toBe(-0.5);
    expect(out[FLOATS_PER_LIGHT + 15]).toBe(0);
    expect(out[2 * FLOATS_PER_LIGHT + 15]).toBe(0);
  });

  it('keeps a shorter range the light already has', () => {
    const out = packed([new PointLight(0xffffff, 4, 5, 2)]);
    limitReach(out, 1, 0.01);
    expect(out[3]).toBe(5);
  });

  it('weighs colours by how bright they look, and follows the decay', () => {
    const out = packed([new PointLight(0x0000ff, 4, 0, 2), new PointLight(0xffffff, 8, 0, 1)]);
    limitReach(out, 2, 0.01);
    // Pure blue weighs 0.0722.
    expect(out[3]).toBeCloseTo(Math.sqrt((4 * 0.0722) / 0.01), 3);
    expect(out[FLOATS_PER_LIGHT + 3]).toBeCloseTo(8 / 0.01, 2);
  });

  it('leaves lights with no falloff, lights past the count and a cutoff of 0 as they are', () => {
    const out = packed([new PointLight(0xffffff, 4, 0, 0), new PointLight(0xffffff, 4, 0, 2), new PointLight(0xffffff, 4, 0, 2)]);
    limitReach(out, 2, 0.01);
    expect(out[3]).toBe(0);
    expect(out[FLOATS_PER_LIGHT + 3]).toBeCloseTo(20, 4);
    expect(out[2 * FLOATS_PER_LIGHT + 3]).toBe(0);
    const off = packed([new PointLight(0xffffff, 4, 0, 2)]);
    limitReach(off, 1, 0);
    expect(off[3]).toBe(0);
  });

  it('takes a rect light as a point light of its radiance times its area', () => {
    // 3 m by 0.5 m, turned so half its width has every component.
    const rect = new RectAreaLight(0xffffff, 4, 3, 0.5);
    rect.lookAt(1, 2, 3);
    rect.rotateZ(0.4);
    rect.updateMatrixWorld();
    const out = new Float32Array(FLOATS_PER_LIGHT);
    packLights([rect], out);
    limitReach(out, 1, 0.01);
    expect(out[3]).toBeCloseTo(Math.sqrt((4 * 1.5) / 0.01), 3);
  });

  it('gives a dark light a tiny reach, not 0, which would mean unbounded', () => {
    const out = packed([new PointLight(0xffffff, 0, 0, 2)]);
    limitReach(out, 1, 0.01);
    expect(out[3]).toBeGreaterThan(0);
    expect(out[3]).toBeLessThan(1e-3);
  });
});

describe('castsShadow', () => {
  it('is true of point and spot lights that cast one, never of rect lights', () => {
    const lights = [new PointLight(), new SpotLight(), new RectAreaLight()];
    expect(lights.map(castsShadow)).toEqual([false, false, false]);
    for (const l of lights) l.castShadow = true;
    expect(lights.map(castsShadow)).toEqual([true, true, false]);
    expect(castsShadow(undefined)).toBe(false);
  });
});
