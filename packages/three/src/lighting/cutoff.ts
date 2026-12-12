import { clamp, max, smoothstep } from 'three/tsl';
import type { TslNode } from './tsl.js';

/** The shortened sphere still bounds every contribution. Keep the original
 * distance attenuation inside it, fading out over at most the last 20% of
 * the radius. Narrow that fade continuously as the two ranges coincide. */
export function cutoffWindow(reach: TslNode, tag: TslNode, distance2: TslNode) {
  // A negative tag stores minus the ratio of shortened to original range.
  const shortened = tag.lessThan(0);
  const width = clamp(tag.add(1), 1e-5, 0.36);
  const left = reach.mul(reach).sub(distance2);
  const fade = smoothstep(0, max(reach.mul(reach).mul(width), 1e-20), left);
  return {
    distance: reach.div(shortened.select(tag.negate(), 1)),
    weight: shortened.select(fade, 1),
  };
}
