import { describe, expect, it } from 'vitest';
import { StorageInstancedBufferAttribute, Vector3 } from 'three/webgpu';
import { Fn, instanceIndex, storage, vec4 } from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';
import { makeRenderer, random } from '../test/render.js';
import { faceOf, faceUv } from './cubeFaces.js';
import { cubeLookup } from './cubeLookup.js';

describe('cubeLookup', () => {
  it('finds the face and texel coordinates the CPU helpers give', async () => {
    const next = random(7);
    const directions = Array.from({ length: 256 }, () => new Vector3(next() - 0.5, next() - 0.5, next() - 0.5)).filter(
      (d) => d.length() > 1e-2,
    );
    const input = new StorageInstancedBufferAttribute(new Float32Array(directions.flatMap((d) => [d.x, d.y, d.z, 0])), 4);
    const output = new StorageInstancedBufferAttribute(new Float32Array(directions.length * 4), 4);
    const read: TslNode = storage(input, 'vec4', directions.length);
    const write: TslNode = storage(output, 'vec4', directions.length);
    const renderer = await makeRenderer();
    renderer.compute(
      Fn(() => {
        const { face, uv } = cubeLookup(read.element(instanceIndex).xyz);
        write.element(instanceIndex).assign(vec4(face, uv, 0));
      })().compute(directions.length),
    );
    const result = new Float32Array(await renderer.getArrayBufferAsync(output));
    directions.forEach((d, i) => {
      const face = faceOf(d);
      const [u, v] = faceUv(d, face);
      expect(result[i * 4]).toBe(face);
      expect(result[i * 4 + 1]).toBeCloseTo(u, 4);
      expect(result[i * 4 + 2]).toBeCloseTo(v, 4);
    });
  });
});
