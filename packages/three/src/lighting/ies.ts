import { REVISION } from 'three/webgpu';
import { acos, atan, clamp, cross, dot, int, normalize, vec2 } from 'three/tsl';
import { PROFILE_COLUMNS, PROFILE_ROWS } from './profiles.js';
import type { TslNode } from './tsl.js';

/**
 * Share of an IES spot light's intensity that leaves toward the point seen
 * along `toLight` (unit, from the point to the light), as Three.js reads its
 * profile: the angle off the light's axis, and the turn round it in the
 * frame of its shadow camera. `back` is the light's unit back normal, `side`
 * the camera's side scaled as packed (see `packLights`), and `layer` the
 * profile's layer in `profiles`, a `ProfileAtlas` texture.
 */
export function profileAt(profiles: TslNode, toLight: TslNode, back: TslNode, side: TslNode, layer: TslNode): TslNode {
  // r186 samples at v=0 and uses the full width, without a texel inset.
  if (REVISION === '186') {
    const tilt = acos(clamp(dot(toLight, back), -1, 1)).div(Math.PI);
    return profiles.sample(vec2(tilt, 0)).depth(int(layer)).level(0).r;
  }
  const away = toLight.negate();
  // Clip w of the shadow camera, which looks down its -z: the back.
  const w = dot(away, back).negate();
  const unitSide: TslNode = normalize(side);
  const up = cross(back, unitSide);
  const turn = atan(dot(away, up).div(w), dot(away, side).div(w));
  const insetX = 0.5 / PROFILE_COLUMNS;
  const tilt = acos(clamp(dot(toLight, back), -1, 1))
    .div(Math.PI)
    .mul(1 - 2 * insetX)
    .add(insetX);
  const round = turn.add(Math.PI).div(2 * Math.PI).add(0.5 / PROFILE_ROWS);
  return profiles.sample(vec2(tilt, round)).depth(int(layer)).level(0).r;
}
