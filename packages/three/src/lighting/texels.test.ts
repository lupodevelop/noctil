import { describe, expect, it, vi } from 'vitest';
import { FloatType, NearestFilter, RGBAFormat, RedIntegerFormat, UnsignedIntType } from 'three/webgpu';
import { TEXELS_PER_ROW, TexelArray } from './texels.js';

describe('TexelArray', () => {
  it('holds every vec4 asked for, row after row, in an unfiltered float texture', () => {
    const texels = new TexelArray(TEXELS_PER_ROW + 1);
    const { image, format, type, minFilter, magFilter } = texels.texture;
    expect(texels.data).toBe(image.data);
    expect([image.width, image.height]).toEqual([TEXELS_PER_ROW, 2]);
    expect(texels.data.length).toBe(TEXELS_PER_ROW * 2 * 4);
    expect([format, type, minFilter, magFilter]).toEqual([RGBAFormat, FloatType, NearestFilter, NearestFilter]);
  });

  it('keeps a short array to one row as wide as it needs', () => {
    const { image } = new TexelArray(12).texture;
    expect([image.width, image.height]).toEqual([12, 1]);
  });

  it('holds uints one a texel, in an integer texture', () => {
    const texels = TexelArray.uints(TEXELS_PER_ROW * 2 + 1);
    const { image, format, type } = texels.texture;
    expect(texels.data).toBeInstanceOf(Uint32Array);
    expect(texels.data).toBe(image.data);
    expect([image.width, image.height, texels.data.length]).toEqual([TEXELS_PER_ROW, 3, TEXELS_PER_ROW * 3]);
    expect([format, type]).toEqual([RedIntegerFormat, UnsignedIntType]);
  });

  it('uploads the new texture version immediately', () => {
    const texels = new TexelArray(4);
    const version = texels.texture.version;
    const initTexture = vi.fn();
    texels.upload({ initTexture } as unknown as import('three/webgpu').Renderer);
    expect(initTexture).toHaveBeenCalledWith(texels.texture);
    expect(texels.texture.version).toBe(version + 1);
  });
});
