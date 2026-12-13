import { ResolutionBudget } from './ResolutionBudget.js';

export interface LightBudgetOptions {
  /** Target frame interval in milliseconds, for example 1000 / 60. */
  targetMs: number;
  /** Fewest lights to allow under sustained load. */
  minLights: number;
  /** Starting limit and ceiling, normally the number of lights in the scene. */
  maxLights: number;
  /** Blend changes in selection over 0–255 lighting updates. Default 0 (instant). */
  fadeFrames?: number;
}

/** Adjusts the tiled lighting limit independently of render scale and shadow quality.
 * Construct after loading WASM, then call update once per displayed frame. */
export class LightBudget {
  readonly fadeFrames: number;
  private readonly controller: ResolutionBudget;
  private readonly ceiling: number;
  private readonly perStep: number;
  private readonly perFrame: number;
  private current: number;

  constructor({ targetMs, minLights, maxLights, fadeFrames = 0 }: LightBudgetOptions) {
    if (!Number.isFinite(targetMs) || targetMs <= 0) throw new RangeError('LightBudget: targetMs must be positive and finite');
    if (!Number.isSafeInteger(minLights) || !Number.isSafeInteger(maxLights) || minLights < 1 || minLights > maxLights || maxLights > 0xffffffff)
      throw new RangeError('LightBudget: expected integer limits 1 <= minLights <= maxLights <= 4294967295');

    if (!Number.isInteger(fadeFrames) || fadeFrames < 0 || fadeFrames > 255)
      throw new RangeError('LightBudget: fadeFrames must be an integer from 0 to 255');
    this.fadeFrames = fadeFrames;

    // Keep scale fixed and reuse the core's overload detection and recovery probes.
    const span = maxLights - minLights;
    const steps = Math.min(8, span);
    this.controller = new ResolutionBudget({ targetMs, minScale: 1, maxScale: 1, qualitySteps: steps });
    this.current = this.ceiling = maxLights;
    this.perStep = span / Math.max(steps, 1);
    // Spread each change over up to twelve frames, within the controller's cooldown.
    this.perFrame = Math.ceil(this.perStep / 12);
  }

  get limit(): number {
    return this.current;
  }

  update(frameMs: number): number {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return this.current;
    this.controller.update(frameMs);
    const goal = this.ceiling - Math.round(this.controller.qualityStep * this.perStep);
    this.current += Math.max(-this.perFrame, Math.min(this.perFrame, goal - this.current));
    return this.current;
  }

  dispose(): void {
    this.controller.dispose();
  }
}
