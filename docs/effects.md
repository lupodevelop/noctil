# Fog and indirect light

Experimental WebGPU helpers from `@noctil/three/extras`.

## Volumetric fog

Apply fog before upscaling. Low quality disables it. Medium halves
the depth slices.

```ts
import { pass, renderOutput } from 'three/tsl';
import { volumetricFog } from '@noctil/three/extras';

const view = pass(scene, camera);
const fog = volumetricFog(
  view.getTextureNode('output'), view.getTextureNode('depth'),
  scene, camera, { density: 0.03, range: 80 },
);
pipeline.outputNode = renderOutput(fog);
```

Adjust `density`, `anisotropy`, `albedo`, `ambient` and `turbulence` at runtime.
Zero density skips fog unless you add plumes or supply `densityAt`.

```ts
import { Vector3 } from 'three/webgpu';

fog.plumes.push({ position: new Vector3(0, 0, -5), radius: 0.4, height: 3, density: 2 });
```

The grid draws up to `MAX_PLUMES`. For simulated smoke, pass TSL functions
`densityAt(position, own)` and `albedoAt(position)` in world space.
Sample textures with `.level(0)` in the compute pass.

## Bounced light

After loading the level, place probes inside its bounds.

```ts
import { Box3 } from 'three/webgpu';
import { IrradianceProbes } from '@noctil/three/extras';

lighting.probes = new IrradianceProbes({
  box: new Box3().setFromObject(level),
  counts: [16, 4, 16],
});
```

Baked `material.lightMap` still adds to the lighting.
