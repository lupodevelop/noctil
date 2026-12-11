import {
  Color,
  FloatType,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  RenderTarget,
  Scene,
  SphereGeometry,
  SpotLight,
  WebGPURenderer,
} from 'three/webgpu';
import type { Camera, Lighting } from 'three/webgpu';

export const SIZE = 128;

/** A WebGPU renderer, refusing to fall back to WebGL unless `webgl` asks for that backend. */
export async function makeRenderer(lighting?: Lighting, webgl = false): Promise<WebGPURenderer> {
  const renderer = new WebGPURenderer({ antialias: false, forceWebGL: webgl });
  // Passes size themselves on the canvas: keep it the size of the targets read.
  renderer.setPixelRatio(1);
  renderer.setSize(SIZE, SIZE, false);
  if (lighting) renderer.lighting = lighting;
  await renderer.init();
  if (!webgl && !(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) throw new Error('no WebGPU backend');
  return renderer;
}

/** Linear, unclamped RGBA of one frame, read back from a float target. */
export async function draw(renderer: WebGPURenderer, scene: Scene, camera: Camera, size = SIZE): Promise<Float32Array> {
  const target = new RenderTarget(size, size, { type: FloatType });
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size)) as Float32Array;
  renderer.setRenderTarget(null);
  target.dispose();
  return pixels;
}

/**
 * Draws frames into one float target kept throughout, as an application
 * draws to its canvas: unlike `draw`, a new frame then reuses what Three.js
 * built for the last one, and sees only the changes it must notice.
 */
export function drawsInto(renderer: WebGPURenderer, size = SIZE): (scene: Scene, camera: Camera) => Promise<Float32Array> {
  const target = new RenderTarget(size, size, { type: FloatType });
  return async (scene, camera) => {
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size)) as Float32Array;
  };
}

/**
 * Mean and largest per-pixel colour error of `a` against `b`, relative to
 * the brighter of the two, so a dim corner counts as much as a hot spot.
 */
export function difference(a: Float32Array, b: Float32Array): { mean: number; max: number } {
  let sum = 0;
  let max = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const x = a[i + c]!;
      const y = b[i + c]!;
      const e = Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y), 1e-3);
      sum += e;
      max = Math.max(max, e);
      n++;
    }
  }
  return { mean: sum / n, max };
}

/** Mean of the colour channels: tells an image apart from a black one. */
export function brightness(pixels: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) sum += pixels[i]! + pixels[i + 1]! + pixels[i + 2]!;
  return sum / ((pixels.length / 4) * 3);
}

/** Deterministic pseudo-random numbers in [0, 1) (mulberry32). */
export function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A floor and a grid of spheres of varied roughness, metalness and
 * clearcoat, lit by `points` point lights and `spots` spot lights placed,
 * coloured and sized at random from `seed`.
 */
export function litScene(seed: number, points: number, spots: number): { scene: Scene; camera: PerspectiveCamera } {
  const next = random(seed);
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(20, 20), new MeshStandardMaterial({ roughness: 0.6 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const sphere = new SphereGeometry(0.8, 32, 16);
  for (let x = -2; x <= 2; x++) {
    for (let z = -2; z <= 2; z++) {
      const material =
        (x + z) % 3 === 0
          ? new MeshPhysicalMaterial({ roughness: next(), clearcoat: 1, clearcoatRoughness: next() * 0.5 })
          : new MeshStandardMaterial({ roughness: 0.05 + next() * 0.95, metalness: next() < 0.3 ? 1 : 0 });
      material.color = new Color().setHSL(next(), 0.5, 0.5);
      const mesh = new Mesh(sphere, material);
      mesh.position.set(x * 2.5, 0.8, z * 2.5);
      scene.add(mesh);
    }
  }
  const place = <T extends PointLight | SpotLight>(light: T): T => {
    light.color.setHSL(next(), 0.8, 0.6);
    light.intensity = 2 + next() * 20;
    light.distance = 3 + next() * 8;
    light.decay = 2;
    light.position.set((next() - 0.5) * 14, 0.3 + next() * 4, (next() - 0.5) * 14);
    scene.add(light);
    return light;
  };
  for (let i = 0; i < points; i++) place(new PointLight());
  for (let i = 0; i < spots; i++) {
    const spot = place(new SpotLight());
    spot.angle = 0.3 + next() * 0.6;
    spot.penumbra = next();
    spot.target.position.set((next() - 0.5) * 10, 0, (next() - 0.5) * 10);
    scene.add(spot.target);
  }
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 9, 13);
  camera.lookAt(0, 0, 0);
  return { scene, camera };
}

/** Mean colour of the 3×3 pixels around `(x, y)`, in pixels of a `SIZE` image. */
export function around(pixels: Float32Array, x: number, y: number): number {
  let sum = 0;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const i = ((y + dy) * SIZE + x + dx) * 4;
      sum += pixels[i]! + pixels[i + 1]! + pixels[i + 2]!;
    }
  return sum / 27;
}

/** Colour error of `a` against `b` as a share of the light in `b`: bright pixels weigh by their energy. */
export function energyError(a: Float32Array, b: Float32Array): number {
  let error = 0;
  let total = 0;
  for (let i = 0; i < a.length; i += 4)
    for (let c = 0; c < 3; c++) {
      error += Math.abs(a[i + c]! - b[i + c]!);
      total += Math.abs(b[i + c]!);
    }
  return error / Math.max(total, 1e-6);
}

/** Waits for the next animation frame: the renderer counts frames there, and per-frame nodes update once per count. */
export const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
