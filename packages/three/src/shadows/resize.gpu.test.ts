import { describe, expect, it, onTestFinished } from 'vitest';
import { BoxGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene, type WebGPURenderer } from 'three/webgpu';
import { NoctilLighting } from '../lighting/NoctilLighting.js';
import { draw, makeRenderer, nextFrame } from '../test/render.js';

const PX = 384;
const BLOCK = 16;

// A light over a floor with a box beside it: the box's shadow crosses
// faces, so a flipped or misplaced face would show.
function room() {
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(30, 30), new MeshStandardMaterial({ roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  const box = new Mesh(new BoxGeometry(1, 2, 0.5), new MeshStandardMaterial());
  box.position.set(1.2, 1, 0.6);
  box.castShadow = true;
  const light = new PointLight(0xffffff, 30, 12, 2);
  light.position.set(0, 2.5, 0);
  light.castShadow = true;
  scene.add(floor, box, light);
  return { scene, box };
}

function cameraAt(distance: number) {
  const camera = new PerspectiveCamera(50, 1, 0.1, 200);
  camera.position.set(0, distance * 0.7, distance * 0.7);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

/** Brightness averaged over blocks: the soft shadow's per-pixel noise turns with the frame. */
function blocks(pixels: Float32Array): number[] {
  const out: number[] = [];
  for (let by = 0; by < PX; by += BLOCK)
    for (let bx = 0; bx < PX; bx += BLOCK) {
      let sum = 0;
      for (let y = by; y < by + BLOCK; y++) for (let x = bx; x < bx + BLOCK; x++) sum += pixels[(y * PX + x) * 4]!;
      out.push(sum / BLOCK ** 2);
    }
  return out;
}

const gap = (a: Float32Array, b: Float32Array) => {
  const [x, y] = [blocks(a), blocks(b)];
  return x.reduce((t, v, i) => t + Math.abs(v - y[i]!), 0);
};

async function frames(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, n: number): Promise<Float32Array> {
  let pixels: Float32Array = new Float32Array();
  for (let i = 0; i < n; i++) {
    pixels = await draw(renderer, scene, camera, PX);
    await nextFrame();
  }
  return pixels;
}

describe('a shadow whose slot changes size', () => {
  it('holds near a resize threshold and settles at the smaller size farther away', async () => {
    const { scene } = room();
    const lighting = await NoctilLighting.create({ shadows: { atlasSize: 1024, minSlot: 64, maxSlot: 1024 } });
    const renderer = await makeRenderer(lighting);
    onTestFinished(() => {
      lighting.dispose();
      renderer.dispose();
    });
    const camera = new PerspectiveCamera(50, 1, 0.1, 200);
    const step = async (size: number) => {
      // The light's range is 12. Use coverage = (12 / 4) / (distance * tan(fov / 2)).
      const distance = (1024 * 3) / (size * Math.tan((50 * Math.PI) / 360));
      camera.position.set(0, 2.5, distance);
      camera.updateMatrixWorld();
      await draw(renderer, scene, camera);
      await nextFrame();
      return lighting.shadowUsage();
    };
    const large = 512 ** 2 / 1024 ** 2;
    const small = 256 ** 2 / 1024 ** 2;
    expect(await step(260)).toMatchObject({ used: large, faces: 6 });
    expect(await step(250)).toMatchObject({ used: large, faces: 0 });
    expect(await step(260)).toMatchObject({ used: large, faces: 0 });
    expect(await step(216)).toMatchObject({ used: small, faces: 6 });
    expect(await step(250)).toMatchObject({ used: small, faces: 0 });
  });

  it('keeps its shape while its faces wait to render again', async () => {
    const { scene, box } = room();
    const lighting = await NoctilLighting.create({ shadows: { facesPerFrame: 6, minSlot: 64, maxSlot: 1024 } });
    const renderer = await makeRenderer(lighting);
    // Settled from close: a large slot.
    await frames(renderer, scene, cameraAt(4), 8);
    const large = lighting.shadowUsage()!.used;
    const budget = (lighting as unknown as { omni: { options: { facesPerFrame: number } } }).omni.options;
    // From far, with no faces in the budget: a smaller slot, filled from the old one.
    budget.facesPerFrame = 0;
    const far = cameraAt(28);
    const resampled = await frames(renderer, scene, far, 6);
    expect(lighting.shadowUsage()!.used).toBeLessThan(large);
    expect(lighting.shadowUsage()!.shadows).toBe(1);
    // The faces rendered at the new size, then the same without the box's shadow.
    budget.facesPerFrame = 6;
    const rendered = await frames(renderer, scene, far, 8);
    box.castShadow = false;
    const unshadowed = await frames(renderer, scene, far, 8);
    expect(gap(resampled, rendered)).toBeLessThan(gap(unshadowed, rendered) / 4);
  });
});
