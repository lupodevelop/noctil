import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, PointLight, Scene } from 'three/webgpu';
import { runFirst, scenePasses } from './scenePasses.js';

describe('runFirst', () => {
  it('updates the other node before the node itself, through the frame', () => {
    const calls: string[] = [];
    const first = { name: 'first' };
    const node = { updateBefore: (frame: unknown) => (calls.push(`node:${frame === fakeFrame}`), true) };
    const fakeFrame = { updateBeforeNode: (n: { name: string }) => calls.push(n.name) };
    runFirst(node, first);
    expect(node.updateBefore(fakeFrame)).toBe(true);
    expect(calls).toEqual(['first', 'node:true']);
  });
});

describe('scenePasses', () => {
  const scene = new Scene();
  scene.add(new PointLight());
  const passes = scenePasses(scene, new PerspectiveCamera());

  it('shares the pre-pass depth with the main pass, which keeps it', () => {
    expect(passes.scenePass.renderTarget.depthTexture).toBe(passes.prePass.renderTarget.depthTexture);
    expect(passes.scenePass.autoClearDepth).toBe(false);
    expect(passes.prePass.autoClearDepth).toBe(true);
  });

  it('renders both passes single-sampled, so the depth can be shared and read', () => {
    expect(passes.prePass.options.samples).toBe(0);
    expect(passes.scenePass.options.samples).toBe(0);
  });

  it('gives the pre-pass no lights', () => {
    const node = passes.prePass.lighting.getNode(scene);
    node.setLights([...scene.children]);
    expect(node.getLights()).toHaveLength(0);
  });

  it('scales both passes together', () => {
    passes.setResolutionScale(0.5);
    expect(passes.prePass.getResolutionScale()).toBe(0.5);
    expect(passes.scenePass.getResolutionScale()).toBe(0.5);
  });
});
