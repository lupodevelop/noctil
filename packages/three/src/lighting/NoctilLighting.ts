import { LightDiagnostics, type LightUsage } from './LightUsage.js';
import type { LightBudget } from '../budget/LightBudget.js';
import { Lighting, type Light, type LightsNode } from 'three/webgpu';
import { OMNI_SHADOW_DEFAULTS, OmniShadows, type OmniShadowOptions, type ShadowUsage } from '../shadows/OmniShadows.js';
import { QUALITY_ORDER, liveLimits, pickBinning, pickQuality, qualityDefaults, readDeviceHints, type Quality } from '../quality.js';
import { recordBundlesAgain } from '../scene/bundleStatic.js';
import { loadWasm } from '../wasm.js';
import type { IrradianceProbes } from '../gi/IrradianceProbes.js';
import type { LightField } from './LightField.js';
import type { TslNode } from './tsl.js';
import { ReferenceLightsNode } from './ReferenceLightsNode.js';
import { TiledLightsNode } from './TiledLightsNode.js';

// Three.js added Lighting.dispose and its weak registry of scene nodes in r187.
const disposeLighting = (Lighting.prototype as { dispose?: () => void }).dispose;

/** Shadow options. Each one left out comes from the quality level, then the defaults. */
export type ShadowOptions = Partial<OmniShadowOptions>;

export interface NoctilLightingOptions {
  /**
   * Sets `maxLights` and the shadow atlas, its slots and faces per frame,
   * for each option left out (`QUALITY_LEVELS`). `auto` picks the level
   * once, from what the browser tells about the device: low on phones and
   * tablets, medium on small desktops, high otherwise. Defaults to `high`.
   * While running, `adapt` lets a `ResolutionBudget` take it lower.
   */
  quality?: Quality | 'auto';
  /** Lights shaded by noctil. Any further light uses the default Three.js lighting. */
  maxLights?: number;
  /** `tiled` culls lights per screen tile and depth bin, `reference` shades every light everywhere. */
  mode?: 'tiled' | 'reference';
  /** Screen tile size in pixels (`tiled`). */
  tileSize?: number;
  /** Uniform view-depth bins between near and far (`tiled`). */
  depthBins?: number;
  /** Walk lights in step across each subgroup when the device supports it (`tiled`, off by default). */
  scalarize?: boolean;
  /**
   * Cached cube shadows for point and spot lights with `castShadow` and a
   * range, `distance` above 0 (`tiled`). A spot renders only the faces its
   * cone reaches. Lights that cast a shadow without a range stay with Three.js.
   * The shadows follow one scene: when a renderer draws several each frame,
   * give shadow-casting lights to one of them only. `false` leaves those
   * lights to Three.js. Meshes cast only with `castShadow`.
   */
  shadows?: ShadowOptions | false;
  /** Diffuse indirect light from a probe grid (`tiled`), also settable later as `probes`. */
  probes?: IrradianceProbes | null;
  /**
   * Where lights are culled and binned (`tiled`): `cpu` in the Rust core,
   * `gpu` in compute passes. `auto`, the default, takes `gpu` above 8192
   * `maxLights`, where the CPU work starts to show.
   */
  binning?: 'cpu' | 'gpu' | 'auto';
  /**
   * Illuminance under which a light is taken to reach no further: each
   * light's range ends where its luminance over distance to the power of
   * its decay falls under it, as engines size a light's influence from its
   * intensity. Lights left unbounded (distance 0, the Three.js default) then
   * light only what they visibly light, and each pixel shades fewer. 0, the
   * default, keeps every range as set. In the units of the lights' intensity
   * over squared distance: around 1% of the scene's brightest lit surfaces
   * is a start.
   */
  cutoff?: number;
  /** 'edge' keeps finite point and spot falloff inside the shortened range,
   * fading at its edge. 'range' (default) uses Three.js falloff throughout. */
  cutoffFade?: 'range' | 'edge';
}

/**
 * noctil lighting for `WebGPURenderer`:
 * `renderer.lighting = await NoctilLighting.create()`.
 */
