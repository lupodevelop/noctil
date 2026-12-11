import * as THREE from 'three/webgpu';
import { float, positionWorld, vec3 } from 'three/tsl';

type Tsl = any; // @types/three types TSL nodes too narrowly for these graphs

/** A part of the sign as the air around it sees it: where its glass is, its colour and how lit it is. */
export interface GlowSource {
  at: THREE.Vector3;
  color: THREE.Color;
  /** A TSL uniform, set each frame. */
  level: Tsl;
}

/**
 * Light the sign sheds on a point of air, roughly: each part as one source
 * at its middle, falling off with the square of the distance. For rain and
 * haze, which noctil does not light (they are unlit and transparent).
 */
function glowAt(sources: readonly GlowSource[], position: Tsl): Tsl {
  let sum: Tsl = vec3(0);
  for (const s of sources) {
    const d: Tsl = position.sub(vec3(s.at.x, s.at.y, s.at.z));
    const tint: Tsl = vec3(s.color.r, s.color.g, s.color.b);
    sum = sum.add(tint.mul(s.level).div(d.dot(d).mul(25).add(0.08)));
  }
  return sum;
}

/** Drops falling through the light; each loop of `period` seconds is the same. */
export class Rain {
  readonly mesh: THREE.InstancedMesh;
  private readonly drops: { x: number; y: number; z: number; tilt: number }[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly speed: number;

  constructor(sources: readonly GlowSource[], count: number, period: number) {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    material.colorNode = glowAt(sources, positionWorld).mul(0.9).add(vec3(0.008, 0.009, 0.012));
    material.fog = false;
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.004, 0.14), material, count);
    this.mesh.frustumCulled = false;
    // Falls a whole number of times a loop, so the loop has no seam.
    const height = 3.8;
    const falls = Math.round(period * 6.5 / height);
    this.speed = (falls * height) / period;
    let seed = 3;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (let i = 0; i < count; i++) this.drops.push({ x: (random() - 0.5) * 7, y: random() * height, z: 0.1 + random() * 3.6, tilt: (random() - 0.5) * 0.05 });
  }

  update(t: number): void {
    const height = 3.8;
    this.drops.forEach((d, i) => {
      const y = ((((d.y - this.speed * t) % height) + height) % height) + 0.05;
      this.matrix.makeRotationZ(0.06 + d.tilt).setPosition(d.x, y, d.z);
      this.mesh.setMatrixAt(i, this.matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Glowing air in front of the sign: a few thin additive slabs lit by `glowAt`. */
export function haze(sources: readonly GlowSource[]): THREE.Group {
  const group = new THREE.Group();
  for (const [z, strength] of [
    [0.1, 0.004],
    [0.35, 0.0025],
  ] as const) {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    material.colorNode = glowAt(sources, positionWorld).mul(strength);
    material.fog = false;
    const slab = new THREE.Mesh(new THREE.PlaneGeometry(9, 4.5), material);
    slab.position.set(0, 2, z);
    group.add(slab);
  }
  return group;
}

/** Sparks thrown from a point: each shower is worked out from its start, so replays are the same. */
export class Sparks {
  readonly mesh: THREE.InstancedMesh;
  readonly light = new THREE.PointLight(0xffb060, 0, 2.5, 2);
  private readonly matrix = new THREE.Matrix4();

  constructor(
    private readonly from: THREE.Vector3,
    private readonly count = 28,
  ) {
    const material = new THREE.MeshBasicNodeMaterial({ blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
    material.colorNode = vec3(1, 0.62, 0.25).mul(float(14));
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.003, 0.003, 0.03), material, count);
    this.mesh.frustumCulled = false;
    this.light.position.copy(from).add(new THREE.Vector3(0, 0, 0.05));
  }

  /** Poses the shower that started `age` seconds ago, with `seed` for its paths; none past its life. */
  update(age: number, seed: number): void {
    const life = 0.9;
    let shown = 0;
    if (age >= 0 && age < life) {
      for (let i = 0; i < this.count; i++) {
        const h = (k: number) => {
          let x = Math.imul((seed * 131 + i * 7919 + k * 104729) ^ 0x9e3779b9, 0x85ebca6b);
          x ^= x >>> 13;
          return ((Math.imul(x, 0xc2b2ae35) >>> 0) % 10000) / 10000;
        };
        const t = age * (0.6 + h(0) * 0.6);
        if (t > life * h(1) + 0.2) continue;
        const v = new THREE.Vector3((h(2) - 0.5) * 2.4, h(3) * 1.4, 0.4 + h(4) * 1.2);
        const p = this.from.clone().addScaledVector(v, t);
        p.y -= 4.9 * t * t;
        // Each spark drawn as a streak along its motion.
        const velocity = v.clone().setY(v.y - 9.8 * t).normalize();
        this.matrix.lookAt(new THREE.Vector3(), velocity, new THREE.Vector3(0, 1, 0)).setPosition(p);
        this.mesh.setMatrixAt(shown++, this.matrix);
      }
    }
    this.mesh.count = shown;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.light.intensity = age >= 0 && age < 0.35 ? 0.6 * (1 - age / 0.35) * (0.6 + 0.4 * Math.sin(age * 90)) : 0;
  }
}
