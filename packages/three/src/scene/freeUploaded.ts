import { StaticDrawUsage, type BufferAttribute, type Mesh, type Object3D, type Renderer } from 'three/webgpu';

/**
 * Frees the CPU copy of the geometry under `root` that the GPU already
 * holds: Three.js keeps every vertex array after uploading it, and on
 * WebGPU never calls `onUploadCallback`, the hook it would free them from.
 * Returns the bytes freed. Call it once the scene has been drawn, and again
 * later for what was first drawn since. Data not yet on the GPU is kept.
 *
 * Bounds are computed first, since they are read from the arrays. Freed
 * geometry can no longer be raycast, edited or uploaded again: keep this
 * for still scenery, and out of any mesh whose attributes change (dynamic
 * usage is left alone). Interleaved attributes are left alone too.
 *
 * Whether an attribute is on the GPU is read from the WebGPU backend's
 * private data (`backend.get(attribute).buffer`). Drop that once Three.js
 * calls `onUploadCallback` on WebGPU.
 */
export function freeUploadedGeometry(renderer: Renderer, root: Object3D): number {
  const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean; get(object: object): { buffer?: unknown } };
  if (!backend.isWebGPUBackend) return 0;
  let freed = 0;
  root.traverse((object) => {
    const geometry = (object as Mesh).isMesh ? (object as Mesh).geometry : null;
    if (!geometry) return;
    const attributes = [...Object.values(geometry.attributes), geometry.index].filter(Boolean) as BufferAttribute[];
    const onGpu = (a: BufferAttribute) => !(a as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute && a.usage === StaticDrawUsage && a.array.length > 0 && backend.get(a).buffer !== undefined;
    if (!attributes.some(onGpu)) return;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    for (const attribute of attributes) {
      if (!onGpu(attribute)) continue;
      freed += attribute.array.byteLength;
      // `count` is kept apart from the array, so draws keep their length.
      attribute.array = new (attribute.array.constructor as new (n: number) => typeof attribute.array)(0);
    }
  });
  return freed;
}
