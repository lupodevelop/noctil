import { float, mix, vec3 } from 'three/tsl';
import type { TslNode } from './tsl.js';

/** Light count shown white. Counts above it are white too. */
export const HEAT_LIMIT = 64;

/**
 * Colours of the light count view, evenly spaced from 0 to `HEAT_LIMIT`:
 * black for none, then blue, cyan, green, yellow, red, and white at the limit.
 */
const STOPS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [0, 0.15, 1],
  [0, 1, 1],
  [0, 1, 0],
  [1, 1, 0],
  [1, 0, 0],
  [1, 1, 1],
];

/** Colour of `count` lights, on the same ramp as `heatNode` in the shaders. */
export function heatColor(count: number): [number, number, number] {
  const t = (Math.min(Math.max(count, 0), HEAT_LIMIT) / HEAT_LIMIT) * (STOPS.length - 1);
  const i = Math.min(Math.floor(t), STOPS.length - 2);
  const f = t - i;
  const a = STOPS[i]!;
  const b = STOPS[i + 1]!;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/** The count whose colour is nearest `rgb`, from 0 to `HEAT_LIMIT`: reads a count view back. */
export function countFromHeat(rgb: readonly number[]): number {
  let best = 0;
  let distance = Infinity;
  for (let n = 0; n <= HEAT_LIMIT; n++) {
    const c = heatColor(n);
    const d = (c[0] - rgb[0]!) ** 2 + (c[1] - rgb[1]!) ** 2 + (c[2] - rgb[2]!) ** 2;
    if (d < distance) {
      distance = d;
      best = n;
    }
  }
  return best;
}

/** `heatColor` of a float count node, in a shader. */
export function heatNode(count: TslNode): TslNode {
  const t: TslNode = float(count).clamp(0, HEAT_LIMIT).div(HEAT_LIMIT).mul(STOPS.length - 1);
  let color: TslNode = vec3(...STOPS[0]!);
  for (let i = 1; i < STOPS.length; i++) color = mix(color, vec3(...STOPS[i]!), t.sub(i - 1).clamp(0, 1));
  return color;
}
