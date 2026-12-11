import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, Scene, SphereGeometry, Vector3 } from 'three/webgpu';
import { NoctilLighting } from '../lighting/NoctilLighting.js';
import { SIZE, draw, makeRenderer, nextFrame } from '../test/render.js';

const LIGHT_HEIGHT = 4;

/**
 * A light over a floor with one caster between them, seen from straight
 * above. Returns the share of the light's illumination that reaches the
 * floor at `x` metres from the point under the light, 0 to 1, averaged over
 * a patch of `2 * reach + 1` pixels a side, 5 cm each.
 */
async function lightOnFloor(caster: Mesh, sourceRadius: number, softFrom = 0.01): Promise<(x: number, reach?: number) => number> {
  const { open, shadowed, camera } = await floorFrames(caster, sourceRadius, { softFrom });
  return (x, reach = 2) => {
    const at = new Vector3(x, 0, 0).project(camera);
    const [cx, cy] = [Math.round(((at.x + 1) / 2) * SIZE), Math.round(((1 - at.y) / 2) * SIZE)];
    let lit = 0;
    let all = 0;
    for (let dy = -reach; dy <= reach; dy++)
      for (let dx = -reach; dx <= reach; dx++) {
        const i = ((cy + dy) * SIZE + cx + dx) * 4;
        lit += shadowed[i]!;
        all += open[i]!;
      }
    return lit / all;
  };
}

