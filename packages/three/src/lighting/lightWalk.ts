import { If, Loop, countTrailingZeros, floor, int, positionView, screenCoordinate, uint } from 'three/tsl';
import { depthBin } from '../culling/bounds.js';
import { subgroupMax, subgroupMin, subgroupOr } from './subgroup.js';
import type { TslNode } from './tsl.js';

const ALL_BITS = 0xffffffff;

export interface LightWalk {
  /** `[first, last]` sorted-light index of depth bin `bin`, as uints. First > last when empty. */
  range: (bin: TslNode) => { first: TslNode; last: TslNode };
  /** Per-tile light bitmasks, as `TileMasks` fills them. */
  masks: TslNode;
  /** Mask words per tile. */
  words: number;
  /** Tiles per row. */
  tilesX: TslNode;
  tileSize: number;
  depthBins: number;
  near: TslNode;
  far: TslNode;
  /** Walk the lights in step across each subgroup. Needs `enableFragmentSubgroups`. */
  scalarize: boolean;
}

/**
 * Calls `shade` with the index of every light that may reach the fragment:
 * the lights of its depth bin whose bit is set in its screen tile's mask.
 * To be called while a shader function is being built.
 */
export function forEachLightAtFragment(walk: LightWalk, shade: (index: TslNode) => void): void {
  const tx = int(floor(screenCoordinate.x.div(walk.tileSize)));
  const ty = int(floor(screenCoordinate.y.div(walk.tileSize)));
  forEachLightAt(walk, positionView.z.negate(), tx, ty, shade);
}

/**
 * Calls `shade` with the index of every light that may reach a point at
 * `depth` in front of the camera, in screen tile `(tx, ty)`: the lights of
 * its depth bin whose bit is set in the tile's mask.
 */
export function forEachLightAt({ range, masks, words, tilesX, depthBins, near, far, scalarize }: LightWalk, depth: TslNode, tx: TslNode, ty: TslNode, shade: (index: TslNode) => void): void {
  const bin = depthBin(depth, near, far, depthBins);
  const { first: lo, last: hi } = range(bin);
  const tileBase = ty.mul(tilesX).add(tx).mul(words);
  // An empty bin is [u32::MAX, 0], so its word range is empty too.
  const firstWord = int(lo.shiftRight(uint(5)));
  const lastWord = int(hi.shiftRight(uint(5)));

  /** Tile mask of `word`, restricted to the lights of this pixel's depth bin. */
  const ownMask = (word: TslNode): TslNode => {
    const mask: TslNode = uint(0).toVar();
    If(word.greaterThanEqual(firstWord).and(word.lessThanEqual(lastWord)), () => {
      mask.assign(masks.element(tileBase.add(word)));
      If(word.equal(firstWord), () => {
        mask.assign(mask.bitAnd(uint(ALL_BITS).shiftLeft(lo.bitAnd(uint(31)))));
      });
      If(word.equal(lastWord), () => {
        mask.assign(mask.bitAnd(uint(ALL_BITS).shiftRight(uint(31).sub(hi.bitAnd(uint(31))))));
      });
    });
    return mask;
  };

  if (scalarize) {
    // Neighbouring pixels walk the union of their lights in the same
    // order, so light data loads are shared across the subgroup. Each
    // pixel still shades only its own lights.
    const start = int(subgroupMin(uint(firstWord)));
    const end = int(subgroupMax(uint(lastWord)));
    Loop({ start, end: end.add(1), type: 'int', condition: '<' }, ({ i: word }: { i: TslNode }) => {
      const own = ownMask(word);
      const merged: TslNode = subgroupOr(own).toVar();
      Loop(merged.notEqual(uint(0)), () => {
        const bit: TslNode = countTrailingZeros(merged);
        If(own.shiftRight(bit).bitAnd(uint(1)).notEqual(uint(0)), () => {
          shade(word.mul(32).add(int(bit)));
        });
        merged.assign(merged.bitAnd(merged.sub(uint(1))));
      });
    });
    return;
  }
  Loop({ start: firstWord, end: lastWord.add(1), type: 'int', condition: '<' }, ({ i: word }: { i: TslNode }) => {
    const mask: TslNode = ownMask(word);
    Loop(mask.notEqual(uint(0)), () => {
      const bit = (int as TslNode)(countTrailingZeros(mask));
      shade(word.mul(32).add(bit));
      mask.assign(mask.bitAnd(mask.sub(uint(1))));
    });
  });
}
