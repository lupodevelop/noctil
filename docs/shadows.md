# Shadows

Point and spot lights with `castShadow` get cached cube shadows. A light
needs a range (`distance` above 0) to be shadowed by noctil. Without one,
Three.js shadows it.

Still casters render once, and moving ones are drawn over the cache. Each
light's slot in the atlas follows its size on screen. When a slot changes
size, the old shadow is scaled into the new one while the scheduler
refreshes its faces. A slot can stay at the larger size until the requested
size drops 12.5% below the resize threshold. This avoids repeated resizes
when the camera moves near the threshold. Atlas pressure can shrink it
sooner.

A spotlight whose beam lies outside a camera plane requests no atlas
space and skips shadow updates. An existing slot can stay cached until
another light needs it. IES profiles can light in any direction, so they
use the full range sphere.

## What a frame renders

`facesPerFrame` limits queued cube-face renders for new, moved or resized
lights. Urgent work can exceed it to refresh visible cached shadows or
keep all faces of a moving light consistent:

- A still caster that appears, goes or starts moving: every light in view
  whose cached faces it crosses renders those faces in the same frame. A
  caster near several lights costs faces for each of them.
- A light that was ready and gets a new slot renders all its faces at once.
- A light that moved renders all its faces from one place: when they are
  more than the budget left, one such light a frame renders them anyway.
- `userData.shadowUpdate = 'always'` renders the light's faces every frame.
- A resized slot is copied into the new one: one copy pass per face, six
  per light, apart from the renders.

Moving casters are drawn over the cache within `movingFacesPerFrame`.
Each cube face remembers its own last draw. It updates when its moving
casters change, rotate, change scale or travel more than a shadow texel
relative to the light. Small translations accumulate from that last draw.
When the last moving caster leaves a face, the cached still shadow is
restored without rendering the face again. Noctil saves a copy of the
still face on the first moving draw and frees it on restore or eviction.
Resizing a slot uses only the still shadows, so moving casters leave no
trace in the resized cache.

## Fading shadows

Set `shadows: { fadeFrames: 4 }` to blend a new shadow in over four
lighting updates once all its faces are ready. When visible lights compete
for the last minimum-size slot, its current shadow fades out before the
slot changes hands. The incoming light can wait up to three extra updates
in this example. If priorities reverse, the fade reverses from its current
strength. Removing a light takes effect immediately.

Values from 2 to 255 enable fading. The default 0 and 1 switch immediately.
The fade uses the existing atlas and shadow records.

## Per light

```ts
lamp.userData.shadowNear = 0.6; // ignore the lamp's own fixture
lamp.userData.sourceRadius = 0.2; // soft shadows from a 20 cm emitter
lantern.userData.shadowDrift = 0.1; // a swaying light keeps its cached shadow within 10 cm
```

`LightShadowSettings` types these fields.

A simpler stand-in for a heavy caster goes on `SHADOW_LAYER`, which only the
shadows draw: `standIn.layers.set(SHADOW_LAYER)` with `castShadow`, and
`castShadow` off on the mesh it stands in for.

## Options

```ts
NoctilLighting.create({ shadows: { facesPerFrame: 12, temporal: true } });
```

`ShadowOptions` types them. Each one left out comes from the quality level.

- `shadows: false` leaves shadowed lights to Three.js.
- `temporal: true` turns the soft shadows' sample pattern each frame, for a
  temporal upscaler to smooth.

## Limits

- Rect area lights cast no shadow.
- The shadows follow one scene: when a renderer draws several each frame,
  give shadow-casting lights to one of them only.
- On the WebGL 2 backend lights that cast a shadow stay with Three.js.

## Texture memory

`lighting.shadowUsage()?.r16fBytes` estimates the bytes in the R16F atlas,
backups of covered faces, scratch targets and retained resize copies.
Divide by `1024 ** 2` for MiB. This counts texture dimensions even before
allocation and excludes depth buffers, padding and driver overhead.
It works independently of `lighting.diagnostics`.

Resize copies store the six faces in a three-by-two grid. Every 60 shadow
updates, noctil releases scratch targets and resize copies that have been
idle for at least 120 updates. Cached shadows remain in the atlas.
