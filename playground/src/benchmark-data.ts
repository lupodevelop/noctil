export const settings = { width: 780, height: 1398, seed: 1, warmup: 60, intervals: 120, batches: 5, frames: 30 };
export type Mode = 'Three.js' | 'Noctil';
export type Backend = 'WebGL2' | 'WebGPU';
export interface Trial {
  mode: Mode;
  backend: Backend;
  lights: number;
  range: number;
  antialias?: boolean;
  cutoff?: number;
  cutoffFade?: 'range' | 'edge';
}

export function trials(): Trial[] {
  const cases: Trial[] = [];
  for (const [lights, range] of [[0, 7], [8, 7], [32, 7], [160, 7], [160, 3]] as const) {
    // Limit standard lighting to avoid excessive shader compilation on phones.
    if (lights <= 32) cases.push({ mode: 'Three.js', backend: 'WebGL2', lights, range });
    for (const backend of ['WebGL2', 'WebGPU'] as const) cases.push({ mode: 'Noctil', backend, lights, range });
  }
  return cases;
}

// Keep each backend's pair adjacent. Alternate the order to reduce drift.
export function msaaTrials(): Trial[] {
  const cases: Trial[] = [];
  for (const [lights, range] of [[0, 7], [32, 7], [160, 7], [160, 3]] as const) {
    for (const backend of ['WebGL2', 'WebGPU'] as const) {
      for (const antialias of [backend === 'WebGL2', backend !== 'WebGL2']) {
        cases.push({ mode: 'Noctil', backend, lights, range, antialias });
      }
    }
  }
  return cases;
}

// Match both lighting engines on WebGPU up to the standard shader limit.
// At 160 lights, change only the range to vary overlap within Noctil.
export function webgpuTrials(): Trial[] {
  const cases: Trial[] = [];
  for (const [lights, range] of [[0, 7], [8, 7], [32, 7], [160, 7], [160, 3]] as const) {
    for (const mode of ['Three.js', 'Noctil'] as const) {
      if (mode === 'Three.js' && lights > 32) continue;
      for (const antialias of [mode === 'Three.js', mode !== 'Three.js']) {
        cases.push({ mode, backend: 'WebGPU', lights, range, antialias });
      }
    }
  }
  return cases;
}

export function summarize(intervals: number[], batches: number[]) {
  if (intervals.length !== settings.intervals || batches.length !== settings.batches ||
      [...intervals, ...batches].some(ms => !Number.isFinite(ms) || ms <= 0)) throw new Error('Invalid frame samples');
  const sorted = [...intervals].sort((a, b) => a - b);
  return {
    fps: intervals.length * 1000 / intervals.reduce((a, b) => a + b),
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1]!,
    batchMs: [...batches].sort((a, b) => a - b)[Math.floor(batches.length / 2)]!,
  };
}

/** Always capture each backend's reference before the other cutoffs. */
export function cutoffTrials(reverse: boolean): Trial[] {
  const values = [0.1, 0.2, 0.25];
  const backends: Backend[] = ['WebGL2', 'WebGPU'];
  const fades = ['range', 'edge'] as const;
  const cases: Trial[] = [];
  for (const cutoff of [0, ...values]) {
    for (const cutoffFade of fades) {
      if (cutoff === 0 && cutoffFade === 'edge') continue;
      for (const backend of backends) cases.push({ mode: 'Noctil', backend, lights: 160, range: 7, cutoff, cutoffFade });
    }
  }
  return reverse ? [...cases.slice(0, 2).reverse(), ...cases.slice(2).reverse()] : cases;
}

/** Absolute RGB differences as a percentage of the reference sRGB channel sum. */
export function imageError(reference: Uint8ClampedArray, image: Uint8ClampedArray): number {
  if (reference.length !== image.length || image.length % 4) throw new Error('Mismatched images');
  let error = 0;
  let total = 0;
  for (let i = 0; i < image.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      total += reference[i + c]!;
      error += Math.abs(reference[i + c]! - image[i + c]!);
    }
  }
  if (!total) throw new Error('Empty reference frame');
  return 100 * error / total;
}
