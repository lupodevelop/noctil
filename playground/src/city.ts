import { inspectFrame } from './inspect.js';
import * as THREE from 'three/webgpu';
import {
  abs,
  cameraPosition,
  clamp,
  instancedBufferAttribute,
  length,
  positionLocal,
  positionView,
  color,
  float,
  floor,
  fract,
  hash,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  normalMap,
  normalView,
  normalWorld,
  pass,
  positionWorld,
  positionWorldDirection,
  pow,
  select,
  smoothstep,
  step,
  texture,
  time,
  uniform,
  uv,
  dot,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { NoctilLighting } from '@noctil/three';
import { FrameTimes, bindControls, bindPanel, fill } from './page.js';
import { mulberry32 } from './random.js';

// A night industrial district cut by a canal, built from CC0 Poly Haven
// textures and models (fetched by `pnpm assets`). Hundreds of small lights:
// street lamps, wall lamps, neon signs and tower beacons, with a planar water
// reflection and bloom.

type Tsl = any; // @types/three types TSL nodes too narrowly for these graphs

const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'clustered' ? 'clustered' : 'noctil';
const maxDpr = Number(params.get('dpr') ?? 1.5);
const useBloom = params.get('bloom') !== '0';

bindControls({ mode, dpr: String(maxDpr), bloom: useBloom ? '1' : '0' });
bindPanel();
const stats = document.querySelector<HTMLElement>('#stats')!;
fill(stats, { loading: 'assets…' });

const random = mulberry32(7);
const range = (a: number, b: number) => a + (b - a) * random();
const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;

// Layout: roads every BLOCK metres along x and z, and the canal in place of
// the middle column of blocks. Real-world scale, like the models.
const BLOCKS = 7;
const BLOCK = 30;
const ROAD = 9;
const CURB = 0.15;
const HALF = (BLOCKS * BLOCK) / 2;
const CANAL = 9;
const WATER_Y = -1.4;
const roads = Array.from({ length: BLOCKS + 1 }, (_, i) => -HALF + i * BLOCK);
const ASSETS = '/assets/polyhaven';

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, maxDpr));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.6;
const MAX_LIGHTS = 1024;
renderer.lighting =
  mode === 'clustered' ? new ClusteredLighting(MAX_LIGHTS, 32, 24, 64) : await NoctilLighting.create({ maxLights: MAX_LIGHTS });
await renderer.init();

const scene = new THREE.Scene();
const NIGHT = 0x06080f;
// Sky with the orange haze a lit city throws on low clouds near the horizon.
scene.backgroundNode = mix(color(0x24160f), color(NIGHT), pow(max(positionWorldDirection.y, 0), 0.4));
// Light haze rather than black fog, so the far city keeps its lights.
scene.fog = new THREE.FogExp2(0x1a1410, 0.0032);
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.2, 500);
camera.position.set(-22, 9, 62);
const controls = new OrbitControls(camera, canvas);
controls.target.set(-2, 2, 30);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.49;

scene.add(new THREE.HemisphereLight(0x2c3d63, 0x120d08, 1.1));
const moon = new THREE.DirectionalLight(0x6f86bd, 0.2);
moon.position.set(-60, 80, -40);
scene.add(moon);

// ---------------------------------------------------------------- textures

