import { describe, expect, it } from 'vitest';
import * as main from './index.js';
import * as extras from './extras.js';

// The values each entry point exports. A change here changes the public
// API: from 1.0 on, removing or renaming a name needs a major version.
describe('public API', () => {
  it('keeps the main entry point to lights, shadows and quality', () => {
    expect(Object.keys(main).sort()).toEqual(
      ['LightBudget', 'LightField', 'NoctilLighting', 'QUALITY_LEVELS', 'QUALITY_ORDER', 'ResolutionBudget', 'SHADOW_LAYER', 'loadWasm', 'pickQuality', 'readCapabilities'].sort(),
    );
  });

  it('keeps the experimental helpers apart', () => {
    expect(Object.keys(extras).sort()).toEqual(
      ['IrradianceProbes', 'MAX_PLUMES', 'TemporalUpscaleNode', 'VolumetricFogNode', 'batchStatic', 'bundleStatic', 'freeUploadedGeometry', 'scenePasses', 'temporalUpscale', 'volumetricFog'].sort(),
    );
  });

  it('shares nothing between the two', () => {
    expect(Object.keys(main).filter((name) => name in extras)).toEqual([]);
  });
});
