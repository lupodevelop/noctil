import { describe, expect, it } from 'vitest';
import { DataTexture, DataUtils, FloatType, HalfFloatType, RedFormat } from 'three/webgpu';
import { PROFILE_COLUMNS, PROFILE_ROWS, ProfileAtlas } from './profiles.js';

/** A profile whose value at (column, row) is `value(column, row)`. */
function profile(rows: number, value: (column: number, row: number) => number, half = false): DataTexture {
  const data = Array.from({ length: PROFILE_COLUMNS * rows }, (_, i) => value(i % PROFILE_COLUMNS, Math.floor(i / PROFILE_COLUMNS)));
  return half
    ? new DataTexture(Uint16Array.from(data, (v) => DataUtils.toHalfFloat(v)), PROFILE_COLUMNS, rows, RedFormat, HalfFloatType)
    : new DataTexture(Float32Array.from(data), PROFILE_COLUMNS, rows, RedFormat, FloatType);
}

/** Value the atlas holds at (column, row) of `layer`. */
const at = (atlas: ProfileAtlas, layer: number, column: number, row: number) =>
  DataUtils.fromHalfFloat((atlas.texture.image.data as Uint16Array)[(layer * PROFILE_ROWS + row) * PROFILE_COLUMNS + column]!);

describe('ProfileAtlas', () => {
  it('gives each profile of the lights a layer, once, in the order they come', () => {
    // Values a half float holds exactly.
    const a = profile(PROFILE_ROWS, (c, r) => c * 4 + (r % 4));
    const b = profile(1, (c) => -c);
    const atlas = new ProfileAtlas();
    expect(atlas.sync([a, b, a])).toBe(true);
    expect(atlas.texture.image.depth).toBe(2);
    expect(atlas.layerOf(a)).toBe(0);
    expect(atlas.layerOf(b)).toBe(1);
    expect(at(atlas, 0, 17, 201)).toBe(69);
    // A profile the same all round fills every row.
    expect(at(atlas, 1, 17, 0)).toBe(-17);
    expect(at(atlas, 1, 17, PROFILE_ROWS - 1)).toBe(-17);
  });

  it('keeps profiles in half floats as they are, and turns float ones into them', () => {
    const atlas = new ProfileAtlas();
    atlas.sync([profile(1, (c) => c / 256, true), profile(1, () => 0.1)]);
    expect(at(atlas, 0, 64, 5)).toBe(0.25);
    expect(at(atlas, 1, 0, 0)).toBe(DataUtils.fromHalfFloat(DataUtils.toHalfFloat(0.1)));
  });

  it('takes a profile shared by several lights as one, and no change', () => {
    const a = profile(1, () => 1);
    const b = profile(1, () => 2);
    const atlas = new ProfileAtlas();
    expect(atlas.sync([a, b, a])).toBe(true);
    expect(atlas.sync([a, b, a])).toBe(false);
    expect(atlas.sync([a, a, b])).toBe(false);
    expect(atlas.sync([b, a])).toBe(true);
  });

  it('rebuilds only when the profiles change, into a new texture when the count does', () => {
    const a = profile(1, () => 1);
    const b = profile(1, () => 2);
    const atlas = new ProfileAtlas();
    atlas.sync([a]);
    const first = atlas.texture;
    expect(atlas.sync([a])).toBe(false);
    expect(atlas.sync([b])).toBe(true);
    expect(atlas.texture).toBe(first);
    expect(at(atlas, 0, 0, 0)).toBe(2);
    let disposed = false;
    first.addEventListener('dispose', () => (disposed = true));
    const version = first.version;
    expect(atlas.sync([a, b])).toBe(true);
    expect(atlas.texture).not.toBe(first);
    expect(disposed).toBe(true);
    expect(atlas.texture.version).toBeGreaterThan(0);
    expect(atlas.layerOf(b)).toBe(1);
    // Fewer profiles, the first ones kept: still a change.
    expect(atlas.sync([a])).toBe(true);
    expect(atlas.layerOf(b)).toBe(0);
    const now = atlas.texture.version;
    expect(atlas.sync([b])).toBe(true);
    expect(atlas.texture.version).toBeGreaterThan(now);
    expect(version).toBeGreaterThan(0);
  });

  it('has a layer even with no profile, and none for a texture it was not given', () => {
    const atlas = new ProfileAtlas();
    expect(atlas.sync([])).toBe(false);
    expect(atlas.texture.image.depth).toBe(1);
    expect(atlas.texture.version).toBeGreaterThan(0);
    expect(atlas.layerOf(profile(1, () => 0))).toBe(0);
  });
});
