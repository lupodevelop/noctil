import { afterEach, describe, expect, it, vi } from 'vitest';
import { QUALITY_LEVELS, liveLimits, pickBinning, pickQuality, qualityDefaults, readDeviceHints } from './quality.js';

const desktop = { mobile: false, cores: 10, memory: 16 };

describe('quality levels', () => {
  it('ask for less on each level down', () => {
    const [low, medium, high] = (['low', 'medium', 'high'] as const).map((q) => QUALITY_LEVELS[q]);
    for (const [less, more] of [[low!, medium!], [medium!, high!]] as const) {
      expect(less.maxLights).toBeLessThan(more.maxLights);
      expect(less.shadows.facesPerFrame).toBeLessThan(more.shadows.facesPerFrame);
      expect(less.shadows.movingFacesPerFrame).toBeLessThan(more.shadows.movingFacesPerFrame);
      expect(less.shadows.atlasSize * less.shadows.maxSlot).toBeLessThan(more.shadows.atlasSize * more.shadows.maxSlot);
    }
  });

  it('keep the shadow atlas within 16 MB on low', () => {
    // R16F atlas plus its cache copy, two bytes a texel each.
    expect(QUALITY_LEVELS.low.shadows.atlasSize ** 2 * 2 * 2).toBeLessThanOrEqual(16 * 2 ** 20);
  });
});

describe('pickQuality', () => {
  it('takes high on a capable desktop', () => {
    expect(pickQuality(desktop)).toBe('high');
  });

  it('takes low on phones and tablets', () => {
    expect(pickQuality({ ...desktop, mobile: true })).toBe('low');
  });

  it('takes medium on a desktop with four cores or fewer', () => {
    expect(pickQuality({ ...desktop, cores: 4 })).toBe('medium');
    expect(pickQuality({ ...desktop, cores: 5 })).toBe('high');
  });

  it('takes medium on a desktop with 4 GB or less', () => {
    expect(pickQuality({ ...desktop, memory: 4 })).toBe('medium');
    expect(pickQuality({ ...desktop, memory: 8 })).toBe('high');
  });

  it('trusts a desktop that tells nothing', () => {
    expect(pickQuality({ mobile: false })).toBe('high');
  });
});

describe('qualityDefaults', () => {
  it('fills what the options leave out from the level', () => {
    const merged = qualityDefaults('low', { maxLights: 2000, shadows: { sourceRadius: 0.1 } });
    expect(merged.maxLights).toBe(2000);
    expect(merged.shadows).toEqual({ ...QUALITY_LEVELS.low.shadows, sourceRadius: 0.1 });
  });

  it('keeps shadows off when the options turn them off', () => {
    expect(qualityDefaults('high', { shadows: false }).shadows).toBe(false);
  });

  it('reads the device when asked for auto', () => {
    expect(qualityDefaults('auto', {}, { mobile: true }).maxLights).toBe(QUALITY_LEVELS.low.maxLights);
  });
});

describe('pickBinning', () => {
  it('bins on the CPU up to 8192 lights, on the GPU beyond', () => {
    expect(pickBinning(8192)).toBe('cpu');
    expect(pickBinning(8193)).toBe('gpu');
  });
});

describe('readDeviceHints', () => {
  afterEach(() => vi.unstubAllGlobals());
  const browser = (fields: Record<string, unknown>) => vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', maxTouchPoints: 0, hardwareConcurrency: 8, ...fields });

  it('takes the browser at its word when it says whether it is mobile', () => {
    browser({ userAgentData: { mobile: true } });
    expect(readDeviceHints().mobile).toBe(true);
    browser({ userAgent: 'iPhone', userAgentData: { mobile: false } });
    expect(readDeviceHints().mobile).toBe(false);
  });

  it('reads phones and tablets from the user agent otherwise', () => {
    for (const userAgent of ['Linux; Android 15', 'iPhone; CPU iPhone OS 18', 'iPad; CPU OS 18', 'Mobile Safari']) {
      browser({ userAgent });
      expect(readDeviceHints().mobile).toBe(true);
    }
    browser({});
    expect(readDeviceHints().mobile).toBe(false);
  });

  it('tells an iPad posing as a Mac by its touch screen', () => {
    browser({ userAgent: 'Macintosh; Intel Mac OS X 10_15_7', maxTouchPoints: 5 });
    expect(readDeviceHints().mobile).toBe(true);
    browser({ userAgent: 'Macintosh; Intel Mac OS X 10_15_7', maxTouchPoints: 1 });
    expect(readDeviceHints().mobile).toBe(false);
    browser({ maxTouchPoints: 5 });
    expect(readDeviceHints().mobile).toBe(false);
  });

  it('passes on cores and memory as given', () => {
    browser({ hardwareConcurrency: 6, deviceMemory: 4 });
    expect(readDeviceHints()).toEqual({ mobile: false, cores: 6, memory: 4 });
    browser({ hardwareConcurrency: 6 });
    expect(readDeviceHints()).toEqual({ mobile: false, cores: 6 });
  });

  it('assumes a desktop without a navigator', () => {
    vi.stubGlobal('navigator', undefined);
    expect(readDeviceHints()).toEqual({ mobile: false });
  });

  it('lowers the live limits to a level, never above what was built', () => {
    const built = { maxLights: 2000, shadows: { facesPerFrame: 6, movingFacesPerFrame: 30, maxSlot: 1024 } };
    expect(liveLimits(built, 'high', 'low')).toEqual({ maxLights: 256, shadows: { facesPerFrame: 4, movingFacesPerFrame: 8, maxSlot: 512 } });
    expect(liveLimits(built, 'high', 'medium')).toEqual({ maxLights: 512, shadows: { facesPerFrame: 6, movingFacesPerFrame: 16, maxSlot: 512 } });
    expect(liveLimits(built, 'high', 'high')).toEqual({ maxLights: 2000, shadows: { facesPerFrame: 6, movingFacesPerFrame: 30, maxSlot: 1024 } });
    expect(liveLimits({ maxLights: 100, shadows: false }, 'high', 'medium')).toEqual({ maxLights: 100, shadows: false });
  });
});
