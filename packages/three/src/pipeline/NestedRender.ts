import { NoToneMapping, RendererUtils, type Renderer, type Scene } from 'three/webgpu';
import { context } from 'three/tsl';

// @types/three 0.187 omits the state argument these take at runtime.
const stateUtils = RendererUtils as unknown as {
  resetRendererState(renderer: Renderer, state?: object): object;
  restoreRendererState(renderer: Renderer, state: object): void;
  resetRendererAndSceneState(renderer: Renderer, scene: Scene, state?: object): object;
  restoreRendererAndSceneState(renderer: Renderer, scene: Scene, state: object): void;
};

/**
 * Renders made from inside another render of a scene, as shadow faces and
 * probe captures are. `run` calls `draw` with the renderer's state set
 * aside, no tone mapping, a context of its own in place of the enclosing
 * pass's (its ambient occlusion or GI would reach the materials drawn) and
 * the scene's matrices left as the enclosing render updated them, then puts
 * everything back, also when `draw` throws.
 */
export class NestedRender {
  private readonly plain = context();
  private state: object | undefined;

  /** With `bare`, the scene's own state (background, environment, fog, override material) is set aside too. */
  run(renderer: Renderer, scene: Scene, bare: boolean, draw: () => void): void {
    this.state = bare ? stateUtils.resetRendererAndSceneState(renderer, scene, this.state) : stateUtils.resetRendererState(renderer, this.state);
    renderer.toneMapping = NoToneMapping;
    const withContext = renderer as unknown as { contextNode: unknown };
    const previousContext = withContext.contextNode;
    withContext.contextNode = this.plain;
    const autoUpdate = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    try {
      draw();
    } finally {
      scene.matrixWorldAutoUpdate = autoUpdate;
      withContext.contextNode = previousContext;
      if (bare) stateUtils.restoreRendererAndSceneState(renderer, scene, this.state);
      else stateUtils.restoreRendererState(renderer, this.state);
    }
  }
}
