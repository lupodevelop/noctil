import { countUnbounded } from './LightUsage.js';
import {
  StorageInstancedBufferAttribute,
  Vector2,
  type Light,
  type NodeBuilder,
  type NodeFrame,
  type PerspectiveCamera,
  type Renderer,
  type Scene,
} from 'three/webgpu';
import { Fn, float, int, normalWorld, positionWorld, renderGroup, storage, uniform } from 'three/tsl';
import { DepthBinner } from '../culling/DepthBinner.js';
import { GpuBinner, uploadFirst } from '../culling/GpuBinner.js';
import { TileMasks } from '../culling/TileMasks.js';
import type { IrradianceProbes } from '../gi/IrradianceProbes.js';
import type { OmniShadow, OmniShadows } from '../shadows/OmniShadows.js';
import type { LightField } from './LightField.js';
import { FLOATS_PER_SHADOW, omniShadowAt, omniShadowFactor, writeShadowRecord } from '../shadows/omniShadowNode.js';
import { forEachLightAtFragment, type LightWalk } from './lightWalk.js';
import { FLOATS_PER_LIGHT, castsShadow, limitReach, packLights, type ShadowLight } from './pack.js';
import { PackedLightsNode } from './PackedLightsNode.js';
import { shadePackedLight, stackDirectLight } from './shade.js';
import { heatNode } from './heat.js';
import { TexelArray } from './texels.js';
import { enableFragmentSubgroups } from './subgroup.js';
import type { TslNode } from './tsl.js';

export interface TiledLightsOptions {
  /** Lights handled here. Further lights use the default Three.js lighting. */
  capacity: number;
  /** Lights to shade at most, within `capacity`, when lowered at run time. */
  room?: () => number;
  /** Lighting updates to fade changes of selection over. */
  fadeFrames?: () => number;
  /** Screen tile size in pixels. */
  tileSize: number;
  /** Uniform view-depth bins between camera near and far. */
  depthBins: number;
  /**
   * Walk lights in step across each subgroup when the device has `subgroups`.
   * Off by default: on Apple GPUs it measured slower.
   */
  scalarize?: boolean;
  /** Cached cube shadows for point and spot lights with `castShadow`. Without it they use Three.js lighting. */
  shadows?: OmniShadows | null;
  /** Diffuse indirect light added to every lit fragment. Read each frame, so it can change. */
  probes?: () => IrradianceProbes | null;
  /** Lights kept in typed arrays, shaded after the light objects. Read each frame. */
  fields?: () => readonly LightField[];
  /** Illuminance under which a light is taken to reach no further (`limitReach`). 0 keeps every range. */
  cutoff?: number;
  edgeFade?: boolean;
  /** Share of indirect light that reaches each fragment, 0 to 1 (ambient occlusion). Read each frame. */
  occlusion?: () => TslNode | null;
  /**
   * Where lights are culled and binned: `cpu` in the Rust core, `gpu` in
   * compute passes (`GpuBinner`), which leaves the CPU only the packing.
   */
  binning?: 'cpu' | 'gpu';
  /** `lights` paints each fragment by the number of lights it walks instead of lighting it. Read each frame. */
  debug?: () => 'lights' | null;
}

const _size = new Vector2();

/**
 * Lights culled with z-binning and per-tile bitmasks.
 *
 * Each frame the lights in view are sorted by depth and binned, in the Rust
 * core (`DepthBinner`) or in compute passes (`GpuBinner`). A compute pass
 * then sets, for every screen tile, one bit per light that reaches the tile
 * (`TileMasks`). A fragment walks only the lights of its depth bin,
 * intersected with its tile mask. Nothing has a per-tile or per-bin
 * capacity, so no light is ever dropped.
 *
 * On the WebGL 2 backend, which has no compute and no storage buffers in
 * fragment shaders, the Rust core bins the lights and sets the masks too,
 * and the fragments read them from textures. Lights that cast a shadow are
 * left to Three.js there, and probes are off.
 */
export class TiledLightsNode extends PackedLightsNode {
  readonly options: TiledLightsOptions;
  private probes: IrradianceProbes | null = null;
  private occlusion: TslNode | null = null;
  private view: 'lights' | null = null;
  private readonly binner: DepthBinner | null = null;
  private readonly gpu: GpuBinner | null = null;
  private readonly masks: TileMasks;

