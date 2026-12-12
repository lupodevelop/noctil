import { inspectFrame } from './inspect.js';
import * as THREE from 'three/webgpu';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { DynamicLighting } from 'three/addons/lighting/DynamicLighting.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';
import { IESLoader } from 'three/addons/loaders/IESLoader.js';
import { cos, float, hash, sin, time, vec3 } from 'three/tsl';
import { LightField, NoctilLighting, ResolutionBudget, readCapabilities, type Capabilities } from '@noctil/three';

import { benchOf } from './bench.js';
import { FrameTimes, bindControls, bindPanel, fill, fitToWindow } from './page.js';
import { mulberry32 } from './random.js';

type Tsl = any; // @types/three types TSL nodes too narrowly for these graphs

const MODES = ['standard', 'dynamic', 'clustered', 'noctil', 'noctil-ref'] as const;
type Mode = (typeof MODES)[number];
const params = new URLSearchParams(location.search);
const mode: Mode = MODES.find((m) => m === params.get('mode')) ?? 'clustered';
const lightCount = Number(params.get('lights') ?? 128);
const maxDpr = Number(params.get('dpr') ?? 2);
// ClusteredLighting keeps a fixed-size light list per cluster and drops the
// rest, which shows up as square tiles when too many lights overlap.
const lightsPerCluster = Number(params.get('cluster') ?? 64);
const tileSize = Number(params.get('tile') ?? 32);
const scalarize = params.get('scalar') === '1';
// `?field=1` keeps the lights in a LightField, without a PointLight each (noctil modes only).
const useField = params.get('field') === '1' && mode.startsWith('noctil');
// `?motion=1` with a field moves the lights on the GPU (needs `binning=gpu`).
const onGpu = useField && params.get('motion') === '1';
// `?range=` is each light's reach and `?area=` the side of the square they
// spread over, to test many small lights and lights out of view.
const range = Number(params.get('range') ?? 7);
const area = Number(params.get('area') ?? 54);
// `?spot=<degrees>` makes every light a spot of that half-angle, hung 3 m up and pointing down.
const spotAngle = params.has('spot') ? (Number(params.get('spot')) * Math.PI) / 180 : 0;
// `?kind=rect` hangs a 1 × 0.5 m rect area light there instead, facing
// down, and `?kind=ies` an IES spot light, with a profile wider than its cone.
const kind = params.get('kind');
if (kind === 'rect') THREE.RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());
const profile =
  kind === 'ies'
    ? new IESLoader().parse(`IESNA:LM-63-2002
TILT=NONE
1 1000 1 5 3 1 2 0 0 0
1 1 100
0 45 90 135 180
0 90 180
1000 800 400 100 0
600 900 700 200 20
200 300 500 300 100`)
    : null;
const hung = spotAngle > 0 || kind === 'rect' || kind === 'ies';
// `?freeze=<seconds>` stops the animation at that instant, so modes can be
// compared on the same image.
const freeze = params.has('freeze') ? Number(params.get('freeze')) : undefined;

bindControls({ mode, lights: String(lightCount), dpr: String(maxDpr), cluster: String(lightsPerCluster) });
bindPanel();

const warnings: string[] = [];
if (!window.isSecureContext) warnings.push('Not a secure context: WebGPU is unavailable. Open the https:// address.');
if (mode === 'standard' && lightCount > 32) warnings.push('Standard lighting with many lights compiles slowly and may stall.');

const random = mulberry32(1);

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
// `?webgl=1` takes the WebGL 2 backend, as a browser without WebGPU would.
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL: params.get('webgl') === '1', trackTimestamp: params.get('gpuTime') === '1' });
renderer.setPixelRatio(Math.min(devicePixelRatio, maxDpr));
renderer.setSize(innerWidth, innerHeight);
if (mode === 'clustered') renderer.lighting = new ClusteredLighting(lightCount, 32, 24, lightsPerCluster);
if (mode === 'dynamic') renderer.lighting = new DynamicLighting({ maxPointLights: lightCount });
// `?binning=gpu` culls and bins the lights in compute passes instead of the Rust core.
const binning = params.get('binning') === 'gpu' ? 'gpu' : 'cpu';
if (mode === 'noctil') {
  // `?cutoff=<illuminance>` ends each light where it falls below that.
  const lighting = await NoctilLighting.create({ maxLights: lightCount, tileSize, scalarize, binning, cutoff: Number(params.get('cutoff') ?? 0) });
  // `?debug=lights` paints each pixel by the lights it walks.
  if (params.get('debug') === 'lights') lighting.debug = 'lights';
  renderer.lighting = lighting;
}
if (mode === 'noctil-ref') renderer.lighting = await NoctilLighting.create({ maxLights: lightCount, mode: 'reference' });
await renderer.init();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 200);
camera.position.set(0, 18, 30);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0, 0);
controls.enableDamping = true;

