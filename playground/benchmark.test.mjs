import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trials, settings, summarize } from './src/benchmark-data.ts';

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
