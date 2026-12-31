import * as THREE from 'three';

/** What is kept of each: where it lies, how it is turned, its size along its own axes, its colour */
export const STREWN_SIZE = 10;

/**
 * Small things lying about by the hundred thousand, of which only those around the car are drawn. For so many, an object
 * for each would take a hundred megabytes: here they are plain numbers, sorted by map square, and share a single mesh.
 */
export class Strewn {
  readonly mesh: THREE.InstancedMesh;
  /** All of them, square after square */
  private readonly all: Float32Array;
  /** From where to where in `all` each square goes */
  private readonly squares = new Map<string, [from: number, to: number]>();
  private readonly side: number;

  /** @param things STREWN_SIZE numbers for each @param reach how far away they are still drawn, m */
  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, things: ArrayLike<number>, private readonly reach: number) {
    // With squares this large, no more than three by three of them are in reach
    this.side = reach;
    const lists = new Map<string, number[]>();
    for (let i = 0; i < things.length; i += STREWN_SIZE) {
      const key = `${Math.floor(things[i] / this.side)}/${Math.floor(things[i + 2] / this.side)}`;
      const list = lists.get(key);
      if (list) list.push(i); else lists.set(key, [i]);
    }
    this.all = new Float32Array(things.length);
    let to = 0;
    for (const [key, list] of lists) {
      const from = to;
      for (const i of list) for (let k = 0; k < STREWN_SIZE; k++) this.all[to++] = things[i + k];
      this.squares.set(key, [from, to]);
    }
    // The most there can be around the car, which may itself be in a square without any
    const around = new Map<string, number>();
    for (const [key, list] of lists) {
      const [i, j] = key.split('/').map(Number);
      for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) around.set(`${a}/${b}`, (around.get(`${a}/${b}`) ?? 0) + list.length);
    }
    let room = 1;
    for (const there of around.values()) room = Math.max(room, there);
    this.mesh = new THREE.InstancedMesh(geometry, material, room);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.mesh.instanceMatrix.count * 3), 3);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.receiveShadow = true;
    this.mesh.matrixAutoUpdate = false;
    // They lie all around the car
    this.mesh.frustumCulled = false;
  }

  /** Choose those to be drawn, with the car at this spot */
  look(px: number, pz: number) {
    const { all, reach, side, mesh } = this;
    const { instanceMatrix, instanceColor } = mesh;
    const to = instanceMatrix.array, tint = instanceColor!.array, room = instanceMatrix.count;
    const [i, j] = [Math.floor(px / side), Math.floor(pz / side)];
    let n = 0;
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) {
      const square = this.squares.get(`${a}/${b}`);
      if (square) for (let k = square[0]; k < square[1] && n < room; k += STREWN_SIZE) {
        const x = all[k], z = all[k + 2];
        if ((x - px) ** 2 + (z - pz) ** 2 > reach * reach) continue;
        const s = Math.sin(all[k + 3]), c = Math.cos(all[k + 3]), wide = all[k + 4], deep = all[k + 6], m = n * 16;
        to[m] = c * wide;
        to[m + 2] = -s * wide;
        to[m + 5] = all[k + 5];
        to[m + 8] = s * deep;
        to[m + 10] = c * deep;
        to[m + 12] = x;
        to[m + 13] = all[k + 1];
        to[m + 14] = z;
        to[m + 15] = 1;
        for (let o = 0; o < 3; o++) tint[n * 3 + o] = all[k + 7 + o];
        n++;
      }
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (n) for (const attribute of [instanceMatrix, instanceColor!]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, n * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}
