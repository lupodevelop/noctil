<p align="center"><img src=".github/logo.png" alt="noctil" width="240"></p>

# noctil

Lighting for Three.js on WebGPU: thousands of lights, cached soft shadows
and a frame budget.

It plugs into `WebGPURenderer` through `renderer.lighting`. Scenes,
materials, loaders and animations stay plain Three.js.

![Night street in the Bistro scene, lit by noctil](.github/bistro.webp)

<sub>The [Amazon Lumberyard Bistro](https://developer.nvidia.com/orca/amazon-lumberyard-bistro)
(CC BY 4.0) in the playground: 322 lights, 65 of them with soft shadows.</sub>

## Use

```sh
npm install @noctil/three@alpha three@^0.187.0
```

```ts
import { WebGPURenderer } from 'three/webgpu';
import { NoctilLighting } from '@noctil/three';

const renderer = new WebGPURenderer();
const lighting = await NoctilLighting.create();
renderer.lighting = lighting;
```

Point, spot, IES, tube and rect area lights are then lit by noctil, with
or without `castShadow`. Every other light stays with Three.js.

## What it adds

- Lights culled per screen tile and depth bin: the cost follows the lights
  a pixel sees, not the lights in the scene. Up to `maxLights` are shaded
  (1024 at `high`). [Lights](docs/lights.md) says what happens past it.
- Cached soft cube shadows in one atlas, with a per-frame scheduling budget
  and [exceptions for urgent work](docs/shadows.md#what-a-frame-renders).
- Quality levels and a resolution budget that adapt to the device.
- Experimental, from `@noctil/three/extras`: volumetric fog lit by the
  same lights, bounced light from probes, a temporal upscaler, helpers for
  large scenes.

## Docs

- [Lights](docs/lights.md): supported lights, range and cutoff, light
  fields, GPU binning, cost view.
- [Shadows](docs/shadows.md)
- [Quality and resolution](docs/quality.md)
- [Fog and indirect light](docs/effects.md)
- [Large scenes](docs/large-scenes.md): batching, bundles, memory, lost
  device.

## Requirements

Three.js r186 or r187 and a browser with WebGPU: Chrome and Edge on desktop and
Android, Safari 26, Firefox where WebGPU is enabled.

On r186, call `lighting.dispose()` before `renderer.dispose()`. On r187,
the renderer disposes the lighting automatically.

On the WebGL 2 backend (`forceWebGL`, or no WebGPU) noctil still culls and
shades the lights, on the CPU. Shadows, fog, probes and GPU-moved light
fields are off there, and lights that cast a shadow stay with Three.js.

## Status

Preview: usable, the API is not frozen yet. Measured on an iPhone 13
(Safari 27), not yet on Android.

## Develop

Needs Node 24 or later, pnpm, Rust through rustup and the `wasm-bindgen`
CLI at the version in `Cargo.lock` (the build names it when it differs).

```sh
pnpm install
pnpm build:wasm   # the Rust core, into packages/three/wasm
pnpm dev          # the playground, lights demo on the main page
pnpm test         # unit tests, `pnpm test:gpu` renders in Chrome
```

The city scene downloads its assets with `pnpm --filter @noctil/playground assets`.
The Bistro is built from NVIDIA's FBX with `playground/scripts/convert-bistro.py`
and `compress-bistro.sh`, and needs three's Draco and Basis decoders under
`playground/public/assets`.

### Lighting benchmark

Open [the benchmark](playground/benchmark.html) through the playground
at `/benchmark.html?run&inspect`. Use the HTTPS address on a phone. Keep
the tab in front. Repeat with `&reverse` to check for changes as the
device warms up. Leaving the tab interrupts the run.

Every case starts with the same seed, camera, 81 instanced boxes and
780 × 1398 drawing buffer. Point lights move at a fixed step without shadows.
Three.js runs on WebGL 2 up to 32 lights to bound shader compilation time.
Noctil uses CPU binning on both backends and also runs 160 lights at ranges
7 and 3. Missing WebGPU is marked unavailable, even if Three.js falls back.

- FPS uses elapsed time across 120 animation intervals after 60 warm-up
  intervals. The p95 is the 95th percentile of those intervals.
- Batch ms measures time per render, including GPU completion at the end of
  each batch. Five batches of 30 renders give the median. Each batch follows
  ten untimed renders and a GPU wait. This measures throughput separately
  from animation pacing. WebGL 2 waits via a pixel readback, WebGPU via its
  queue. Compare like backends when tracking regressions.

Download CSV for the summary or JSON for individual samples, settings,
browser and Three.js revision. With `&inspect` the dev server also saves
the report to `playground/inspect/<timestamp>-benchmark.jsonl`. Check for a
finished run and compare only successful rows on the same device.

Open `/benchmark.html?msaa&run&inspect` to compare Noctil with the renderer's
`antialias` setting on and off. Each backend draws the same scene twice per
workload. Repeat with `&reverse` to swap the order. The MSAA column records
the requested setting. Lowering it can leave jagged edges. The standard
benchmark continues to request antialiasing.

When comparing moving lights, rerun older WebGL 2 results from before the
[texture refresh fix](https://github.com/lupodevelop/noctil/commit/33a1ac6).
Static materials could reuse the first frame's light textures while the
application kept moving the lights.

Use `/benchmark.html?cutoff&run&inspect` to compare 160 lights of range 7
with cutoff off and both fade modes at 0.1, 0.2 and 0.25. Each backend gets its own uncut
reference first, even with `&reverse`. RGB Δ is the sum of absolute sRGB
channel differences divided by the reference channel sum, in percent.
It compares the last animation frame at the same simulation step, outside
the timed work. A single frame cannot reveal flicker or temporal artifacts.

### Mobile stability checks

Open `/bistro.html?mobile=1&inspect=900&inspectFrames=30000` on the phone
using the HTTPS network address printed by `pnpm dev`. Keep the page in
the foreground. Add `&mode=none` for a control run without the local lights.

The dev server writes one JSONL file per run in `playground/inspect/`.
Check the `ready` backend and the final `end` record. Its `reason` tells
whether the page reached the frame count (`frames`), ran out of seconds
(`timeout`, including load time), or lost the GPU device (`device-lost`).
An incomplete log is inconclusive. The counter advances once per scene
render returned to JavaScript, excluding loading and extra render passes.
It does not measure GPU completion.

## License

MIT or Apache-2.0, at your option.
