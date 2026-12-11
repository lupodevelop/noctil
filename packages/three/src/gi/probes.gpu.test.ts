import { describe, expect, it } from 'vitest';
import {
  Box3,
  BoxGeometry,
  AmbientLight,
  Color,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Scene,
  SphericalHarmonics3,
  Vector3,
  type WebGPURenderer,
} from 'three/webgpu';
import { NoctilLighting } from '../lighting/NoctilLighting.js';
import { brightness, difference, draw, makeRenderer, nextFrame } from '../test/render.js';
import { IrradianceProbes } from './IrradianceProbes.js';

const AXES = [
  new Vector3(1, 0, 0),
  new Vector3(-1, 0, 0),
  new Vector3(0, 1, 0),
  new Vector3(0, -1, 0),
  new Vector3(0, 0, 1),
  new Vector3(0, 0, -1),
];

/**
 * A scene the main camera sees only a far sphere of, lit by a far light:
 * enough for the lights to run, out of the probes' reach.
 */
function emptyScene(): { scene: Scene; camera: PerspectiveCamera } {
  const scene = new Scene();
  const far = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
  far.position.set(0, 0, -100);
  const light = new PointLight(0xffffff, 1, 1);
  light.position.set(0, 0, -98);
  scene.add(far, light);
  const camera = new PerspectiveCamera(30, 1, 0.1, 200);
  return { scene, camera };
}

function smallGrid(): IrradianceProbes {
  return new IrradianceProbes({
    box: new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5)),
    counts: [2, 2, 2],
    range: 10,
    facesPerFrame: 48,
  });
}

async function capture(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, frames = 3): Promise<void> {
  for (let i = 0; i < frames; i++) {
    await nextFrame();
    await draw(renderer, scene, camera, 16);
  }
}

/** The probes' radiance, as Three.js spherical harmonics. */
async function read(renderer: WebGPURenderer, probes: IrradianceProbes): Promise<SphericalHarmonics3[]> {
  const data = new Float32Array(await renderer.getArrayBufferAsync(probes.data));
  return Array.from({ length: probes.count }, (_, p) => {
    const sh = new SphericalHarmonics3();
    sh.coefficients.forEach((c, k) => c.fromArray(data, (p * 9 + k) * 4));
    return sh;
  });
}

const irradiance = (sh: SphericalHarmonics3, normal: Vector3) => sh.getIrradianceAt(normal, new Vector3()).x;

