import { StorageInstancedBufferAttribute, type Color } from 'three/webgpu';
import type { TslNode } from './tsl.js';
import { FLOATS_PER_LIGHT } from './pack.js';

export interface FieldLight {
  position: readonly [number, number, number];
  /** Default white. */
  color?: Color;
  /** Default 1. */
  intensity?: number;
  /** Range, as `PointLight.distance`. 0, the default, is unbounded. */
  distance?: number;
  /** Default 2, physically correct. */
  decay?: number;
}

/**
 * Many point lights in one typed array, without a `PointLight` each: three.js
 * spends time on every light object each frame (its matrices above all),
 * which dominates with thousands of them. Lights here are packed already, as
 * `packLights` packs them, and noctil copies them as they are. They cast no
 * shadows. Add the field to `NoctilLighting.fields`.
 */
export class LightField {
  readonly capacity: number;
  /** The packed lights, `FLOATS_PER_LIGHT` floats a light. Write into it directly for speed. */
  readonly data: Float32Array;
  /**
   * Moves the lights on the GPU, every frame, with lighting `binning: 'gpu'`:
   * given a light's index and the position set for it (TSL nodes), returns
   * where it is now. Use the TSL `time` for motion. The CPU then never
   * touches or uploads these lights again until they are set anew, and the
   * lighting's `cutoff` does not shorten their range. With CPU binning, and
   * on the WebGL 2 backend, the lights stay where they were set.
   */
  motion: ((index: TslNode, position: TslNode) => TslNode) | null = null;
  /** Bumped by every change to the lights, so their copy on the GPU is renewed. */
  version = 0;
  private used = 0;
  private buffer: StorageInstancedBufferAttribute | null = null;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.data = new Float32Array(capacity * FLOATS_PER_LIGHT);
  }

  /** The lights as a GPU buffer, for lights moved on the GPU. */
  get attribute(): StorageInstancedBufferAttribute {
    this.buffer ??= new StorageInstancedBufferAttribute(this.data, 4);
    return this.buffer;
  }

  /** Lights in use: the first `count` of the array. */
  get count(): number {
    return this.used;
  }

  set count(count: number) {
    // Stryker disable next-line StringLiteral: message text only
    if (count < 0 || count > this.capacity) throw new RangeError(`LightField: count ${count} outside 0..${this.capacity}`);
    this.used = count;
  }

  set(index: number, { position, color, intensity = 1, distance = 0, decay = 2 }: FieldLight): void {
    // Stryker disable next-line StringLiteral: message text only
    if (index < 0 || index >= this.capacity) throw new RangeError(`LightField: index ${index} outside a field of ${this.capacity}`);
    const d = this.data;
    const o = index * FLOATS_PER_LIGHT;
    d[o] = position[0];
    d[o + 1] = position[1];
    d[o + 2] = position[2];
    d[o + 3] = distance;
    d[o + 4] = (color?.r ?? 1) * intensity;
    d[o + 5] = (color?.g ?? 1) * intensity;
    d[o + 6] = (color?.b ?? 1) * intensity;
    d[o + 7] = decay;
    // No spot cone, no tube.
    d.fill(0, o + 8, o + FLOATS_PER_LIGHT);
    d[o + 11] = -1;
    this.used = Math.max(this.used, index + 1);
    this.version++;
  }

  setPosition(index: number, x: number, y: number, z: number): void {
    const o = index * FLOATS_PER_LIGHT;
    this.data[o] = x;
    this.data[o + 1] = y;
    this.data[o + 2] = z;
    this.version++;
  }
}
