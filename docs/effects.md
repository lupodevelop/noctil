# Fog and indirect light

These helpers come from `@noctil/three/extras`. They are experimental and
may change in any minor version.

## Volumetric fog

Fog lit by the same lights, with their shadows: lamps glow through it and
their light stops where something hides it. Apply it to the scene pass
before any upscaling:

```ts
import { volumetricFog } from '@noctil/three/extras';

const scenePass = pass(scene, camera);
const fog = volumetricFog(scenePass.getTextureNode('output'), scenePass.getTextureNode('depth'), scene, camera, { density: 0.03, range: 80 });
pipeline.outputNode = renderOutput(fog);
```

`density`, `anisotropy` (forward glow), `albedo`, `ambient` and
`turbulence` are uniforms and can change at any time. With density 0, no
plumes and no `densityAt` the fog costs nothing. On noctil lighting it follows the
quality: off at `low`, half its depth slices at `medium`.

Plumes add steam or smoke rising from a point, lit like the rest:

```ts
fog.plumes.push({ position: new Vector3(0, 0, -5), radius: 0.4, height: 3, density: 2 });
```

Up to `MAX_PLUMES` are drawn, as sharp as the fog's grid (one cell per
light tile): soft from a few metres away, blurred up close.

For a medium the app keeps itself, such as smoke simulated on a grid,
`densityAt` gives the extinction at a world point from the fog's own there,
and `albedoAt` an albedo that changes from place to place: dark smoke and
white steam in one fog. Both are TSL functions of the world position, given
when the fog is made. They run in a compute pass, so sample textures at
`.level(0)`:

```ts
const at = (p) => texture(smokeMap, p.xz.div(size).add(0.5)).level(0);
const fog = volumetricFog(color, depth, scene, camera, {
  densityAt: (p, own) => own.add(at(p).r),
  albedoAt: (p) => mix(vec3(0.9), vec3(0.3, 0.25, 0.2), at(p).g),
});
```

## Bounced light

A grid of probes over a box, refreshed a few cube faces per frame. Set it
once the scene has loaded:

```ts
import { IrradianceProbes } from '@noctil/three/extras';

lighting.probes = new IrradianceProbes({ box: new Box3().setFromObject(level), counts: [16, 4, 16] });
```

Baked light maps (`material.lightMap`) work as in Three.js and add to
noctil's lights.
