import { ResolutionBudget as Core } from '../../wasm/noctil_wasm.js';

export interface ResolutionBudgetOptions {
  /** Frame time to stay within, in milliseconds. */
  targetMs: number;
  /** Lowest render scale, a share of the full resolution. Default 0.5. */
  minScale?: number;
  /** Highest render scale. Default 1. */
  maxScale?: number;
  /**
   * Steps the quality may go down once the scale is at `minScale` (see
   * `qualityStep`). Default 0: the budget changes only the scale.
   */
  qualitySteps?: number;
}

/**
 * Render scale that keeps frame times within `targetMs`, driven by the Rust
 * core. Feed it the time of every frame (the interval between animation
 * frames works when GPU timestamps are not available) and render the next
 * frame at the scale it returns. Scales move in steps of 1/16, rarely.
 * Below the lowest scale it can take the quality down too, and brings the
 * quality back before the scale: `NoctilLighting.adapt` follows it.
 */
export class ResolutionBudget {
  private readonly core: Core;
  private steps: number;

  constructor({ targetMs, minScale = 0.5, maxScale = 1, qualitySteps = 0 }: ResolutionBudgetOptions) {
    this.core = new Core(targetMs, minScale, maxScale);
    this.steps = qualitySteps;
    this.core.setQualitySteps(qualitySteps);
  }

  /** Steps the quality may go down. Lowering it brings the quality up within it. */
  get qualitySteps(): number {
    return this.steps;
  }
  set qualitySteps(steps: number) {
    this.steps = steps;
    this.core.setQualitySteps(steps);
  }

  /** Steps the quality is down, 0 at full quality. */
  get qualityStep(): number {
    return this.core.qualityStep();
  }

  get scale(): number {
    return this.core.scale();
  }

  /** Takes the time of the frame just rendered and returns the scale for the next one. */
  update(frameMs: number): number {
    return this.core.update(frameMs);
  }

  dispose(): void {
    this.core.free();
  }
}
