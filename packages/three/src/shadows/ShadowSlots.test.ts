import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadWasmSync } from '../wasm.js';
import { ShadowSlots } from './ShadowSlots.js';

beforeAll(() => {
  loadWasmSync(readFileSync(new URL('../../wasm/noctil_wasm_bg.wasm', import.meta.url)));
});

describe('ShadowSlots', () => {
  it('refuses sizes that are not powers of two, or a slot larger than the atlas', () => {
    expect(() => new ShadowSlots(3000, 64)).toThrow(/power of two/);
    expect(() => new ShadowSlots(1024, 48)).toThrow(/power of two/);
    expect(() => new ShadowSlots(256, 512)).toThrow(/larger/);
    expect(new ShadowSlots(1024, 64).update([{ id: 1, size: 64, priority: 1 }])).toHaveLength(1);
  });

  it('gives one slot per request, in request order', () => {
    const atlas = new ShadowSlots(1024, 64);
    const slots = atlas.update([
      { id: 4, size: 256, priority: 1 },
      { id: 9, size: 512, priority: 2 },
    ]);
    expect(slots.map((s) => [s.id, s.size, s.fresh])).toEqual([
      [4, 256, true],
      [9, 512, true],
    ]);
    const [a, b] = slots;
    const apart = a!.x + a!.size <= b!.x || b!.x + b!.size <= a!.x || a!.y + a!.size <= b!.y || b!.y + b!.size <= a!.y;
    expect(apart).toBe(true);
  });

  it('places each slot where the atlas holds it', () => {
    const atlas = new ShadowSlots(512, 256);
    const slots = atlas.update([1, 2, 3, 4].map((id) => ({ id, size: 256, priority: 1 })));
    const corners = slots.map((s) => `${s.x},${s.y}`).sort();
    expect(corners).toEqual(['0,0', '0,256', '256,0', '256,256']);
  });

  it('carries the priority across as a float', () => {
    const atlas = new ShadowSlots(512, 256);
    // Five lights, room for four at the smallest size: the lowest priority
    // goes without. Rounded to integers the priorities would tie, and the
    // tie would drop the last id instead.
    const slots = atlas.update(
      [1, 2, 3, 4, 5].map((id) => ({
        id,
        size: 512,
        priority: id === 1 ? 0.25 : 0.5,
      })),
    );
    expect(slots.map((s) => s.size)).toEqual([0, 256, 256, 256, 256]);
  });

  it('reports a kept slot as not fresh', () => {
    const atlas = new ShadowSlots(1024, 64);
    const first = atlas.update([{ id: 1, size: 128, priority: 1 }])[0]!;
    const again = atlas.update([{ id: 1, size: 128, priority: 1 }])[0]!;
    expect({ ...again, fresh: true }).toEqual(first);
    expect(again.fresh).toBe(false);
  });

  it('tells whether a light still holds its slot', () => {
    const atlas = new ShadowSlots(512, 512);
    atlas.update([{ id: 1, size: 512, priority: 1 }]);
    expect(atlas.holds(1)).toBe(true);
    atlas.update([{ id: 2, size: 512, priority: 1 }]);
    expect([atlas.holds(1), atlas.holds(2)]).toEqual([false, true]);
  });

  it('cannot be used after dispose', () => {
    const atlas = new ShadowSlots(256, 64);
    atlas.dispose();
    expect(() => atlas.update([])).toThrow();
  });
});
