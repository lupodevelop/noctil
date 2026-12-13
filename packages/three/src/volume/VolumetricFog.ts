import { Color, HalfFloatType, Matrix4, Node, NodeUpdateType, Storage3DTexture, Vector2, Vector3, Vector4, type NodeBuilder, type NodeFrame, type PerspectiveCamera, type Renderer, type Scene, type StorageInstancedBufferAttribute } from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  dot,
  exp,
  float,
  floor,
  getDistanceAttenuation,
  instanceIndex,
  int,
  ivec3,
  length,
  log,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_vec3,
  nodeObject,
  normalize,
  perspectiveDepthToViewZ,
  pow,
  screenUV,
  smoothstep,
  sqrt,
  storageTexture,
  texture3D,
  textureStore,
  time,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { TiledLightsNode } from '../lighting/TiledLightsNode.js';
import { cutoffWindow } from '../lighting/cutoff.js';
import { profileAt } from '../lighting/ies.js';
import { forEachLightAt } from '../lighting/lightWalk.js';
import type { TslNode } from '../lighting/tsl.js';

export interface VolumetricFogOptions {
  /** Extinction per metre. 0 clears the fog. Default 0.02. */
  density?: number;
  /** Henyey–Greenstein g, -1 to 1: above 0 light scatters on forward, glowing around lamps seen through the fog. Default 0.3. */
  anisotropy?: number;
  /** Share of extinction that scatters rather than absorbs, per channel. Default white. */
  albedo?: Color;
  /** Light reaching the fog from everywhere, such as the sky's. Default black. */
  ambient?: Color;
  /** Distance the fog reaches, in metres. Beyond it the air is clear. Default 100. */
  range?: number;
  /** Depth slices of the froxel grid. Default 64. */
  slices?: number;
  /** Froxel size on screen, in pixels, when noctil does not cull the lights. Default 16. */
  tileSize?: number;
  /** How much plumes churn, 0 to 1: 0 keeps them smooth. Default 0.6. */
  turbulence?: number;
  /**
   * Extinction per metre at world point `position`, given the fog's own there
   * (`density` and the plumes). For a medium the app keeps itself, such as
   * smoke simulated on a grid: `(p, own) => own.add(smokeAt(p))`. Read a few
   * times a froxel.
   */
  densityAt?: (position: TslNode, own: TslNode) => TslNode;
  /**
   * Albedo at world point `position`, in place of `albedo`: dark smoke and
   * white steam in the same fog.
   */
  albedoAt?: (position: TslNode) => TslNode;
}

/**
 * A column of smoke or steam rising from `position`, adding to the fog's
 * density. At height h over its base, up to `height`, its density at
 * distance d from its axis is `density · exp(−(d / r)²) · fade`, with
 * r = radius · (1 + h / height) and fade going from 1 at half its height to
 * 0 at the top as a smoothstep. Turbulence breaks it into puffs that rise,
 * and sways its axis.
 */
export interface FogPlume {
  position: Vector3;
  radius: number;
  height: number;
  /** Extinction per metre on its axis, low down. */
  density: number;
}

/** Plumes a fog takes. Past these, the rest are left out. */
export const MAX_PLUMES = 16;
/** Speed puffs rise at, in metres per second. */
const RISE = 0.6;
/** Size of puffs, in plume radii. */
const PUFF = 2.5;

const FOUR_PI = 4 * Math.PI;

/**
 * Fog lit by every light noctil culls, through a froxel grid: one froxel per
 * screen tile of the light culling and depth slice. A compute pass marches
 * each tile's column front to back, adding the light each froxel scatters
 * toward the camera (the lights of its depth bin and tile, as the surfaces
 * walk them) and the light lost on the way. The frame then takes the
 * column's result at each pixel's distance. Slices are spans of distance
 * along the ray, growing with it, so froxels keep about the same shape.
 *
 * `color` and `depth` come from passes (`pass`, `scenePasses`), which
 * Three.js renders before this node: the march sees this frame's lights.
 */
