import { Matrix4, Vector3, type PerspectiveCamera, type Sphere } from 'three/webgpu';

/**
 * The six faces of an omni light's shadow, as forward and up axes. A face
 * camera looks along `forward` with `up` up and `forward × up` to the right,
 * so a direction `d` lands at `(d·right, d·up) / (d·forward)` in its clip
 * space. The shader samples with the same axes (`cubeLookup`).
 */
export const FACES: readonly { forward: Vector3; up: Vector3; right: Vector3 }[] = [
  [new Vector3(1, 0, 0), new Vector3(0, 1, 0)],
  [new Vector3(-1, 0, 0), new Vector3(0, 1, 0)],
  [new Vector3(0, 1, 0), new Vector3(0, 0, -1)],
  [new Vector3(0, -1, 0), new Vector3(0, 0, 1)],
  [new Vector3(0, 0, 1), new Vector3(0, 1, 0)],
  [new Vector3(0, 0, -1), new Vector3(0, 1, 0)],
].map(([forward, up]) => ({ forward: forward!, up: up!, right: new Vector3().crossVectors(forward!, up!) }));

/** The face a direction from the light falls on: its major axis and sign. */
export function faceOf(d: Vector3): number {
  const [x, y, z] = [Math.abs(d.x), Math.abs(d.y), Math.abs(d.z)];
  if (x >= y && x >= z) return d.x > 0 ? 0 : 1;
  if (y >= z) return d.y > 0 ? 2 : 3;
  return d.z > 0 ? 4 : 5;
}

/** Widest angle between a face's forward axis and a direction it sees: its corners. */
const FACE_REACH = Math.acos(1 / Math.sqrt(3));

/**
 * Whether `face` can see any direction within `angle` of `axis` (unit
 * length): the face's view fits in a cone of `FACE_REACH` around its
 * forward axis, so the two cones overlap when their axes are closer than
 * the sum of their angles. It may keep a face that sees none of the cone,
 * never drop one that does.
 */
export function faceSeesCone(face: number, axis: Vector3, angle: number): boolean {
  const between = Math.acos(Math.min(1, Math.max(-1, axis.dot(FACES[face]!.forward))));
  return between < angle + FACE_REACH;
}

/** The faces that may see some of the cone, one bit each (`faceSeesCone`). */
export function facesSeeingCone(axis: Vector3, angle: number): number {
  let mask = 0;
  for (let face = 0; face < FACES.length; face++) if (faceSeesCone(face, axis, angle)) mask |= 1 << face;
  return mask;
}

const _toward = new Vector3();

/**
 * Of the faces in `among`, those of a light at `from` reaching `range` that
 * `sphere` may cross: the faces seeing the cone the sphere fills from the
 * light, all of `among` when the light is inside it, none when it is out of
 * range.
 */
export function facesCrossedBy(sphere: Sphere, from: Vector3, range: number, among: number): number {
  const distance = sphere.center.distanceTo(from);
  if (distance - sphere.radius >= range) return 0;
  if (distance <= sphere.radius) return among;
  return facesSeeingCone(_toward.subVectors(sphere.center, from).divideScalar(distance), Math.asin(sphere.radius / distance)) & among;
}

/** The lowest face in a mask that is not empty. */
export const lowestFace = (mask: number): number => 31 - Math.clz32(mask & -mask);

export function countFaces(mask: number): number {
  let n = 0;
  for (; mask !== 0; mask &= mask - 1) n++;
  return n;
}

/** Where `d` lands on `face`, as `[0, 1]` coordinates with rows going down. */
export function faceUv(d: Vector3, face: number): [number, number] {
  const { forward, up, right } = FACES[face]!;
  const depth = d.dot(forward);
  return [(d.dot(right) / depth) * 0.5 + 0.5, 0.5 - (d.dot(up) / depth) * 0.5];
}

const _basis = new Matrix4();
const _back = new Vector3();

/**
 * Points `camera` at `face` of a light at `position`, with a 90° square
 * frustum. `lodScale` divides the distances `THREE.LOD` measures from it
 * (its `zoom`, set once the projection is made, which it would narrow).
 */
export function placeFaceCamera(camera: PerspectiveCamera, position: Vector3, face: number, near: number, far: number, lodScale = 1): void {
  const { forward, up, right } = FACES[face]!;
  camera.fov = 90;
  camera.aspect = 1;
  camera.near = near;
  camera.far = far;
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  camera.zoom = lodScale;
  _basis.makeBasis(right, up, _back.copy(forward).negate()).setPosition(position);
  camera.matrixAutoUpdate = false;
  camera.matrixWorld.copy(_basis);
  camera.matrix.copy(_basis);
  camera.matrixWorldInverse.copy(_basis).invert();
}
