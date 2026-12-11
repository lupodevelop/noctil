import { Lighting, LightsNode, type Camera, type Light, type Scene } from 'three/webgpu';
import { mrt, normalView, pass } from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';

export interface ScenePasses {
  /** Depth and view-space normals, no lights. */
  prePass: TslNode;
  /** The lit scene, depth-tested against the pre-pass depth. */
  scenePass: TslNode;
  /** Pre-pass depth, for effects such as ambient occlusion. */
  depth: TslNode;
  /** Pre-pass view-space normals. */
  normal: TslNode;
  /** Renders both passes at `scale` of the output size. */
  setResolutionScale(scale: number): void;
}

/** Never takes lights: what the renderer hands it each frame is dropped. */
class NoLightsNode extends LightsNode {
  override setLights(_lights: Light[]): this {
    return this;
  }
}

class NoLighting extends Lighting {
  private readonly none = new NoLightsNode();
  override getNode(): LightsNode {
    return this.none;
  }
}

/**
 * The scene as a depth pre-pass followed by the lit pass, the way forward+
 * engines draw it. The pre-pass writes depth and normals without lighting.
 * The lit pass keeps that depth, so each pixel is shaded once however many
 * surfaces overlap it. Both are single-sampled, since the depth is shared
 * and read by later effects. Smooth edges with a post-process (SMAA, TAA).
 */
export function scenePasses(scene: Scene, camera: Camera): ScenePasses {
  const prePass: TslNode = pass(scene, camera, { samples: 0 });
  prePass.setMRT(mrt({ output: normalView }));
  prePass.lighting = new NoLighting();

  const scenePass: TslNode = pass(scene, camera, { samples: 0, depthTexture: prePass.renderTarget.depthTexture });
  scenePass.autoClearDepth = false;
  runFirst(scenePass, prePass);

  return {
    prePass,
    scenePass,
    depth: prePass.getTextureNode('depth'),
    normal: prePass.getTextureNode(),
    setResolutionScale(scale: number) {
      prePass.setResolutionScale(scale);
      scenePass.setResolutionScale(scale);
    },
  };
}

interface FrameLike {
  updateBeforeNode(node: unknown): void;
}

/**
 * Makes `node` update `first` before itself. The node graph does not order
 * two passes that only share a texture. Frames update each node once, so
 * `first` is skipped when the graph reaches it later.
 */
export function runFirst(node: { updateBefore(frame: never): unknown }, first: unknown): void {
  const update = node.updateBefore.bind(node) as (frame: FrameLike) => unknown;
  node.updateBefore = ((frame: FrameLike) => {
    frame.updateBeforeNode(first);
    return update(frame);
  }) as typeof node.updateBefore;
}
