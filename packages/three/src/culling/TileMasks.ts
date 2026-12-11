import { Matrix4, StorageInstancedBufferAttribute, Vector2, type Camera, type Renderer } from 'three/webgpu';
import { Break, Fn, If, Loop, clamp, dot, float, instanceIndex, int, length, max, min, select, sqrt, storage, uint, uniform, vec3, vec4 } from 'three/tsl';
import type { TslNode } from '../lighting/tsl.js';
import { UNBOUNDED_RADIUS, projectionTerms, sphereTouchesRect } from './bounds.js';

/**
 * One bit per light for every screen tile, set by a compute pass when the
 * light reaches the tile: bit `k % 32` of word `k / 32` for light `k`,
 * `words` words per tile, tiles in row order. A light reaches a tile when
 * its bounding sphere does and, for a spot light, its cone does too.
 */
export class TileMasks {
  /** Words per tile: room for `capacity` lights. */
  readonly words: number;
  /** The masks, replaced when the grid outgrows them. */
  data: StorageInstancedBufferAttribute | null = null;
  /** Tiles per row of the current grid. */
  tilesX = 1;

  /** Rows of tiles of the current grid. */
  get tilesY(): number {
    return this.tiles / this.tilesX;
  }

  private readonly tileSize: number;
  private readonly spheres: StorageInstancedBufferAttribute;
  private readonly lights: StorageInstancedBufferAttribute;
  private pass: TslNode = null;
  private tiles = 0;
  private room = 0;

  // The compute pass uploads every uniform on each dispatch. In the shared
  // render group they could keep the previous frame's values.
  private readonly count = uniform(0, 'int');
  private readonly wordsInUse = uniform(1, 'int');
  private readonly gridX = uniform(1, 'int');
  private readonly viewport = uniform(new Vector2(1, 1));
  private readonly viewMatrix = uniform(new Matrix4());
  private readonly projectionMatrix = uniform(new Matrix4());

  /**
   * `spheres` holds the world bounding sphere `[x, y, z, radius]` of each
   * light, `lights` the lights packed in camera space (see `packLights`).
   * With `visible`, one u32 the GPU writes, only that many of the lights
   * are tested: those past it are out of view.
   */
  constructor(
    capacity: number,
    tileSize: number,
    spheres: StorageInstancedBufferAttribute,
    lights: StorageInstancedBufferAttribute,
    private readonly visible: StorageInstancedBufferAttribute | null = null,
  ) {
    this.words = Math.ceil(Math.max(capacity, 1) / 32);
    this.tileSize = tileSize;
    this.spheres = spheres;
    this.lights = lights;
  }

  /** Matches the grid to a framebuffer of this size. Returns true when the size changed. */
  fit(width: number, height: number): boolean {
    if (width === this.viewport.value.x && height === this.viewport.value.y && this.data) return false;
    this.viewport.value.set(width, height);
    this.tilesX = Math.ceil(width / this.tileSize);
    this.tiles = this.tilesX * Math.ceil(height / this.tileSize);
    this.gridX.value = this.tilesX;
    if (this.tiles > this.room) this.allocate(Math.ceil(this.tiles * 1.25));
    return true;
  }

  /** Whether the masks were last filled for this view. */
  holds(camera: Camera): boolean {
    return this.viewMatrix.value.equals(camera.matrixWorldInverse) && this.projectionMatrix.value.equals(camera.projectionMatrix);
  }

  /** Fills the masks for the first `count` lights as `camera` sees them. */
  update(renderer: Renderer, camera: Camera, count: number): void {
    const words = Math.max(1, Math.ceil(count / 32));
    this.count.value = count;
    this.wordsInUse.value = words;
    this.viewMatrix.value.copy(camera.matrixWorldInverse);
    this.projectionMatrix.value.copy(camera.projectionMatrix);
    this.pass.count = this.tiles * words;
    renderer.compute(this.pass);
  }

  dispose(): void {
    this.pass?.dispose();
  }