const textureLoader = new THREE.TextureLoader();
interface Pbr { diff: THREE.Texture; rough: THREE.Texture; ao: THREE.Texture; nor?: THREE.Texture }
async function pbr(id: string, withNormal = false): Promise<Pbr> {
  const load = async (name: string, srgb = false) => {
    const t = await textureLoader.loadAsync(`${ASSETS}/textures/${id}/${name}.jpg`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const [diff, rough, ao, nor] = await Promise.all([load('diff', true), load('rough'), load('ao'), withNormal ? load('nor') : undefined]);
  return nor ? { diff, rough, ao, nor } : { diff, rough, ao };
}

const gltfLoader = new GLTFLoader();
const model = async (id: string) => (await gltfLoader.loadAsync(`${ASSETS}/models/${id}/${id}.gltf`)).scene;

const [asphaltTex, ironTex, factoryTex, brickTex, panelTex, concreteTex, containerTex] = await Promise.all([
  pbr('asphalt_02', true),
  pbr('corrugated_iron_02'),
  pbr('factory_wall'),
  pbr('brick_wall_02'),
  pbr('concrete_tile_facade'),
  pbr('brushed_concrete'),
  pbr('container_side'),
]);
const [lampModel, wallLampModel, securityModel, barrelModel, crateModel, tankModel, binModel, hydrantModel, carModel, barrierModel, pipesModel] =
  await Promise.all(
    [
      'street_lamp_01',
      'industrial_wall_lamp',
      'security_light',
      'Barrel_01',
      'wooden_crate_01',
      'propane_tank',
      'metal_trash_can',
      'fire_hydrant',
      'covered_car',
      'concrete_road_barrier',
      'modular_industrial_pipes_01',
    ].map(model),
  );

// Light bulbs and lamp glass glow, so they bloom.
for (const m of [lampModel!, wallLampModel!, securityModel!]) {
  m.traverse((o) => {
    const material = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!material?.name) return;
    const cold = m === securityModel;
    if (/bulb/i.test(material.name)) {
      material.emissive.set(cold ? 0xdfe8ff : 0xffb062);
      material.emissiveIntensity = 40;
    } else if (/glass/i.test(material.name)) {
      material.emissive.set(cold ? 0xbfd0ff : 0xff9a48);
      material.emissiveIntensity = 4;
    }
  });
}

// --------------------------------------------------------------- materials

/** World-space UVs: walls by their horizontal axis and height, roofs by x and z. */
const worldUv = (scale: number): Tsl => {
  const p: Tsl = positionWorld;
  const n: Tsl = normalWorld;
  const along = select(abs(n.x).greaterThan(0.5), p.z, p.x);
  return select(abs(n.y).greaterThan(0.5), p.xz, vec2(along, p.y)).div(scale);
};

interface FacadeOptions { wall: Pbr; scale: number; windows?: { width: number; height: number; lit: number } }
function facadeMaterial({ wall, scale, windows }: FacadeOptions) {
  const material = new THREE.MeshStandardNodeMaterial();
  const n: Tsl = normalWorld;
  const isRoof = step(0.5, abs(n.y));
  const wallUv = worldUv(scale);
  const roofUv = worldUv(4);
  const base: Tsl = mix(texture(wall.diff, wallUv).rgb, texture(concreteTex.diff, roofUv).rgb.mul(0.6), isRoof);
  const rough: Tsl = mix(texture(wall.rough, wallUv).g, texture(concreteTex.rough, roofUv).g, isRoof);
  const ao: Tsl = texture(wall.ao, wallUv).r;
  if (!windows) {
    material.colorNode = base;
    material.roughnessNode = rough;
    material.aoNode = ao;
    return material;
  }
  // Window grid on the walls, lit at random with warm or cold light.
  const p: Tsl = positionWorld;
  const along = select(abs(n.x).greaterThan(0.5), p.z, p.x);
  const grid: Tsl = vec2(along.div(windows.width), p.y.div(windows.height));
  const cell: Tsl = floor(grid);
  const f: Tsl = fract(grid);
  const pane = step(0.25, f.x).mul(step(f.x, 0.75)).mul(step(0.3, f.y)).mul(step(f.y, 0.72));
  const seed: Tsl = cell.x.add(2000).mul(4099).add(cell.y.add(50)).add(n.x.add(n.z.mul(3)).add(4).mul(1.3e6));
  const glass: Tsl = pane.mul(isRoof.oneMinus()).mul(step(3, p.y));
  const lit = step(1 - windows.lit, hash(seed)).mul(hash(seed.add(13)).mul(0.6).add(0.4));
  const tint = mix(vec3(1.0, 0.62, 0.32), vec3(0.6, 0.78, 1.0), step(0.78, hash(seed.add(7))));
  // Blinds: an upper band darker than the lower part of a lit window.
  const blind = mix(1, 0.35, step(0.58, f.y));
  material.colorNode = mix(base, vec3(0.015, 0.02, 0.025), glass);
  material.roughnessNode = mix(rough, 0.08, glass);
  material.aoNode = mix(ao, 1, glass);
  material.emissiveNode = tint.mul(glass.mul(lit).mul(blind).mul(1.6));
  return material;
}

const warehouseMaterial = facadeMaterial({ wall: ironTex, scale: 3 });
const factoryMaterial = facadeMaterial({ wall: factoryTex, scale: 4, windows: { width: 3.2, height: 4.2, lit: 0.25 } });
const brickMaterial = facadeMaterial({ wall: brickTex, scale: 2.5, windows: { width: 2.6, height: 3.3, lit: 0.4 } });
const towerMaterial = facadeMaterial({ wall: panelTex, scale: 3, windows: { width: 2.2, height: 3.4, lit: 0.35 } });
const containerMaterial = facadeMaterial({ wall: containerTex, scale: 2.5 });
const concreteMaterial = facadeMaterial({ wall: concreteTex, scale: 3 });
const canalMaterial = facadeMaterial({ wall: brickTex, scale: 2 });

// Wet asphalt: tiled photo texture, with low-frequency puddles that are
// darker, smooth and flat, so they mirror the lamps.
const asphalt = new THREE.MeshStandardNodeMaterial();
{
  const tiled: Tsl = uv().mul(vec2((HALF - CANAL) / 3, (HALF * 2) / 3));
  const puddle = smoothstep(-0.05, 0.2, mx_fractal_noise_float(positionWorld.xz.mul(0.06), 3));
  asphalt.colorNode = texture(asphaltTex.diff, tiled).rgb.mul(mix(1.0, 0.35, puddle));
  // Rain-wet everywhere, mirror-smooth in the puddles: lamps leave long streaks.
  asphalt.roughnessNode = mix(texture(asphaltTex.rough, tiled).g.mul(0.55), 0.02, puddle);
  const wetNormal: Tsl = normalMap(texture(asphaltTex.nor!, tiled));
  asphalt.normalNode = mix(wetNormal, normalView, puddle).normalize();
  asphalt.aoNode = texture(asphaltTex.ao, tiled).r;
}

// ---------------------------------------------------------------- geometry

const m4 = new THREE.Matrix4();
const q4 = new THREE.Quaternion();
const up = new THREE.Vector3(0, 1, 0);
const one = new THREE.Vector3(1, 1, 1);
const place = (x: number, y: number, z: number, yaw = 0, s = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(up, yaw), new THREE.Vector3(s, s, s));

/** One InstancedMesh per mesh of `source`, placed at every matrix. */
function instance(source: THREE.Object3D, matrices: THREE.Matrix4[]): THREE.Group {
  const group = new THREE.Group();
  if (matrices.length === 0) return group;
  source.updateMatrixWorld(true);
  source.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const instanced = new THREE.InstancedMesh(mesh.geometry, mesh.material, matrices.length);
    matrices.forEach((m, k) => instanced.setMatrixAt(k, m4.multiplyMatrices(m, mesh.matrixWorld)));
    instanced.computeBoundingSphere();
    group.add(instanced);
  });
  scene.add(group);
  return group;
}

