import { describe, expect, it } from 'vitest';
import { BoxGeometry, InstancedMesh, LOD, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu';
import { Casters } from './Casters.js';

function setup() {
  const scene = new Scene();
  const box = (x: number, cast = true) => {
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    mesh.position.set(x, 0, 0);
    mesh.castShadow = cast;
    scene.add(mesh);
    return mesh;
  };
  const casters = new Casters();
  const update = () => {
    scene.updateMatrixWorld();
    return casters.update(scene);
  };
  /** Updates until nothing changes any more, and returns how many updates that took. */
  const settle = (limit = 1000) => {
    for (let n = 1; n <= limit; n++) if (update().length > 0) return n;
    return Infinity;
  };
  return { scene, box, casters, update, settle };
}

describe('shadow casters', () => {
  it('report where a caster appears and where it went', () => {
    const { scene, box, update } = setup();
    const a = box(0);
    box(10, false);
    const appeared = update();
    expect(appeared).toHaveLength(1);
    expect(appeared[0]!.center.distanceTo(a.position)).toBeLessThan(1e-6);
    expect(appeared[0]!.radius).toBeCloseTo(Math.sqrt(3) / 2);
    expect(update()).toHaveLength(0);

    scene.remove(a);
    const gone = update();
    expect(gone).toHaveLength(1);
    expect(gone[0]!.center.distanceTo(a.position)).toBeLessThan(1e-6);
    expect(update()).toHaveLength(0);
  });

  it('take a level of detail group as one caster, whichever level shows', () => {
    const { scene, update } = setup();
    const lod = new LOD();
    const level = (side: number) => {
      const mesh = new Mesh(new BoxGeometry(side, side, side), new MeshBasicMaterial());
      mesh.castShadow = true;
      return mesh;
    };
    lod.addLevel(level(1), 0);
    lod.addLevel(level(0.9), 10);
    lod.position.set(5, 0, 0);
    scene.add(lod);
    const appeared = update();
    expect(appeared).toHaveLength(1);
    expect(appeared[0]!.center.x).toBeCloseTo(5);
    const camera = new PerspectiveCamera();
    for (const x of [100, 0, 100, 0]) {
      camera.position.set(x, 0, 0);
      camera.updateMatrixWorld();
      lod.update(camera);
      expect(update()).toHaveLength(0);
    }
    lod.visible = false;
    expect(update()).toHaveLength(1);
  });

  it('count a hidden caster as gone', () => {
    const { box, update } = setup();
    const a = box(0);
    update();
    a.visible = false;
    expect(update()).toHaveLength(1);
    a.visible = true;
    expect(update()).toHaveLength(1);
  });

  it('report where a caster was when it starts moving, once', () => {
    const { box, casters, update } = setup();
    const a = box(0);
    const still = box(20);
    update();
    a.position.x = 3;
    const started = update();
    expect(started).toHaveLength(1);
    expect(started[0]!.center.x).toBeCloseTo(0);
    expect(casters.isMoving(a)).toBe(true);
    expect(casters.isMoving(still)).toBe(false);
    expect(casters.moving).toHaveLength(1);
    expect(casters.moving[0]!.sphere.center.x).toBeCloseTo(3);

    a.position.x = 4;
    expect(update()).toHaveLength(0);
    expect(casters.moving[0]!.sphere.center.x).toBeCloseTo(4);
  });

  it('report where a caster is once it has kept still for a while', () => {
    const { box, casters, settle, update } = setup();
    const a = box(0);
    update();
    a.position.x = 3;
    update();
    const waited = settle();
    expect(waited).toBeGreaterThan(1);
    expect(waited).toBeLessThan(1000);
    expect(casters.isMoving(a)).toBe(false);
    expect(casters.moving).toHaveLength(0);

    // Moving again before it settles starts the wait over.
    a.position.x = 5;
    update();
    for (let n = 1; n < waited; n++) update();
    a.position.x = 6;
    expect(update()).toHaveLength(0);
    expect(settle()).toBe(waited);
    expect(casters.moving).toHaveLength(0);
  });

  it('reports the place a moving caster settles at', () => {
    const { box, settle, update } = setup();
    const a = box(0);
    update();
    a.position.x = 3;
    update();
    const scene = a.parent as Scene;
    let settled: Vector3 | undefined;
    for (let n = 0; n < 1000 && !settled; n++) {
      scene.updateMatrixWorld();
      settled = update()[0]?.center;
    }
    expect(settled!.x).toBeCloseTo(3);
    expect(settle(5)).toBe(Infinity);
  });

  it('draw a moving caster through a stand-in that follows it', () => {
    const { box, casters, settle, update } = setup();
    const a = box(0);
    box(20);
    update();
    expect(casters.movers.children).toHaveLength(0);
    a.position.x = 3;
    update();
    expect(casters.movers.children).toHaveLength(1);
    const proxy = casters.movers.children[0] as Mesh;
    expect(proxy.geometry).toBe(a.geometry);
    expect(proxy.material).toBe(a.material);
    expect(proxy.castShadow).toBe(true);
    expect(new Vector3().setFromMatrixPosition(proxy.matrixWorld).x).toBeCloseTo(3);
    a.position.x = 7;
    update();
    expect(new Vector3().setFromMatrixPosition(proxy.matrixWorld).x).toBeCloseTo(7);
    settle();
    expect(casters.movers.children).toHaveLength(0);
  });

  it('know nothing of meshes they have not seen', () => {
    const { box, casters } = setup();
    expect(casters.moving).toHaveLength(0);
    expect(casters.isMoving(box(0))).toBe(false);
  });

  it('keep the stand-in where the caster is when its scene updates', () => {
    const { box, casters, update } = setup();
    const a = box(0);
    update();
    a.position.x = 3;
    update();
    casters.movers.updateMatrixWorld(true);
    const proxy = casters.movers.children[0]!;
    expect(new Vector3().setFromMatrixPosition(proxy.matrixWorld).x).toBeCloseTo(3);
  });

  it('take the bounds of all the instances of an instanced caster', () => {
    const { scene, update } = setup();
    const instanced = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial(), 2);
    instanced.setMatrixAt(0, new Matrix4().makeTranslation(-10, 0, 0));
    instanced.setMatrixAt(1, new Matrix4().makeTranslation(10, 0, 0));
    instanced.castShadow = true;
    instanced.position.y = 5;
    scene.add(instanced);
    const [sphere] = update();
    expect(sphere!.center.x).toBeCloseTo(0);
    expect(sphere!.center.y).toBeCloseTo(5);
    expect(sphere!.radius).toBeGreaterThan(10);
    expect(sphere!.radius).toBeLessThan(12);
  });

  it('forget a moving caster that leaves, without a change to the still ones', () => {
    const { scene, box, casters, update } = setup();
    const a = box(0);
    update();
    a.position.x = 3;
    update();
    scene.remove(a);
    expect(update()).toHaveLength(0);
    expect(casters.moving).toHaveLength(0);
    expect(casters.movers.children).toHaveLength(0);
  });
});
