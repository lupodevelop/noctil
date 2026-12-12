import type { WebGPURenderer } from 'three/webgpu';

/**
 * Frame cost without the display's refresh limit, for the development hooks.
 * The returned function draws 10 warm-up frames, then `rounds` runs of
 * `frames` frames back to back, each run waiting once for the GPU, and
 * returns the best run's time per frame. The browser reports the GPU done a
 * frame or more late, and many frames spread that delay thin. `cpu` is the
 * time per frame spent in JavaScript. Stop the animation loop before calling it.
 *
 * Each frame advances the renderer's frame count as its animation loop
 * does, through a private field: without that, what updates once a frame
 * (culling, shadows, history) would run for the first frame only.
 */
export function benchOf(renderer: WebGPURenderer, draw: () => void) {
  const { device, gl } = renderer.backend as { device?: GPUDevice; gl?: WebGL2RenderingContext };
  // WebGL 2 has no completion callback: reading a pixel back waits for the GPU.
  const done = device ? () => device.queue.onSubmittedWorkDone() : gl ? async () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)) : undefined;
  if (!done) return undefined;
  const frame = (renderer as unknown as { _nodes: { nodeFrame: { update(): void; frameId: number } } })._nodes.nodeFrame;
  const render = () => {
    frame.update();
    (renderer.info as { frame: number }).frame = frame.frameId;
    draw();
  };
  return async (rounds = 6, frames = 60) => {
    let ms = Infinity;
    let cpu = Infinity;
    for (let i = 0; i < 10; i++) render();
    // Drain the warm-up too, so its GPU work cannot spill into the first timed batch.
    await done();
    for (let round = 0; round < rounds; round++) {
      let spent = 0;
      const start = performance.now();
      for (let i = 0; i < frames; i++) {
        const before = performance.now();
        render();
        spent += performance.now() - before;
      }
      await done();
      ms = Math.min(ms, (performance.now() - start) / frames);
      cpu = Math.min(cpu, spent / frames);
    }
    return { ms, cpu };
  };
}
