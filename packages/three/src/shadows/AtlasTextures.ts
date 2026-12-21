import { Box2, HalfFloatType, NodeMaterial, QuadMesh, RedFormat, RenderTarget, Vector2, type Renderer } from 'three/webgpu';
import { texture, uniform, uv, vec2, vec4 } from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';
import type { Slot } from './ShadowSlots.js';

const _source = new Box2(new Vector2(), new Vector2());
const _target = new Vector2();

interface Temporary {
  target: RenderTarget;
  lastUsed: number;
}

/** Side of one face of a slot, a third of it: the six faces sit in three columns and two rows. */
export const faceSide = (slot: Slot): number => Math.floor(slot.size / 3);

/**
 * The textures behind the shadow atlas. `atlas` is what the lights read.
 * Save a still face only while moving casters cover it. Its backup is
 * keyed by the light's slot id and face, independent of atlas coordinates.
 * Faces are rendered in a scratch target of their size, with
 * a depth buffer, and copied to their place. Each texel holds the distance
 * from the light to the nearest caster, divided by the light's range.
 */
export class AtlasTextures {
  readonly atlas: RenderTarget;
  private readonly backups = new Map<number, RenderTarget>();
  private frame = 0;
  private readonly scratch = new Map<number, Temporary>();
  /** Copies of old slots while they are resampled, by size. */
  private readonly stashes = new Map<number, Temporary[]>();
  private cleared = false;
  // Draws one face of a stashed slot, scaled to the target.
  private readonly stashed: TslNode = texture(null as never);
  private readonly faceAt = uniform(new Vector2());
  private readonly quad: QuadMesh;
  private readonly material = new NodeMaterial();