/** The floor without the caster's shadow, with it, and with it again a frame later. */
async function floorFrames(caster: Mesh, sourceRadius: number, shadows: { softFrom?: number; temporal?: boolean }) {
  const scene = new Scene();
  const floor = new Mesh(new PlaneGeometry(30, 30), new MeshStandardMaterial({ roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  const light = new PointLight(0xffffff, 40, 15, 2);
  light.position.set(0, LIGHT_HEIGHT, 0);
  light.castShadow = true;
  light.userData.sourceRadius = sourceRadius;
  scene.add(floor, light, caster);
  const camera = new PerspectiveCamera(30, 1, 0.1, 100);
  camera.position.set(0, 12, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();

  // By default soft wherever the light shows at all: here, all of the floor.
  const renderer = await makeRenderer(await NoctilLighting.create({ shadows: { sourceRadius: 0.01, softFrom: 0.01, ...shadows } }));
  const frames = async () => {
    for (let i = 0; i < 6; i++) {
      await nextFrame();
      await draw(renderer, scene, camera);
    }
    return draw(renderer, scene, camera);
  };
  caster.castShadow = false;
  const open = await frames();
  caster.castShadow = true;
  const shadowed = await frames();
  await nextFrame();
  const later = await draw(renderer, scene, camera);
  renderer.dispose();
  return { open, shadowed, later, camera };
}

/** A square plate `side` wide, `below` the light. */
function plate(side: number, below: number): Mesh {
  const mesh = new Mesh(new BoxGeometry(side, 0.02, side), new MeshStandardMaterial());
  mesh.position.set(0, LIGHT_HEIGHT - below, 0);
  return mesh;
}

/** Where the plate's shadow would end with a point light, and how wide the light's size makes the edge. */
function edgeOf(side: number, below: number, sourceRadius: number) {
  const edge = ((side / 2) * LIGHT_HEIGHT) / below;
  const width = (2 * sourceRadius * (LIGHT_HEIGHT - below)) / below;
  return { edge, width };
}

/** Metres over which the light goes from mostly hidden to mostly there, across the shadow's edge. */
function transition(lit: (x: number, reach?: number) => number, edge: number): number {
  let width = 0;
  const step = 0.05;
  for (let x = edge - 1; x <= edge + 1; x += step) {
    const share = lit(x, 1);
    if (share > 0.2 && share < 0.8) width += step;
  }
  return width;
}

describe('soft shadows', () => {
  it('are half lit where a point light would end the shadow', async () => {
    const { edge } = edgeOf(1.6, 2, 0.2);
    const lit = await lightOnFloor(plate(1.6, 2), 0.2);
    expect(lit(edge)).toBeGreaterThan(0.25);
    expect(lit(edge)).toBeLessThan(0.75);
    // Between what the plate hides of the floor and its penumbra.
    expect(lit(1.15)).toBeLessThan(0.05);
    expect(lit(edge + 1.2)).toBeGreaterThan(0.95);
  });

  it('get a wider edge from a larger light', async () => {
    const { edge } = edgeOf(1.6, 2, 0.3);
    const small = await lightOnFloor(plate(1.6, 2), 0.05);
    const large = await lightOnFloor(plate(1.6, 2), 0.3);
    // 0.15 m inside and outside the edge: within the large light's 0.6 m penumbra only.
    expect(small(edge - 0.15, 0)).toBeLessThan(0.05);
    expect(small(edge + 0.15, 0)).toBeGreaterThan(0.95);
    expect(large(edge - 0.15)).toBeGreaterThan(small(edge - 0.15) + 0.1);
    expect(large(edge + 0.15)).toBeLessThan(small(edge + 0.15) - 0.05);
    expect(transition(large, edge)).toBeGreaterThan(transition(small, edge) + 0.1);
  });

  it('are sharp near the caster and widen with the distance from it', async () => {
    const radius = 0.2;
    const near = await lightOnFloor(plate(3, 3.7), radius);
    const far = await lightOnFloor(plate(1.2, 1.6), radius);
    const nearEdge = edgeOf(3, 3.7, radius);
    const farEdge = edgeOf(1.2, 1.6, radius);
    expect(nearEdge.width).toBeLessThan(farEdge.width / 4);
    expect(transition(near, nearEdge.edge) + 0.1).toBeLessThan(transition(far, farEdge.edge));
  });

  it('show the whole penumbra of a caster near the light', async () => {
    // 0.6 m under the light: the penumbra is wider than the shadow itself.
    const { edge, width } = edgeOf(0.3, 0.6, 0.1);
    expect(width).toBeGreaterThan(edge);
    const lit = await lightOnFloor(plate(0.3, 0.6), 0.1);
    // A third of the way in from the penumbra's outer and inner ends.
    const outer = lit(edge + width / 6);
    const inner = lit(edge - width / 6);
    expect(outer).toBeLessThan(0.9);
    expect(outer).toBeGreaterThan(0.4);
    expect(inner).toBeGreaterThan(0.1);
    expect(inner).toBeLessThan(0.6);
    expect(lit(edge + width)).toBeGreaterThan(0.95);
  });

  it('keep the whole width of a penumbra wider than an eighth of a face', async () => {
    // A street lamp's own cup: 0.6 m under a 20 cm globe, 3.4 m over the street.
    const { edge, width } = edgeOf(0.5, 0.6, 0.2);
    const lit = await lightOnFloor(plate(0.5, 0.6), 0.2);
    // A disk light behind a straight edge leaves 25% and 75% of itself in
    // view a fifth of the penumbra either side of its middle.
    expect(lit(edge - width * 0.2)).toBeGreaterThan(0.17);
    expect(lit(edge + width * 0.2)).toBeLessThan(0.82);
  });

  it('grow from hard as the light gets brighter than the threshold for them', async () => {
    const { edge } = edgeOf(1.6, 2, 0.3);
    // What the light sheds on the floor at the shadow's edge.
    const there = 40 / (LIGHT_HEIGHT ** 2 + edge ** 2);
    const inside = async (softFrom: number) => (await lightOnFloor(plate(1.6, 2), 0.3, softFrom))(edge - 0.15);
    const hard = await inside(there * 1.5);
    const partly = await inside(there / 1.65);
    const full = await inside(there / 4);
    expect(hard).toBeLessThan(0.03);
    expect(partly).toBeGreaterThan(hard + 0.03);
    expect(partly).toBeLessThan(full - 0.05);
  });

  it('keep their sampling pattern from frame to frame, unless asked to turn it for a temporal resolver', async () => {
    const changed = async (temporal: boolean) => {
      const { shadowed, later } = await floorFrames(plate(1.6, 2), 0.3, { temporal });
      let pixels = 0;
      for (let i = 0; i < shadowed.length; i += 4) if (Math.abs(shadowed[i]! - later[i]!) > 1e-3) pixels++;
      return pixels;
    };
    expect(await changed(false)).toBe(0);
    // The penumbra is a band some 12 pixels wide around a 64 pixel square.
    expect(await changed(true)).toBeGreaterThan(500);
  });

  it('leave the light of a caster-free floor alone', async () => {
    const ball = new Mesh(new SphereGeometry(0.2), new MeshStandardMaterial());
    ball.position.set(20, 1, 0);
    const lit = await lightOnFloor(ball, 0.3);
    for (const x of [0, 1, 2, 3]) expect(lit(x)).toBeGreaterThan(0.99);
  });
});
