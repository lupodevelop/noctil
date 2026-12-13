# Benchmarks

Run from the playground started with `pnpm dev`.

## Lighting benchmark

Open [the benchmark](../playground/benchmark.html) through the playground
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

Open `/benchmark.html?webgpu&run&inspect` to compare Three.js and Noctil
on WebGPU with antialiasing on and off. Repeat with `&reverse`. At 0, 8
and 32 point lights, subtract the off time from the on time within each
engine using Batch ms. The zero-light pair includes the hemisphere light
and geometry. It estimates the baseline cost of MSAA in this scene.
At 160 lights only Noctil runs. Compare ranges 7 and 3 to see how the
cost changes with light coverage. These are whole-frame measurements,
so they cannot identify a particular shader instruction or driver cost.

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

## WebGPU control on iPhone 13

Safari 27.2, Three.js r187, 780 × 1398. Each cell gives Batch ms in
forward / reverse order for the same workload.

| Engine | Lights | Range | MSAA off | MSAA on |
| --- | ---: | ---: | ---: | ---: |
| Three.js | 0 | 7 | 0.63 / 0.60 | 0.70 / 1.17 |
| Noctil | 0 | 7 | 0.70 / 0.73 | 1.07 / 1.10 |
| Three.js | 8 | 7 | 1.43 / 1.43 | 1.50 / 1.47 |
| Noctil | 8 | 7 | 1.03 / 0.97 | 1.97 / 1.93 |
| Three.js | 32 | 7 | 45.77 / 44.93 | 47.20 / 47.57 |
| Noctil | 32 | 7 | 1.63 / 1.70 | 5.07 / 5.03 |
| Noctil | 160 | 7 | 5.70 / 5.70 | 21.23 / 21.63 |
| Noctil | 160 | 3 | 1.50 / 1.53 | 4.33 / 4.33 |

On this phone, the extra time with MSAA grew with light coverage.
At 160 lights, shrinking the range from 7 to 3 reduced the difference
from about 16 ms to 2.8 ms. Changing range also changes the image.

## Mobile stability checks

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
