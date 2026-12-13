import { Matrix4, StorageInstancedBufferAttribute, type Camera, type Renderer } from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  acos,
  atomicAdd,
  atomicLoad,
  atomicMax,
  atomicMin,
  atomicStore,
  clamp,
  dot,
  float,
  floor,
  instanceIndex,
  length,
  log2,
  max,
  min,
  select,
  sin,
  sqrt,
  storage,
  uint,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import type { LightField } from '../lighting/LightField.js';
import { FLOATS_PER_LIGHT } from '../lighting/pack.js';
import type { TslNode } from '../lighting/tsl.js';
import { UNBOUNDED_RADIUS, coneTouchesRect, depthBin, hasCone, projectionTerms, sphereTouchesRect } from './bounds.js';

const pick = select as unknown as (c: TslNode, a: TslNode, b: TslNode) => TslNode;

/** Radius of a light with unbounded range: above `UNBOUNDED_RADIUS`, so the tile pass takes it as everywhere. */
const UNBOUNDED = 3.0e38;
const EMPTY = 0xffffffff;
/** A light kept at the last update weighs this many times its importance, as in noctil-core. */
const KEEP = 1.5;
/** Importance histogram: log2 from `LOWEST`, `STEPS` buckets per doubling. */
const BUCKETS = 256;
const STEPS = 4;
const LOWEST = -48;

/**
 * Depth binning on the GPU: what `DepthBinner` does in the Rust core, in
 * compute passes, so the CPU only copies the packed lights up.
 *
 * 1. Each light gets its bounding sphere, is tested against the view, and
 *    counted in the depth bin of its nearest point (or set aside, out of
 *    view, or past the limit).
 * 2. One thread turns the counts into where each bin's lights start.
 * 3. Each light takes the next place of its bin, writes itself there in
 *    camera space with its sphere and shadow record, and widens the
 *    `[first, last]` range of every bin its depth range covers.
 *
 * Lights end up ordered by the bin of their nearest point, which is all the
 * ranges need. Inside a bin their order is whatever the GPU made it. Lights
 * out of view come last, with a sphere of radius -1 that reaches no tile.
 *
 * Past `limit` lights in view, only the most important stay in view, by
 * the importance noctil-core uses: lights are counted in a histogram of its
 * log2, one thread finds the bucket where the limit falls, and that bucket
 * fills what room is left in whatever order the GPU takes them. So a light
 * dropped is at most a bucket (2^(1/4)) more important than one kept.
 */
export class GpuBinner {
  readonly capacity: number;
  /** Packed lights in world space, in input order: write them, then `update`. */
  readonly input: StorageInstancedBufferAttribute;
  /** Shadow records in input order, `floatsPerShadow` floats a light. */
  readonly shadowInput: StorageInstancedBufferAttribute;
  /** Sorted lights in camera space. */
  readonly viewLights: StorageInstancedBufferAttribute;
  /** World bounding sphere of each sorted light, radius -1 when out of view. */
  readonly spheres: StorageInstancedBufferAttribute;
  /** Shadow records of the sorted lights. */
  readonly shadows: StorageInstancedBufferAttribute;
  /** `[first, last]` sorted index per bin, as pairs of u32, `[u32::MAX, 0]` when empty. */
  readonly bins: StorageInstancedBufferAttribute;
  /** One u32: how many lights are in view, the first of the sorted ones. */
  readonly visible: StorageInstancedBufferAttribute;

  /** Most lights left in view. Past it the least important are set aside. */
  limit = Infinity;
  fadeFrames = 0;
  private readonly duration = uniform(1);
  private readonly resetFade = uniform(false);

  private readonly count = uniform(0, 'uint');
  private readonly room = uniform(0, 'uint');
  private readonly near = uniform(0.1);
  private readonly far = uniform(1);
  private readonly view = uniform(new Matrix4());
  private readonly proj = uniform(new Matrix4());
  private readonly passes: TslNode[];
  private readonly movers = new Map<LightField, { node: TslNode; motion: LightField['motion']; start: TslNode; lights: TslNode; version: number }>();

