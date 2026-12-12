import { inspectFrame } from './inspect.js';
import * as THREE from 'three/webgpu';
import {
  renderOutput,
  builtinAOContext,
  color,
  diffuseColor,
  max,
  mix,
  mrt,
  normalView,
  pass,
  positionWorldDirection,
  pow,
  screenUV,
  velocity,
  vec3,
  vec4,
} from 'three/tsl';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { bistroLife, type Emitter } from './bistroLife.js';
import { TOUR_SECONDS, WHITES_OFF, eyeCurve, lookCurve, poseCamera, shotParameter, tourTime } from './bistroTour.js';
import { benchOf } from './bench.js';
import { drawHud, showHud, sparkline, type HudLine } from './hud.js';
import { FrameTimes, bindControls, bindPanel, downloadLink, fitToWindow } from './page.js';
import { NoctilLighting, ResolutionBudget } from '@noctil/three';
import { IrradianceProbes, batchStatic, bundleStatic, freeUploadedGeometry, scenePasses, temporalUpscale, volumetricFog } from '@noctil/three/extras';

// Amazon Lumberyard Bistro (ORCA, CC-BY 4.0) at night, lit only by its own
// light sources: every bulb of the string lights, the street lamps, the
// lanterns and the shop signs become noctil lights.

type Tsl = any; // @types/three types TSL nodes too narrowly for these graphs

const params = new URLSearchParams(location.search);
const MODES = ['noctil', 'noctil-ref', 'clustered', 'none'] as const;
const mode = MODES.find((m) => m === params.get('mode')) ?? 'noctil';
const maxDpr = Number(params.get('dpr') ?? 1.5);
// With `mobile=1` both default to off: on an iPhone 13 they add about 60 MB
// of driver memory to Safari's GPU process, which iOS kills above 300 MB.
const mobile = params.get('mobile') === '1';
const useBloom = (params.get('bloom') ?? (mobile ? '0' : '1')) !== '0';
const useAO = (params.get('ao') ?? (mobile ? '0' : '1')) !== '0';
const shadows = params.get('shadows') !== '0';
const touring = params.get('tour') === '1' || params.get('record') === '1';

bindControls({ mode, dpr: String(maxDpr), bloom: useBloom ? '1' : '0' });
const panel = bindPanel();
const hud = document.querySelector<HTMLElement>('#hud')!;
hud.textContent = 'loading bistro…';

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
// `?gpuTime=1` times the passes on the GPU, for `renderer.resolveTimestampsAsync`.
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, trackTimestamp: params.get('gpuTime') === '1' });
renderer.setPixelRatio(Math.min(devicePixelRatio, maxDpr));
renderer.setSize(innerWidth, innerHeight);
const TONES = { aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping };
renderer.toneMapping = TONES[params.get('tone') as keyof typeof TONES] ?? THREE.NeutralToneMapping;
renderer.toneMappingExposure = Number(params.get('exposure') ?? 0.8);
const MAX_LIGHTS = 2048;
renderer.lighting =
  mode === 'clustered'
    ? new ClusteredLighting(MAX_LIGHTS, 32, 24, 64)
    : await NoctilLighting.create({
        maxLights: MAX_LIGHTS,
        // `auto` builds phones at `low`: a 2048 shadow atlas instead of 4096.
        quality: (['low', 'medium', 'high'] as const).find((q) => q === params.get('quality')) ?? 'auto',
        mode: mode === 'noctil-ref' ? 'reference' : 'tiled',
        tileSize: Number(params.get('tile') ?? 32),
        depthBins: Number(params.get('bins') ?? 1024),
        scalarize: params.get('scalar') === '1',
        binning: params.get('binning') === 'gpu' ? 'gpu' : 'cpu',
        // Each light ends where it falls under this illuminance: fewer lights a pixel.
        cutoff: Number(params.get('cutoff') ?? 0),
        // Soft shadows. Each lamp sets its own emitter size below.
        shadows: {
          // Six faces a frame: one moving lantern renders its shadow again each frame.
          facesPerFrame: Number(params.get('faces') ?? 6),
          sourceRadius: params.get('soft') === '0' ? 0 : 0.05,
          softFrom: Number(params.get('softFrom') ?? 0.3),
          // The sample pattern turns each frame for the temporal upscaler to
          // average. Off without the upscaler (`?upscale=0`, `?zpre=0`) or with `?temporal=0`.
          temporal: params.get('temporal') !== '0' && params.get('zpre') !== '0' && params.get('upscale') !== '0',
        },
      });