  constructor(size: number) {
    this.atlas = this.target(size, false);
    this.material.fragmentNode = vec4(this.stashed.sample(uv().add(this.faceAt).div(vec2(3, 2))).r, 0, 0, 1);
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

  /** Drop a slot that was evicted. Its coordinates may already belong to another light. */
  discard(id: number): void {
    for (let face = 0; face < 6; face++) {
      const key = id * 6 + face;
      const backup = this.backups.get(key);
      if (backup) {
        this.backups.delete(key);
        backup.dispose();
      }
    }
  }

  /** The target to render a face `side` texels wide in. */
  scratchFor(side: number): RenderTarget {
    let entry = this.scratch.get(side);
    if (!entry) {
      entry = { target: this.target(side, true), lastUsed: this.frame };
      this.scratch.set(side, entry);
    }
    entry.lastUsed = this.frame;
    return entry.target;
  }

  /** Trim idle targets periodically, including frames served entirely from cache. */
  endFrame(): void {
    this.frame++;
    if (this.frame % 60 !== 0) return;
    const cutoff = this.frame - 120;
    for (const [side, entry] of this.scratch) {
      if (entry.lastUsed >= cutoff) continue;
      entry.target.dispose();
      this.scratch.delete(side);
    }
    for (const [size, pool] of this.stashes) {
      // Each resize takes a prefix of the pool, so the oldest entries are last.
      while (pool.length && pool[pool.length - 1]!.lastUsed < cutoff) {
        const { target } = pool.pop()!;
        if (this.stashed.value === target.texture) this.stashed.value = null;
        target.dispose();
      }
      if (!pool.length) this.stashes.delete(size);
    }
  }

  /** Copies a rendered face to its place in the atlas and, when it holds still casters only, in the cache. */
  store(renderer: Renderer, rendered: RenderTarget, slot: Slot, face: number, still: boolean): void {
    const side = faceSide(slot);
    _source.min.set(0, 0);
    _source.max.set(side, side);
    place(slot, face, _target);
    renderer.copyTextureToTexture(rendered.texture, this.atlas.texture, _source, _target);
    if (still) {
      const backup = this.backups.get(slot.id * 6 + face);
      if (backup) renderer.copyTextureToTexture(rendered.texture, backup.texture);
    }
  }

  /**
   * Fills each pair's new slot with its old one, face by face, scaled, so a
   * light whose slot changed size keeps a shadow until its faces render
   * again. Old slots are copied aside first: a new slot may lie over an old
   * one. Restore the still faces before copying each old slot.
   */
  resample(renderer: Renderer, pairs: readonly { from: Slot; to: Slot }[]): void {
    const source = this.atlas.texture;
    const used = new Map<number, number>();
    const stashes = pairs.map(({ from }) => {
      for (let face = 0; face < 6; face++) this.restore(renderer, from, face);
      const n = used.get(from.size) ?? 0;
      used.set(from.size, n + 1);
      const pool = this.stashes.get(from.size) ?? [];
      this.stashes.set(from.size, pool);
      // Six faces occupy three columns and two rows. Skip the unused slot padding.
      if (!pool[n]) {
        const side = faceSide(from);
        const target = this.target(3 * side, false, 2 * side);
        renderer.initRenderTarget(target);
        pool[n] = { target, lastUsed: this.frame };
      }
      const entry = pool[n]!;
      entry.lastUsed = this.frame;
      const { target } = entry;
      _source.min.set(from.x, from.y);
      _source.max.set(from.x + target.width, from.y + target.height);
      renderer.copyTextureToTexture(source, target.texture, _source, _target.set(0, 0));
      return target;
    });
    pairs.forEach(({ to }, k) => {
      this.stashed.value = stashes[k]!.texture;
      const scratch = this.scratchFor(faceSide(to));
      for (let face = 0; face < 6; face++) {
        this.faceAt.value.set(face % 3, Math.floor(face / 3));
        renderer.setRenderTarget(scratch);
        this.quad.render(renderer);
        this.store(renderer, scratch, to, face, true);
      }
    });
  }

  /** Put back the still face and release its backup when the last mover leaves. */
  restore(renderer: Renderer, slot: Slot, face: number): void {
    const key = slot.id * 6 + face;
    const backup = this.backups.get(key);
    if (!backup) return;
    place(slot, face, _target);
    renderer.copyTextureToTexture(backup.texture, this.atlas.texture, null, _target);
    this.backups.delete(key);
    backup.dispose();
  }

  /** Save the still face before the first overlay, then reuse it on every redraw. */
  load(renderer: Renderer, slot: Slot, face: number, scratch: RenderTarget): void {
    const key = slot.id * 6 + face;
    let backup = this.backups.get(key);
    if (!backup) {
      const side = faceSide(slot);
      backup = this.target(side, false);
      renderer.initRenderTarget(backup);
      place(slot, face, _source.min);
      _source.max.set(_source.min.x + side, _source.min.y + side);
      renderer.copyTextureToTexture(this.atlas.texture, backup.texture, _source, _target.set(0, 0));
      this.backups.set(key, backup);
    }
    renderer.copyTextureToTexture(backup.texture, scratch.texture);
  }

  /** Logical R16F storage, including retained scratch targets and resize copies. */
  get r16fBytes(): number {
    let texels = this.atlas.width ** 2;
    for (const backup of this.backups.values()) texels += backup.width ** 2;
    for (const side of this.scratch.keys()) texels += side ** 2;
    for (const pool of this.stashes.values()) {
      for (const { target } of pool) texels += target.width * target.height;
    }
    return texels * 2;
  }

  dispose(): void {
    this.atlas.dispose();
    for (const backup of this.backups.values()) backup.dispose();
    this.backups.clear();
    for (const { target } of this.scratch.values()) target.dispose();
    for (const pool of this.stashes.values()) for (const { target } of pool) target.dispose();
    this.material.dispose();
  }

  private target(width: number, depthBuffer: boolean, height = width): RenderTarget {
    return new RenderTarget(width, height, { type: HalfFloatType, format: RedFormat, depthBuffer });
  }
}

/** Corner of `face` in the atlas. */
function place(slot: Slot, face: number, target: Vector2): Vector2 {
  const side = faceSide(slot);
  return target.set(slot.x + (face % 3) * side, slot.y + Math.floor(face / 3) * side);
}
