import { describe, expect, it, onTestFinished } from 'vitest';
import {
  BoxGeometry,
  Color,
  DataTexture,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Scene,
  SphereGeometry,
  SpotLight,
  Vector3,
} from 'three/webgpu';
import { NoctilLighting } from '../lighting/NoctilLighting.js';
import { SIZE, around, draw, makeRenderer, nextFrame } from '../test/render.js';

type Kind = 'point' | 'spot';

// A light above a ball above the floor. A spot points straight down, wide
// enough to light the floor checked beside the shadow. The camera looks at
// the spot under the ball from the side, so the shadow sits at the image
// centre and the floor beside it on the same row, whichever way the rows
// are read.
function ballOverFloor(kind: Kind, castShadow: boolean) {
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(30, 30), new MeshStandardMaterial({ roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  const ball = new Mesh(new SphereGeometry(0.7, 32, 16), new MeshStandardMaterial());
  ball.position.set(0, 2, 0);
  ball.castShadow = castShadow;
  const light = kind === 'point' ? new PointLight(0xffffff, 40, 15, 2) : new SpotLight(0xffffff, 40, 15, 1.1, 0.2, 2);
  light.position.set(0, 4, 0);
  if (light instanceof SpotLight) {
    light.target.position.set(0, 0, 0);
    scene.add(light.target);
  }
  light.castShadow = castShadow;
  scene.add(floor, ball, light);
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 6, 8);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return { scene, camera };
}

/** Pixel column of a floor point on the image's centre row. */
const column = (camera: PerspectiveCamera, x: number) => Math.round(((new Vector3(x, 0, 0).project(camera).x + 1) / 2) * SIZE);

describe.each<Kind>(['point', 'spot'])('%s light shadows', async (kind) => {
  const lit = ballOverFloor(kind, false);
  const shaded = ballOverFloor(kind, true);
  const plain = await draw(await makeRenderer(await NoctilLighting.create({ shadows: false })), lit.scene, lit.camera);
  const lighting = await NoctilLighting.create({ shadows: { sourceRadius: 0 } });
  const renderer = await makeRenderer(lighting);
  // The cube faces are drawn over a few frames.
  for (let i = 0; i < 6; i++) {
    await nextFrame();
    await draw(renderer, shaded.scene, shaded.camera);
  }
  const shadowed = await draw(renderer, shaded.scene, shaded.camera);

  it('is cast by noctil, not by Three.js', () => {
    expect(lighting.shadowUsage()?.shadows).toBe(1);
  });

  it('only takes light away', () => {
    for (let i = 0; i < plain.length; i++) expect(shadowed[i]!).toBeLessThanOrEqual(plain[i]! * 1.001 + 1e-4);
  });

  it('darkens the floor under the ball', () => {
    const centre = SIZE / 2;
    expect(around(plain, centre, centre)).toBeGreaterThan(0.05);
    expect(around(shadowed, centre, centre) / around(plain, centre, centre)).toBeLessThan(0.05);
  });

  it('leaves the floor beyond the shadow lit', () => {
    const centre = SIZE / 2;
    for (const x of [-3, 3]) {
      const at = column(shaded.camera, x);
      expect(around(shadowed, at, centre) / around(plain, at, centre)).toBeGreaterThan(0.95);
    }
  });
});

it('keeps coloured InstancedMesh tiles lit outside the ball shadow', async () => {
  const { scene, camera } = ballOverFloor('point', true);
  const floor = scene.children.find((c) => c instanceof Mesh && c.geometry instanceof PlaneGeometry)!;
  floor.removeFromParent();
  const tiles = new InstancedMesh(new PlaneGeometry(6, 12), new MeshStandardMaterial({ roughness: 1 }), 2);
  tiles.rotation.x = -Math.PI / 2;
  tiles.setMatrixAt(0, new Matrix4().makeTranslation(-3, 0, 0));
  tiles.setMatrixAt(1, new Matrix4().makeTranslation(3, 0, 0));
  tiles.setColorAt(0, new Color(0x00ffff));
  tiles.setColorAt(1, new Color(0xffffff));
  tiles.castShadow = tiles.receiveShadow = true;
  scene.add(tiles);
  const renderer = await makeRenderer(await NoctilLighting.create({ shadows: { sourceRadius: 0 } }));
  for (let i = 0; i < 6; i++) {
    await nextFrame();
    await draw(renderer, scene, camera);
  }
  const pixels = await draw(renderer, scene, camera);
  // Both tiles reflect green equally, even though only one reflects red.
  const green = (x: number) => pixels[4 * (SIZE * (SIZE / 2) + column(camera, x)) + 1]!;
  expect(green(3)).toBeGreaterThan(0.05);
  expect(green(-3) / green(3)).toBeCloseTo(1, 1);
  expect(green(-0.5)).toBeLessThan(green(-3) * 0.05);
});

it('lets light through the transparent half of an alpha-tested caster', async () => {
  const { scene, camera } = ballOverFloor('point', true);
  scene.children.find((c) => c instanceof Mesh && c.geometry instanceof SphereGeometry)!.removeFromParent();
  const map = new DataTexture(new Uint8Array([255, 255, 255, 0, 255, 255, 255, 255]), 2, 1);
  map.needsUpdate = true;
  const plate = new Mesh(new PlaneGeometry(4, 1), new MeshStandardMaterial({ map, alphaTest: 0.5 }));
  plate.rotation.x = -Math.PI / 2;
  plate.position.y = 2;
  plate.castShadow = true;
  scene.add(plate);
  const renderer = await makeRenderer(await NoctilLighting.create({ shadows: { sourceRadius: 0 } }));
  for (let i = 0; i < 6; i++) {
    await nextFrame();
    await draw(renderer, scene, camera);
  }
  const pixels = await draw(renderer, scene, camera);
  const floor = (x: number) => around(pixels, column(camera, x), SIZE / 2);
  expect(floor(-2)).toBeGreaterThan(0.05);
  expect(floor(2)).toBeLessThan(floor(-2) * 0.05);
});

describe('a shadow under a moving caster', () => {
  it('follows the caster', async () => {
    const { scene, camera } = ballOverFloor('point', true);
    const renderer = await makeRenderer(await NoctilLighting.create({ shadows: { sourceRadius: 0 } }));
    for (let i = 0; i < 6; i++) {
      await nextFrame();
      await draw(renderer, scene, camera);
    }
    const ball = scene.children.find((c) => c instanceof Mesh && c.geometry instanceof SphereGeometry)!;
    const centre = SIZE / 2;
    // Light 4 m up, ball 2 m up: its shadow falls twice as far out.
    for (const x of [0.5, 1, 1.5]) {
      ball.position.x = x;
      await nextFrame();
      const moved = await draw(renderer, scene, camera);
      const under = (at: number) => around(moved, column(camera, at), centre);
      expect(under(2 * x) / under(-3)).toBeLessThan(0.3);
    }
  });

  it('keeps a moving caster in the shadow of a still one nearer the light', async () => {
    const { scene, camera } = ballOverFloor('point', true);
    const ball = scene.children.find((c) => c instanceof Mesh && c.geometry instanceof SphereGeometry)!;
    const plate = new Mesh(new BoxGeometry(3, 0.05, 0.8), new MeshStandardMaterial());
    plate.position.set(0, 3.2, 0);
    plate.castShadow = true;
    scene.add(plate);
    const renderer = await makeRenderer(await NoctilLighting.create({ shadows: { sourceRadius: 0 } }));
    const top = () => {
      const at = new Vector3(ball.position.x, 2.7, 0).project(camera);
      return [Math.round(((at.x + 1) / 2) * SIZE), Math.round(((1 - at.y) / 2) * SIZE)] as const;
    };
    for (let i = 0; i < 6; i++) {
      await nextFrame();
      await draw(renderer, scene, camera);
    }
    const [x0, y0] = top();
    const still = around(await draw(renderer, scene, camera), x0, y0);
    for (const x of [0.05, 0.1, 0.15]) {
      ball.position.x = x;
      await nextFrame();
      const [x1, y1] = top();
      expect(around(await draw(renderer, scene, camera), x1, y1)).toBeLessThan(still * 1.5 + 1e-3);
    }
    // The same spot lit without the plate, for scale.
    plate.removeFromParent();
    for (let i = 0; i < 3; i++) {
      await nextFrame();
      await draw(renderer, scene, camera);
    }
    const [x2, y2] = top();
    expect(around(await draw(renderer, scene, camera), x2, y2)).toBeGreaterThan(still * 4);
  });
});

it.each([
  { binning: 'cpu', sourceRadius: 0 },
  { binning: 'gpu', sourceRadius: 0 },
  { binning: 'gpu', sourceRadius: 0.1 },
] as const)('blends shadows across slot handoffs with $binning binning and radius $sourceRadius', async ({ binning, sourceRadius }) => {
  const { scene, camera } = ballOverFloor('point', true);
  const lighting = await NoctilLighting.create({
    binning,
    shadows: { atlasSize: 128, minSlot: 128, maxSlot: 128, facesPerFrame: 2, fadeFrames: 4, sourceRadius, softFrom: 0 },
  });
  const renderer = await makeRenderer(lighting);
  onTestFinished(() => {
    lighting.dispose();
    renderer.dispose();
  });
  const frame = async () => {
    await nextFrame();
    return around(await draw(renderer, scene, camera), SIZE / 2, SIZE / 2);
  };
  const full = await frame();
  expect(full).toBeGreaterThan(0.05);
  const check = async (...levels: number[]) => {
    for (const level of levels) expect((await frame()) / full).toBeCloseTo(level, 3);
  };
  // Two frames to fill four faces. The third completes the cube and starts blending.
  await check(1, 0.75, 0.5, 0.25, 0);
  // A higher-priority light near the camera cannot reach the measured pixel.
  const nearer = new PointLight(0xffffff, 1, 2);
  nearer.position.copy(camera.position).add(new Vector3(0, 0, -0.5));
  nearer.castShadow = true;
  scene.add(nearer);
  await check(0.25, 0.5);
  nearer.removeFromParent();
  await check(0.25, 0);
  scene.add(nearer);
  await check(0.25, 0.5, 0.75, 1);
  expect(lighting.shadowUsage()?.shadows).toBe(0);
  nearer.removeFromParent();
  await check(1, 1, 0.75, 0.5, 0.25, 0);
});
