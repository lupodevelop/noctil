import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import {
  BoxGeometry,
  DataTexture,
  IESSpotLight,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  PointLight,
  Scene,
  SphereGeometry,
  SpotLight,
  Vector3,
  type Object3D,
  type WebGPURenderer,
} from 'three/webgpu';
import { makeRenderer } from '../test/render.js';
import { loadWasm } from '../wasm.js';
import { SHADOW_LAYER } from './shadowLayer.js';
import { OmniShadows } from './OmniShadows.js';

beforeAll(() => loadWasm());

/** Where the cube faces `shadows` renders in one update are seen from. */
function rendersFrom(renderer: WebGPURenderer, shadows: OmniShadows, scene: Scene, camera: PerspectiveCamera, lights: PointLight[]): Vector3[] {
  const eyes: Vector3[] = [];
  const render = renderer.render.bind(renderer);
  renderer.render = (scene, camera) => {
    eyes.push(new Vector3().setFromMatrixPosition(camera.matrixWorld));
    return render(scene, camera);
  };
  try {
    shadows.update(renderer, scene, camera, lights);
  } finally {
    renderer.render = render;
  }
  return eyes;
}

const facesRendered = (...args: Parameters<typeof rendersFrom>) => rendersFrom(...args).length;

/** Meshes `shadows` draws in one update, in order, each listed once a face. */
function drawn(renderer: WebGPURenderer, shadows: OmniShadows, scene: Scene, camera: PerspectiveCamera, lights: PointLight[]): Object3D[] {
  const objects: Object3D[] = [];
  const renderObject = renderer.renderObject.bind(renderer);
  renderer.renderObject = (object, ...rest) => {
    objects.push(object);
    return renderObject(object, ...rest);
  };
  try {
    shadows.update(renderer, scene, camera, lights);
  } finally {
    renderer.renderObject = renderObject;
  }
  return objects;
}

function setup(atlasSize = 1024, facesPerFrame = 12, minSlot = atlasSize / 2, movingFacesPerFrame = 48) {
  const scene = new Scene();
  const ball = new Mesh(new SphereGeometry(0.5), new MeshStandardMaterial());
  ball.castShadow = true;
  scene.add(ball);
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.updateMatrixWorld();
  const light = (x: number) => {
    // Range 20 seen from 10 m: the light asks for the whole atlas.
    const l = new PointLight(0xffffff, 10, 20);
    l.position.set(x, 2, 0);
    l.castShadow = true;
    scene.add(l);
    scene.updateMatrixWorld();
    return l;
  };
  scene.updateMatrixWorld();
  const shadows = new OmniShadows({ atlasSize, minSlot, maxSlot: atlasSize, facesPerFrame, movingFacesPerFrame, sourceRadius: 0, softFrom: 1, temporal: false });
  return { scene, camera, light, shadows, ball };
}

