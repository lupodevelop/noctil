import { describe, expect, it } from 'vitest';
import { BoxGeometry, BufferAttribute, Group, LOD, SphereGeometry, InterleavedBuffer, InterleavedBufferAttribute, Mesh, MeshStandardMaterial, Object3D, PlaneGeometry, Vector3 } from 'three/webgpu';
import { SHADOW_LAYER } from '../shadows/shadowLayer.js';
import { batchStatic } from './batchStatic.js';

function meshesOf(root: Object3D): Mesh[] {
  const found: Mesh[] = [];
  root.traverse((o) => {
    if ((o as Mesh).isMesh) found.push(o as Mesh);
  });
  return found;
}

function at(mesh: Mesh, x: number, y = 0, z = 0): Mesh {
  mesh.position.set(x, y, z);
  return mesh;
}

/**
 * World-space triangles under `root`, each with its corners in drawing
 * order (rotated to start at the smallest), sorted for comparison. Mirrored
 * meshes are drawn with their winding reversed, so it is reversed here too.
 */
function worldTriangles(root: Object3D): string[] {
  root.updateMatrixWorld(true);
  const out: string[] = [];
  const v = new Vector3();
  for (const mesh of meshesOf(root)) {
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.index;
    const count = index ? index.count : position.count;
    const corner = (k: number) =>
      v.fromBufferAttribute(position, index ? index.getX(k) : k).applyMatrix4(mesh.matrixWorld).toArray().map((c) => c.toFixed(3)).join();
    for (let t = 0; t < count; t += 3) {
      let tri = [corner(t), corner(t + 1), corner(t + 2)];
      if (mesh.matrixWorld.determinant() < 0) tri = [tri[0]!, tri[2]!, tri[1]!];
      const first = tri.indexOf([...tri].sort()[0]!);
      out.push([...tri.slice(first), ...tri.slice(0, first)].join('|'));
    }
  }
  return out.sort();
}

