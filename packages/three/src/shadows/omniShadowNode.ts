import type { Texture } from 'three/webgpu';
import {
  If,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  int,
  ivec2,
  max,
  mix,
  normalWorld,
  positionWorld,
  screenCoordinate,
  select,
  sin,
  sqrt,
  step,
  texture,
  textureLoad,
  vec2,
} from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';
import { cubeLookup } from './cubeLookup.js';
import type { OmniShadow } from './OmniShadows.js';

/**
 * Floats per light in the shadow buffer:
 * `[world xyz, range, slot x, slot y, face side, strength, source radius, 0, 0, 0]`.
 * Strength runs from 0 to 1, with -1 for a hidden light (`writeShadowRecord`).
 */
export const FLOATS_PER_SHADOW = 12;

/**
 * Writes the shadow record of one light at float `at` of `data`. Without a
 * `shadow` the light is drawn unshadowed, or not at all when `hidden`.
 */
export function writeShadowRecord(data: Float32Array, at: number, shadow: OmniShadow | undefined, range: number, hidden: boolean): void {
  if (!shadow) {
    data[at + 7] = hidden ? -1 : 0;
    return;
  }
  shadow.position.toArray(data, at);
  data[at + 3] = range;
  data[at + 4] = shadow.x;
  data[at + 5] = shadow.y;
  data[at + 6] = shadow.face;
  data[at + 7] = shadow.strength;
  data[at + 8] = shadow.radius;
}

const BLOCKER_TAPS = 6;
const FILTER_TAPS = 8;
const GOLDEN_ANGLE = 2.399963;
/** Casters are looked for no nearer the light than this share of the receiver's distance. */
const NEAREST_BLOCKER = 1 / 8;

/**
 * A tap counts as a blocker up to this many times farther from the line to
 * the light than its caster can hide the light from: it still tells how far
 * the casters around are, and the filter then finds what they hide.
 */
const BLOCKER_SLACK = 3;

const clampInt = clamp as unknown as (v: TslNode, lo: TslNode | number, hi: TslNode) => TslNode;
const pick = select as unknown as (c: TslNode, a: TslNode, b: TslNode) => TslNode;

export interface ShadowFilter {
  /** Build the soft path. Without it every shadow is hard. */
  soft: boolean;
  /**
   * Illuminance under which a light's shadow is hard at the fragment. The
   * emitter radius grows from nothing there to its full size at twice this,
   * so the change does not show as a line.
   */
  softFrom: number;
  /** Turns the sampling pattern each frame, when given: a frame count. */
  frame?: TslNode;
}

/**
 * Light reaching the fragment from shadowed omni light `index`, 0 to 1.
 *
 * The cube face the fragment falls on is read from the atlas. Without
 * `filter.soft`, or for a light with no source radius, it is a 2×2 bilinear
 * comparison. With it, percentage-closer soft shadows: a blocker search,
 * then a filter whose width is the penumbra the average blocker casts,
 * (receiver − blocker) / blocker × radius, so shadows are sharp at contact
 * and soften with distance.
 *
 * A caster at distance z can hide part of the light from a fragment at
 * distance d only within `radius × (1/z − 1/d)` of the line between them,
 * as an angle. The search covers that for casters down to `NEAREST_BLOCKER`
 * of d, with taps closer together towards the centre, and counts a tap as a
 * blocker only when its own depth puts it near that angle: surfaces well
 * beside the line, the receiver's own slope among them, do not blur or
 * darken it. When every search tap is nearer the light than the fragment,
 * the fragment is taken as fully shadowed and the filter is skipped. Taps
 * follow a Vogel disk turned per pixel by interleaved gradient noise. Taps
 * stay on the face the fragment falls on.
 */
