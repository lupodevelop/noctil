import { describe, expect, it } from 'vitest';
import { FloatType, RenderPipeline, RenderTarget } from 'three/webgpu';
import type { PerspectiveCamera, WebGPURenderer } from 'three/webgpu';
import { scenePasses } from './scenePasses.js';
import { temporalUpscale } from './TemporalUpscale.js';
import { SIZE, draw, energyError, litScene, makeRenderer, nextFrame } from '../test/render.js';

const SCALE = 0.5;

/** Renders the pipeline `frames` times and reads the last frame back. */
async function run(renderer: WebGPURenderer, pipeline: RenderPipeline, frames: number): Promise<Float32Array> {
  const target = new RenderTarget(SIZE, SIZE, { type: FloatType });
  renderer.setRenderTarget(target);
  for (let i = 0; i < frames; i++) {
    await nextFrame();
    pipeline.render();
  }
  const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Float32Array;
  renderer.setRenderTarget(null);
  target.dispose();
  return pixels;
}

/** The scene as a 2×2 supersampled frame: the image a perfect upscaler would converge to. */
async function reference(renderer: WebGPURenderer, scene: Parameters<typeof draw>[1], camera: PerspectiveCamera): Promise<Float32Array> {
  const big = await draw(renderer, scene, camera, SIZE * 2);
  const out = new Float32Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++)
      for (let c = 0; c < 4; c++) {
        const at = (dy: number, dx: number) => big[((2 * y + dy) * SIZE * 2 + 2 * x + dx) * 4 + c]!;
        out[(y * SIZE + x) * 4 + c] = (at(0, 0) + at(0, 1) + at(1, 0) + at(1, 1)) / 4;
      }
  return out;
}

async function pipelines(seed: number) {
  const { scene, camera } = litScene(seed, 48, 8);
  const renderer = await makeRenderer();
  const passes = scenePasses(scene, camera);
  passes.setResolutionScale(SCALE);
  const color = passes.scenePass.getTextureNode('output');
  const upscaler = temporalUpscale(color, passes.depth, camera);
  passes.prePass.contextNode = upscaler.textureContext(passes.prePass.contextNode);
  passes.scenePass.contextNode = upscaler.textureContext(passes.scenePass.contextNode);
  const upscaled = new RenderPipeline(renderer, upscaler.getTextureNode());
  upscaled.outputColorTransform = false;
  // The same low-resolution frame, stretched to the output size.
  const plainPasses = scenePasses(scene, camera);
  plainPasses.setResolutionScale(SCALE);
  const stretched = new RenderPipeline(renderer, plainPasses.scenePass.getTextureNode('output'));
  stretched.outputColorTransform = false;
  return { scene, camera, renderer, upscaled, stretched };
}

describe.each([1, 2])('temporal upscaling, scene %i', async (seed) => {
  const { scene, camera, renderer, upscaled, stretched } = await pipelines(seed);
  const truth = await reference(renderer, scene, camera);
  const converged = await run(renderer, upscaled, 48);
  const plain = await run(renderer, stretched, 1);
  const next = await run(renderer, upscaled, 1);

  it('rebuilds a still scene closer to the supersampled image than stretching one frame', () => {
    expect(energyError(converged, truth)).toBeLessThan(energyError(plain, truth) * 0.8);
  });

  it('holds still once converged', () => {
    expect(energyError(next, converged)).toBeLessThan(energyError(converged, truth) * 0.25);
  });

  it('leaves no trail after the camera moves', async () => {
    camera.position.x += 1.5;
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const moved = await run(renderer, upscaled, 24);
    const settled = await reference(renderer, scene, camera);
    expect(energyError(moved, settled)).toBeLessThan(energyError(converged, truth) * 1.5);
  });
});

describe('the jitter of temporal upscaling', () => {
  it("moves the app's own projection by under a pixel, and gives it back as it was", async () => {
    const { scene, camera } = litScene(1, 4, 0);
    // A camera wider than the square image it draws, showing the right half of a wider view.
    camera.setViewOffset(400, 100, 200, 0, 200, 100);
    const aspect = camera.aspect;
    const projection = camera.projectionMatrix.clone();
    const view = { ...camera.view! };
    const renderer = await makeRenderer();
    const passes = scenePasses(scene, camera);
    passes.setResolutionScale(SCALE);
    const pipeline = new RenderPipeline(renderer, temporalUpscale(passes.scenePass.getTextureNode('output'), passes.depth, camera).getTextureNode());
    const seen: number[][] = [];
    scene.onBeforeRender = (_r, _s, c) => void seen.push([...c.projectionMatrix.elements]);
    await run(renderer, pipeline, 2);
    expect(seen.length).toBeGreaterThan(0);
    // A pixel of the image the scene renders into, in clip space. Only the
    // x and y rows are compared: the renderer remakes depth for its own
    // clip space.
    const pixel = 2 / (SIZE * SCALE);
    const rowsXY = [0, 1, 4, 5, 8, 9, 12, 13];
    for (const m of seen)
      for (const i of rowsXY) expect(Math.abs(m[i]! - projection.elements[i]!), `element ${i}`).toBeLessThanOrEqual(i === 8 || i === 9 ? pixel : 1e-6);
    expect(camera.aspect).toBe(aspect);
    expect(camera.view).toEqual(view);
    for (const i of rowsXY) expect(camera.projectionMatrix.elements[i]).toBeCloseTo(projection.elements[i]!, 6);
  });
});
