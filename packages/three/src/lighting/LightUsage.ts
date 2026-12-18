import { FLOATS_PER_LIGHT } from './pack.js';

/** Last lighting update. GPU-only selection counts stay null to avoid a readback. */
export interface LightUsage {
  binning: 'cpu' | 'gpu' | 'reference';
  /** Light objects and field entries accepted before culling. */
  handled: number;
  /** Light objects left to Three.js, including objects beyond capacity. */
  three: number;
  /** Field entries beyond capacity, which receive no lighting pass. */
  fieldOverflow: number;
  /** Accepted lights with no range limit after cutoff. */
  unbounded: number;
  /** Rejected before ranking, including lights with zero radiance. */
  culled: number | null;
  /** Candidates omitted after budgeting and fades. */
  budgetDropped: number | null;
  /** Lights retained for shading, including those still fading out. */
  kept: number | null;
}

export function countUnbounded(data: Float32Array, count: number): number {
  let total = 0;
  for (let i = 3; i < count * FLOATS_PER_LIGHT; i += FLOATS_PER_LIGHT) {
    if (data[i]! <= 0) total++;
  }
  return total;
}

/** Shared by a lighting instance's nodes. Retain only numbers, never scene or GPU resources. */
export class LightDiagnostics {
  enabled = false;
  last: LightUsage | null = null;
}
