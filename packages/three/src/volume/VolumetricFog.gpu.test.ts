import { describe, expect, it } from 'vitest';
import { Color, DataTexture, DataUtils, DoubleSide, FloatType, HalfFloatType, IESSpotLight, LinearFilter, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, RectAreaLight, RectAreaLightNode, RedFormat, RenderPipeline, RenderTarget, RepeatWrapping, Scene, SpotLight, Vector3 } from 'three/webgpu';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';
import type { WebGPURenderer } from 'three/webgpu';
import { float, pass, vec3 } from 'three/tsl';
import { NoctilLighting } from '../lighting/NoctilLighting.js';
import { SIZE, makeRenderer, nextFrame } from '../test/render.js';
import { volumetricFog, type VolumetricFogNode, type VolumetricFogOptions } from './VolumetricFog.js';

const RANGE = 100;

/** A camera at the origin looking down -z, and a wall facing it at `depth`. */
function room(depth: number, lit: boolean) {
  const scene = new Scene();
  const wall = new Mesh(new PlaneGeometry(400, 400), lit ? new MeshStandardMaterial({ color: 0x000000, roughness: 1 }) : new MeshBasicMaterial({ color: 0xffffff }));
  wall.position.z = -depth;
  scene.add(wall);
  const camera = new PerspectiveCamera(60, 1, 0.1, 200);
  camera.updateMatrixWorld();
  return { scene, camera };
}

/**
 * The fog over the scene after `frames` frames, enough for it to settle.
 * `move` runs before each frame.
 */
async function render(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, set: (fog: VolumetricFogNode) => void, { slices = 64, frames = 40, move = (_frame: number) => {}, options = {} as VolumetricFogOptions } = {}) {
  const scenePass = pass(scene, camera, { samples: 0 });
  // Through another node, as a composed frame would be.
  const fog = volumetricFog(scenePass.getTextureNode('output').mul(1), scenePass.getTextureNode('depth'), scene, camera, { range: RANGE, slices, ...options });
  set(fog);
  const pipeline = new RenderPipeline(renderer, fog);
  pipeline.outputColorTransform = false;
  const target = new RenderTarget(SIZE, SIZE, { type: FloatType });
  renderer.setRenderTarget(target);
  for (let i = 0; i < frames; i++) {
    move(i);
    await nextFrame();
    pipeline.render();
  }
  const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Float32Array;
  renderer.setRenderTarget(null);
  target.dispose();
  return pixels;
}

/**
 * Light a point light of intensity 400 at (`side`, 0, -12) scatters toward the
 * camera along the centre ray, through fog of `density`, marched finely.
 * `lit` is the share of the light that reaches each point of the ray.
 */
function march(density: number, g: number, lit = (_t: number) => 1, side = 4): number {
  let scattered = 0;
  const step = 0.01;
  for (let t = step / 2; t < 90; t += step) {
    const r2 = (t - 12) ** 2 + side * side;
    const cosine = (12 - t) / Math.sqrt(r2);
    const phase = (1 - g * g) / (4 * Math.PI * (1 + g * g - 2 * g * cosine) ** 1.5);
    scattered += ((density * 400 * phase * lit(t)) / r2) * Math.exp(-density * t) * step;
  }
  return scattered;
}

/**
 * The same through the pixel `(x, y)` of the frame, for a lamp reaching
 * `range` (0: unbounded): light scattered along its ray up to the wall at
 * depth 90, and the share of the wall seen.
 */
function marchPixel(density: number, x: number, y: number, range = 0): { scattered: number; through: number } {
  const tan = Math.tan(Math.PI / 6);
  const ray = [((x + 0.5) / (SIZE / 2) - 1) * tan, (1 - (y + 0.5) / (SIZE / 2)) * tan, -1];
  const length = Math.hypot(ray[0]!, ray[1]!, 1);
  const dir = ray.map((v) => v / length);
  let scattered = 0;
  const step = 0.01;
  for (let t = step / 2; t < 90 * length; t += step) {
    const r2 = (4 - dir[0]! * t) ** 2 + (dir[1]! * t) ** 2 + (-12 - dir[2]! * t) ** 2;
    // Three.js' window: the light fades to nothing at its range.
    const window = range > 0 ? Math.max(0, 1 - (r2 / (range * range)) ** 2) ** 2 : 1;
    scattered += ((density * 400 * window) / (4 * Math.PI * r2)) * Math.exp(-density * t) * step;
  }
  return { scattered, through: Math.exp(-density * 90 * length) };
}