export class VolumetricFogNode extends Node {
  readonly density: TslNode;
  readonly anisotropy: TslNode;
  readonly albedo: TslNode;
  readonly ambient: TslNode;
  readonly turbulence: TslNode;
  /** Plumes in the fog, read every frame, up to `MAX_PLUMES`. */
  readonly plumes: FogPlume[] = [];
  private readonly densityHook: VolumetricFogOptions['densityAt'] | null;
  private readonly albedoHook: VolumetricFogOptions['albedoAt'] | null;

  private readonly colorNode: TslNode;
  private readonly depthNode: TslNode;
  private readonly scene: Scene;
  private readonly camera: PerspectiveCamera;
  /** Slices asked for. At medium quality the grid has half as many. */
  private readonly slicesWanted: number;
  private slices: number;
  /** The grid's slices, for the frame's lookup. */
  private readonly depthSlices = uniform(64);
  private readonly range: number;
  private readonly tileSize: number;

  private readonly near = uniform(0.1);
  private readonly far = uniform(1);
  private readonly lens = uniform(new Vector4(1, 1, 0, 0));
  private readonly toWorld = uniform(new Matrix4());
  private readonly tilesX = uniform(1, 'int');
  private readonly tilesY = uniform(1, 'int');
  private readonly tilePixels = uniform(16);
  private readonly frameSize = uniform(new Vector2(1, 1));
  /** Two vec4 a plume: base and radius, then height and density. */
  private readonly plumeData = uniformArray(Array.from({ length: MAX_PLUMES * 2 }, () => new Vector4()));
  private readonly plumeCount = uniform(0, 'int');
  /** 1 when there is fog to draw: density, or a plume. */
  private readonly active = uniform(0);
  /** Light reaching each froxel toward the camera, kept over frames: this frame's and the last. */
  private gathered: [Storage3DTexture, Storage3DTexture];
  /** The march of the gathered light toward the camera: what reaches it, and the share of the scene seen. */
  private volume: Storage3DTexture;
  private readonly sample: TslNode;
  // The passes reach the textures through these nodes, made once: a new grid
  // size swaps the textures they hold and keeps the passes, whose pipelines
  // would otherwise compile again (a second on some phones).
  private readonly gatheredOut: [TslNode, TslNode];
  private readonly gatheredIn: [TslNode, TslNode];
  private readonly volumeOut: TslNode;
  /** Gather and march passes, one pair for each way round the gathered textures. */
  private passes: [TslNode[], TslNode[]] | null = null;
  /** What the passes and textures were made for: grid size, slices and the light masks the passes read. */
  private built: { x: number; y: number; slices: number; masks: StorageInstancedBufferAttribute | null } | null = null;
  private frames = 0;

  // Each frame samples froxels at another place inside them, and keeps a
  // share of what the froxel held on the last frame, found where its centre
  // was then: over frames each froxel takes its whole volume in.
  private readonly jitter = uniform(new Vector3(0.5, 0.5, 0.5));
  private readonly keep = uniform(0);
  private readonly lastView = uniform(new Matrix4());
  private readonly lastLens = uniform(new Vector4(1, 1, 0, 0));
  private lastSeen = new Matrix4();
  private lastProjection = new Matrix4();

  constructor(color: TslNode, depth: TslNode, scene: Scene, camera: PerspectiveCamera, options: VolumetricFogOptions = {}) {
    super('vec4');
    this.colorNode = color;
    this.depthNode = depth;
    this.scene = scene;
    this.camera = camera;
    this.slicesWanted = options.slices ?? 64;
    this.slices = this.slicesWanted;
    this.range = options.range ?? 100;
    this.tileSize = options.tileSize ?? 16;
    this.density = uniform(options.density ?? 0.02);
    this.anisotropy = uniform(options.anisotropy ?? 0.3);
    this.albedo = uniform(options.albedo ?? new Color(1, 1, 1));
    this.ambient = uniform(options.ambient ?? new Color(0, 0, 0));
    this.turbulence = uniform(options.turbulence ?? 0.6);
    this.densityHook = options.densityAt ?? null;
    this.albedoHook = options.albedoAt ?? null;
    this.gathered = [this.makeVolume(1, 1), this.makeVolume(1, 1)];
    this.volume = this.makeVolume(1, 1);
    this.sample = texture3D(this.volume);
    this.gatheredOut = [storageTexture(this.gathered[0]), storageTexture(this.gathered[1])];
    this.gatheredIn = [texture3D(this.gathered[0]), texture3D(this.gathered[1])];
    this.volumeOut = storageTexture(this.volume);
    this.updateBeforeType = NodeUpdateType.FRAME;
  }

