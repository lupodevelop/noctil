import { ShadowSlots as Core } from '../../wasm/noctil_wasm.js';
import { wasmMemory } from '../wasm.js';

export interface SlotRequest {
  /** Stable per light across frames. */
  id: number;
  /** Wanted size in texels, rounded up to a power of two. */
  size: number;
  /** Higher is served first. */
  priority: number;
}

export interface Slot {
  id: number;
  x: number;
  y: number;
  /** 0 when the light gets no slot. */
  size: number;
  /** New this frame: the shadow must be rendered. */
  fresh: boolean;
}

/** Shadow atlas slots handed out by the Rust core (see `ShadowAtlas`). */
export class ShadowSlots {
  private readonly core: Core;

  constructor(size: number, minSlot: number) {
    this.core = new Core(size, minSlot);
  }

  private write(requests: readonly SlotRequest[], count: number): void {
    const ptr = this.core.requestsPtr(count);
    const buffer = wasmMemory().buffer;
    const ints = new Uint32Array(buffer, ptr, count * 3);
    const floats = new Float32Array(buffer, ptr, count * 3);
    for (let i = 0; i < count; i++) {
      const r = requests[i]!;
      ints[i * 3] = r.id;
      ints[i * 3 + 1] = r.size;
      floats[i * 3 + 2] = r.priority;
    }
  }

  /** Sizes before placement. The view is valid until the next call into WASM. */
  targetSizes(requests: readonly SlotRequest[], count: number): Uint32Array {
    this.write(requests, count);
    const ptr = this.core.targetSizes();
    return new Uint32Array(wasmMemory().buffer, ptr, count);
  }

  /** Slots for the first `count` requests, in their order. */
  update(requests: readonly SlotRequest[], count = requests.length): Slot[] {
    this.write(requests, count);
    this.core.update();
    const out = new Uint32Array(wasmMemory().buffer, this.core.slotsPtr(), count * 5);
    return Array.from({ length: count }, (_, i) => ({
      id: out[i * 5]!,
      x: out[i * 5 + 1]!,
      y: out[i * 5 + 2]!,
      size: out[i * 5 + 3]!,
      fresh: out[i * 5 + 4] === 1,
    }));
  }

  /** Whether light `id` still has its slot, requested or cached. */
  holds(id: number): boolean {
    return this.core.holds(id);
  }

  dispose(): void {
    this.core.free();
  }
}
