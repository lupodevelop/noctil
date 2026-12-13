import { type Renderer, DataTexture, FloatType, NearestFilter, RGBAFormat, RedIntegerFormat, UnsignedIntType } from 'three/webgpu';
import { int, ivec2, texture, textureLoad } from 'three/tsl';
import type { TslNode } from './tsl.js';

/** Texels in a row: within every WebGL 2 and WebGPU device's smallest limit. */
export const TEXELS_PER_ROW = 1024;

/**
 * An array of vec4 (or of uint, from `uints`) kept in a texture, row after
 * row, that shaders read as they read a storage buffer. The WebGL 2 backend
 * has no storage buffers in fragment shaders: Three.js turns them into
 * vertex attributes there.
 */
export class TexelArray<T extends Float32Array | Uint32Array = Float32Array> {
  readonly texture: DataTexture;
  readonly data: T;

  /** `count` uints, one a texel. */
  static uints(count: number): TexelArray<Uint32Array> {
    return new TexelArray(count, true);
  }

  constructor(count: number, uints = false) {
    const width = Math.min(Math.max(count, 1), TEXELS_PER_ROW);
    const height = Math.ceil(Math.max(count, 1) / width);
    this.data = (uints ? new Uint32Array(width * height) : new Float32Array(width * height * 4)) as T;
    this.texture = uints
      ? new DataTexture(this.data, width, height, RedIntegerFormat, UnsignedIntType)
      : new DataTexture(this.data, width, height, RGBAFormat, FloatType);
    this.texture.minFilter = NearestFilter;
    this.texture.magFilter = NearestFilter;
  }

  /** Sends `data` to the GPU before the next frame. */
  upload(renderer: Renderer): void {
    this.texture.needsUpdate = true;
    // Static materials can refresh only shared uniforms. Upload explicitly
    // so the shader sees moving lights even when texture bindings are skipped.
    renderer.initTexture(this.texture);
  }

  /** A node whose `element(i)` is item `i`, as `storage(...).element(i)` would be. */
  // Stryker disable all: shader code, checked by the WebGL 2 browser tests
  node(): { element(index: TslNode): TslNode } {
    const map = texture(this.texture);
    const width = this.texture.image.width;
    const uints = this.data instanceof Uint32Array;
    return {
      element: (index: TslNode) => {
        const texel: TslNode = textureLoad(map, ivec2(int(index).mod(width), int(index).div(width)));
        return uints ? texel.x : texel;
      },
    };
  }
  // Stryker restore all
}
