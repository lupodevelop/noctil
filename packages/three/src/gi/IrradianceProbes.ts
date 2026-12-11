import {
  Box3,
  DepthTexture,
  HalfFloatType,
  PerspectiveCamera,
  RenderTarget,
  StorageInstancedBufferAttribute,
  Vector3,
  type Camera,
  type Renderer,
  type Scene,
} from 'three/webgpu';
import {
  Fn,
  Loop,
  dot,
  float,
  floor,
  int,
  ivec2,
  length,
  max,
  min,
  perspectiveDepthToViewZ,
  storage,
  textureLoad,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';
import { FACES, placeFaceCamera } from '../shadows/cubeFaces.js';
import { cubeLookup } from '../shadows/cubeLookup.js';
import { NestedRender } from '../pipeline/NestedRender.js';

export interface IrradianceProbeOptions {
  /** The volume the probes fill. Fragments outside it use the nearest probes. */
  box: Box3;
  /** Probes along x, y and z, at least 2 each, corners of `box` included. */
  counts: [number, number, number];
  /** Cube face side in texels for each capture. */
  faceSize?: number;
  /** Cube faces captured per frame. A probe takes 6. */
  facesPerFrame?: number;
  /** How far a probe sees, the box diagonal by default. */
  range?: number;
  /** Side of the distance map each cube face keeps, for visibility. Divides `faceSize`. */
  visibilitySize?: number;
}

const NEAR = 0.05;
/** Spherical harmonics up to band 2: nine coefficients a probe. */
const SH = 9;
const _position = new Vector3();
const _eye = new Vector3();

/** The nine real SH basis functions at unit direction `d`, as Three.js `SphericalHarmonics3.getBasisAt`. */
function basis(d: TslNode): TslNode[] {
  const { x, y, z } = d as { x: TslNode; y: TslNode; z: TslNode };
  return [
    float(0.282095),
    y.mul(0.488603),
    z.mul(0.488603),
    x.mul(0.488603),
    x.mul(y).mul(1.092548),
    y.mul(z).mul(1.092548),
    z.mul(z).mul(3).sub(1).mul(0.315392),
    x.mul(z).mul(1.092548),
    x.mul(x).sub(y.mul(y)).mul(0.546274),
  ];
}

/**
 * Diffuse indirect light from a grid of probes.
 *
 * Each probe renders a small cube of the scene around it, lit the way the
 * scene is lit, and a compute pass projects it on spherical harmonics. A
 * fragment blends the eight probes around it, each weighted by distance, by
 * whether it lies in front of the surface and by whether it can see the
 * fragment. Captures see the light the probes already hold, so every round
 * adds one more bounce.
 *
 * A few cube faces are captured each frame, probe after probe, so the light
 * follows changes in the scene within `count * 6 / facesPerFrame` frames.
 * Each round starts from the probes nearest the camera.
 *
 * Each probe also keeps the distance to the surfaces around it, so a
 * fragment hidden from a probe by a wall does not take its light.
 *
 * The probes see the scene background as sky, so they replace ambient,
 * hemisphere and light-probe lights, which stand in for it.
 */
export class IrradianceProbes {
  readonly count: number;
  /** @internal Nine vec4 a probe: radiance SH coefficients in xyz. */
  readonly data: StorageInstancedBufferAttribute;
  readonly options: Required<IrradianceProbeOptions>;
  /** @internal True while a capture renders: lights must not start another one. */
  capturing = false;

  private readonly camera = new PerspectiveCamera();
  /**
   * @internal
   * Per probe, face and texel of the distance map: mean distance to the
   * nearest surface and mean squared distance, over the texels it covers.
   */
  readonly visibility: StorageInstancedBufferAttribute;
  private readonly scratch: RenderTarget;
  /** SH sums and solid angle of the probe being captured, face after face. */
  private readonly partial: StorageInstancedBufferAttribute;
  private readonly probe = uniform(0, 'int');
  private readonly project: TslNode[];
  private readonly cell: Vector3;
  private readonly nested = new NestedRender();
  private order: number[] = [];
  private next = 0;
  private face = 0;
  private lastFrame = -1;

  constructor(options: IrradianceProbeOptions) {
    const { box, counts } = options;
    if (counts.some((c) => !Number.isInteger(c) || c < 2)) throw new Error('IrradianceProbes: counts must be integers of at least 2');
    this.options = { faceSize: 16, facesPerFrame: 6, range: box.min.distanceTo(box.max), visibilitySize: 8, ...options };
    const { faceSize, visibilitySize } = this.options;
    if (faceSize % visibilitySize !== 0) throw new Error('IrradianceProbes: visibilitySize must divide faceSize');
    this.count = counts[0] * counts[1] * counts[2];
    this.cell = box.max
      .clone()
      .sub(box.min)
      .divide(new Vector3(counts[0] - 1, counts[1] - 1, counts[2] - 1));
    this.data = new StorageInstancedBufferAttribute(new Float32Array(this.count * SH * 4), 4);
    this.visibility = new StorageInstancedBufferAttribute(new Float32Array(this.count * FACES.length * visibilitySize ** 2 * 2), 2);
    this.partial = new StorageInstancedBufferAttribute(new Float32Array((SH + 1) * 4), 4);
    this.scratch = new RenderTarget(faceSize, faceSize, { type: HalfFloatType, depthBuffer: true });
    this.scratch.depthTexture = new DepthTexture(faceSize, faceSize);
    this.project = FACES.map((_, face) => this.projection(face));
  }

  /** Where probe `index` sits. */
  position(index: number, target = new Vector3()): Vector3 {
    const [cx, cy] = this.options.counts;
    const at = new Vector3(index % cx, Math.floor(index / cx) % cy, Math.floor(index / (cx * cy)));
    return target.copy(this.options.box.min).add(at.multiply(this.cell));
  }

  /**
   * Captures the next cube faces, once per frame. Call it from a render of
   * `scene`, before the lit pass reads the probes.
   */
  update(renderer: Renderer, scene: Scene, camera: Camera, frameId: number): void {
    if (this.capturing || frameId === this.lastFrame) return;
    this.lastFrame = frameId;
    this.capturing = true;
    try {
      // The scene keeps its background: the probes capture it.
      this.nested.run(renderer, scene, false, () => {
        for (let budget = this.options.facesPerFrame; budget > 0; budget--) {
          if (this.next === 0 && this.face === 0) this.order = this.byDistance(camera);
          const probe = this.order[this.next]!;
          placeFaceCamera(this.camera, this.position(probe, _position), this.face, NEAR, this.options.range);
          renderer.setRenderTarget(this.scratch);
          renderer.render(scene, this.camera);
          this.probe.value = probe;
          renderer.compute(this.project[this.face]!);
          if (++this.face < FACES.length) continue;
          this.face = 0;
          this.next = (this.next + 1) % this.count;
        }
      });
    } finally {
      this.capturing = false;
    }
  }

  /** Probe indices, nearest to `camera` first. */
  private byDistance(camera: Camera): number[] {
    _eye.setFromMatrixPosition(camera.matrixWorld);
    const distance = Array.from({ length: this.count }, (_, i) => this.position(i, _position).distanceToSquared(_eye));
    return Array.from({ length: this.count }, (_, i) => i).sort((a, b) => distance[a]! - distance[b]!);
  }

  /**
   * Adds the captured `face` of the current probe to its spherical
   * harmonics, each texel weighted by the solid angle it covers, and writes
   * the face's distance map. The first face starts the sums and the last
   * one normalises them into the probe.
   */
  private projection(face: number): TslNode {
    const { faceSize: size, visibilitySize, range } = this.options;
    const block = size / visibilitySize;
    const { forward, right, up } = FACES[face]!;
    const out: TslNode = storage(this.data, 'vec4', this.data.count);
    const partial: TslNode = storage(this.partial, 'vec4', this.partial.count);
    const moments: TslNode = storage(this.visibility, 'vec2', this.visibility.count);
    const color = this.scratch.texture;
    const depth = this.scratch.depthTexture!;
    return Fn(() => {
      const sums = Array.from({ length: SH }, (_, k) => (face === 0 ? vec3(0) : partial.element(k).xyz).toVar());
      const total: TslNode = (face === 0 ? float(0) : partial.element(SH).x).toVar();
      const cells = this.probe
        .mul(FACES.length)
        .add(face)
        .mul(visibilitySize * visibilitySize);
      Loop({ start: int(0), end: int(visibilitySize * visibilitySize), type: 'int', condition: '<' }, ({ i }: { i: TslNode }) => {
        moments.element(cells.add(i)).assign(vec2(0));
      });
      Loop({ start: int(0), end: int(size * size), type: 'int', condition: '<' }, ({ i }: { i: TslNode }) => {
        const x = i.mod(size);
        const y = i.div(size);
        // Texel centre on the face, in [-1, 1], with rows going down.
        const u = float(x)
          .add(0.5)
          .mul(2 / size)
          .sub(1);
        const v = float(1).sub(
          float(y)
            .add(0.5)
            .mul(2 / size),
        );
        const direction = vec3(...forward.toArray())
          .add(vec3(...right.toArray()).mul(u))
          .add(vec3(...up.toArray()).mul(v));
        const r2: TslNode = dot(direction, direction);
        const weight = r2.mul(r2.sqrt()).reciprocal();
        const texel = ivec2(x, y);
        const radiance = textureLoad(color, texel).rgb.mul(weight);
        basis(direction.div(r2.sqrt())).forEach((b, k) => sums[k]!.addAssign(radiance.mul(b)));
        total.addAssign(weight);
        // View depth along the face's axis, then along the texel's ray.
        const along = perspectiveDepthToViewZ(textureLoad(depth, texel).x, float(NEAR), float(range)).negate();
        const distance: TslNode = min(along.mul(r2.sqrt()), range);
        const cell = moments.element(cells.add(y.div(block).mul(visibilitySize)).add(x.div(block)));
        cell.addAssign(vec2(distance, distance.mul(distance)).div(block * block));
      });
      if (face < FACES.length - 1) {
        sums.forEach((sum, k) => partial.element(k).assign(vec4(sum, 0)));
        partial.element(SH).assign(vec4(total, 0, 0, 0));
      } else {
        const scale = float(4 * Math.PI).div(total);
        const base = this.probe.mul(SH);
        sums.forEach((sum, k) => out.element(base.add(k)).assign(vec4(sum.mul(scale), 0)));
      }
    })().compute(1);
  }

  /** Irradiance at a world-space `position` on a surface facing unit `normal`, from the eight probes around it. */
  irradianceAt(position: TslNode, normal: TslNode): TslNode {
    const [cx, cy, cz] = this.options.counts;
    const data: TslNode = storage(this.data, 'vec4', this.data.count).toReadOnly();
    const moments: TslNode = storage(this.visibility, 'vec2', this.visibility.count).toReadOnly();
    const origin = vec3(...this.options.box.min.toArray());
    const cell = vec3(...this.cell.toArray());
    const grid: TslNode = position
      .sub(origin)
      .div(cell)
      .clamp(vec3(0), vec3(cx - 1, cy - 1, cz - 1));
    const base: TslNode = min(floor(grid), vec3(cx - 2, cy - 2, cz - 2)).toVar();
    const t: TslNode = grid.sub(base).toVar();
    // Irradiance is linear in the coefficients: each probe's is weighted
    // into one sum, which keeps far fewer values alive than blending the
    // coefficients first. The cosine lobe per coefficient, as Three.js
    // `getShIrradianceAt`.
    const { x, y, z } = normal as { x: TslNode; y: TslNode; z: TslNode };
    const lobe: TslNode[] = [
      float(0.886227),
      y.mul(2 * 0.511664),
      z.mul(2 * 0.511664),
      x.mul(2 * 0.511664),
      x.mul(y).mul(2 * 0.429043),
      y.mul(z).mul(2 * 0.429043),
      z.mul(z).mul(0.743125).sub(0.247708),
      x.mul(z).mul(2 * 0.429043),
      x.mul(x).sub(y.mul(y)).mul(0.429043),
    ].map((l) => l.toVar());
    const sum: TslNode = vec3(0).toVar();
    const total: TslNode = float(0).toVar();
    // Moved off the surface, so a probe does not see the surface itself as
    // the wall in front of it.
    const lifted: TslNode = position.add(normal.mul(0.3 * Math.min(this.cell.x, this.cell.y, this.cell.z))).toVar();
    for (let corner = 0; corner < 8; corner++) {
      const offset = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1] as const;
      const at: TslNode = base.add(vec3(...offset));
      const probe: TslNode = int(at.x)
        .add(int(at.y).mul(cx))
        .add(int(at.z).mul(cx * cy))
        .toVar();
      const index = probe.mul(SH);
      const toward: TslNode = origin.add(at.mul(cell)).sub(position);
      const facing = dot(toward.div(max(length(toward), 1e-4)), normal)
        .add(1)
        .mul(0.5);
      const trilinear = (['x', 'y', 'z'] as const)
        .map((c, i) => (offset[i] ? t[c] : float(1).sub(t[c])))
        .reduce((a: TslNode, b) => a.mul(b));
      // Probes behind the surface count less. The 0.2 still lights a corner whose only lit probes are behind it.
      // A probe not captured yet has distances of zero, so it sees nothing.
      const weight: TslNode = trilinear
        .mul(facing.mul(facing).add(0.2))
        .mul(this.visible(moments, probe, lifted.sub(origin.add(at.mul(cell)))))
        .toVar();
      const irradiance = lobe.reduce((e: TslNode, l, k) => e.add(data.element(index.add(k)).xyz.mul(l)), vec3(0));
      sum.addAssign(irradiance.mul(weight));
      total.addAssign(weight);
    }
    return sum.div(max(total, 1e-6)).max(0);
  }

  /**
   * Chance that probe `probe` sees the point at offset `d` from it, from the
   * distances it recorded around that direction (Chebyshev's bound, as DDGI
   * does), cubed so partly hidden probes fade fast.
   *
   * Reads the nearest texel of the distance map, so the cut follows its
   * texels. Filter bilinearly within the face if the steps show.
   */
  private visible(moments: TslNode, probe: TslNode, offset: TslNode): TslNode {
    const d: TslNode = offset.toVar();
    const size = this.options.visibilitySize;
    const { face, uv } = cubeLookup(d);
    const x = int(
      uv.x
        .mul(size)
        .floor()
        .clamp(0, size - 1),
    );
    const y = int(
      uv.y
        .mul(size)
        .floor()
        .clamp(0, size - 1),
    );
    const m: TslNode = moments.element(
      probe
        .mul(FACES.length)
        .add(face)
        .mul(size * size)
        .add(y.mul(size))
        .add(x),
    );
    const distance: TslNode = length(d);
    const variance: TslNode = max(m.y.sub(m.x.mul(m.x)), 1e-4);
    const gap: TslNode = distance.sub(m.x);
    const chance: TslNode = gap.lessThanEqual(0).select(float(1), variance.div(variance.add(gap.mul(gap))));
    return chance.mul(chance).mul(chance);
  }

  dispose(): void {
    this.scratch.dispose();
    for (const p of this.project) (p as { dispose?(): void }).dispose?.();
  }
}