  constructor(capacity: number, binCount: number, floatsPerShadow: number) {
    this.capacity = Math.max(capacity, 1);
    const n = this.capacity;
    this.input = new StorageInstancedBufferAttribute(new Float32Array(n * FLOATS_PER_LIGHT), 4);
    this.shadowInput = new StorageInstancedBufferAttribute(new Float32Array(n * floatsPerShadow), 4);
    this.viewLights = new StorageInstancedBufferAttribute(new Float32Array(n * FLOATS_PER_LIGHT), 4);
    this.spheres = new StorageInstancedBufferAttribute(new Float32Array(n * 4), 4);
    this.shadows = new StorageInstancedBufferAttribute(new Float32Array(n * floatsPerShadow), 4);
    this.bins = new StorageInstancedBufferAttribute(new Uint32Array(binCount * 2), 1);
    this.visible = new StorageInstancedBufferAttribute(new Uint32Array(1), 1);
    // Per light: depth bounds, bucket (later bin), signed fade ticks.
    // Positive ticks mark selected lights. Passes may bind at
    // most 8 storage buffers, so the counts below share one buffer too.
    const keys = new StorageInstancedBufferAttribute(new Float32Array(n * 4), 4);
    // Per bin, and one more for the lights out of view: the count, then where
    // the bin starts. Then the importance histogram, the bucket the limit
    // falls in, the room left in it and the places taken there.
    const histogramAt = (binCount + 1) * 2;
    const counts = new StorageInstancedBufferAttribute(new Uint32Array(histogramAt + BUCKETS + 3), 1);

    const lights: TslNode = storage(this.input, 'vec4', this.input.count).toReadOnly();
    const shadowIn: TslNode = storage(this.shadowInput, 'vec4', this.shadowInput.count).toReadOnly();
    const viewOut: TslNode = storage(this.viewLights, 'vec4', this.viewLights.count);
    const sphereOut: TslNode = storage(this.spheres, 'vec4', this.spheres.count);
    const shadowOut: TslNode = storage(this.shadows, 'vec4', this.shadows.count);
    const binOut: TslNode = storage(this.bins, 'uint', this.bins.count).toAtomic();
    const keyOf: TslNode = storage(keys, 'vec4', keys.count);
    const counter: TslNode = storage(counts, 'uint', counts.count).toAtomic();
    const countOf = (bin: TslNode) => counter.element(bin);
    const startOf = (bin: TslNode) => counter.element(bin.add(binCount + 1));
    const bucketOf = (b: TslNode) => counter.element(uint(histogramAt).add(b));
    const cutAt = counter.element(histogramAt + BUCKETS);
    const leftAt = counter.element(histogramAt + BUCKETS + 1);
    const takenAt = counter.element(histogramAt + BUCKETS + 2);
    const shadowRows = floatsPerShadow / 4;
    const bins = binCount;

    const near: TslNode = this.near;
    const far: TslNode = this.far;
    const view: TslNode = this.view;
    const proj: TslNode = this.proj;
    const binOf = (depth: TslNode) => uint(depthBin(depth, near, far, bins));

    /** World bounding sphere of light `i`, as `bounding_sphere` in noctil-core. */
    const sphereOf = (i: TslNode): TslNode => {
      const a: TslNode = lights.element(i.mul(4));
      const b: TslNode = lights.element(i.mul(4).add(1));
      const c: TslNode = lights.element(i.mul(4).add(2));
      const t: TslNode = lights.element(i.mul(4).add(3));
      const scale: TslNode = length(c.xyz);
      const coneCos: TslNode = clamp(c.w.div(max(scale, 1e-20)), 0, 1);
      const angle = acos(coneCos);
      const wide = angle.greaterThan(Math.PI / 4);
      const r = a.w.div(max(coneCos.mul(2), 1e-20));
      const offset = pick(wide, a.w.mul(coneCos), r);
      const coneRadius = pick(wide, a.w.mul(sin(angle)), r);
      const spotCentre = a.xyz.sub(c.xyz.div(max(scale, 1e-20)).mul(offset));
      const isSpot = scale.greaterThan(0).and(b.w.greaterThanEqual(0));
      const reach = length(t.xyz).mul(sqrt(t.w.mul(t.w).add(1)));
      const radius = pick(a.w.lessThanEqual(0), float(UNBOUNDED), pick(isSpot, coneRadius, a.w.add(reach)));
      const centre = pick(isSpot.and(a.w.greaterThan(0)), spotCentre, a.xyz);
      return vec4(centre, radius);
    };

    // Pass 0: clear the counts and ranges.
    const clear = Fn(() => {
      const i = instanceIndex;
      If(i.lessThanEqual(uint(bins)), () => {
        atomicStore(countOf(i), uint(0));
      });
      If(i.lessThan(uint(bins)), () => {
        atomicStore(binOut.element(i.mul(2)), uint(EMPTY));
        atomicStore(binOut.element(i.mul(2).add(1)), uint(0));
      });
      If(i.lessThan(uint(BUCKETS + 3)), () => {
        atomicStore(bucketOf(i), uint(0));
      });
    })().compute(Math.max(bins + 1, BUCKETS + 3));

    // Pass 1: cull, and count each light in view in the histogram of its
    // importance. Preserve the previous weight until selection is known.
    const cull = Fn(() => {
      const i = instanceIndex;
      If(i.lessThan(this.count), () => {
        const sphere: TslNode = sphereOf(i).toVar();
        const b: TslNode = lights.element(i.mul(4).add(1));
        const r: TslNode = sphere.w;
        const unbounded = r.greaterThan(UNBOUNDED_RADIUS);
        const centre: TslNode = view.mul(vec4(sphere.xyz, 1)).xyz.toVar();
        const depth = centre.z.negate();
        // Only perspective side planes pass through the eye. Other cameras
        // keep the lights as in the CPU binner and the tile pass.
        const perspective: TslNode = proj.element(3).element(3).equal(0);
        const inView = depth
          .add(r)
          .greaterThanEqual(near)
          .and(depth.sub(r).lessThanEqual(far))
          .and(sphereTouchesRect(projectionTerms(proj), centre, r, -1, 1, -1, 1));
        const lit = b.x.notEqual(0).or(b.y.notEqual(0)).or(b.z.notEqual(0));
        const lo = pick(unbounded, near, max(depth.sub(r), near));
        const hi = pick(unbounded, far, min(depth.add(r), far));
        const visible: TslNode = lit.and(perspective.not().or(unbounded).or(inView)).toVar();
        // Reject offscreen beams before they can displace visible lights.
        // Use the same cone markers as the tile pass, including edge fades.
        const spot: TslNode = lights.element(i.mul(4).add(2));
        const cone = hasCone(spot, lights.element(i.mul(4).add(3)).w).and(b.w.greaterThanEqual(0));
        If(visible.and(perspective).and(unbounded.not()).and(cone), () => {
          const light: TslNode = lights.element(i.mul(4));
          const apex = view.mul(vec4(light.xyz, 1)).xyz;
          const direction = view.mul(vec4(spot.xyz, 0)).xyz;
          visible.assign(coneTouchesRect(projectionTerms(proj), vec4(apex, light.w), vec4(direction, spot.w), -1, 1, -1, 1));
        });

        const luminance: TslNode = dot(b.xyz, vec3(0.2126, 0.7152, 0.0722));
        const cover = r.div(max(length(centre), r));
        const previous: TslNode = keyOf.element(i).w.toVar();
        const held = pick(previous.greaterThan(0), float(KEEP), float(1));
        const importance = luminance.mul(cover).mul(cover).mul(held);
        const bucket = clamp(floor(log2(max(importance, 1e-30)).sub(LOWEST).mul(STEPS)), 0, BUCKETS - 1);
        keyOf.element(i).assign(vec4(lo, hi, pick(visible, bucket, float(-1)), previous));
        If(visible, () => {
          atomicAdd(bucketOf(uint(bucket)), uint(1));
        });
      });
    })().compute(n);

    // Pass 2: walking down from the most important bucket, finds the one
    // where the limit falls, and the room left in it.
    const room: TslNode = this.room;
    const cut = Fn(() => {
      const at = uint(0).toVar();
      const left = uint(room).toVar();
      const sum = uint(0).toVar();
      const found = uint(0).toVar();
      Loop(BUCKETS, ({ i }: { i: TslNode }) => {
        const k = uint(BUCKETS - 1).sub(uint(i));
        const n: TslNode = (atomicLoad(bucketOf(k)) as TslNode).toVar();
        If(found.equal(uint(0)).and(sum.add(n).greaterThan(room)), () => {
          at.assign(k);
          left.assign(uint(room).sub(sum));
          found.assign(uint(1));
        });
        sum.addAssign(n);
      });
      atomicStore(cutAt, at);
      atomicStore(leftAt, left);
    })().compute(1);

    // Pass 3: lights below that bucket, and those past the room in it, are
    // set aside. The rest are counted in the bin of their nearest point.
    const place = Fn(() => {
      const i = instanceIndex;
      If(i.lessThan(this.count), () => {
        const record: TslNode = keyOf.element(i).toVar();
        const visible = record.z.greaterThanEqual(0);
        const bucket: TslNode = uint(max(record.z, 0)).toVar();
        const at: TslNode = atomicLoad(cutAt) as TslNode;
        const kept: TslNode = visible.and(bucket.greaterThan(at)).toVar();
        If(visible.and(bucket.equal(at)), () => {
          kept.assign((atomicAdd(takenAt, uint(1)) as TslNode).lessThan(atomicLoad(leftAt) as TslNode));
        });
        // Reset on a new input layout. Keep fading lights in the depth bins
        // until their last tick, without giving them the selection bonus.
        const duration: TslNode = this.duration;
        const previous = record.w.abs();
        const up = pick(this.resetFade, duration, min(previous.add(1), duration));
        const down = pick(visible.and(this.resetFade.not()), max(previous.sub(1), 0), float(0));
        const ticks = pick(kept, up, down.negate()).toVar();
        const placed = pick(ticks.notEqual(0), binOf(record.x), uint(bins));
        keyOf.element(i).assign(vec4(record.x, record.y, float(placed), ticks));
        atomicAdd(countOf(placed), uint(1));
      });
    })().compute(n);

    // Pass 4: where each bin's lights start. The lights out of view start
    // after all those in view.
    const visibleOut: TslNode = storage(this.visible, 'uint', 1);
    const prefix = Fn(() => {
      const sum = uint(0).toVar();
      Loop(bins + 1, ({ i }: { i: TslNode }) => {
        const k = uint(i);
        atomicStore(startOf(k), sum);
        If(k.equal(uint(bins)), () => {
          visibleOut.element(0).assign(sum);
        });
        sum.addAssign(atomicLoad(countOf(k)) as TslNode);
        atomicStore(countOf(k), uint(0));
      });
    })().compute(1);

    // Pass 5: each light takes its place, written in camera space, and
    // widens the range of the bins it covers.
    const scatter = Fn(() => {
      const i = instanceIndex;
      If(i.lessThan(this.count), () => {
        const record: TslNode = keyOf.element(i).toVar();
        const key: TslNode = uint(record.z).toVar();
        const taken: TslNode = atomicAdd(countOf(key), uint(1));
        const slot: TslNode = (atomicLoad(startOf(key)) as TslNode).add(taken).toVar();
        const a: TslNode = lights.element(i.mul(4));
        const c: TslNode = lights.element(i.mul(4).add(2));
        const t: TslNode = lights.element(i.mul(4).add(3));
        viewOut.element(slot.mul(4)).assign(vec4(view.mul(vec4(a.xyz, 1)).xyz, a.w));
        const color: TslNode = lights.element(i.mul(4).add(1));
        viewOut.element(slot.mul(4).add(1)).assign(vec4(color.rgb.mul(record.w.abs().div(this.duration)), color.w));
        viewOut.element(slot.mul(4).add(2)).assign(vec4(view.mul(vec4(c.xyz, 0)).xyz, c.w));
        viewOut.element(slot.mul(4).add(3)).assign(vec4(view.mul(vec4(t.xyz, 0)).xyz, t.w));
        for (let row = 0; row < shadowRows; row++)
          shadowOut.element(slot.mul(shadowRows).add(row)).assign(shadowIn.element(i.mul(shadowRows).add(row)));
        const visible = key.lessThan(uint(bins));
        const sphere: TslNode = sphereOf(i);
        sphereOut.element(slot).assign(pick(visible, vec4(sphere.xyz, min(sphere.w, 3.4e38)), vec4(0, 0, 0, -1)));
        If(visible, () => {
          Loop({ start: binOf(record.x), end: binOf(record.y).add(1), type: 'uint', condition: '<' }, ({ i: bin }: { i: TslNode }) => {
            atomicMin(binOut.element(bin.mul(2)), slot);
            atomicMax(binOut.element(bin.mul(2).add(1)), slot);
          });
        });
      });
    })().compute(n);

    this.passes = [clear, cull, cut, place, prefix, scatter];
  }

