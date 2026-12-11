import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadWasm, wasmMemory } from './wasm.js';

describe('loadWasm', () => {
  it('fails clearly before loading, then exposes the module memory', async () => {
    expect(() => wasmMemory()).toThrow(/loadWasm/);
    await loadWasm(readFileSync(new URL('../wasm/noctil_wasm_bg.wasm', import.meta.url)));
    expect(wasmMemory()).toBeInstanceOf(WebAssembly.Memory);
  });

  it('loads only once', async () => {
    const before = wasmMemory();
    await loadWasm(readFileSync(new URL('../wasm/noctil_wasm_bg.wasm', import.meta.url)));
    expect(wasmMemory()).toBe(before);
  });
});
