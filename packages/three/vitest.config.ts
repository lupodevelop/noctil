import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Stryker leaves sandboxes here when a run aborts.
    // Shader tests run in a browser: `pnpm test:gpu`.
    exclude: [...configDefaults.exclude, '.stryker-tmp/**', 'src/**/*.gpu.test.ts'],
  },
});
