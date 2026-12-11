import { Box2, HalfFloatType, NodeMaterial, QuadMesh, RedFormat, RenderTarget, Vector2, type Renderer } from 'three/webgpu';
import { texture, uniform, uv, vec4 } from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';
import type { Slot } from './ShadowSlots.js';

const _source = new Box2(new Vector2(), new Vector2());
const _target = new Vector2();

/** Side of one face of a slot, a third of it: the six faces sit in three columns and two rows. */
export const faceSide = (slot: Slot): number => Math.floor(slot.size / 3);

/**
 * The textures behind the shadow atlas. `atlas` is what the lights read.
 * Once a caster moves, a second copy keeps the still casters alone (the
 * cache), so a face can be put back as it was before moving casters were
 * drawn over it. Faces are rendered in a scratch target of their size, with
 * a depth buffer, and copied to their place. Each texel holds the distance
 * from the light to the nearest caster, divided by the light's range.
 */
export class AtlasTextures {
  readonly atlas: RenderTarget;
  private readonly size: number;
  private cache: RenderTarget | null = null;
  private readonly scratch = new Map<number, RenderTarget>();
  /** Copies of old slots while they are resampled, by size. */
  private readonly stashes = new Map<number, RenderTarget[]>();
  private cleared = false;
  // Draws one face of a stashed slot, scaled to the target.
  private readonly stashed: TslNode = texture(null as never);
  private readonly faceAt = uniform(new Vector2());
  private readonly faceSpan = uniform(0);
  private readonly quad: QuadMesh;
  private readonly material = new NodeMaterial();

  constructor(size: number) {
    this.size = size;
    this.atlas = this.target(size, false);
    this.material.fragmentNode = vec4(this.stashed.sample(uv().mul(this.faceSpan).add(this.faceAt)).r, 0, 0, 1);
    this.quad = new QuadMesh(this.material);
  }

  /** Clears the atlas before its first use. `renderer` must clear to the farthest distance. */
  prepare(renderer: Renderer): void {
    if (this.cleared) return;
    renderer.setRenderTarget(this.atlas);
    renderer.clear();
    this.cleared = true;
  }

  get prepared(): boolean {
    return this.cleared;
  }

  /** Starts keeping the cache, from an atlas that so far holds still casters only. */
  keepCache(renderer: Renderer): void {
    if (this.cache) return;
    this.cache = this.target(this.size, false);
    renderer.copyTextureToTexture(this.atlas.texture, this.cache.texture);
  }

  /** The target to render a face `side` texels wide in. */
  scratchFor(side: number): RenderTarget {
    let target = this.scratch.get(side);
    if (!target) {
      target = this.target(side, true);
      this.scratch.set(side, target);
    }
    return target;
  }

  /** Copies a rendered face to its place in the atlas and, when it holds still casters only, in the cache. */
  store(renderer: Renderer, rendered: RenderTarget, slot: Slot, face: number, still: boolean): void {
    const side = faceSide(slot);
    _source.min.set(0, 0);
    _source.max.set(side, side);
    place(slot, face, _target);
    renderer.copyTextureToTexture(rendered.texture, this.atlas.texture, _source, _target);
    if (still && this.cache) renderer.copyTextureToTexture(rendered.texture, this.cache.texture, _source, _target);
  }

  /**
   * Fills each pair's new slot with its old one, face by face, scaled, so a
   * light whose slot changed size keeps a shadow until its faces render
   * again. Old slots are copied aside first: a new slot may lie over an old
   * one. Reads the still casters (the cache, once kept).
   */
  resample(renderer: Renderer, pairs: readonly { from: Slot; to: Slot }[]): void {
    const source = (this.cache ?? this.atlas).texture;
    const used = new Map<number, number>();
    const stashes = pairs.map(({ from }) => {
      const n = used.get(from.size) ?? 0;
      used.set(from.size, n + 1);
      const pool = this.stashes.get(from.size) ?? [];
      this.stashes.set(from.size, pool);
      pool[n] ??= this.target(from.size, false);
      _source.min.set(from.x, from.y);
      _source.max.set(from.x + from.size, from.y + from.size);
      renderer.copyTextureToTexture(source, pool[n]!.texture, _source, _target.set(0, 0));
      return pool[n]!;
    });
    pairs.forEach(({ from, to }, k) => {
      const stash = stashes[k]!;
      const side = faceSide(from);
      this.stashed.value = stash.texture;
      this.faceSpan.value = side / from.size;
      const scratch = this.scratchFor(faceSide(to));
      for (let face = 0; face < 6; face++) {
        this.faceAt.value.set(((face % 3) * side) / from.size, (Math.floor(face / 3) * side) / from.size);
        renderer.setRenderTarget(scratch);
        this.quad.render(renderer);
        this.store(renderer, scratch, to, face, true);
      }
    });
  }

  /** Puts a face of the atlas back as the cache holds it. */
  restore(renderer: Renderer, slot: Slot, face: number): void {
    const side = faceSide(slot);
    place(slot, face, _target);
    _source.min.copy(_target);
    _source.max.set(_target.x + side, _target.y + side);
    renderer.copyTextureToTexture(this.cache!.texture, this.atlas.texture, _source, _target);
  }

  /** Copies a cached face into `scratch`, to draw over it. */
  load(renderer: Renderer, slot: Slot, face: number, scratch: RenderTarget): void {
    const side = faceSide(slot);
    place(slot, face, _source.min);
    _source.max.set(_source.min.x + side, _source.min.y + side);
    renderer.copyTextureToTexture(this.cache!.texture, scratch.texture, _source, _target.set(0, 0));
  }

  dispose(): void {
    this.atlas.dispose();
    this.cache?.dispose();
    for (const target of this.scratch.values()) target.dispose();
    for (const pool of this.stashes.values()) for (const target of pool) target.dispose();
    this.material.dispose();
  }

  private target(size: number, depthBuffer: boolean): RenderTarget {
    return new RenderTarget(size, size, { type: HalfFloatType, format: RedFormat, depthBuffer });
  }
}

/** Corner of `face` in the atlas. */
function place(slot: Slot, face: number, target: Vector2): Vector2 {
  const side = faceSide(slot);
  return target.set(slot.x + (face % 3) * side, slot.y + Math.floor(face / 3) * side);
}
