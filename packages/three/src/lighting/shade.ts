import { RectAreaLight, RectAreaLightNode, TSL, type LightsNode, type NodeBuilder } from 'three/webgpu';
import { If, cameraViewMatrix, clamp, cross, directPointLight, dot, float, int, max, normalView, positionView, smoothstep, sqrt, vec3, vec4 } from 'three/tsl';
import { cutoffWindow } from './cutoff.js';
import { profileAt } from './ies.js';
import type { TslNode } from './tsl.js';

type DirectLight = Parameters<LightsNode['setupDirectLight']>[2];
type RectLight = Parameters<LightsNode['setupDirectRectAreaLight']>[2];

/** Shapes of light a shader shades as such. It leaves out the code of the others. */
export interface LightShapes {
  spots: boolean;
  tubes: boolean;
  rects: boolean;
  /** Spot lights lit by an IES profile. */
  ies: boolean;
}

let ltcSource: RectAreaLightNode | null = null;

/**
 * The tables Three.js shades rect area lights with, in the precision the
 * device filters: taken from a light node of its own, since Three.js keeps
 * them private to it. They are set by `RectAreaLightNode.setLTC`, which
 * Three.js needs called before any rect area light is drawn.
 */
function ltcTables(builder: NodeBuilder): Pick<RectLight, 'ltc_1' | 'ltc_2'> {
  ltcSource ??= new RectAreaLightNode(new RectAreaLight());
  const { ltc_1, ltc_2 } = (ltcSource as unknown as { setupDirectRectArea(builder: NodeBuilder): RectLight }).setupDirectRectArea(builder);
  return { ltc_1, ltc_2 };
}

/**
 * Adds the direct light of packed light `index` (four vec4 per light, see
 * `packLights`) to the fragment, through the same BRDF path Three.js uses.
 * Position and spot axis are in world space, or in camera space when
 * `inViewSpace`. `shadow`, when given, returns the share of the light that
 * reaches the fragment, which scales it. It also gets the light's
 * unshadowed illuminance there (inverse square, spot cone, no angle), to
 * spend less on faint lights.
 * Tube lights are shaded as such only with `shapes.tubes`, as points
 * otherwise, and rect area lights only with `shapes.rects`, which they
 * need: they go through Three.js's own rect area path, and have no shadow.
 * Spot lights with an IES profile take it from `profiles`, a `ProfileAtlas`
 * texture, with `shapes.ies`.
 *
 * A light behind the shading normal is skipped, BRDF and shadow lookup
 * included, for the materials whose every direct term Three.js scales by
 * the clamped N·L (`facingOnly`): it adds exactly nothing there. A light
 * the shadow hides altogether skips its BRDF too.
 */
