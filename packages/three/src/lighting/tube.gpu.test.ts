import { describe, expect, it } from 'vitest';
import { Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene, Vector3 } from 'three/webgpu';
import { NoctilLighting } from './NoctilLighting.js';
import { brightness, draw, energyError, makeRenderer, nextFrame } from '../test/render.js';

const LENGTH = 2;
const HEIGHT = 0.5;

/** A wall and a floor lit by `lights`, seen from in front. */
function room(lights: PointLight[]) {
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial({ roughness: 0.6 }));
  floor.rotation.x = -Math.PI / 2;
  const wall = new Mesh(new PlaneGeometry(8, 4), new MeshStandardMaterial({ roughness: 0.9 }));
  wall.position.set(0, 2, -0.6);
  scene.add(floor, wall, ...lights);
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.set(0.6, 2.2, 3.5);
  camera.lookAt(0, 0.3, -0.3);
  camera.updateMatrixWorld();
  return { scene, camera };
}

/** A tube 2 m long along x, half a metre over the floor, turned by `yaw`. */
function tube(yaw: number): PointLight {
  const light = new PointLight(0xffffff, 6, 6, 2);
  light.position.set(0, HEIGHT, 0);
  light.rotation.y = yaw;
  light.userData.tubeLength = LENGTH;
  light.updateMatrixWorld();
  return light;
}

/** The same tube as `n` point lights along it, sharing its intensity. */
function beads(yaw: number, n: number): PointLight[] {
  const along = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  return Array.from({ length: n }, (_, k) => {
    const light = new PointLight(0xffffff, 6 / n, 6, 2);
    light.position.set(0, HEIGHT, 0).addScaledVector(along, ((k + 0.5) / n - 0.5) * LENGTH);
    return light;
  });
}

describe('a tube light', () => {
  // Turned, one end of the tube goes behind the wall.
  it.each([0, 0.7])('lights a room as the same light spread along its length (yaw %f)', async (yaw) => {
    const lighting = () => NoctilLighting.create({ mode: 'reference', shadows: false });
    const truth = await draw(await makeRenderer(await lighting()), room(beads(yaw, 64)).scene, room([]).camera);
    const approx = await draw(await makeRenderer(await lighting()), room([tube(yaw)]).scene, room([]).camera);
    const point = await draw(await makeRenderer(await lighting()), room([tube(yaw)].map((t) => ((t.userData.tubeLength = 0), t))).scene, room([]).camera);
    expect(brightness(truth)).toBeGreaterThan(0.01);
    // Within 5% of the light spread along it, where one point in its middle is off by over a quarter.
    expect(energyError(approx, truth)).toBeLessThan(0.05);
    expect(energyError(point, truth)).toBeGreaterThan(0.25);
  });

  it('is shaded as a tube once a light becomes one, after the first frame', async () => {
    const lighting = () => NoctilLighting.create({ mode: 'tiled', shadows: false });
    const truth = await draw(await makeRenderer(await lighting()), room(beads(0, 64)).scene, room([]).camera);
    const light = tube(0);
    light.userData.tubeLength = 0;
    const { scene, camera } = room([light]);
    const renderer = await makeRenderer(await lighting());
    const before = await draw(renderer, scene, camera);
    light.userData.tubeLength = LENGTH;
    for (let i = 0; i < 2; i++) {
      await nextFrame();
      await draw(renderer, scene, camera);
    }
    const after = await draw(renderer, scene, camera);
    expect(energyError(before, truth)).toBeGreaterThan(0.25);
    expect(energyError(after, truth)).toBeLessThan(0.05);
  });
});