/**
 * Density of a plume rising from `base`, as documented on `FogPlume`, with
 * no turbulence.
 */
function plumeDensity(p: number[], base: number[], radius: number, height: number, density: number): number {
  const h = p[1]! - base[1]!;
  if (h < 0 || h > height) return 0;
  const u = Math.min(1, Math.max(0, (h - height / 2) / (height / 2)));
  const fade = 1 - u * u * (3 - 2 * u);
  const r = radius * (1 + h / height);
  const d2 = (p[0]! - base[0]!) ** 2 + (p[2]! - base[2]!) ** 2;
  return density * Math.exp(-d2 / (r * r)) * fade;
}

/** Share of the wall at `depth` seen through the 8 px tile `(tx, ty)`, its rays' optical depths averaged as froxels do. */
function seenThroughTile(tx: number, ty: number, depth: number, sigma: (p: number[]) => number): number {
  const tan = Math.tan(Math.PI / 6);
  let total = 0;
  for (let y = ty * 8; y < ty * 8 + 8; y++)
    for (let x = tx * 8; x < tx * 8 + 8; x++) {
      const ray = [((x + 0.5) / (SIZE / 2) - 1) * tan, (1 - (y + 0.5) / (SIZE / 2)) * tan, -1];
      const step = 0.01;
      for (let t = step / 2; t < depth; t += step) total += sigma(ray.map((v) => v * t)) * Math.hypot(...ray) * step;
    }
  return Math.exp(-total / 64);
}

/** The same at pixel `(x, y)`, which takes the froxel columns around it, at 8 px tile centres, bilinearly. */
function seenThrough(x: number, y: number, depth: number, sigma: (p: number[]) => number): number {
  const fx = (x + 0.5) / 8 - 0.5;
  const fy = (y + 0.5) / 8 - 0.5;
  const [x0, y0] = [Math.floor(fx), Math.floor(fy)];
  const [wx, wy] = [fx - x0, fy - y0];
  const tile = (tx: number, ty: number) => seenThroughTile(tx, ty, depth, sigma);
  return (1 - wy) * ((1 - wx) * tile(x0, y0) + wx * tile(x0 + 1, y0)) + wy * ((1 - wx) * tile(x0, y0 + 1) + wx * tile(x0 + 1, y0 + 1));
}

/** Red channel of pixel `(x, y)`. */
const at = (pixels: Float32Array, x: number, y: number) => pixels[(y * SIZE + x) * 4]!;

/** Red channel at the centre of the frame. */
const centre = (pixels: Float32Array) => pixels[((SIZE / 2) * SIZE + SIZE / 2) * 4]!;

