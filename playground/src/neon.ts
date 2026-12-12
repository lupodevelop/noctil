import { inspectFrame } from './inspect.js';
import * as THREE from 'three/webgpu';
import { cos, float, mix, mx_noise_float, positionWorld, reflector, renderOutput, sin, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { NoctilLighting } from '@noctil/three';
import { scenePasses, temporalUpscale } from '@noctil/three/extras';
import { benchOf } from './bench.js';
import { Rain, Sparks, haze, type GlowSource } from './neonFx.js';
import { NeonSound } from './neonSound.js';
import { showHud } from './hud.js';
import { FrameTimes, bindPanel, downloadLink, fitToWindow } from './page.js';
import { hash } from './random.js';

// The SKEG logo as a neon sign on a brick wall, at night. The glass was
// modelled in Forma (`scripts/neon-sign.mjs`). noctil lights sit along it,
// and the tubes switch on, flicker and go out in groups.

type Tsl = any; // @types/three types TSL nodes too narrowly for these graphs

const params = new URLSearchParams(location.search);
/** Seconds of one loop of the sign's life. */
const LOOP = 26;
/** How far into the loop, as an angle: what moves in the shaders follows it. */
const phase = uniform(0);
const recording = params.get('record') === '1';
const panel = bindPanel();
const hud = document.querySelector<HTMLElement>('#hud')!;

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, Number(params.get('dpr') ?? 1.5)));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = Number(params.get('exposure') ?? 1.2);
renderer.lighting = await NoctilLighting.create({
  maxLights: 256,
  // Light from a tube is a line: a small source radius softens its shadows.
  shadows: { facesPerFrame: 24, sourceRadius: 0.02, softFrom: 0.05, temporal: true, maxSlot: 256 },
});
await renderer.init();

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05060a);
scene.fog = new THREE.FogExp2(0x05060a, 0.06);
// A city night: a little cool light from the sky, a little warm from the street.
scene.add(new THREE.HemisphereLight(0x23304a, 0x1a1210, 0.06));
// A sodium street lamp off to the left, grazing the wet ground.
{
  const lamp = new THREE.SpotLight(0xff9a4a, Number(params.get('lamp') ?? 14), 16, 0.75, 0.7, 2);
  lamp.position.set(-5.5, 4.5, 4);
  lamp.target.position.set(0, 0, 3.2);
  lamp.castShadow = true;
  lamp.userData.sourceRadius = 0.1;
  scene.add(lamp, lamp.target);
}

const camera = new THREE.PerspectiveCamera(46, innerWidth / innerHeight, 0.05, 60);
const SIGN = new THREE.Vector3(0, 1.85, 0);
camera.position.set(0.7, 0.4, 4.5);
const controls = new OrbitControls(camera, canvas);
controls.target.set(SIGN.x, 0.7, SIGN.z);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.55;
let touched = false;
controls.addEventListener('start', () => (touched = true));

/** A repeating texture from the demo's assets: colour in sRGB, data maps linear. */
async function tiled(path: string, colour: boolean): Promise<THREE.Texture> {
  const map = await new THREE.TextureLoader().loadAsync(path);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  map.anisotropy = 8;
  return map;
}

