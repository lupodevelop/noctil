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
`turbulence` are uniforms and can change at any time. With density 0 and
no plumes the fog costs nothing. On noctil lighting it follows the
quality: off at `low`, half its depth slices at `medium`.

Plumes add steam or smoke rising from a point, lit like the rest:

```ts
fog.plumes.push({ position: new Vector3(0, 0, -5), radius: 0.4, height: 3, density: 2 });
```

Up to `MAX_PLUMES` are drawn, as sharp as the fog's grid (one cell per
light tile): soft from a few metres away, blurred up close.

## Bounced light

A grid of probes over a box, refreshed a few cube faces per frame. Set it
once the scene has loaded:

```ts
import { IrradianceProbes } from '@noctil/three/extras';

lighting.probes = new IrradianceProbes({ box: new Box3().setFromObject(level), counts: [16, 4, 16] });
```

Baked light maps (`material.lightMap`) work as in Three.js and add to
noctil's lights.
