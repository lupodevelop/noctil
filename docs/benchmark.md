# Benchmarks

## Lighting benchmark

Run `pnpm dev` and open `/benchmark.html?run&inspect`. Use HTTPS on a
phone. Keep the tab visible. Repeat with `&reverse` to check for drift.

| Append | Compare |
|---|---|
| Nothing | Three.js on WebGL 2 and Noctil on both backends |
| `&msaa` | Noctil with and without MSAA on both backends |
| `&webgpu` | Both engines on WebGPU with and without MSAA |
| `&cutoff` | 160 lights, range 7, both fades at 0.1, 0.2 and 0.25 |

Each run uses 81 instanced boxes, 780 × 1398 pixels and the same seeded
point light motion. Shadows are off. The zero-light case still includes a hemisphere light.
Three.js stops at 32 to limit shader compilation on phones.
Noctil uses CPU binning up to 160 lights.

- **FPS and p95** use 120 frame intervals after 60 warm-ups.
- **Batch ms** is the median time per render across five batches of 30.
  Each batch follows ten warm-ups. Both phases wait for GPU completion
  via queue (WebGPU) or pixel readback (WebGL 2).
- **RGB Δ** divides total absolute sRGB error by the reference channel
  sum, as a percentage. Each backend starts with cutoff disabled. Only the
  final frame is compared, outside timing.

Compare successful rows on the same device and backend. Download CSV
for summaries or JSON for samples. `&inspect` saves logs in `playground/inspect/`.
Rerun WebGL 2 results predating the [texture refresh fix](https://github.com/lupodevelop/noctil/commit/33a1ac6).

## WebGPU control on iPhone 13

Safari 27.2, Three.js r187. Batch ms, forward / reverse.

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

At 160 lights, reducing range from 7 to 3 cut MSAA overhead from
about 16 ms to 2.8 ms. It also changed the image.

## Mobile stability checks

Open `/bistro.html?mobile=1&inspect=900&inspectFrames=30000`.
Add `&mode=none` to disable local lights.

Check the JSONL `ready` backend and `end` reason. `frames` counts renders
returned to JavaScript. `timeout` includes loading. `device-lost` indicates
GPU device loss. A missing `end` is inconclusive.

## CPU benchmarks

Run `pnpm --filter @noctil/three bench` for depth binning and shadow slots.
