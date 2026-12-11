import { readFileSync } from 'node:fs';
import { Bench } from 'tinybench';
import { it } from 'vitest';
import { PerspectiveCamera, PointLight } from 'three/webgpu';
import { FLOATS_PER_LIGHT, packLights } from '../lighting/pack.js';
import { loadWasmSync } from '../wasm.js';
import { DepthBinner } from './DepthBinner.js';

loadWasmSync(readFileSync(new URL('../../wasm/noctil_wasm_bg.wasm', import.meta.url)));

const camera = new PerspectiveCamera(55, 1, 0.1, 200);
camera.position.set(0, 18, 30);
camera.lookAt(0, 0, 0);
camera.updateMatrixWorld();

// Lights spread on a 54 m square.
function scene(count: number) {
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  return Array.from({ length: count }, () => {
    const light = new PointLight(0xffffff, 6, 7, 2);
    light.position.set((random() - 0.5) * 54, 0.4 + random() * 2, (random() - 0.5) * 54);
    light.updateMatrixWorld();
    return light;
  });
}

it('reports the per-frame CPU cost of depth binning', async () => {
  const bench = new Bench({ time: 500 });
  for (const count of [1024, 4096, 16384, 65536]) {
    const lights = scene(count);
    const binner = new DepthBinner(1024);
    const packed = new Float32Array(count * FLOATS_PER_LIGHT);
    bench.add(`${count} lights: pack only (JS)`, () => packLights(lights, packed));
    bench.add(`${count} lights: pack + sort + bin (JS + WASM)`, () => {
      binner.update(lights, camera);
    });
  }
  await bench.run();
  const rows = bench.tasks.map((t) => {
    const r = t.result as { latency?: { p50?: number; p99?: number } } | undefined;
    return `${t.name.padEnd(46)} p50 ${r?.latency?.p50?.toFixed(3)} ms  p99 ${r?.latency?.p99?.toFixed(3)} ms`;
  });
  process.stdout.write(`\n${rows.join('\n')}\n`);
}, 60_000);