export function omniShadowFactor(
  shadows: TslNode,
  atlas: Texture,
  index: TslNode,
  illuminance?: TslNode,
  { soft, softFrom, frame }: ShadowFilter = { soft: false, softFrom: 0 },
): TslNode {
  const base = int(index).mul(3);
  const p: TslNode = shadows.element(base);
  const q: TslNode = shadows.element(base.add(1));
  const radius: TslNode = shadows.element(base.add(2)).x;
  // Strength -1 hides the light, 0 leaves it unshadowed.
  const lit = float(q.w.greaterThan(-0.5)).toVar();

  If(q.w.greaterThan(0), () => {
    const side: TslNode = q.z;
    const d0: TslNode = positionWorld.sub(p.xyz);
    // A texel spans 2·distance/side at the receiver. Moving the receiver
    // that far along its normal keeps lit surfaces off their own texels.
    const texelWorld = d0.length().mul(2).div(side);
    const d: TslNode = d0.add(normalWorld.mul(texelWorld.mul(1.5))).toVar();
    const { face, uv } = cubeLookup(d);
    const texel: TslNode = uv.mul(side).sub(0.5).toVar();
    const origin = ivec2(int(q.x).add(face.mod(3).mul(int(side))), int(q.y).add(face.div(3).mul(int(side))));
    const last = int(side).sub(1);
    const distance: TslNode = d.length().toVar();
    const bias = distance.mul(1.5).div(side).add(0.01);
    const stored = (at: TslNode): TslNode =>
      textureLoad(atlas, ivec2(clampInt(int(at.x), 0, last), clampInt(int(at.y), 0, last)).add(origin)).r.mul(p.w);

    // One gather reads the 2×2 texels around the fragment, sampled at their
    // shared corner: a whole texel position, exact in float for a
    // power-of-two atlas, kept inside the face.
    const hard = () => {
      const corner = floor(texel);
      const weight = texel.sub(corner);
      const at = clamp(corner.add(1), vec2(1), vec2(side.sub(1))).add(vec2(origin));
      const quad: TslNode = texture(atlas, at.div(float((atlas.image as { width: number }).width)))
        .gather(0)
        .mul(p.w);
      // Gather order: (x0, y1), (x1, y1), (x1, y0), (x0, y0).
      const lit4: TslNode = step(distance.sub(bias), quad);
      lit.assign(mix(mix(lit4.w, lit4.z, weight.x), mix(lit4.x, lit4.y, weight.x), weight.y));
    };
    // The soft path makes the shader heavier even where no light takes it.
    if (!soft) {
      hard();
      lit.assign(mix(float(1), lit, q.w));
      return;
    }
    const point: TslNode = radius.lessThanEqual(0);
    const faint = illuminance && softFrom > 0;
    If(faint ? point.or(illuminance.lessThan(softFrom)) : point, hard).Else(() => {
      const size = faint ? radius.mul(clamp(illuminance.div(softFrom).sub(1), 0, 1)) : radius;
      // Interleaved gradient noise (Jimenez 2014) turns the disk per pixel,
      // and per frame when a frame count is given: one rotation, applied to
      // constant Vogel offsets.
      const pixel = frame ? screenCoordinate.xy.add(float(frame).mod(64).mul(5.588238)) : screenCoordinate.xy;
      const turn = fract(float(52.9829189).mul(fract(dot(pixel, vec2(0.06711056, 0.00583715))))).mul(6.2831853);
      const c: TslNode = cos(turn).toVar();
      const s: TslNode = sin(turn).toVar();
      /** Vogel tap `k` on a disk `width` texels in radius, `r` of the way out. */
      const disk = (k: number, r: number, width: TslNode): TslNode => {
        const x = Math.cos(k * GOLDEN_ANGLE) * r;
        const y = Math.sin(k * GOLDEN_ANGLE) * r;
        return vec2(c.mul(x).sub(s.mul(y)), s.mul(x).add(c.mul(y))).mul(width);
      };
      // Widest search and filter, in texels: a caster near a large light
      // casts a penumbra a quarter of the face wide, which an eighth cut short.
      const limit = side.div(4);
      /** Texels around the fragment within which a caster at distance `z` hides part of the light. */
      const reach = (z: TslNode): TslNode => size.mul(side).mul(0.5).mul(float(1).div(z).sub(float(1).div(distance)));
      const search: TslNode = clamp(reach(distance.mul(NEAREST_BLOCKER)), 1, limit).toVar();
      const blocked = float(0).toVar();
      const blockers = float(0).toVar();
      const blockerSum = float(0).toVar();
      for (let k = 0; k < BLOCKER_TAPS; k++) {
        // Taps thin out away from the centre: a caster that matters far out
        // is near the light, and so covers a wide angle.
        const r = ((k + 0.5) / BLOCKER_TAPS) ** 1.5;
        const z: TslNode = stored(texel.add(disk(k, r, search)).add(0.5)).toVar();
        const nearer = float(z.lessThan(distance.sub(bias)));
        const blocks = nearer.mul(float(search.mul(r).lessThanEqual(max(reach(z).mul(BLOCKER_SLACK), 1))));
        blocked.addAssign(nearer);
        blockers.addAssign(blocks);
        blockerSum.addAssign(blocks.mul(z));
      }
      /** The share of `FILTER_TAPS` taps, over a disk `width` texels in radius, that the light reaches. */
      const filter = (width: TslNode) => {
        // The filter compares one receiver distance over a wider patch. On
        // a surface tilted from the light the distance changes across it by
        // the patch radius times the tangent of the tilt.
        const cosine = clamp(dot(normalWorld, d.normalize().negate()), 0.25, 1);
        const tangent = sqrt(float(1).sub(cosine.mul(cosine))).div(cosine);
        const filterBias = bias.add(width.mul(texelWorld).mul(tangent));
        const sum = float(0).toVar();
        for (let k = 0; k < FILTER_TAPS; k++) {
          const at = texel.add(disk(k, Math.sqrt((k + 0.5) / FILTER_TAPS), width)).add(0.5);
          sum.addAssign(pick(stored(at).greaterThanEqual(distance.sub(filterBias)), float(1), float(0)));
        }
        lit.assign(sum.div(FILTER_TAPS));
      };
      If(blockers.greaterThan(0), () => {
        If(blocked.equal(BLOCKER_TAPS), () => {
          // Nothing but casters all around: the fragment is in umbra (a
          // light behind a wall, mostly) and the filter would find the same.
          lit.assign(0);
        }).Else(() => {
          filter(clamp(reach(max(blockerSum.div(blockers), 0.01)), 1, limit));
        });
      });
    });
    lit.assign(mix(float(1), lit, q.w));
  });
  return lit;
}