/** The red channel of an image, 0 to 1, read by `(u, v)` with wrapping. */
async function heights(path: string): Promise<(u: number, v: number) => number> {
  const bitmap = await createImageBitmap(await (await fetch(path)).blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return (u, v) => {
    const x = Math.floor((((u % 1) + 1) % 1) * width) % width;
    const y = Math.floor((1 - (((v % 1) + 1) % 1)) * height) % height;
    return data[(y * width + x) * 4]! / 255;
  };
}

// Brick wall (Poly Haven brick_4, CC0): its height map raises real geometry,
// so the bricks shade and shadow one another and the mortar sits back.
const WALL = { width: 12, height: 3.8, tile: 1.6, relief: 0.022, cell: 0.014 };
{
  const { width, height, tile, relief, cell } = WALL;
  const geometry = new THREE.PlaneGeometry(width, height, Math.round(width / cell), Math.round(height / cell));
  const repeat = new THREE.Vector2(width / tile, height / tile);
  const lift = await heights('assets/wall/brick_4_disp_2k.jpg');
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < position.count; i++) position.setZ(i, (lift(uv.getX(i) * repeat.x, uv.getY(i) * repeat.y) - 1) * relief);
  geometry.computeVertexNormals();
  const [map, normalMap, roughnessMap, aoMap] = await Promise.all([
    tiled('assets/wall/brick_4_diff_2k.jpg', true),
    tiled('assets/wall/brick_4_nor_gl_2k.jpg', false),
    tiled('assets/wall/brick_4_rough_2k.jpg', false),
    tiled('assets/wall/brick_4_ao_2k.jpg', false),
  ]);
  for (const t of [map, normalMap, roughnessMap, aoMap]) t.repeat.copy(repeat);
  const material = new THREE.MeshStandardNodeMaterial({ map, normalMap, aoMap, normalScale: new THREE.Vector2(0.6, 0.6) });
  // City grime darkens the bricks, and rain splashes leave the lowest courses wet and glossy.
  material.color.setRGB(0.55, 0.5, 0.48);
  const wet = smoothstep(1.2, 0.05, positionWorld.y);
  material.roughnessNode = texture(roughnessMap).r.mul(mix(float(1), float(0.4), wet));
  const wall = new THREE.Mesh(geometry, material);
  wall.position.set(0, height / 2, 0);
  wall.castShadow = true;
  scene.add(wall);
}

// Wet asphalt (Poly Haven asphalt_02, CC0) with puddles that mirror the
// sign, rippled by rain rings.
{
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 10), new THREE.MeshStandardNodeMaterial());
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = 5;
  const [map, normalMap, roughnessMap] = await Promise.all([
    tiled('assets/ground/asphalt_02_diff_2k.jpg', true),
    tiled('assets/ground/asphalt_02_nor_gl_2k.jpg', false),
    tiled('assets/ground/asphalt_02_rough_2k.jpg', false),
  ]);
  for (const t of [map, normalMap, roughnessMap]) t.repeat.set(14 / 3, 10 / 3);
  const at: Tsl = positionWorld.xz;
  const puddle = smoothstep(0.1, 0.22, mx_noise_float(at.mul(0.55)).add(mx_noise_float(at.mul(2.3)).mul(0.3)));
  const material = floor.material as THREE.MeshStandardNodeMaterial;
  material.normalMap = normalMap;
  material.normalScale = new THREE.Vector2(0.8, 0.8);
  // Water darkens the asphalt and fills its grain: flat and glossy in the puddles.
  material.colorNode = texture(map).rgb.mul(mix(float(0.45), float(0.18), puddle));
  material.roughnessNode = mix(texture(roughnessMap).r.mul(0.8), float(0.03), puddle);
  const mirror: Tsl = reflector({ resolutionScale: 0.5 });
  mirror.target.rotateX(-Math.PI / 2);
  scene.add(mirror.target);
  // The rings move the mirror image a little. They round a circle in noise
  // space once a loop, so the ripples loop too.
  const wander: Tsl = vec2(cos(phase), sin(phase)).mul(4);
  const ripple = vec2(mx_noise_float(vec3(at.mul(7).add(wander), 0)), mx_noise_float(vec3(at.mul(7).add(wander).add(13), 0)));
  mirror.uvNode = mirror.uvNode.add(ripple.mul(0.004));
  material.emissiveNode = mirror.rgb.mul(puddle.mul(0.7).add(0.05));
  scene.add(floor);
}