const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
interface Box { x: number; y?: number; z: number; w: number; h: number; d: number }
function boxes(material: THREE.Material, list: Box[]) {
  const mesh = new THREE.InstancedMesh(unitBox, material, Math.max(list.length, 1));
  mesh.count = list.length;
  list.forEach((b, k) => mesh.setMatrixAt(k, m4.compose(new THREE.Vector3(b.x, b.y ?? 0, b.z), q4.identity(), new THREE.Vector3(b.w, b.h, b.d))));
  mesh.computeBoundingSphere();
  scene.add(mesh);
  return mesh;
}

for (const side of [-1, 1]) {
  const width = HALF - CANAL;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(width, HALF * 2), asphalt);
  ground.rotation.x = -Math.PI / 2;
  ground.position.x = side * (CANAL + width / 2);
  scene.add(ground);
}

// Canal walls (hidden from the reflection, they are below the water line)
// and bridges where the x roads cross.
const canalWalls = boxes(canalMaterial, [
  { x: -CANAL - 0.3, y: -3, z: 0, w: 0.6, h: 3, d: HALF * 2 },
  { x: CANAL + 0.3, y: -3, z: 0, w: 0.6, h: 3, d: HALF * 2 },
]);
boxes(
  concreteMaterial,
  roads.slice(1, -1).map((r) => ({ x: 0, y: -0.6, z: r, w: CANAL * 2 + 1.2, h: 0.6, d: ROAD })),
);

