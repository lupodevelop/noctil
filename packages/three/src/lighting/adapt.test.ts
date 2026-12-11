import { describe, expect, it } from 'vitest';
import { NoctilLighting } from './NoctilLighting.js';

/** A budget that is told how far the quality may go down, and reports a step. */
const budgetAt = (qualityStep: number) => ({ qualityStep, qualitySteps: 0 });

describe('NoctilLighting quality at run time', () => {
  it('starts at the level it was built at', () => {
    expect(new NoctilLighting({ quality: 'medium' }).quality).toBe('medium');
  });

  it('lets a budget take it down from the level it was built at, and back', () => {
    const lighting = new NoctilLighting({ quality: 'high' });
    const budget = budgetAt(0);
    lighting.adapt(budget);
    expect(budget.qualitySteps).toBe(2);
    expect(lighting.quality).toBe('high');
    budget.qualityStep = 2;
    lighting.adapt(budget);
    expect(lighting.quality).toBe('low');
    budget.qualityStep = 1;
    lighting.adapt(budget);
    expect(lighting.quality).toBe('medium');
  });

  it('never goes above the level it was built at', () => {
    const lighting = new NoctilLighting({ quality: 'low' });
    lighting.quality = 'high';
    expect(lighting.quality).toBe('low');
  });

  it('has no step down from low', () => {
    const budget = budgetAt(0);
    new NoctilLighting({ quality: 'low' }).adapt(budget);
    expect(budget.qualitySteps).toBe(0);
  });

  it('keeps what the options set at the level built at', () => {
    const lighting = new NoctilLighting({ quality: 'high', maxLights: 4000, shadows: { facesPerFrame: 20 } });
    const budget = budgetAt(1);
    lighting.adapt(budget);
    budget.qualityStep = 0;
    lighting.adapt(budget);
    expect(lighting.quality).toBe('high');
    expect((lighting as unknown as { room: number }).room).toBe(4000);
  });
});
