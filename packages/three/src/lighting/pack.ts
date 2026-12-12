import { Vector3, type PointLight, type RectAreaLight, type SpotLight, type Texture } from 'three/webgpu';

export type PackableLight = PointLight | SpotLight | RectAreaLight;
/** The packed lights that can cast a shadow. */
export type ShadowLight = PointLight | SpotLight;

/** Whether `light` is one that can cast a shadow, and does. */
export function castsShadow(light: PackableLight | undefined): light is ShadowLight {
  return light?.castShadow === true && !('isRectAreaLight' in light);
}

/** Four vec4 per light: position and range, radiant color and decay, spot term, half tube. */
export const FLOATS_PER_LIGHT = 16;

/**
 * Writes the shading data of each light into `out`, in input order. Throws a
 * RangeError when `out` cannot hold every light.
 *
 * Spot attenuation `smoothstep(coneCos, penumbraCos, dot(-L, axis))` is
 * stored as a scaled direction `d` and offset `o`, so the shader evaluates
 * `smoothstep(0, 1, dot(L, d) - o)` with L the unit vector from the surface to
 * the light. Point lights store `d = 0, o = -1`, which always gives 1.
 *
 * A point light with `userData.tubeLength` (world units) is a tube light:
 * its light comes from a segment that long along its local x axis, centred
 * on it. The fourth vec4 holds half the segment, in world space. It is zero
 * for every other light.
 *
 * A rect area light has a decay of -1. Its third vec4 holds the unit normal
 * of its back (it lights only the side its local -z faces) and 0, and its
 * fourth half its width along its local x, with height over width in w:
 * half its height is `cross(back, halfWidth) · w`. It has no range, as in
 * Three.js. Every light reaches `|halfWidth| · √(1 + w²)` past its range:
 * half the tube, half the rect's diagonal, or nothing.
 *
 * A spot light with an IES profile (`iesMap`) is lit by the profile alone,
 * every way, as Three.js lights it: its third vec4 holds the unit normal of
 * its back and -1, so culling bounds it by its whole range. Its fourth
 * holds the side axis of its shadow camera, from which the profile turns,
 * scaled to the camera frame's height over width, and in w the profile's
 * layer plus 1 (`layerOf`). w is 0 for every other spot light.
 */
export function packLights(lights: readonly PackableLight[], out: Float32Array, layerOf: (profile: Texture) => number = () => 0): void {
  if (out.length < lights.length * FLOATS_PER_LIGHT) {
    // Stryker disable next-line StringLiteral: message text only
    throw new RangeError('packLights: output buffer too small for the lights');
  }

  // Runs every frame for every light: plain indexed writes, no allocation.
  for (let i = 0, o = 0; i < lights.length; i++, o += FLOATS_PER_LIGHT) {
    const light = lights[i]!;
    const m = light.matrixWorld.elements;
    const x = m[12]!,
      y = m[13]!,
      z = m[14]!;
    const { color, intensity } = light;
    if ('isRectAreaLight' in light) {
      packRect(light, m, out, o);
      continue;
    }
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 3] = light.distance;
    out[o + 4] = color.r * intensity;
    out[o + 5] = color.g * intensity;
    out[o + 6] = color.b * intensity;
    out[o + 7] = light.decay;

    if ('isSpotLight' in light) {
      const coneCos = Math.cos(light.angle);
      const penumbraCos = Math.cos(light.angle * (1 - light.penumbra));
      const scale = 1 / Math.max(penumbraCos - coneCos, 1e-4);
      const t = light.target.matrixWorld.elements;
      const ax = x - t[12]!,
        ay = y - t[13]!,
        az = z - t[14]!;
      const profile = (light as SpotLight & { iesMap?: Texture | null }).iesMap;
      if (profile) {
        packProfile(light, profile, out, o, 1 / Math.hypot(ax, ay, az), layerOf);
        continue;
      }
      const k = scale / Math.hypot(ax, ay, az);
      out[o + 8] = ax * k;
      out[o + 9] = ay * k;
      out[o + 10] = az * k;
      out[o + 11] = coneCos * scale;
      out[o + 12] = 0;
      out[o + 13] = 0;
      out[o + 14] = 0;
    } else {
      out[o + 8] = 0;
      out[o + 9] = 0;
      out[o + 10] = 0;
      out[o + 11] = -1;
      // Half the tube along the light's x axis: the matrix's first column, scaled.
      const tube = light.userData.tubeLength;
      const half = typeof tube === 'number' ? tube / 2 / Math.hypot(m[0]!, m[1]!, m[2]!) : 0;
      out[o + 12] = m[0]! * half;
      out[o + 13] = m[1]! * half;
      out[o + 14] = m[2]! * half;
    }
    out[o + 15] = 0;
  }
}