describe('volumetric fog', () => {
  it('leaves the frame as it is without density', async () => {
    const { scene, camera } = room(20, false);
    const renderer = await makeRenderer(await NoctilLighting.create());
    const clear = await render(renderer, scene, camera, (fog) => (fog.density.value = 0));
    expect(centre(clear)).toBeCloseTo(1, 5);
  });

  it.each(['high', 'medium'] as const)('dims what lies behind it as exp(-density × distance), at %s quality', async (quality) => {
    const lighting = await NoctilLighting.create();
    lighting.quality = quality;
    const renderer = await makeRenderer(lighting);
    for (const [depth, density] of [
      [20, 0.05],
      [60, 0.02],
      [8, 0.2],
    ] as const) {
      const { scene, camera } = room(depth, false);
      const pixels = await render(renderer, scene, camera, (fog) => (fog.density.value = density));
      expect(centre(pixels)).toBeCloseTo(Math.exp(-density * depth), 3);
      // Off centre the ray is longer than the wall's depth.
      const side = Math.hypot(1, ((16.5 - SIZE / 2) / (SIZE / 2)) * Math.tan(Math.PI / 6));
      expect(pixels[(64 * SIZE + 16) * 4]!).toBeCloseTo(Math.exp(-density * depth * side), 3);
    }
  });

  it.each(['high', 'medium'] as const)('scatters light from everywhere as 1 − exp(−density × distance), at %s quality', async (quality) => {
    const lighting = await NoctilLighting.create();
    lighting.quality = quality;
    const renderer = await makeRenderer(lighting);
    for (const [depth, density] of [
      [20, 0.05],
      [60, 0.02],
    ] as const) {
      const scene = new Scene();
      const wall = new Mesh(new PlaneGeometry(400, 400), new MeshBasicMaterial({ color: 0x000000 }));
      wall.position.z = -depth;
      scene.add(wall);
      const camera = new PerspectiveCamera(60, 1, 0.1, 200);
      const pixels = await render(renderer, scene, camera, (fog) => {
        fog.density.value = density;
        fog.ambient.value.setRGB(1, 1, 1);
      });
      // To the precision of the half floats the fog is kept in.
      expect(Math.abs(centre(pixels) - (1 - Math.exp(-density * depth)))).toBeLessThan(0.0015);
    }
  });

  it('is left out at low quality, and comes back above it', async () => {
    const lighting = await NoctilLighting.create();
    const renderer = await makeRenderer(lighting);
    const { scene, camera } = room(20, false);
    const fogged = () => render(renderer, scene, camera, (fog) => (fog.density.value = 0.05));
    lighting.quality = 'low';
    expect(centre(await fogged())).toBe(1);
    lighting.quality = 'medium';
    expect(centre(await fogged())).toBeCloseTo(Math.exp(-0.05 * 20), 2);
  });

  it('is left out on the WebGL 2 backend, which has no compute', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create(), true);
    const { scene, camera } = room(20, false);
    expect(centre(await render(renderer, scene, camera, (fog) => (fog.density.value = 0.05), { frames: 3 }))).toBe(1);
  });

  it('leaves no hole where near and far surfaces meet', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create());
    const { scene, camera } = room(40, false);
    const near = new Mesh(new PlaneGeometry(4, 4), new MeshBasicMaterial({ color: 0xffffff }));
    near.position.set(-1.7, 0.3, -5);
    near.rotation.z = 0.3;
    scene.add(near);
    const pixels = await render(renderer, scene, camera, (fog) => (fog.density.value = 0.05));
    let least = Infinity;
    for (let i = 0; i < pixels.length; i += 4) least = Math.min(least, pixels[i]!);
    // The longest ray, to a corner of the far wall, is 1.29 times its depth.
    expect(least).toBeGreaterThan(Math.exp(-0.05 * 40 * 1.3) * 0.9);
  });

  it('uses the shortened range and original falloff in fog', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8, cutoff: 4, cutoffFade: 'edge' }));
    const { scene, camera } = room(90, true);
    const light = new PointLight(0xffffff, 400, 20, 2);
    light.position.set(4, 0, -12);
    scene.add(light);
    const density = 0.03;
    const foggy = centre(await render(renderer, scene, camera, fog => {
      fog.density.value = density;
      fog.anisotropy.value = 0;
    }));
    // At 400 / 10² = 4 the light ends. The fade starts at 8.
    const expected = march(density, 0, t => {
      const r2 = (t - 12) ** 2 + 16;
      const x = Math.max(0, Math.min(1, (100 - r2) / 36));
      return (1 - (r2 / 400) ** 2) ** 2 * x * x * (3 - 2 * x);
    });
    expect(Math.abs(foggy - expected)).toBeLessThan(expected * 0.1);
  });

  it('scatters the light of a lamp it holds as a march through it does', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
    const { scene, camera } = room(90, true);
    const light = new PointLight(0xffffff, 400, 0, 2);
    light.position.set(4, 0, -12);
    scene.add(light);
    const density = 0.03;
    const without = centre(await render(renderer, scene, camera, (fog) => (fog.density.value = 0)));
    const foggy = centre(await render(renderer, scene, camera, (fog) => {
      fog.density.value = density;
      fog.anisotropy.value = 0;
    }));
    const scattered = march(density, 0);
    expect(scattered).toBeGreaterThan(0.1);
    expect(Math.abs(foggy - without * Math.exp(-density * 90) - scattered)).toBeLessThan(scattered * 0.1);
    // The very first frame already has its lights.
    const first = centre(await render(renderer, scene, camera, (fog) => {
      fog.density.value = density;
      fog.anisotropy.value = 0;
    }, { frames: 1 }));
    expect(Math.abs(first - without * Math.exp(-density * 90) - scattered)).toBeLessThan(scattered * 0.1);
  });

  it('lights each part of the frame with its own lights, in the colour the fog scatters', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
    const { scene, camera } = room(90, true);
    const light = new PointLight(0xffffff, 400, 0, 2);
    light.position.set(4, 0, -12);
    scene.add(light);
    const density = 0.03;
    const without = await render(renderer, scene, camera, (fog) => (fog.density.value = 0));
    const foggy = await render(renderer, scene, camera, (fog) => {
      fog.density.value = density;
      fog.anisotropy.value = 0;
      fog.albedo.value.setRGB(1, 0.5, 0.25);
    });
    // Between the centre and the lamp (seen at x ≈ 101), and away from it.
    for (const [x, y] of [
      [84, 64],
      [24, 64],
    ] as const) {
      const { scattered, through } = marchPixel(density, x, y);
      const at = (y * SIZE + x) * 4;
      const red = foggy[at]! - without[at]! * through;
      expect(Math.abs(red - scattered)).toBeLessThan(scattered * 0.1);
      expect(foggy[at + 1]! - without[at + 1]! * through).toBeCloseTo(red * 0.5, 2);
    }
  });

  it('takes a lamp only where it reaches', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
    const { scene, camera } = room(90, true);
    const light = new PointLight(0xffffff, 400, 3, 2);
    light.position.set(4, 0, -12);
    scene.add(light);
    const density = 0.03;
    const without = await render(renderer, scene, camera, (fog) => (fog.density.value = 0));
    const foggy = await render(renderer, scene, camera, (fog) => {
      fog.density.value = density;
      fog.anisotropy.value = 0;
    });
    const seen = (x: number, y: number) => foggy[(y * SIZE + x) * 4]! - without[(y * SIZE + x) * 4]! * marchPixel(density, x, y).through;
    // This ray passes the lamp 1.5 m away, the centre one 4 m away, past its reach.
    const { scattered } = marchPixel(density, 87, 64, 3);
    expect(scattered).toBeGreaterThan(0.05);
    expect(Math.abs(seen(87, 64) - scattered)).toBeLessThan(scattered * 0.15);
    expect(Math.abs(seen(64, 64))).toBeLessThan(scattered * 0.01);
  });

  it('leaves the light a caster hides out of the fog', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8, shadows: { sourceRadius: 0, facesPerFrame: 1000 } }));
    const { scene, camera } = room(90, true);
    // Shadows need a lamp of bounded range.
    const light = new PointLight(0xffffff, 400, 40, 2);
    light.position.set(4, 0, -12);
    light.castShadow = true;
    // A panel at x = 2 from z = -12 back: it hides the lamp from the far half of the centre ray.
    const panel = new Mesh(new PlaneGeometry(28, 40), new MeshStandardMaterial({ color: 0x000000, side: DoubleSide }));
    panel.rotation.y = Math.PI / 2;
    panel.position.set(2, 0, -26);
    panel.castShadow = true;
    scene.add(light, panel);
    const density = 0.03;
    const settle = (set: (fog: VolumetricFogNode) => void) => render(renderer, scene, camera, set, { slices: 128 });
    const without = centre(await settle((fog) => (fog.density.value = 0)));
    const foggy = centre(await settle((fog) => {
      fog.density.value = density;
      fog.anisotropy.value = 0;
    }));
    const window = (t: number) => Math.max(0, 1 - (((t - 12) ** 2 + 16) / 1600) ** 2) ** 2;
    const near = march(density, 0, (t) => (t < 12 ? window(t) : 0));
    expect(march(density, 0, window) - near).toBeGreaterThan(near * 0.5);
    expect(Math.abs(foggy - without * Math.exp(-density * 90) - near)).toBeLessThan(near * 0.15);
  });

  it('follows the camera, finding what each froxel held where it was', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
    const { scene, camera } = room(90, true);
    const light = new PointLight(0xffffff, 400, 0, 2);
    light.position.set(4, 0, -12);
    scene.add(light);
    const density = 0.03;
    const without = centre(await render(renderer, scene, camera, (fog) => (fog.density.value = 0)));
    // Settled, then two metres to the right for the last three frames: the
    // lamp passes 2 m from the centre ray instead of 4.
    const moved = centre(
      await render(renderer, scene, camera, (fog) => {
        fog.density.value = density;
        fog.anisotropy.value = 0;
      }, { frames: 43, move: (frame) => frame === 40 && (camera.position.x = 2, camera.updateMatrixWorld()) }),
    );
    const scattered = march(density, 0, undefined, 2);
    expect(scattered).toBeGreaterThan(march(density, 0) * 1.5);
    expect(Math.abs(moved - without * Math.exp(-density * 90) - scattered)).toBeLessThan(scattered * 0.1);
  });

  it('scatters forward as Henyey–Greenstein does', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
    const { scene, camera } = room(90, true);
    const light = new PointLight(0xffffff, 400, 0, 2);
    light.position.set(4, 0, -12);
    scene.add(light);
    const density = 0.03;
    const without = centre(await render(renderer, scene, camera, (fog) => (fog.density.value = 0)));
    for (const g of [0.6, -0.4]) {
      const foggy = centre(await render(renderer, scene, camera, (fog) => {
        fog.density.value = density;
        fog.anisotropy.value = g;
      }));
      const scattered = march(density, g);
      expect(Math.abs(foggy - without * Math.exp(-density * 90) - scattered)).toBeLessThan(scattered * 0.1);
    }
  });

  it('scatters a spot light only inside its cone', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
    const scatter = async (aim: number) => {
      const { scene, camera } = room(90, true);
      const spot = new SpotLight(0xffffff, 400, 0, 0.8, 0.5, 2);
      spot.position.set(4, 0, -12);
      spot.target.position.set(aim, 0, -12);
      scene.add(spot, spot.target);
      const without = centre(await render(renderer, scene, camera, (fog) => (fog.density.value = 0)));
      const foggy = centre(
        await render(renderer, scene, camera, (fog) => {
          fog.density.value = 0.03;
          fog.anisotropy.value = 0;
        }, { slices: 256 }),
      );
      return foggy - without * Math.exp(-0.03 * 90);
    };
    // Aimed across the centre ray, the cone lights where it crosses it,
    // fading over its penumbra as Three.js fades it.
    const smoothstep = (a: number, b: number, x: number) => {
      const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return u * u * (3 - 2 * u);
    };
    const across = march(0.03, 0, (t) => smoothstep(Math.cos(0.8), Math.cos(0.4), 4 / Math.hypot(4, t - 12)));
    expect(Math.abs((await scatter(0)) - across)).toBeLessThan(across * 0.1);
    expect(Math.abs(await scatter(10))).toBeLessThan(across * 0.01);
  });

  it('scatters an IES spot light as its profile sends it', async () => {
    // The same all round, falling as cos(0.75 × angle off the axis).
    const data = new Uint16Array(180);
    for (let x = 0; x < 180; x++) data[x] = DataUtils.toHalfFloat(Math.cos(((x / 179) * Math.PI * 0.75)));
    const profile = new DataTexture(data, 180, 1, RedFormat, HalfFloatType);
    profile.minFilter = LinearFilter;
    profile.magFilter = LinearFilter;
    profile.wrapT = RepeatWrapping;
    profile.needsUpdate = true;
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
    const { scene, camera } = room(90, true);
    const light = new IESSpotLight(0xffffff, 400, 0, 0.2, 0, 2);
    light.iesMap = profile;
    light.position.set(4, 0, -12);
    light.target.position.set(0, 0, -12);
    scene.add(light, light.target);
    const without = centre(await render(renderer, scene, camera, (fog) => (fog.density.value = 0)));
    const foggy = centre(
      await render(renderer, scene, camera, (fog) => {
        fog.density.value = 0.03;
        fog.anisotropy.value = 0;
      }),
    );
    // Aimed at the centre ray, from 4 m: a narrow cone, but the profile
    // lights the whole ray.
    const sent = march(0.03, 0, (t) => Math.cos(0.75 * Math.acos(4 / Math.hypot(4, t - 12))));
    expect(Math.abs(foggy - without * Math.exp(-0.03 * 90) - sent)).toBeLessThan(sent * 0.1);
  });

  it('scatters a rect light as the patch of light it is, only in front of it', async () => {
    RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());
    const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
    const scatter = async (aim: number) => {
      const { scene, camera } = room(90, true);
      const rect = new RectAreaLight(0xffffff, 400, 1, 0.5);
      rect.position.set(4, 0, -12);
      rect.lookAt(aim, 0, -12);
      scene.add(rect);
      const without = centre(await render(renderer, scene, camera, (fog) => (fog.density.value = 0)));
      const foggy = centre(
        await render(renderer, scene, camera, (fog) => {
          fog.density.value = 0.03;
          fog.anisotropy.value = 0;
        }),
      );
      return foggy - without * Math.exp(-0.03 * 90);
    };
    // Seen from 4 m and more, a half square metre facing the ray sends
    // radiance × area × cosine over distance squared.
    const facing = march(0.03, 0, (t) => (0.5 * 4) / Math.hypot(4, t - 12));
    expect(Math.abs((await scatter(0)) - facing)).toBeLessThan(facing * 0.1);
    expect(Math.abs(await scatter(10))).toBeLessThan(facing * 0.01);
  });

  describe('plumes', () => {
    const base = [0, -2, -20];
    const plume = { position: new Vector3(...base), radius: 1, height: 8, density: 0.5 };

    it('thicken the fog around them as their shape says, and nowhere else', async () => {
      const { scene, camera } = room(40, false);
      const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
      const pixels = await render(renderer, scene, camera, (fog) => {
        fog.density.value = 0;
        fog.turbulence.value = 0;
        fog.plumes.push(plume);
      });
      const shape = (p: number[]) => plumeDensity(p, base, 1, 8, 0.5);
      // Low, where it is thickest, and high, where it fades.
      for (const [x, y] of [[68, 68], [68, 44]] as const) {
        const expected = seenThrough(x, y, 40, shape);
        expect(expected).toBeLessThan(0.7);
        expect(Math.abs(at(pixels, x, y) - expected)).toBeLessThan(0.025);
      }
      // Far to the side the air is clear: the wall as it is, to the
      // precision of the half floats the fog is kept in.
      expect(at(pixels, 8, 68)).toBeCloseTo(1, 3);
    });

    it('scatter the light of lamps near them, where the air around has none', async () => {
      const { scene, camera } = room(40, true);
      const lamp = new PointLight(0xffffff, 200, 0, 2);
      lamp.position.set(2, 0, -18);
      scene.add(lamp);
      const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
      const fogged = (plumes: (typeof plume)[]) =>
        render(renderer, scene, camera, (fog) => {
          fog.density.value = 0;
          fog.turbulence.value = 0;
          fog.plumes.push(...plumes);
        });
      const lit = await fogged([plume]);
      const none = await fogged([]);
      expect(at(lit, 68, 68) - at(none, 68, 68)).toBeGreaterThan(0.01);
      expect(at(lit, 8, 68)).toBeCloseTo(at(none, 8, 68), 5);
    });

    it('churn over time with turbulence', async () => {
      const { scene, camera } = room(40, false);
      const renderer = await makeRenderer(await NoctilLighting.create({ tileSize: 8 }));
      const look = () =>
        render(renderer, scene, camera, (fog) => {
          fog.density.value = 0;
          fog.turbulence.value = 1;
          fog.plumes.push(plume);
        });
      const before = await look();
      // Puffs rise 0.6 m a second: give them a plume's width.
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const after = await look();
      let changed = 0;
      for (let y = 40; y < 88; y++) for (let x = 56; x < 72; x++) changed += Math.abs(at(after, x, y) - at(before, x, y));
      expect(changed / (48 * 16)).toBeGreaterThan(0.005);
      expect(at(before, 8, 68)).toBeCloseTo(1, 3);
    });
  });
  it('keeps its passes when the frame changes size, and draws the same', async () => {
    const renderer = await makeRenderer(await NoctilLighting.create());
    // Count the compute pipelines made: each new one is a shader compile, which can take a second on phones.
    const device = (renderer.backend as unknown as { device: GPUDevice }).device;
    let made = 0;
    const create = device.createComputePipeline.bind(device);
    const createAsync = device.createComputePipelineAsync.bind(device);
    device.createComputePipeline = (descriptor) => (made++, create(descriptor));
    device.createComputePipelineAsync = (descriptor) => (made++, createAsync(descriptor));
    const { scene, camera } = room(20, false);
    let before = -1;
    const pixels = await render(renderer, scene, camera, (fog) => (fog.density.value = 0.05), {
      frames: 60,
      move: (frame) => {
        if (frame === 30) {
          before = made;
          renderer.setSize(96, 80, false);
        }
      },
    });
    renderer.setSize(SIZE, SIZE, false);
    expect(made).toBe(before);
    expect(centre(pixels)).toBeCloseTo(Math.exp(-0.05 * 20), 3);
  });

  describe('with hooks', () => {
    /** Channel `c` of pixel `(x, y)`. */
    const channel = (pixels: Float32Array, x: number, y: number, c: number) => pixels[(y * SIZE + x) * 4 + c]!;

    it('takes its density from densityAt, given its own', async () => {
      const renderer = await makeRenderer(await NoctilLighting.create());
      const { scene, camera } = room(20, false);
      const pixels = await render(renderer, scene, camera, (fog) => (fog.density.value = 0.02), { options: { densityAt: (_p, own) => own.add(0.03) } });
      expect(centre(pixels)).toBeCloseTo(Math.exp(-0.05 * 20), 3);
    });

    it('is drawn from densityAt alone, with no density of its own', async () => {
      const renderer = await makeRenderer(await NoctilLighting.create());
      const { scene, camera } = room(20, false);
      const pixels = await render(renderer, scene, camera, (fog) => (fog.density.value = 0), { options: { densityAt: () => float(0.05) } });
      expect(centre(pixels)).toBeCloseTo(Math.exp(-0.05 * 20), 3);
    });

    it('thickens only where densityAt says', async () => {
      const renderer = await makeRenderer(await NoctilLighting.create());
      const { scene, camera } = room(20, false);
      // Fog on the left of the camera only: rays to the left half cross it, the right half stays clear.
      const pixels = await render(renderer, scene, camera, (fog) => (fog.density.value = 0), { options: { densityAt: (p) => p.x.lessThan(0).select(float(0.08), float(0)) } });
      expect(at(pixels, 16, 64)).toBeLessThan(Math.exp(-0.08 * 20) + 0.01);
      expect(at(pixels, SIZE - 17, 64)).toBeCloseTo(1, 3);
    });

    it('with an albedoAt the same everywhere, scatters as albedo does', async () => {
      const renderer = await makeRenderer(await NoctilLighting.create());
      const albedo = [0.6, 0.3, 0.1];
      const scene = new Scene();
      const wall = new Mesh(new PlaneGeometry(400, 400), new MeshBasicMaterial({ color: 0x000000 }));
      wall.position.z = -20;
      scene.add(wall);
      const camera = new PerspectiveCamera(60, 1, 0.1, 200);
      const ambient = (fog: VolumetricFogNode) => {
        fog.density.value = 0.05;
        fog.ambient.value.setRGB(1, 1, 1);
      };
      const hooked = await render(renderer, scene, camera, ambient, { options: { albedoAt: () => vec3(albedo[0]!, albedo[1]!, albedo[2]!) } });
      const plain = await render(renderer, scene, camera, ambient, { options: { albedo: new Color(albedo[0]!, albedo[1]!, albedo[2]!) } });
      for (let c = 0; c < 3; c++) {
        const expected = albedo[c]! * (1 - Math.exp(-0.05 * 20));
        expect(Math.abs(channel(hooked, 64, 64, c) - expected)).toBeLessThan(0.0015);
        expect(Math.abs(channel(hooked, 64, 64, c) - channel(plain, 64, 64, c))).toBeLessThan(0.0015);
      }
    });

    it('tints the light it scatters as albedoAt says, place by place', async () => {
      const renderer = await makeRenderer(await NoctilLighting.create());
      const scene = new Scene();
      const wall = new Mesh(new PlaneGeometry(400, 400), new MeshBasicMaterial({ color: 0x000000 }));
      wall.position.z = -20;
      scene.add(wall);
      const camera = new PerspectiveCamera(60, 1, 0.1, 200);
      // Red on the left of the camera, blue on the right.
      const pixels = await render(
        renderer,
        scene,
        camera,
        (fog) => {
          fog.density.value = 0.05;
          fog.ambient.value.setRGB(1, 1, 1);
        },
        { options: { albedoAt: (p) => p.x.lessThan(0).select(vec3(1, 0, 0), vec3(0, 0, 1)) } },
      );
      const scattered = 1 - Math.exp(-0.05 * 20);
      expect(channel(pixels, 16, 64, 0)).toBeGreaterThan(scattered * 0.9);
      expect(channel(pixels, 16, 64, 2)).toBeLessThan(0.002);
      expect(channel(pixels, SIZE - 17, 64, 2)).toBeGreaterThan(scattered * 0.9);
      expect(channel(pixels, SIZE - 17, 64, 0)).toBeLessThan(0.002);
    });
  });
});