export class NoctilLighting extends Lighting {
  /** The options in use, with `quality` the level `auto` picked. */
  readonly options: Required<NoctilLightingOptions> & { quality: Quality; binning: 'cpu' | 'gpu' };
  private omni: OmniShadows | null = null;
  private readonly legacyNodes = disposeLighting ? null : new Set<WeakRef<LightsNode>>();
  private readonly legacyRegistry = this.legacyNodes && new FinalizationRegistry<WeakRef<LightsNode>>((ref) => this.legacyNodes!.delete(ref));
  private _probes: IrradianceProbes | null;
  private _occlusion: TslNode | null = null;
  private _debug: 'lights' | null = null;
  private live: Quality;
  /** Lights shaded at the live quality. */
  private room: number;
  /** Optional limit on tiled lighting. The caller updates and disposes the budget. */
  lightBudget: LightBudget | null = null;

  /** The current tiled light limit, capped by the active quality level. */
  get lightLimit(): number {
    return this.lightBudget ? Math.min(this.room, this.lightBudget.limit) : this.room;
  }

  /** Lights kept in typed arrays (`LightField`), shaded after the light objects, within `maxLights`. May change at any time. */
  fields: LightField[] = [];
  /** Diffuse indirect light from a probe grid (`tiled`). May be set or replaced at any time. */
  get probes(): IrradianceProbes | null {
    return this._probes;
  }
  set probes(probes: IrradianceProbes | null) {
    if (probes !== this._probes) recordBundlesAgain();
    this._probes = probes;
  }

  /**
   * Ambient occlusion, a float node of the share of indirect light that
   * reaches each fragment (`tiled`), such as a GTAO texture sampled at
   * `screenUV`. May be set or cleared at any time. Unlike Three.js'
   * `builtinAOContext` it keeps objects from being refreshed every frame.
   * It applies to every pass that draws with this lighting: the pass that
   * feeds the occlusion its depth must draw without it, as the pre-pass of
   * `scenePasses` does.
   */
  get occlusion(): TslNode | null {
    return this._occlusion;
  }
  set occlusion(occlusion: TslNode | null) {
    if (occlusion !== this._occlusion) recordBundlesAgain();
    this._occlusion = occlusion;
  }

  /**
   * `lights` paints each fragment by the number of lights it walks, which is
   * what its shading costs (`tiled`): black for none, then blue, cyan,
   * green, yellow, red, white at 64 and over. Only emissive materials show
   * through. `null`, the default, lights the scene. May change at any time.
   */
  get debug(): 'lights' | null {
    return this._debug;
  }
  set debug(debug: 'lights' | null) {
    if (debug !== this._debug) recordBundlesAgain();
    this._debug = debug;
  }

  /** Loads the WebAssembly core, then builds the lighting. */
  static async create(options: NoctilLightingOptions = {}): Promise<NoctilLighting> {
    await loadWasm();
    return new NoctilLighting(options);
  }

  /** In `tiled` mode the WebAssembly core must be loaded first (`loadWasm`). Prefer `create`. */
  constructor({
    quality = 'high',
    maxLights,
    mode = 'tiled',
    tileSize = 32,
    depthBins = 1024,
    scalarize = false,
    shadows,
    probes = null,
    binning = 'auto',
    cutoff = 0,
    cutoffFade = 'range',
  }: NoctilLightingOptions = {}) {
    super();
    const level = quality === 'auto' ? pickQuality(readDeviceHints()) : quality;
    const filled = qualityDefaults(level, { maxLights, shadows });
    this.options = {
      quality: level,
      maxLights: filled.maxLights,
      mode,
      tileSize,
      depthBins,
      scalarize,
      shadows: filled.shadows,
      probes,
      binning: binning === 'auto' ? pickBinning(filled.maxLights) : binning,
      cutoff,
      cutoffFade,
    };
    this._probes = probes;
    this.live = level;
    this.room = filled.maxLights;
  }

