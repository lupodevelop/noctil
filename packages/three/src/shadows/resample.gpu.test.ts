import { describe, expect, it } from 'vitest';
import { DataTexture, DataUtils, HalfFloatType, RedFormat } from 'three/webgpu';
import { makeRenderer } from '../test/render.js';
import { AtlasTextures, faceSide } from './AtlasTextures.js';

const SIZE = 256;

/** The atlas, filled with `value` of each texel's column and row, after resampling `from` into `to`. */
async function resampled(value: (x: number, y: number) => number, from: { x: number; y: number; size: number }, to: { x: number; y: number; size: number }) {
  const renderer = await makeRenderer();
  const textures = new AtlasTextures(SIZE);
  const data = new Uint16Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) data[y * SIZE + x] = DataUtils.toHalfFloat(value(x, y));
  const pattern = new DataTexture(data, SIZE, SIZE, RedFormat, HalfFloatType);
  pattern.needsUpdate = true;
  renderer.copyTextureToTexture(pattern, textures.atlas.texture);
  textures.resample(renderer, [{ from: { id: 1, fresh: false, ...from }, to: { id: 1, fresh: true, ...to } }]);
  const pixels = (await renderer.readRenderTargetPixelsAsync(textures.atlas, 0, 0, SIZE, SIZE)) as Uint16Array | Float32Array;
  const step = pixels.length / (SIZE * SIZE);
  return (x: number, y: number) => {
    const v = pixels[(y * SIZE + x) * step]!;
    return pixels instanceof Uint16Array ? DataUtils.fromHalfFloat(v) : v;
  };
}

describe('atlas resampling', () => {
  it('trims idle resize copies, keeps active targets and can resize again', async () => {
    const renderer = await makeRenderer();
    const textures = new AtlasTextures(SIZE);
    renderer.setClearColor(0xffffff, 1);
    textures.prepare(renderer);
    renderer.setRenderTarget(null);
    const initial = renderer.info.memory.textures;
    const pairs = [0, 1].map((id) => {
      const from = { id, x: id * 128, y: 0, size: 128, fresh: false };
      return { from, to: { ...from, size: 64, fresh: true } };
    });
    const resize = (count: number) => {
      textures.resample(renderer, pairs.slice(0, count));
      renderer.setRenderTarget(null);
    };
    const idle = (frames: number) => {
      for (let i = 0; i < frames; i++) textures.endFrame();
    };
    resize(2);
    const peak = renderer.info.memory.textures;
    idle(100);
    resize(1);
    expect(renderer.info.memory.textures).toBe(peak);
    idle(80);
    expect(renderer.info.memory.textures).toBe(peak - 1);
    idle(120);
    expect(renderer.info.memory.textures).toBe(initial);
    expect(textures.r16fBytes).toBe(2 * SIZE ** 2);
    resize(2);
    expect(renderer.info.memory.textures).toBe(peak);
    const pixels = await renderer.readRenderTargetPixelsAsync(textures.atlas, 0, 0, SIZE, SIZE);
    expect(pixels[0]).toBeGreaterThan(0);
    textures.dispose();
    renderer.dispose();
  });

  it('scales each face of the old slot into the same face of the new one', async () => {
    const from = { x: 0, y: 0, size: 128 };
    const to = { x: 128, y: 128, size: 64 };
    const columns = await resampled((x) => x, from, to);
    const rows = await resampled((_, y) => y, from, to);
    const oldSide = faceSide({ id: 0, fresh: false, ...from });
    const newSide = faceSide({ id: 0, fresh: false, ...to });
    for (let face = 0; face < 6; face++) {
      for (const [u, v] of [[0.25, 0.25], [0.75, 0.25], [0.5, 0.75]] as const) {
        const [i, j] = [Math.floor(u * newSide), Math.floor(v * newSide)];
        const nx = to.x + (face % 3) * newSide + i;
        const ny = to.y + Math.floor(face / 3) * newSide + j;
        // Where that texel's centre falls in the old face.
        const ox = (face % 3) * oldSide + ((i + 0.5) / newSide) * oldSide;
        const oy = Math.floor(face / 3) * oldSide + ((j + 0.5) / newSide) * oldSide;
        expect(Math.abs(columns(nx, ny) - (ox - 0.5))).toBeLessThanOrEqual(1);
        expect(Math.abs(rows(nx, ny) - (oy - 0.5))).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('still face backups', () => {
  const slot = { id: 1, fresh: false, x: 0, y: 0, size: 128 };

  it('allocates once per covered face and releases on restore or eviction', async () => {
    const renderer = await makeRenderer();
    const textures = new AtlasTextures(SIZE);
    const scratch = textures.scratchFor(faceSide(slot));
    renderer.initRenderTarget(scratch);
    textures.prepare(renderer);
    renderer.setRenderTarget(null);
    const initial = renderer.info.memory.textures;
    const faceBytes = 2 * faceSide(slot) ** 2;
    const baseBytes = 2 * SIZE ** 2 + faceBytes;
    expect(textures.r16fBytes).toBe(baseBytes);
    textures.load(renderer, slot, 1, scratch);
    textures.load(renderer, slot, 1, scratch);
    expect(renderer.info.memory.textures).toBe(initial + 1);
    textures.load(renderer, slot, 4, scratch);
    expect(renderer.info.memory.textures).toBe(initial + 2);
    expect(textures.r16fBytes).toBe(baseBytes + 2 * faceBytes);
    textures.restore(renderer, slot, 1);
    expect(renderer.info.memory.textures).toBe(initial + 1);
    textures.discard(slot.id);
    expect(renderer.info.memory.textures).toBe(initial);
    expect(textures.r16fBytes).toBe(baseBytes);
    textures.dispose();
    renderer.dispose();
  });

  it('resizes the latest still shadow without baking in a moving caster', async () => {
    const renderer = await makeRenderer();
    const textures = new AtlasTextures(SIZE);
    const scratch = textures.scratchFor(faceSide(slot));
    renderer.setClearColor(0, 1);
    textures.prepare(renderer);
    textures.load(renderer, slot, 4, scratch);
    for (const still of [true, false]) {
      renderer.setClearColor(still ? 0xffffff : 0, 1);
      renderer.setRenderTarget(scratch);
      renderer.clear();
      renderer.setRenderTarget(null);
      textures.store(renderer, scratch, slot, 4, still);
    }
    const center = async (side: number) => {
      const pixels = await renderer.readRenderTargetPixelsAsync(textures.atlas, 0, 0, SIZE, SIZE) as Uint16Array | Float32Array;
      const i = Math.floor(1.5 * side);
      const value = pixels[(i * SIZE + i) * (pixels.length / (SIZE * SIZE))]!;
      return pixels instanceof Uint16Array ? DataUtils.fromHalfFloat(value) : value;
    };
    expect(await center(faceSide(slot))).toBe(0);
    const to = { ...slot, size: 64, fresh: true };
    textures.resample(renderer, [{ from: slot, to }]);
    expect(await center(faceSide(to))).toBe(1);
    const copiedFaces = 6 * faceSide(slot) ** 2;
    const scratchFaces = faceSide(slot) ** 2 + faceSide(to) ** 2;
    expect(textures.r16fBytes).toBe(2 * (SIZE ** 2 + copiedFaces + scratchFaces));
    textures.dispose();
    renderer.dispose();
  });
});
