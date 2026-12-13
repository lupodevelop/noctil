import { describe, expect, it } from 'vitest';
import { DataTexture, DataUtils, HalfFloatType, IESSpotLight, LinearFilter, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, RedFormat, RepeatWrapping, Scene, SphereGeometry } from 'three/webgpu';
import { IESLoader } from 'three/addons/loaders/IESLoader.js';
import { NoctilLighting } from './NoctilLighting.js';
import { SIZE, around, brightness, difference, draw, litScene, makeRenderer, nextFrame, random } from '../test/render.js';

/**
 * A profile as `IESLoader` makes one, in half floats: vertical angles 0 to 180° across, and
 * `rows` horizontal angles down, 1 for a profile the same all round. This
 * one lights well past 90°, and unevenly round its axis.
 */
function profile(rows: number, seed: number): DataTexture {
  const next = random(seed);
  const lobes = 1 + Math.floor(next() * 3);
  const data = new Uint16Array(180 * rows);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < 180; x++) {
      const round = rows === 1 ? 1 : 0.6 + 0.4 * Math.sin((2 * Math.PI * lobes * y) / rows);
      data[y * 180 + x] = DataUtils.toHalfFloat(Math.max(0, Math.cos((x / 179) * Math.PI * 0.75)) * round);
    }
  const texture = new DataTexture(data, 180, rows, RedFormat, HalfFloatType);
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/** IES spot lights over the scene, tilted and turned every way, with two profiles round and one even, and shadow frames square and wide. */
function addIes(scene: Scene, seed: number, count: number): void {
  const next = random(seed);
  const profiles = [profile(360, seed), profile(360, seed + 1), profile(1, seed + 2)];
  for (let i = 0; i < count; i++) {
    const light = new IESSpotLight(0xffffff, 10 + next() * 30, 6 + next() * 8, 0.3 + next() * 0.9, next(), 2);
    light.color.setHSL(next(), 0.6, 0.6);
    light.iesMap = profiles[i % profiles.length]!;
    // A wide shadow frame stretches the turn round the axis.
    if (i % 2) light.shadow.mapSize.set(1024, 512);
    light.position.set((next() - 0.5) * 12, 1 + next() * 4, (next() - 0.5) * 12);
    light.target.position.set((next() - 0.5) * 10, 0, (next() - 0.5) * 10);
    scene.add(light, light.target);
  }
  scene.updateMatrixWorld();
}

/**
 * Share of pixels with a channel more than 1% off. The turn round a light's
 * axis is undefined in the plane through it square to the axis, where a
 * rounding picks either side: a few pixels there may take another row of
 * the profile.
 */
function offShare(a: Float32Array, b: Float32Array): number {
  let off = 0;
  for (let i = 0; i < a.length; i += 4)
    for (let c = 0; c < 3; c++)
      if (Math.abs(a[i + c]! - b[i + c]!) / Math.max(Math.abs(a[i + c]!), Math.abs(b[i + c]!), 1e-3) > 0.01) {
        off++;
        break;
      }
  return off / (a.length / 4);
}

describe.each([1, 2])('IES spot lights, scene %i', (seed) => {
  const { scene, camera } = litScene(seed, 4, 1);
  addIes(scene, seed + 20, 6);

  it.each(['reference', 'tiled'] as const)('shade as Three.js shades them, %s', async (mode) => {
    const three = await draw(await makeRenderer(), scene, camera);
    const noctil = await draw(await makeRenderer(await NoctilLighting.create({ mode, shadows: false })), scene, camera);
    expect(brightness(three)).toBeGreaterThan(0.01);
    expect(difference(noctil, three).mean).toBeLessThan(1e-4);
    expect(offShare(noctil, three)).toBeLessThan(1e-3);
  });

  it('shade as Three.js shades them, binned on the GPU', async () => {
    const three = await draw(await makeRenderer(), scene, camera);
    const noctil = await draw(await makeRenderer(await NoctilLighting.create({ mode: 'tiled', binning: 'gpu', shadows: false })), scene, camera);
    expect(difference(noctil, three).mean).toBeLessThan(1e-4);
    expect(offShare(noctil, three)).toBeLessThan(1e-3);
  });
});

