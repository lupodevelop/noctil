import { describe, expect, it } from 'vitest';
import { Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene, Vector3 } from 'three/webgpu';
import { NoctilLighting } from './NoctilLighting.js';
import { SIZE, around, draw, energyError, makeRenderer } from '../test/render.js';

/** A long floor lit by one unbounded light at its near end, looked along. */
function hall() {
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(4, 60), new MeshStandardMaterial({ roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = -28;
  const light = new PointLight(0xffffff, 4, 0, 2);
  light.position.set(0, 1, 0);
  scene.add(floor, light);
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 2, 3);
  camera.lookAt(0, 0, -20);
  camera.updateMatrixWorld();
  return { scene, camera };
}

const pixel = (camera: PerspectiveCamera, z: number) => {
  const p = new Vector3(0, 0, z).project(camera);
  return [Math.round(((p.x + 1) / 2) * SIZE), Math.round(((1 - p.y) / 2) * SIZE)] as const;
};

describe.each(['cpu', 'gpu'] as const)('a cutoff (%s binning)', (binning) => {
  it('ends an unbounded light where it falls under it, and keeps the rest of its light', async () => {
    const { scene, camera } = hall();
    const full = await draw(await makeRenderer(await NoctilLighting.create({ binning, shadows: false })), scene, camera);
    // 4 over d² falls to 0.04 at 10 m.
    const cut = await draw(await makeRenderer(await NoctilLighting.create({ binning, shadows: false, cutoff: 0.04 })), scene, camera);
    const at = (image: Float32Array, z: number) => around(image, ...pixel(camera, z));
    expect(at(full, -15)).toBeGreaterThan(0);
    expect(at(cut, -15)).toBe(0);
    expect(at(cut, -2) / at(full, -2)).toBeGreaterThan(0.97);
    expect(energyError(cut, full)).toBeLessThan(0.05);
  });
});