  override updateBefore(frame: NodeFrame): undefined {
    const renderer = frame.renderer as Renderer;
    if (!onWebGPU(renderer)) return undefined;
    const camera = this.camera;
    this.near.value = camera.near;
    this.far.value = camera.far;
    this.lens.value.copy(lensOf(camera.projectionMatrix));
    this.toWorld.value.copy(camera.matrixWorld);

    const image = (this.depthNode as { value: { image: { width: number; height: number } } }).value.image;
    this.frameSize.value.set(image.width, image.height);
    const node = renderer.lighting.getNode(this.scene) as unknown;
    const lights = node instanceof TiledLightsNode && node.grid.masks ? node : null;
    const grid = lights?.grid ?? { tilesX: Math.ceil(image.width / this.tileSize), tilesY: Math.ceil(image.height / this.tileSize), tileSize: this.tileSize, masks: null };
    this.tilesX.value = grid.tilesX;
    this.tilesY.value = grid.tilesY;
    this.tilePixels.value = grid.tileSize;
    // On noctil lighting the fog follows its quality: none at low, half the
    // slices at medium.
    const quality = (renderer.lighting as { quality?: unknown }).quality;
    const slices = quality === 'medium' ? Math.max(1, Math.round(this.slicesWanted / 2)) : this.slicesWanted;
    // Slices are written into the passes, and new masks need new bindings:
    // either one builds them again. A new grid size only needs new textures.
    const rebuild = !this.built || this.built.slices !== slices || this.built.masks !== grid.masks;
    if (rebuild || this.built!.x !== grid.tilesX || this.built!.y !== grid.tilesY) {
      this.slices = slices;
      this.depthSlices.value = slices;
      // A texture keeps the size the GPU first gave it: resize by replacing it.
      for (const texture of [...this.gathered, this.volume]) texture.dispose();
      this.gathered = [this.makeVolume(grid.tilesX, grid.tilesY), this.makeVolume(grid.tilesX, grid.tilesY)];
      this.volume = this.makeVolume(grid.tilesX, grid.tilesY);
      this.gatheredOut.forEach((node, i) => (node.value = this.gathered[i]));
      this.gatheredIn.forEach((node, i) => (node.value = this.gathered[i]));
      this.volumeOut.value = this.volume;
      this.sample.value = this.volume;
      if (rebuild) {
        for (const pass of this.passes?.flat() ?? []) pass.dispose();
        this.passes = [this.buildPasses(lights, 0), this.buildPasses(lights, 1)];
      }
      this.built = { x: grid.tilesX, y: grid.tilesY, slices, masks: grid.masks };
      this.frames = 0;
    }
    const plumes = this.plumes.slice(0, MAX_PLUMES);
    const data = this.plumeData.array as Vector4[];
    plumes.forEach((plume, i) => {
      data[i * 2]!.set(plume.position.x, plume.position.y, plume.position.z, plume.radius);
      data[i * 2 + 1]!.set(plume.height, plume.density, 0, 0);
    });
    this.plumeCount.value = plumes.length;
    this.active.value = quality !== 'low' && ((this.density.value as number) > 0 || plumes.length > 0 || this.densityHook !== null) ? 1 : 0;
    if (this.active.value === 0) {
      this.frames = 0;
      return undefined;
    }
    const n = this.frames++;
    this.jitter.value.set(halton(n % 16 + 1, 2), halton(n % 16 + 1, 3), halton(n % 16 + 1, 5));
    // The first frame has nothing to keep.
    this.keep.value = n === 0 ? 0 : KEEP;
    this.lastView.value.copy(n === 0 ? camera.matrixWorldInverse : this.lastSeen);
    this.lastLens.value.copy(lensOf(n === 0 ? camera.projectionMatrix : this.lastProjection));
    this.lastSeen.copy(camera.matrixWorldInverse);
    this.lastProjection.copy(camera.projectionMatrix);
    const [gather, march] = this.passes![n % 2]!;
    gather!.count = grid.tilesX * grid.tilesY * this.slices;
    march!.count = grid.tilesX * grid.tilesY;
    renderer.compute([gather, march]);
    return undefined;
  }