interface Lot { x: number; z: number; w: number; d: number; h: number; kind: 'warehouse' | 'factory' | 'brick' | 'tower' }
const lots: Lot[] = [];
const curbs: Box[] = [];
for (let i = 0; i < BLOCKS; i++) {
  for (let j = 0; j < BLOCKS; j++) {
    if (i === (BLOCKS - 1) / 2) continue;
    const x0 = roads[i]! + ROAD / 2;
    const z0 = roads[j]! + ROAD / 2;
    const size = BLOCK - ROAD;
    curbs.push({ x: x0 + size / 2, z: z0 + size / 2, w: size, h: CURB, d: size });
    const centre = Math.max(0, 1 - Math.hypot(x0 + size / 2, z0 + size / 2) / (HALF * 1.2));
    const cols = random() < 0.5 ? 1 : 2;
    const rows = random() < 0.6 ? 1 : 2;
    for (let a = 0; a < cols; a++) {
      for (let b = 0; b < rows; b++) {
        const w = size / cols - range(2.5, 4);
        const d = size / rows - range(2.5, 4);
        const roll = random();
        const kind: Lot['kind'] = roll < 0.15 + centre * 0.35 ? 'tower' : roll < 0.5 ? 'brick' : roll < 0.75 ? 'factory' : 'warehouse';
        const h = { tower: range(22, 34 + centre * 30), brick: range(9, 16), factory: range(8, 13), warehouse: range(6, 9) }[kind];
        lots.push({ x: x0 + (a + 0.5) * (size / cols), z: z0 + (b + 0.5) * (size / rows), w, d, h, kind });
      }
    }
  }
}
boxes(concreteMaterial, curbs);
const byKind = (kind: Lot['kind']) => lots.filter((l) => l.kind === kind).map((l) => ({ ...l, y: CURB }));
boxes(warehouseMaterial, byKind('warehouse'));
boxes(factoryMaterial, byKind('factory'));
boxes(brickMaterial, byKind('brick'));
boxes(towerMaterial, byKind('tower'));

// Shipping containers stacked beside some warehouses.
const containers: Box[] = [];
for (const l of lots) {
  if (l.kind !== 'warehouse' || random() < 0.5) continue;
  const stack = 1 + Math.floor(random() * 2);
  for (let s = 0; s < stack; s++) containers.push({ x: l.x + l.w / 2 + 1.4, y: CURB + s * 2.6, z: l.z + range(-2, 2), w: 2.4, h: 2.6, d: 6 });
}
boxes(containerMaterial, containers);

// Chimneys on some factories.
const chimneys = lots.filter((l) => l.kind === 'factory' && random() < 0.5);
boxes(
  facadeMaterial({ wall: brickTex, scale: 1.5 }),
  chimneys.map((l) => ({ x: l.x + l.w / 4, y: CURB, z: l.z, w: 1.6, h: l.h + range(8, 16), d: 1.6 })),
);

// ------------------------------------------------------------------ lights

