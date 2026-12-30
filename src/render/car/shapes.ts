import * as THREE from 'three';

export type Spot = [x: number, y: number, z: number];

/** Parametric quad-strip surface through at(u, v) for u, v in [0, 1]. */
export function sheet(at: (u: number, v: number) => Spot, nu: number, nv: number, scale: readonly [number, number] = [1, 1]) {
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      pos.push(...at(i / nu, j / nv));
      uv.push((i / nu) * scale[0], (j / nv) * scale[1]);
      if (i < nu && j < nv) {
        const a = j * (nu + 1) + i;
        index.push(a, a + 1, a + nu + 1, a + 1, a + nu + 2, a + nu + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

export const path = (points: Spot[], closed = false) =>
  new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed, 'centripetal');

export const move = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);

/** Put something modelled facing +z, x to its right, in front of the driver: `up` tilts it towards the sky, `turn` to the car's right */
export const facing = (g: THREE.BufferGeometry, x: number, y: number, z: number, up = 0, turn = 0) =>
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-up, Math.PI + turn, 0, 'YXZ')).setPosition(x, y, z));
