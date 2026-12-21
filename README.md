<p align="center"><img src=".github/logo.png" alt="noctil" width="240"></p>

# noctil

Noctil groups lights by screen tile and depth, then caches soft shadows.
Use it with your existing Three.js materials and `WebGPURenderer`.

![Night street in the Bistro scene, lit by noctil](.github/bistro.webp)

<sub>The [Amazon Lumberyard Bistro](https://developer.nvidia.com/orca/amazon-lumberyard-bistro)
(CC BY 4.0) with 322 lights and 65 soft shadows.</sub>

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

Three.js r186 and r187. On r186, call `lighting.dispose()` before
`renderer.dispose()`. On r187, the renderer handles both.

## Guides

- [Lights](docs/lights.md) and [shadows](docs/shadows.md)
- [Quality presets and frame budgets](docs/quality.md)
- [Fog and indirect light](docs/effects.md) and [large scenes](docs/large-scenes.md)
- [Benchmarks](docs/benchmark.md) on iPhone 13. Android is untested.

The API is in preview. These guides track `main` and may include changes
since the last npm alpha.

## Troubleshooting

- **Missing shadows?** Check `castShadow` on the lamp and mesh, and give
  the lamp a positive `distance`.
- **Running on WebGL 2?** Noctil bins lights on the CPU. Three.js handles
  lights that cast shadows. Fog, probes and GPU light motion require WebGPU.
- **Slow frames?** Try `lighting.debug = 'lights'`. White means 64 or more
  lights per pixel. Start by shortening their range.

## Development

Use Node 24+, pnpm, rustup and the `wasm-bindgen` CLI version in `Cargo.lock`.

```sh
pnpm install
pnpm build:wasm
pnpm dev
pnpm test
pnpm test:gpu  # Chrome
```

For the city, run `pnpm --filter @noctil/playground assets`.
For Bistro, convert NVIDIA's FBX with `playground/scripts/convert-bistro.py`
and `compress-bistro.sh`. Put the Draco and Basis decoders in
`playground/public/assets`.

MIT or Apache-2.0.