  override setup(builder: NodeBuilder): TslNode {
    const color: TslNode = this.colorNode;
    // The WebGL 2 backend has no compute: the frame goes through as it is.
    if (!onWebGPU(builder.renderer as Renderer)) return color;
    const slices: TslNode = this.depthSlices;
    // Distance to the pixel along its ray.
    const ndc: TslNode = vec2(screenUV.x.mul(2).sub(1), float(1).sub(screenUV.y.mul(2)));
    const lens: TslNode = this.lens;
    const distance = perspectiveDepthToViewZ(this.depthNode, this.near, this.far)
      .negate()
      .mul(length(vec3(ndc.add(lens.zw).mul(lens.xy), 1)));
    // Continuous slice coordinate: slice k spans [k, k + 1].
    const depthRatio = log(float(this.range).div(this.near));
    const at = log(max(distance, this.near).div(this.near)).div(depthRatio).mul(slices).clamp(0, slices);
    // Froxel columns sit at tile centres: map the frame onto the grid.
    const grid = vec2(this.tilesX, this.tilesY).mul(this.tilePixels);
    const uv = screenUV.mul(this.frameSize).div(grid);
    // Texel k holds the march up to the far edge of slice k. Between the
    // edges of the pixel's slice the medium is taken as constant, as the
    // march takes it: what is seen through follows the slice's own
    // exponential, and what is scattered grows with what is lost.
    // Level 0 always: the volume has no mipmaps, and the slice coordinate
    // jumps at depth edges, which would pick a level by its derivatives.
    const k: TslNode = floor(at).min(slices.sub(1)).toVar();
    // The first slice starts at the camera.
    const edge = (s: TslNode) => s.greaterThan(0).select(this.near.mul(exp(depthRatio.mul(s.div(slices)))), float(0));
    const f: TslNode = distance.sub(edge(k)).div(edge(k.add(1)).sub(edge(k))).clamp(0, 1);
    const texel = (s: TslNode): TslNode => this.sample.sample(vec3(uv, s.add(0.5).div(slices))).level(0);
    const next: TslNode = texel(k).toVar();
    const prev: TslNode = k.greaterThan(0).select(texel(k.sub(1)), vec4(0, 0, 0, 1)).toVar();
    // Kept above 0: pow(0, 0) is undefined in WGSL, and behind fog this
    // dense a step of 1e-6 lets nothing through either.
    const step: TslNode = next.a.div(max(prev.a, 1e-6)).clamp(1e-6, 1).toVar();
    const part: TslNode = pow(step, f).toVar();
    // Share of the slice's scattered light from its near edge to the pixel.
    const share = step.greaterThan(0.9999).select(f, float(1).sub(part).div(max(float(1).sub(step), 1e-6)));
    const fogged: TslNode = vec4(prev.rgb.add(next.rgb.sub(prev.rgb).mul(share)), prev.a.mul(part));
    // Without fog the frame is left exactly as it is.
    const clear: TslNode = this.active.lessThan(0.5);
    return clear.select(color, vec4(color.rgb.mul(fogged.a).add(fogged.rgb), color.a));
  }

