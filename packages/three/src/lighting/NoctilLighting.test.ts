import { expect, it, vi } from 'vitest';
import { AmbientLight, PointLight, RectAreaLight, Scene, SpotLight } from 'three/webgpu';
import { NoctilLighting } from './NoctilLighting.js';

it('takes the built-in local lights and leaves custom light nodes to Three.js', () => {
  const lighting = new NoctilLighting({ mode: 'reference' });
  const node = lighting.getNode(new Scene());
  const ambient = new AmbientLight();
  const custom = new PointLight();
  Object.defineProperty(custom, '_lightNode', { value: class CustomNode {} });
  node.setLights([new PointLight(), new SpotLight(), new RectAreaLight(), ambient, custom]);
  expect(node.getBuiltinLights()).toEqual([ambient, custom]);
  lighting.dispose();
});

it('disposes each scene node once and creates a fresh one on reuse', () => {
  const lighting = new NoctilLighting({ mode: 'reference' });
  const scene = new Scene();
  const first = lighting.getNode(scene);
  const dispose = vi.spyOn(first, 'dispose');
  const other = vi.spyOn(lighting.getNode(new Scene()), 'dispose');
  lighting.dispose();
  lighting.dispose();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(other).toHaveBeenCalledTimes(1);
  expect(lighting.getNode(scene)).not.toBe(first);
  lighting.dispose();
});