scene.add(new THREE.HemisphereLight(0x8090ff, 0x101010, 0.15));

const floor = new THREE.Mesh(new THREE.PlaneGeometry(area + 6, area + 6), new THREE.MeshStandardMaterial({ color: 0x808080, roughness: 0.85 }));
floor.rotation.x = -Math.PI / 2;
scene.add(floor);

const pillarMaterial = new THREE.MeshStandardMaterial({ color: 0xb0b0b8, roughness: 0.5, metalness: 0.1 });
const pillarGeometry = new THREE.BoxGeometry(1, 1, 1);
for (let x = -4; x <= 4; x++) {
  for (let z = -4; z <= 4; z++) {
    const height = 1 + random() * 6;
    const pillar = new THREE.Mesh(pillarGeometry, pillarMaterial);
    pillar.scale.set(1.2, height, 1.2);
    pillar.position.set(x * 6, height / 2, z * 6);
    scene.add(pillar);
  }
}

interface Orbit {
  cx: number;
  cz: number;
  radius: number;
  speed: number;
  phase: number;
  y: number;
}
const orbits: Orbit[] = [];
const lights: (THREE.PointLight | THREE.SpotLight | THREE.RectAreaLight)[] = [];
const markers = new THREE.InstancedMesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial(), lightCount);
const color = new THREE.Color();
const field = useField ? new LightField(lightCount) : null;
if (field) (renderer.lighting as NoctilLighting).fields.push(field);
if (field && onGpu) {
  // The orbits of the CPU loop, worked out per light from its index: the
  // lights are set at their centres, and the GPU turns them about them.
  field.motion = (index: Tsl, centre: Tsl) => {
    const seed = float(index);
    const radius = hash(seed).mul(3).add(1);
    const speed = hash(seed.add(0.37)).mul(0.9).add(0.3);
    const angle = hash(seed.add(0.71)).mul(Math.PI * 2).add(time.mul(speed));
    return centre.add(vec3(cos(angle).mul(radius), 0, sin(angle).mul(radius)));
  };
}
for (let i = 0; i < lightCount; i++) {
  color.setHSL(random(), 0.8, 0.55);
  if (field) field.set(i, { position: [0, 0, 0], color, intensity: 6, distance: range });
  else {
    let light: THREE.PointLight | THREE.SpotLight | THREE.RectAreaLight;
    if (kind === 'rect') light = new THREE.RectAreaLight(color, 6, 1, 0.5);
    else if (profile) {
      const ies = new THREE.IESSpotLight(color, 12, range, 0.6, 0.3, 2);
      ies.iesMap = profile;
      light = ies;
    } else light = spotAngle > 0 ? new THREE.SpotLight(color, 12, range, spotAngle, 0.3, 2) : new THREE.PointLight(color, 6, range, 2);
    lights.push(light);
    scene.add(light);
    if (light instanceof THREE.SpotLight) scene.add(light.target);
  }
  markers.setColorAt(i, color);
  orbits.push({
    cx: (random() - 0.5) * area,
    cz: (random() - 0.5) * area,
    radius: 1 + random() * 3,
    speed: 0.3 + random() * 0.9,
    phase: random() * Math.PI * 2,
    y: 0.4 + random() * 2,
  });
  // Moved on the GPU, a light is set once, at the centre of its orbit.
  if (field && onGpu) field.setPosition(i, orbits[i]!.cx, orbits[i]!.y, orbits[i]!.cz);
}
// The markers follow the lights on the CPU only. `?markers=0` hides them in
// every mode: 330 k triangles at 4096 lights, which benchmarks leave out.
markers.visible = !onGpu && params.get('markers') !== '0';
scene.add(markers);

