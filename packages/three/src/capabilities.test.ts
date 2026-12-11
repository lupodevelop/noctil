import { describe, expect, it } from 'vitest';
import { readCapabilities, type DeviceLike } from './capabilities.js';

const baseLimits = {
  maxStorageBuffersPerShaderStage: 8,
  maxStorageBufferBindingSize: 134_217_728,
  maxTextureDimension2D: 8192,
};

function device(features: string[], limits: Record<string, number | undefined> = {}): DeviceLike {
  return {
    features: new Set(features),
    limits: { ...baseLimits, ...limits },
  } as unknown as DeviceLike;
}

describe('readCapabilities', () => {
  it.each([
    ['shader-f16', 'shaderF16'],
    ['subgroups', 'subgroups'],
    ['timestamp-query', 'timestampQuery'],
  ] as const)('reports %s only when the device has it', (feature, key) => {
    expect(readCapabilities(device([feature]))[key]).toBe(true);
    expect(readCapabilities(device([]))[key]).toBe(false);
  });

  it('is core when the device has core-features-and-limits', () => {
    const caps = readCapabilities(device(['core-features-and-limits'], { maxStorageBuffersInFragmentStage: 8 }));
    expect(caps.featureLevel).toBe('core');
  });

  it('is compatibility when the device knows per-stage limits but lacks the core feature', () => {
    const caps = readCapabilities(device([], { maxStorageBuffersInFragmentStage: 4 }));
    expect(caps.featureLevel).toBe('compatibility');
  });

  it('is core on implementations that predate compatibility mode', () => {
    expect(readCapabilities(device([])).featureLevel).toBe('core');
  });

  it('uses the fragment-stage storage buffer limit when present', () => {
    const caps = readCapabilities(device([], { maxStorageBuffersInFragmentStage: 3 }));
    expect(caps.maxStorageBuffersInFragmentStage).toBe(3);
  });

  it('falls back to the per-stage limit when the fragment-stage limit is missing', () => {
    const caps = readCapabilities(device([], { maxStorageBuffersPerShaderStage: 10 }));
    expect(caps.maxStorageBuffersInFragmentStage).toBe(10);
  });

  it('copies buffer and texture limits from the device', () => {
    const caps = readCapabilities(device([], { maxStorageBufferBindingSize: 1024, maxTextureDimension2D: 4096 }));
    expect(caps.maxStorageBufferBindingSize).toBe(1024);
    expect(caps.maxTextureDimension2D).toBe(4096);
  });
});
