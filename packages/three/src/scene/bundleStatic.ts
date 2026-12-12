import { BundleGroup, REVISION, type Material, type Mesh, type Object3D } from 'three/webgpu';

const made = new Set<WeakRef<BundleGroup>>();

/**
 * Has every bundle `bundleStatic` made recorded again at its next draw. A
 * bundle replays the pipelines it was recorded with: when the lighting's
 * shaders change, its meshes would keep the old ones.
 */
export function recordBundlesAgain(): void {
  for (const ref of made) {
    const bundle = ref.deref();
    // Stryker disable next-line all: a bundle gone to the garbage collector, which no test can bring about on demand
    if (bundle) bundle.needsUpdate = true;
    // Stryker disable next-line all: same
    else made.delete(ref);
  }
}

export interface BundleStaticResult {
  /** The bundle the meshes went into, added under the root only when it holds some. */
  bundle: BundleGroup;
  /** Meshes moved into it. */
  meshes: number;
}

/**
 * Moves the still meshes under `root` into one `BundleGroup`: WebGPU
 * records their draws once and replays them each frame, so three.js stops
 * walking them one by one on the CPU. Their world transforms are kept.
 *
 * three.js does not cull inside a bundle: its meshes are drawn whatever the
 * view, which costs GPU time where much of the scene is out of view. Left
 * out are meshes a bundle could not replay as they are: shadow casters
 * (shadow passes draw them with other materials), transparent ones (sorted
 * each frame), hidden ones, skinned ones and those on other layers. Call it
 * once the scene is in place, after `batchStatic`. A mesh moved later still
 * draws where it is.
 *
 * The bundle also keeps the textures it was recorded with. When one its
 * materials sample is made again, as a render target is on resize (an
 * ambient occlusion pass following the render scale), set
 * `bundle.needsUpdate = true`, or the GPU rejects every frame.
 */
export function bundleStatic(root: Object3D): BundleStaticResult {
  const bundle = new BundleGroup();
  made.add(new WeakRef(bundle));
  const still: Mesh[] = [];
  root.traverseVisible((object) => {
    const mesh = object as Mesh & { isSkinnedMesh?: boolean };
    if (!mesh.isMesh || mesh.isSkinnedMesh || mesh.castShadow || mesh.layers.mask !== 1) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (materials.some((m: Material) => m.transparent)) return;
    still.push(mesh);
  });
  if (still.length > 0) {
    root.add(bundle);
    for (const mesh of still) {
      // r186 culls while recording, permanently dropping meshes outside
      // the camera's first view. r187 already records the entire bundle.
      if (REVISION === '186') mesh.frustumCulled = false;
      bundle.attach(mesh);
    }
  }
  return { bundle, meshes: still.length };
}