  /**
   * The level in use, the one built at unless changed since. Going down
   * shades fewer lights (the most important in view) and renders fewer
   * shadow faces per frame, in smaller slots. Nothing goes above what the
   * lighting was built with. May change at any time.
   */
  get quality(): Quality {
    return this.live;
  }
  set quality(level: Quality) {
    if (QUALITY_ORDER.indexOf(level) > QUALITY_ORDER.indexOf(this.options.quality)) level = this.options.quality;
    this.live = level;
    const limits = liveLimits(this.options, this.options.quality, level);
    this.room = limits.maxLights;
    if (this.omni && limits.shadows) Object.assign(this.omni.options, limits.shadows);
  }

  /**
   * Follows a `ResolutionBudget` each frame, after its `update`: lets it
   * take the quality down from the level built at to `low` once the scale
   * is at its lowest, and sets `quality` to where it stands.
   */
  adapt(budget: { qualityStep: number; qualitySteps: number }): void {
    const top = QUALITY_ORDER.indexOf(this.options.quality);
    if (budget.qualitySteps !== top) budget.qualitySteps = top;
    const level = QUALITY_ORDER[Math.max(0, top - budget.qualityStep)]!;
    if (level !== this.live) this.quality = level;
  }

  /**
   * Frees what the GPU held. Call before disposing the renderer on r186.
   * From r187, `renderer.dispose()` calls this automatically. The
   * lighting can then serve a new renderer: after a lost device, dispose the
   * old renderer, make a new one and give it this lighting.
   */
  dispose(): void {
    disposeLighting?.call(this);
    if (this.legacyNodes) {
      for (const ref of this.legacyNodes) {
        this.legacyRegistry!.unregister(ref);
        ref.deref()?.dispose();
      }
      this.legacyNodes.clear();
    }
    // three's Lighting keeps the nodes it disposed for their scenes.
    (this as unknown as { _lightsNodeMap: WeakMap<object, unknown> })._lightsNodeMap = new WeakMap();
    this.omni?.dispose();
    this.omni = null;
    this.stats.last = null;
    recordBundlesAgain();
  }

  private readonly stats = new LightDiagnostics();

  /** Enable light counts for subsequent renders. Off by default. */
  get diagnostics(): boolean {
    return this.stats.enabled;
  }
  set diagnostics(enabled: boolean) {
    this.stats.enabled = enabled;
    if (!enabled) this.stats.last = null;
  }

  /** Last lighting update, or null until rendered with diagnostics enabled. */
  lightUsage(): LightUsage | null {
    return this.stats.last && { ...this.stats.last };
  }

  /** What the shadow atlas holds, or null until shadows are first used. */
  shadowUsage(): ShadowUsage | null {
    return this.omni?.usage() ?? null;
  }

  override createNode(lights: Light[] = []) {
    const { maxLights, mode, tileSize, depthBins, scalarize, shadows, binning, cutoff, cutoffFade } = this.options;
    const edgeFade = cutoff > 0 && cutoffFade === 'edge';
    if (mode === 'tiled' && shadows && !this.omni) {
      this.omni = new OmniShadows({ ...OMNI_SHADOW_DEFAULTS, ...shadows });
      const live = liveLimits(this.options, this.options.quality, this.live).shadows;
      if (live) Object.assign(this.omni.options, live);
    }
    const node =
      mode === 'reference'
        ? new ReferenceLightsNode(maxLights, () => this.fields, cutoff, edgeFade)
        : new TiledLightsNode({ capacity: maxLights, tileSize, depthBins, scalarize, shadows: this.omni, probes: () => this.probes, fields: () => this.fields, room: () => this.lightLimit, fadeFrames: () => this.lightBudget?.fadeFrames ?? 0, occlusion: () => this.occlusion, debug: () => this.debug, binning, cutoff, edgeFade });
    node.diagnostics = this.stats;
    if (this.legacyNodes) {
      const ref = new WeakRef(node);
      this.legacyNodes.add(ref);
      this.legacyRegistry!.register(node, ref, ref);
    }
    return node.setLights(lights);
  }
}
