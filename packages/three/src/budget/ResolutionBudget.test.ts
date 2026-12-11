import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadWasmSync } from '../wasm.js';
import { ResolutionBudget } from './ResolutionBudget.js';

beforeAll(() => {
  loadWasmSync(readFileSync(new URL('../../wasm/noctil_wasm_bg.wasm', import.meta.url)));
});

describe('ResolutionBudget', () => {
  it('refuses a target of no time, or scales out of order', () => {
    expect(() => new ResolutionBudget({ targetMs: 0 })).toThrow(/target/);
    expect(() => new ResolutionBudget({ targetMs: 16.6, minScale: 0 })).toThrow(/scale/);
    expect(() => new ResolutionBudget({ targetMs: 16.6, minScale: 0.8, maxScale: 0.5 })).toThrow(/scale/);
    expect(new ResolutionBudget({ targetMs: 16.6 }).update(10)).toBeGreaterThan(0);
  });

  it('starts at the largest scale', () => {
    const budget = new ResolutionBudget({ targetMs: 16.6, minScale: 0.5, maxScale: 1 });
    expect(budget.scale).toBe(1);
  });

  it('lowers the scale under a sustained overload and keeps it within limits', () => {
    const budget = new ResolutionBudget({ targetMs: 16.6, minScale: 0.5, maxScale: 1 });
    let scale = budget.scale;
    for (let i = 0; i < 120; i++) scale = budget.update(4 + 40 * scale * scale);
    expect(scale).toBeLessThan(1);
    expect(scale).toBeGreaterThanOrEqual(0.5);
    expect(budget.scale).toBe(scale);
  });

  it('takes the quality down once the scale is at its minimum, as far as allowed', () => {
    const budget = new ResolutionBudget({ targetMs: 16.6, minScale: 0.5, qualitySteps: 2 });
    for (let i = 0; i < 3000; i++) budget.update(80);
    expect(budget.scale).toBe(0.5);
    expect(budget.qualityStep).toBe(2);
    budget.qualitySteps = 1;
    expect(budget.qualitySteps).toBe(1);
    expect(budget.qualityStep).toBe(1);
  });

    it('throws once disposed', () => {
    const budget = new ResolutionBudget({ targetMs: 16.6 });
    budget.dispose();
    expect(() => budget.update(10)).toThrow();
  });
});