  private allocate(tiles: number): void {
    this.pass?.dispose();
    this.room = tiles;
    this.data = new StorageInstancedBufferAttribute(new Uint32Array(tiles * this.words), 1);

    const masks: TslNode = storage(this.data, 'uint', this.data.count);
    const spheres: TslNode = storage(this.spheres, 'vec4', this.spheres.count).toReadOnly();
    const lights: TslNode = storage(this.lights, 'vec4', this.lights.count).toReadOnly();
    const { tileSize, words } = this;
    const visible: TslNode = this.visible ? storage(this.visible, 'uint', 1).toReadOnly() : null;
    const viewport: TslNode = this.viewport;
    const view: TslNode = this.viewMatrix;
    const proj: TslNode = this.projectionMatrix;

    // One thread per tile and word in use. Same tests as `sphere_touches_tile`
    // and `cone_touches_tile` in noctil-core.
    this.pass = Fn(() => {
      const index = int(instanceIndex);
      const tile = index.div(this.wordsInUse);
      const word = index.mod(this.wordsInUse);
      const tx = tile.mod(this.gridX);
      const ty = tile.div(this.gridX);

      const x0 = float(tx).mul(tileSize).div(viewport.x).mul(2).sub(1);
      const x1 = float(tx.add(1)).mul(tileSize).div(viewport.x).mul(2).sub(1);
      const y1 = float(1).sub(float(ty).mul(tileSize).div(viewport.y).mul(2));
      const y0 = float(1).sub(float(ty.add(1)).mul(tileSize).div(viewport.y).mul(2));
      const terms = projectionTerms(proj);
      const { p0, p5, p8, p9 } = terms;
      const flat: TslNode = proj.element(3).element(3).notEqual(0);

      const mask: TslNode = uint(0).toVar();
      Loop(32, ({ i }: { i: TslNode }) => {
        const k = word.mul(32).add(i);
        If(k.greaterThanEqual(visible ? (min as TslNode)(this.count, int(visible.element(0))) : this.count), () => {
          Break();
        });
        const sphere: TslNode = spheres.element(k);
        const c = view.mul(vec4(sphere.xyz, 1)).xyz;
        const r = sphere.w;
        // A radius of 0 or less marks a light out of view or of no reach.
        // The tile planes pass through the eye, as with a perspective
        // projection only: under any other, a light in view reaches every
        // tile.
        const touches = r.greaterThan(UNBOUNDED_RADIUS).or(flat.or(sphereTouchesRect(terms, c, r, x0, x1, y0, y1)).and(r.greaterThan(0)));
        const reached: TslNode = touches.toVar();
        // A last float above 0 marks a light with no cone to test: a rect
        // light (its aspect) keeps its normal in the spot slot, and an IES
        // spot light (its profile layer) lights every way.
        const spot: TslNode = lights.element(k.mul(4).add(2));
        const scale: TslNode = length(spot.xyz);
        const cone = scale.greaterThan(0).and(lights.element(k.mul(4).add(3)).w.lessThanEqual(0));
        If(reached.and(cone).and(r.lessThanEqual(UNBOUNDED_RADIUS)).and(flat.not()), () => {
          const light: TslNode = lights.element(k.mul(4));
          // The packed direction points from the target to the light.
          const axis = spot.xyz.div(scale).negate();
          const cos: TslNode = clamp(spot.w.div(scale), 0, 1);
          const sin = sqrt(float(1).sub(cos.mul(cos)));
          const inside = (n: TslNode) => {
            const len = length(n);
            const along: TslNode = dot(n, axis);
            const most = select(along.greaterThanEqual(cos.mul(len)), len, along.mul(cos).add(sqrt(max(len.mul(len).sub(along.mul(along)), 0)).mul(sin)));
            const at: TslNode = dot(n, light.xyz);
            return max(at, at.add(light.w.mul(most))).greaterThanEqual(0);
          };
          reached.assign(
            inside(vec3(0, 0, -1))
              .and(inside(vec3(p0, 0, p8.add(x0))))
              .and(inside(vec3(p0, 0, p8.add(x1)).negate()))
              .and(inside(vec3(0, p5, p9.add(y0))))
              .and(inside(vec3(0, p5, p9.add(y1)).negate())),
          );
        });
        If(reached, () => {
          mask.assign(mask.bitOr(uint(1).shiftLeft(uint(i))));
        });
      });
      masks.element(tile.mul(words).add(word)).assign(mask);
    })().compute(1);
  }
}