describe('shadow cache', () => {
  it('skips an offscreen beam both before and after it gets a shadow slot', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, shadows } = setup(256);
    onTestFinished(() => {
      shadows.dispose();
      renderer.dispose();
    });
    const spot = new SpotLight(0xffffff, 10, 20, 0.05);
    spot.castShadow = true;
    spot.position.set(8, 0, 0);
    scene.add(spot, spot.target);
    const aim = (x: number, y: number) => {
      spot.target.position.set(x, y, 0);
      scene.updateMatrixWorld();
      shadows.update(renderer, scene, camera, [spot]);
      return shadows.usage();
    };
    // The range sphere overlaps the view throughout.
    expect(aim(8, 1)).toMatchObject({ shadows: 0, used: 0, faces: 0 });
    expect(aim(0, 0)).toMatchObject({ shadows: 1, faces: 1 });
    expect(aim(8, 1)).toMatchObject({ shadows: 0, faces: 0 });
    expect(aim(0, 0)).toMatchObject({ shadows: 1, faces: 1 });
    expect(aim(0, 0).faces).toBe(0);
  });

  it('keeps grazing beams and the full reach of IES profiles in an orthographic view', async () => {
    const renderer = await makeRenderer();
    const { scene, shadows } = setup(256);
    const camera = new OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
    const spot = new IESSpotLight(0xffffff, 10, 10, Math.asin(0.1));
    spot.castShadow = true;
    spot.position.set(6, 0, -1);
    spot.target.position.set(6, 0, -2);
    scene.add(spot, spot.target);
    scene.updateMatrixWorld();
    onTestFinished(() => {
      spot.iesMap?.dispose();
      shadows.dispose();
      renderer.dispose();
    });
    // The axis misses the view. The rim just touches x = 5 at full range.
    const update = () => shadows.update(renderer, scene, camera, [spot]);
    expect(update().has(spot)).toBe(true);
    spot.angle = 0.05;
    update();
    expect(shadows.usage().shadows).toBe(0);
    spot.iesMap = new DataTexture();
    update();
    expect(shadows.usage()).toMatchObject({ shadows: 1, faces: 6 });
  });

  it('keeps the shadow of a light that leaves the scene and comes back', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows } = setup();
    const a = light(0);
    expect(facesRendered(renderer, shadows, scene, camera, [a])).toBe(6);
    expect(facesRendered(renderer, shadows, scene, camera, [])).toBe(0);
    expect(facesRendered(renderer, shadows, scene, camera, [a])).toBe(0);
    expect(shadows.update(renderer, scene, camera, [a]).has(a)).toBe(true);
  });

  it('forgets lights that leave the scene before they ever had a slot', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows } = setup();
    // Behind the camera: out of view, so never given a slot.
    const behind = Array.from({ length: 10 }, (_, i) => {
      const l = light(i);
      l.position.z = 40;
      l.updateMatrixWorld();
      return l;
    });
    shadows.update(renderer, scene, camera, behind);
    shadows.update(renderer, scene, camera, []);
    expect((shadows as unknown as { states: Map<unknown, unknown> }).states.size).toBe(0);
  });

  it('stops asking for the slot of a light switched off, and keeps its shadow', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows } = setup();
    const a = light(0);
    facesRendered(renderer, shadows, scene, camera, [a]);
    a.intensity = 0;
    for (let frames = 0; shadows.usage().shadows > 0; frames++) {
      expect(facesRendered(renderer, shadows, scene, camera, [a])).toBe(0);
      expect(frames).toBeLessThan(600);
    }
    a.intensity = 10;
    expect(facesRendered(renderer, shadows, scene, camera, [a])).toBe(0);
    expect(shadows.usage().shadows).toBe(1);
  });

  it('drops a cached shadow whose slot another light took', async () => {
    const renderer = await makeRenderer();
    // Room for one slot of the size each light asks for, and two faces a frame.
    const { scene, camera, light, shadows } = setup(512, 2);
    const a = light(-30);
    const b = light(30);
    const look = (x: number) => {
      camera.position.set(x, 2, 10);
      camera.updateMatrixWorld();
    };
    look(-30);
    expect(facesRendered(renderer, shadows, scene, camera, [a, b])).toBe(2);
    // `a` is left half drawn. `b` takes its space and must be the only one drawn.
    look(30);
    for (let frame = 0; frame < 3; frame++) {
      const eyes = rendersFrom(renderer, shadows, scene, camera, [a, b]);
      expect(eyes.length).toBe(2);
      for (const eye of eyes) expect(eye.x).toBe(30);
    }
    expect(facesRendered(renderer, shadows, scene, camera, [a, b])).toBe(0);
    expect(shadows.update(renderer, scene, camera, [a, b]).has(a)).toBe(false);
    // Back, `a` draws its shadow again.
    look(-30);
    let faces = 0;
    for (let frame = 0; frame < 3; frame++) faces += facesRendered(renderer, shadows, scene, camera, [a, b]);
    expect(faces).toBe(6);
  });

  it('keeps the slot of a flickering light even when another light wants it', async () => {
    const renderer = await makeRenderer();
    // One slot in the atlas.
    const { scene, camera, light, shadows } = setup(512, 12, 512);
    const a = light(-1);
    const b = light(1);
    facesRendered(renderer, shadows, scene, camera, [a]);
    for (let frame = 0; frame < 10; frame++) {
      a.intensity = frame % 2 ? 10 : 0;
      expect(facesRendered(renderer, shadows, scene, camera, [a, b])).toBe(0);
    }
    // Switched off for good, it gives the slot up.
    a.intensity = 0;
    let frames = 0;
    while (facesRendered(renderer, shadows, scene, camera, [a, b]) === 0) expect(++frames).toBeLessThan(600);
    expect(frames).toBeGreaterThan(10);
  });

  it('draws a moving caster alone, not the still ones around it', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows, ball } = setup();
    // The ball and a still box sit under the light, inside its -y face.
    const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    box.castShadow = true;
    box.position.set(1, 0, 0);
    scene.add(box);
    const a = light(0);
    const geometries = () => drawn(renderer, shadows, scene, camera, [a]).map((o) => (o as Mesh).geometry);
    expect(geometries()).toContain(box.geometry);
    for (let frame = 1; frame <= 5; frame++) {
      ball.position.x = -0.1 * frame;
      scene.updateMatrixWorld();
      const drawnNow = geometries();
      expect(drawnNow).toContain(ball.geometry);
      // The first move takes the ball out of the cached shadow, once.
      if (frame > 1) expect(drawnNow).toEqual([ball.geometry]);
    }
    // Out of the light's range it costs nothing.
    ball.position.set(0, 0, 30);
    scene.updateMatrixWorld();
    drawn(renderer, shadows, scene, camera, [a]);
    ball.position.set(0, 0, 31);
    scene.updateMatrixWorld();
    expect(drawn(renderer, shadows, scene, camera, [a])).toEqual([]);
  });

  it('puts a caster back in the cache once it stops', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows, ball } = setup();
    const a = light(0);
    drawn(renderer, shadows, scene, camera, [a]);
    ball.position.x = 0.1;
    scene.updateMatrixWorld();
    drawn(renderer, shadows, scene, camera, [a]);
    // Still, it is not drawn again until it settles back into the cache.
    let frames = 0;
    while (drawn(renderer, shadows, scene, camera, [a]).length === 0) expect(++frames).toBeLessThan(600);
    expect(frames).toBeGreaterThan(1);
    expect(drawn(renderer, shadows, scene, camera, [a])).toEqual([]);
  });

  it('keeps the shadows of moving lights while it redraws them in turn', async () => {
    const renderer = await makeRenderer();
    // Two faces a frame: one light's six faces are already over budget.
    const { scene, camera, light, shadows } = setup(1024, 2, 256);
    const lights = [light(-1), light(1)];
    for (let frame = 0; frame < 6; frame++) shadows.update(renderer, scene, camera, lights);
    const redrawn = new Set<number>();
    for (let frame = 1; frame <= 6; frame++) {
      for (const l of lights) l.position.y = 2 + 0.01 * frame;
      scene.updateMatrixWorld();
      const eyes = rendersFrom(renderer, shadows, scene, camera, lights);
      // One whole light at most a frame, its six faces from one place.
      expect(eyes.length === 0 || eyes.length === 6).toBe(true);
      for (const eye of eyes) redrawn.add(eye.x);
      const ready = shadows.update(renderer, scene, camera, lights, false);
      for (const l of lights) expect(ready.has(l)).toBe(true);
    }
    expect([...redrawn].sort()).toEqual([-1, 1]);
  });

  it('redraws a light asked to update every frame', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows } = setup();
    const a = light(0);
    a.userData.shadowUpdate = 'always';
    for (let frame = 0; frame < 3; frame++) expect(facesRendered(renderer, shadows, scene, camera, [a])).toBe(6);
  });

  it('redraws where a caster was once it is gone', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows, ball } = setup();
    const a = light(0);
    facesRendered(renderer, shadows, scene, camera, [a]);
    ball.removeFromParent();
    expect(facesRendered(renderer, shadows, scene, camera, [a])).toBe(1);
  });

  it('draws casters that only the shadows see', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows, ball } = setup();
    ball.layers.set(SHADOW_LAYER);
    const a = light(0);
    expect(drawn(renderer, shadows, scene, camera, [a])).toContain(ball);
  });

  it('draws moving casters over the faces of one light after another, within their budget', async () => {
    const renderer = await makeRenderer();
    // Room for four slots, and one face of moving casters a frame.
    const { scene, camera, light, shadows, ball } = setup(1024, 24, 256, 1);
    const lights = [light(-1), light(1), light(-1.5), light(1.5)];
    for (let frame = 0; frame < 4; frame++) shadows.update(renderer, scene, camera, lights);
    const served = new Set<number>();
    for (let frame = 1; frame <= 12; frame++) {
      ball.position.y = -0.01 * frame;
      scene.updateMatrixWorld();
      const eyes = rendersFrom(renderer, shadows, scene, camera, lights);
      // The first move redraws the still casters without the ball, once.
      if (frame === 1) continue;
      expect(eyes.length).toBeLessThanOrEqual(1);
      for (const eye of eyes) served.add(eye.x);
    }
    expect([...served].sort((a, b) => a - b)).toEqual([-1.5, -1, 1, 1.5]);
  });

  it('resamples the shadow of a light whose slot changes size, and renders it again within the budget', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows } = setup(1024, 1, 64);
    const l = light(0);
    for (let i = 0; i < 12; i++) shadows.update(renderer, scene, camera, [l]);
    // A copy: the record is written again by the next update.
    const before = { ...shadows.update(renderer, scene, camera, [l]).get(l)! };
    expect(before.face).toBeGreaterThan(0);
    // Four times farther: the light asks for a slot a quarter the size.
    camera.position.set(0, 0, 40);
    camera.updateMatrixWorld();
    const after = shadows.update(renderer, scene, camera, [l]).get(l);
    expect(shadows.usage().faces).toBe(1);
    expect(after).toBeDefined();
    expect(after!.face).toBeLessThan(before.face);
    let faces = 0;
    for (let i = 0; i < 12; i++) {
      shadows.update(renderer, scene, camera, [l]);
      faces += shadows.usage().faces;
    }
    expect(faces).toBe(5);
  });

  it('renders every face with the same projection, the first of a new renderer too', async () => {
    const renderer = await makeRenderer();
    // A slot a quarter of the atlas: faces narrower than the 1024 the levels of detail are measured at.
    const { scene, camera, light, shadows } = setup(1024, 6, 64);
    const l = light(0);
    const scales: number[] = [];
    const render = renderer.render.bind(renderer);
    renderer.render = (scene, faceCamera) => {
      const out = render(scene, faceCamera);
      scales.push((faceCamera as PerspectiveCamera).projectionMatrix.elements[0]!);
      return out;
    };
    try {
      camera.position.set(0, 0, 40);
      camera.updateMatrixWorld();
      shadows.update(renderer, scene, camera, [l]);
    } finally {
      renderer.render = render;
    }
    expect(scales.length).toBeGreaterThan(1);
    // A 90° square frustum.
    for (const scale of scales) expect(scale).toBeCloseTo(1, 5);
  });

    it('reports what its last update drew', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows, ball } = setup();
    const a = light(0);
    expect(facesRendered(renderer, shadows, scene, camera, [a])).toBe(shadows.usage().faces);
    expect(shadows.usage()).toMatchObject({ overlays: 0, moving: 0 });
    for (let frame = 1; frame <= 3; frame++) {
      ball.position.x = 0.1 * frame;
      scene.updateMatrixWorld();
      const total = facesRendered(renderer, shadows, scene, camera, [a]);
      const { faces, overlays, moving } = shadows.usage();
      expect(faces + overlays).toBe(total);
      expect(overlays).toBeGreaterThan(0);
      expect(moving).toBe(1);
    }
  });

  it('leaves out casters nearer the light than its shadow near distance', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows } = setup();
    // A part of the lamp, just under the light.
    const cup = new Mesh(new SphereGeometry(0.05), new MeshStandardMaterial());
    cup.castShadow = true;
    cup.position.set(0, 1.8, 0);
    scene.add(cup);
    const a = light(0);
    expect(drawn(renderer, shadows, scene, camera, [a])).toContain(cup);
    a.userData.shadowNear = 0.4;
    const after = drawn(renderer, shadows, scene, camera, [a]);
    expect(after.length).toBeGreaterThan(0);
    expect(after).not.toContain(cup);
  });

  it('leaves a moving caster where it was while its shadow moves less than a texel', async () => {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows, ball } = setup();
    const a = light(0);
    const step = (dx: number) => {
      ball.position.x += dx;
      scene.updateMatrixWorld();
      return facesRendered(renderer, shadows, scene, camera, [a]);
    };
    facesRendered(renderer, shadows, scene, camera, [a]);
    for (let frame = 0; frame < 3; frame++) step(0.1);
    for (let frame = 0; frame < 3; frame++) expect(step(1e-5)).toBe(0);
    expect(step(0.2)).toBeGreaterThan(0);
  });
  describe('of a light allowed to drift', () => {
    const drifting = async () => {
      const renderer = await makeRenderer();
      const parts = setup();
      const a = parts.light(0);
      a.userData.shadowDrift = 0.5;
      const move = (x: number) => {
        a.position.x = x;
        parts.scene.updateMatrixWorld();
      };
      const eyes = () => rendersFrom(renderer, parts.shadows, parts.scene, parts.camera, [a]);
      /** Where the shadow in use was rendered from. */
      const from = () => parts.shadows.update(renderer, parts.scene, parts.camera, [a], false).get(a)!.position.x;
      expect(eyes()).toHaveLength(6);
      return { ...parts, a, move, eyes, from };
    };

    it('keeps its place while the light stays within the allowance', async () => {
      const { move, eyes, from } = await drifting();
      for (const x of [0.2, -0.3, 0.45]) {
        move(x);
        expect(eyes()).toHaveLength(0);
        expect(from()).toBe(0);
      }
    });

    it('is rendered again, from the new place, once the light goes past it', async () => {
      const { move, eyes, from } = await drifting();
      move(0.3);
      eyes();
      move(0.6);
      const rendered = eyes();
      expect(rendered).toHaveLength(6);
      for (const eye of rendered) expect(eye.x).toBe(0.6);
      expect(from()).toBe(0.6);
      // The allowance is counted from there on.
      move(0.2);
      expect(eyes()).toHaveLength(0);
      move(0);
      expect(eyes()).toHaveLength(6);
    });

    it('is rendered again when the light changes its reach, however little it moved', async () => {
      const { a, move, eyes } = await drifting();
      move(0.1);
      a.distance = 25;
      expect(eyes().length).toBeGreaterThan(0);
    });

    it('draws moving casters from where the light is', async () => {
      const { ball, scene, move, eyes, from } = await drifting();
      ball.position.x = 0.3;
      scene.updateMatrixWorld();
      eyes();
      move(0.3);
      ball.position.x = 1;
      scene.updateMatrixWorld();
      const rendered = eyes();
      expect(rendered.length).toBeGreaterThan(0);
      for (const eye of rendered) expect(eye.x).toBe(0.3);
      expect(from()).toBe(0);
    });

    it('leaves alone a caster that moves along with the light', async () => {
      const { ball, scene, move, eyes } = await drifting();
      const both = (x: number) => {
        ball.position.x = x;
        move(x);
      };
      both(0.1);
      eyes();
      scene.updateMatrixWorld();
      // Together they keep their places relative to each other.
      for (const x of [0.2, 0.3, 0.4]) {
        both(x);
        expect(eyes()).toHaveLength(0);
      }
      ball.position.x = 0.9;
      scene.updateMatrixWorld();
      expect(eyes().length).toBeGreaterThan(0);
    });

    it('renders the faces a new caster crosses from where the others were rendered', async () => {
      const { scene, move, eyes } = await drifting();
      move(0.3);
      eyes();
      const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
      box.castShadow = true;
      box.position.set(0, -3, 0);
      scene.add(box);
      scene.updateMatrixWorld();
      const rendered = eyes();
      expect(rendered.length).toBeGreaterThan(0);
      expect(rendered.length).toBeLessThan(6);
      for (const eye of rendered) expect(eye.x).toBe(0);
    });
  });
});