describe('an IES spot light under a cutoff', () => {
  // 10 cd, 2 m above the floor, aimed away from it: the profile, not the
  // cone, lights the floor, at 100° off its axis.
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(20, 20), new MeshStandardMaterial({ roughness: 0.8 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const light = new IESSpotLight(0xffffff, 10, 0, 0.4, 0, 2);
  light.iesMap = profile(1, 3);
  light.position.set(0, 2, 0);
  light.target.position.set(0, 2 + 2 * Math.cos((80 * Math.PI) / 180), 2 * Math.sin((80 * Math.PI) / 180));
  scene.add(light, light.target);
  const camera = new PerspectiveCamera(40, 1, 0.1, 50);
  camera.position.set(0, 6, 0.01);
  camera.lookAt(0, 0, 0);
  scene.updateMatrixWorld();

  it.each([false, true])('respects the profile inside the cutoff and goes dark beyond it, WebGL %s', async (webgl) => {
    const below = async (reach: number) => {
      const lighting = await NoctilLighting.create({ mode: 'tiled', shadows: false, cutoff: 10 / reach ** 2 });
      return around(await draw(await makeRenderer(lighting, webgl), scene, camera), SIZE / 2, SIZE / 2);
    };
    const three = around(await draw(await makeRenderer(undefined, webgl), scene, camera), SIZE / 2, SIZE / 2);
    expect(three).toBeGreaterThan(0.001);
    // Far enough that the range's window takes nothing off, then short of the floor.
    expect(await below(20)).toBeCloseTo(three, 3);
    expect(await below(1.8)).toBe(0);
  });
});

// Two photometric files as LM-63 writes them: one the same all round, one
// measured in four quarters, mirrored past 180° as the loader mirrors it.
const ROUND = `IESNA:LM-63-2002
TILT=NONE
1 1000 1 7 1 1 2 0 0 0
1 1 100
0 30 60 90 120 150 180
0
1000 950 700 300 120 40 0`;
const QUARTERS = `IESNA:LM-63-2002
TILT=NONE
1 1000 1 5 3 1 2 0 0 0
1 1 100
0 45 90 135 180
0 90 180
1000 800 400 100 0
600 900 700 200 20
200 300 500 300 100`;

describe('profiles read by IESLoader', () => {
  it.each(['tiled', 'reference'] as const)('shade as Three.js shades them, %s', async (mode) => {
    const loader = new IESLoader();
    const profiles = [loader.parse(ROUND), loader.parse(QUARTERS)];
    const { scene, camera } = litScene(5, 2, 0);
    const next = random(9);
    for (let i = 0; i < 6; i++) {
      const light = new IESSpotLight(0xffffff, 0.02 + next() * 0.03, 10, 0.5);
      light.iesMap = profiles[i % 2]!;
      light.position.set((next() - 0.5) * 12, 1 + next() * 4, (next() - 0.5) * 12);
      light.target.position.set((next() - 0.5) * 10, 0, (next() - 0.5) * 10);
      scene.add(light, light.target);
    }
    scene.updateMatrixWorld();
    const three = await draw(await makeRenderer(), scene, camera);
    const noctil = await draw(await makeRenderer(await NoctilLighting.create({ mode, shadows: false })), scene, camera);
    expect(brightness(three)).toBeGreaterThan(0.01);
    expect(difference(noctil, three).mean).toBeLessThan(1e-4);
    expect(offShare(noctil, three)).toBeLessThan(1e-3);
  });
});

describe('an IES pendant lit up and down', () => {
  it('lights below it as Three.js does, though it points up', async () => {
    // A profile that sends light every way, on a lamp aimed at the ceiling:
    // the floor below is past 90° off its axis, behind its cone.
    const data = new Uint16Array(180).fill(DataUtils.toHalfFloat(1));
    const even = new DataTexture(data, 180, 1, RedFormat, HalfFloatType);
    even.minFilter = LinearFilter;
    even.magFilter = LinearFilter;
    even.wrapT = RepeatWrapping;
    even.needsUpdate = true;
    const scene = new Scene();
    const floor = new Mesh(new PlaneGeometry(20, 20), new MeshStandardMaterial({ roughness: 0.8 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -1.5;
    scene.add(floor);
    const light = new IESSpotLight(0xffffff, 5, 4, 0.4, 0, 2);
    light.iesMap = even;
    light.position.set(0, 0, 0);
    light.target.position.set(0.02, 1, 0);
    scene.add(light, light.target);
    const camera = new PerspectiveCamera(60, 1, 0.1, 50);
    // Under the lamp, looking down: no tile sees the half it points at.
    camera.position.set(0, -0.3, 0);
    camera.up.set(0, 0, -1);
    camera.lookAt(0, -1.5, 0);
    scene.updateMatrixWorld();
    const three = await draw(await makeRenderer(), scene, camera);
    const noctil = await draw(await makeRenderer(await NoctilLighting.create({ mode: 'tiled', shadows: false })), scene, camera);
    expect(brightness(three)).toBeGreaterThan(0.01);
    expect(difference(noctil, three).mean).toBeLessThan(1e-4);
    expect(offShare(noctil, three)).toBeLessThan(1e-3);
  });
});

describe('the shadow of an IES spot light', () => {
  // A profile the same all round lights below the light, though its narrow
  // cone points sideways: a ball under it shades the floor there.
  function underBall(castShadow: boolean) {
    const scene = new Scene();
    const floor = new Mesh(new PlaneGeometry(30, 30), new MeshStandardMaterial({ roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    const ball = new Mesh(new SphereGeometry(0.7, 32, 16), new MeshStandardMaterial());
    ball.position.set(0, 2, 0);
    ball.castShadow = castShadow;
    const light = new IESSpotLight(0xffffff, 40, 15, 0.2, 0, 2);
    light.iesMap = new DataTexture(new Uint16Array(180).fill(DataUtils.toHalfFloat(1)), 180, 1, RedFormat, HalfFloatType);
    light.iesMap.needsUpdate = true;
    light.position.set(0, 4, 0);
    light.target.position.set(5, 4, 0);
    light.castShadow = castShadow;
    scene.add(floor, ball, light, light.target);
    const camera = new PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0, 6, 8);
    camera.lookAt(0, 0, 0);
    scene.updateMatrixWorld();
    return { scene, camera };
  }

  it('is drawn on every face of the cube, not only those the cone sees', async () => {
    const lit = underBall(false);
    const shaded = underBall(true);
    const plain = await draw(await makeRenderer(await NoctilLighting.create({ shadows: false })), lit.scene, lit.camera);
    const renderer = await makeRenderer(await NoctilLighting.create({ shadows: { sourceRadius: 0 } }));
    for (let i = 0; i < 6; i++) {
      await nextFrame();
      await draw(renderer, shaded.scene, shaded.camera);
    }
    const shadowed = await draw(renderer, shaded.scene, shaded.camera);
    const centre = SIZE / 2;
    expect(around(plain, centre, centre)).toBeGreaterThan(0.05);
    expect(around(shadowed, centre, centre) / around(plain, centre, centre)).toBeLessThan(0.05);
  });
});
