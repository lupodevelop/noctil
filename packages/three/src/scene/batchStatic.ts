import { BufferAttribute, BufferGeometry, LOD, Matrix4, Mesh, Vector3, type Material, type Object3D } from 'three/webgpu';
import { SHADOW_LAYER } from '../shadows/shadowLayer.js';
import { clusterVertices } from './simplify.js';

export interface BatchStaticOptions {
  /** Side of the cubic cells meshes are grouped by, in the root's units. */
  cellSize?: number;
  /**
   * When set, every opaque shadow caster is also merged, whatever its
   * material, with the others of its cell of this side into one mesh that
   * only the shadows draw (`SHADOW_LAYER`). A shadow pass draws all its
   * casters with one material, so it then issues one draw per cell. Smaller
   * cells draw fewer triangles outside each cube face. Cut-out casters
   * (`alphaTest`) keep casting themselves.
   */
  shadowCellSize?: number;
  /**
   * With `shadowCellSize`, each cell also gets a coarser copy for the
   * shadows: its vertices merged within cubes of this side
   * (`clusterVertices`). A light then draws the copy beyond the distance
   * where the cubes are smaller than a texel of its shadow's faces, plus the
   * cell's radius, through a `THREE.LOD`: 512 cubes for a 1024 face, 128
   * for a 256 one (the shadows scale the distance by `zoom`). Lights moving
   * among casters, whose shadows render every frame, draw fewer triangles.
   */
  shadowSimplify?: number;
}

export interface BatchStaticResult {
  /** Meshes merged away. */
  meshes: number;
  /** Batches that replaced them. */
  batches: number;
}

const _matrix = new Matrix4();
const _inverse = new Matrix4();
const _cell = new Vector3();

/**
 * Static batching: opaque meshes under `root` that share a material, shadow
 * casting and vertex layout, and whose centres fall in the same cell, become
 * one mesh. A pass then issues one draw per material and cell instead of one
 * per mesh, while cells keep frustum culling useful. Geometry is baked into
 * the root's space and the batches are added to `root`, so its transform and
 * bounds hold. Hidden meshes, meshes with children, transparent (sorted),
 * skinned, instanced, morphing, interleaved and multi-material meshes stay
 * as they are. Call once, on static content.
 */
export function batchStatic(root: Object3D, { cellSize = 20, shadowCellSize, shadowSimplify }: BatchStaticOptions = {}): BatchStaticResult {
  root.updateWorldMatrix(true, true);
  _inverse.copy(root.matrixWorld).invert();

  if (shadowCellSize) batchShadowCasters(root, shadowCellSize, shadowSimplify);

  const groups = groupMeshes(root, (mesh) =>
    batchable(mesh, root)
      ? `${(mesh.material as Material).uuid}|${mesh.layers.mask}|${mesh.castShadow}|${mesh.receiveShadow}|${layout(mesh.geometry)}|${cellOf(mesh, cellSize).toArray()}`
      : null,
  );
  const result: BatchStaticResult = { meshes: 0, batches: 0 };
  for (const group of groups) {
    if (group.length < 2) continue;
    const first = group[0]!;
    const batch = new Mesh(merge(group), first.material);
    batch.castShadow = first.castShadow;
    batch.receiveShadow = first.receiveShadow;
    batch.layers.mask = first.layers.mask;
    for (const mesh of group) mesh.removeFromParent();
    root.add(batch);
    result.meshes += group.length;
    result.batches++;
  }
  return result;
}

/**
 * Merges the opaque shadow casters under `root` per cell of side `cellSize`
 * into meshes on `SHADOW_LAYER`, with a coarser level beyond the distance
 * `simplify` sets when given, and turns `castShadow` off on the originals.
 */
function batchShadowCasters(root: Object3D, cellSize: number, simplify: number | undefined): void {
  const cells = groupMeshes(root, (mesh) =>
    mesh.castShadow && batchable(mesh, root) && !((mesh.material as Material).alphaTest > 0) ? String(cellOf(mesh, cellSize).toArray()) : null,
  );
  for (const meshes of cells) {
    const geometry = merge(meshes, ['position']);
    for (const mesh of meshes) mesh.castShadow = false;
    if (!simplify) {
      root.add(shadowCaster(geometry));
      continue;
    }
    // Around the cell's centre: a LOD measures distance from its origin.
    const centre = geometry.boundingSphere!.center.clone();
    geometry.translate(-centre.x, -centre.y, -centre.z);
    const coarse = clusterVertices(geometry, simplify);
    const lod = new LOD();
    lod.position.copy(centre);
    lod.layers.set(SHADOW_LAYER);
    lod.addLevel(shadowCaster(geometry), 0);
    lod.addLevel(shadowCaster(coarse), simplify * 512 + geometry.boundingSphere!.radius);
    root.add(lod);
  }
}

