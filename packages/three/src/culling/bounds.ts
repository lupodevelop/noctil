import { clamp, dot, float, floor, int, length, max, select, sqrt, vec3 } from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';

/** Above this radius a light reaches every tile. Avoids infinities on the GPU. */
export const UNBOUNDED_RADIUS = 1e30;

/**
 * The terms of a perspective projection matrix node the tile planes use:
 * clip x = p0·x + p8·z and clip y = p5·y + p9·z, with clip w = -z
 * (three.js matrices are column-major: `element(column).element(row)`).
 */
export function projectionTerms(proj: TslNode): { p0: TslNode; p5: TslNode; p8: TslNode; p9: TslNode } {
  return {
    p0: proj.element(0).element(0),
    p5: proj.element(1).element(1),
    p8: proj.element(2).element(0),
    p9: proj.element(2).element(1),
  };
}

/**
 * Whether a camera-space sphere, centre `c` and radius `r`, reaches in
 * front of the camera and inside the NDC rectangle `[x0, x1] × [y0, y1]`:
 * the plane through the eye and each side of the rectangle has the sphere
 * at most `r` behind it. Same test as `sphere_touches_tile` in noctil-core.
 */
export function sphereTouchesRect(
  { p0, p5, p8, p9 }: ReturnType<typeof projectionTerms>,
  c: TslNode,
  r: TslNode,
  x0: TslNode,
  x1: TslNode,
  y0: TslNode,
  y1: TslNode,
): TslNode {
  const reaches = (a: TslNode, b: TslNode, value: TslNode) => value.greaterThanEqual(r.negate().mul(sqrt(a.mul(a).add(b.mul(b)))));
  return c.z
    .sub(r)
    .lessThan(0)
    .and(reaches(p0, p8.add(x0), p0.mul(c.x).add(p8.add(x0).mul(c.z))))
    .and(reaches(p0, p8.add(x1), p0.mul(c.x).add(p8.add(x1).mul(c.z)).negate()))
    .and(reaches(p5, p9.add(y0), p5.mul(c.y).add(p9.add(y0).mul(c.z))))
    .and(reaches(p5, p9.add(y1), p5.mul(c.y).add(p9.add(y1).mul(c.z)).negate()));
}

/** Points have no axis. Positive tags identify rectangles and IES profiles. */
export function hasCone(spot: TslNode, tag: TslNode): TslNode {
  return length(spot.xyz).greaterThan(0).and(tag.lessThanEqual(0));
}

/** Test the spot cone against the same planes for a tile or the whole screen. */
export function coneTouchesRect(
  { p0, p5, p8, p9 }: ReturnType<typeof projectionTerms>,
  light: TslNode,
  spot: TslNode,
  x0: TslNode,
  x1: TslNode,
  y0: TslNode,
  y1: TslNode,
): TslNode {
  // The packed direction points from the target to the light.
  const scale = length(spot.xyz);
  const axis = spot.xyz.div(scale).negate();
  const cos: TslNode = clamp(spot.w.div(scale), 0, 1);
  const sin = sqrt(float(1).sub(cos.mul(cos)));
  const inside = (n: TslNode) => {
    const len = length(n);
    const along: TslNode = dot(n, axis);
    const most = select(along.greaterThanEqual(cos.mul(len)), len, along.mul(cos).add(sqrt(max(len.mul(len).sub(along.mul(along)), 0)).mul(sin)));
    const at: TslNode = dot(n, light.xyz);
    return max(at, at.add(light.w.mul(most))).greaterThanEqual(0);
  };
  return inside(vec3(0, 0, -1))
    .and(inside(vec3(p0, 0, p8.add(x0))))
    .and(inside(vec3(p0, 0, p8.add(x1)).negate()))
    .and(inside(vec3(0, p5, p9.add(y0))))
    .and(inside(vec3(0, p5, p9.add(y1)).negate()));
}

/** The uniform view-depth bin `depth` falls in between `near` and `far`, clamped to `[0, bins)`, as an int node. */
export function depthBin(depth: TslNode, near: TslNode, far: TslNode, bins: number): TslNode {
  return (clamp as TslNode)(int(floor(depth.sub(near).div(far.sub(near)).mul(bins))), int(0), int(bins - 1));
}
