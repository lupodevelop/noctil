import { describe, expect, it } from 'vitest';
import { BoxGeometry, Lighting, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene } from 'three/webgpu';
import { draw, difference, makeRenderer, nextFrame } from '../test/render.js';
import { NoctilLighting } from './NoctilLighting.js';

function room() {
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(20, 20), new MeshStandardMaterial());
  floor.rotation.x = -Math.PI / 2;
  const box = new Mesh(new BoxGeometry(1, 2, 1), new MeshStandardMaterial());
  box.position.set(1, 1, 0);
  box.castShadow = true;
  const light = new PointLight(0xffffff, 20, 10, 2);
  light.position.set(0, 2, 0);
  light.castShadow = true;
  scene.add(floor, box, light);
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.set(0, 6, 6);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { scene, camera };
}

async function settled(lighting: NoctilLighting, scene: Scene, camera: PerspectiveCamera) {
  const renderer = await makeRenderer(lighting);
  let pixels = new Float32Array() as Float32Array;
  for (let i = 0; i < 4; i++) {
    pixels = await draw(renderer, scene, camera);
    await nextFrame();
  }
  return { renderer, pixels };
}

describe('a device lost', () => {
  it('leaves the lighting ready for a new renderer once the old one is disposed', async () => {
    const { scene, camera } = room();
    const lighting = await NoctilLighting.create();
    const first = await settled(lighting, scene, camera);
    // The device goes, and with it what the GPU held.
    if (!('dispose' in Lighting.prototype)) lighting.dispose();
    await first.renderer.dispose();
    expect(lighting.shadowUsage()).toBeNull();
    const again = await settled(lighting, scene, camera);
    const fresh = await settled(await NoctilLighting.create(), scene, camera);
    expect(difference(again.pixels, fresh.pixels).mean).toBeLessThan(1e-3);
  });

  it('recovers once the device is really gone', async () => {
    const { scene, camera } = room();
    const lighting = await NoctilLighting.create();
    const first = await settled(lighting, scene, camera);
    // three skips onDeviceLost for a device destroyed on purpose, so wait on the device.
    const { device } = first.renderer.backend as unknown as { device: GPUDevice };
    device.destroy();
    await device.lost;
    if (!('dispose' in Lighting.prototype)) lighting.dispose();
    await first.renderer.dispose();
    expect(lighting.shadowUsage()).toBeNull();
    const again = await settled(lighting, scene, camera);
    const fresh = await settled(await NoctilLighting.create(), scene, camera);
    expect(difference(again.pixels, fresh.pixels).mean).toBeLessThan(1e-3);
  });
});
