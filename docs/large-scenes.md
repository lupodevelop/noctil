# Large scenes

Experimental helpers from `@noctil/three/extras`.

- `batchStatic(level)` merges meshes by cell. Add
  `{ shadowCellSize: 8, shadowSimplify: 0.05 }` for simpler shadow meshes
  where the difference stays below one shadow texel.
- `bundleStatic(level)` records static draws in a WebGPU bundle.
  Set `bundle.needsUpdate = true` after resizing a sampled texture.
- `freeUploadedGeometry(renderer, level)` frees CPU arrays after the first
  draw. This disables raycasting and editing. Reload freed geometry after
  device loss.

## Lost device

Recreate the renderer and passes. See the [iPhone memory test](iphone-texture-views.md).

```ts
renderer.onDeviceLost = async () => {
  lighting.dispose(); // safe on both revisions
  await renderer.dispose();
  renderer = new WebGPURenderer({ canvas });
  renderer.lighting = lighting;
  await renderer.init();
  // Build the render pipeline and passes again on the new renderer.
};
```
