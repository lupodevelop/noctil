import { describe, expect, it } from 'vitest';
import { DataTexture, HalfFloatType, IESSpotLight, RedFormat } from 'three/webgpu';
import { MAX_PROFILES, PROFILE_COLUMNS } from './profiles.js';
import { ReferenceLightsNode } from './ReferenceLightsNode.js';

const profile = () => new DataTexture(new Uint16Array(PROFILE_COLUMNS), PROFILE_COLUMNS, 1, RedFormat, HalfFloatType);

function lit(profiles: DataTexture[]): IESSpotLight[] {
  return profiles.map((p) => {
    const light = new IESSpotLight(0xffffff, 10, 5);
    light.iesMap = p;
    return light;
  });
}

describe('lights with IES profiles', () => {
  it('leave to Three.js the lights whose profile would not fit in a texture array', () => {
    const profiles = Array.from({ length: MAX_PROFILES + 1 }, profile);
    const lights = lit(profiles);
    const node = new ReferenceLightsNode(4096, () => [], 0).setLights(lights) as unknown as { handled: unknown[]; builtin: unknown[] };
    expect(node.handled).toHaveLength(MAX_PROFILES);
    expect(node.builtin).toEqual([lights[MAX_PROFILES]]);
  });

  it('take every light that shares a profile already in the atlas', () => {
    const profiles = Array.from({ length: MAX_PROFILES }, profile);
    const lights = lit([...profiles, profiles[0]!]);
    const node = new ReferenceLightsNode(4096, () => [], 0).setLights(lights) as unknown as { handled: unknown[]; builtin: unknown[] };
    expect(node.handled).toHaveLength(MAX_PROFILES + 1);
    expect(node.builtin).toHaveLength(0);
  });
});
