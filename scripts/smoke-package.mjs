#!/usr/bin/env node
// Packs @noctil/three, installs the tarball into a new app outside the
// workspace, builds the app with Vite and opens it in Chrome: the page must
// load the WebAssembly core and render a lit pixel, with no GPU error.
// Three.js and Vite are linked from the workspace: run `pnpm install` there
// first.
//
// NOCTIL_SOFTWARE_GPU=1 runs WebGPU on SwiftShader, as the GPU tests do.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const app = mkdtempSync(join(tmpdir(), 'noctil-smoke-'));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

try {
  run('npm', ['pack', '--pack-destination', app], join(root, 'packages/three'));
  const tarball = readdirSync(app).find((f) => f.endsWith('.tgz'));
  // Three.js and Vite come from the workspace, so nothing is downloaded.
  const three = `link:${realpathSync(join(root, 'packages/three/node_modules/three'))}`;
  const vite = `link:${realpathSync(join(root, 'playground/node_modules/vite'))}`;

  writeFileSync(join(app, 'package.json'), JSON.stringify({
    name: 'noctil-smoke',
    private: true,
    type: 'module',
    dependencies: { '@noctil/three': `file:./${tarball}`, three },
    devDependencies: { vite },
  }));
  writeFileSync(join(app, 'index.html'), '<!doctype html><script type="module" src="/main.js"></script>');
  writeFileSync(join(app, 'main.js'), `
import { FloatType, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight, RenderTarget, Scene, WebGPURenderer } from 'three/webgpu';
import { NoctilLighting } from '@noctil/three';
import { scenePasses } from '@noctil/three/extras';
try {
  if (typeof scenePasses !== 'function') throw new Error('extras entry point missing');
  const errors = [];
  const renderer = new WebGPURenderer();
  await renderer.init();
  renderer.backend.device?.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
  renderer.lighting = await NoctilLighting.create();
  const scene = new Scene();
  scene.add(new Mesh(new PlaneGeometry(4, 4), new MeshStandardMaterial()));
  const light = new PointLight(0xffffff, 5, 4);
  light.position.set(0, 0, 1);
  scene.add(light);
  const camera = new PerspectiveCamera(60, 1, 0.1, 10);
  camera.position.z = 3;
  const target = new RenderTarget(16, 16, { type: FloatType });
  renderer.setRenderTarget(target);
  await renderer.renderAsync(scene, camera);
  const centre = (await renderer.readRenderTargetPixelsAsync(target, 8, 8, 1, 1))[0];
  if (errors.length) throw new Error('GPU: ' + errors.join('; '));
  if (!(centre > 0.01)) throw new Error('unlit centre: ' + centre);
  window.result = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl';
} catch (error) {
  window.result = 'error: ' + (error?.message ?? error);
}
`);

  run('pnpm', ['install', '--offline', '--ignore-workspace'], app);
  run('pnpm', ['exec', 'vite', 'build'], app);

  const { preview } = await import(pathToFileURL(createRequire(join(app, 'package.json')).resolve('vite')).href);
  const server = await preview({ root: app, preview: { port: 0 }, logLevel: 'silent' });
  const { chromium } = createRequire(join(root, 'packages/three/package.json'))('playwright');
  const software = process.env.NOCTIL_SOFTWARE_GPU === '1' ? ['--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan'] : [];
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', ...software] });
  try {
    const page = await browser.newPage();
    await page.goto(server.resolvedUrls.local[0]);
    const result = await page.waitForFunction(() => window.result, null, { timeout: 30_000 }).then((h) => h.jsonValue());
    console.log(`smoke: ${result}`);
    if (result !== 'webgpu') process.exitCode = 1;
  } finally {
    await browser.close();
    await server.close();
  }
} finally {
  rmSync(app, { recursive: true, force: true });
}
