import { describe, expect, it } from 'vitest';
import { HemisphereLight, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene } from 'three/webgpu';
import { float } from 'three/tsl';
import { NoctilLighting } from './NoctilLighting.js';
import { brightness, draw, makeRenderer, nextFrame } from '../test/render.js';

function room(withPoint: boolean, withSky: boolean) {
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(10, 10), new MeshStandardMaterial({ roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  if (withSky) scene.add(new HemisphereLight(0xffffff, 0xffffff, 1));
  if (withPoint) {
    const light = new PointLight(0xffffff, 8, 10, 2);
    light.position.set(0, 1.5, 0);
    scene.add(light);
  }
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.set(0, 4, 4);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { scene, camera };
}

async function lit(withPoint: boolean, withSky: boolean, occlusion: number | null) {
  const lighting = await NoctilLighting.create({ shadows: false });
  if (occlusion !== null) lighting.occlusion = float(occlusion);
  const { scene, camera } = room(withPoint, withSky);
  return brightness(await draw(await makeRenderer(lighting), scene, camera));
}

describe('ambient occlusion through the lighting', () => {
  it('darkens the light from the sky by its factor', async () => {
    const open = await lit(false, true, null);
    expect(open).toBeGreaterThan(0.01);
    expect(await lit(false, true, 0.25)).toBeCloseTo(open * 0.25, 3);
  });

  it('leaves the light of lamps alone', async () => {
    const open = await lit(true, false, null);
    expect(open).toBeGreaterThan(0.01);
    expect(await lit(true, false, 0.25)).toBeCloseTo(open, 4);
  });

  it('can be set and cleared after the first frame', async () => {
    const lighting = await NoctilLighting.create({ shadows: false });
    const { scene, camera } = room(false, true);
    const renderer = await makeRenderer(lighting);
    const open = brightness(await draw(renderer, scene, camera));
    lighting.occlusion = float(0.5);
    await nextFrame();
    expect(brightness(await draw(renderer, scene, camera))).toBeCloseTo(open * 0.5, 3);
    lighting.occlusion = null;
    await nextFrame();
    expect(brightness(await draw(renderer, scene, camera))).toBeCloseTo(open, 3);
  });
});