await renderer.init();
// Safari can report an unexpected loss as "destroyed", which Three.js
// ignores. Reload the model too, since freeUploadedGeometry drops its CPU data.
const device = (renderer.backend as { device?: GPUDevice }).device;
const lost = document.querySelector<HTMLDialogElement>('#device-lost')!;
const reload = lost.querySelector('button')!;
reload.addEventListener('click', () => location.reload());
// After GPU loss Safari on iPhone can deliver touchend without a click.
reload.addEventListener('touchend', (event) => {
  event.preventDefault();
  location.reload();
});
device?.lost.then(() => {
  renderer.setAnimationLoop(null);
  lost.showModal();
});
const noctil = renderer.lighting instanceof NoctilLighting ? renderer.lighting : null;

const scene = new THREE.Scene();
// Night sky lit from below by the city. The fog takes the horizon colour so
// distant buildings fade into the sky instead of into black.
const HORIZON = 0x2a2633;
scene.backgroundNode = mix(color(HORIZON), color(0x05080f), pow(max(positionWorldDirection.y, 0), 0.5));
scene.fog = new THREE.FogExp2(HORIZON, 0.0022);
scene.add(new THREE.HemisphereLight(0x3a4a70, 0x14100c, 0.6));
const moon = new THREE.DirectionalLight(0xa8bcff, 0.35);
moon.position.set(-40, 80, 30);
scene.add(moon);

/** How the emitters of a material become lights. */
interface Source {
  color: number;
  intensity: number;
  /** One light per bulb of the mesh, instead of one at its centre. */
  perBulb: boolean;
  /** The emitter's size in metres: it sets how soft its shadows get. */
  radius?: number;
  /** Lamp glass, which glows in the light's colour. */
  glass?: boolean;
  /** Intensity whose falloff sets the range, when brighter than its reach. */
  reach?: number;
  /** Casters this near the light, its own lamp's parts, cast no shadow. */
  shadowNear?: number;
}
// The bulbs are bright for their reach, so their colours show on the street
// without each one touching more pixels.
const STRING = { intensity: 8, reach: 4, perBulb: true };
const SOURCES: [RegExp, Source][] = [
  [/StringLights.*Orange/, { color: 0xffa040, ...STRING }],
  [/StringLights.*Red/, { color: 0xff3030, ...STRING }],
  [/StringLights.*White/, { color: 0xfff2dc, ...STRING }],
  [/StringLights.*Pink/, { color: 0xff6fc0, ...STRING }],
  [/StringLights.*Blue/, { color: 0x4f8bff, ...STRING }],
  [/StringLights.*Green/, { color: 0x50ff80, ...STRING }],
  // A frosted globe half a metre wide, on a metal cup just under the light:
  // the baskets hanging beside it cast soft shadows, not dark discs.
  [/Emissive_StreetLight/, { color: 0xffb46a, intensity: 60, perBulb: false, radius: 0.2, glass: true, shadowNear: 0.6 }],
  [/Spotlight_Glass/, { color: 0xffd9a0, intensity: 18, perBulb: false, radius: 0.05, glass: true }],
  [/LanternEmissive/, { color: 0xffa050, intensity: 20, perBulb: false, radius: 0.08, glass: true }],
  [/Shopsign_Book/, { color: 0x7fc4ff, intensity: 14, perBulb: false, radius: 0.3 }],
  [/Shopsign_Pharmacy/, { color: 0x40ff70, intensity: 14, perBulb: false, radius: 0.3 }],
];

