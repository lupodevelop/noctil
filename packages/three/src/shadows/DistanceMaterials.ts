import { CustomBlending, DoubleSide, MeshBasicNodeMaterial, MinEquation, OneFactor, Vector3, type Material } from 'three/webgpu';
import { positionWorld, texture, uniform, vec4 } from 'three/tsl';

type Pair = [far: MeshBasicNodeMaterial, nearest: MeshBasicNodeMaterial];

/**
 * The materials shadow casters are drawn with: they write the distance from
 * the light set with `from`, divided by its range, as the atlas stores it.
 */
export class DistanceMaterials {
  private readonly lightPosition = uniform(new Vector3());
  private readonly lightRange = uniform(1);
  private readonly opaque: Pair = [this.create(null, false), this.create(null, true)];
  // Holds a pair per cut-out material ever drawn, until `dispose`. Key by
  // the map's texture if scenes churn materials.
  private readonly cutouts = new Map<Material, Pair>();

  /** The light the next draws measure from. */
  from(position: Vector3, range: number): void {
    this.lightPosition.value.copy(position);
    this.lightRange.value = range;
  }

  /**
   * Distance material matching `source`'s alpha cut-out, if it has one.
   * With `nearest` it is for drawing over a face that already holds
   * distances: the nearer one wins by blending, as there is no depth buffer
   * to test against.
   */
  for(source: Material, nearest: boolean): MeshBasicNodeMaterial {
    const cutout = source.alphaTest > 0 && (source as Material & { map?: unknown }).map;
    if (!cutout) return this.opaque[nearest ? 1 : 0];
    let pair = this.cutouts.get(source);
    if (!pair) {
      pair = [this.create(source, false), this.create(source, true)];
      this.cutouts.set(source, pair);
    }
    return pair[nearest ? 1 : 0];
  }

  dispose(): void {
    for (const pair of [this.opaque, ...this.cutouts.values()]) for (const material of pair) material.dispose();
    this.cutouts.clear();
  }

  private create(source: Material | null, nearest: boolean): MeshBasicNodeMaterial {
    const material = new MeshBasicNodeMaterial({ side: DoubleSide, fog: false });
    const distance = positionWorld.sub(this.lightPosition).length().div(this.lightRange);
    // Three.js multiplies colorNode by instance and batch colours. Write
    // the distance after that step, keeping the material's alpha test.
    material.outputNode = vec4(distance, 0, 0, 1);
    const map = (source as (Material & { map?: Parameters<typeof texture>[0] }) | null)?.map;
    if (source && map) {
      material.opacityNode = texture(map).a;
      material.alphaTest = source.alphaTest;
    }
    if (nearest) {
      material.blending = CustomBlending;
      material.blendEquation = MinEquation;
      material.blendSrc = OneFactor;
      material.blendDst = OneFactor;
      material.depthTest = false;
      material.depthWrite = false;
    }
    material.name = 'noctil-omni-distance';
    return material;
  }
}