const matrix = new THREE.Matrix4();
function moveLights(seconds: number) {
  if (onGpu) return;
  for (let i = 0; i < lightCount; i++) {
    const o = orbits[i]!;
    const a = o.phase + seconds * o.speed;
    const x = o.cx + Math.cos(a) * o.radius;
    const z = o.cz + Math.sin(a) * o.radius;
    if (field) field.setPosition(i, x, o.y, z);
    else if (hung) {
      const light = lights[i]!;
      light.position.set(x, o.y + 3, z);
      if (light instanceof THREE.SpotLight) light.target.position.set(x, 0, z);
      else light.lookAt(x, 0, z);
    } else lights[i]!.position.set(x, o.y, z);
    markers.setMatrixAt(i, matrix.makeTranslation(x, o.y, z));
  }
  markers.instanceMatrix.needsUpdate = true;
}

fitToWindow(renderer, camera);

const backend = renderer.backend as { isWebGPUBackend?: boolean; device?: GPUDevice };
const device = backend.isWebGPUBackend ? backend.device : undefined;
const capabilities: Capabilities | undefined = device && readCapabilities(device);
if (!device) warnings.push('Running on the WebGL 2 backend: noctil bins on the CPU, without its shadows.');

const warningEl = document.querySelector<HTMLElement>('#warning')!;
warningEl.textContent = warnings.join(' ');
warningEl.hidden = warnings.length === 0;

const info = device?.adapterInfo;
const deviceReport = {
  backend: device ? 'WebGPU' : 'WebGL 2',
  vendor: info?.vendor || '-',
  architecture: info?.architecture || '-',
  description: info?.description || '-',
  ...(capabilities ?? {}),
  pixelRatio: `${renderer.getPixelRatio()} of ${devicePixelRatio}`,
  viewport: `${innerWidth}×${innerHeight}`,
};
fill(document.querySelector('#device')!, deviceReport);

// Percentiles of the last frame times show stutter that an average hides.
// The warm-up counts from page load, as the animation loop's clock does.
const WINDOW = 240;
const frameTimes = new FrameTimes(WINDOW, 2000, 0);
let frameReport: Record<string, string> = {};
const frameEl = document.querySelector<HTMLElement>('#frame')!;

// `?budget=<ms>` lowers the pixel ratio, down to half, while frames run past
// it, then the lighting's quality: a phone may stop the GPU when a frame
// runs too long. 0 renders at a fixed size, as benchmarks do. It needs the
// noctil WebAssembly, so other modes render at a fixed size.
const budgetMs = Number(params.get('budget') ?? 33);
const budget = budgetMs > 0 && mode.startsWith('noctil') ? new ResolutionBudget({ targetMs: budgetMs, minScale: 0.5 }) : null;

renderer.setAnimationLoop((time) => {
  const now = performance.now();
  const frameMs = frameTimes.tick(now);
  // Shader compiles make the first seconds slow whatever the size.
  if (budget && now - frameTimes.start > 3000) {
    const ratio = Math.min(devicePixelRatio, maxDpr) * budget.update(frameMs);
    (renderer.lighting as NoctilLighting).adapt(budget);
    if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio);
  }

  moveLights(freeze ?? time / 1000);
  controls.update();
  renderer.render(scene, camera);
  inspectFrame?.(renderer);

  const count = frameTimes.times.length;
  if (count > 0 && (count % 30 === 0 || count === WINDOW)) {
    const p50 = frameTimes.percentile(0.5);
    frameReport = {
      mode,
      lights: String(lightCount),
      ...(mode === 'clustered' && { 'per cluster': String(lightsPerCluster) }),
      fps: (1000 / p50).toFixed(1),
      'p50 ms': p50.toFixed(2),
      'p95 ms': frameTimes.percentile(0.95).toFixed(2),
      'p99 ms': frameTimes.percentile(0.99).toFixed(2),
    };
    fill(frameEl, frameReport);
  }
});

document.querySelector('#copy')!.addEventListener('click', async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  const report = { date: new Date().toISOString(), userAgent: navigator.userAgent, frame: frameReport, device: deviceReport };
  await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
  button.textContent = 'Copied';
  setTimeout(() => (button.textContent = 'Copy report'), 1500);
});

// Development hook for automated comparisons between modes.
if (import.meta.env.DEV) {
  // Frames as the animation loop draws them: the lights moved, then drawn.
  let clock = 0;
  const bench = benchOf(renderer, () => {
    moveLights((clock += 1 / 60));
    renderer.render(scene, camera);
  });
  Object.assign(window, { playground: { THREE, renderer, scene, camera, mode, bench } });
}
