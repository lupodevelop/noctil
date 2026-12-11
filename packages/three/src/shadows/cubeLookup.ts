import { abs, float, int, max, vec2 } from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';

/**
 * The cube face direction `d` falls on and where, as `faceOf` and `faceUv`
 * find them: `uv` in `[0, 1]` with rows going down.
 *
 * Without branches: TSL turns `select` into `if`, and a lookup made of
 * those diverges and keeps the GPU busy. Each axis's coordinates are worked
 * out and masked by whether it is the major one.
 */
export function cubeLookup(d: TslNode): { face: TslNode; uv: TslNode } {
  const a: TslNode = abs(d).toVar();
  const onX: TslNode = float(a.x.greaterThanEqual(a.y).and(a.x.greaterThanEqual(a.z))).toVar();
  const onY: TslNode = float(1)
    .sub(onX)
    .mul(float(a.y.greaterThanEqual(a.z)))
    .toVar();
  const onZ: TslNode = float(1).sub(onX).sub(onY);
  const negative = (c: TslNode) => float(c.lessThanEqual(0));
  const face = int(
    onX
      .mul(negative(d.x))
      .add(onY.mul(negative(d.y).add(2)))
      .add(onZ.mul(negative(d.z).add(4))),
  );
  // Per axis, (right, up) over depth, from the face axes in `FACES`.
  const [x, y, z] = [max(a.x, 1e-20), max(a.y, 1e-20), max(a.z, 1e-20)];
  const sign = (c: TslNode) => float(1).sub(negative(c).mul(2));
  const u = onX
    .mul(d.z.mul(sign(d.x)).div(x))
    .sub(onY.mul(d.x.div(y)))
    .sub(onZ.mul(d.x.mul(sign(d.z)).div(z)));
  const v = onX
    .mul(d.y.div(x))
    .sub(onY.mul(d.z.mul(sign(d.y)).div(y)))
    .add(onZ.mul(d.y.div(z)));
  return { face, uv: vec2(u.mul(0.5).add(0.5), float(0.5).sub(v.mul(0.5))) };
}