  /**
   * Writes the lights of `field` into `input` from light `offset` on, each
   * moved by its `motion` on the GPU. Call before `update`. The field's
   * buffer is uploaded only when the field changed.
   */
  moveField(renderer: Renderer, field: LightField, offset: number, count: number): void {
    let pass = this.movers.get(field);
    if (!pass || pass.motion !== field.motion) {
      pass?.node.dispose();
      const motion = field.motion!;
      const from: TslNode = storage(field.attribute, 'vec4', field.attribute.count).toReadOnly();
      const to: TslNode = storage(this.input, 'vec4', this.input.count);
      const start = uniform(0, 'uint');
      const lights = uniform(0, 'uint');
      const node = Fn(() => {
        const i = instanceIndex;
        If(i.lessThan(lights), () => {
          const out = i.add(start).mul(4);
          const base: TslNode = from.element(i.mul(4));
          to.element(out).assign(vec4(motion(i, base.xyz), base.w));
          for (let row = 1; row < 4; row++) to.element(out.add(row)).assign(from.element(i.mul(4).add(row)));
        });
      })().compute(1);
      pass = { node, motion, start, lights, version: -1 };
      this.movers.set(field, pass);
    }
    if (pass.version !== field.version) {
      field.attribute.needsUpdate = true;
      pass.version = field.version;
    }
    pass.start.value = offset;
    pass.lights.value = count;
    pass.node.count = Math.max(count, 1);
    renderer.compute(pass.node);
  }

