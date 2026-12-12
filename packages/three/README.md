<p align="center"><img src="https://raw.githubusercontent.com/lupodevelop/noctil/main/.github/logo.png" alt="noctil" width="200"></p>

# @noctil/three

Lighting for Three.js on WebGPU: thousands of lights, cached soft shadows
and a frame budget. Preview: the API is not frozen yet.

![Night street in the Bistro scene, lit by noctil](https://raw.githubusercontent.com/lupodevelop/noctil/main/.github/bistro.webp)

<sub>The [Amazon Lumberyard Bistro](https://developer.nvidia.com/orca/amazon-lumberyard-bistro) (CC BY 4.0), 322 lights.</sub>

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
or without `castShadow`. Every other light stays with Three.js. Up to
`maxLights` lights are shaded (1024 at the default `high` quality).

Needs Three.js r186 or r187. Without WebGPU, on the WebGL 2 backend, lights are
still culled and shaded, while shadows, fog and probes are off.

On r186, call `lighting.dispose()` before `renderer.dispose()`. On r187,
the renderer disposes the lighting automatically.

MIT or Apache-2.0, at your option.