const lights: THREE.Light[] = [];

/** Halo sprites around light sources: world size, never below a few pixels. */
const glowData: number[] = [];
const glowColors: number[] = [];
const glow = (p: THREE.Vector3, hex: number, strength: number, size: number) => {
  glowData.push(p.x, p.y, p.z, size);
  const c = new THREE.Color(hex).multiplyScalar(strength);
  glowColors.push(c.r, c.g, c.b, 0);
};
const beaconGlowData: number[] = [];
const coneMatrices: THREE.Matrix4[] = [];

// Street lamps on the sidewalks of every road, sodium-orange spots.
const lampMatrices: THREE.Matrix4[] = [];
const sidewalk = ROAD / 2 + 0.8;
for (const r of roads) {
  for (let t = -HALF + 6; t < HALF; t += 12) {
    const side = Math.round(t / 12) % 2 === 0 ? 1 : -1;
    const spots = [{ x: r + side * sidewalk, z: t }];
    if (Math.abs(t) > CANAL + 1) spots.push({ x: t, z: r + side * sidewalk });
    for (const { x, z } of spots) {
      lampMatrices.push(place(x, CURB, z));
      const spot = new THREE.SpotLight(0xffa552, 90, 17, 1.2, 0.7, 2);
      spot.position.set(x, CURB + 3.5, z);
      spot.target.position.set(x, 0, z);
      glow(spot.position, 0xffa04a, 3, 1.3);
      coneMatrices.push(place(x, CURB + 3.3, z));
      scene.add(spot, spot.target);
      lights.push(spot);
    }
  }
}
instance(lampModel!, lampMatrices);

/** A point on a lot's wall facing outwards, and the yaw that turns +z towards it. */
function onWall(l: Lot, face: number, y: number, along: number) {
  const out = [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0)][face]!;
  const half = face < 2 ? l.d / 2 : l.w / 2;
  const span = face < 2 ? l.w / 2 : l.d / 2;
  const p = new THREE.Vector3(l.x, CURB + y, l.z).addScaledVector(out, half);
  if (face < 2) p.x += along * span * 0.8;
  else p.z += along * span * 0.8;
  return { p, out, yaw: Math.atan2(out.x, out.z) };
}

// Security floodlights on warehouses and factories, wall lamps on brick buildings.
const securityMatrices: THREE.Matrix4[] = [];
const wallLampMatrices: THREE.Matrix4[] = [];
for (const l of lots) {
  if (l.kind === 'warehouse' || l.kind === 'factory') {
    for (let k = 0; k < 2; k++) {
      const { p, out, yaw } = onWall(l, Math.floor(random() * 4), Math.min(l.h - 1, 5.5), range(-1, 1));
      securityMatrices.push(place(p.x, p.y, p.z, yaw, 1.4));
      const spot = new THREE.SpotLight(0xdde6ff, 120, 20, 1.0, 0.5, 2);
      spot.position.copy(p).addScaledVector(out, 0.5).setY(p.y - 0.4);
      spot.target.position.copy(p).addScaledVector(out, 6).setY(0);
      glow(spot.position, 0xdfe8ff, 3, 1.6);
      scene.add(spot, spot.target);
      lights.push(spot);
    }
  } else if (l.kind === 'brick') {
    for (let k = 0; k < 3; k++) {
      const { p, out, yaw } = onWall(l, Math.floor(random() * 4), 3, range(-1, 1));
      wallLampMatrices.push(place(p.x, p.y, p.z, yaw, 1.6));
      const light = new THREE.PointLight(0xffb066, 22, 9, 2);
      light.position.copy(p).addScaledVector(out, 0.45).setY(p.y - 0.15);
      glow(light.position, 0xffa860, 2.5, 0.9);
      scene.add(light);
      lights.push(light);
    }
  }
}
instance(securityModel!, securityMatrices);
instance(wallLampModel!, wallLampMatrices);