// The sign.
type Point = [number, number, number];
interface Group {
  color: Point;
  /** Every 12 cm along the glass. */
  points: Point[];
  /** The glass as straight runs about 60 cm long. */
  segments: [Point, Point][];
}
const groups: Record<string, Group> = await (await fetch('assets/neon/skeg-neon.json')).json();
const gltf = await new GLTFLoader().loadAsync('assets/neon/skeg-neon.glb');
const glass = new Map<string, THREE.MeshStandardMaterial>();
const GLOW = 9;
/** The lime bars glow and light harder: a coloured gas looks dim beside white. */
const BOOST: Record<string, number> = { e0: 2.2, e1: 2.2, e2: 2.2 };
gltf.scene.traverse((object) => {
  const mesh = object as THREE.Mesh;
  if (!mesh.isMesh) return;
  // Forma writes flat normals, and glass wants smooth ones.
  mesh.geometry.deleteAttribute('normal');
  mesh.geometry = mergeVertices(mesh.geometry, 1e-5);
  mesh.geometry.computeVertexNormals();
  const tube = mesh.name.match(/^(?:tube|dot)_(\w+?)_\d+$/);
  if (!tube) {
    mesh.castShadow = true;
    return;
  }
  // The light is inside the glass: tubes cast no shadow of their own.
  const group = tube[1]!;
  let material = glass.get(group);
  if (!material) {
    const [r, g, b] = groups[group]!.color;
    material = new THREE.MeshStandardMaterial({ color: new THREE.Color(r, g, b).multiplyScalar(0.12), emissive: new THREE.Color(r, g, b), roughness: 0.15 });
    glass.set(group, material);
  }
  mesh.material = material;
});
scene.add(gltf.scene);

// The glass is lit by tube lights, one along each straight run of it (the
// default), or `?lights=points` by point lights every `EVERY` points of the
// model, 12 cm apart. Every pixel pays for every light that reaches it.
const EVERY = Number(params.get('every') ?? 3);
const RANGE = Number(params.get('range') ?? 2.4);
const TUBES = params.get('lights') !== 'points';
/** Light a metre of glass gives. */
const PER_METRE = Number(params.get('intensity') ?? 1);
const lights = new Map<string, { light: THREE.PointLight; intensity: number }[]>();
const _along = new THREE.Vector3();
for (const [name, group] of Object.entries(groups)) {
  const make = (at: THREE.Vector3, intensity: number) => {
    const light = new THREE.PointLight(new THREE.Color(...group.color), 0, RANGE, 2);
    light.position.copy(at);
    light.castShadow = true;
    // Leaves out the standoff the light sits on.
    light.userData.shadowNear = 0.015;
    scene.add(light);
    return { light, intensity };
  };
  const list = TUBES
    ? group.segments.map(([a, b]) => {
        const from = new THREE.Vector3(...a);
        const to = new THREE.Vector3(...b);
        const length = from.distanceTo(to);
        const made = make(from.clone().add(to).multiplyScalar(0.5), PER_METRE * length);
        // A tube light runs along its local x axis.
        made.light.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), _along.subVectors(to, from).normalize());
        made.light.userData.tubeLength = length;
        return made;
      })
    : group.points
        .filter((_, k) => k % EVERY === Math.floor(EVERY / 2) % group.points.length)
        .map((p) => make(new THREE.Vector3(...p), PER_METRE * 0.12 * EVERY));
  lights.set(name, list);
}

// One loop of the sign's life: dark, the groups strike one after another,
// lit with a faulty bar and a tired G, then the power cuts. Everything is
// a function of the time into the loop, so loops are all the same and a
// recording of one plays round without a seam.
const ORDER = ['sail', 'hull', 'shield0', 'shield1', 'shield2', 'dragon', 's', 'k', 'e0', 'e1', 'e2', 'g'];
const STRIKE = (name: string) => 1.6 + ORDER.indexOf(name) * 0.32 + (name.startsWith('e') ? 0.4 : 0) + (name === 'g' ? 0.6 : 0);
const CUT = 21.5;
/** The middle bar of the E fails in fits: one may start every `FIT` seconds. */
const FIT = 1.7;
const failing = (fit: number) => hash(fit + 11) < 0.45;

