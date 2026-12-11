/** Radical inverse of `index` in `base`: the Halton sequence, in [0, 1). */
function halton(index: number, base: number): number {
  let fraction = 1;
  let result = 0;
  while (index > 0) {
    fraction /= base;
    result += fraction * (index % base);
    index = Math.floor(index / base);
  }
  return result;
}

/**
 * Sub-pixel offset of frame `index`, in render pixels from the pixel centre:
 * the Halton (2, 3) sequence, which keeps any run of consecutive offsets
 * spread over the pixel, repeated every `phases` frames.
 */
export function jitterOffset(index: number, phases: number): [number, number] {
  const k = (index % phases) + 1;
  return [halton(k, 2) - 0.5, halton(k, 3) - 0.5];
}

/**
 * Jitter phases for rendering at `scale` of the output resolution: each
 * render pixel covers 1/scale² output pixels, and every one of them needs
 * samples near its centre within a cycle (eight per render pixel at full
 * scale, as FidelityFX FSR 2 does).
 */
export function jitterPhases(scale: number): number {
  return Math.ceil(8 / (scale * scale));
}