// Neon signs on brick and tower walls, some of them flickering.
const NEON = [0xff2fa0, 0x2fe6ff, 0x9a5cff, 0xff5a2f, 0x4dff7a];
const neon: { light: THREE.PointLight; flicker: number }[] = [];
const neonMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(3.2, 0.45, 0.08), new THREE.MeshBasicNodeMaterial(), 80);
let neonCount = 0;
for (const l of lots) {
  if (neonCount >= 80 || (l.kind !== 'brick' && l.kind !== 'tower') || random() < 0.35) continue;
  const hex = pick(NEON);
  const { p, out, yaw } = onWall(l, Math.floor(random() * 4), range(4.5, 7), range(-0.6, 0.6));
  neonMesh.setMatrixAt(neonCount, m4.compose(p.clone().addScaledVector(out, 0.06), q4.setFromAxisAngle(up, yaw), one));
  neonMesh.setColorAt(neonCount, new THREE.Color(hex).multiplyScalar(8));
  neonCount++;
  const light = new THREE.PointLight(hex, 16, 11, 2);
  light.position.copy(p).addScaledVector(out, 1.0).setY(p.y - 0.4);
  scene.add(light);
  lights.push(light);
  neon.push({ light, flicker: random() < 0.25 ? range(6, 14) : 0 });
}
neonMesh.count = neonCount;
scene.add(neonMesh);

// Red warning beacons on the tall towers.
const beacons: THREE.PointLight[] = [];
for (const l of lots) {
  if (l.kind !== 'tower' || l.h < 30) continue;
  const light = new THREE.PointLight(0xff1e1e, 20, 14, 2);
  light.position.set(l.x, CURB + l.h + 0.6, l.z);
  beaconGlowData.push(light.position.x, light.position.y, light.position.z, 1.2);
  scene.add(light);
  lights.push(light);
  beacons.push(light);
}

// ------------------------------------------------------------------- props

const barrels: THREE.Matrix4[] = [];
const crates: THREE.Matrix4[] = [];
const tanks: THREE.Matrix4[] = [];
const bins: THREE.Matrix4[] = [];
const pipes: THREE.Matrix4[] = [];
for (const l of lots) {
  const face = Math.floor(random() * 4);
  const { p, out, yaw } = onWall(l, face, 0, range(-1, 1));
  const at = (dx: number, dz: number, s = 1) => place(p.x + out.x * 0.6 + dx, CURB, p.z + out.z * 0.6 + dz, yaw + range(-0.3, 0.3), s);
  if (l.kind === 'warehouse' || l.kind === 'factory') {
    for (let k = 0; k < 4; k++) barrels.push(at(range(-1.5, 1.5), range(-1.5, 1.5)));
    for (let k = 0; k < 3; k++) crates.push(at(range(-2, 2), range(-2, 2), 1.4));
    tanks.push(at(range(-1, 1), range(-1, 1), 1.6));
    const wall = onWall(l, (face + 1) % 4, 2.4, 0);
    pipes.push(place(wall.p.x + wall.out.x * 0.15, wall.p.y, wall.p.z + wall.out.z * 0.15, wall.yaw, 2.2));
  } else {
    bins.push(at(range(-1, 1), range(-1, 1)));
  }
}
const hydrants: THREE.Matrix4[] = [];
const cars: THREE.Matrix4[] = [];
for (const r of roads) {
  for (let t = -HALF + 18; t < HALF; t += 36) {
    if (Math.abs(r) > CANAL + 2) hydrants.push(place(r + sidewalk - 0.4, CURB, t));
    if (Math.abs(t) > CANAL + 3 && random() < 0.7) cars.push(place(t, 0.3, r + ROAD / 2 - 1.3, Math.PI / 2 + range(-0.05, 0.05)));
    if (Math.abs(r) > CANAL + 3 && random() < 0.7) cars.push(place(r - ROAD / 2 + 1.3, 0.3, t + 6, range(-0.05, 0.05)));
  }
}
const barriers: THREE.Matrix4[] = [];
for (const side of [-1, 1]) {
  for (let t = -HALF + 2; t < HALF; t += 1.7) {
    if (roads.some((r) => Math.abs(t - r) < ROAD / 2 + 1)) continue;
    barriers.push(place(side * (CANAL + 0.8), 0, t, Math.PI / 2));
  }
}
instance(barrelModel!, barrels);
instance(crateModel!, crates);
instance(tankModel!, tanks);
instance(binModel!, bins);
instance(hydrantModel!, hydrants);
instance(carModel!, cars);
instance(pipesModel!, pipes);
instance(barrierModel!, barriers);

