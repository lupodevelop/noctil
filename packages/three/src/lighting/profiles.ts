import { DataArrayTexture, DataUtils, HalfFloatType, LinearFilter, RedFormat, RepeatWrapping, type Texture } from 'three/webgpu';

/** Vertical angles of a profile, 0 to 180°, as `IESLoader` lays them out. */
export const PROFILE_COLUMNS = 180;
/** Horizontal angles of a profile, 0 to 359°. */
export const PROFILE_ROWS = 360;

/** Layers a texture array has on every device: the WebGPU default limit and the WebGL 2 minimum. */
export const MAX_PROFILES = 256;

/**
 * The IES profiles of the lights, one layer each, sampled as Three.js samples
 * a profile of its own: a profile with a single row, the same all round,
 * fills every row of its layer. Layers are half floats, as `IESLoader` makes
 * profiles by default, and filterable on every device.
 */
export class ProfileAtlas {
  texture = makeTexture(1);
  private readonly layers = new Map<Texture, number>();
  private order: Texture[] = [];
  private readonly seen = new Set<Texture>();

  /** Gives each distinct profile in `profiles` a layer, in order of first use. Returns whether the atlas changed. */
  sync(profiles: readonly Texture[]): boolean {
    // Compared without building the new order, which only a change needs.
    const seen = this.seen;
    seen.clear();
    let same = true;
    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i]!;
      if (seen.has(p)) continue;
      if (this.order[seen.size] !== p) same = false;
      seen.add(p);
    }
    if (same && seen.size === this.order.length) return false;
    const order = [...seen];
    this.order = order;
    this.layers.clear();
    if (this.texture.image.depth !== Math.max(order.length, 1)) {
      this.texture.dispose();
      this.texture = makeTexture(order.length);
    }
    const data = this.texture.image.data as Uint16Array;
    order.forEach((profile, layer) => {
      this.layers.set(profile, layer);
      const { data: source, height } = profile.image as { data: ArrayLike<number>; height: number };
      const half = profile.type === HalfFloatType;
      // Stryker disable next-line EqualityOperator: one more row lands where the next layer, or nothing, writes
      for (let row = 0; row < PROFILE_ROWS; row++) {
        const from = (height === 1 ? 0 : row) * PROFILE_COLUMNS;
        const to = (layer * PROFILE_ROWS + row) * PROFILE_COLUMNS;
        // Stryker disable next-line EqualityOperator: one more column lands where the next row, or nothing, writes
        for (let column = 0; column < PROFILE_COLUMNS; column++) {
          const value = source[from + column]!;
          data[to + column] = half ? value : DataUtils.toHalfFloat(value);
        }
      }
    });
    this.texture.needsUpdate = true;
    return true;
  }

  /** Layer of `profile`, or 0 for a profile `sync` was not given. */
  layerOf(profile: Texture): number {
    return this.layers.get(profile) ?? 0;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

function makeTexture(layers: number): DataArrayTexture {
  const texture = new DataArrayTexture(new Uint16Array(PROFILE_COLUMNS * PROFILE_ROWS * Math.max(layers, 1)), PROFILE_COLUMNS, PROFILE_ROWS, Math.max(layers, 1));
  texture.format = RedFormat;
  texture.type = HalfFloatType;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}
