import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Sphere, Vector3 } from 'three/webgpu';
import { FACES, countFaces, faceOf, faceSeesCone, faceUv, facesCrossedBy, facesSeeingCone, lowestFace, placeFaceCamera } from './cubeFaces.js';

/** Directions long enough to reach past the 0.01 near plane of the faces. */
function randomDirections(count: number): Vector3[] {
  const out: Vector3[] = [];
  while (out.length < count) {
    const d = new Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
    if (d.length() > 0.05) out.push(d);
  }
  return out;
}

describe('cube faces', () => {
  it('pick the face whose camera sees the direction, at the texel the sampler reads', () => {
    const camera = new PerspectiveCamera();
    const light = new Vector3(Math.random() * 10, Math.random() * 10, Math.random() * 10);
    for (const dir of randomDirections(500)) {
      const face = faceOf(dir);
      placeFaceCamera(camera, light, face, 0.01, 100);
      const ndc = light.clone().add(dir).project(camera);
      const [u, v] = faceUv(dir, face);
      expect(Math.abs(ndc.x)).toBeLessThanOrEqual(1 + 1e-5);
      expect(Math.abs(ndc.y)).toBeLessThanOrEqual(1 + 1e-5);
      expect(ndc.z).toBeGreaterThanOrEqual(-1e-5);
      expect(u).toBeCloseTo(ndc.x * 0.5 + 0.5, 5);
      // Texel rows go down from the top of the face.
      expect(v).toBeCloseTo(0.5 - ndc.y * 0.5, 5);
    }
  });

  it('keep the face camera where they placed it when the scene updates its matrices', () => {
    const camera = new PerspectiveCamera();
    const light = new Vector3(1, 2, 3);
    for (let face = 0; face < 6; face++) {
      placeFaceCamera(camera, light, face, 0.01, 100);
      const placed = camera.matrixWorld.clone();
      camera.updateMatrixWorld(true);
      expect(camera.matrixWorld.equals(placed)).toBe(true);
      expect(camera.matrix.equals(placed)).toBe(true);
      expect(new Vector3().setFromMatrixPosition(camera.matrixWorld).equals(light)).toBe(true);
      const forward = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
      expect(forward.distanceTo(FACES[face]!.forward)).toBeLessThan(1e-6);
    }
  });

  it('scale distances for levels of detail without changing the projection', () => {
    const camera = new PerspectiveCamera();
    placeFaceCamera(camera, new Vector3(), 0, 0.1, 10);
    const projection = camera.projectionMatrix.clone();
    placeFaceCamera(camera, new Vector3(), 0, 0.1, 10, 0.25);
    expect(camera.zoom).toBe(0.25);
    expect(camera.projectionMatrix.equals(projection)).toBe(true);
    placeFaceCamera(camera, new Vector3(), 0, 0.1, 10);
    expect(camera.zoom).toBe(1);
    expect(camera.projectionMatrix.equals(projection)).toBe(true);
  });

  it('cover every direction exactly once between them', () => {
    for (const dir of randomDirections(500)) {
      const seen = [0, 1, 2, 3, 4, 5].filter((face) => {
        const [u, v] = faceUv(dir, face);
        return u >= 0 && u <= 1 && v >= 0 && v <= 1 && Number.isFinite(u);
      });
      expect(seen).toContain(faceOf(dir));
    }
  });
});

/** A random direction within `angle` of `axis`. */
function insideCone(axis: Vector3, angle: number): Vector3 {
  const side = new Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).cross(axis).normalize();
  const tilt = Math.random() * angle;
  return axis.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(side, Math.sin(tilt));
}

describe('faces a cone needs', () => {
  const faces = (axis: Vector3, angle: number) => FACES.map((_, f) => faceSeesCone(f, axis, angle)).filter(Boolean).length;

  it('never leave out a face a direction inside the cone falls on', () => {
    for (let k = 0; k < 200; k++) {
      const axis = randomDirections(1)[0]!.normalize();
      const angle = Math.random() * (Math.PI / 2);
      for (let i = 0; i < 50; i++) expect(faceSeesCone(faceOf(insideCone(axis, angle)), axis, angle)).toBe(true);
    }
  });

  it('come to one face for a narrow cone along an axis', () => {
    for (const { forward } of FACES) expect(faces(forward, 0.1)).toBe(1);
  });

  it('grow with the cone', () => {
    const axis = new Vector3(0.3, -1, 0.2).normalize();
    let last = 0;
    for (let angle = 0.05; angle < Math.PI / 2; angle += 0.05) {
      const n = faces(axis, angle);
      expect(n).toBeGreaterThanOrEqual(last);
      last = n;
    }
    expect(last).toBeGreaterThanOrEqual(5);
  });
});

describe('face masks', () => {
  const ALL = (1 << FACES.length) - 1;

  it('hold one bit for each face that sees the cone', () => {
    for (let k = 0; k < 100; k++) {
      const axis = randomDirections(1)[0]!.normalize();
      const angle = Math.random() * Math.PI;
      const mask = facesSeeingCone(axis, angle);
      FACES.forEach((_, face) => expect((mask >> face) & 1).toBe(Number(faceSeesCone(face, axis, angle))));
    }
    expect(facesSeeingCone(new Vector3(0, 1, 0), Math.PI)).toBe(ALL);
  });

  it('give the lowest face and the number of faces', () => {
    for (let mask = 1; mask <= ALL; mask++) {
      const faces = FACES.map((_, face) => face).filter((face) => mask & (1 << face));
      expect(lowestFace(mask)).toBe(faces[0]);
      expect(countFaces(mask)).toBe(faces.length);
    }
    expect(countFaces(0)).toBe(0);
  });

  describe('of the faces a sphere crosses', () => {
    const light = new Vector3(3, -2, 5);
    const at = (direction: Vector3, distance: number, radius: number) => new Sphere(light.clone().addScaledVector(direction, distance), radius);

    it('hold the face every point of the sphere falls on', () => {
      for (let k = 0; k < 200; k++) {
        const direction = randomDirections(1)[0]!.normalize();
        const sphere = at(direction, 2 + Math.random() * 6, 0.1 + Math.random() * 1.5);
        const mask = facesCrossedBy(sphere, light, 20, ALL);
        for (const offset of randomDirections(20)) {
          const point = sphere.center.clone().addScaledVector(offset.normalize(), sphere.radius * Math.random());
          expect((mask >> faceOf(point.sub(light))) & 1).toBe(1);
        }
      }
    });

    it('come to one face for a small sphere along an axis', () => {
      FACES.forEach(({ forward }, face) => expect(facesCrossedBy(at(forward, 5, 0.2), light, 20, ALL)).toBe(1 << face));
    });

    it('are none past the range of the light', () => {
      const direction = new Vector3(1, 0, 0);
      expect(facesCrossedBy(at(direction, 10, 1), light, 9, ALL)).toBe(0);
      expect(facesCrossedBy(at(direction, 10, 1), light, 9.5, ALL)).not.toBe(0);
    });

    it('are all of them for a sphere around the light', () => {
      expect(facesCrossedBy(at(new Vector3(0, 0, 1), 0.5, 1), light, 20, ALL)).toBe(ALL);
    });

    it('stay within the faces asked for', () => {
      const only = 0b001100;
      expect(facesCrossedBy(at(new Vector3(1, 0, 0), 5, 0.2), light, 20, only)).toBe(0);
      expect(facesCrossedBy(at(new Vector3(0, 0, 1), 0.5, 1), light, 20, only)).toBe(only);
    });
  });
});
