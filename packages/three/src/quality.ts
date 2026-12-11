import type { OmniShadowOptions } from './shadows/OmniShadows.js';

export type Quality = 'low' | 'medium' | 'high';

export interface QualityLevel {
  maxLights: number;
  shadows: Pick<OmniShadowOptions, 'atlasSize' | 'maxSlot' | 'facesPerFrame' | 'movingFacesPerFrame'>;
}

/**
 * What each level sets. The shadow atlas is R16F and keeps a cache copy as
 * large: 16 MB in all at 2048, 64 MB at 4096.
 */
export const QUALITY_LEVELS: Readonly<Record<Quality, QualityLevel>> = {
  low: { maxLights: 256, shadows: { atlasSize: 2048, maxSlot: 512, facesPerFrame: 4, movingFacesPerFrame: 8 } },
  medium: { maxLights: 512, shadows: { atlasSize: 4096, maxSlot: 512, facesPerFrame: 8, movingFacesPerFrame: 16 } },
  high: { maxLights: 1024, shadows: { atlasSize: 4096, maxSlot: 1024, facesPerFrame: 12, movingFacesPerFrame: 24 } },
};

/** Levels from the lowest up. */
export const QUALITY_ORDER: readonly Quality[] = ['low', 'medium', 'high'];

type Built = { maxLights: number; shadows: Partial<OmniShadowOptions> | false };
type LiveShadowKey = 'maxSlot' | 'facesPerFrame' | 'movingFacesPerFrame';
type Live = { maxLights: number; shadows: Pick<OmniShadowOptions, LiveShadowKey> | false };

/**
 * What lighting built with `built` at level `builtAt` uses at `level` while
 * running: what it was built with at `builtAt`, and below it the level's
 * lights, faces per frame and largest slot, never more than built. The
 * atlas and the buffers keep their built size.
 */
export function liveLimits(built: Built, builtAt: Quality, level: Quality): Live {
  const { maxLights, shadows } = QUALITY_LEVELS[level];
  const own = (key: LiveShadowKey) => (built.shadows as Partial<OmniShadowOptions>)[key] ?? Infinity;
  const at = (key: LiveShadowKey) => (level === builtAt ? own(key) : Math.min(shadows[key], own(key)));
  return {
    maxLights: level === builtAt ? built.maxLights : Math.min(maxLights, built.maxLights),
    shadows: built.shadows && { facesPerFrame: at('facesPerFrame'), movingFacesPerFrame: at('movingFacesPerFrame'), maxSlot: at('maxSlot') },
  };
}

/** What the browser tells about the device. */
export interface DeviceHints {
  /** A phone or tablet. */
  mobile: boolean;
  /** Logical processors (`navigator.hardwareConcurrency`). */
  cores?: number;
  /** Memory in GB, rounded down by the browser (`navigator.deviceMemory`, Chromium only). */
  memory?: number;
}

/**
 * The level for a device, chosen once: low on phones and tablets, medium on
 * desktops with four cores or 4 GB at most, high otherwise.
 */
export function pickQuality({ mobile, cores = Infinity, memory = Infinity }: DeviceHints): Quality {
  if (mobile) return 'low';
  return cores <= 4 || memory <= 4 ? 'medium' : 'high';
}

/** Hints from `navigator`. An iPad passes for a Mac but has a touch screen. */
export function readDeviceHints(): DeviceHints {
  const nav = (globalThis as { navigator?: Navigator & { userAgentData?: { mobile?: boolean }; deviceMemory?: number } }).navigator;
  if (!nav) return { mobile: false };
  const touchMac = /Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1;
  const mobile = nav.userAgentData?.mobile ?? (/Android|iPhone|iPad|iPod|Mobile/.test(nav.userAgent) || touchMac);
  return { mobile, cores: nav.hardwareConcurrency, ...(nav.deviceMemory !== undefined && { memory: nav.deviceMemory }) };
}

/** `options` with what they leave out taken from `quality`. `auto` picks the level from `hints`. */
export function qualityDefaults<T extends { maxLights?: number | undefined; shadows?: Partial<OmniShadowOptions> | false | undefined }>(
  quality: Quality | 'auto',
  options: T,
  hints: DeviceHints = readDeviceHints(),
): T & { maxLights: number; shadows: Partial<OmniShadowOptions> | false } {
  const level = QUALITY_LEVELS[quality === 'auto' ? pickQuality(hints) : quality];
  return {
    ...options,
    maxLights: options.maxLights ?? level.maxLights,
    shadows: options.shadows === false ? false : { ...level.shadows, ...options.shadows },
  };
}

/**
 * Where lights are binned when left to noctil. Measured on a scene of many
 * lights, the compute passes cost the GPU about 0.3 ms more up to 8192
 * lights and save the CPU little. Beyond that, with lights in fields, they
 * leave the CPU nearly free.
 */
export function pickBinning(maxLights: number): 'cpu' | 'gpu' {
  return maxLights > 8192 ? 'gpu' : 'cpu';
}
