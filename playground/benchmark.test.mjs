import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webgpuTrials, msaaTrials, cutoffTrials, imageError, trials, settings, summarize } from './src/benchmark-data.ts';

test('matches the light workloads across backends and caps standard lighting', () => {
  const plan = trials();
  assert.equal(plan.length, 13);
  assert.equal(new Set(plan.map(row => JSON.stringify(row))).size, plan.length);
  for (const row of plan) {
    if (row.mode === 'Three.js') assert.ok(row.lights <= 32 && row.backend === 'WebGL2');
    for (const backend of ['WebGL2', 'WebGPU']) {
      assert.ok(plan.some(t => t.mode === 'Noctil' && t.backend === backend && t.lights === row.lights && t.range === row.range));
    }
  }
});

test('uses elapsed time, nearest-rank p95 and median batch cost', () => {
  const intervals = Array.from({ length: settings.intervals }, (_, i) => i + 1);
  const batches = [50, 2, 1, 10, 4];
  assert.deepEqual(summarize(intervals, batches), { fps: 120000 / 7260, p95Ms: 114, batchMs: 4 });
  assert.throws(() => summarize(intervals.slice(1), batches));
  assert.throws(() => summarize(intervals, batches.slice(1)));
  assert.throws(() => summarize(intervals, [0, 2, 3, 4, 5]));
});

test('cutoff comparisons always start with a reference per backend', () => {
  for (const reverse of [false, true]) {
    const plan = cutoffTrials(reverse);
    for (const backend of ['WebGL2', 'WebGPU']) {
      const cases = plan.filter(t => t.backend === backend);
      assert.deepEqual(cases.map(t => t.cutoff), reverse ? [0, 0.25, 0.25, 0.2, 0.2, 0.1, 0.1] : [0, 0.1, 0.1, 0.2, 0.2, 0.25, 0.25]);
      for (const cutoff of [0.1, 0.2, 0.25]) {
        assert.deepEqual(cases.filter(t => t.cutoff === cutoff).map(t => t.cutoffFade).sort(), ['edge', 'range']);
      }
      assert.ok(cases.every(t => t.lights === 160 && t.range === 7));
    }
  }
});

test('RGB error counts lost and added light, excluding alpha', () => {
  const ref = new Uint8ClampedArray([100, 50, 50, 255]);
  assert.equal(imageError(ref, new Uint8ClampedArray([90, 60, 50, 0])), 10);
  assert.throws(() => imageError(new Uint8ClampedArray(4), ref));
  assert.throws(() => imageError(ref, new Uint8ClampedArray(8)));
});

test('MSAA pairs change only antialiasing and leave the lighting benchmark alone', () => {
  const cases = msaaTrials();
  assert.equal(cases.length, 16);
  assert.ok(trials().every(t => t.antialias === undefined));
  for (let i = 0; i < cases.length; i += 2) {
    const first = cases[i];
    assert.equal(first.mode, 'Noctil');
    assert.deepEqual(cases[i + 1], { ...first, antialias: !first.antialias });
  }
});

test('WebGPU controls match engines through 32 lights and pair MSAA at both Noctil ranges', () => {
  const cases = webgpuTrials();
  assert.equal(cases.length, 16);
  for (const mode of ['Three.js', 'Noctil']) {
    const rows = cases.filter(t => t.mode === mode);
    const workloads = [[0, 7], [8, 7], [32, 7]];
    if (mode === 'Noctil') workloads.push([160, 7], [160, 3]);
    for (const [i, [lights, range]] of workloads.entries()) {
      const pair = rows.slice(2 * i, 2 * i + 2);
      assert.deepEqual(pair.map(t => t.antialias).sort(), [false, true]);
      for (const { antialias, ...trial } of pair) {
        assert.deepEqual(trial, { mode, backend: 'WebGPU', lights, range });
      }
    }
  }
});