describe('batchStatic', () => {
  it('merges meshes that share a material and a cell into one', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    for (let i = 0; i < 5; i++) root.add(at(new Mesh(new BoxGeometry(), material), i));
    const result = batchStatic(root, { cellSize: 20 });
    expect(meshesOf(root)).toHaveLength(1);
    expect(result).toEqual({ meshes: 5, batches: 1 });
  });

  it('keeps every vertex where it was in the world', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    root.position.set(3, -2, 7);
    root.rotation.y = 0.7;
    const inner = new Group();
    inner.scale.setScalar(2);
    root.add(inner);
    for (let i = 0; i < 4; i++) {
      const mesh = at(new Mesh(new BoxGeometry(1, 2, 3), material), i, i * 0.5, -i);
      mesh.rotation.set(i, i * 2, 0);
      inner.add(mesh);
    }
    const before = worldTriangles(root);
    batchStatic(root, { cellSize: 100 });
    expect(worldTriangles(root)).toEqual(before);
  });

  it('keeps materials, cells and shadow casting apart', () => {
    const a = new MeshStandardMaterial();
    const b = new MeshStandardMaterial();
    const root = new Group();
    root.add(at(new Mesh(new BoxGeometry(), a), 0), at(new Mesh(new BoxGeometry(), a), 1));
    root.add(at(new Mesh(new BoxGeometry(), b), 0), at(new Mesh(new BoxGeometry(), b), 1));
    root.add(at(new Mesh(new BoxGeometry(), a), 50), at(new Mesh(new BoxGeometry(), a), 51));
    const shadowless = [at(new Mesh(new BoxGeometry(), a), 2), at(new Mesh(new BoxGeometry(), a), 3)];
    for (const mesh of shadowless) mesh.castShadow = false;
    root.add(...shadowless);
    for (const mesh of meshesOf(root)) if (!shadowless.includes(mesh)) mesh.castShadow = true;

    batchStatic(root, { cellSize: 20 });
    const batches = meshesOf(root);
    expect(batches).toHaveLength(4);
    expect(batches.filter((m) => m.material === a && m.castShadow)).toHaveLength(2);
    expect(batches.filter((m) => m.material === a && !m.castShadow)).toHaveLength(1);
    expect(batches.filter((m) => m.material === b)).toHaveLength(1);
  });

  it('leaves transparent, skinned-like and multi-material meshes alone', () => {
    const glass = new MeshStandardMaterial({ transparent: true });
    const root = new Group();
    const glasses = [at(new Mesh(new BoxGeometry(), glass), 0), at(new Mesh(new BoxGeometry(), glass), 1)];
    const multi = new BoxGeometry();
    const multis = [0, 1].map((x) => at(new Mesh(multi, [new MeshStandardMaterial(), new MeshStandardMaterial()]), x));
    root.add(...glasses, ...multis);
    const result = batchStatic(root, { cellSize: 20 });
    expect(result.batches).toBe(0);
    expect(meshesOf(root)).toEqual([...glasses, ...multis]);
  });

  it('leaves interleaved geometry alone', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const interleaved = [0, 1].map((x) => {
      const geometry = new BoxGeometry();
      const position = geometry.getAttribute('position');
      const buffer = new InterleavedBuffer(new Float32Array(position.count * 3), 3);
      buffer.array.set(position.array as Float32Array);
      geometry.setAttribute('position', new InterleavedBufferAttribute(buffer, 3, 0));
      return at(new Mesh(geometry, material), x);
    });
    root.add(...interleaved);
    expect(batchStatic(root, { cellSize: 20 }).batches).toBe(0);
  });

  it('turns the faces of a mirrored mesh back outwards', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const mirrored = new Mesh(new PlaneGeometry(), material);
    mirrored.scale.x = -1;
    root.add(mirrored, at(new Mesh(new PlaneGeometry(), material), 3));
    batchStatic(root, { cellSize: 20 });
    const [batch] = meshesOf(root);
    const geometry = batch!.geometry;
    const index = geometry.index!;
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const p = [new Vector3(), new Vector3(), new Vector3()];
    for (let t = 0; t < index.count; t += 3) {
      p.forEach((v, k) => v.fromBufferAttribute(position, index.getX(t + k)));
      const face = p[1]!.clone().sub(p[0]!).cross(p[2]!.clone().sub(p[0]!));
      const n = new Vector3().fromBufferAttribute(normal, index.getX(t));
      expect(face.dot(n)).toBeGreaterThan(0);
    }
  });

  it('merges indexed and non-indexed geometry together', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    root.add(at(new Mesh(new BoxGeometry(), material), 0), at(new Mesh(new BoxGeometry().toNonIndexed(), material), 1));
    const before = worldTriangles(root);
    expect(batchStatic(root, { cellSize: 20 }).batches).toBe(1);
    expect(worldTriangles(root)).toEqual(before);
  });
  it('uses the current transforms even when matrices are stale', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const meshes = [at(new Mesh(new BoxGeometry(), material), 0), at(new Mesh(new BoxGeometry(), material), 1)];
    root.add(...meshes);
    root.updateMatrixWorld(true);
    meshes[1]!.position.x = 4;
    const expected = worldTriangles(root);
    meshes[1]!.position.x = 1;
    root.updateMatrixWorld(true);
    meshes[1]!.position.x = 4;
    batchStatic(root, { cellSize: 20 });
    expect(worldTriangles(root)).toEqual(expected);
  });

  it('keeps every triangle of batches too big for 16-bit indices', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    root.add(at(new Mesh(new PlaneGeometry(1, 1, 200, 200), material), 0), at(new Mesh(new PlaneGeometry(1, 1, 200, 200), material), 1));
    const before = worldTriangles(root);
    batchStatic(root, { cellSize: 20 });
    expect(worldTriangles(root)).toEqual(before);
  });

  it('keeps 16-bit indices for batches that fit them', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    root.add(at(new Mesh(new BoxGeometry(), material), 0), at(new Mesh(new BoxGeometry(), material), 2));
    batchStatic(root, { cellSize: 20 });
    expect(meshesOf(root)[0]!.geometry.index!.array).toBeInstanceOf(Uint16Array);
  });

  it('keeps meshes with different vertex layouts apart', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const bare = new BoxGeometry();
    bare.deleteAttribute('uv');
    root.add(at(new Mesh(bare, material), 0), at(new Mesh(new BoxGeometry(), material), 1));
    expect(batchStatic(root, { cellSize: 20 }).batches).toBe(0);
  });

  it('keeps attributes of the same name but another size apart', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const [rgb, rgba] = [3, 4].map((size, x) => {
      const geometry = new BoxGeometry();
      geometry.setAttribute('color', new BufferAttribute(new Float32Array(geometry.getAttribute('position').count * size), size));
      return at(new Mesh(geometry, material), x);
    });
    root.add(rgb!, rgba!);
    expect(batchStatic(root, { cellSize: 20 }).batches).toBe(0);
  });

  it('leaves morphing meshes and lone meshes as they are', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const morphing = [0, 1].map((x) => {
      const geometry = new BoxGeometry();
      geometry.morphAttributes.position = [geometry.getAttribute('position').clone()];
      return at(new Mesh(geometry, material), x);
    });
    const lone = at(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), 0);
    root.add(...morphing, lone);
    expect(batchStatic(root, { cellSize: 20 })).toEqual({ meshes: 0, batches: 0 });
    expect(meshesOf(root)).toEqual([...morphing, lone]);
  });

  it('bounds each batch around all of its vertices', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    for (let i = 0; i < 3; i++) root.add(at(new Mesh(new BoxGeometry(), material), i * 5, i, i));
    expect(batchStatic(root, { cellSize: 100 }).batches).toBe(1);
    const geometry = meshesOf(root)[0]!.geometry;
    const position = geometry.getAttribute('position');
    const v = new Vector3();
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i);
      const sphere = geometry.boundingSphere!;
      expect(v.distanceTo(sphere.center)).toBeLessThanOrEqual(sphere.radius * (1 + 1e-6));
      expect(geometry.boundingBox!.containsPoint(v)).toBe(true);
    }
  });

  it('keeps meshes on other layers apart', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const other = at(new Mesh(new BoxGeometry(), material), 1);
    other.layers.set(2);
    root.add(at(new Mesh(new BoxGeometry(), material), 0), other);
    expect(batchStatic(root, { cellSize: 20 }).batches).toBe(0);
  });

  it('keeps the layers of the meshes it merges', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const meshes = [0, 1].map((x) => at(new Mesh(new BoxGeometry(), material), x));
    for (const mesh of meshes) mesh.layers.set(2);
    root.add(...meshes);
    batchStatic(root, { cellSize: 20 });
    const [batch] = meshesOf(root);
    expect(batch!.layers.mask).toBe(meshes[0]!.layers.mask);
  });

  it('leaves hidden meshes, and meshes under hidden objects, alone', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const hidden = at(new Mesh(new BoxGeometry(), material), 1);
    hidden.visible = false;
    const under = new Group();
    under.visible = false;
    under.add(at(new Mesh(new BoxGeometry(), material), 2));
    root.add(at(new Mesh(new BoxGeometry(), material), 0), hidden, under);
    expect(batchStatic(root, { cellSize: 20 }).batches).toBe(0);
    expect(batchStatic(root, { cellSize: 20, shadowCellSize: 20 }).batches).toBe(0);
  });

  it('merges under a hidden root, which hides its batches as well', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    root.visible = false;
    root.add(at(new Mesh(new BoxGeometry(), material), 0), at(new Mesh(new BoxGeometry(), material), 1));
    expect(batchStatic(root, { cellSize: 20 }).batches).toBe(1);
  });

  it('leaves meshes with children where they are', () => {
    const material = new MeshStandardMaterial();
    const root = new Group();
    const parent = at(new Mesh(new BoxGeometry(), material), 1);
    const child = new Object3D();
    parent.add(child);
    root.add(at(new Mesh(new BoxGeometry(), material), 0), parent);
    expect(batchStatic(root, { cellSize: 20 }).batches).toBe(0);
    expect(child.parent).toBe(parent);
    expect(parent.parent).toBe(root);
  });

  it('merges no hidden caster into the shadows', () => {
    const root = new Group();
    const casters = [0, 1].map((x) => at(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), x));
    for (const mesh of casters) mesh.castShadow = true;
    casters[1]!.visible = false;
    root.add(...casters);
    batchStatic(root, { cellSize: 20, shadowCellSize: 20 });
    const shadowOnly = meshesOf(root).filter((m) => m.layers.isEnabled(SHADOW_LAYER));
    expect(worldTriangles(new Group().add(...shadowOnly))).toEqual(worldTriangles(new Group().add(casters[0]!.clone())));
  });

  describe('with shadow casters merged', () => {
    it('draws the shadows of a cell in one mesh whatever their materials', () => {
      const root = new Group();
      const casters = [0, 1, 2].map((x) => at(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), x));
      for (const mesh of casters) mesh.castShadow = true;
      root.add(...casters);
      const before = worldTriangles(root);
      batchStatic(root, { cellSize: 20, shadowCellSize: 20 });
      const shadowOnly = meshesOf(root).filter((m) => m.castShadow);
      expect(shadowOnly).toHaveLength(1);
      expect(Object.keys(shadowOnly[0]!.geometry.attributes)).toEqual(['position']);
      // Hidden from cameras on their default layer, shown to the shadows.
      expect(shadowOnly[0]!.layers.isEnabled(0)).toBe(false);
      expect(shadowOnly[0]!.layers.isEnabled(SHADOW_LAYER)).toBe(true);
      const seen = new Group();
      seen.add(...meshesOf(root).filter((m) => !m.castShadow));
      expect(worldTriangles(seen)).toEqual(before);
      expect(worldTriangles(new Group().add(shadowOnly[0]!))).toEqual(before);
    });

    it('merges shadow casters by cells of their own size', () => {
      const root = new Group();
      const casters = [0, 5, 12].map((x) => at(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), x));
      for (const mesh of casters) mesh.castShadow = true;
      root.add(...casters);
      batchStatic(root, { cellSize: 100, shadowCellSize: 10 });
      expect(meshesOf(root).filter((m) => m.castShadow)).toHaveLength(2);
    });

    it('casts from a coarser copy of each cell beyond the distance where it differs by a texel', () => {
      const root = new Group();
      const casters = [20, 21].map((x) => at(new Mesh(new SphereGeometry(0.5, 64, 32), new MeshStandardMaterial()), x, 3));
      for (const mesh of casters) mesh.castShadow = true;
      root.add(...casters);
      const before = worldTriangles(root);
      batchStatic(root, { cellSize: 40, shadowCellSize: 40, shadowSimplify: 0.1 });
      const lods: LOD[] = [];
      root.traverse((o) => {
        if ((o as LOD).isLOD) lods.push(o as LOD);
      });
      expect(lods).toHaveLength(1);
      const lod = lods[0]!;
      // Updated by the shadows' cameras alone, which see only their layer.
      expect(lod.layers.isEnabled(0)).toBe(false);
      expect(lod.layers.isEnabled(SHADOW_LAYER)).toBe(true);
      const [fine, coarse] = lod.levels.map((l) => l.object as Mesh);
      expect(lod.levels[0]!.distance).toBe(0);
      // A texel of a 1024 face is 1/512 of the distance, and the cell reaches
      // up to its radius nearer.
      const radius = fine!.geometry.boundingSphere!.radius;
      expect(lod.levels[1]!.distance).toBeCloseTo(0.1 * 512 + radius, 5);
      for (const level of [fine!, coarse!]) {
        expect(level.castShadow).toBe(true);
        expect(level.layers.isEnabled(SHADOW_LAYER)).toBe(true);
        expect(level.layers.isEnabled(0)).toBe(false);
      }
      // The group sits at the cell's centre, so its distance is the camera's from there.
      expect(lod.position.distanceTo(new Vector3(20.5, 3, 0))).toBeLessThan(0.1);
      expect(coarse!.geometry.index!.count).toBeLessThan(fine!.geometry.index!.count / 4);
      lod.remove(coarse!);
      expect(worldTriangles(new Group().add(lod))).toEqual(before);
    });

    it('leaves cut-out casters to cast with their own material', () => {
      const root = new Group();
      const leaves = [0, 1].map((x) => at(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ alphaTest: 0.5 })), x));
      const wall = at(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), 2);
      for (const mesh of [...leaves, wall]) mesh.castShadow = true;
      root.add(...leaves, wall);
      batchStatic(root, { cellSize: 20, shadowCellSize: 20 });
      const casting = meshesOf(root).filter((m) => m.castShadow);
      expect(casting.filter((m) => m.layers.isEnabled(SHADOW_LAYER))).toHaveLength(1);
      expect(casting.filter((m) => m.layers.isEnabled(0)).map((m) => m.material)).toEqual([leaves[0]!.material, leaves[1]!.material]);
    });
  });
});

