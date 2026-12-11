import { defineConfig } from 'vitest/config';

// Measurements, not tests: run with `pnpm bench`.
export default defineConfig({
  test: { include: ['src/**/*.bench.ts'] },
});
