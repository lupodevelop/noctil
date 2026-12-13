import { Mesh, Scene, Sphere, type LOD, type Matrix4, type Object3D } from 'three/webgpu';

export interface Caster {
  /** World bounding sphere. */
  sphere: Sphere;
  /** Moving: drawn over the cached shadows instead of into them. */
  moving: boolean;
  /** Changes to the linear part of the world transform, independent of translation. */
  shapeVersion: number;
}

interface Tracked extends Caster {
  matrix: Matrix4;
  /** Update it was last seen at. */
  seen: number;
  /** Updates it has kept still. */
  still: number;
  /** Stands in for the caster in `movers` while it moves. */
  proxy: Mesh | null;
}

/** Updates a moving caster must keep still to go back into the cached shadows. */
const SETTLE = 30;

/**
 * The shadow casters of a scene, sorted into still and moving: the visible
 * meshes with `castShadow`. One that moves stays `moving` until it has kept
 * still for `SETTLE` updates.
 *
 * An instanced or batched mesh counts as one caster, and its instances
 * moving inside it go unseen. Track instance matrices if animated
 * instances must cast.
 */
export class Casters {
  /** The casters moving at the last update. */
  moving: readonly Caster[] = [];
  /**
   * The moving casters alone, as proxies sharing their geometry and
   * material: drawing them walks this scene, not the whole one.
   */
  readonly movers = new Scene();
  private readonly tracked = new Map<Object3D, Tracked>();
  private updates = 0;
  private readonly changed: Sphere[] = [];
  private readonly movingNow: Caster[] = [];
  private readonly visit = (mesh: Mesh): void => this.see(mesh);

  isMoving(object: Object3D): boolean {
    return this.tracked.get(object)?.moving === true;
  }

  /**
   * Looks at the scene again and returns the world bounding spheres where
   * the still casters changed: those that appeared or went, those that
   * started moving (where they were) and those that settled (where they are).
   * The list, as `moving`, is reused: valid until the next update.
   */
  update(scene: Scene): readonly Sphere[] {
    ++this.updates;
    this.changed.length = 0;
    visitCasters(scene, this.visit);
    this.movingNow.length = 0;
    // Map.forEach, unlike for-of over entries, makes no [key, value] array a caster.
    this.tracked.forEach(this.sweep);
    this.moving = this.movingNow;
    return this.changed;
  }

  private readonly sweep = (caster: Tracked, object: Object3D): void => {
    if (caster.seen !== this.updates) {
      if (!caster.moving) this.changed.push(caster.sphere);
      caster.proxy?.removeFromParent();
      this.tracked.delete(object);
    } else if (caster.moving) this.movingNow.push(caster);
  };

  private see(mesh: Mesh): void {
    const { changed } = this;
    const caster = this.tracked.get(mesh);
    if (!caster) {
      const sphere = worldSphere(mesh, new Sphere());
      this.tracked.set(mesh, { matrix: mesh.matrixWorld.clone(), sphere, seen: this.updates, still: 0, shapeVersion: 0, moving: false, proxy: null });
      changed.push(sphere);
      return;
    }
    caster.seen = this.updates;
    if (!caster.matrix.equals(mesh.matrixWorld)) {
      if (!caster.moving) changed.push(caster.sphere.clone());
      caster.moving = true;
      caster.still = 0;
      // Translation lives in the last column. A turn or change of scale
      // can move the silhouette even when the sphere's centre stays put.
      for (let i = 0; i < 12; i++) {
        if (caster.matrix.elements[i] !== mesh.matrixWorld.elements[i]) {
          caster.shapeVersion++;
          break;
        }
      }
      caster.matrix.copy(mesh.matrixWorld);
      worldSphere(mesh, caster.sphere);
      caster.proxy ??= this.proxyOf(mesh);
      caster.proxy.matrixWorld.copy(mesh.matrixWorld);
    } else if (caster.moving && ++caster.still > SETTLE) {
      caster.moving = false;
      changed.push(caster.sphere);
      caster.proxy?.removeFromParent();
      caster.proxy = null;
    }
  }

  /**
   * A proxy is a plain mesh, so a moving skinned, instanced or batched
   * caster casts as its geometry at rest. Copy its skeleton or instances
   * into the proxy if those must move.
   */
  private proxyOf(mesh: Mesh): Mesh {
    const proxy = new Mesh(mesh.geometry, mesh.material);
    proxy.castShadow = true;
    proxy.matrixAutoUpdate = false;
    proxy.matrixWorldAutoUpdate = false;
    this.movers.add(proxy);
    return proxy;
  }
}

/**
 * Calls `visit` with each visible mesh with `castShadow` under `object`. A
 * level of detail group counts as its finest level: each render shows the
 * level that suits its camera, so which one is visible says nothing.
 */
function visitCasters(object: Object3D, visit: (mesh: Mesh) => void): void {
  if (!object.visible) return;
  const lod = object as LOD;
  if (lod.isLOD) {
    const finest = lod.levels[0]?.object as Mesh | undefined;
    if (finest?.isMesh && finest.castShadow) visit(finest);
    return;
  }
  const mesh = object as Mesh;
  if (mesh.isMesh && mesh.castShadow) visit(mesh);
  const { children } = object;
  for (let i = 0; i < children.length; i++) visitCasters(children[i]!, visit);
}

/** `mesh`'s bounding sphere in world space. Instanced, batched and skinned meshes keep their own. */
function worldSphere(mesh: Mesh, target: Sphere): Sphere {
  const own = mesh as Mesh & { boundingSphere?: Sphere | null; computeBoundingSphere?(): void };
  let sphere: Sphere | null;
  if (own.computeBoundingSphere) {
    if (!own.boundingSphere) own.computeBoundingSphere();
    sphere = own.boundingSphere ?? null;
  } else {
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    sphere = mesh.geometry.boundingSphere;
  }
  return target.copy(sphere!).applyMatrix4(mesh.matrixWorld);
}
