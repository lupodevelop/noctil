import type { LightField } from './LightField.js';
import type { LightDiagnostics, LightUsage } from './LightUsage.js';
import { LightsNode, NodeUpdateType, PointLight, PointLightNode, RectAreaLight, RectAreaLightNode, SpotLight, SpotLightNode, type Light, type NodeBuilder, type Texture } from 'three/webgpu';
import { texture } from 'three/tsl';
import { recordBundlesAgain } from '../scene/bundleStatic.js';
import type { PackableLight } from './pack.js';
import { MAX_PROFILES, PROFILE_COLUMNS, ProfileAtlas } from './profiles.js';
import type { LightShapes } from './shade.js';
import type { TslNode } from './tsl.js';

const NONE: readonly never[] = [];

/**
 * Base of the nodes that shade packed point, spot (IES ones too) and rect
 * area lights themselves.
 *
 * It splits the scene's lights in two: those the node handles, and those
 * left to the default Three.js lighting, so no light is ever dropped. Left
 * to Three.js are lights of other kinds, lights with a color node or a
 * projected map, IES profiles that are not data in memory, shadow casters
 * with no range, other shadow casters unless `omniShadows` (rect area
 * lights always), and any light beyond `capacity`. On the WebGL 2 backend
 * every light is, unless the node `runsOnWebGL`.
 */
export abstract class PackedLightsNode extends LightsNode {
  diagnostics?: LightDiagnostics;
  readonly capacity: number;
  /** The lights the node shades. Empty between renders. */
  protected handled: readonly PackableLight[] = [];
  /** Set when the shader is built for a backend the node cannot run on: it then does nothing of its own. */
  protected fallback = false;
  /** Whether the node runs on the WebGL 2 backend too. */
  protected readonly runsOnWebGL: boolean = false;
  /** Set when it does run there: shadow casters then stay with Three.js. */
  protected onWebGL = false;
  private builtin: readonly Light[] = [];
  // The lists of the last render, kept at their size between renders.
  private readonly handledStore: PackableLight[] = [];
  private readonly builtinStore: Light[] = [];
  private readonly splitProfiles = new Set<Texture>();
  private readonly omniShadows: boolean;

  constructor(capacity: number, omniShadows = false) {
    super();
    this.capacity = capacity;
    this.omniShadows = omniShadows;
    this.updateBeforeType = NodeUpdateType.RENDER;
  }

  protected recordUsage(
    binning: LightUsage['binning'],
    fields: readonly LightField[],
    unbounded: number,
    candidates: number | null,
    kept: number | null,
  ): void {
    if (!this.diagnostics?.enabled) return;
    let total = this.handled.length;
    for (const field of fields) total += field.count;
    const handled = Math.min(total, this.capacity);
    this.diagnostics.last = {
      binning,
      handled,
      three: this.builtin.length,
      fieldOverflow: total - handled,
      unbounded,
      culled: candidates === null ? null : handled - candidates,
      budgetDropped: candidates === null || kept === null ? null : candidates - kept,
      kept,
    };
  }

  override setLights(lights: Light[]): this {
    this.split(lights);
    return super.setLights(lights);
  }

  /**
   * Runs twice a frame: Three.js sets the scene's lights before a render
   * and puts back the empty list after. An empty list leaves the stores as
   * they are, since `length = 0` would strip them of their storage, to grow
   * again light by light at the next render. Other lists are written over
   * the stores by index.
   */
  private split(lights: readonly Light[]): void {
    if (lights.length === 0) {
      this.handled = NONE;
      this.builtin = NONE;
      return;
    }
    const { handledStore: handled, builtinStore: builtin, splitProfiles: profiles } = this;
    let h = 0;
    let b = 0;
    // A light whose profile would not fit in the atlas stays with Three.js.
    profiles.clear();
    for (let i = 0; i < lights.length; i++) {
      const light = lights[i]!;
      const taken = !this.fallback && h < this.capacity && isHandled(light, this.omniShadows && !this.onWebGL);
      const profile = taken ? profileOf(light) : null;
      if (taken && (!profile || profiles.has(profile) || profiles.size < MAX_PROFILES)) {
        if (profile) profiles.add(profile);
        // Select the cone shader before Three.js looks up this draw's pipeline.
        if (!this.shapes.spots && 'isSpotLight' in light) {
          this.shapes.spots = true;
          recordBundlesAgain();
        }
        handled[h++] = light as PackableLight;
      } else builtin[b++] = light;
    }
    handled.length = h;
    builtin.length = b;
    this.handled = handled;
    this.builtin = builtin;
  }

  /** Shapes of light the shaders were built for: they leave out the code for the others until one shows up. */
  protected readonly shapes: LightShapes = { spots: false, tubes: false, rects: false, ies: false };

  /** The IES profiles of the handled lights, and the texture node the shaders read them from. */
  private readonly profiles = new ProfileAtlas();
  /** The handled lights' profiles, refilled each frame. */
  private readonly profileList: Texture[] = [];
  protected readonly profilesNode: TslNode = texture(this.profiles.texture);
  /** Layer of each profile, for `packLights`. */
  protected readonly layerOf = (profile: Texture): number => this.profiles.layerOf(profile);

