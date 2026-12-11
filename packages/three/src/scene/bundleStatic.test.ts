import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Scene, SkinnedMesh, Vector3 } from 'three/webgpu';
import { bundleStatic, recordBundlesAgain } from './bundleStatic.js';

function setup() {
  const scene = new Scene();
  const level = new Group();
  level.position.set(5, 0, 0);
  level.rotation.y = 1;
  scene.add(level);
  const make = (x: number, configure: (m: Mesh) => void = () => {}) => {
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    mesh.position.x = x;
    configure(mesh);
    level.add(mesh);
    return mesh;
  };
  return { scene, level, make };
}

const worldPosition = (m: Mesh) => {
  m.updateWorldMatrix(true, false);
  return new Vector3().setFromMatrixPosition(m.matrixWorld);
};

describe('bundleStatic', () => {
  it('moves the still opaque meshes into one bundle under the root, where they were', () => {
    const { scene, level, make } = setup();
    const a = make(1);
    const b = make(2);
    const before = [worldPosition(a), worldPosition(b)];
    const { bundle, meshes } = bundleStatic(level);
    expect(meshes).toBe(2);
    expect(bundle.isBundleGroup).toBe(true);
    expect(bundle.parent).toBe(level);
    expect(a.parent).toBe(bundle);
    expect(b.parent).toBe(bundle);
    expect(worldPosition(a).distanceTo(before[0]!)).toBeLessThan(1e-6);
    expect(worldPosition(b).distanceTo(before[1]!)).toBeLessThan(1e-6);
    expect(scene.getObjectById(bundle.id)).toBe(bundle);
  });

  it('leaves out what it cannot replay as recorded', () => {
    const { level, make } = setup();
    const caster = make(1, (m) => (m.castShadow = true));
    const glass = make(2, (m) => ((m.material as MeshStandardMaterial).transparent = true));
    const shadowOnly = make(3, (m) => m.layers.set(31));
    const hidden = make(4, (m) => (m.visible = false));
    const skinned = new SkinnedMesh(new BoxGeometry(), new MeshStandardMaterial());
    level.add(skinned);
    const kept = make(5);
    const { meshes } = bundleStatic(level);
    expect(meshes).toBe(1);
    expect(kept.parent).not.toBe(level);
    for (const m of [caster, glass, shadowOnly, hidden, skinned]) {
      expect(m.parent).toBe(level);
    }
  });

  it('keeps world transforms the scene has not updated yet', () => {
    const { scene, level, make } = setup();
    const a = make(1);
    scene.updateMatrixWorld(true);
    // Moved after the last update: the matrices are stale.
    level.position.x = 9;
    a.position.y = 3;
    // Where it belongs, worked out on an up-to-date copy.
    const reference = scene.clone();
    reference.updateMatrixWorld(true);
    const where = new Vector3();
    reference.traverse((o) => {
      if ((o as Mesh).isMesh && o.position.equals(a.position)) o.getWorldPosition(where);
    });
    bundleStatic(level);
    scene.updateMatrixWorld(true);
    expect(worldPosition(a).distanceTo(where)).toBeLessThan(1e-6);
  });

  it('leaves out a mesh with any transparent material', () => {
    const { level, make } = setup();
    const mixed = make(1, (m) => (m.material = [new MeshStandardMaterial(), new MeshStandardMaterial({ transparent: true })]));
    bundleStatic(level);
    expect(mixed.parent).toBe(level);
  });

  it('makes no bundle when nothing qualifies', () => {
    const { level, make } = setup();
    make(1, (m) => (m.castShadow = true));
    const { bundle, meshes } = bundleStatic(level);
    expect(meshes).toBe(0);
    expect(bundle.parent).toBeNull();
  });

  it('has its bundles recorded again on request', () => {
    const root = new Group();
    root.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    const { bundle } = bundleStatic(root);
    const version = bundle.version;
    recordBundlesAgain();
    expect(bundle.version).toBe(version + 1);
  });
});