  override dispose(): void {
    for (const pass of this.passes?.flat() ?? []) pass.dispose();
    for (const texture of [...this.gathered, this.volume]) texture.dispose();
    super.dispose();
  }

  private makeVolume(width: number, height: number): Storage3DTexture {
    const volume = new Storage3DTexture(width, height, this.slices);
    volume.type = HalfFloatType;
    return volume;
  }

  /** Extinction per metre at world point `p`: the fog's own, or what `densityAt` makes of it. */
  private densityAt(p: TslNode): TslNode {
    const own = this.ownDensityAt(p);
    return this.densityHook ? this.densityHook(p, own) : own;
  }

  /** The fog's own extinction at world point `p`: its density, and every plume's. */
  private ownDensityAt(p: TslNode): TslNode {
    const sigma: TslNode = float(this.density).toVar();
    const data: TslNode = this.plumeData;
    Loop({ start: int(0), end: this.plumeCount, type: 'int', condition: '<' }, ({ i }: { i: TslNode }) => {
      const a: TslNode = data.element(i.mul(2));
      const b: TslNode = data.element(i.mul(2).add(1));
      const height: TslNode = b.x;
      const h: TslNode = p.y.sub(a.y);
      If(h.greaterThanEqual(0).and(h.lessThanEqual(height)), () => {
        const r: TslNode = a.w.mul(h.div(height).add(1));
        // The axis sways, more the higher it goes, as the air carries it.
        const sway: TslNode = mx_noise_vec3(vec3(h.div(height).sub(time.mul(RISE).div(height)), float(i), 0)).xz.mul(r).mul(this.turbulence).mul(h.div(height));
        const across = vec2(p.x.sub(a.x), p.z.sub(a.z)).sub(sway);
        const fade = float(1).sub(smoothstep(height.mul(0.5), height, h));
        // Puffs, a few to the plume's width, carried up over time.
        const drift = vec3(0, time.mul(RISE), 0);
        const noise: TslNode = mx_fractal_noise_float(p.sub(a.xyz).sub(drift).div(a.w.mul(PUFF)), 3);
        const puffs = max(this.turbulence.mul(noise).mul(2).add(1), 0);
        sigma.addAssign(b.y.mul(exp(dot(across, across).div(r.mul(r)).negate())).mul(fade).mul(puffs));
      });
    });
    return sigma;
  }