/**
 * The share of light `index` that reaches the point `world`, from its
 * shadow record (see `omniShadowFactor`): one texel of its cube, unfiltered,
 * for media, where the many points sampled blur the edge themselves.
 */
export function omniShadowAt(shadows: TslNode, atlas: Texture, index: TslNode, world: TslNode): TslNode {
  const base = int(index).mul(3);
  const p: TslNode = shadows.element(base);
  const q: TslNode = shadows.element(base.add(1));
  const lit = float(q.w.greaterThan(-0.5)).toVar();
  If(q.w.greaterThan(0), () => {
    const side: TslNode = q.z;
    const d: TslNode = world.sub(p.xyz).toVar();
    const { face, uv } = cubeLookup(d);
    const last = int(side).sub(1);
    const texel = ivec2(clampInt(int(uv.x.mul(side)), 0, last), clampInt(int(uv.y.mul(side)), 0, last));
    const origin = ivec2(int(q.x).add(face.mod(3).mul(int(side))), int(q.y).add(face.div(3).mul(int(side))));
    const distance: TslNode = d.length().toVar();
    const stored: TslNode = textureLoad(atlas, texel.add(origin)).r.mul(p.w);
    lit.assign(float(stored.greaterThanEqual(distance.sub(distance.mul(1.5).div(side)).sub(0.01))));
    lit.assign(mix(float(1), lit, q.w));
  });
  return lit;
}