  // Sorted lights in camera space, their spheres, depth bins and shadow
  // records, as the fragments read them. Filled by the CPU, or by the GPU
  // binner's passes.
  private readonly lightData: StorageInstancedBufferAttribute;
  private readonly sphereData: StorageInstancedBufferAttribute;
  private readonly binData: StorageInstancedBufferAttribute;
  private readonly shadowData: StorageInstancedBufferAttribute;
  private readonly uploadPass: TslNode = null;
  /** What the fragments read on the WebGL 2 backend, made when its first shader is. */
  private gl: { binner: DepthBinner; lights: TexelArray; bins: TexelArray<Uint32Array>; masks: TexelArray<Uint32Array> } | null = null;
  protected override readonly runsOnWebGL = true;
  /** How many light objects the GPU binner was last given shadow records for. */
  private shadowed = 0;
  private lastFrame = -1;
  /** The handled lights that cast a shadow, refilled each frame. */
  private readonly casting: ShadowLight[] = [];

  // Read by the fragments. When only the camera moves, Three.js refreshes
  // objects without node materials through their shared groups alone, so
  // these must live in the render group.
  private readonly near = uniform(0.1).setGroup(renderGroup);
  private readonly far = uniform(1).setGroup(renderGroup);
  private readonly tilesX = uniform(1, 'int').setGroup(renderGroup);

  constructor(options: TiledLightsOptions) {
    super(options.capacity, !!options.shadows);
    this.options = options;
    const capacity = Math.max(options.capacity, 1);
    if (options.binning === 'gpu') {
      const gpu = new GpuBinner(capacity, options.depthBins, FLOATS_PER_SHADOW);
      this.gpu = gpu;
      this.lightData = gpu.viewLights;
      this.sphereData = gpu.spheres;
      this.binData = gpu.bins;
      this.shadowData = gpu.shadows;
      this.masks = new TileMasks(capacity, options.tileSize, this.sphereData, this.lightData, gpu.visible);
      return;
    }
    this.binner = new DepthBinner(options.depthBins);
    this.lightData = new StorageInstancedBufferAttribute(new Float32Array(capacity * FLOATS_PER_LIGHT), 4);
    this.sphereData = new StorageInstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.binData = new StorageInstancedBufferAttribute(new Uint32Array(options.depthBins * 2), 2);
    this.shadowData = new StorageInstancedBufferAttribute(new Float32Array(capacity * FLOATS_PER_SHADOW), 4);
    this.masks = new TileMasks(capacity, options.tileSize, this.sphereData, this.lightData);

    // Storage buffers are uploaded only when a pass that binds them has its
    // bindings refreshed, and objects without node materials skip that while
    // only the camera moves: the fragments would keep the light positions and
    // bins of an earlier camera. This one-thread pass binds the lights, bins
    // and shadow records, so each frame's data reaches the GPU before the
    // fragments read it.
    const lights: TslNode = storage(this.lightData, 'vec4', this.lightData.count).toReadOnly();
    const bins: TslNode = storage(this.binData, 'uvec2', this.binData.count).toReadOnly();
    const shadows: TslNode = storage(this.shadowData, 'vec4', this.shadowData.count).toReadOnly();
    const sink: TslNode = storage(new StorageInstancedBufferAttribute(new Float32Array(1), 1), 'float', 1);
    this.uploadPass = Fn(() => {
      sink.element(0).assign(
        lights
          .element(0)
          .x.add(float(bins.element(0).x))
          .add(shadows.element(0).x),
      );
    })().compute(1);
  }

  // Once a light needs another exponent, keep the general shader. Fields
  // can change their packed exponents without changing the scene lights.
  private quadratic = true;

  override setLights(lights: Light[]): this {
    super.setLights(lights);
    if (this.quadratic && !this.onWebGL && (this.options.fields?.().length || this.handled.some(light => 'decay' in light && light.decay !== 2))) {
      this.quadratic = false;
      this.rebuild();
    }
    return this;
  }

  /** The renderer last drawn with, to fit the grid as each object is fetched. */
  private renderer: Renderer | null = null;

  /**
   * Shaders built with and without probes, occlusion or the debug view
   * differ. Three.js reads the key as it fetches each object, before
   * `updateBefore`: the grid fits the framebuffer here, so a new mask buffer
   * reaches the shaders in the frame that needs it.
   */
  override customCacheKey(): number {
    if (this.renderer && !this.fallback) {
      this.watchOptions();
      this.fitGrid(this.renderer);
    }
    return super.customCacheKey() + (this.probes ? 1 : 0) + (this.occlusion ? 2 : 0) + (this.view ? 32 : 0) + (this.quadratic ? 128 : 0);
  }

