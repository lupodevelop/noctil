// Helpers around the lighting: scene preparation, passes, upscaling, fog
// and probes. Experimental: they may change in any minor version.
export { batchStatic } from './scene/batchStatic.js';
export type { BatchStaticOptions, BatchStaticResult } from './scene/batchStatic.js';
export { bundleStatic } from './scene/bundleStatic.js';
export type { BundleStaticResult } from './scene/bundleStatic.js';
export { freeUploadedGeometry } from './scene/freeUploaded.js';
export { scenePasses } from './pipeline/scenePasses.js';
export type { ScenePasses } from './pipeline/scenePasses.js';
export { TemporalUpscaleNode, temporalUpscale } from './pipeline/TemporalUpscale.js';
export { IrradianceProbes } from './gi/IrradianceProbes.js';
export type { IrradianceProbeOptions } from './gi/IrradianceProbes.js';
export { MAX_PLUMES, VolumetricFogNode, volumetricFog } from './volume/VolumetricFog.js';
export type { FogPlume, VolumetricFogOptions } from './volume/VolumetricFog.js';