export function shadePackedLight(
  builder: NodeBuilder,
  owner: LightsNode,
  lights: TslNode,
  index: TslNode,
  inViewSpace = false,
  shadow?: (index: TslNode, illuminance: TslNode) => TslNode,
  shapes: LightShapes = { spots: true, tubes: true, rects: true, ies: false },
  profiles?: TslNode,
  edgeFade = false,
  quadratic = false,
): void {
  const base = int(index).mul(4);
  const a: TslNode = lights.element(base);
  const b: TslNode = lights.element(base.add(1));
  const c: TslNode = lights.element(base.add(2));
  const t: TslNode = lights.element(base.add(3));

  const view: TslNode = cameraViewMatrix;
  const viewPosition = inViewSpace ? a.xyz : view.mul(vec4(a.xyz, 1)).xyz;
  const spotDirection = inViewSpace ? c.xyz : view.mul(vec4(c.xyz, 0)).xyz;
  const tube = inViewSpace ? t.xyz : view.mul(vec4(t.xyz, 0)).xyz;
  if (!shapes.rects) return shadePoint();
  If(b.w.lessThan(0), () => {
    // A rect area light: `spotDirection` is the normal of its back, `tube`
    // half its width. Three.js's own path lights nothing behind it, nor
    // past its range (when a cutoff gave it one) from its farthest corner.
    const toLight = viewPosition.sub(positionView);
    const reach = sqrt(dot(tube, tube)).mul(sqrt(t.w.mul(t.w).add(1)));
    const inRange = a.w.lessThanEqual(0).or(dot(toLight, toLight).lessThan(a.w.add(reach).mul(a.w.add(reach))));
    If(dot(toLight, spotDirection).greaterThan(0).and(inRange), () => {
      const light = {
        lightColor: b.rgb,
        lightPosition: viewPosition,
        halfWidth: tube,
        halfHeight: cross(spotDirection, tube).mul(t.w),
        ...ltcTables(builder),
      } as RectLight;
      (builder as unknown as { lightsNode: LightsNode }).lightsNode.setupDirectRectAreaLight(builder, owner, light);
    });
  }).Else(shadePoint);

  function shadePoint(): void {
    // A tube light is lit by its whole length: the light a surface gets from
    // the part of it in front of the surface (the rest lights nothing there)
    // is the integral over that segment of N·d / |d|³ (Picott 1992), in closed
    // form. Shading takes the point of that segment nearest the fragment as
    // the light's direction (Karis 2013's representative point, for the
    // highlight) and scales the light so the diffuse term gets that integral.
    // Exact for a decay of 2. Other lights have no tube and keep a spread of 1.
    const full = viewPosition.sub(positionView);
    const lightVector: TslNode = full.toVar();
    const spread: TslNode = float(1).toVar();
    // Only tube lights take this branch, and every pixel nearby with them:
    // other lights skip some forty operations they would not use. Without
    // `shapes.tubes` it is left out of the shader, where it costs even untaken.
    // An IES spot light keeps its profile's frame where a tube keeps its half.
    const isTube = shapes.ies ? dot(tube, tube).greaterThan(1e-10).and(t.w.lessThanEqual(0)) : dot(tube, tube).greaterThan(1e-10);
    if (shapes.tubes) If(isTube, () => {
      const length: TslNode = sqrt(dot(tube, tube)).mul(2);
      const end0 = full.sub(tube);
      const end1 = full.add(tube);
      const above0: TslNode = dot(normalView, end0);
      const above1: TslNode = dot(normalView, end1);
      // Where the tube crosses the surface's plane, a little on the front side.
      const crossing = end0.add(end1.sub(end0).mul(above0.div(above0.sub(above1).add(1e-12)).clamp(0, 1)));
      const lift = normalView.mul(length.mul(1e-3));
      const near = above0.lessThan(0).and(above1.greaterThan(0)).select(crossing.add(lift), end0);
      const far = above1.lessThan(0).and(above0.greaterThan(0)).select(crossing.add(lift), end1);
      const centre: TslNode = near.add(far).mul(0.5).toVar();
      const half: TslNode = far.sub(near).mul(0.5).toVar();
      const h: TslNode = sqrt(dot(half, half)).toVar();
      const axis = half.div(max(h, 1e-6));
      const s: TslNode = dot(centre, axis).toVar();
      const r2: TslNode = max(dot(centre, centre).sub(s.mul(s)), 1e-8).toVar();
      lightVector.assign(centre.sub(axis.mul(clamp(s, h.negate(), h))));
      const facing: TslNode = dot(normalView, centre);
      const tilt: TslNode = dot(normalView, axis);
      // ∫ (A + B·x) / ((x + s)² + r²)^(3/2) dx, with y = x + s from s − h to s + h.
      const F = (y: TslNode) => {
        const root = sqrt(y.mul(y).add(r2));
        return facing.sub(tilt.mul(s)).mul(y).div(r2.mul(root)).sub(tilt.div(root));
      };
      const received = F(s.add(h)).sub(F(s.sub(h))).div(length);
      const l2: TslNode = dot(lightVector, lightVector);
      const cosine = max(dot(normalView, lightVector).div(sqrt(l2)), 1e-3);
      spread.assign(received.mul(l2).div(cosine));
    });
    // Points and tubes have a constant cone weight of one. Leave the third
    // packed vector and the direction normalization out of their shader.
    const spot = shapes.spots ? smoothstep(0, 1, dot(lightVector.normalize(), spotDirection).sub(c.w)).toVar() : float(1);
    // Three.js attenuation is exactly zero past the cutoff distance (0 = unbounded),
    // so skipping those lights changes nothing but the cost.
    const inRange = a.w.lessThanEqual(0).or(dot(lightVector, lightVector).lessThan(a.w.mul(a.w)));
    const lit = facingOnly(builder) ? inRange.and(dot(normalView, lightVector).greaterThan(0)) : inRange;
    // Avoid the angle calculations and profile sample for rejected fragments.
    if (shapes.ies && profiles)
      If(t.w.greaterThan(0).and(lit), () => {
        spot.assign(profileAt(profiles, lightVector.normalize(), spotDirection, tube, t.w.sub(1)));
      });

    const shade = (radiant: TslNode) => {
      const window = edgeFade ? cutoffWindow(a.w, t.w, dot(lightVector, lightVector)) : null;
      const color = window ? radiant.mul(spread).mul(window.weight) : radiant.mul(spread);
      // @types/three 0.187 still declares `lightViewPosition`, but the runtime takes `lightVector`.
      const distance = window?.distance ?? a.w;
      const light = quadratic ? inverseSquareLight(color, lightVector, distance) : (directPointLight as unknown as (params: Record<string, unknown>) => DirectLight)({
        color,
        lightVector,
        cutoffDistance: distance,
        decayExponent: b.w,
      });
      (builder as unknown as { lightsNode: LightsNode }).lightsNode.setupDirectLight(builder, owner, light);
    };

    If(shapes.spots ? spot.greaterThan(0).and(lit) : lit, () => {
      if (!shadow) return shade(b.rgb.mul(spot));
      const illuminance = dot(b.rgb, vec3(0.2126, 0.7152, 0.0722))
        .mul(spot)
        .div(max(dot(lightVector, lightVector), 0.01));
      const reaching: TslNode = shadow(index, illuminance).toVar();
      If(reaching.greaterThan(0), () => shade(b.rgb.mul(spot).mul(reaching)));
    });
  }
}

