import type { Light } from 'three/webgpu';

/** Shadow settings of one light, set on `light.userData` and read every frame. */
export interface LightShadowSettings {
  /**
   * Casters nearer the light than this cast no shadow (0.05 by default),
   * which leaves out the parts of a lamp around its light.
   */
  shadowNear?: number;
  /** Radius of the light's emitter in world units. Overrides the `sourceRadius` option. */
  sourceRadius?: number;
  /** `always` renders the light's shadow every frame, outside the per-frame budget. */
  shadowUpdate?: 'always';
  /**
   * How far the light may move from where its shadow was rendered before
   * the still casters are rendered again, in world units (0 by default).
   * Meanwhile their shadows keep their place, off by at most this over
   * their distance from the light, and moving casters are drawn from where
   * the light is. For a light that sways or trembles: it then costs a frame
   * only the casters that move.
   */
  shadowDrift?: number;
}

const NEAR = 0.05;

const settings = (light: Light) => light.userData as LightShadowSettings;

const numberOr = (value: unknown, fallback: number): number => (typeof value === 'number' ? value : fallback);

export const shadowNearOf = (light: Light): number => numberOr(settings(light).shadowNear, NEAR);

export const sourceRadiusOf = (light: Light, fallback: number): number => numberOr(settings(light).sourceRadius, fallback);

export const updatesAlways = (light: Light): boolean => settings(light).shadowUpdate === 'always';

export const shadowDriftOf = (light: Light): number => numberOr(settings(light).shadowDrift, 0);
