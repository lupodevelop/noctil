// Downloads the CC0 Poly Haven assets used by the city scene into
// public/assets/polyhaven. They are not committed: run `pnpm assets`.
import { mkdir, writeFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODELS = [
  'street_lamp_01', 'street_lamp_02', 'concrete_road_barrier', 'covered_car', 'fire_hydrant',
  'metal_trash_can', 'industrial_wall_lamp', 'security_light', 'Barrel_01', 'wooden_crate_01',
  'propane_tank', 'modular_industrial_pipes_01',
];
const TEXTURES = ['asphalt_02', 'factory_wall', 'corrugated_iron_02', 'brick_wall_02', 'concrete_tile_facade', 'container_side', 'brushed_concrete'];
const MAPS = { Diffuse: 'diff', nor_gl: 'nor', Rough: 'rough', AO: 'ao' };
const RESOLUTION = '1k';
const HEADERS = { 'User-Agent': 'noctil-playground' };
const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'assets', 'polyhaven');

async function json(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

async function save(url, path) {
  try {
    await access(path);
    return;
  } catch {}
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, new Uint8Array(await res.arrayBuffer()));
  console.log(path.slice(root.length + 1));
}

for (const id of MODELS) {
  const gltf = (await json(`https://api.polyhaven.com/files/${id}`)).gltf[RESOLUTION].gltf;
  await save(gltf.url, join(root, 'models', id, `${id}.gltf`));
  for (const [path, file] of Object.entries(gltf.include ?? {})) await save(file.url, join(root, 'models', id, path));
}
for (const id of TEXTURES) {
  const files = await json(`https://api.polyhaven.com/files/${id}`);
  for (const [kind, name] of Object.entries(MAPS)) {
    const file = files[kind]?.[RESOLUTION]?.jpg;
    if (file) await save(file.url, join(root, 'textures', id, `${name}.jpg`));
  }
}
