import { describe, expect, it } from 'vitest';
import { HEAT_LIMIT, countFromHeat, heatColor } from './heat.js';

describe('heat colours for the light count view', () => {
  it('is black where no light is walked', () => {
    expect(heatColor(0)).toEqual([0, 0, 0]);
  });

  it('turns white past the limit', () => {
    expect(heatColor(HEAT_LIMIT)).toEqual([1, 1, 1]);
    expect(heatColor(HEAT_LIMIT * 3)).toEqual([1, 1, 1]);
  });

  it('gives every count up to the limit its own colour', () => {
    for (let n = 0; n <= HEAT_LIMIT; n++) expect(countFromHeat(heatColor(n))).toBe(n);
  });

  it('blends between neighbouring stops', () => {
    const [r, g, b] = heatColor(1);
    expect(r + g + b).toBeGreaterThan(0);
    const mid = heatColor(HEAT_LIMIT / 2);
    expect(mid).not.toEqual(heatColor(HEAT_LIMIT / 2 + 1));
  });
});
