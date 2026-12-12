# Large scenes

These helpers come from `@noctil/three/extras`. They are experimental and
may change in any minor version.

## Fewer draws

`batchStatic(level)` merges meshes per cell. `bundleStatic(level)` records
the still ones in a WebGPU render bundle, so Three.js no longer walks them
one by one each frame.

A bundle keeps the textures it was recorded with: when a texture its
materials sample is resized (an ambient occlusion pass that follows the
render scale), set `bundle.needsUpdate = true`.

`batchStatic(level, { shadowCellSize: 8, shadowSimplify: 0.05 })` also
gives each shadow cell a copy with its vertices merged within 5 cm cubes,
which lights use where it differs by less than a texel of their shadow.

## Less memory

Three.js keeps every vertex array in memory after uploading it.
`freeUploadedGeometry(renderer, level)`, called once the scene has been
drawn, frees those the GPU holds. The geometry can no longer be raycast or
edited.

## Lost device

On iPhone 13 we observed Safari's GPU process reach its memory limit
while rendering Bistro. The [texture view test](iphone-texture-views.md)
reproduces memory growth in a small WebGPU page.

The GPU can drop a device (driver reset, a tab long in the background), and
Three.js stops rendering. On r186 call `lighting.dispose()` before disposing
the renderer. On r187 the renderer calls it automatically. Give the new
renderer the same lighting to render the shadows again.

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

Geometry freed with `freeUploadedGeometry` cannot be uploaded again: after
a lost device, load the scene again.