describe('irradiance probes', () => {
  it('see a uniform sky of radiance 1 as irradiance π from every side', async () => {
    const { scene, camera } = emptyScene();
    scene.background = new Color(1, 1, 1);
    const probes = smallGrid();
    const renderer = await makeRenderer(await NoctilLighting.create({ probes }));
    await capture(renderer, scene, camera);
    for (const sh of await read(renderer, probes)) for (const n of AXES) expect(irradiance(sh, n)).toBeCloseTo(Math.PI, 1);
  });

  it.each(AXES.map((a) => [a.toArray().join(), a]))('face light from the side it comes from (%s)', async (_, axis) => {
    const { scene, camera } = emptyScene();
    scene.background = new Color(0, 0, 0);
    const slab = new Mesh(new BoxGeometry(6, 6, 6), new MeshBasicMaterial({ color: 0xffffff }));
    slab.position.copy(axis).multiplyScalar(4.5);
    scene.add(slab);
    const probes = smallGrid();
    const renderer = await makeRenderer(await NoctilLighting.create({ probes }));
    await capture(renderer, scene, camera);
    for (const sh of await read(renderer, probes)) {
      const toward = irradiance(sh, axis);
      expect(toward).toBeGreaterThan(0.5);
      expect(irradiance(sh, axis.clone().negate())).toBeLessThan(toward * 0.2);
    }
  });

  it('weigh each texel by the solid angle it covers', async () => {
    // A glowing square that exactly fills the +x face of a probe at the origin.
    const { scene, camera } = emptyScene();
    scene.background = new Color(0, 0, 0);
    const square = new Mesh(new PlaneGeometry(4, 4), new MeshBasicMaterial({ color: 0xffffff }));
    square.rotation.y = -Math.PI / 2;
    square.position.set(2, 0, 0);
    scene.add(square);
    const probes = new IrradianceProbes({
      box: new Box3(new Vector3(-1e-3, -1e-3, -1e-3), new Vector3(1e-3, 1e-3, 1e-3)),
      counts: [2, 2, 2],
      range: 10,
      facesPerFrame: 48,
    });
    const renderer = await makeRenderer(await NoctilLighting.create({ probes }));
    await capture(renderer, scene, camera);
    // ∫ x dω over the face: (1 + u² + v²)^-2 over u, v in [-1, 1].
    const n = 400;
    let integral = 0;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const [u, v] = [-1 + ((i + 0.5) * 2) / n, -1 + ((j + 0.5) * 2) / n];
        integral += (4 / (n * n)) * (1 + u * u + v * v) ** -2;
      }
    for (const sh of await read(renderer, probes)) expect(sh.coefficients[3]!.x / (0.488603 * integral)).toBeCloseTo(1, 1.5);
  });

  it('light a floor with the colour of a glowing wall next to it', async () => {
    const shoot = async (probes: IrradianceProbes | null = null, late = false) => {
      const { scene, camera } = emptyScene();
      scene.background = new Color(0, 0, 0);
      const floor = new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }));
      floor.rotation.x = -Math.PI / 2;
      const wall = new Mesh(new PlaneGeometry(8, 4), new MeshBasicMaterial({ color: 0xff0000 }));
      wall.rotation.y = -Math.PI / 2;
      wall.position.set(2, 2, 0);
      scene.add(floor, wall);
      camera.position.set(0, 6, 0.01);
      camera.lookAt(0, 0, 0);
      const lighting = await NoctilLighting.create(late ? {} : { probes });
      const renderer = await makeRenderer(lighting);
      if (late) {
        await capture(renderer, scene, camera, 1);
        lighting.probes = probes;
      }
      await capture(renderer, scene, camera);
      const pixels = await draw(renderer, scene, camera, 32);
      // The floor between the centre and the wall.
      const [r, g] = [0, 1].map((c) => {
        let sum = 0;
        for (let y = 12; y < 20; y++) for (let x = 18; x < 24; x++) sum += pixels[(y * 32 + x) * 4 + c]!;
        return sum / 48;
      });
      return { r: r!, g: g! };
    };
    const dark = await shoot();
    const room = () =>
      new IrradianceProbes({ box: new Box3(new Vector3(-3, 0.25, -3), new Vector3(1.5, 2, 3)), counts: [4, 2, 4], facesPerFrame: 256 });
    const lit = await shoot(room());
    expect(dark.r).toBeLessThan(1e-3);
    expect(lit.r).toBeGreaterThan(0.02);
    expect(lit.g).toBeLessThan(lit.r * 0.05);
    // Probes given once the scene is already drawing light it the same.
    const late = await shoot(room(), true);
    expect(Math.abs(late.r - lit.r)).toBeLessThan(lit.r * 0.02);
  });

  it('leave probes not yet captured out of the blend', async () => {
    const { scene, camera } = emptyScene();
    scene.background = new Color(1, 1, 1);
    const floor = new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }));
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    camera.position.set(0, 6, 0.01);
    camera.lookAt(0, 0, 0);
    // One probe a frame.
    const probes = new IrradianceProbes({ box: new Box3(new Vector3(-1, 0.5, -1), new Vector3(1, 1.5, 1)), counts: [2, 2, 2], facesPerFrame: 6 });
    const renderer = await makeRenderer(await NoctilLighting.create({ probes }));
    const centre = (pixels: Float32Array) => {
      let sum = 0;
      for (let y = 14; y < 18; y++) for (let x = 14; x < 18; x++) sum += pixels[(y * 32 + x) * 4]!;
      return sum / 16;
    };
    // The floor takes only the lower probes, captured one at a time after the
    // upper ones. The first of them alone lights it as much as all of them.
    let first = 0;
    for (let frame = 0; frame < probes.count && first === 0; frame++) {
      await nextFrame();
      first = centre(await draw(renderer, scene, camera, 32));
    }
    await capture(renderer, scene, camera, probes.count);
    const all = centre(await draw(renderer, scene, camera, 32));
    expect(all).toBeGreaterThan(0.1);
    expect(Math.abs(first - all)).toBeLessThan(all * 0.1);
  });

  it('replace ambient lights, which would add the sky twice', async () => {
    const shoot = async (ambient: boolean) => {
      const { scene, camera } = emptyScene();
      scene.background = new Color(0.5, 0.5, 0.5);
      const floor = new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }));
      floor.rotation.x = -Math.PI / 2;
      scene.add(floor);
      if (ambient) scene.add(new HemisphereLight(0xffffff, 0x000000, 1), new AmbientLight(0xffffff, 1));
      camera.position.set(0, 6, 0.01);
      camera.lookAt(0, 0, 0);
      const probes = new IrradianceProbes({ box: new Box3(new Vector3(-1, 0.5, -1), new Vector3(1, 1.5, 1)), counts: [2, 2, 2], facesPerFrame: 48 });
      const renderer = await makeRenderer(await NoctilLighting.create({ probes }));
      await capture(renderer, scene, camera, 4);
      return draw(renderer, scene, camera, 32);
    };
    const plain = await shoot(false);
    expect(brightness(plain)).toBeGreaterThan(0.05);
    expect(difference(await shoot(true), plain).mean).toBeLessThan(1e-3);
  });

  it('leave ambient lights on under WebGL 2, where probes are off', async () => {
    const { scene, camera } = emptyScene();
    const floor = new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }));
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor, new AmbientLight(0xffffff, 1));
    camera.position.set(0, 6, 0.01);
    camera.lookAt(0, 0, 0);
    const shoot = async (probes: IrradianceProbes | null) => {
      const renderer = await makeRenderer(await NoctilLighting.create({ ...(probes && { probes }) }), true);
      await capture(renderer, scene, camera, 4);
      return draw(renderer, scene, camera, 32);
    };
    const plain = await shoot(null);
    expect(brightness(plain)).toBeGreaterThan(0.05);
    expect(difference(await shoot(smallGrid()), plain).mean).toBeLessThan(1e-3);
  });

  it('see a light whose shadow is not rendered yet as hidden', async () => {
    const { scene, camera } = emptyScene();
    scene.background = new Color(0, 0, 0);
    const floor = new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }));
    floor.rotation.x = -Math.PI / 2;
    const wall = new Mesh(new BoxGeometry(0.1, 4, 8), new MeshStandardMaterial({ color: 0x000000, roughness: 1 }));
    wall.position.set(0, 2, 0);
    wall.castShadow = true;
    const light = new PointLight(0xffffff, 40, 10);
    light.position.set(-2, 1, 0);
    light.castShadow = true;
    scene.add(floor, wall, light);
    // Probes on the far side of the wall from the light.
    const probes = new IrradianceProbes({ box: new Box3(new Vector3(1, 0.5, -1), new Vector3(2, 1.5, 1)), counts: [2, 2, 2], range: 10, facesPerFrame: 48 });
    // No shadow faces rendered: the light never gets a shadow.
    const renderer = await makeRenderer(await NoctilLighting.create({ probes, shadows: { facesPerFrame: 0 } }));
    await capture(renderer, scene, camera);
    const down = new Vector3(0, -1, 0);
    for (const sh of await read(renderer, probes)) expect(irradiance(sh, down)).toBeLessThan(1e-3);
  });

  it('keep light from passing through a wall between probes', async () => {
    const { scene, camera } = emptyScene();
    scene.background = new Color(0, 0, 0);
    const floor = new Mesh(new PlaneGeometry(8, 8), new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }));
    floor.rotation.x = -Math.PI / 2;
    const wall = new Mesh(new BoxGeometry(0.1, 4, 8), new MeshStandardMaterial({ color: 0x000000, roughness: 1 }));
    wall.position.set(0, 2, 0);
    const panel = new Mesh(new PlaneGeometry(8, 4), new MeshBasicMaterial({ color: 0xff0000 }));
    panel.rotation.y = Math.PI / 2;
    panel.position.set(-3, 2, 0);
    scene.add(floor, wall, panel);
    camera.position.set(0, 9, 0.01);
    camera.lookAt(0, 0, 0);
    const probes = new IrradianceProbes({
      box: new Box3(new Vector3(-2.25, 0.5, -2), new Vector3(2.25, 2, 2)),
      counts: [4, 2, 3],
      facesPerFrame: 256,
    });
    const renderer = await makeRenderer(await NoctilLighting.create({ probes }));
    await capture(renderer, scene, camera, 4);
    const pixels = await draw(renderer, scene, camera, 64);
    /** Mean red around the floor point (x, 0, 0) as the camera sees it. */
    const red = (x: number) => {
      const at = new Vector3(x, 0, 0).project(camera);
      const [px, py] = [Math.round((at.x * 0.5 + 0.5) * 64), Math.round((0.5 - at.y * 0.5) * 64)];
      let sum = 0;
      for (let y = py - 1; y <= py + 1; y++) for (let x = px - 1; x <= px + 1; x++) sum += pixels[(y * 64 + x) * 4]!;
      return sum / 9;
    };
    const near = red(-0.4);
    expect(near).toBeGreaterThan(0.02);
    expect(red(0.4)).toBeLessThan(near * 0.1);
  });
});
