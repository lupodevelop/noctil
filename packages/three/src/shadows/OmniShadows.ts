import {
  Frustum,
  LightsNode,
  Matrix4,
  PerspectiveCamera,
  Sphere,
  Vector3,
  type Camera,
  type RenderTarget,
  type Renderer,
  type Scene,
} from 'three/webgpu';
import { renderGroup, uniform } from 'three/tsl';
import type { ShadowLight } from '../lighting/pack.js';
import { NestedRender } from '../pipeline/NestedRender.js';
import { AtlasTextures, faceSide } from './AtlasTextures.js';
import { Casters, type Caster } from './Casters.js';
import { countFaces, facesCrossedBy, facesSeeingCone, lowestFace, placeFaceCamera } from './cubeFaces.js';
import { DistanceMaterials } from './DistanceMaterials.js';
import { shadowDriftOf, shadowNearOf, sourceRadiusOf, updatesAlways } from './lightSettings.js';
import { SHADOW_LAYER } from './shadowLayer.js';
import { ShadowSlots, type Slot, type SlotRequest } from './ShadowSlots.js';

export interface OmniShadowOptions {
  /** Atlas side in texels, a power of two. */
  atlasSize: number;
  /** Smallest slot, a power of two. */
  minSlot: number;
  /** Slot for a light that fills the view. Lights smaller on screen ask for less. */
  maxSlot: number;
  /**
   * Cube faces rendered per frame for lights new, moved or resized. The
   * rest wait for later frames. A still caster that appears, goes or starts
   * moving re-renders the faces it crosses of every light in view at once,
   * past this budget, as does a light set to update every frame.
   */
  facesPerFrame: number;
  /** Updates to blend a new shadow in or yield its slot under pressure. Default 0. */
  fadeFrames?: number;
  /**
   * Faces drawn over with moving casters per frame at most. Lights take
   * turns, the larger on screen more often, and the others keep the casters
   * where they last drew them.
   */
  movingFacesPerFrame: number;
  /**
   * Radius of the light's emitter in world units, for soft shadows that are
   * sharp at contact and widen with distance. 0 gives hard shadows and
   * leaves the soft path out of the shaders, which it slows down even for
   * lights that do not take it. A light overrides it with
   * `light.userData.sourceRadius`.
   */
  sourceRadius: number;
  /**
   * Lights reaching a fragment with less illuminance than this get hard
   * shadows there: a soft edge on faint light does not show, and costs as
   * much. In the units of the lights' intensity over squared distance.
   */
  softFrom: number;
  /**
   * Turns the soft shadows' sampling pattern every frame, so that a temporal
   * resolver (TAA, temporal upscaling) averages their noise into smooth
   * penumbras. Without one the noise would crawl: leave it off.
   */
  temporal: boolean;
}

export const OMNI_SHADOW_DEFAULTS: OmniShadowOptions = {
  atlasSize: 4096,
  minSlot: 64,
  maxSlot: 1024,
  facesPerFrame: 12,
  movingFacesPerFrame: 24,
  sourceRadius: 0,
  softFrom: 1,
  temporal: false,
};

/** What the atlas holds: usable shadows and the share of texels in slots. */
export interface ShadowUsage {
  shadows: number;
  used: number;
  /** R16F shadow textures in bytes, excluding depth buffers and driver overhead. */
  r16fBytes: number;
  /** Cube faces rendered by the last update. */
  faces: number;
  /** Faces drawn over with moving casters by the last update. */
  overlays: number;
  /** Casters moving at the last update. */
  moving: number;
}

/** Where a light's shadow lives, once all six faces are rendered. */
export interface OmniShadow {
  x: number;
  y: number;
  /** Side of one face, a third of the slot's: the six faces sit in three columns and two rows. */
  face: number;
  /** Emitter radius in world units, 0 for hard shadows. */
  radius: number;
  strength: number;
  /** Where the light was when its faces were rendered: the shadow is read from there. */
  position: Vector3;
}

