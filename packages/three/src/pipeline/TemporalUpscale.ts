import { HalfFloatType, Matrix4, Node, NodeMaterial, NodeUpdateType, QuadMesh, RenderTarget, RendererUtils, Vector2 } from 'three/webgpu';
import type { NodeBuilder, NodeFrame, PerspectiveCamera, Renderer } from 'three/webgpu';
import {
  Fn,
  If,
  OnAfterRenderPipeline,
  OnBeforeRenderPipeline,
  clamp,
  context,
  convertToTexture,
  dFdx,
  dFdy,
  dot,
  exp,
  float,
  floor,
  getViewPosition,
  ivec2,
  max,
  min,
  mix,
  outputStruct,
  passTexture,
  property,
  sqrt,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';
import { jitterOffset, jitterPhases } from './jitter.js';

const quad = new QuadMesh(undefined as never);
const drawing = new Vector2();
let rendererState: unknown;

/**
 * Frames of history at most: past it, new samples keep a weight of 1/MAX.
 * A moving surface keeps fewer, as each frame resamples its history.
 */
const MAX_HISTORY = 16;
const MOVING_HISTORY = 4;
/**
 * Width of the neighbourhood box the history is clamped to, in standard
 * deviations: wide where the surface holds still, so the history keeps the
 * detail one frame cannot show, narrow once it moves a pixel or more.
 */
const BOX_STILL = 3;
const BOX_MOVING = 1.25;
/** Gaussian falloff of a sample's weight with its squared distance to the pixel centre, in output pixels. */
const KERNEL = 2;

/**
 * Catmull-Rom sample of `map` at `at`, from five bilinear reads: the four
 * corner taps carry little weight and are left out, and the rest renormalised
 * (Jimenez, "Filmic SMAA", 2016). Sharper than one bilinear read, which
 * blurs a little more on every frame the history moves.
 */
const catmullRom = (map: TslNode, at: TslNode, size: TslNode): TslNode => {
  const p: TslNode = at.mul(size);
  const centre: TslNode = floor(p.sub(0.5)).add(0.5);
  const f: TslNode = p.sub(centre);
  const w0: TslNode = f.mul(f.mul(f.mul(-0.5).add(1)).sub(0.5));
  const w1: TslNode = f.mul(f).mul(f.mul(1.5).sub(2.5)).add(1);
  const w2: TslNode = f.mul(f.mul(f.mul(-1.5).add(2)).add(0.5));
  const w3: TslNode = f.mul(f).mul(f.mul(0.5).sub(0.5));
  const w12: TslNode = w1.add(w2);
  const t0: TslNode = centre.sub(1).div(size);
  const t3: TslNode = centre.add(2).div(size);
  const t12: TslNode = centre.add(w2.div(w12)).div(size);
  const sum = map
    .sample(t12)
    .mul(w12.x.mul(w12.y))
    .add(map.sample(vec2(t12.x, t0.y)).mul(w12.x.mul(w0.y)))
    .add(map.sample(vec2(t0.x, t12.y)).mul(w0.x.mul(w12.y)))
    .add(map.sample(vec2(t3.x, t12.y)).mul(w3.x.mul(w12.y)))
    .add(map.sample(vec2(t12.x, t3.y)).mul(w12.x.mul(w3.y)));
  const total = w12.x.mul(w12.y).add(w12.x.mul(w0.y)).add(w0.x.mul(w12.y)).add(w3.x.mul(w12.y)).add(w12.x.mul(w3.y));
  return sum.div(total);
};

/**
 * Temporal upscaling: the scene is rendered below the output resolution
 * with a sub-pixel jitter that changes every frame, and an output-sized
 * history gathers the samples over frames.
 *
 * Each output pixel takes the 3×3 render samples around it, weighted by a
 * Gaussian of their jittered distance to its centre, in a tone-mapped space
 * (c / (1 + luma)) so a single bright sample does not dominate. The history
 * is reprojected through the depth of the nearest sample and last frame's
 * camera (the scene is taken as static), clamped to the box the samples
 * span, and blended with a weight that grows with how close the nearest
 * sample fell: a sample on the pixel centre counts as much as a frame of
 * history. The history lives at the output size, so the render scale may
 * change from frame to frame without losing it.
 */
export class TemporalUpscaleNode extends Node {
  private readonly resolveTarget = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType, count: 2 });
  private readonly historyTarget = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType });
  private readonly material = new NodeMaterial();
  private readonly output: TslNode;
  private readonly jitter = uniform(new Vector2());
  private readonly renderSize = uniform(new Vector2(1, 1));
  private readonly outputSize = uniform(new Vector2(1, 1));
  private readonly renderScale = uniform(1);
  private readonly projectionInverse = uniform(new Matrix4());
  private readonly cameraWorld = uniform(new Matrix4());
  private readonly previousViewProjection = uniform(new Matrix4());
  /** This frame's unjittered camera and jitter, kept until the resolve sets its uniforms. */
  private readonly view = { projectionInverse: new Matrix4(), world: new Matrix4(), viewProjection: new Matrix4(), offset: new Vector2() };
  private readonly lastViewProjection = new Matrix4();
  private readonly reset = uniform(1);
  private frame = 0;

  constructor(
    private readonly color: TslNode,
    private readonly depth: TslNode,
    private readonly camera: PerspectiveCamera,
  ) {
    super('vec4');
    (this as unknown as { updateBeforeType: string }).updateBeforeType = NodeUpdateType.FRAME;
    this.output = passTexture(this as never, this.resolveTarget.textures[1]!);
  }

  /** The upscaled scene, in the colour space of the input. */
  getTextureNode(): TslNode {
    return this.output;
  }

  /**
   * Context for the passes that render the scene, chained onto `node`:
   * textures sampled at their own uv pick the mip level the output
   * resolution would, as the history rebuilds detail at that resolution.
   * Without it a scene rendered at 0.6 loses texture detail no jitter can
   * bring back. Give it to every pass that writes depth, so alpha-tested
   * coverage stays the same across them.
   */
  textureContext(node: TslNode = null): TslNode {
    return context(node, {
      getTextureGradient: (map: { getDefaultUV(): TslNode }) => {
        const at = map.getDefaultUV();
        return [dFdx(at).mul(this.renderScale), dFdy(at).mul(this.renderScale)];
      },
    });
  }

  override setup(builder: NodeBuilder): TslNode {
    const renderer = (builder as unknown as { renderer: Renderer }).renderer;
    OnBeforeRenderPipeline(() => this.applyJitter(renderer));
    OnAfterRenderPipeline(() => this.restoreCamera());

    const luma = vec3(0.2126, 0.7152, 0.0722);
    const history: TslNode = texture(this.historyTarget.texture);
    const historyField: TslNode = property('vec4');
    const colorField: TslNode = property('vec4');

    const resolve = Fn(() => {
      const at: TslNode = uv();
      const size: TslNode = this.renderSize;
      // Render-pixel space: texel t holds the sample taken at t + 0.5 + jitter.
      const p: TslNode = at.mul(size);
      const nearest: TslNode = floor(p.sub(this.jitter)).toVar();
      const last = ivec2(size).sub(1);
      const sum = vec3(0).toVar();
      const total = float(0).toVar();
      const best = float(0).toVar();
      const m1 = vec3(0).toVar();
      const m2 = vec3(0).toVar();
      const closest = float(2).toVar();
      const closestAt = vec2(0).toVar();
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const t: TslNode = nearest.add(vec2(dx, dy));
          const texel = (clamp as (...a: TslNode[]) => TslNode)(ivec2(t), ivec2(0), last);
          const c: TslNode = this.color.load(texel).rgb.max(0);
          const mapped: TslNode = c.div(dot(c, luma).add(1)).toVar();
          const sample: TslNode = t.add(0.5).add(this.jitter);
          // Distance in output pixels: the kernel stays as narrow as the output
          // pixel whatever the render scale.
          const d: TslNode = sample.sub(p).mul(this.outputSize).div(size);
          const w: TslNode = exp(dot(d, d).mul(-KERNEL)).toVar();
          sum.addAssign(mapped.mul(w));
          total.addAssign(w);
          best.assign(max(best, w));
          m1.addAssign(mapped);
          m2.addAssign(mapped.mul(mapped));
          const z: TslNode = this.depth.load(texel).x;
          If(z.lessThan(closest), () => {
            closest.assign(z);
            closestAt.assign(sample);
          });
        }
      }
      const current = sum.div(max(total, 1e-4));
      const mean = m1.div(9);
      const deviation = sqrt(max(m2.div(9).sub(mean.mul(mean)), vec3(0)));

      // Where the nearest surface was last frame. Where nothing was drawn
      // (depth 1) the pixel looks into the distance: only the camera's
      // turn moves it, so it reprojects as a direction.
      const closestUV = closestAt.div(size);
      const view = getViewPosition(closestUV, closest, this.projectionInverse);
      const point = closest.greaterThanEqual(1).select(float(0), float(1));
      const clip: TslNode = this.previousViewProjection.mul(this.cameraWorld.mul(vec4(view, point)));
      const ndc: TslNode = clip.xy.div(clip.w);
      const previousUV = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));
      const historyUV: TslNode = at.add(previousUV.sub(closestUV)).toVar();

      // False as well for a reprojection that came out NaN: then the history
      // is dropped, since NaN times a zero weight is still NaN.
      const inside = historyUV
        .greaterThanEqual(vec2(0))
        .all()
        .and(historyUV.lessThanEqual(vec2(1)).all());
      const moved = inside.select(historyUV.sub(at).mul(this.outputSize).length().saturate(), float(1));
      const sigma = deviation.mul(mix(float(BOX_STILL), float(BOX_MOVING), moved));
      const kept: TslNode = vec4(catmullRom(history, historyUV, this.outputSize).rgb.max(0), history.sample(historyUV).a);
      const count: TslNode = inside.and(this.reset.lessThan(0.5)).select(kept.a, float(0));
      const past = inside.select(clamp(kept.rgb, mean.sub(sigma), mean.add(sigma)), current);
      const result: TslNode = mix(past, current, best.div(count.add(best))).toVar();
      historyField.assign(vec4(result, min(count.add(best), mix(float(MAX_HISTORY), float(MOVING_HISTORY), moved))));
      colorField.assign(vec4(result.div(max(float(1).sub(dot(result, luma)), 1e-3)), 1));
      return vec4(0);
    });

    this.material.contextNode = context((builder as unknown as { getSharedContext(): unknown }).getSharedContext());
    this.material.colorNode = resolve();
    (this.material as unknown as { outputNode: TslNode }).outputNode = outputStruct(historyField, colorField);
    this.material.needsUpdate = true;
    return this.output;
  }

  override updateBefore(frame: NodeFrame): undefined {
    // The resolve must read this frame's inputs: the graph does not order
    // them before this node, and a stale frame carries last frame's jitter.
    // A colour rendered into its own texture follows the scale of the depth.
    const update = (node: unknown) => (frame as unknown as { updateBeforeNode(node: unknown): void }).updateBeforeNode(node);
    if (this.color.isRTTNode && this.depth.passNode) this.color.setResolutionScale(this.depth.passNode.getResolutionScale());
    for (const input of [this.depth, this.color]) update(input.passNode ?? input);
    const renderer = (frame as unknown as { renderer: Renderer }).renderer;
    renderer.getDrawingBufferSize(drawing);
    if (this.resolveTarget.width !== drawing.x || this.resolveTarget.height !== drawing.y) {
      this.resolveTarget.setSize(drawing.x, drawing.y);
      this.historyTarget.setSize(drawing.x, drawing.y);
      this.reset.value = 1;
    }
    this.outputSize.value.set(drawing.x, drawing.y);
    // The resolve's uniforms, set together just before it reads them.
    const image = (this.color.value as { image: { width: number; height: number } }).image;
    this.renderSize.value.set(image.width, image.height);
    this.jitter.value.copy(this.view.offset);
    this.projectionInverse.value.copy(this.view.projectionInverse);
    this.cameraWorld.value.copy(this.view.world);
    this.previousViewProjection.value.copy(this.lastViewProjection);
    rendererState = RendererUtils.resetRendererState(renderer, rendererState as never);
    renderer.setRenderTarget(this.resolveTarget);
    quad.material = this.material;
    quad.render(renderer);
    renderer.setRenderTarget(null);
    renderer.copyTextureToTexture(this.resolveTarget.textures[0]!, this.historyTarget.texture);
    RendererUtils.restoreRendererState(renderer, rendererState as never);
    this.reset.value = 0;
    this.lastViewProjection.copy(this.view.viewProjection);
  }

  /** The camera's aspect and view offset as the app set them, while the jitter is on. */
  private appCamera: { aspect: number; view: PerspectiveCamera['view'] } | null = null;

  /**
   * Shifts the camera by this frame's jitter, in render pixels, on top of
   * the projection the app set (its aspect and any view offset), and keeps
   * the unjittered matrices.
   */
  private applyJitter(renderer: Renderer): void {
    const camera = this.camera;
    // The pipeline may call this more than once per frame: start from the
    // app's camera, so the matrices kept below are the unjittered ones.
    this.restoreCamera();
    const app = { aspect: camera.aspect, view: camera.view && { ...camera.view } };
    this.appCamera = app;
    camera.updateMatrixWorld();
    this.view.projectionInverse.copy(camera.projectionMatrixInverse);
    this.view.world.copy(camera.matrixWorld);
    this.view.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const image = (this.color.value as { image: { width: number; height: number } }).image;
    renderer.getDrawingBufferSize(drawing);
    const scale = Math.min(1, image.width / drawing.x);
    const [x, y] = jitterOffset(this.frame++, jitterPhases(scale));
    this.view.offset.set(x, y);
    this.renderScale.value = scale;
    const v = app.view?.enabled ? app.view : { fullWidth: app.aspect, fullHeight: 1, offsetX: 0, offsetY: 0, width: app.aspect, height: 1 };
    camera.setViewOffset(v.fullWidth, v.fullHeight, v.offsetX + (x * v.width) / image.width, v.offsetY + (y * v.height) / image.height, v.width, v.height);
    camera.aspect = app.aspect;
    camera.updateProjectionMatrix();
  }

  /** Gives the camera back its aspect and view offset as the app set them. */
  private restoreCamera(): void {
    const app = this.appCamera;
    if (!app) return;
    this.appCamera = null;
    const camera = this.camera;
    camera.aspect = app.aspect;
    camera.view = app.view;
    camera.updateProjectionMatrix();
  }

  override dispose(): void {
    this.resolveTarget.dispose();
    this.historyTarget.dispose();
    this.material.dispose();
    super.dispose();
  }
}

/**
 * Upscales `color`, rendered below the output size with its `depth`, over
 * frames. A colour that is not a texture yet is rendered into one first.
 */
export function temporalUpscale(color: TslNode, depth: TslNode, camera: PerspectiveCamera): TemporalUpscaleNode {
  return new TemporalUpscaleNode(color.isTextureNode ? color : convertToTexture(color), depth, camera);
}