  /**
   * The gather pass, one thread a froxel, and the march, one a column, that
   * write gathered texture `turn` and keep what the other one holds.
   */
  private buildPasses(tiled: TiledLightsNode | null, turn: number): TslNode[] {
    const slices = this.slices;
    const near: TslNode = this.near;
    const g: TslNode = this.anisotropy;
    const view = tiled?.lightsInView(this.near, this.far, this.tilesX) ?? null;
    const shadow = view?.shadow ?? null;
    const gathered: TslNode = this.gatheredOut[turn];
    const gatheredIn: TslNode = this.gatheredIn[turn];
    const last: TslNode = this.gatheredIn[1 - turn];
    const ratio = log(float(this.range).div(near));
    const lens: TslNode = this.lens;
    const grid = vec2(this.tilesX, this.tilesY).mul(this.tilePixels);

    /** Henyey–Greenstein phase function. */
    const phase = (cosine: TslNode): TslNode => {
      const g2 = g.mul(g);
      return float(1).sub(g2).div(pow(max(float(1).add(g2).sub(g.mul(cosine).mul(2)), 1e-4), 1.5).mul(FOUR_PI));
    };
    /** Distance from the camera at slice coordinate `s` (slice k spans [k, k + 1]). */
    const reach = (s: TslNode): TslNode => near.mul(exp(ratio.mul(s.div(slices))));
    /**
     * Unit ray from the camera through the point `at` of the grid, in tiles.
     * Slices are spans of distance along it, so in a constant medium what
     * reaches the camera depends on distance alone, wherever a pixel lies
     * in its tile.
     */
    const rayAt = (at: TslNode): TslNode => {
      const pixel = at.mul(this.tilePixels);
      const ndc: TslNode = vec2(pixel.x.div(this.frameSize.x).mul(2).sub(1), float(1).sub(pixel.y.div(this.frameSize.y).mul(2)));
      return normalize(vec3(ndc.add(lens.zw).mul(lens.xy), -1));
    };

    const gather = Fn(() => {
      const cell = int(instanceIndex);
      const columns = this.tilesX.mul(this.tilesY);
      const k = cell.div(columns);
      const x = cell.mod(columns).mod(this.tilesX);
      const y = cell.mod(columns).div(this.tilesX);
      If(k.lessThan(slices), () => {
        const toEye: TslNode = rayAt(vec2(x, y).add(this.jitter.xy)).toVar();
        const point: TslNode = toEye.mul(reach(float(k).add(this.jitter.z))).toVar();
        const light: TslNode = vec3(0).toVar();
        const world: TslNode = this.toWorld.mul(vec4(point, 1)).xyz.toVar();
        // Density costs little next to lights, and plumes change within a
        // slice: it is taken at points spread through the slice's depth.
        const sigma: TslNode = float(0).toVar();
        for (let j = 0; j < DENSITY_TAPS; j++) {
          const depth = reach(float(k).add(this.jitter.z.add(j).div(DENSITY_TAPS)));
          sigma.addAssign(this.densityAt(this.toWorld.mul(vec4(toEye.mul(depth), 1)).xyz).div(DENSITY_TAPS));
        }
        // Where there is no fog its light is never seen: lights are skipped.
        if (view) If(sigma.greaterThan(0), () => {
          forEachLightAt(view.walk, point.z.negate(), x, y, (index) => {
            const base = int(index).mul(4);
            const a: TslNode = view.lights.element(base);
            const b: TslNode = view.lights.element(base.add(1));
            const c: TslNode = view.lights.element(base.add(2));
            const toLight: TslNode = a.xyz.sub(point).toVar();
            const distance: TslNode = length(toLight).toVar();
            // r186 otherwise declares this shared expression inside the
            // rect branch, leaving the phase function with a zero direction.
            const direction = toLight.div(max(distance, 1e-6)).toVar();
            const t: TslNode = view.lights.element(base.add(3));
            const rect = b.w.lessThan(0);
            // Tubes and rects reach their range from their farthest point.
            // Spot lights, and IES ones with their profile's frame in `t`,
            // reach it from their own.
            const reach = rect.or(dot(c.xyz, c.xyz).equal(0)).select(length(t.xyz).mul(sqrt(t.w.mul(t.w).add(1))), float(0));
            If(a.w.lessThanEqual(0).or(distance.lessThan(a.w.add(reach))), () => {
              // A rect light, `c` the normal of its back, is taken as seen
              // from afar: radiance × area × cosine, over distance squared.
              const area = dot(t.xyz, t.xyz).mul(t.w).mul(4);
              const patch = area.mul(max(dot(direction, c.xyz), 0)).div(max(distance.mul(distance), 1e-4));
              const spot: TslNode = rect.select(float(1), smoothstep(0, 1, dot(direction, c.xyz).sub(c.w))).toVar();
              // An IES spot light sends what its profile does, every way.
              If(rect.not().and(t.w.greaterThan(0)), () => {
                spot.assign(profileAt(view.profiles, direction, c.xyz, t.xyz, t.w.sub(1)));
              });
              const window = tiled?.options.edgeFade ? cutoffWindow(a.w, t.w, distance.mul(distance)) : null;
              const attenuation = getDistanceAttenuation({ lightDistance: distance, cutoffDistance: window?.distance ?? a.w, decayExponent: b.w });
              const falloff = rect.select(patch, window ? attenuation.mul(window.weight) : attenuation);
              const reaching = shadow ? shadow(index, world) : float(1);
              light.addAssign(b.rgb.mul(spot).mul(falloff).mul(reaching).mul(phase(dot(direction, toEye))));
            });
          });
        });
        // Where the froxel's centre was seen last frame, in the last grid.
        const centre = rayAt(vec2(x, y).add(0.5)).mul(reach(float(k).add(0.5)));
        const before: TslNode = this.lastView.mul(this.toWorld.mul(vec4(centre, 1))).xyz.toVar();
        const lastLens: TslNode = this.lastLens;
        const ndc = before.xy.div(before.z.negate()).div(lastLens.xy).sub(lastLens.zw);
        const uv = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5))).mul(this.frameSize).div(grid);
        const w = log(length(before).div(near)).div(ratio);
        const inside = before.z.lessThan(0).and(uv.x.greaterThanEqual(0)).and(uv.x.lessThanEqual(1)).and(uv.y.greaterThanEqual(0)).and(uv.y.lessThanEqual(1)).and(w.greaterThanEqual(0)).and(w.lessThanEqual(1));
        const kept: TslNode = last.sample(vec3(uv, w)).level(0);
        const share: TslNode = inside.select(this.keep, float(0));
        // An albedo that changes from place to place tints the light here,
        // where the froxel's position is known; the march takes it as it is.
        const scattered: TslNode = this.albedoHook ? light.add(this.ambient).mul(this.albedoHook(world)) : light;
        textureStore(gathered, ivec3(x, y, k), mix(vec4(scattered, sigma), kept, vec4(share))).toWriteOnly();
      });
    })().compute(1);

    const march = Fn(() => {
      const column = int(instanceIndex);
      const x = column.mod(this.tilesX);
      const y = column.div(this.tilesX);
      If(y.lessThan(this.tilesY), () => {
        const carried: TslNode = vec3(0).toVar();
        const through: TslNode = float(1).toVar();
        Loop(slices, ({ i }: { i: TslNode }) => {
          const k = float(i);
          const froxel: TslNode = gatheredIn.load(ivec3(x, y, int(i)));
          const light = this.albedoHook ? froxel.rgb : froxel.rgb.add(this.ambient);
          // Light scattered in the slice and what reaches the camera of it,
          // integrated exactly for a medium constant over the slice (Hillaire 2015).
          const density = froxel.a;
          const scattering: TslNode = this.albedoHook ? density : this.albedo.mul(density);
          const extinction = max(density, 1e-7);
          // The first slice starts at the camera.
          const span = reach(k.add(1)).sub(int(i).greaterThan(0).select(reach(k), float(0)));
          const kept: TslNode = exp(extinction.mul(span).negate()).toVar();
          carried.addAssign(light.mul(scattering).mul(float(1).sub(kept)).div(extinction).mul(through));
          through.mulAssign(kept);
          textureStore(this.volumeOut, ivec3(x, y, int(i)), vec4(carried, through)).toWriteOnly();
        });
      });
    })().compute(1);
    return [gather, march];
  }
}

/** Points a froxel's density is taken at, each frame. */
const DENSITY_TAPS = 4;

/** Share of the last frame's light a froxel keeps. */
const KEEP = 0.9;

/** Projection terms that turn a point in NDC into its ray: x/P0, y/P5 and their offsets. */
function lensOf(projection: Matrix4): Vector4 {
  const p = projection.elements;
  return new Vector4(1 / p[0]!, 1 / p[5]!, p[8]!, p[9]!);
}

/** Element `index` of the Halton sequence in `base`, in [0, 1). */
function halton(index: number, base: number): number {
  let result = 0;
  let f = 1;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    f /= base;
    result += f * (i % base);
  }
  return result;
}

/** Volumetric fog over `color`, lit by the lights noctil culls for `scene` (see `VolumetricFogNode`). */
export function volumetricFog(color: TslNode, depth: TslNode, scene: Scene, camera: PerspectiveCamera, options?: VolumetricFogOptions): VolumetricFogNode {
  return nodeObject(new VolumetricFogNode(color, depth, scene, camera, options)) as unknown as VolumetricFogNode;
}

function onWebGPU(renderer: Renderer): boolean {
  return (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
}
