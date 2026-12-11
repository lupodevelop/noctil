import { playwright } from '@vitest/browser-playwright';
import { configDefaults, defineConfig } from 'vitest/config';

// Shader tests: they render through WebGPU in the installed Chrome. Run with
// `pnpm test:gpu`. Without a GPU, as on CI runners, `NOCTIL_SOFTWARE_GPU=1`
// runs WebGPU on SwiftShader, Chrome's CPU renderer.
const software =
  process.env.NOCTIL_SOFTWARE_GPU === '1'
    ? ['--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan']
    : [];

export default defineConfig({
  optimizeDeps: { include: ['three/webgpu', 'three/tsl', 'three/addons/lights/RectAreaLightTexturesLib.js', 'three/addons/loaders/IESLoader.js'] },
  test: {
    include: ['src/**/*.gpu.test.ts'],
    // The fog marches tens of frames of froxels, minutes a test on the CPU
    // renderer: it runs on real GPUs only.
    exclude: [...configDefaults.exclude, ...(software.length > 0 ? ['src/volume/**'] : [])],
    testTimeout: 60_000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { channel: 'chrome', args: ['--enable-unsafe-webgpu', ...software] } }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
