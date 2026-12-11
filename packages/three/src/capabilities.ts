export type FeatureLevel = 'core' | 'compatibility';

export interface Capabilities {
  featureLevel: FeatureLevel;
  shaderF16: boolean;
  subgroups: boolean;
  timestampQuery: boolean;
  maxStorageBuffersInFragmentStage: number;
  maxStorageBufferBindingSize: number;
  maxTextureDimension2D: number;
}

export type DeviceLike = Pick<GPUDevice, 'features' | 'limits'>;

/**
 * Reads what a WebGPU device offers, as noctil needs it.
 *
 * Feature level: a device without `core-features-and-limits` is in
 * compatibility mode only if the implementation knows compatibility mode,
 * which it shows by exposing the per-stage limits. Older implementations
 * (and browsers that only ship core, such as Safari) lack both and are core.
 */
export function readCapabilities(device: DeviceLike): Capabilities {
  const { features, limits } = device;
  const fragmentStorageBuffers = limits.maxStorageBuffersInFragmentStage;
  const knowsCompatibility = fragmentStorageBuffers !== undefined;

  return {
    featureLevel:
      knowsCompatibility && !features.has('core-features-and-limits') ? 'compatibility' : 'core',
    shaderF16: features.has('shader-f16'),
    subgroups: features.has('subgroups'),
    timestampQuery: features.has('timestamp-query'),
    maxStorageBuffersInFragmentStage: fragmentStorageBuffers ?? limits.maxStorageBuffersPerShaderStage,
    maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
    maxTextureDimension2D: limits.maxTextureDimension2D,
  };
}