  /**
   * Rebuilds the shaders, with the code for it, the first time a handled
   * light is of a new shape, and brings the profiles in step with the lights.
   */
  protected watchShapes(): void {
    const { tubes, rects, ies } = this.shapes;
    const now = this.lightShapes();
    if (now.tubes !== tubes || now.rects !== rects || now.ies !== ies) this.rebuild();
    if (this.profiles.sync(this.profileList)) this.profilesNode.value = this.profiles.texture;
  }

  /**
   * Shapes of the handled lights so far, with their profiles refilled into
   * `profileList`, in one pass over the lights. Also read as shaders are
   * built, since the first are built before the first update.
   */
  protected lightShapes(): LightShapes {
    const { shapes, profileList: list } = this;
    let n = 0;
    for (let i = 0; i < this.handled.length; i++) {
      const light = this.handled[i]!;
      const length = light.userData.tubeLength;
      if (typeof length === 'number' && length > 0) shapes.tubes = true;
      if ('isRectAreaLight' in light) shapes.rects = true;
      const profile = profileOf(light);
      if (profile) list[n++] = profile;
    }
    list.length = n;
    if (n > 0) shapes.ies = true;
    return shapes;
  }

  /** Bumped by `rebuild`. */
  private layout = 0;

  /**
   * Has every material using this node build its shaders again at its next
   * draw, bundled meshes included: Three.js rebuilds a shader only when
   * `customCacheKey` changes, whatever the node's version.
   */
  protected rebuild(): void {
    this.layout++;
    recordBundlesAgain();
  }

  /** Shaders differ with the shapes they were built for, and after each `rebuild`. Bits 0, 1, 5 and 7 are the subclasses'. */
  override customCacheKey(): number {
    return super.customCacheKey() + (this.shapes.tubes ? 4 : 0) + (this.shapes.rects ? 8 : 0) + (this.shapes.ies ? 16 : 0) + (this.shapes.spots ? 64 : 0) + this.layout * 256;
  }

  override dispose(): void {
    this.profiles.dispose();
    super.dispose();
  }

  /**
   * Light fields bring lights without light objects, and may come later:
   * the materials are built with lighting even in a scene with no lights.
   */
  override get hasLights(): boolean {
    return !this.fallback || super.hasLights;
  }

  override getBuiltinLights(): Light[] {
    // Three.js only reads it.
    return this.builtin as Light[];
  }

  /** The fallback is decided here: `getHash` lists the light nodes before `setup` runs. */
  override setupLightsNode(builder: NodeBuilder): ReturnType<LightsNode['setupLightsNode']> {
    if (!this.fallback && !this.onWebGL && !onWebGPU(builder)) {
      if (this.runsOnWebGL) this.onWebGL = true;
      else this.fallback = true;
      // Three.js cached the first draw's key before we knew the backend.
      // If shadow casters switch to Three.js, that key omits them. Never
      // reuse their shader when castShadow turns off on the next draw.
      const before = this.builtin.length;
      this.split(this.getLights());
      if (this.builtin.length !== before) this.layout++;
    }
    return super.setupLightsNode(builder);
  }
}

/** Whether the shader is built for the WebGPU backend, the only one noctil's storage buffers and compute run on. */
function onWebGPU(builder: NodeBuilder): boolean {
  return (builder.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
}

/** The IES profile of `light`, if it has one. */
function profileOf(light: PackableLight): Texture | null {
  return (light as { iesMap?: Texture | null }).iesMap ?? null;
}

function isHandled(light: Light, omniShadows: boolean): light is PackableLight {
  const l = light as Light & { _lightNode?: unknown; colorNode?: unknown; map?: unknown; iesMap?: Texture | null; distance?: number };
  if (l.colorNode) return false;
  // A cube shadow ends at the light's range: one with none stays with Three.js.
  if (l.castShadow && !(l.distance! > 0)) return false;
  // An IES spot light: its profile is copied into the atlas, so it has to be
  // data in memory, laid out as `IESLoader` lays it.
  if ('iesMap' in l) {
    const image = l.iesMap?.image as { data?: unknown; width?: number } | undefined;
    if (l.iesMap && (!image?.data || image.width !== PROFILE_COLUMNS)) return false;
    return !l.map && (!l.castShadow || omniShadows);
  }
  // r186 dispatches by exact constructor. In r187 the light selects its
  // node, so a custom node must take precedence over the built-in type.
  const node = l._lightNode;
  const legacy = node === undefined;
  // Three.js gives rect area lights no shadow: one marked to cast it stays
  // with Three.js, rather than take a cube shadow here.
  if (legacy ? l.constructor === RectAreaLight : node === RectAreaLightNode) return !l.castShadow;
  if (legacy ? l.constructor === PointLight : node === PointLightNode) return !l.castShadow || omniShadows;
  if ((legacy ? l.constructor !== SpotLight : node !== SpotLightNode) || l.map) return false;
  return !l.castShadow || omniShadows;
}