/** Level of group `name`, 0 to 1, `t` seconds into the loop. */
function level(name: string, t: number): number {
  const seed = ORDER.indexOf(name) * 97;
  const blink = (rate: number, on: number) => (hash(Math.floor(t * rate) + seed) < on ? 1 : 0);
  const strike = STRIKE(name);
  if (t < strike) return 0;
  // Striking: the gas catches in stutters, then the glow warms up.
  if (t < strike + 0.45) return blink(26, 0.45) * 0.8;
  if (t >= CUT) {
    // The power cuts: a last double flash, then dark.
    const d = t - CUT;
    return d < 0.08 || (d > 0.2 && d < 0.27) ? 1 : 0;
  }
  const warm = Math.min(1, 0.55 + (t - strike - 0.45) * 1.5);
  if (name === 'e1' && failing(Math.floor(t / FIT))) return warm * (blink(18, 0.5) * 0.9 + 0.08);
  if (name === 'g' && hash(Math.floor(t / 3.1) + 5) < 0.3 && t % 3.1 > 2.6) return 0.05;
  if (name === 'dragon' && t % 5.3 > 5.05) return 0.15;
  // A neon tube is never quite still.
  return warm * (0.96 + 0.04 * Math.sin(t * 47 + seed));
}

// The air: rain and haze lit by the parts of the sign, sparks off the bad bar.
const glowSources: GlowSource[] = ORDER.map((name) => {
  const points = groups[name]!.points;
  const at = points.reduce((sum, [x, y, z]) => sum.add(new THREE.Vector3(x, y, z)), new THREE.Vector3()).divideScalar(points.length);
  return { at, color: new THREE.Color(...groups[name]!.color).multiplyScalar(BOOST[name] ?? 1), level: uniform(0) };
});
const rain = new Rain(glowSources, Number(params.get('rain') ?? 1400), LOOP);
scene.add(rain.mesh, haze(glowSources));
const bar = groups['e1']!.points;
const sparks = new Sparks(new THREE.Vector3(bar[0]![0], bar[0]![1] - 0.01, bar[0]![2]));
scene.add(sparks.mesh, sparks.light);

const sound = new NeonSound();
let lastT = -1;
const lastLevels = new Map<string, number>();

function updateSign(seconds: number): void {
  const t = seconds % LOOP;
  let lit = 0;
  let unsteady = 0;
  ORDER.forEach((name, k) => {
    const l = level(name, t);
    const material = glass.get(name);
    if (material) {
      material.emissiveIntensity = GLOW * l * (BOOST[name] ?? 1);
      // Unlit, the coated glass shows pale.
      material.color.setRGB(...groups[name]!.color).multiplyScalar(0.12 + 0.2 * (1 - l));
    }
    for (const { light, intensity } of lights.get(name) ?? []) light.intensity = intensity * l * (BOOST[name] ?? 1);
    glowSources[k]!.level.value = l;
    const before = lastLevels.get(name) ?? 0;
    if (before < 0.05 && l > 0.5 && t < CUT) sound.strike();
    unsteady += Math.abs(l - before) / ORDER.length;
    lit += l / ORDER.length;
    lastLevels.set(name, l);
  });
  // A failing fit of the bar starts with a shower of sparks.
  const fit = Math.floor(t / FIT);
  const fitStart = fit * FIT;
  const sparking = failing(fit) && fitStart > STRIKE('e1') + 1 && fitStart < CUT;
  sparks.update(sparking ? t - fitStart : -1, fit);
  if (sparking && lastT < fitStart && t >= fitStart) sound.sparks();
  if (lastT < CUT && t >= CUT) setTimeout(() => sound.cut(), 280);
  sound.set(lit, Math.min(1, unsteady * 4));
  rain.update(t);
  phase.value = (t / LOOP) * Math.PI * 2;
  lastT = t;
}
// Picture: the scene below the output size, rebuilt over frames, with bloom.
const pipeline = new THREE.RenderPipeline(renderer);
const passes = scenePasses(scene, camera);
passes.setResolutionScale(Number(params.get('scale') ?? 0.6));
const upscaler = temporalUpscale(passes.scenePass.getTextureNode('output'), passes.depth, camera);
passes.prePass.contextNode = upscaler.textureContext(passes.prePass.contextNode);
passes.scenePass.contextNode = upscaler.textureContext(passes.scenePass.contextNode);
const color: Tsl = upscaler.getTextureNode();
pipeline.outputNode = renderOutput(color.add(bloom(color, 0.6, 0.35, 0.9)));
pipeline.outputColorTransform = false;