  override updateBefore(frame: NodeFrame): undefined {
    if (this.fallback) return undefined;
    this.watchShapes();
    const renderer = frame.renderer as Renderer;
    const camera = frame.camera as PerspectiveCamera;
    this.watchOptions();
    const probes = this.probes;
    if (this.gl) return this.binOnWebGL(this.gl, renderer, camera);
    const scene = (frame as NodeFrame & { scene: Scene }).scene;
    // Probe captures render the scene again, through this node. They keep
    // the shadows as they are rather than ask for the slots they see.
    const capturing = probes?.capturing === true;
    if (probes && !capturing) {
      // Probes sample the atlas before the first shadow render. Initialize
      // it as a target first or r186 replaces the texture they bound.
      if (this.lastFrame < 0 && this.options.shadows) renderer.initRenderTarget(this.options.shadows.atlas);
      probes.update(renderer, scene, camera, frame.frameId);
    }
    this.fitGrid(renderer);
    // A pre-pass (depth, normals) renders the same view first: its culling
    // and shadows hold for the main pass too.
    if (frame.frameId === this.lastFrame && this.masks.holds(camera)) return undefined;
    this.lastFrame = frame.frameId;

    // Shadows update before the binner: its results are views on
    // WebAssembly memory, which the shadow slots may grow. `casting` is
    // written over by index, since `length = 0` would free its storage.
    const casting = this.casting;
    let n = 0;
    for (let i = 0; i < this.handled.length; i++) {
      const light = this.handled[i];
      if (castsShadow(light)) casting[n++] = light;
    }
    casting.length = n;
    const ready = this.options.shadows?.update(renderer, scene, camera, casting, !capturing);

    const count = this.gpu ? this.binOnGpu(this.gpu, renderer, camera, ready, capturing) : this.binOnCpu(this.binner!, renderer, camera, ready, capturing);
    this.near.value = camera.near;
    this.far.value = camera.far;
    this.masks.update(renderer, camera, count);
    return undefined;
  }

  override setupLights(builder: NodeBuilder, lightNodes: Parameters<PackedLightsNode['setupLights']>[1]): void {
    if (this.fallback) return super.setupLights(builder, lightNodes);
    this.fitGrid(builder.renderer as Renderer);
    if (this.onWebGL) this.fitWebGL();
    stackDirectLight(builder);
    // Read here too: the first shaders are built before the first update.
    this.view = this.options.debug?.() ?? null;
    if (this.view) return this.setupLightCount(builder);
    // Probes capture the sky that ambient lights stand in for: they replace
    // them, where they are on (not on WebGL 2).
    super.setupLights(builder, this.probes && !this.gl ? lightNodes.filter((node) => !isAmbient((node as { light?: Light }).light)) : lightNodes);

    const lights: TslNode = this.gl ? this.gl.lights.node() : storage(this.lightData, 'vec4', this.lightData.count).toReadOnly();
    const omni = this.gl ? undefined : this.options.shadows;
    // On r186 the first use inside a shadow branch can leave the normal
    // unset for fragments lit only by probes.
    if (omni && this.probes) normalWorld.toStack();
    const shadowBuffer: TslNode = storage(this.shadowData, 'vec4', this.shadowData.count).toReadOnly();
    const shadow = omni
      ? (index: TslNode, illuminance: TslNode) =>
          omniShadowFactor(shadowBuffer, omni.atlas.texture, index, illuminance, {
            soft: omni.options.sourceRadius > 0,
            softFrom: omni.options.softFrom,
            ...(omni.options.temporal && { frame: omni.frame }),
          })
      : undefined;

    Fn(() => {
      forEachLightAtFragment(this.walk(builder), (index) => shadePackedLight(builder, this, lights, index, true, shadow, this.lightShapes(), this.profilesNode, this.options.edgeFade, this.quadratic && !this.gl));
    }, 'void')();

    const { irradiance, radiance } = builder.context as unknown as { irradiance: TslNode; radiance: TslNode };
    const probes = this.gl ? null : this.probes;
    if (probes) irradiance.addAssign(probes.irradianceAt(positionWorld, normalWorld));
    // Occlusion darkens only the indirect light, diffuse and specular (from
    // r188 ambient and hemisphere lights add specular too). It is applied
    // here rather than through a pass context: a context with ambient
    // occlusion makes Three.js refresh every object every frame, whatever
    // else it caches. Read here as well: the first shaders are built before
    // the first update.
    this.occlusion = this.options.occlusion?.() ?? null;
    if (this.occlusion) {
      irradiance.mulAssign(this.occlusion);
      radiance.mulAssign(this.occlusion);
    }
  }

