import { BufferAttribute, BufferGeometry } from 'three/webgpu';

const OFFSET = 2 ** 16;
const SPAN = 2 ** 17;

/**
 * A coarser copy of `geometry`'s positions by vertex clustering (Rossignac
 * and Borrel 1993): the vertices in each cube of side `grid` become one, at
 * their mean, and triangles left with fewer than three corners, or twice
 * over, are dropped. It keeps the shape within a cube's diagonal and costs
 * one pass. It may close small holes and thin walls, which a shadow seen
 * from afar does not show. Only positions are kept.
 *
 * Cells are keyed in 17 bits a side, so geometry must lie within 65536
 * cubes of the origin. Place it near the origin first.
 */
export function clusterVertices(geometry: BufferGeometry, grid: number): BufferGeometry {
  const position = geometry.getAttribute('position');
  const cellOf = new Map<number, number>();
  const sums: number[] = [];
  const counts: number[] = [];
  const remap = new Uint32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const key = ((Math.floor(x / grid) + OFFSET) * SPAN + Math.floor(y / grid) + OFFSET) * SPAN + Math.floor(z / grid) + OFFSET;
    let cell = cellOf.get(key);
    if (cell === undefined) {
      cell = counts.length;
      cellOf.set(key, cell);
      sums.push(0, 0, 0);
      counts.push(0);
    }
    sums[cell * 3]! += x;
    sums[cell * 3 + 1]! += y;
    sums[cell * 3 + 2]! += z;
    counts[cell]!++;
    remap[i] = cell;
  }

  const index = geometry.index;
  const corners = index ? index.count : position.count;
  const kept: number[] = [];
  // Numbers key faster than strings, while three indices fit in 53 bits.
  const numeric = counts.length <= SPAN;
  const seen = new Set<number | string>();
  for (let t = 0; t + 2 < corners; t += 3) {
    const a = remap[index ? index.getX(t) : t]!;
    const b = remap[index ? index.getX(t + 1) : t + 1]!;
    const c = remap[index ? index.getX(t + 2) : t + 2]!;
    if (a === b || b === c || a === c) continue;
    const lo = Math.min(a, b, c);
    const hi = Math.max(a, b, c);
    const mid = a + b + c - lo - hi;
    const key = numeric ? (lo * SPAN + mid) * SPAN + hi : `${lo},${mid},${hi}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(a, b, c);
  }

  const out = new Float32Array(counts.length * 3);
  for (let cell = 0; cell < counts.length; cell++)
    for (let k = 0; k < 3; k++) out[cell * 3 + k] = sums[cell * 3 + k]! / counts[cell]!;
  const result = new BufferGeometry();
  result.setAttribute('position', new BufferAttribute(out, 3));
  result.setIndex(new BufferAttribute(counts.length > 65535 ? new Uint32Array(kept) : new Uint16Array(kept), 1));
  result.computeBoundingSphere();
  return result;
}
