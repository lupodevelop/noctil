<p align="center"><img src="https://raw.githubusercontent.com/lupodevelop/noctil/main/.github/logo.png" alt="noctil" width="200"></p>

# @noctil/three

Noctil groups lights by screen tile and depth, then caches soft shadows.
Use it with your existing Three.js materials and `WebGPURenderer`.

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

Three.js r186 and r187. On r186, call `lighting.dispose()` before
`renderer.dispose()`. On r187, the renderer handles both.

Noctil handles point, spot, IES, tube and rect area lights.
On WebGL 2, Three.js handles lights that cast shadows.

[Guides and benchmarks](https://github.com/lupodevelop/noctil#guides) · Preview API

MIT or Apache-2.0.