// ------------------------------------------------------------------- glows

const beaconLevel = uniform(1);
function glowSprites(data: number[], colors: number[] | null, tint: Tsl) {
  const centres = new THREE.InstancedBufferAttribute(new Float32Array(data), 4);
  const material = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const centre: Tsl = instancedBufferAttribute(centres);
  material.positionNode = centre.xyz;
  // World size up close; from afar at least ~0.35% of the distance, so a lamp
  // stays a few pixels wide instead of vanishing.
  material.scaleNode = max(centre.w, length(cameraPosition.sub(centre.xyz)).mul(0.0035));
  const r = length(uv().sub(0.5)).mul(2);
  const falloff = pow(clamp(r.oneMinus(), 0, 1), 3);
  const rgb: Tsl = colors ? (instancedBufferAttribute(new THREE.InstancedBufferAttribute(new Float32Array(colors), 4)) as Tsl).xyz : vec3(1);
  material.colorNode = vec4(rgb.mul(tint).mul(falloff), 1);
  material.fog = false;
  const sprite = new THREE.Sprite(material);
  sprite.count = data.length / 4;
  sprite.frustumCulled = false;
  scene.add(sprite);
}
glowSprites(glowData, glowColors, float(1));
glowSprites(beaconGlowData, null, vec3(4, 0.25, 0.2).mul(beaconLevel));

// Faint cones of lit air under the street lamps.
{
  const height = 3.4;
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  const t = clamp(positionLocal.y.negate().div(height), 0, 1);
  const along = pow(t.oneMinus(), 1.6).mul(smoothstep(0, 0.12, t));
  // Fades where the surface turns edge-on, so the cone has no hard outline.
  const facing = pow(abs(dot(normalView, positionView.normalize())), 2);
  material.colorNode = vec4(color(0xffa04a).mul(along.mul(facing).mul(0.07)), 1);
  material.fog = false;
  const cone = new THREE.ConeGeometry(2.4, height, 24, 1, true).translate(0, -height / 2, 0);
  const cones = new THREE.InstancedMesh(cone, material, coneMatrices.length);
  coneMatrices.forEach((m, k) => cones.setMatrixAt(k, m));
  cones.computeBoundingSphere();
  scene.add(cones);
}

// ------------------------------------------------------------------- water

// The scene seen from a camera mirrored in the water plane, sampled at each
// water fragment's projected position, with a little ripple. Rendered as its
// own pass before the main one: lights are culled per camera, and a nested
// render would overwrite the main camera's light data mid-frame.
const mirrorTarget = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType });
const mirrorViewProjection = uniform(new THREE.Matrix4());
const water = new THREE.Mesh(new THREE.PlaneGeometry(CANAL * 2, HALF * 2), new THREE.MeshStandardNodeMaterial());
{
  const material = water.material;
  const p: Tsl = positionWorld;
  const clip: Tsl = mirrorViewProjection.mul(vec4(p, 1));
  const ripple = vec2(mx_noise_float(p.xz.mul(0.7).add(time.mul(0.35))), mx_noise_float(p.zx.mul(0.8).sub(time.mul(0.3)))).mul(0.004);
  const reflectionUv = clip.xy.div(clip.w).mul(vec2(0.5, -0.5)).add(0.5).add(ripple);
  const toEye: Tsl = cameraPosition.sub(p).normalize();
  const fresnel = pow(max(toEye.y.oneMinus(), 0), 5).mul(0.7).add(0.3);
  material.colorNode = vec3(0.004, 0.008, 0.01);
  material.roughnessNode = float(0.05);
  material.metalnessNode = float(0);
  material.emissiveNode = texture(mirrorTarget.texture, reflectionUv).rgb.mul(fresnel);
}
water.rotation.x = -Math.PI / 2;
water.position.y = WATER_Y;
scene.add(water);