const phase = (name: string) => dispatchEvent(new CustomEvent('phase', { detail: name }));
const bistro = await loadBistro();
phase('loaded');
scene.add(bistro);
bistro.updateMatrixWorld(true);
const meshes: THREE.Mesh[] = [];
bistro.traverse((o) => {
  if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  if ((o as THREE.Light).isLight) o.visible = false; // the exported sun: this is a night scene
});
prepareMaterials(meshes);
const { lights, emitters } = addLights(meshes);
phase('prepared');
// Where steam rises, for `?steam`: the manhole covers in the street.
const manholes: THREE.Vector3[] = [];
bistro.traverse((o) => {
  if (/^Manhole/.test(o.name)) manholes.push(o.getWorldPosition(new THREE.Vector3()));
});

const bounds = new THREE.Box3().setFromObject(bistro);
// `?probes=4` adds bounced light from a probe grid spaced 4 m apart, up to
// the roofs. `?probeFaces=` sets the cube faces captured per frame.
const probeSpacing = Number(params.get('probes') ?? 0);
if (probeSpacing > 0 && noctil) {
  const volume = bounds.clone();
  volume.max.y = Math.min(volume.max.y, volume.min.y + 12);
  const extent = volume.getSize(new THREE.Vector3());
  const along = (length: number) => Math.max(2, Math.round(length / probeSpacing) + 1);
  noctil.probes = new IrradianceProbes({
    box: volume,
    counts: [along(extent.x), along(extent.y), along(extent.z)],
    facesPerFrame: Number(params.get('probeFaces') ?? 6),
  });
}
// Swaying lanterns and signs, flickering neon, string lights coming on,
// street lamps going out overhead and the Vespa's headlight. `?life=0`
// keeps the scene still. On the tour the string lights come on later, seen
// from high above the town.
const life = params.get('life') !== '0' ? bistroLife(scene, bistro, emitters, lights, { ignitionAt: touring ? 5 : 1.5 }) : null;
// Meshes are merged in cells of `?cell=` metres, `?batch=0` keeps one draw
// per exported mesh. Shadows draw their casters merged in cells of
// `?shadowCell=` metres, 0 for one draw per batch. Far casters cast from a
// copy merged within cubes of `?shadowLod=` metres, 0 turns it off.
const shadowSimplify = Number(params.get('shadowLod') ?? 0.05);
if (params.get('batch') !== '0')
  batchStatic(bistro, { cellSize: Number(params.get('cell') ?? 20), shadowCellSize: Number(params.get('shadowCell') ?? 8), ...(shadowSimplify > 0 && { shadowSimplify }) });
// The still meshes that cast no shadow of their own are drawn from a WebGPU
// render bundle, recorded once. `?bundle=0` draws them one by one.
const bundled = params.get('bundle') !== '0' ? bundleStatic(bistro) : null;
phase('batched');

// Eye level at the end of the main street, looking down it.
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, bounds.getSize(new THREE.Vector3()).length() * 2);
camera.position.set(30, 2.1, -57.5);
const controls = new OrbitControls(camera, canvas);
controls.target.set(-6.9, 2.9, -6.7);
// `?cam=x,y,z&look=x,y,z` start the view elsewhere.
const point = (key: string) => params.get(key)?.split(',').map(Number) as [number, number, number] | undefined;
const start = point('cam');
const look = point('look');
if (start) camera.position.set(...start);
if (look) controls.target.set(...look);
controls.enableDamping = true;
fitToWindow(renderer, camera);

// `?zpre=0` draws the scene in one pass, without the depth pre-pass.
const passes = params.get('zpre') !== '0' ? scenePasses(scene, camera) : null;
// `?gi=1` adds bounced light, resolved over frames by the upscaler, or by
// TRAA with `?upscale=0` (`?taa=0` keeps SMAA, and shows the raw noise).
const useGI = passes !== null && params.get('gi') === '1';
// The scene renders below the output size and is rebuilt over frames.
// `?upscale=0` renders it at the budget's scale and smooths edges with SMAA.
const useUpscale = passes !== null && params.get('upscale') !== '0';
const useTRAA = useGI && !useUpscale && params.get('taa') !== '0';
const { pipeline, scenePass, setSceneScale } = buildPipeline();