/** Three.js distance attenuation for decay 2. Use d² for both the inverse
 * square and the fourth-power range fade. A zero range is unbounded. */
function inverseSquareLight(color: TslNode, vector: TslNode, range: TslNode): DirectLight {
  const d2: TslNode = dot(vector, vector);
  const falloff = d2.max(0.01).reciprocal();
  const bounded = range.greaterThan(0);
  const fade = d2.div(bounded.select(range.mul(range), 1)).pow2().oneMinus().clamp().pow2();
  return {
    lightDirection: vector.normalize(),
    lightColor: color.mul(bounded.select(falloff.mul(fade), falloff)),
  };
}

/** Makes `setupLights` accumulate direct light the way the built-in nodes expect. */
export function stackDirectLight(builder: NodeBuilder): void {
  // r186 can initialize this normal inside the first light's shadow
  // branch, although the indirect clearcoat term needs it unconditionally.
  if ((builder.context as { lightingModel?: { clearcoat?: boolean } }).lightingModel?.clearcoat) {
    (TSL as { clearcoatNormalView?: typeof normalView }).clearcoatNormalView?.toStack();
  }
  const reflected = (
    builder.context as {
      reflectedLight: {
        directDiffuse: { toStack(): void };
        directSpecular: { toStack(): void };
      };
    }
  ).reflectedLight;
  reflected.directDiffuse.toStack();
  reflected.directSpecular.toStack();
}

/**
 * Whether the material lights nothing from behind its shading normal:
 * standard, physical, Phong and Lambert materials. Clearcoat has a normal
 * of its own, and a toon material's gradient lights the back too.
 */
function facingOnly(builder: NodeBuilder): boolean {
  const m = builder.material as { clearcoat?: number; isMeshStandardMaterial?: boolean; isMeshPhongMaterial?: boolean; isMeshLambertMaterial?: boolean } | null;
  if (!m || (m.clearcoat ?? 0) > 0) return false;
  return m.isMeshStandardMaterial === true || m.isMeshPhongMaterial === true || m.isMeshLambertMaterial === true;
}