interface LightState {
  id: number;
  slot: Slot | null;
  /** Faces still to render, one bit each. */
  todo: number;
  /** Faces the light's cone reaches: its shading never reads the others. */
  cone: number;
  /** Every face rendered into the current slot at least once. */
  ready: boolean;
  fade: number;
  retiring: boolean;
  /** Asked for a slot at the last update. */
  inView: boolean;
  position: Vector3;
  /** Where the light was when its shadow was last completed. */
  renderedFrom: Vector3;
  range: number;
  /** Casters nearer the light than this cast no shadow. */
  near: number;
  /** Where a spot light points, unit length, and its half-angle (π for a point light). */
  axis: Vector3;
  angle: number;
  priority: number;
  /** Must render now, outside the budget, so it never shows unshadowed or behind its casters. */
  urgent: boolean;
  /** Update since which the light moved away from a shadow it still uses, 0 when it has not. */
  stale: number;
  /** Faces that hold moving casters drawn over the cached shadow. */
  overlaid: number;
  /** Updates the light has waited for its moving casters to be drawn again. */
  overlayAge: number;
  /** Faces left to draw over in the light's current turn. */
  overlayPending: number;
  /** Per-face snapshots, allocated only where moving casters reach. */
  overlays: OverlayFace[];
  /** Updates since the light was switched off, 0 while it is on. */
  dark: number;
  /** Update the light was last passed in. */
  seen: number;
  /** Its shadow as `update` returns it, written in place. */
  shadow: OmniShadow;
}

const newState = (id: number): LightState => ({
  id,
  slot: null,
  todo: 0,
  cone: 0,
  ready: false,
  fade: 0,
  retiring: false,
  inView: false,
  position: new Vector3(Infinity, 0, 0),
  renderedFrom: new Vector3(),
  range: 0,
  near: 0,
  axis: new Vector3(),
  angle: 0,
  priority: 0,
  urgent: false,
  stale: 0,
  overlaid: 0,
  overlayAge: 0,
  overlayPending: 0,
  overlays: [],
  dark: 0,
  seen: 0,
  shadow: { x: 0, y: 0, face: 0, radius: 0, strength: 1, position: new Vector3() },
});

/**
 * Where the light's still casters are, or are to be, rendered from: where
 * its shadow in use was, unless all of it is to render again.
 */
const anchor = (s: LightState): Vector3 => (s.ready && s.stale === 0 ? s.renderedFrom : s.position);

/**
 * Where moving casters are drawn from: where the light is, which a light
 * allowed to drift has left its anchor from. A moved light waiting for its
 * turn draws them from where its shadow was, to match it.
 */
const origin = (s: LightState): Vector3 => (s.stale === 0 ? s.position : s.renderedFrom);

/** Whether the light holds a slot with room for a shadow. */
const placed = (s: LightState): s is LightState & { slot: Slot } => s.slot !== null && s.slot.size > 0;

/** Updates a switched-off light still asks for its slot, so a flickering light keeps its shadow. */
const KEEP_DARK = 60;
const _frustum = new Frustum();
const _projView = new Matrix4();
const _sphere = new Sphere();
const _position = new Vector3();
const _axis = new Vector3();
const _eye = new Vector3();

/** A spot only needs a shadow if its finite beam can reach the view. */
function reachesView(s: LightState): boolean {
  _sphere.set(s.position, s.range);
  if (!_frustum.intersectsSphere(_sphere)) return false;
  // Points, IES profiles and spots without a direction keep the whole sphere.
  if (s.angle >= Math.PI || s.axis.lengthSq() === 0) return true;
  const cos = Math.cos(s.angle);
  const sin = Math.sin(s.angle);
  for (const plane of _frustum.planes) {
    const distance = plane.distanceToPoint(s.position);
    if (distance >= 0) continue;
    // The apex is outside. The ray closest to the inward normal gives
    // the greatest reach across this plane, as in the tile cone test.
    const along = plane.normal.dot(s.axis);
    if (along >= cos) continue;
    const reach = along * cos + Math.sqrt(Math.max(0, 1 - along * along)) * sin;
    if (distance + s.range * reach < -1e-6 * s.range) return false;
  }
  return true;
}

