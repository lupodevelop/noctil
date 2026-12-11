import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene, SphereGeometry } from 'three/webgpu';
import { NoctilLighting } from '../lighting/NoctilLighting.js';
import { difference, draw, makeRenderer, nextFrame } from '../test/render.js';
import { freeUploadedGeometry } from './freeUploaded.js';

function room() {
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(10, 10, 20, 20), new MeshStandardMaterial());
  floor.rotation.x = -Math.PI / 2;
  const ball = new Mesh(new SphereGeometry(0.8, 32, 16), new MeshStandardMaterial({ color: 0xff8040 }));
  ball.position.y = 0.8;
  ball.castShadow = true;
  const unseen = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  unseen.visible = false;
  const light = new PointLight(0xffffff, 20, 12, 2);
  light.position.set(1, 3, 1);
  light.castShadow = true;
  scene.add(floor, ball, unseen, light);
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.set(0, 5, 6);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { scene, camera, floor, ball, unseen };
}

describe('freeUploadedGeometry', () => {
  it('drops the CPU copy of geometry on the GPU, and the frames stay the same', async () => {
    const { scene, camera, floor, ball, unseen } = room();
    const renderer = await makeRenderer(await NoctilLighting.create({ shadows: { facesPerFrame: 6 } }));
    for (let i = 0; i < 4; i++) {
      await draw(renderer, scene, camera);
      await nextFrame();
    }
    const before = await draw(renderer, scene, camera);
    type Data = { array: ArrayLike<number> & { byteLength: number } };
    const arrays = [floor, ball, unseen].flatMap((m) => [...Object.values(m.geometry.attributes), m.geometry.index!] as Data[]);
    const sizes = arrays.map((a) => a.array.byteLength);
    const freed = freeUploadedGeometry(renderer, scene);
    // Attributes no shader reads, such as uvs without a map, never go up.
    expect(freed).toBe(arrays.reduce((n, a, i) => n + (a.array.byteLength === 0 ? sizes[i]! : 0), 0));
    expect(freed).toBeGreaterThan(0);
    expect(floor.geometry.getAttribute('position').array.length).toBe(0);
    expect(ball.geometry.index!.array.length).toBe(0);
    // Never drawn: its data is not on the GPU yet.
    expect(unseen.geometry.getAttribute('position').array.length).toBeGreaterThan(0);
    expect(ball.geometry.boundingSphere!.radius).toBeCloseTo(0.8, 5);
    await nextFrame();
    expect(difference(await draw(renderer, scene, camera), before).mean).toBeLessThan(1e-4);
    expect(freeUploadedGeometry(renderer, scene)).toBe(0);
  });

  it('keeps casting shadows from freed geometry when they render again', async () => {
    const frames = async (free: boolean) => {
      const { scene, camera } = room();
      const renderer = await makeRenderer(await NoctilLighting.create({ shadows: { facesPerFrame: 6 } }));
      for (let i = 0; i < 4; i++) {
        await draw(renderer, scene, camera);
        await nextFrame();
      }
      if (free) expect(freeUploadedGeometry(renderer, scene)).toBeGreaterThan(0);
      // The light moves: its shadow renders anew, from the GPU's copy alone.
      scene.getObjectByProperty('isPointLight', true)!.position.set(-1, 3, 0);
      for (let i = 0; i < 4; i++) {
        await draw(renderer, scene, camera);
        await nextFrame();
      }
      return draw(renderer, scene, camera);
    };
    expect(difference(await frames(true), await frames(false)).mean).toBeLessThan(1e-4);
  });
});