  /**
   * Paints the number of lights the fragment walks, which is what its
   * shading costs, through `heatNode`. Nothing else lights it, so only
   * emissive materials show through.
   */
  private setupLightCount(builder: NodeBuilder): void {
    const context = builder.context as unknown as { reflectedLight: { directDiffuse: TslNode }; irradiance: TslNode };
    const count: TslNode = float(0).toVar();
    Fn(() => {
      forEachLightAtFragment(this.walk(builder), () => count.addAssign(1));
    }, 'void')();
    context.reflectedLight.directDiffuse.assign(heatNode(count));
    context.irradiance.mulAssign(0);
  }

  private walk(builder: NodeBuilder): Parameters<typeof forEachLightAtFragment>[0] {
    const masks = this.masks.data!;
    return {
      range: this.rangeOf(),
      masks: this.gl ? this.gl.masks.node() : storage(masks, 'uint', masks.count).toReadOnly(),
      words: this.masks.words,
      tilesX: this.tilesX,
      tileSize: this.options.tileSize,
      depthBins: this.options.depthBins,
      near: this.near,
      far: this.far,
      scalarize: this.options.scalarize === true && !this.gl && enableFragmentSubgroups(builder),
    };
  }

  /** The tile grid the lights were last culled for, and its masks (replaced when the grid outgrows them). */
  get grid(): { tilesX: number; tilesY: number; tileSize: number; masks: StorageInstancedBufferAttribute | null } {
    return { tilesX: this.masks.tilesX, tilesY: this.masks.tilesY, tileSize: this.options.tileSize, masks: this.masks.data };
  }

  /**
   * The sorted lights in camera space and the walk over them, for a compute
   * pass that lights points in view as the fragments are lit. `shadow` gives
   * the share of a light that reaches a world-space point (null without
   * shadows), `profiles` the IES profiles for `profileAt`. `near`, `far` and
   * `tilesX` must hold the camera's and the grid's. Build it again when
   * `grid.masks` changes.
   */
  lightsInView(near: TslNode, far: TslNode, tilesX: TslNode): { lights: TslNode; walk: LightWalk; shadow: ((index: TslNode, world: TslNode) => TslNode) | null; profiles: TslNode } {
    const masks = this.masks.data!;
    const omni = this.options.shadows;
    const shadows: TslNode = omni ? storage(this.shadowData, 'vec4', this.shadowData.count).toReadOnly() : null;
    return {
      profiles: this.profilesNode,
      shadow: omni ? (index, world) => omniShadowAt(shadows, omni.atlas.texture, index, world) : null,
      lights: storage(this.lightData, 'vec4', this.lightData.count).toReadOnly(),
      walk: {
        range: this.rangeOf(),
        masks: storage(masks, 'uint', masks.count).toReadOnly(),
        words: this.masks.words,
        tilesX,
        tileSize: this.options.tileSize,
        depthBins: this.options.depthBins,
        near,
        far,
        scalarize: false,
      },
    };
  }

  override dispose(): void {
    if (this.gl && this.gl.binner !== this.binner) this.gl.binner.dispose();
    for (const texels of [this.gl?.lights, this.gl?.bins, this.gl?.masks]) texels?.texture.dispose();
    this.binner?.dispose();
    this.gpu?.dispose();
    this.masks.dispose();
    this.uploadPass?.dispose();
    super.dispose();
  }

  /** The depth bins as the fragments read them: one uvec2 a bin from the CPU, two uints a bin from the GPU and on WebGL 2. */
  private rangeOf(): (bin: TslNode) => { first: TslNode; last: TslNode } {
    if (this.gl) {
      const bins = this.gl.bins.node();
      return (bin) => ({ first: bins.element(int(bin).mul(2)), last: bins.element(int(bin).mul(2).add(1)) });
    }
    if (this.gpu) {
      const bins: TslNode = storage(this.binData, 'uint', this.binData.count).toReadOnly();
      return (bin) => ({ first: bins.element(int(bin).mul(2)), last: bins.element(int(bin).mul(2).add(1)) });
    }
    const bins: TslNode = storage(this.binData, 'uvec2', this.binData.count).toReadOnly();
    return (bin) => {
      const range: TslNode = bins.element(bin);
      return { first: range.x, last: range.y };
    };
  }

