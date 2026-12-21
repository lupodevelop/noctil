import type { WebGPURenderer } from 'three/webgpu';

/** Stop the animation loop first. Returns separate minima for total and JS time per frame. */
export function benchOf(renderer: WebGPURenderer, draw: () => void) {
  const { device, gl } = renderer.backend as { device?: GPUDevice; gl?: WebGL2RenderingContext };
  // A pixel read waits for WebGL 2 to finish.
  const done = device ? () => device.queue.onSubmittedWorkDone() : gl ? async () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)) : undefined;
  if (!done) return undefined;
  // Advance Three.js manually so culling, shadows and history update every draw.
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
    // Finish warm-up before timing.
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
