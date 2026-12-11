import * as THREE from 'three/webgpu';

// The camera's flight through the bistro, as a sequence of shots: down from
// above the town, along the main street under the lamps, a full turn in the
// square, past the Vespa, on to the canal and up again. Street-level
// positions lie on a path traced at eye level through free space (raycasts
// against the scene).

interface Shot {
  at: number;
  eye: [number, number, number];
  look: [number, number, number];
}
const SHOTS: Shot[] = [
  // Above the main street, while the string lights come on down it.
  { at: 0, eye: [26, 34, -70], look: [5, 0, -32] },
  { at: 8, eye: [27, 24, -64], look: [5, 0, -30] },
  // Down into it.
  { at: 13, eye: [28, 5, -56], look: [10, 3, -36] },
  // The pharmacy and bookshop signs: neon that stutters, boards that swing.
  { at: 17, eye: [23.5, 2.6, -51], look: [20.3, 4.6, -41.5] },
  { at: 21, eye: [19, 2.8, -44.6], look: [8, 5, -35] },
  // Up at a street lamp as the eye reaches it: it sputters and goes out,
  // and the string lights take over.
  { at: 25, eye: [12.5, 2.4, -38.5], look: [6, 6.3, -34] },
  { at: 29, eye: [8.6, 2.3, -35.2], look: [5.5, 6.5, -33.5] },
  // The facade with the swinging wall lanterns, eyes raised.
  { at: 33, eye: [4.5, 2.0, -27.3], look: [-4, 5.5, -15] },
  // The street lamp: up to its glass, then down to its shadows.
  { at: 38, eye: [-1.5, 2.0, -18.6], look: [-6.8, 6.5, -6.8] },
  { at: 42, eye: [-4.6, 1.8, -14.6], look: [-6.8, 0.6, -8.5] },
  // A full turn in the square, under the lamp, now out, ending towards
  // the Vespa.
  { at: 45, eye: [-8.1, 2.2, -10.6], look: [-18.7, 2.8, -10.6] },
  { at: 48, eye: [-8.1, 2.2, -10.6], look: [-8.1, 3.0, -21.2] },
  { at: 51, eye: [-8.1, 2.2, -10.6], look: [2.5, 2.8, -10.6] },
  { at: 54, eye: [-8.1, 2.2, -10.6], look: [-7.8, 2.0, 0] },
  // The Vespa wakes up as the eye walks to it, and lights the paving.
  { at: 58, eye: [-6.8, 2.9, -5.2], look: [-7.6, 1.2, 0.3] },
  { at: 61, eye: [-6.7, 2.9, -4.9], look: [-9.2, 0.5, -3.0] },
  // Turned towards the canal before setting off.
  { at: 64, eye: [-5.2, 3.0, -2.2], look: [0, 2.8, 6] },
  { at: 68, eye: [-0.84, 3.4, 5.24], look: [8, 2.8, 16] },
  { at: 74, eye: [4, 3.0, 15.8], look: [30, 3, 24] },
  { at: 80, eye: [32.6, 2.4, 25], look: [50, 3, 29] },
  // The lamp by the canal, held at a distance, then up over the square.
  { at: 85, eye: [42, 3.4, 27], look: [56.2, 5.2, 29.3] },
  { at: 91, eye: [44, 20, 26], look: [64, 0, 42] },
  { at: 98, eye: [40, 32, 20], look: [64, 0, 44] },
];

/**
 * Seconds of the tour between which the white lights are out: the walk
 * under the coloured strings, which then light the street alone, until the
 * way to the canal.
 */
export const WHITES_OFF = [62.5, 77] as const;

// Positions and aim points interpolated per shot, so the motion is smooth
// through the keys while each shot keeps its own pace.
export const eyeCurve = new THREE.CatmullRomCurve3(
  SHOTS.map((s) => new THREE.Vector3(...s.eye)),
  false,
  'centripetal',
);
export const lookCurve = new THREE.CatmullRomCurve3(
  SHOTS.map((s) => new THREE.Vector3(...s.look)),
  false,
  'centripetal',
);

/** Curve parameter of second `time`: linear inside each shot. */
export function shotParameter(time: number): number {
  const last = SHOTS.length - 1;
  let k = 0;
  while (k < last - 1 && time >= SHOTS[k + 1]!.at) k++;
  const local = Math.min(1, Math.max(0, (time - SHOTS[k]!.at) / (SHOTS[k + 1]!.at - SHOTS[k]!.at)));
  return (k + local) / last;
}

const SHOTS_SECONDS = SHOTS[SHOTS.length - 1]!.at;
const EASE = 2;
/**
 * Wall-clock length of the tour: it accelerates over its first EASE seconds
 * and slows over its last ones, so it runs EASE seconds longer than its shots.
 */
export const TOUR_SECONDS = SHOTS_SECONDS + EASE;

/** Second of the shots reached `t` seconds into the tour, `t` in [0, TOUR_SECONDS]. */
export function tourTime(t: number): number {
  if (t < EASE) return (t * t) / (2 * EASE);
  if (t > TOUR_SECONDS - EASE) return SHOTS_SECONDS - (TOUR_SECONDS - t) ** 2 / (2 * EASE);
  return t - EASE / 2;
}

const lookAt = new THREE.Vector3();
/** Places `camera` where the tour is at second `time` of its shots. */
export function poseCamera(camera: THREE.Camera, time: number): void {
  const u = shotParameter(time);
  eyeCurve.getPoint(u, camera.position);
  camera.lookAt(lookCurve.getPoint(u, lookAt));
}