// `?budget=<ms>` sets the frame time the render scale adapts to, 0 turns it
// off. It needs the noctil WebAssembly, so other modes render at full size.
const budgetMs = Number(params.get('budget') ?? 16.6);
const budget = budgetMs > 0 && mode.startsWith('noctil') ? new ResolutionBudget({ targetMs: budgetMs, minScale: 0.5 }) : null;
// `?budget=0&scale=0.6` renders at a fixed share of the output size.
setSceneScale(budget ? 1 : Number(params.get('scale') ?? 1));

/** Loads the model and keeps only its scene, which the batching later replaces. */
async function loadBistro(): Promise<THREE.Group> {
  const draco = new DRACOLoader().setDecoderPath('/assets/draco/');
  // Textures stay compressed on the GPU (KTX2: UASTC normals, ETC1S the rest).
  // `?ktx=0` loads the original WebP textures, decoded to RGBA8, and
  // `?mobile=1` a copy with 512 px ETC1S textures and 40% of the triangles.
  const ktx2 = new KTX2Loader().setTranscoderPath('/assets/basis/').detectSupport(renderer);
  const model = mobile ? 'bistro.mobile.glb' : params.get('ktx') === '0' ? 'bistro.glb' : 'bistro.ktx2.glb';
  // The loader's parser caches the whole file and every mesh as loaded:
  // only the scene leaves this function.
  const gltf = (await new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).loadAsync(`/assets/bistro/${model}`)).scene;
  draco.dispose();
  ktx2.dispose();
  return gltf;
}

/** Fixes what the export gets wrong for rendering, and frees texture data once on the GPU. */
function prepareMaterials(meshes: THREE.Mesh[]): void {
  // Wet paving: the lamps and the coloured bulbs show on the street as
  // reflections, as in a night photo. `?wet=` sets the paving's roughness,
  // 1 for dry stone.
  const wet = Number(params.get('wet') ?? 0.45);
  for (const mesh of meshes) {
    for (const material of [mesh.material].flat() as THREE.MeshStandardMaterial[]) {
      if (/^Pavement_(?!Curb)/.test(material.name)) material.roughness = wet;
    }
  }
  for (const mesh of meshes) {
    // The bounds stored in the file are too small for many meshes, and frustum
    // culling then drops them while they are still on screen.
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
    const material = mesh.material as THREE.MeshStandardMaterial;
    for (const map of [material.map, material.normalMap, material.roughnessMap, material.metalnessMap, material.aoMap, material.emissiveMap])
      releaseOnUpload(map);
    // DirectX normal maps: flip green.
    if (material.normalMap) material.normalScale.y = -Math.abs(material.normalScale.y);
    // The exporter marks every material as blended. Only glass really is.
    // Foliage is cut out by its alpha, and every other surface is opaque (some
    // of their textures carry a zero alpha that would erase whole walls).
    if (material.transparent && !/glass/i.test(material.name)) {
      material.transparent = false;
      material.depthWrite = true; // GLTFLoader turns it off for blended materials
      material.alphaTest = /foliage|leaves|ivy|flower|hedge|grass/i.test(material.name) ? 0.5 : 0;
    }
  }
}

/**
 * The GPU keeps its own copy of each compressed texture: once uploaded, the
 * transcoded levels held in JavaScript are dead weight.
 */
function releaseOnUpload(texture: THREE.Texture | null): void {
  if (!(texture instanceof THREE.CompressedTexture) || texture.onUpdate) return;
  texture.onUpdate = () => {
    for (const level of texture.mipmaps as { data: ArrayBufferView | null }[]) level.data = null;
  };
}

/**
 * Turns every mesh whose material matches a SOURCES pattern into lights: one
 * at the centre of a lamp, sign or lantern, one per bulb of a string. Also
 * sets which meshes cast shadows.
 */
