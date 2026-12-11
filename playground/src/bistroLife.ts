import * as THREE from 'three/webgpu';
import { float, length, materialEmissive, positionWorld, step, uniform, vec2 } from 'three/tsl';
import { hash } from './random.js';

type Tsl = any; // @types/three types TSL nodes too narrowly for these graphs

/** A mesh that emits light and the lights made for it. */
export interface Emitter {
  mesh: THREE.Mesh;
  lights: THREE.PointLight[];
  perBulb: boolean;
}

export interface Life {
  /** Poses the scene `seconds` after it started, seen from `eye`. */
  update(seconds: number, eye: THREE.Vector3): void;
  /**
   * Switches the white lights off, or back on: the street lamps, the
   * spotlights, the lanterns, the Vespa and the white string lights. The
   * coloured strings and the neon signs stay as they are, and colour the
   * ground on their own.
   */
  whites(on: boolean): void;
}

export interface LifeOptions {
  /** Second at which the string lights start coming on. */
  ignitionAt?: number;
}

// The string lights come on bulb after bulb, spreading from the end of the
// main street where the camera starts.
const IGNITION_FROM = new THREE.Vector2(30, -57.5);
const IGNITION_SPEED = 9; // metres a second

/** Brightness of a bulb `d` seconds after its turn: on, a stutter, then on for good. */
function ignite(d: number): number {
  return Number(d >= 0) - 0.85 * Number(d >= 0.06) * Number(d < 0.14);
}

// A street lamp goes out when the eye comes within LAMP_OFF metres of it,
// across the ground, and comes back beyond LAMP_ON: under it the string
// lights and their reflections show.
const LAMP_OFF = 5;
const LAMP_ON = 8;
// The Vespa's headlight comes on when the eye comes within VESPA_ON metres,
// and goes off beyond VESPA_OFF.
const VESPA_ON = 9;
const VESPA_OFF = 14;
// Bulbs this near a street lamp's light are the ring around its glass.
const RING = 0.6;
// Seconds over which the white lights follow their switch, one after another.
const WAVE = 1.6;

/**
 * Level of a light switched `on` or off `t` seconds ago: a sodium lamp
 * sputters, then warms up. Going out, it sputters and dies.
 */
function sputter(on: boolean, t: number, seconds: number, seed: number): number {
  const flick = hash(Math.floor(seconds * 24) + seed) < 0.5 ? 1 : 0.08;
  if (on) return t < 0.7 ? flick * 0.6 : Math.min(1, 0.4 + (0.6 * (t - 0.7)) / 1.5);
  return t < 0.4 ? flick * 0.7 : 0;
}

/**
 * A neon tube on its way out: steady, then a burst of stutters every few
 * seconds, and now and then dark for a moment.
 */
function neon(seconds: number, seed: number): number {
  const cycle = Math.floor(seconds / 4);
  const into = seconds - cycle * 4;
  const burst = 1.2 + hash(cycle * 7 + seed) * 2;
  if (into > burst && into < burst + 0.6) return hash(Math.floor(seconds * 22) + seed) < 0.55 ? 1 : 0.05;
  if (hash(cycle * 13 + seed) < 0.25 && into > 3.2) return 0;
  return 1;
}

/**
 * Unit horizontal direction along which `mesh`'s vertices spread most:
 * the main axis of their covariance in the ground plane.
 */
function alongBoard(mesh: THREE.Mesh): THREE.Vector3 {
  const position = mesh.geometry.getAttribute('position');
  const p = new THREE.Vector3();
  let [mx, mz, xx, xz, zz] = [0, 0, 0, 0, 0];
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
    mx += p.x;
    mz += p.z;
    xx += p.x * p.x;
    xz += p.x * p.z;
    zz += p.z * p.z;
  }
  const n = position.count;
  [mx, mz] = [mx / n, mz / n];
  const [a, b, c] = [xx / n - mx * mx, xz / n - mx * mz, zz / n - mz * mz];
  const angle = 0.5 * Math.atan2(2 * b, a - c);
  return new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
}

/**
 * Brings the Bistro to life: the wind lanterns and the hanging shop signs
 * sway, two neon signs flicker, the string lights come on, street lamps go
 * out near the eye and the Vespa's headlight comes on near it.
 */
