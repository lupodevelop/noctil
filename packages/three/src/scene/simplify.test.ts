import { describe, expect, it } from 'vitest';
import { Box3, BoxGeometry, BufferAttribute, BufferGeometry, PlaneGeometry, SphereGeometry, Vector3 } from 'three/webgpu';
import { clusterVertices } from './simplify.js';

const triangles = (g: BufferGeometry) => (g.index ? g.index.count : g.getAttribute('position').count) / 3;
const bounds = (g: BufferGeometry) => new Box3().setFromBufferAttribute(g.getAttribute('position') as BufferAttribute);

describe('clusterVertices', () => {
  it('merges the vertices of a grid cell into one and drops the triangles that collapse', () => {
    const plane = new PlaneGeometry(1, 1, 100, 100);
    const coarse = clusterVertices(plane, 0.1);
    expect(triangles(coarse)).toBeLessThan(triangles(plane) / 20);
    expect(triangles(coarse)).toBeGreaterThan(0);
    expect(coarse.getAttribute('position').count).toBeLessThanOrEqual(12 * 12);
  });

  it('keeps the shape within a grid cell', () => {
    const sphere = new SphereGeometry(1, 64, 32);
    const coarse = clusterVertices(sphere, 0.2);
    const before = bounds(sphere);
    const after = bounds(coarse);
    expect(after.min.distanceTo(before.min)).toBeLessThan(0.2 * Math.sqrt(3));
    expect(after.max.distanceTo(before.max)).toBeLessThan(0.2 * Math.sqrt(3));
    const position = coarse.getAttribute('position');
    const v = new Vector3();
    for (let i = 0; i < position.count; i++) expect(Math.abs(v.fromBufferAttribute(position, i).length() - 1)).toBeLessThan(0.2 * Math.sqrt(3));
  });

  it('leaves geometry coarser than the grid as it is', () => {
    const box = new BoxGeometry(2, 2, 2);
    const coarse = clusterVertices(box, 0.1);
    expect(triangles(coarse)).toBe(triangles(box));
    expect(bounds(coarse).equals(bounds(box))).toBe(true);
  });

  it('reads geometry without an index', () => {
    const plane = new PlaneGeometry(1, 1, 50, 50).toNonIndexed();
    expect(triangles(clusterVertices(plane, 0.25))).toBeLessThan(triangles(plane) / 50);
  });

  it('keeps each triangle once and facing the same way', () => {
    const plane = new PlaneGeometry(1, 1, 40, 40);
    const coarse = clusterVertices(plane, 0.2);
    const index = coarse.index!;
    const position = coarse.getAttribute('position');
    const seen = new Set<string>();
    const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
    for (let t = 0; t < index.count; t += 3) {
      const ids = [index.getX(t), index.getX(t + 1), index.getX(t + 2)];
      expect(new Set(ids).size).toBe(3);
      const key = [...ids].sort((x, y) => x - y).join();
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      a.fromBufferAttribute(position, ids[0]!);
      b.fromBufferAttribute(position, ids[1]!);
      c.fromBufferAttribute(position, ids[2]!);
      // The plane faces +z.
      expect(b.sub(a).cross(c.sub(a)).z).toBeGreaterThanOrEqual(0);
    }
  });

  it('puts each merged vertex at the mean of its cell', () => {
    // Two triangles sharing no cell but one: the corners at x 0.01 and 0.03 merge.
    const geometry = new BufferGeometry().setAttribute(
      'position',
      new BufferAttribute(new Float32Array([0.01, 0.05, 0.05, 1.05, 0.05, 0.05, 0.05, 1.05, 0.05, 0.03, 0.05, 0.05, 0.05, 2.05, 0.05, 1.05, 2.05, 0.05]), 3),
    );
    const coarse = clusterVertices(geometry, 0.1);
    const position = coarse.getAttribute('position');
    const points = Array.from({ length: position.count }, (_, i) => [position.getX(i), position.getY(i), position.getZ(i)].map((c) => c.toFixed(4)).join());
    expect(points).toContain('0.0200,0.0500,0.0500');
    expect(points).toContain('1.0500,2.0500,0.0500');
    expect(Array.from(coarse.index!.array)).toEqual([0, 1, 2, 0, 3, 4]);
  });

  it('keeps a triangle that two collapse into once', () => {
    const geometry = new BufferGeometry().setAttribute(
      'position',
      new BufferAttribute(new Float32Array([0.01, 0.01, 0, 1.01, 0.01, 0, 0.01, 1.01, 0, 0.02, 0.02, 0, 1.02, 0.02, 0, 0.02, 1.02, 0]), 3),
    );
    expect(Array.from(clusterVertices(geometry, 0.1).index!.array)).toEqual([0, 1, 2]);
  });

  it('indexes with 32 bits only when the vertices need them', () => {
    expect(clusterVertices(new PlaneGeometry(1, 1, 10, 10), 0.01).index!.array).toBeInstanceOf(Uint16Array);
    const big = clusterVertices(new PlaneGeometry(1, 1, 300, 300), 0.001);
    expect(big.getAttribute('position').count).toBeGreaterThan(65535);
    expect(big.index!.array).toBeInstanceOf(Uint32Array);
  });
});
