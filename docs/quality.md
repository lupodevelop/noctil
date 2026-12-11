# Quality and resolution

## Levels

`quality` sets the defaults for whatever the options leave out:

| | `low` | `medium` | `high` (default) |
|---|---|---|---|
| `maxLights` | 256 | 512 | 1024 |
| shadow atlas | 2048² (16 MB) | 4096² (64 MB) | 4096² (64 MB) |
| largest shadow slot | 512 | 512 | 1024 |
| shadow faces per frame | 4 | 8 | 12 |
| moving-caster faces per frame | 8 | 16 | 24 |

`quality: 'auto'` picks once, at creation: `low` on phones and tablets,
`medium` on desktops with four cores or 4 GB of memory at most, `high`
otherwise. `lighting.options.quality` tells which.

While running, the level can only go down from the one built.
`lighting.quality = 'low'` shades fewer lights, the most important in
view, and renders fewer and smaller shadow faces.

## Frame budget

`ResolutionBudget` picks a render scale each frame to hold a frame time,
from the interval between frames (no GPU timestamps). Once the scale is at
its lowest it lowers the quality, and brings it back first when there is
room again:

```ts
const budget = new ResolutionBudget({ targetMs: 16.6, minScale: 0.5 });
// Each frame, with the time of the last one:
const scale = budget.update(frameMs);
lighting.adapt(budget);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2) * scale);
```

## Temporal upscaling

Render below the output size and rebuild the detail over frames. The
upscaler is experimental, from `@noctil/three/extras`:

```ts
import { RenderPipeline } from 'three/webgpu';
import { renderOutput } from 'three/tsl';
import { scenePasses, temporalUpscale } from '@noctil/three/extras';

const passes = scenePasses(scene, camera);
passes.setResolutionScale(0.6);
const upscaler = temporalUpscale(passes.scenePass.getTextureNode('output'), passes.depth, camera);
passes.prePass.contextNode = upscaler.textureContext(passes.prePass.contextNode);
passes.scenePass.contextNode = upscaler.textureContext(passes.scenePass.contextNode);

const pipeline = new RenderPipeline(renderer);
pipeline.outputColorTransform = false;
pipeline.outputNode = renderOutput(upscaler.getTextureNode());
```