describe('moving shadow faces', () => {
  async function pair(budget = 6, sameFace = false) {
    const renderer = await makeRenderer();
    const { scene, camera, light, shadows, ball } = setup(512, 6, 256, budget);
    onTestFinished(async () => {
      shadows.dispose();
      await renderer.dispose();
    });
    const lamp = light(0);
    const box = new Mesh(new BoxGeometry(1, 0.4, 0.3), new MeshStandardMaterial());
    box.castShadow = true;
    scene.add(box);
    box.position.set(4, 2, 0);
    ball.position.set(sameFace ? 6 : -4, 2, 0);
    const step = () => {
      scene.updateMatrixWorld();
      shadows.update(renderer, scene, camera, [lamp]);
      return shadows.usage().overlays;
    };
    step();
    box.position.z = ball.position.z = 0.2;
    step();
    return { scene, box, ball, step };
  }

  it('redraws only the face where a caster moved', async () => {
    const { box, step } = await pair();
    box.position.z += 0.5;
    expect(step()).toBe(1);
    expect(step()).toBe(0);
  });

  it('updates a caster rotating or scaling around a fixed centre', async () => {
    const { box, step } = await pair();
    box.rotation.x = 0.5;
    expect(step()).toBe(1);
    box.scale.y = 2;
    expect(step()).toBe(1);
    expect(step()).toBe(0);
  });

  it('erases a departed caster even if another still covers the face', async () => {
    const { scene, ball, step } = await pair(6, true);
    scene.remove(ball);
    expect(step()).toBe(1);
    expect(step()).toBe(0);
  });

  it('reapplies the moving shadow after a still render overwrites its face', async () => {
    const { scene, step } = await pair();
    const still = new Mesh(new BoxGeometry(0.5, 0.5, 0.5), new MeshStandardMaterial());
    still.position.set(6, 2, 0);
    still.castShadow = true;
    scene.add(still);
    expect(step()).toBe(1);
    expect(step()).toBe(0);
  });

  it('remembers each face at its own draw time under a one-face budget', async () => {
    const { box, step } = await pair(1);
    // +X was drawn first. It moves again while -X waits for its turn.
    box.position.z += 0.5;
    expect(step()).toBe(1);
    expect(step()).toBe(1);
    expect(step()).toBe(0);
  });
});