/** Casters are visited in stable order. Compare against the last draw of
 * this face, which can be several frames older than its neighbours. */
class OverlayFace {
  readonly current: Caster[] = [];
  private readonly drawn: { caster: Caster; version: number; offset: Vector3 }[] = [];

  changed(from: Vector3, side: number): boolean {
    if (this.current.length !== this.drawn.length) return true;
    for (let i = 0; i < this.current.length; i++) {
      const caster = this.current[i]!;
      const seen = this.drawn[i]!;
      if (seen.caster !== caster || seen.version !== caster.shapeVersion) return true;
      const now = _position.subVectors(caster.sphere.center, from);
      const near = Math.max(now.length() - caster.sphere.radius, 1e-3);
      // One texel on a 90° face spans 2 / side at unit distance.
      if ((seen.offset.distanceTo(now) / near) * (side / 2) > 1) return true;
    }
    return false;
  }

  invalidate(): void {
    this.drawn.length = 0;
  }

  remember(from: Vector3): void {
    this.drawn.length = this.current.length;
    for (let i = 0; i < this.current.length; i++) {
      const caster = this.current[i]!;
      const seen = this.drawn[i] ??= { caster, version: 0, offset: new Vector3() };
      seen.caster = caster;
      seen.version = caster.shapeVersion;
      seen.offset.subVectors(caster.sphere.center, from);
    }
  }
}

/**
 * Cached cube shadows for omni lights, packed in one atlas.
 *
 * Each frame the lights in view ask for a slot sized by how much of the
 * screen their range covers. The Rust core hands out slots and keeps them
 * across frames. A slot is rendered when it is new, a few faces per frame,
 * the lights that cover more of the view first.
 *
 * Still casters stay in the cache: when one appears or goes, only the faces
 * its bounding sphere crosses are rendered again. A caster that moves leaves
 * the cache: the faces it crosses are copied from the cache and it alone is
 * drawn over them, until it settles (`Casters`).
 *
 * A light that moves keeps the shadow it had, read from where it was, and
 * renders all its faces again at once when its turn comes, the one that
 * waited longest first, within the budget. When a whole light exceeds what
 * is left of it, one still goes. A light with
 * `userData.shadowUpdate = 'always'` renders every frame. One with
 * `userData.shadowDrift` keeps its shadow while it moves no farther than
 * that from where the shadow was rendered.
 *
 * A light out of view or removed asks for nothing: its shadow stays cached
 * until another light needs the space. A light switched off does the same
 * after `KEEP_DARK` updates, so one that flickers keeps its slot. Only
 * meshes with `castShadow` cast, and only beyond `light.userData.shadowNear`
 * from the light. See `LightShadowSettings` for what a light can set.
 */
export class OmniShadows {
  readonly options: OmniShadowOptions;
  private readonly textures: AtlasTextures;
  private readonly slots: ShadowSlots;
  private readonly casters = new Casters();
  private readonly materials = new DistanceMaterials();
  private readonly states = new Map<ShadowLight, LightState>();
  private readonly camera = new PerspectiveCamera();
  private nextId = 0;
  /** Lights in view at the last update. Others may hold stale slots. */
  private readonly asked: LightState[] = [];
  private readonly requests: SlotRequest[] = [];
  private readonly ready = new Map<ShadowLight, OmniShadow>();
  // Distance materials are unlit: casters get no lights, so the lit
  // lighting node (and this update) never runs inside a shadow render.
  private readonly noLights = new LightsNode();
  private readonly nested = new NestedRender();
  /** Which casters the render in progress draws. */
  private drawing: 'still' | 'moving' = 'still';
  private updates = 0;
  /** Updates so far, for the lit shaders: with `temporal` they turn the soft shadows' pattern by it. */
  readonly frame = uniform(0).setGroup(renderGroup);
  /** What the last update drew. */
  private readonly drawn = { faces: 0, overlays: 0 };
  /** Slots that changed size since the last render, to fill from the old ones. */
  private resized: { from: Slot; to: Slot }[] = [];
  private rendering = false;
  private readonly fadeFrames: number;