  /**
   * Bins the first `count` lights of `input` as `camera` sees them. The
   * first `uploaded` of them come from the CPU and are uploaded (those past
   * them were written on the GPU). Shadow records are uploaded for the
   * first `shadowed` lights, and none when it is 0: they stay as last uploaded.
   */
  update(renderer: Renderer, camera: Camera, count: number, shadowed = 0, uploaded = count): void {
    const { near, far } = camera as Camera & { near: number; far: number };
    const duration = Math.max(1, this.fadeFrames);
    this.resetFade.value = this.count.value !== count || this.duration.value !== duration;
    this.duration.value = duration;
    this.count.value = count;
    this.room.value = Math.min(this.limit, count, 2 ** 32 - 1);
    this.near.value = near;
    this.far.value = far;
    this.view.value.copy(camera.matrixWorldInverse);
    this.proj.value.copy(camera.projectionMatrix);
    uploadFirst(this.input, uploaded * FLOATS_PER_LIGHT);
    uploadFirst(this.shadowInput, shadowed * (this.shadowInput.array.length / this.capacity));
    const [clear, cull, cut, place, prefix, scatter] = this.passes;
    for (const pass of [cull, place, scatter]) pass!.count = Math.max(count, 1);
    renderer.compute([clear, cull, cut, place, prefix, scatter]);
  }

  dispose(): void {
    for (const pass of this.passes) pass.dispose();
    for (const mover of this.movers.values()) mover.node.dispose();
    this.movers.clear();
  }
}

/** Uploads the first `floats` of an attribute, if any. */
export function uploadFirst(attribute: StorageInstancedBufferAttribute, floats: number): void {
  if (floats <= 0) return;
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, floats);
  attribute.needsUpdate = true;
}
