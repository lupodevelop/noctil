import init, { initSync } from '../wasm/noctil_wasm.js';

let memory: WebAssembly.Memory | undefined;

/**
 * Loads the noctil WebAssembly module once. Later calls do nothing.
 * `NoctilLighting.create` calls it with no source, which fetches the file
 * next to this module. Call it first with a source to load the module from
 * elsewhere, such as a CDN.
 */
export async function loadWasm(source?: RequestInfo | URL | BufferSource | WebAssembly.Module): Promise<void> {
  memory ??= (await init({ module_or_path: source })).memory;
}

/** Synchronous variant, for environments that already hold the bytes (tests, workers). */
export function loadWasmSync(bytes: BufferSource | WebAssembly.Module): void {
  memory ??= initSync({ module: bytes }).memory;
}

/** The module's linear memory. Its buffer changes when the memory grows. */
export function wasmMemory(): WebAssembly.Memory {
  if (!memory) throw new Error('noctil: call loadWasm() before using the culling core');
  return memory;
}
