import { describe, expect, it } from 'vitest';
import { PointLight } from 'three/webgpu';
import { shadowDriftOf, shadowNearOf, sourceRadiusOf, updatesAlways } from './lightSettings.js';

describe('per-light shadow settings', () => {
  it('fall back when the light sets nothing', () => {
    const light = new PointLight();
    expect(shadowNearOf(light)).toBeGreaterThan(0);
    expect(shadowNearOf(light)).toBeLessThan(0.5);
    expect(sourceRadiusOf(light, 0.25)).toBe(0.25);
    expect(updatesAlways(light)).toBe(false);
    expect(shadowDriftOf(light)).toBe(0);
  });

  it('are read from the light', () => {
    const light = new PointLight();
    light.userData.shadowNear = 0.75;
    light.userData.sourceRadius = 0;
    light.userData.shadowUpdate = 'always';
    light.userData.shadowDrift = 0.1;
    expect(shadowDriftOf(light)).toBe(0.1);
    expect(shadowNearOf(light)).toBe(0.75);
    // Zero is a setting: a point source for this light.
    expect(sourceRadiusOf(light, 0.25)).toBe(0);
    expect(updatesAlways(light)).toBe(true);
  });

  it('ignore values of the wrong kind', () => {
    const light = new PointLight();
    const unset = shadowNearOf(light);
    light.userData.shadowNear = 'far';
    light.userData.sourceRadius = null;
    light.userData.shadowUpdate = true;
    light.userData.shadowDrift = '1';
    expect(shadowDriftOf(light)).toBe(0);
    expect(shadowNearOf(light)).toBe(unset);
    expect(sourceRadiusOf(light, 0.25)).toBe(0.25);
    expect(updatesAlways(light)).toBe(false);
  });
});
