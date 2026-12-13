import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { loadWasmSync } from '../wasm.js';
import { NoctilLighting } from '../lighting/NoctilLighting.js';
import { LightBudget } from './LightBudget.js';

beforeAll(() => {
  loadWasmSync(readFileSync(new URL('../../wasm/noctil_wasm_bg.wasm', import.meta.url)));
});

const options = { targetMs: 1000 / 60, minLights: 80, maxLights: 160 };

it.each([30, 60, 120])('reduces and restores the limit gradually at %i FPS', fps => {
  const targetMs = 1000 / fps;
  const budget = new LightBudget({ ...options, targetMs });
  try {
    expect(budget.update(targetMs * 3)).toBe(160);
    for (let i = 0; i < 100; i++) expect(budget.update(targetMs)).toBe(160);
    for (let i = 0; i < 300; i++) {
      const previous = budget.limit;
      const limit = budget.update(targetMs * 2);
      expect(previous - limit).toBeLessThanOrEqual(1);
      expect(limit).toBeGreaterThanOrEqual(80);
      expect(limit).toBeLessThanOrEqual(previous);
    }
    expect(budget.limit).toBe(80);
    for (let i = 0; i < 1200; i++) budget.update(targetMs);
    expect(budget.limit).toBe(160);
  } finally {
    budget.dispose();
  }
});

it('ignores invalid samples during a transition', () => {
  const budget = new LightBudget(options);
  try {
    for (let i = 0; i < 6; i++) budget.update(30);
    expect(budget.limit).toBe(159);
    for (const ms of [0, -1, NaN, Infinity]) expect(budget.update(ms)).toBe(159);
    expect(budget.update(30)).toBe(158);
  } finally {
    budget.dispose();
  }
});

it('respects the active quality ceiling and detaches without changing quality', () => {
  const lighting = new NoctilLighting({ quality: 'high' });
  const budget = new LightBudget({ ...options, maxLights: 400 });
  try {
    expect(lighting.lightLimit).toBe(1024);
    lighting.lightBudget = budget;
    expect(lighting.lightLimit).toBe(400);
    lighting.quality = 'low';
    expect(lighting.lightLimit).toBe(256);
    for (let i = 0; i < 300; i++) budget.update(40);
    expect(lighting.lightLimit).toBe(80);
    lighting.lightBudget = null;
    expect(lighting.lightLimit).toBe(256);
    expect(lighting.quality).toBe('low');
  } finally {
    lighting.dispose();
    budget.dispose();
  }
});

it('rejects invalid targets and light counts', () => {
  for (const targetMs of [0, NaN, Infinity]) expect(() => new LightBudget({ ...options, targetMs })).toThrow(/targetMs/);
  for (const minLights of [0, 1.5, 161]) expect(() => new LightBudget({ ...options, minLights })).toThrow(/minLights/);
  for (const maxLights of [Infinity, 2 ** 32, 90.5]) expect(() => new LightBudget({ ...options, maxLights })).toThrow(/maxLights/);
});

it('defaults to an immediate cut and accepts only byte-sized fade durations', () => {
  const budget = new LightBudget(options);
  expect(budget.fadeFrames).toBe(0);
  budget.dispose();
  for (const fadeFrames of [-1, 0.5, 256, NaN]) expect(() => new LightBudget({ ...options, fadeFrames })).toThrow(/fadeFrames/);
});