const _side = new Vector3();

/** Writes the spot term and profile frame of an IES spot light. `toUnit` is 1 over the distance from its target to the light. */
function packProfile(light: SpotLight, profile: Texture, out: Float32Array, o: number, toUnit: number, layerOf: (profile: Texture) => number): void {
  const m = light.matrixWorld.elements;
  const t = light.target.matrixWorld.elements;
  out[o + 8] = (m[12]! - t[12]!) * toUnit;
  out[o + 9] = (m[13]! - t[13]!) * toUnit;
  out[o + 10] = (m[14]! - t[14]!) * toUnit;
  out[o + 11] = -1;
  // Three.js turns the profile with the light's shadow camera, which it
  // keeps in step with the light every frame.
  light.shadow.updateMatrices(light);
  const camera = light.shadow.camera;
  const p = camera.projectionMatrix.elements;
  _side.setFromMatrixColumn(camera.matrixWorld, 0).normalize().multiplyScalar(p[0]! / p[5]!);
  out[o + 12] = _side.x;
  out[o + 13] = _side.y;
  out[o + 14] = _side.z;
  out[o + 15] = layerOf(profile) + 1;
}

function packRect(light: RectAreaLight, m: ArrayLike<number>, out: Float32Array, o: number): void {
  const { color, intensity, width, height } = light;
  out[o] = m[12]!;
  out[o + 1] = m[13]!;
  out[o + 2] = m[14]!;
  out[o + 3] = 0;
  out[o + 4] = color.r * intensity;
  out[o + 5] = color.g * intensity;
  out[o + 6] = color.b * intensity;
  out[o + 7] = -1;
  // Local +z, the side it does not light. Three.js takes the rect's height
  // along local +y and the shader rebuilds it as back × width: in a mirrored
  // (left-handed) frame that needs, and Three.js lights, the other side.
  // Stryker disable next-line EqualityOperator: a flat frame (determinant 0) has no side to light
  const back = (light.matrixWorld.determinant() < 0 ? -1 : 1) / Math.hypot(m[8]!, m[9]!, m[10]!);
  out[o + 8] = m[8]! * back;
  out[o + 9] = m[9]! * back;
  out[o + 10] = m[10]! * back;
  out[o + 11] = 0;
  const half = width / 2 / Math.hypot(m[0]!, m[1]!, m[2]!);
  out[o + 12] = m[0]! * half;
  out[o + 13] = m[1]! * half;
  out[o + 14] = m[2]! * half;
  out[o + 15] = width > 0 ? height / width : 0;
}

/**
 * Shortens the range of the first `count` packed lights to where their
 * illuminance, luminance over distance to the decay, falls under `cutoff`,
 * as engines size a light's influence from its intensity: a light that
 * reaches fewer pixels costs fewer. A range already shorter stays, as do
 * lights with no falloff, and a cutoff of 0 changes nothing. Units are those
 * of the lights' intensity over squared distance. A rect area light falls
 * off as a point light of its radiance times its area.
 */
export function limitReach(packed: Float32Array, count: number, cutoff: number, edgeFade = false): void {
  if (cutoff <= 0) return;
  for (let o = 0; o < count * FLOATS_PER_LIGHT; o += FLOATS_PER_LIGHT) {
    const rect = packed[o + 7]! < 0;
    const decay = rect ? 2 : packed[o + 7]!;
    if (decay <= 0) continue;
    const half2 = rect ? packed[o + 12]! ** 2 + packed[o + 13]! ** 2 + packed[o + 14]! ** 2 : 0;
    const area = rect ? 4 * half2 * packed[o + 15]! : 1;
    const luminance = (0.2126 * packed[o + 4]! + 0.7152 * packed[o + 5]! + 0.0722 * packed[o + 6]!) * area;
    // Never 0, which means unbounded.
    const power = luminance / cutoff;
    const reach = Math.max(decay === 2 ? Math.sqrt(power) : power ** (1 / decay), 1e-6);
    const range = packed[o + 3]!;
    if (range > 0 && range <= reach) continue;
    packed[o + 3] = reach;
    // Plain points and spots have a spare fourth vector. Preserve the
    // original attenuation without changing the culling sphere. Tubes,
    // rectangles and IES profiles use these slots for their geometry.
    if (edgeFade && range > 0 && packed[o + 12] === 0 && packed[o + 13] === 0 && packed[o + 14] === 0 && packed[o + 15] === 0) {
      packed[o + 15] = -reach / range;
    }
  }
}