/** The meshes under `root`, grouped by `keyOf`. A null key leaves the mesh out. */
function groupMeshes(root: Object3D, keyOf: (mesh: Mesh) => string | null): Iterable<Mesh[]> {
  const groups = new Map<string, Mesh[]>();
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    const key = keyOf(mesh);
    if (key === null) return;
    const group = groups.get(key);
    if (group) group.push(mesh);
    else groups.set(key, [mesh]);
  });
  return groups.values();
}

function shadowCaster(geometry: BufferGeometry): Mesh {
  const caster = new Mesh(geometry);
  caster.castShadow = true;
  caster.layers.set(SHADOW_LAYER);
  return caster;
}

/** Cell holding the centre of `mesh`, in the root's space. */
function cellOf(mesh: Mesh, cellSize: number): Vector3 {
  const geometry = mesh.geometry;
  // Stored bounds can be wrong (some exporters write them too small).
  geometry.computeBoundingSphere();
  _matrix.multiplyMatrices(_inverse, mesh.matrixWorld);
  return _cell.copy(geometry.boundingSphere!.center).applyMatrix4(_matrix).divideScalar(cellSize).floor();
}

/**
 * Whether `mesh` can merge: shown (it and every parent up to `root`), with
 * no children that removing it would take away, and of a kind a plain
 * merged geometry draws the same.
 */
function batchable(mesh: Mesh, root: Object3D): boolean {
  const flags = mesh as Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean };
  for (let o: Object3D | null = mesh; o && o !== root; o = o.parent) if (!o.visible) return false;
  return (
    mesh.children.length === 0 &&
    !Array.isArray(mesh.material) &&
    !mesh.material.transparent &&
    !flags.isSkinnedMesh &&
    !flags.isInstancedMesh &&
    !flags.isBatchedMesh &&
    Object.keys(mesh.geometry.morphAttributes).length === 0 &&
    // Interleaved attributes share one array, and copying it would copy them all.
    Object.values(mesh.geometry.attributes).every((a) => !(a as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute)
  );
}

/** Attribute names, sizes and types: geometries with the same layout merge. */
function layout(geometry: BufferGeometry): string {
  return Object.entries(geometry.attributes)
    .map(([name, a]) => `${name}:${a.itemSize}:${a.normalized}:${(a as BufferAttribute).array.constructor.name}`)
    .sort()
    .join();
}

/** One indexed geometry holding every mesh's triangles, in root space, with the attributes `names` or all. */
function merge(meshes: readonly Mesh[], names?: readonly string[]): BufferGeometry {
  const parts = meshes.map((mesh) => {
    _matrix.multiplyMatrices(_inverse, mesh.matrixWorld);
    let source = mesh.geometry;
    if (names) {
      source = new BufferGeometry();
      source.index = mesh.geometry.index;
      // As floats: the meshes may store them in different types.
      for (const name of names) {
        const attribute = mesh.geometry.getAttribute(name);
        const floats = new Float32Array(attribute.count * attribute.itemSize);
        for (let i = 0; i < attribute.count; i++) for (let c = 0; c < attribute.itemSize; c++) floats[i * attribute.itemSize + c] = attribute.getComponent(i, c);
        source.setAttribute(name, new BufferAttribute(floats, attribute.itemSize));
      }
    }
    const geometry = source.clone().applyMatrix4(_matrix);
    const count = geometry.getAttribute('position').count;
    const index = geometry.index ? Array.from(geometry.index.array) : Array.from({ length: count }, (_, i) => i);
    // A mirroring transform turns the faces inside out once baked.
    if (_matrix.determinant() < 0) {
      for (let i = 0; i < index.length; i += 3) [index[i + 1], index[i + 2]] = [index[i + 2]!, index[i + 1]!];
    }
    return { geometry, index, count };
  });

  const merged = new BufferGeometry();
  const vertices = parts.reduce((n, p) => n + p.count, 0);
  for (const [name, sample] of Object.entries(parts[0]!.geometry.attributes)) {
    const source = sample as BufferAttribute;
    const array = new (source.array.constructor as new (n: number) => typeof source.array)(vertices * source.itemSize);
    let offset = 0;
    for (const part of parts) {
      const attribute = part.geometry.getAttribute(name) as BufferAttribute;
      array.set(attribute.array as ArrayLike<number>, offset);
      offset += attribute.array.length;
    }
    merged.setAttribute(name, new BufferAttribute(array, source.itemSize, source.normalized));
  }
  const total = parts.reduce((n, p) => n + p.index.length, 0);
  const indices = vertices > 65536 ? new Uint32Array(total) : new Uint16Array(total);
  let at = 0;
  let base = 0;
  for (const part of parts) {
    for (const i of part.index) indices[at++] = i + base;
    base += part.count;
  }
  merged.setIndex(new BufferAttribute(indices, 1));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}
