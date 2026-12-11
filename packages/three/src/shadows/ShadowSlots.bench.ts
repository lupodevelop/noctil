import { readFileSync } from 'node:fs';
import { Bench } from 'tinybench';
import { it } from 'vitest';
import { loadWasmSync } from '../wasm.js';
import { ShadowSlots, type SlotRequest } from './ShadowSlots.js';

loadWasmSync(readFileSync(new URL('../../wasm/noctil_wasm_bg.wasm', import.meta.url)));

// The atlas of the high level, lights asking for slots of varied sizes and
// priorities, which drift a little from frame to frame as a camera moves.
function frames(count: number): SlotRequest[][] {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const base = Array.from({ length: count }, (_, id) => ({ id, size: 64 << Math.floor(random() * 5), priority: random() }));
  return Array.from({ length: 16 }, () => base.map((r) => ({ ...r, priority: r.priority * (0.9 + random() * 0.2) })));
}

it('reports the per-frame CPU cost of the shadow atlas, and of crossing into WebAssembly', async () => {
  const bench = new Bench({ time: 500 });
  for (const count of [16, 64, 256, 1024]) {
    const all = frames(count);
    const slots = new ShadowSlots(4096, 64);
    let k = 0;
    bench.add(`${count} lights: update (JS + WASM)`, () => {
      slots.update(all[k++ % all.length]!);
    });
    // The allocation alone, on requests already in WebAssembly memory.
    const core = (slots as unknown as { core: { update(): void } }).core;
    bench.add(`${count} lights: allocation only (WASM)`, () => core.update());
  }
  await bench.run();
  const rows = bench.tasks.map((t) => ({ task: t.name, 'µs': ((t.result as { latency: { mean: number } }).latency.mean * 1000).toFixed(1) }));
  console.table(rows);
}, 60_000);
