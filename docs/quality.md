# Quality and resolution

## Levels

`quality` sets the defaults for whatever the options leave out:

| | `low` | `medium` | `high` (default) |
|---|---|---|---|
| `maxLights` | 256 | 512 | 1024 |
| shadow atlas | 2048² (8 MiB) | 4096² (32 MiB) | 4096² (32 MiB) |
| largest shadow slot | 512 | 512 | 1024 |
| shadow faces per frame | 4 | 8 | 12 |
| moving-caster faces per frame | 8 | 16 | 24 |

The atlas figures cover the R16F texture alone. While moving casters
cover a face, its still shadow takes another `2 × floor(slotSize / 3)²`
bytes. A 512 slot needs about 56 KiB per covered face. Scratch targets
and temporary copies used to resize slots are separate.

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

## Light budget at fixed resolution

With tiled lighting, `LightBudget` adjusts how many local lights Noctil
shades. It leaves render scale, quality level and shadow settings alone.
Use the expected light count for the ceiling so reductions take effect
even when the scene has fewer lights than the quality preset allows.

```ts
import { LightBudget, NoctilLighting } from '@noctil/three';

const lighting = await NoctilLighting.create({ maxLights: 160 });
renderer.lighting = lighting;
const budget = new LightBudget({
  targetMs: 1000 / 60,
  minLights: 80,
  maxLights: 160,
  fadeFrames: 6,
});
lighting.lightBudget = budget;

// Once per displayed frame, before rendering
budget.update(frameMs);
```

The limit starts at the ceiling. Sustained overruns lower it in up to
eight steps. Each change takes up to twelve frames. After a run of calm
frames, the controller tries a higher limit again. The binner keeps the
most important lights in view. With a perspective camera, a finite
spotlight whose beam misses the screen can be skipped before ranking,
even when its bounding sphere overlaps the view. IES lights keep their
full spherical reach.
The target count, `lighting.lightLimit`, also respects the active quality
level. Lights handled by Three.js are outside this budget.

By default, each light switches on or off immediately. Set `fadeFrames`
to an integer from 2 to 255 to blend changes of selection over that many
lighting updates. Six updates take about 100 ms at 60 FPS with one render
per frame. Outgoing lights still cost shading time until they go dark,
so the number shaded can briefly exceed `lightLimit`. Leave the option
at 0 for a strict limit. A value of 1 also switches immediately.

Fades track input indices. Keep light and field ordering stable. The
first update, a change in input count or a change of fade duration
applies the new selection immediately. Removing a light from the scene
or detaching the budget also takes effect immediately.

Use `1000 / 30` or `1000 / 120` for other targets. Choose a rate the
display and browser can deliver. Frame intervals include unrelated work,
so reaching the minimum light count cannot guarantee the target rate.

Set `lighting.lightBudget = null` to restore the quality level's limit.
Call `budget.dispose()` when done. Create the budget after WASM loads
(`NoctilLighting.create()` loads it).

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
