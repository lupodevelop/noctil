import type { Camera, Texture } from 'three/webgpu';
import { LightCuller } from '../../wasm/noctil_wasm.js';
import type { LightField } from '../lighting/LightField.js';
import { FLOATS_PER_LIGHT, limitReach, packLights, type PackableLight } from '../lighting/pack.js';
import { wasmMemory } from '../wasm.js';

export interface DepthBins {
  /** Lights kept: those in view of a perspective camera (every light otherwise), including lights still fading out. */
  count: number;
  /** The packed lights, sorted by nearest view depth, with position, spot axis and tube in camera space. */
  viewLights: Float32Array;
  /** World bounding sphere `[x, y, z, radius]` per sorted light, radius `f32::MAX` when unbounded. */
  spheres: Float32Array;
  /** `[min, max]` sorted-light index per depth bin, `min > max` when empty. */
  bins: Uint32Array;
  /** Input index of each sorted light. */
  order: Uint32Array;
}

/**
 * Sorts lights by view depth and bins them, in the Rust core. Lights whose
 * sphere or finite spot cone misses the perspective view are left out
 * before ranking. Other cameras keep every light.
 *
 * Lights are packed straight into WebAssembly memory and the results are
 * views on that memory, valid until a call into the core may grow it:
 * `update` and `tileMasks` here, or `ShadowSlots.update`. Copy them out
 * (`GPUQueue.writeBuffer`, `set`) before such a call.
 */
export class DepthBinner {
  private readonly culler: LightCuller;
  /** Layer of each IES profile in the lights' atlas (see `packLights`), 0 for every one when left out. */
  layerOf?: (profile: Texture) => number;

  constructor(binCount: number) {
    this.culler = new LightCuller(binCount);
  }

  /**
   * The lights of `fields` come after `lights`, in order, and take the
   * input indices that follow theirs. At most `room` lights are taken,
   * fields in order with what room the light objects leave. Of those, at
   * most `limit` stay, the most important in view (see `importance` in the
   * core). With `cutoff`, ranges end where the light falls under it
   * (`limitReach`).
   */
  update(lights: readonly PackableLight[], camera: Camera, fields: readonly LightField[] = [], room = Infinity, cutoff = 0, limit = room, edgeFade = false, fadeFrames = 0): DepthBins {
    const c = this.culler;
    const own = lights.length;
    let count = own;
    const left = Math.max(0, room - own);
    const taken = fields.map((field) => {
      const n = Math.max(0, Math.min(field.count, left - (count - own)));
      count += n;
      return n;
    });
    const lightsPtr = c.lightsPtr(count);
    const viewPtr = c.viewPtr();

    // Views are made after every call that may grow memory.
    let buffer = wasmMemory().buffer;
    const input = new Float32Array(buffer, lightsPtr, count * FLOATS_PER_LIGHT);
    packLights(lights, input, this.layerOf);
    let at = own * FLOATS_PER_LIGHT;
    fields.forEach((field, k) => {
      input.set(field.data.subarray(0, taken[k]! * FLOATS_PER_LIGHT), at);
      at += taken[k]! * FLOATS_PER_LIGHT;
    });
    limitReach(input, count, cutoff, edgeFade);
    new Float32Array(buffer, viewPtr, 16).set(camera.matrixWorldInverse.elements);
    new Float32Array(buffer, c.projPtr(), 16).set(camera.projectionMatrix.elements);

    const { near, far, isPerspectiveCamera } = camera as Camera & { near: number; far: number; isPerspectiveCamera?: boolean };
    c.setFadeFrames(fadeFrames);
    c.setLimit(Math.min(limit, room, 2 ** 32 - 1));
    c.update(near, far, isPerspectiveCamera === true);

    buffer = wasmMemory().buffer;
    count = c.lightCount();
    return {
      count,
      viewLights: new Float32Array(buffer, c.viewLightsPtr(), count * FLOATS_PER_LIGHT),
      spheres: new Float32Array(buffer, c.spheresPtr(), count * 4),
      bins: new Uint32Array(buffer, c.binsPtr(), c.binCount() * 2),
      order: new Uint32Array(buffer, c.orderPtr(), count),
    };
  }

  /**
   * Tile masks of the lights of the last `update` over a `width` × `height`
   * frame in tiles of `tile` pixels, set as `TileMasks` sets them: one bit a
   * light, `ceil(count / 32)` words a tile, tiles in row order. A view on
   * WebAssembly memory, valid until the next call.
   */
  tileMasks(width: number, height: number, tile: number): Uint32Array {
    const ptr = this.culler.tileMasks(width, height, tile);
    const words = Math.ceil(this.culler.lightCount() / 32);
    return new Uint32Array(wasmMemory().buffer, ptr, Math.ceil(width / tile) * Math.ceil(height / tile) * words);
  }

  get candidates(): number {
    return this.culler.candidateCount();
  }

  get unbounded(): number {
    return this.culler.unboundedCount();
  }

  dispose(): void {
    this.culler.free();
  }
}
