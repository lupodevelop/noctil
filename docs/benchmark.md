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