const mirror = new THREE.PerspectiveCamera();
const waterPlane = new THREE.Plane();
const clipPlane = new THREE.Vector4();
const q = new THREE.Vector4();
const direction = new THREE.Vector3();
function renderMirror() {
  mirror.copy(camera);
  mirror.position.set(camera.position.x, 2 * WATER_Y - camera.position.y, camera.position.z);
  camera.getWorldDirection(direction);
  direction.y = -direction.y;
  mirror.up.set(0, 1, 0);
  mirror.lookAt(direction.add(mirror.position));
  mirror.updateMatrixWorld();
  // Oblique near plane on the water, so nothing under it shows in the reflection.
  waterPlane.set(up, -WATER_Y).applyMatrix4(mirror.matrixWorldInverse);
  clipPlane.set(waterPlane.normal.x, waterPlane.normal.y, waterPlane.normal.z, waterPlane.constant);
  const e = mirror.projectionMatrix.elements;
  q.set((Math.sign(clipPlane.x) + e[8]!) / e[0]!, (Math.sign(clipPlane.y) + e[9]!) / e[5]!, -1, (1 + e[10]!) / e[14]!);
  clipPlane.multiplyScalar(1 / clipPlane.dot(q));
  e[2] = clipPlane.x;
  e[6] = clipPlane.y;
  e[10] = clipPlane.z;
  e[14] = clipPlane.w;
  mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();
  mirrorViewProjection.value.multiplyMatrices(mirror.projectionMatrix, mirror.matrixWorldInverse);

  water.visible = false;
  canalWalls.visible = false;
  renderer.setRenderTarget(mirrorTarget);
  renderer.render(scene, mirror);
  renderer.setRenderTarget(null);
  water.visible = true;
  canalWalls.visible = true;
}

// ------------------------------------------------------------------- frame

const pipeline = new THREE.RenderPipeline(renderer);
{
  const scenePass: Tsl = pass(scene, camera);
  const sceneColor = scenePass.getTextureNode('output');
  pipeline.outputNode = useBloom ? sceneColor.add(bloom(sceneColor, 0.5, 0.4, 0.9)) : sceneColor;
}

function resize() {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  const ratio = renderer.getPixelRatio();
  mirrorTarget.setSize(Math.round((innerWidth * ratio) / 2), Math.round((innerHeight * ratio) / 2));
}
addEventListener('resize', resize);
resize();

const frameTimes = new FrameTimes();
setInterval(() => {
  const p50 = frameTimes.percentile(0.5);
  fill(stats, { mode, lights: lights.length, fps: p50 ? (1000 / p50).toFixed(1) : '…', 'p50 ms': p50.toFixed(2) });
}, 500);

renderer.setAnimationLoop(() => {
  const now = performance.now();
  frameTimes.tick(now);
  const t = now / 1000;

  for (const n of neon) {
    if (n.flicker) n.light.intensity = Math.sin(t * n.flicker) > -0.6 || Math.sin(t * 37) > 0.9 ? 16 : 0.8;
  }
  const blink = Math.sin(t * 2.4) > 0.3 ? 20 : 0.5;
  for (const b of beacons) b.intensity = blink;
  beaconLevel.value = blink > 1 ? 1 : 0.05;

  controls.update();
  renderMirror();
  pipeline.render();
  inspectFrame?.(renderer);
});

if (import.meta.env.DEV) Object.assign(window, { playground: { THREE, renderer, scene, camera, controls, mode } });