  constructor(options: OmniShadowOptions) {
    this.options = options;
    this.fadeFrames = options.fadeFrames ?? 0;
    if (!Number.isInteger(this.fadeFrames) || this.fadeFrames < 0 || this.fadeFrames > 255) {
      throw new RangeError('shadows.fadeFrames must be an integer from 0 to 255');
    }
    this.textures = new AtlasTextures(options.atlasSize);
    this.slots = new ShadowSlots(options.atlasSize, options.minSlot);
    this.camera.layers.enable(SHADOW_LAYER);
  }

  /** What lights read: the cached shadows with moving casters drawn over. */
  get atlas(): RenderTarget {
    return this.textures.atlas;
  }

  /**
   * Call once per frame before the lit render. Returns the usable shadows,
   * in a map valid until the next update. With `refresh` false the slots and the
   * atlas are left as they are.
   */
  update(
    renderer: Renderer,
    scene: Scene,
    camera: Camera,
    lights: readonly ShadowLight[],
    refresh = true,
  ): Map<ShadowLight, OmniShadow> {
    if (refresh && !this.rendering) {
      this.rendering = true;
      try {
        this.frame.value = ++this.updates;
        const changed = this.casters.update(scene);
        this.request(camera, lights);
        this.invalidate(changed);
        this.render(renderer, scene);
        this.textures.endFrame();
        if (this.fadeFrames > 1) {
          for (const s of this.asked) {
            if (!s.ready) s.fade = 0;
            else if (s.retiring) s.fade--;
            else s.fade = Math.min(this.fadeFrames, s.fade + 1);
            s.shadow.strength = s.fade / this.fadeFrames;
          }
        }
      } finally {
        this.rendering = false;
      }
    }

    this.ready.clear();
    this.states.forEach(this.collect);
    return this.ready;
  }

  // Map.forEach, unlike for-of over entries, makes no [key, value] array a light.
  private readonly collect = (s: LightState, light: ShadowLight): void => {
    if (!placed(s) || !s.ready) return;
    const shadow = s.shadow;
    shadow.x = s.slot.x;
    shadow.y = s.slot.y;
    shadow.face = faceSide(s.slot);
    shadow.radius = sourceRadiusOf(light, this.options.sourceRadius);
    shadow.position = s.renderedFrom;
    this.ready.set(light, shadow);
  };

  /** Shadows in view ready to use and the share of the atlas their slots take. */
  usage(): ShadowUsage {
    let shadows = 0;
    let texels = 0;
    for (const s of this.asked) {
      if (!placed(s) || !s.ready) continue;
      shadows++;
      texels += s.slot.size ** 2;
    }
    return {
      shadows,
      used: texels / this.options.atlasSize ** 2,
      r16fBytes: this.textures.r16fBytes,
      faces: this.drawn.faces,
      overlays: this.drawn.overlays,
      moving: this.casters.moving.length,
    };
  }

  dispose(): void {
    this.slots.dispose();
    this.textures.dispose();
    this.materials.dispose();
  }

  /** Reads every light, and asks the core for a slot for each one in view. */
  private request(camera: Camera, lights: readonly ShadowLight[]): void {
    _projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projView, camera.coordinateSystem);
    const tanHalf = Math.tan((((camera as PerspectiveCamera).fov ?? 60) * Math.PI) / 360);
    const eye = _eye.setFromMatrixPosition(camera.matrixWorld);