  /**
   * Bins the lights in the Rust core and uploads the sorted lights, their
   * spheres, bins and shadow records. Returns the number of lights kept.
   */
  private binOnCpu(binner: DepthBinner, renderer: Renderer, camera: PerspectiveCamera, ready: ReadonlyMap<ShadowLight, OmniShadow> | undefined, capturing: boolean): number {
    binner.layerOf = this.layerOf;
    const fields = this.options.fields?.() ?? [];
    const { count, viewLights, spheres, bins, order } = binner.update(this.handled, camera, fields, this.capacity, this.options.cutoff, this.options.room?.(), this.options.edgeFade, this.options.fadeFrames?.());
    if (!capturing && this.diagnostics?.enabled) {
      this.recordUsage('cpu', fields, binner.unbounded, binner.candidates, count);
    }
    if (ready) {
      // A light whose shadow is not ready yet is drawn unshadowed. A capture
      // sees it fully hidden instead, so probes do not take its light
      // through walls.
      const data = this.shadowData.array as Float32Array;
      for (let k = 0; k < order.length; k++) {
        // Lights of fields come after the light objects, and cast no shadow.
        const light = this.handled[order[k]!];
        const caster = castsShadow(light) ? light : undefined;
        writeShadowRecord(data, k * FLOATS_PER_SHADOW, caster && ready.get(caster), caster?.distance ?? 0, capturing && caster !== undefined);
      }
    }
    (this.lightData.array as Float32Array).set(viewLights);
    (this.sphereData.array as Float32Array).set(spheres);
    (this.binData.array as Uint32Array).set(bins);
    // Only the lights kept go up: the shaders read no further.
    uploadFirst(this.lightData, viewLights.length);
    uploadFirst(this.sphereData, spheres.length);
    this.binData.needsUpdate = true;
    if (ready) uploadFirst(this.shadowData, count * FLOATS_PER_SHADOW);
    renderer.compute(this.uploadPass!);
    return count;
  }

  /**
   * Packs the lights, objects then fields, and their shadow records in
   * input order for the GPU binner, and runs it. Returns the number of
   * lights taken.
   */
  private binOnGpu(gpu: GpuBinner, renderer: Renderer, camera: PerspectiveCamera, ready: ReadonlyMap<ShadowLight, OmniShadow> | undefined, capturing: boolean): number {
    const input = gpu.input.array as Float32Array;
    const own = Math.min(this.handled.length, this.capacity);
    packLights(own === this.handled.length ? this.handled : this.handled.slice(0, own), input, this.layerOf);
    let count = own;
    const fields = this.options.fields?.() ?? [];
    // Lights each field gets, in the order of the fields, as on the CPU.
    let left = this.capacity - own;
    const taken = fields.map((field) => {
      const n = Math.max(0, Math.min(field.count, left));
      left -= n;
      return n;
    });
    // Fields the CPU copies, then those moved on the GPU, which it leaves alone.
    fields.forEach((field, i) => {
      if (field.motion) return;
      input.set(field.data.subarray(0, taken[i]! * FLOATS_PER_LIGHT), count * FLOATS_PER_LIGHT);
      count += taken[i]!;
    });
    limitReach(input, count, this.options.cutoff ?? 0, this.options.edgeFade);
    const uploaded = count;
    const stats = !capturing && this.diagnostics?.enabled ? this.diagnostics : null;
    let unbounded = stats ? countUnbounded(input, uploaded) : 0;
    fields.forEach((field, i) => {
      if (!field.motion) return;
      gpu.moveField(renderer, field, count, taken[i]!);
      // Motion changes positions only, and these fields bypass cutoff.
      if (stats) unbounded += countUnbounded(field.data, taken[i]!);
      count += taken[i]!;
    });
    // Shadow records go up for the light objects, and over those of objects
    // no longer there, which lights of fields would otherwise take as theirs.
    let records = 0;
    if (ready) {
      const shadows = gpu.shadowInput.array as Float32Array;
      for (let i = 0; i < own; i++) {
        const light = this.handled[i];
        const caster = castsShadow(light) ? light : undefined;
        writeShadowRecord(shadows, i * FLOATS_PER_SHADOW, caster && ready.get(caster), caster?.distance ?? 0, capturing && caster !== undefined);
      }
      records = Math.max(own, this.shadowed);
      shadows.fill(0, own * FLOATS_PER_SHADOW, records * FLOATS_PER_SHADOW);
      this.shadowed = own;
    }
    gpu.fadeFrames = this.options.fadeFrames?.() ?? 0;
    gpu.limit = this.options.room?.() ?? Infinity;
    gpu.update(renderer, camera, count, records, uploaded);
    if (stats) this.recordUsage('gpu', fields, unbounded, null, null);
    return count;
  }

