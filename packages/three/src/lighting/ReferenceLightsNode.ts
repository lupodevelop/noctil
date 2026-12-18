import { countUnbounded } from './LightUsage.js';
import type { NodeBuilder, NodeFrame, Renderer } from 'three/webgpu';
import { Fn, Loop, int, renderGroup, uniform } from 'three/tsl';
import type { LightField } from './LightField.js';
import { FLOATS_PER_LIGHT, limitReach, packLights } from './pack.js';
import { PackedLightsNode } from './PackedLightsNode.js';
import { shadePackedLight, stackDirectLight } from './shade.js';
import { TexelArray } from './texels.js';

/**
 * Shades every handled light at every fragment, with no culling.
 *
 * The culled paths are compared against it, so it trades speed for having
 * no approximation. Lights that cast shadows stay with the default Three.js
 * lighting. The lights are read from a texture, which WebGL 2 has in
 * fragment shaders too.
 */
export class ReferenceLightsNode extends PackedLightsNode {
  private readonly data: TexelArray;
  protected override readonly runsOnWebGL = true;
  private readonly count = uniform(0, 'int').setGroup(renderGroup);

  /** `fields` gives the lights kept in typed arrays, shaded after the light objects. `cutoff` is as in `limitReach`. */
  constructor(
    capacity: number,
    private readonly fields: () => readonly LightField[] = () => [],
    private readonly cutoff = 0,
    private readonly edgeFade = false,
  ) {
    super(capacity);
    this.data = new TexelArray(Math.max(capacity, 1) * (FLOATS_PER_LIGHT / 4));
  }

  override dispose(): void {
    this.data.texture.dispose();
    super.dispose();
  }

  override updateBefore(frame: NodeFrame): undefined {
    if (this.fallback) return undefined;
    this.watchShapes();
    const { data } = this.data;
    packLights(this.handled, data, this.layerOf);
    let count = this.handled.length;
    const fields = this.fields();
    for (const field of fields) {
      const n = Math.min(field.count, this.capacity - count);
      data.set(field.data.subarray(0, n * FLOATS_PER_LIGHT), count * FLOATS_PER_LIGHT);
      count += n;
    }
    limitReach(data, count, this.cutoff, this.edgeFade);
    this.data.upload(frame.renderer as Renderer);
    this.count.value = count;
    if (this.diagnostics?.enabled) {
      this.recordUsage('reference', fields, countUnbounded(data, count), count, count);
    }
    return undefined;
  }

  override setupLights(builder: NodeBuilder, lightNodes: Parameters<PackedLightsNode['setupLights']>[1]): void {
    if (this.fallback) return super.setupLights(builder, lightNodes);
    stackDirectLight(builder);
    super.setupLights(builder, lightNodes);

    const lights = this.data.node();
    Fn(() => {
      Loop({ start: int(0), end: this.count, type: 'int', condition: '<' }, ({ i }) => {
        shadePackedLight(builder, this, lights, i, false, undefined, this.lightShapes(), this.profilesNode, this.edgeFade);
      });
    }, 'void')();
  }
}
