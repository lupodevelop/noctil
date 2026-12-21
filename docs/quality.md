# Quality and resolution

## Levels

Explicit options override these defaults.

| | `low` | `medium` | `high` (default) |
|---|---|---|---|
| `maxLights` | 256 | 512 | 1024 |
| shadow atlas | 2048² (8 MiB) | 4096² (32 MiB) | 4096² (32 MiB) |
| largest shadow slot | 512 | 512 | 1024 |
| shadow faces per frame | 4 | 8 | 12 |
| moving-caster faces per frame | 8 | 16 | 24 |

Atlas sizes exclude temporary textures and backups. `auto` picks once.
Phones and tablets get `low`. Desktops with at most four cores or 4 GB
of RAM get `medium`. Others get `high`. The initial level caps `lighting.quality`.

## Starting points

| Scene | Try first |
|---|---|
| Phone | `quality: 'low'` and short light ranges |
| Interior | `shadows: { facesPerFrame: 6 }` for one cube per frame |
| Night street | `cutoff: 0.05` with `cutoffFade: 'edge'` |
| 10,000 lamps | [LightField](lights.md#light-fields) and `maxLights: 10_000` |

## Frame budget

Create one budget after `NoctilLighting.create()`. Pass the last frame
interval in milliseconds once per displayed frame. Call `budget.dispose()`
when done.

`ResolutionBudget` lowers resolution first, then quality.

```ts
import { ResolutionBudget } from '@noctil/three';

const budget = new ResolutionBudget({ targetMs: 16.6, minScale: 0.5 });

// Before rendering each frame
const scale = budget.update(frameMs);
lighting.adapt(budget);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2) * scale);
```

## Fixed resolution

`LightBudget` keeps the most important visible lights in tiled mode.
Set `maxLights` to the expected count.

```ts
import { LightBudget } from '@noctil/three';

const budget = new LightBudget({
  targetMs: 1000 / 60,
  minLights: 80,
  maxLights: 160,
  fadeFrames: 6,
});
lighting.lightBudget = budget;

// Before rendering each frame
budget.update(frameMs);
```

Quality also caps `lighting.lightLimit`. Fading lights can briefly exceed
it. Use 0 (default) or 1 for immediate changes, 2–255 for fades.
Keep input order stable. Changing the count or duration resets the fade.

Set `lighting.lightBudget = null` to detach it. Frame times include
work outside lighting, so check other costs if you hit `minLights`.

## Temporal upscaling

This experimental pass reconstructs detail across frames.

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