export function bistroLife(
  scene: THREE.Scene,
  bistro: THREE.Object3D,
  emitters: Emitter[],
  allLights: (THREE.PointLight | THREE.SpotLight)[],
  { ignitionAt = 1.5 }: LifeOptions = {},
): Life {
  scene.updateMatrixWorld(true);
  const lightsOf = new Map(emitters.map((e) => [e.mesh, e.lights]));

  /**
   * Hangs `node` from `pivot` (world space) on a holder that swings, with
   * the lights of its meshes when `lit`. The holder sits in the scene, out
   * of the static batches.
   */
  const hang = (node: THREE.Object3D, pivot: THREE.Vector3, lit: boolean) => {
    const holder = new THREE.Group();
    holder.position.copy(pivot);
    scene.add(holder);
    holder.updateMatrixWorld();
    holder.attach(node);
    node.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (lit) for (const light of lightsOf.get(mesh) ?? []) if (light.parent) node.attach(light);
    });
    return holder;
  };

  const nodes: THREE.Object3D[] = [];
  bistro.traverse((o) => nodes.push(o));
  /** Nodes named like `pattern` with no ancestor named like it: a node's meshes share its name. */
  const topmost = (pattern: RegExp) => nodes.filter((o) => pattern.test(o.name) && !(o.parent && pattern.test(o.parent.name)));

  // The wind lanterns hang from their origin. The file gives each two
  // emitters, glass and frame: their lights become one, which moves its
  // shadow at half the cost.
  const lanterns = topmost(/^Lantern_Wind/).map((node) => {
    const own: THREE.PointLight[] = [];
    node.traverse((o) => own.push(...(lightsOf.get(o as THREE.Mesh) ?? [])));
    const [kept, ...rest] = own;
    // The swing moves the light a few centimetres: the street keeps the
    // shadows it has, only the lantern's own parts are drawn again.
    if (kept) kept.userData.shadowDrift = 0.1;
    for (const light of rest) {
      kept!.intensity += light.intensity;
      light.removeFromParent();
      allLights.splice(allLights.indexOf(light), 1);
    }
    return hang(node, node.getWorldPosition(new THREE.Vector3()), true);
  });

  // A shop sign hangs from the bar of its bracket and swings about it. The
  // bar runs along the top of the board, its longer horizontal side: the
  // bracket lies on that line and keeps still.
  const box = new THREE.Box3();
  const signs = topmost(/ShopSign_01/).flatMap((node) => {
    let board: THREE.Mesh | null = null;
    node.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && /^Shopsign_/.test((mesh.material as THREE.Material).name)) board = mesh;
    });
    if (!board) return [];
    // A neon sign's light sits inside its board: swinging around it, the
    // board would shadow its own light. Such a sign casts no shadow.
    let lit = false;
    node.traverse((o) => (lit ||= (lightsOf.get(o as THREE.Mesh)?.length ?? 0) > 0));
    if (lit) node.traverse((o) => (o.castShadow = false));
    box.setFromObject(board);
    const pivot = new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2);
    return [{ holder: hang(node, pivot, false), axis: alongBoard(board) }];
  });

  const flicker = emitters
    .filter((e) => /Shopsign_(Book|Pharmacy)/.test((e.mesh.material as THREE.Material).name))
    .map((e, k) => ({
      material: e.mesh.material as THREE.MeshStandardMaterial,
      glow: (e.mesh.material as THREE.MeshStandardMaterial).emissiveIntensity,
      lights: e.lights.map((light) => ({ light, intensity: light.intensity })),
      seed: k * 101,
    }));

  // Each street lamp gets its own glass material, to go out alone.
  const lamps = emitters
    .filter((e) => /Emissive_StreetLight/.test((e.mesh.material as THREE.Material).name))
    .map((e, k) => {
      const material = (e.mesh.material as THREE.MeshStandardMaterial).clone();
      e.mesh.material = material;
      const at = e.lights[0]!.position;
      return { at, material, glow: material.emissiveIntensity, lights: e.lights.map((light) => ({ light, intensity: light.intensity })), on: true, since: -Infinity, seed: k * 31, level: 1 };
    });

  // The other white lights, a group for each glass material: all the glass
  // of a kind shares one glow.
  const others = new Set<THREE.Material>([...flicker.map((f) => f.material), ...lamps.map((l) => l.material)]);
  const whiteGroups = new Map<THREE.Material, { material: THREE.MeshStandardMaterial; glow: number; lights: { light: THREE.PointLight; intensity: number }[]; on: boolean; since: number; seed: number }>();
  for (const e of emitters) {
    const material = e.mesh.material as THREE.MeshStandardMaterial;
    if (e.perBulb || others.has(material)) continue;
    let group = whiteGroups.get(material);
    if (!group) whiteGroups.set(material, (group = { material, glow: material.emissiveIntensity, lights: [], on: true, since: -Infinity, seed: whiteGroups.size * 53 + 11 }));
    // A lantern keeps one light of its two.
    for (const light of e.lights) if (allLights.includes(light)) group.lights.push({ light, intensity: light.intensity });
  }
  /** The white lights as asked for by `whites`, and when. */
  const wanted = { on: true, since: -Infinity };
  let clock = 0;
  /** Whether the white light `seed` is to be on: each follows the switch after a delay of its own, up to WAVE seconds. */
  const whiteOn = (seed: number) => (clock - wanted.since >= hash(seed + 5) * WAVE ? wanted.on : !wanted.on);

  // A bulb's glow and its light follow the same clock, so they come on together.
  const time = uniform(0);
  const bulbs: { light: THREE.PointLight; intensity: number; at: number; lamp: (typeof lamps)[number] | undefined; white: boolean }[] = [];
  // The white strings go out with the white lights, the coloured ones stay.
  const whiteStrings = { on: true, since: -Infinity, level: uniform(1) };
  const glowing = new Set<THREE.Material>();
  for (const e of emitters) {
    if (!e.perBulb) continue;
    for (const light of e.lights) {
      const at = ignitionAt + new THREE.Vector2(light.position.x, light.position.z).distanceTo(IGNITION_FROM) / IGNITION_SPEED;
      // The ring of bulbs around a lamp's glass belongs to the lamp.
      const lamp = lamps.find((l) => l.at.distanceTo(light.position) < RING);
      const { r, g, b } = light.color;
      bulbs.push({ light, intensity: light.intensity, at, lamp, white: Math.max(r, g, b) - Math.min(r, g, b) < 0.3 });
    }
    glowing.add(e.mesh.material as THREE.Material);
  }
  // The lamps that can be out are the few near the eye: their positions and
  // levels reach the bulbs' glow through these uniforms.
  const nearLamps = Array.from({ length: 4 }, () => ({ at: uniform(new THREE.Vector3(0, -1e4, 0)), level: uniform(1) }));
  for (const material of glowing) {
    const at: Tsl = float(ignitionAt).add(length(positionWorld.xz.sub(vec2(IGNITION_FROM.x, IGNITION_FROM.y))).div(IGNITION_SPEED));
    const d: Tsl = time.sub(at);
    const level = step(0, d).sub(step(0.06, d).mul(step(d, 0.14)).mul(0.85));
    // The renderer copies plain materials into node materials, emissiveNode included.
    // Bulbs within RING of a lamp near the eye glow at that lamp's level.
    let rings: Tsl = float(1);
    for (const { at: lamp, level: lampLevel } of nearLamps) {
      const inside = step(length(positionWorld.sub(lamp)), RING);
      rings = rings.mul(float(1).sub(float(1).sub(lampLevel).mul(inside)));
    }
    if (/White/.test(material.name)) rings = rings.mul(whiteStrings.level);
    (material as THREE.Material & { emissiveNode: Tsl }).emissiveNode = materialEmissive.mul(level).mul(rings);
  }

  const vespa = headlight(bistro);
  if (vespa) {
    scene.add(vespa.light, vespa.light.target);
    allLights.push(vespa.light);
  }
  const vespaState = { on: false, since: -Infinity };

  /** Records a switch of `state` to `on` at `seconds`. */
  const turn = (state: { on: boolean; since: number }, on: boolean, seconds: number) => {
    if (on === state.on) return;
    state.on = on;
    state.since = seconds;
  };
  const across = (at: THREE.Vector3, eye: THREE.Vector3) => Math.hypot(at.x - eye.x, at.z - eye.z);

  return {
    whites(on) {
      turn(wanted, on, clock);
    },
    update(seconds, eye) {
      clock = seconds;
      for (const group of whiteGroups.values()) {
        turn(group, whiteOn(group.seed), seconds);
        const level = sputter(group.on, seconds - group.since, seconds, group.seed);
        group.material.emissiveIntensity = group.glow * level;
        for (const { light, intensity } of group.lights) light.intensity = intensity * level;
      }
      for (const lamp of lamps) {
        const d = across(lamp.lights[0]!.light.position, eye);
        turn(lamp, whiteOn(lamp.seed) && (lamp.on ? d > LAMP_OFF : d > LAMP_ON), seconds);
        const level = sputter(lamp.on, seconds - lamp.since, seconds, lamp.seed);
        lamp.level = level;
        lamp.material.emissiveIntensity = lamp.glow * level;
        for (const { light, intensity } of lamp.lights) light.intensity = intensity * level;
      }
      if (vespa) {
        const d = across(vespa.light.position, eye);
        turn(vespaState, whiteOn(7) && (vespaState.on ? d < VESPA_OFF : d < VESPA_ON), seconds);
        // An old bulb: it sputters on, then trembles a little.
        const t = seconds - vespaState.since;
        const tremble = 0.9 + 0.1 * Math.sin(seconds * 31) * Math.sin(seconds * 7.3);
        const level = vespaState.on ? (t < 1.1 ? (hash(Math.floor(seconds * 18) + 7) < 0.45 ? 0.9 : 0.04) : tremble) : t < 0.3 ? 0.3 : 0;
        vespa.light.intensity = vespa.intensity * level;
        vespa.glass.emissiveIntensity = 40 * level;
      }
      lanterns.forEach((holder, k) => {
        const phase = k * 1.7;
        holder.rotation.set(0.07 * Math.sin(seconds * 1.9 + phase), 0, 0.05 * Math.sin(seconds * 1.3 + phase * 0.6));
      });
      signs.forEach(({ holder, axis }, k) => {
        // Gusts: a slow swell under a quicker sway.
        const gust = 0.5 + 0.5 * Math.sin(seconds * 0.4 + k);
        holder.quaternion.setFromAxisAngle(axis, 0.08 * gust * Math.sin(seconds * 2.3 + k * 2.1));
      });
      for (const f of flicker) {
        const level = neon(seconds, f.seed);
        f.material.emissiveIntensity = f.glow * level;
        for (const { light, intensity } of f.lights) light.intensity = intensity * level;
      }
      time.value = seconds;
      turn(whiteStrings, whiteOn(3), seconds);
      whiteStrings.level.value = sputter(whiteStrings.on, seconds - whiteStrings.since, seconds, 3);
      for (const b of bulbs) b.light.intensity = b.intensity * ignite(seconds - b.at) * (b.lamp?.level ?? 1) * (b.white ? whiteStrings.level.value : 1);
      const byDistance = [...lamps].sort((a, b) => across(a.at, eye) - across(b.at, eye));
      nearLamps.forEach((slot, k) => {
        slot.at.value.copy(byDistance[k]?.at ?? slot.at.value);
        slot.level.value = byDistance[k]?.level ?? 1;
      });
    },
  };
}

