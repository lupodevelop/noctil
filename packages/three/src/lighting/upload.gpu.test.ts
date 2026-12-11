import { describe, expect, it } from 'vitest';
import { NoctilLighting } from './NoctilLighting.js';
import { FLOATS_PER_LIGHT } from './pack.js';
import { draw, litScene, makeRenderer } from '../test/render.js';

/** Bytes the frames drawn by `frame` write into GPU buffers. */
async function bytesWritten(device: GPUDevice, frame: () => Promise<unknown>): Promise<number> {
  const queue = device.queue;
  const writeBuffer = queue.writeBuffer;
  let bytes = 0;
  queue.writeBuffer = function (this: GPUQueue, buffer: GPUBuffer, offset: number, data: BufferSource, dataOffset = 0, size?: number) {
    const unit = ArrayBuffer.isView(data) && 'BYTES_PER_ELEMENT' in data ? (data as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT : 1;
    bytes += size !== undefined ? size * unit : data.byteLength - dataOffset * unit;
    return writeBuffer.call(this, buffer, offset, data, dataOffset, size);
  } as GPUQueue['writeBuffer'];
  try {
    await frame();
  } finally {
    queue.writeBuffer = writeBuffer;
  }
  return bytes;
}

describe('lights binned on the CPU', () => {
  it('upload the lights in view, not the room for every light', async () => {
    const maxLights = 4096;
    const { scene, camera } = litScene(3, 12, 4);
    const renderer = await makeRenderer(await NoctilLighting.create({ binning: 'cpu', maxLights, shadows: false }));
    await draw(renderer, scene, camera);
    const device = (renderer.backend as unknown as { device: GPUDevice }).device;
    const bytes = await bytesWritten(device, () => draw(renderer, scene, camera));
    // The packed lights alone would be this much for the whole room.
    expect(bytes).toBeLessThan((maxLights * FLOATS_PER_LIGHT * 4) / 4);
  });
});
