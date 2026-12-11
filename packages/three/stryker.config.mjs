/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  // The modules that build shaders or render need a GPU. The browser tests
  // (`test:gpu`) cover them, and Stryker runs the Node tests only. Add them
  // back once Stryker runs the browser tests too.
  mutate: [
    'src/**/*.ts',
    '!src/**/*.test.ts',
    '!src/**/*.bench.ts',
    '!src/test/**',
    '!src/lighting/NoctilLighting.ts',
    '!src/lighting/PackedLightsNode.ts',
    '!src/lighting/ReferenceLightsNode.ts',
    '!src/lighting/TiledLightsNode.ts',
    '!src/lighting/lightWalk.ts',
    '!src/lighting/shade.ts',
    '!src/lighting/subgroup.ts',
    '!src/lighting/tsl.ts',
    '!src/culling/TileMasks.ts',
    '!src/culling/GpuBinner.ts',
    '!src/shadows/AtlasTextures.ts',
    '!src/shadows/DistanceMaterials.ts',
    '!src/shadows/OmniShadows.ts',
    '!src/shadows/cubeLookup.ts',
    '!src/shadows/omniShadowNode.ts',
    '!src/pipeline/NestedRender.ts',
    '!src/pipeline/TemporalUpscale.ts',
    '!src/gi/IrradianceProbes.ts',
  ],
  reporters: ['clear-text', 'progress', 'html'],
  thresholds: { high: 90, low: 80, break: 80 },
  // Stryker rewrites tsconfig paths that leave the sandbox through the
  // TypeScript JS API, which TypeScript 7 no longer has. This tsconfig has
  // no such paths, so the rewrite is skipped by pointing at no file. Drop
  // this once Stryker supports TypeScript 7.
  tsconfigFile: 'no-tsconfig-for-stryker.json',
};