function addLights(meshes: THREE.Mesh[]) {
  // Scales every source, so the street reads as lit, like a night photo.
  const brightness = Number(params.get('brightness') ?? 1.6);
  // A light reaches as far as its inverse-square falloff stays above this
  // illuminance, instead of being cut at a hand-picked distance.
  const cutoff = Number(params.get('cutoff') ?? 0.1);
  const lights: (THREE.PointLight | THREE.SpotLight)[] = [];
  const emitters: Emitter[] = [];
  const p = new THREE.Vector3();
  for (const mesh of meshes) {
    const material = mesh.material as THREE.MeshStandardMaterial;
    const source = SOURCES.find(([pattern]) => pattern.test(material.name))?.[1];
    // Emitters and glass let their own light through. Everything else casts,
    // except the street lamps' bulb holders, inside the glass under the light.
    mesh.castShadow = !source && !material.transparent && !/Streetlight_Support_Bulb/.test(material.name);
    // `mode=none` keeps the emitters but adds no lights: the cost of the scene alone.
    if (!source || mode === 'none') continue;
    if (!source.glass) material.emissiveIntensity = source.perBulb ? 4 : 3;
    else {
      // The lamp glass glows in the colour of its light, bright enough for the
      // tone curve to whiten its core. The file's small reddish emissive map
      // made it look like pink plastic.
      material.emissiveMap = null;
      material.emissive.set(source.color);
      material.emissiveIntensity = 12;
    }

    const made: THREE.PointLight[] = [];
    emitters.push({ mesh, lights: made, perBulb: source.perBulb });
    const add = (at: THREE.Vector3) => {
      const range = Math.sqrt(((source.reach ?? source.intensity) * brightness) / cutoff);
      const light = new THREE.PointLight(source.color, source.intensity * brightness, range, 2);
      // Lamps, lanterns and signs cast shadows, the string bulbs are too small to.
      light.castShadow = shadows && !source.perBulb;
      light.position.copy(at);
      if (source.radius) light.userData.sourceRadius = source.radius;
      if (source.shadowNear) light.userData.shadowNear = source.shadowNear;
      scene.add(light);
      lights.push(light);
      made.push(light);
    };
    if (!source.perBulb) {
      add(new THREE.Box3().setFromObject(mesh).getCenter(p));
      continue;
    }
    // One light per bulb: vertices grouped on a grid finer than the bulb spacing.
    const position = mesh.geometry.getAttribute('position');
    const cells = new Map<string, { sum: THREE.Vector3; n: number }>();
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      const key = `${Math.round(p.x / 0.3)},${Math.round(p.y / 0.3)},${Math.round(p.z / 0.3)}`;
      const cell = cells.get(key) ?? { sum: new THREE.Vector3(), n: 0 };
      cell.sum.add(p);
      cell.n++;
      cells.set(key, cell);
    }
    for (const { sum, n } of cells.values()) add(sum.divideScalar(n));
  }
  return { lights, emitters };
}

/**
 * The post-processing chain: ambient occlusion, optional screen-space GI,
 * temporal upscaling or TRAA or SMAA, and bloom. `setSceneScale` renders the
 * scene at a share of the output size, and the occlusion at half of that.
 */