  /**
   * Makes, or makes again for a larger grid, the textures the fragments
   * read on the WebGL 2 backend. Called as the shaders are built, so they
   * read the new ones.
   */
  private fitWebGL(): void {
    const tiles = this.masks.tilesX * this.masks.tilesY;
    const words = this.masks.words;
    if (this.gl && this.gl.masks.data.length >= tiles * words) return;
    const capacity = Math.max(this.capacity, 1);
    this.gl?.masks.texture.dispose();
    this.gl = {
      binner: this.gl?.binner ?? this.binner ?? new DepthBinner(this.options.depthBins),
      lights: this.gl?.lights ?? new TexelArray(capacity * (FLOATS_PER_LIGHT / 4)),
      bins: this.gl?.bins ?? TexelArray.uints(this.options.depthBins * 2),
      masks: TexelArray.uints(Math.ceil(tiles * 1.25) * words),
    };
  }

  /**
   * Bins the lights and sets the tile masks in the Rust core, and uploads
   * them, with the sorted lights in camera space, to the textures the
   * fragments read on the WebGL 2 backend.
   */
  private binOnWebGL(gl: NonNullable<TiledLightsNode['gl']>, renderer: Renderer, camera: PerspectiveCamera): undefined {
    this.fitGrid(renderer);
    this.fitWebGL();
    gl = this.gl!;
    gl.binner.layerOf = this.layerOf;
    const fields = this.options.fields?.() ?? [];
    const { count, viewLights, bins } = gl.binner.update(this.handled, camera, fields, this.capacity, this.options.cutoff, this.options.room?.(), this.options.edgeFade, this.options.fadeFrames?.());
    if (this.diagnostics?.enabled) {
      this.recordUsage('cpu', fields, gl.binner.unbounded, gl.binner.candidates, count);
    }
    gl.lights.data.set(viewLights);
    gl.bins.data.set(bins);
    // The core packs ceil(count / 32) words a tile, the shaders stride by
    // the words of the capacity. Words past the lights are never read.
    const masks = gl.binner.tileMasks(_size.x, _size.y, this.options.tileSize);
    const used = Math.ceil(count / 32);
    const { words } = this.masks;
    for (let tile = 0, tiles = this.masks.tilesX * this.masks.tilesY; tile < tiles; tile++) gl.masks.data.set(masks.subarray(tile * used, tile * used + used), tile * words);
    gl.lights.upload(renderer);
    gl.bins.upload(renderer);
    gl.masks.upload(renderer);
    this.near.value = camera.near;
    this.far.value = camera.far;
    return undefined;
  }

  /** Takes up the probes, occlusion and view set since the shaders were built, which read the ones they were built with. */
  private watchOptions(): void {
    const probes = this.options.probes?.() ?? null;
    const occlusion = this.options.occlusion?.() ?? null;
    const debug = this.options.debug?.() ?? null;
    if (probes === this.probes && occlusion === this.occlusion && debug === this.view) return;
    this.probes = probes;
    this.occlusion = occlusion;
    this.view = debug;
    this.rebuild();
  }

  /** Matches the tile grid to the framebuffer being rendered (canvas or render target). */
  private fitGrid(renderer: Renderer): void {
    this.renderer = renderer;
    const target = renderer.getRenderTarget();
    if (target) _size.set(target.width, target.height);
    else renderer.getDrawingBufferSize(_size);
    const masks = this.masks.data;
    if (!this.masks.fit(_size.x, _size.y)) return;
    this.lastFrame = -1;
    this.tilesX.value = this.masks.tilesX;
    // New storage needs new bindings in every material using this node.
    if (masks && this.masks.data !== masks) this.rebuild();
  }
}

function isAmbient(light: Light | undefined): boolean {
  const l = light as (Light & { isAmbientLight?: boolean; isHemisphereLight?: boolean; isLightProbe?: boolean }) | undefined;
  return l?.isAmbientLight === true || l?.isHemisphereLight === true || l?.isLightProbe === true;
}