/**
 * A spot light in the Vespa's headlight, pointing forward and a little
 * down, and its glass made to glow. Null when the scene has no Vespa.
 */
function headlight(bistro: THREE.Object3D): { light: THREE.SpotLight; intensity: number; glass: THREE.MeshStandardMaterial } | null {
  let glass: THREE.Mesh | null = null;
  let body: THREE.Mesh | null = null;
  bistro.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const name = (mesh.material as THREE.Material).name;
    if (name === 'Vespa_Headlight') glass = mesh;
    if (name === 'Vespa') body = mesh;
  });
  if (!glass || !body) return null;
  const lamp = new THREE.Box3().setFromObject(glass).getCenter(new THREE.Vector3());
  const centre = new THREE.Box3().setFromObject(body).getCenter(new THREE.Vector3());
  const forward = new THREE.Vector3(lamp.x - centre.x, 0, lamp.z - centre.z).normalize();
  forward.y = -0.25;
  forward.normalize();
  const material = (glass as THREE.Mesh).material as THREE.MeshStandardMaterial;
  material.emissive.set(0xfff0d0);
  material.emissiveIntensity = 0;
  const intensity = 600;
  const light = new THREE.SpotLight(0xfff6e8, 0, 18, 0.36, 0.35, 2);
  // Just out of the glass, so the bodywork around it does not shadow it.
  light.position.copy(lamp).addScaledVector(forward, 0.12);
  light.target.position.copy(light.position).add(forward);
  light.castShadow = true;
  light.userData.sourceRadius = 0.03;
  return { light, intensity, glass: material };
}