function buildPipeline() {
  const pipeline = new THREE.RenderPipeline(renderer);
  const scenePass: Tsl = passes?.scenePass ?? pass(scene, camera);
  let occlusion: Tsl = null;
  if (useAO) {
    // The occlusion darkens only the ambient light, never the lamps.
    // Without the pre-pass, depth and normals come from one drawn without
    // lights: lit, it would sample the occlusion it feeds.
    const depthPass: Tsl = passes ? null : scenePasses(scene, camera).prePass;
    const depth = passes?.depth ?? depthPass.getTextureNode('depth');
    const normal = passes?.normal ?? depthPass.getTextureNode();
    occlusion = ao(depth, normal, camera);
    occlusion.radius.value = 1;
    const shade: Tsl = occlusion.getTextureNode().sample(screenUV).r;
    // noctil applies it to the indirect light itself: a pass context with
    // ambient occlusion would make Three.js refresh every object every frame.
    if (noctil && params.get('aoContext') !== '1') noctil.occlusion = shade;
    else scenePass.contextNode = builtinAOContext(shade);
  }
  let sceneColor: Tsl = scenePass.getTextureNode('output');
  // Light the scene's surfaces receive is gathered on screen (SSGI) at half
  // resolution and lit again through each surface's albedo, written by the
  // pre-pass. The upscaler or TRAA then also smooths edges and the
  // soft-shadow noise, in place of SMAA.
  if (useGI && passes) {
    passes.prePass.setMRT(mrt({ output: normalView, velocity, diffuseColor }));
    // Lamp glass and bulbs are hundreds of times brighter than the walls
    // they light: a few rays that hit one leave single bright pixels. The
    // light gathered is capped at `?giClamp=`.
    const giClamp = Number(params.get('giClamp') ?? 2);
    const gathered = vec4(sceneColor.rgb.min(vec3(giClamp)), sceneColor.a);
    const bounce: Tsl = ssgi(gathered, passes.depth, passes.normal, camera);
    bounce.giIntensity.value = Number(params.get('giIntensity') ?? 10);
    bounce.stepCount.value = Number(params.get('giSteps') ?? 8);
    bounce.resolutionScale = Number(params.get('giScale') ?? 0.5);
    const albedo = passes.prePass.getTextureNode('diffuseColor');
    sceneColor = vec4(sceneColor.rgb.add(albedo.rgb.mul(bounce.getGINode().rgb)), sceneColor.a);
  }
  // `?fog=<density>` fills the street with fog that every lamp lights, and
  // `?steam=<density>` lets steam rise from the manholes.
  const fogDensity = Number(params.get('fog') ?? 0);
  const steam = Number(params.get('steam') ?? 0);
  if (fogDensity > 0 || steam > 0) {
    const depth = passes?.depth ?? scenePass.getTextureNode('depth');
    // The city's glow reaches the fog from everywhere, faintly.
    const ambient = new THREE.Color(HORIZON).multiplyScalar(Number(params.get('fogAmbient') ?? 1));
    const fog = volumetricFog(sceneColor, depth, scene, camera, { density: fogDensity, anisotropy: Number(params.get('fogG') ?? 0.4), range: 80, ambient });
    if (steam > 0) for (const position of manholes) fog.plumes.push({ position, radius: 0.35, height: 3, density: steam });
    sceneColor = fog;
  }
  if (useUpscale && passes) {
    const upscaler = temporalUpscale(sceneColor, passes.depth, camera);
    passes.prePass.contextNode = upscaler.textureContext(passes.prePass.contextNode);
    scenePass.contextNode = upscaler.textureContext(scenePass.contextNode);
    sceneColor = upscaler.getTextureNode();
  }
  const lit = useBloom ? sceneColor.add(bloom(sceneColor, 0.25, 0.3, 1.2)) : sceneColor;
  if (useUpscale) pipeline.outputNode = renderOutput(lit);
  else if (useTRAA && passes) pipeline.outputNode = renderOutput(traa(lit, passes.depth, passes.prePass.getTextureNode('velocity'), camera));
  else pipeline.outputNode = passes ? smaa(renderOutput(lit)) : lit;
  if (passes) pipeline.outputColorTransform = false;

  const setSceneScale = (scale: number): void => {
    if (passes) passes.setResolutionScale(scale);
    else scenePass.setResolutionScale(scale);
    if (occlusion) occlusion.resolutionScale = scale / 2;
    // The occlusion texture is made again at the new size, and the bundle
    // would replay draws that sample the old one.
    if (bundled && occlusion) bundled.bundle.needsUpdate = true;
  };
  return { pipeline, scenePass, setSceneScale };
}

// ----------------------------------------------------------------------- HUD

const frameTimes = new FrameTimes();
let hudLines: HudLine[] = [];
// Shadow work summed over the frames since the HUD last changed.
const drawn = { faces: 0, overlays: 0, frames: 0 };

