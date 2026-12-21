# Shadows

On WebGPU, set `castShadow` on the point or spot light and its casters.
Give the light a positive `distance`. Keep shadow lights in one scene
per renderer. WebGL 2, unlimited range or `shadows: false` leave them
to Three.js.

## What a frame renders

```ts
const lighting = await NoctilLighting.create({
  shadows: { facesPerFrame: 6, movingFacesPerFrame: 8, fadeFrames: 4 },
});
```

`facesPerFrame` budgets new, moved and resized shadows. A cube costs six
faces. Offscreen spot beams skip updates. IES lights use the full sphere.

Visible cache repairs, replacement slots and lights with
`userData.shadowUpdate = 'always'` can exceed the budget.
One moving light per frame can also finish its cube over budget.

`movingFacesPerFrame` covers moving casters drawn over cached shadows.
A face updates when casters change, rotate, scale or move more than one
texel since its last draw. When the last caster leaves, Noctil restores
the still shadow.

## Fades

`fadeFrames` counts lighting updates. Use 0 (default) or 1 to switch
immediately, 2–255 to blend once all faces are ready.
At 4, a competing light can wait three extra updates for the last slot.
Priority changes can reverse a fade. Removing a light is immediate.

## Per light

```ts
lamp.userData.shadowNear = 0.6;  // skip the fixture
lamp.userData.sourceRadius = 0.2; // soften edges
lamp.userData.shadowDrift = 0.1; // tolerate a slight sway
```

For a cheaper caster, use `standIn.layers.set(SHADOW_LAYER)` and enable
`castShadow` only on the stand-in. With temporal upscaling, set
`shadows.temporal` at creation to vary samples each frame.

## Texture memory

Slots follow screen size. A 12.5% margin delays shrinking unless space
runs out. Resizing copies six still faces before refreshing them.

`lighting.shadowUsage()?.r16fBytes` estimates atlas, backup, scratch and
resize textures, excluding depth and driver overhead. Divide by `2 ** 20`
for MiB. Every 60 updates, Noctil frees scratch and resize textures idle
for 120 updates. Diagnostics can stay off.
