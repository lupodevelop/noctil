import { wgslFn } from 'three/tsl';
import type { NodeBuilder } from 'three/webgpu';
import type { TslNode } from './tsl.js';

// WGSL rejects subgroup operations whose control flow it cannot prove
// uniform, and three.js emits no `diagnostic(off, subgroup_uniformity)`.
// The attribute on an inner block turns the check off at these call sites
// only, and the severity travels with the requirement, so callers are not
// checked either. Callers must still reach these calls with every active
// invocation of the subgroup, as the scalarized walk in `forEachLightAt` does.
const subgroupOrU32 = wgslFn(`
fn noctilSubgroupOr(value: u32) -> u32 {
  @diagnostic(off, subgroup_uniformity) {
    return subgroupOr(value);
  }
}`);

const subgroupMinU32 = wgslFn(`
fn noctilSubgroupMin(value: u32) -> u32 {
  @diagnostic(off, subgroup_uniformity) {
    return subgroupMin(value);
  }
}`);

const subgroupMaxU32 = wgslFn(`
fn noctilSubgroupMax(value: u32) -> u32 {
  @diagnostic(off, subgroup_uniformity) {
    return subgroupMax(value);
  }
}`);

/** Whether the fragment shader can use subgroup operations. Enables them if so. */
export function enableFragmentSubgroups(builder: NodeBuilder): boolean {
  const b = builder as unknown as {
    renderer: { hasFeature(name: string): boolean; backend: { isWebGPUBackend?: boolean } };
    enableDirective?(name: string, stage: string): void;
  };
  if (b.renderer.backend.isWebGPUBackend !== true || !b.renderer.hasFeature('subgroups') || !b.enableDirective) return false;
  b.enableDirective('subgroups', 'fragment');
  return true;
}

export const subgroupOr = (value: TslNode): TslNode => (subgroupOrU32 as TslNode)({ value });
export const subgroupMin = (value: TslNode): TslNode => (subgroupMinU32 as TslNode)({ value });
export const subgroupMax = (value: TslNode): TslNode => (subgroupMaxU32 as TslNode)({ value });