setInterval(() => {
  const p50 = frameTimes.percentile(0.5);
  const { memory, render } = renderer.info;
  const mb = (bytes: number) => `${(bytes / 2 ** 20).toFixed(0)} MB`;
  const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  const usage = noctil ? noctil.shadowUsage() : null;
  const perFrame = (n: number) => (drawn.frames ? (n / drawn.frames).toFixed(1) : '0');
  const lit = lights.filter((l) => l.intensity > 0).length;
  hudLines = [
    [['FPS', p50 ? (1000 / p50).toFixed(0) : '…'], ['MS', p50.toFixed(1)], ['SCALE', budget ? budget.scale.toFixed(2) : '1'], ...(noctil ? [['QUALITY', noctil.quality] as [string, string]] : [])],
    [['', sparkline(frameTimes.times)]],
    [['LIGHTS', `${lit}/${lights.length}`], ['SHADOWED', usage ? String(usage.shadows) : '–'], ['MODE', mode]],
    usage
      ? [['ATLAS', `${(usage.used * 100).toFixed(0)}%`], ['FACES', perFrame(drawn.faces)], ['OVERLAYS', perFrame(drawn.overlays)], ['MOVING', String(usage.moving)]]
      : [['ATLAS', '–']],
    [['DRAWS', String(render.drawCalls)], ['TRIS', `${(render.triangles / 1e6).toFixed(1)}M`]],
    [['GPU', `${mb(memory.texturesSize + memory.attributesSize)}`], ['HEAP', heap ? mb(heap.usedJSHeapSize) : '–']],
  ];
  drawn.faces = drawn.overlays = drawn.frames = 0;
  showHud(hud, hudLines);
}, 250);

// ---------------------------------------------------------------------- tour

// `?tour=1` flies the camera through the scene. `?record=1` also records it,
// with the HUD drawn over the picture, and offers the video for download at
// the end.
let tourStart = 0;
let recorder: MediaRecorder | null = null;
const chunks: Blob[] = [];
const codec = Number(params.get('codec') ?? 0);
/** When the recorder last delivered a second of video. */
let recordedAt = 0;

// A canvas stream leaves the HTML HUD out: frames are copied to a 2D canvas
// with the HUD drawn on top, and that canvas is recorded.
const film = params.get('record') === '1' ? document.createElement('canvas') : null;
const filmContext = film?.getContext('2d') ?? null;

function filmFrame(): void {
  if (!film || !filmContext) return;
  if (film.width !== canvas.width || film.height !== canvas.height) {
    film.width = canvas.width;
    film.height = canvas.height;
  }
  filmContext.drawImage(canvas, 0, 0);
  drawHud(filmContext, hudLines);
}

if (touring) {
  controls.enabled = false;
  panel.setOpen(false);
  if (film) {
    // H.264 is encoded in hardware where the browser offers it. VP9 is
    // encoded in software and costs the frame several milliseconds.
    // `?codec=<n>` skips the first n codecs, and a recording that stalls
    // reloads the page on the next one.
    const codecs = ['video/mp4;codecs=avc1.640033', 'video/webm;codecs=h264', 'video/webm;codecs=vp9'];
    const mimeType = codecs.slice(codec).find((t) => MediaRecorder.isTypeSupported(t))!;
    recorder = new MediaRecorder(film.captureStream(60), { mimeType, videoBitsPerSecond: 24_000_000 });
    recorder.ondataavailable = (event) => {
      chunks.push(event.data);
      // A second at this bit rate is megabytes: less is an encoder that cannot keep up.
      if (event.data.size > 100_000) recordedAt = performance.now();
    };
    recorder.onstop = () => panel.body.append(downloadLink(chunks, mimeType, 'noctil-bistro-tour'));
  }
}