    // Written over by index: `length = 0` would free their storage each frame.
    const { requests, asked } = this;
    let count = 0;
    for (const light of lights) {
      const s = this.track(light);
      s.seen = this.updates;
      s.inView = false;
      s.dark = light.intensity > 0 ? 0 : s.dark + 1;
      // A light out of view, or switched off for a while, asks nothing. Its slot stays cached.
      if (light.distance <= 0 || s.dark > KEEP_DARK || !reachesView(s)) continue;
      // Share of the view height covered by the light's bright core: a
      // quarter of its range, where it is still 16 times its cutoff.
      const core = light.distance / 4;
      const distance = Math.max(s.position.distanceTo(eye), core);
      const coverage = Math.min(1, core / (distance * tanHalf));
      s.priority = coverage;
      s.retiring = false;
      const request = (requests[count++] ??= { id: 0, size: 0, priority: 0 });
      request.id = s.id;
      request.size = Math.ceil(this.options.maxSlot * coverage);
      request.priority = coverage;
      asked[count - 1] = s;
      s.inView = true;
      if (updatesAlways(light)) {
        s.todo = s.cone;
        s.urgent = true;
      }
    }

    asked.length = count;
    if (this.fadeFrames > 1 && count > (this.options.atlasSize / this.options.minSlot) ** 2) {
      this.deferEvictions(count);
    }
    this.assign(asked, this.slots.update(requests, count));
    this.forgetEvicted();
  }

  /** At minimum slot size, give visible incumbents time to fade before reuse.
   * Preview with the actual priorities every frame so a reversal cancels the fade. */
  private deferEvictions(count: number): void {
    const sizes = this.slots.targetSizes(this.requests, count);
    for (let i = 0; i < count; i++) {
      const s = this.asked[i]!;
      if (!s.ready) continue;
      s.retiring = sizes[i] === 0;
      // Coverage is at most 1. Protect all visible residents until the last
      // fade step, then yield to the highest-priority waiting light.
      if (!s.retiring || s.fade > 1) this.requests[i]!.priority += 2;
    }
  }

  /**
   * The state of `light`, created on first sight, with its position and
   * shape read again. A change marks its faces to render, unless the light
   * only moved within its `shadowDrift` and keeps the shadow it has.
   */
  private track(light: ShadowLight): LightState {
    let s = this.states.get(light);
    if (!s) {
      s = newState(this.nextId++);
      this.states.set(light, s);
    }
    const position = _position.setFromMatrixPosition(light.matrixWorld);
    const spot = 'isSpotLight' in light;
    // A profile, not the cone, bounds an IES light: it may light every way.
    const angle = spot && !(light as { iesMap?: unknown }).iesMap ? light.angle : Math.PI;
    if (spot) _axis.setFromMatrixPosition(light.target.matrixWorld).sub(position).normalize();
    else _axis.set(0, 0, 0);
    const near = shadowNearOf(light);
    const reshaped = light.distance !== s.range || near !== s.near || angle !== s.angle || !_axis.equals(s.axis);
    if (!reshaped && position.equals(s.position)) return s;
    s.position.copy(position);
    s.range = light.distance;
    s.near = near;
    s.axis.copy(_axis);
    s.angle = angle;
    s.cone = facesSeeingCone(_axis, angle);
    const drifts = !reshaped && s.ready && s.stale === 0 && position.distanceTo(s.renderedFrom) <= shadowDriftOf(light);
    if (!drifts) {
      s.todo = s.cone;
      if (s.ready) s.stale ||= this.updates;
    }
    return s;
  }

  /** Takes the slots the core gave the lights `asked`, in the same order. */
  private assign(asked: readonly LightState[], slots: readonly Slot[]): void {
    slots.forEach((slot, i) => {
      const s = asked[i]!;
      if (slot.fresh && slot.size > 0 && s.ready && s.slot && s.slot.size > 0) {
        // Resized as the view changed: the old shadow, scaled, stands in
        // until the faces render again within the budget.
        this.resized.push({ from: s.slot, to: slot });
        s.todo = s.cone;
        s.overlaid = s.overlayPending = 0;
      } else if (slot.fresh || slot.size === 0) {
        s.urgent ||= s.ready && slot.size > 0;
        this.reset(s);
      }
      s.slot = slot;
    });
  }

  /**
   * Lights not asked keep their shadow while the core keeps their slot,
   * also when they leave the scene and come back. Once another light took
   * the space, the shadow is gone, and a light that left is forgotten, as
   * one that left with no slot at all.
   */
  private forgetEvicted(): void {
    this.states.forEach(this.forget);
  }

  private readonly forget = (s: LightState, light: ShadowLight): void => {
    if (s.seen !== this.updates) s.inView = false;
    if (s.slot && this.slots.holds(s.id)) return;
    if (s.seen !== this.updates) {
      if (s.overlaid) this.textures.discard(s.id);
      this.states.delete(light);
    } else if (s.slot) {
      s.slot = null;
      this.reset(s);
    }
  };

  /** The light has no shadow in its slot: all its faces are to render. */
  private reset(s: LightState): void {
    if (s.overlaid) this.textures.discard(s.id);
    s.todo = s.cone;
    s.ready = false;
    s.fade = 0;
    s.stale = 0;
    s.overlaid = s.overlayPending = 0;
    s.overlays.length = 0;
  }

  /**
   * Marks the cached faces each sphere crosses for rendering. A light in
   * view renders them now, so its shadow never lags its casters. One out of
   * view keeps no shadow until it is back.
   */
  private invalidate(spheres: readonly Sphere[]): void {
    if (spheres.length === 0) return;
    for (const s of this.states.values()) {
      if (!placed(s)) continue;
      for (const sphere of spheres) {
        const faces = facesCrossedBy(sphere, anchor(s), s.range, s.cone);
        if (faces === 0) continue;
        s.todo |= faces;
        if (s.inView) s.urgent ||= s.ready;
        else s.ready = false;
      }
    }
  }

  /** Renders what the budget allows, with the renderer set up for distance maps. */
  private render(renderer: Renderer, scene: Scene): void {
    this.drawn.faces = 0;
    this.drawn.overlays = 0;
    const states = [...this.states.values()];
    const queue = states
      .filter((s) => s.inView && placed(s) && s.todo !== 0)
      .sort((a, b) => Number(b.urgent) - Number(a.urgent) || Number(a.stale > 0) - Number(b.stale > 0) || a.stale - b.stale || b.priority - a.priority);
    const overlays = this.casters.moving.length > 0 || states.some((s) => s.overlaid !== 0);
    if (queue.length === 0 && !overlays && this.textures.prepared) return;

    // The renderer remakes the projection of a camera whose coordinate
    // system is not its own, with the zoom the levels of detail set.
    this.camera.coordinateSystem = renderer.coordinateSystem;
    this.nested.run(renderer, scene, true, () => {
      const previousFunction = renderer.getRenderObjectFunction();
      renderer.setClearColor(0xffffff, 1);
      this.textures.prepare(renderer);
      if (this.resized.length > 0) {
        this.textures.resample(renderer, this.resized);
        this.resized = [];
      }
      renderer.setRenderObjectFunction((object, scene, camera, geometry, material, group, _lightsNode, clipping, passId) => {
        if (!object.castShadow || (this.drawing === 'still' && this.casters.isMoving(object))) return;
        const distance = this.materials.for(material, this.drawing === 'moving');
        renderer.renderObject(object, scene, camera, geometry, distance, group, this.noLights, clipping, passId);
      });
      try {
        this.renderFaces(renderer, scene, queue);
        if (overlays) this.overlay(renderer);
      } finally {
        renderer.setRenderObjectFunction(previousFunction);
      }
    });
  }

  /** Renders the still casters into the faces waiting in `queue`, within the budget. */
  private renderFaces(renderer: Renderer, scene: Scene, queue: readonly LightState[]): void {
    this.drawing = 'still';
    let budget = this.options.facesPerFrame;
    let staleTurn = true;
    for (const s of queue) {
      if (s.stale) {
        // A moved light renders all its faces from one place, or none: within
        // the budget, or one such light a frame when a whole one exceeds it.
        const faces = countFaces(s.todo);
        if (!s.urgent && budget < faces && !(staleTurn && budget > 0)) continue;
        staleTurn = false;
      } else if (!s.urgent && budget <= 0) continue;
      const slot = s.slot!;
      const target = this.textures.scratchFor(faceSide(slot));
      const from = anchor(s);
      this.materials.from(from, s.range);
      while (s.todo !== 0 && (budget > 0 || s.urgent || s.stale)) {
        const face = lowestFace(s.todo);
        this.aim(s, from, face, faceSide(slot));
        renderer.setRenderTarget(target);
        renderer.render(scene, this.camera);
        this.textures.store(renderer, target, slot, face, true);
        // Reapply any moving layer over the refreshed still face. Keep
        // its backup until overlay() sees that the last caster has left.
        s.overlays[face]?.invalidate();
        this.drawn.faces++;
        s.todo &= ~(1 << face);
        budget--;
      }
      if (s.todo === 0) {
        s.ready = true;
        s.urgent = false;
        s.stale = 0;
        s.renderedFrom.copy(from);
      }
    }
  }

  /**
   * Draws the moving casters over the cached faces they cross, for the
   * lights in view and within the budget, and puts back the cached faces
   * they left.
   */
  private overlay(renderer: Renderer): void {
    const moving = this.casters.moving;
    const waiting: { s: LightState; faces: number }[] = [];
    for (const s of this.states.values()) {
      if (!placed(s)) continue;
      const from = origin(s);
      for (const layer of s.overlays) if (layer) layer.current.length = 0;
      if (s.inView && s.ready) {
        for (const caster of moving) {
          const crossed = facesCrossedBy(caster.sphere, from, s.range, s.cone);
          for (let mask = crossed; mask; mask &= mask - 1) {
            const face = lowestFace(mask);
            (s.overlays[face] ??= new OverlayFace()).current.push(caster);
          }
        }
      }
      let dirty = 0;
      for (let face = 0; face < s.overlays.length; face++) {
        const layer = s.overlays[face];
        if (!layer) continue;
        const bit = 1 << face;
        if (layer.current.length === 0) {
          if (s.overlaid & bit) this.textures.restore(renderer, s.slot, face);
          s.overlaid &= ~bit;
          layer.remember(from);
        } else if (!(s.overlaid & bit) || layer.changed(from, faceSide(s.slot))) {
          dirty |= bit;
        }
      }
      s.overlayPending &= dirty;
      if (!dirty) s.overlayAge = 0;
      else {
        s.overlayAge++;
        waiting.push({ s, faces: dirty });
      }
    }
    const score = (s: LightState) => s.overlayAge * Math.max(s.priority, 1e-3);
    waiting.sort((a, b) => score(b.s) - score(a.s));

    this.drawing = 'moving';
    renderer.autoClear = false;
    let budget = this.options.movingFacesPerFrame;
    for (const { s, faces } of waiting) {
      if (budget <= 0) break;
      const slot = s.slot!;
      const target = this.textures.scratchFor(faceSide(slot));
      const from = origin(s);
      this.materials.from(from, s.range);
      if (!s.overlayPending) s.overlayPending = faces;
      let mask = s.overlayPending;
      for (; mask !== 0 && budget > 0; mask &= mask - 1, budget--) {
        const face = lowestFace(mask);
        this.textures.load(renderer, slot, face, target);
        this.aim(s, from, face, faceSide(slot));
        renderer.setRenderTarget(target);
        renderer.render(this.casters.movers, this.camera);
        this.textures.store(renderer, target, slot, face, false);
        s.overlays[face]!.remember(from);
        s.overlaid |= 1 << face;
        this.drawn.overlays++;
        s.overlayPending &= ~(1 << face);
      }
      // A light whose faces are not all drawn goes on with them next frame.
      if (mask === 0) s.overlayAge = 0;
    }
    renderer.autoClear = true;
    this.drawing = 'still';
  }

  /**
   * Points the shadow camera at `face`, `side` texels wide, of light `s` at
   * `from`. Levels of detail switch as for a 1024 face, nearer for smaller ones.
   */
  private aim(s: LightState, from: Vector3, face: number, side: number): void {
    placeFaceCamera(this.camera, from, face, s.near, s.range, side / 1024);
  }
}