fitToWindow(renderer, camera);

/** The camera drifts slowly in front of the sign until someone takes over. */
function drift(seconds: number): void {
  if (touched) return;
  // Whole periods a loop, so the end of one meets the start of the next.
  const turn = ((seconds % LOOP) / LOOP) * Math.PI * 2;
  const a = Math.sin(turn) * 0.35;
  const distance = 4.6 + Math.sin(turn * 2 + 1) * 0.5;
  camera.position.set(SIGN.x + Math.sin(a) * distance, 0.4 + Math.sin(turn * 3) * 0.08, Math.cos(a) * distance);
  // Low and looking at the foot of the wall: the sign above, its mirror image in the puddles below.
  camera.lookAt(SIGN.x, 0.7, SIGN.z);
}

// `?record=1` records one loop, picture and sound, and offers it for
// download. Browsers play sound only after a click: the loop starts with it.
let recorder: MediaRecorder | null = null;
const chunks: Blob[] = [];
let start = performance.now() + 2000;
const button = document.createElement('button');
button.id = 'sound';
button.type = 'button';
button.textContent = recording ? 'Record a loop with sound' : 'Sound on';
document.body.append(button);
button.addEventListener('click', async () => {
  await sound.start();
  button.remove();
  if (!recording) return;
  const mimeType = ['video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus', 'video/mp4;codecs=avc1.640033,mp4a.40.2'].find((t) => MediaRecorder.isTypeSupported(t))!;
  const stream = new MediaStream([...canvas.captureStream(60).getVideoTracks(), ...sound.stream.getAudioTracks()]);
  recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 24_000_000, audioBitsPerSecond: 192_000 });
  recorder.ondataavailable = (event) => chunks.push(event.data);
  recorder.onstop = () => {
    panel.body.append(downloadLink(chunks, mimeType, 'noctil-neon'));
    panel.setOpen(true);
  };
  start = performance.now();
  recorder.start(1000);
});
if (recording) panel.setOpen(false);

const frameTimes = new FrameTimes(120, 0);
renderer.setAnimationLoop(() => {
  const now = performance.now();
  frameTimes.tick(now);
  // Two seconds for shaders and shadows, then the loop starts dark.
  const seconds = Math.max(0, (now - start) / 1000);
  if (recorder?.state === 'recording' && seconds >= LOOP) recorder.stop();
  updateSign(seconds);
  drift(seconds);
  controls.update();
  pipeline.render();
  inspectFrame?.(renderer);
});

setInterval(() => {
  const p50 = frameTimes.percentile(0.5);
  const usage = (renderer.lighting as NoctilLighting).shadowUsage();
  let lit = 0;
  for (const list of lights.values()) for (const { light } of list) if (light.intensity > 0) lit++;
  const total = [...lights.values()].reduce((n, l) => n + l.length, 0);
  showHud(hud, [
    [['FPS', p50 ? (1000 / p50).toFixed(0) : '…'], ['MS', p50.toFixed(1)]],
    [['LIGHTS', `${lit}/${total}`], ['SHADOWED', String(usage?.shadows ?? 0)], ['ATLAS', `${((usage?.used ?? 0) * 100).toFixed(0)}%`]],
  ]);
}, 250);

if (import.meta.env.DEV) {
  const bench = benchOf(renderer, () => pipeline.render());
  Object.assign(window, { playground: { THREE, renderer, scene, camera, controls, lights, glass, updateSign, bench } });
}