let whites = true;
function setWhites(on: boolean): void {
  whites = on;
  life?.whites(on);
}
addEventListener('keydown', (event) => {
  // B switches the white lights, outside the tour.
  if (event.key === 'b' && !touring) setWhites(!whites);
  // L shows how many lights each pixel walks.
  if (event.key === 'l' && noctil) noctil.debug = noctil.debug ? null : 'lights';
});

// With the white lights out the exposure rises, as eyes get used to the
// dark: the strings alone are a small share of the street's light.
const exposure = renderer.toneMappingExposure;
const DARK_EXPOSURE = Number(params.get('dark') ?? 4);
function adaptExposure(seconds: number): void {
  const target = exposure * (whites ? 1 : DARK_EXPOSURE);
  // Up over a couple of seconds, down faster: the lamps coming back dazzle less.
  const rate = target > renderer.toneMappingExposure ? 1.2 : 0.5;
  renderer.toneMappingExposure += (target - renderer.toneMappingExposure) * (1 - Math.exp(-seconds / rate));
}

function followTour(now: number): void {
  // Two seconds at the start let shaders compile and shadows render first.
  if (tourStart === 0) tourStart = now + 2000;
  if (now >= tourStart && recorder?.state === 'inactive' && chunks.length === 0) {
    recorder.start(1000);
    recordedAt = now;
  }
  if (recorder?.state === 'recording' && now - recordedAt > 6000 && codec < 2) {
    params.set('codec', String(codec + 1));
    location.search = params.toString();
  }
  const t = Math.min(TOUR_SECONDS, Math.max(0, now - tourStart) / 1000);
  const time = tourTime(t);
  setWhites(time < WHITES_OFF[0] || time >= WHITES_OFF[1]);
  poseCamera(camera, time);
  if (t === TOUR_SECONDS && recorder?.state === 'recording') recorder.stop();
}

// ---------------------------------------------------------------------- loop

/**
 * Follows the frame-time budget. Shader compiles and the first shadows make
 * the first seconds slow whatever the resolution, so the budget starts after them.
 */
function adaptScale(now: number, frameMs: number): void {
  if (!budget || now - frameTimes.start <= 3000) return;
  const scale = budget.update(frameMs);
  // Below the lowest scale the budget takes the lighting's quality down.
  noctil?.adapt(budget);
  if (useTRAA) {
    // TRAA keeps its history at the canvas size and jitters by canvas
    // pixels, so the whole canvas is scaled, and the browser stretches it.
    const ratio = Math.min(devicePixelRatio, maxDpr) * scale;
    if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio);
  } else if (scale !== scenePass.getResolutionScale()) {
    setSceneScale(scale);
  }
}

// Frees the vertex arrays already uploaded to the GPU at 5, 20 and 60 s, as
// more of the scene gets drawn (`?free=0` keeps them).
const freeAt = params.get('free') !== '0' ? [5000, 20000, 60000] : [];
let framesDrawn = 0;
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const frameMs = frameTimes.tick(now);
  adaptScale(now, frameMs);
  adaptExposure(frameMs / 1000);
  life?.update((now - frameTimes.start) / 1000, camera.position);
  if (touring) followTour(now);
  else controls.update();
  pipeline.render();
  inspectFrame?.(renderer);
  if (framesDrawn < 3) phase(`frame ${++framesDrawn}`);
  if (freeAt.length > 0 && now - frameTimes.start > freeAt[0]!) {
    freeAt.shift();
    phase(`freed ${(freeUploadedGeometry(renderer, scene) / 2 ** 20).toFixed(1)} MB`);
  }
  const usage = noctil?.shadowUsage();
  if (usage) {
    drawn.faces += usage.faces;
    drawn.overlays += usage.overlays;
    drawn.frames++;
  }
  filmFrame();
});

if (import.meta.env.DEV) {
  // The scene's life advances a sixtieth of a second per frame drawn.
  let clock = 60;
  const bench = benchOf(renderer, () => {
    life?.update((clock += 1 / 60), camera.position);
    pipeline.render();
  });
  Object.assign(window, { playground: { THREE, renderer, scene, camera, controls, mode, lights, eyeCurve, lookCurve, shotParameter, bench } });
}
