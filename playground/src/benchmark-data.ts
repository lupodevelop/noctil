export const settings = { width: 780, height: 1398, seed: 1, warmup: 60, intervals: 120, batches: 5, frames: 30 };
export type Mode = 'Three.js' | 'Noctil';
export type Backend = 'WebGL2' | 'WebGPU';
export interface Trial {
  mode: Mode;
  backend: Backend;
  lights: number;
  range: number;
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
