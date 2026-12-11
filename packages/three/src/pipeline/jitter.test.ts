import { describe, expect, it } from 'vitest';
import { jitterOffset, jitterPhases } from './jitter.js';

describe('jitterPhases', () => {
  it('grows as the render scale shrinks, so each output pixel still gets samples', () => {
    const scales = [1, 0.9, 0.75, 0.6, 0.5, 0.4];
    const phases = scales.map(jitterPhases);
    for (let i = 1; i < phases.length; i++) expect(phases[i]).toBeGreaterThanOrEqual(phases[i - 1]!);
  });

  it('gives every output pixel several samples per cycle', () => {
    for (const scale of [1, 0.75, 0.5, 0.33]) {
      const outputPixelsPerRenderPixel = 1 / (scale * scale);
      expect(jitterPhases(scale) / outputPixelsPerRenderPixel).toBeGreaterThanOrEqual(4);
    }
  });
});

describe('jitterOffset', () => {
  it('stays within half a render pixel of the pixel centre', () => {
    for (let i = 0; i < 64; i++) {
      const [x, y] = jitterOffset(i, 64);
      expect(Math.abs(x)).toBeLessThan(0.5);
      expect(Math.abs(y)).toBeLessThan(0.5);
    }
  });

  it('repeats after the given number of phases', () => {
    expect(jitterOffset(3, 16)).toEqual(jitterOffset(19, 16));
  });

  it('covers the pixel evenly: no repeated offset and a centred mean over a cycle', () => {
    const length = 32;
    const offsets = Array.from({ length }, (_, i) => jitterOffset(i, length));
    expect(new Set(offsets.map((o) => o.join())).size).toBe(length);
    const mean = offsets.reduce((m, [x, y]) => [m[0]! + x / length, m[1]! + y / length], [0, 0]);
    expect(Math.abs(mean[0]!)).toBeLessThan(0.05);
    expect(Math.abs(mean[1]!)).toBeLessThan(0.05);
  });

  it('spreads the first few phases apart, so a short cycle still covers the pixel', () => {
    const first = Array.from({ length: 4 }, (_, i) => jitterOffset(i, 16));
    for (let i = 0; i < first.length; i++)
      for (let j = i + 1; j < first.length; j++)
        expect(Math.hypot(first[i]![0] - first[j]![0], first[i]![1] - first[j]![1])).toBeGreaterThan(0.2);
  });
});
