import * as THREE from 'three';
import type { Bodywork } from '../physics/bodywork';
import { late } from './late';

const NEIGHBOURS = 8;

interface Skin {
  /** Which removable panel each triangle belongs to, and the full list of triangles */
  owners: Int8Array;
  index: ArrayLike<number>;
  material: THREE.Material;
  geometry: THREE.BufferGeometry;
  rest: Float32Array;
  normals: Float32Array;
  nodes: Uint16Array;
  weights: Float32Array;
  /** How far each vertex goes in or out where the sheet buckles, -1..1 */
  folds: Float32Array;
}

/** Something inside the shell that follows it, without folds of its own */
interface Trim {
  geometry: THREE.BufferGeometry;
  rest: Float32Array;
  /** Where in `rest` each vertex that moves begins */
  own: Uint32Array;
  slack: Float32Array;
  nodes: Uint16Array;
  weights: Float32Array;
  owners?: Int8Array;
  index: ArrayLike<number>;
}

/** Bare plastic and trim behind the paint */
const LINING = new THREE.MeshStandardMaterial({ color: 0x1c1e21, roughness: 0.75, side: THREE.DoubleSide, flatShading: true });
late(LINING, false);

/**
 * The bodywork is a skin without thickness. Once a panel is off its back shows, so give it one: a second
 * layer `depth` behind the skin, ribbed, coming together at the edges and closed all round.
 * The cut follows whole triangles, so the edge of the skin itself is evened out as well.
 */
export function lining(skin: THREE.BufferGeometry, depth: number) {
  const { position, normal } = skin.attributes;
  const index = skin.index!;
  // Corners that lie on each other count as one
  const ids = new Map<string, number>();
  const at: THREE.Vector3[] = [];
  const out: THREE.Vector3[] = [];
  const same = Array.from({ length: position.count }, (_, i) => {
    const key = [position.getX(i), position.getY(i), position.getZ(i)].map((c) => Math.round(c * 5000)).join();
    let id = ids.get(key);
    if (id === undefined) {
      ids.set(key, (id = at.length));
      at.push(new THREE.Vector3().fromBufferAttribute(position, i));
      out.push(new THREE.Vector3());
    }
    out[id].add(new THREE.Vector3().fromBufferAttribute(normal, i));
    return id;
  });
  const faces: number[] = [];
  const edges = new Map<number, [number, number]>();
  for (let t = 0; t < index.count; t += 3) {
    const f = [0, 1, 2].map((k) => same[index.getX(t + k)]);
    if (f[0] === f[1] || f[1] === f[2] || f[2] === f[0]) continue;
    faces.push(f[0], f[2], f[1]);
    for (let k = 0; k < 3; k++) {
      const [a, b] = [f[k], f[(k + 1) % 3]];
      const key = Math.min(a, b) * at.length + Math.max(a, b);
      // An edge used twice is inside
      if (!edges.delete(key)) edges.set(key, [a, b]);
    }
  }
  const rim = new Set([...edges.values()].flat());
  const beside = new Map([...rim].map((r) => [r, [] as number[]]));
  for (const [a, b] of edges.values()) {
    beside.get(a)!.push(b);
    beside.get(b)!.push(a);
  }
  for (let pass = 0; pass < 4; pass++) {
    const eased = [...beside].map(([r, near]) => near.reduce((sum, k) => sum.add(at[k]), new THREE.Vector3()).divideScalar(near.length).lerp(at[r], 0.4));
    [...beside.keys()].forEach((r, i) => at[r].copy(eased[i]));
  }
  same.forEach((id, i) => { if (rim.has(id)) position.setXYZ(i, at[id].x, at[id].y, at[id].z); });
  const n = at.length;
  const points = new Float32Array((n + rim.size) * 3);
  at.forEach((p, i) => {
    let near = Infinity;
    for (const r of rim) near = Math.min(near, p.distanceToSquared(at[r]));
    const inside = Math.min(1, Math.sqrt(near) / Math.max(0.05, depth));
    const rib = 0.75 + 0.25 * Math.sign(Math.sin(p.x * 42) + Math.sin(p.z * 42) * 0.8);
    const back = 0.012 + (depth - 0.012) * inside * rib;
    p.clone().addScaledVector(out[i].normalize(), -back).toArray(points, i * 3);
  });
  // The rim itself again, to close the gap between the two layers
  const front = new Map([...rim].map((r, k) => [r, n + k]));
  for (const [r, k] of front) at[r].toArray(points, k * 3);
  for (const [a, b] of edges.values()) faces.push(a, b, front.get(b)!, a, front.get(b)!, front.get(a)!);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(points, 3));
  g.setIndex(faces);
  g.computeVertexNormals();
  return g;
}

/**
 * `computeVertexNormals` of three.js, without its detour through objects: this runs in every picture of a crash.
 * Whatever has not moved keeps the normals it was made with, and nothing is turned inside out.
 */
function smooth(at: Float32Array, normal: Float32Array, index: ArrayLike<number>, rest: Float32Array, normals: Float32Array) {
  normal.fill(0);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    if (a === b) continue; // cut out
    const bx = at[b], by = at[b + 1], bz = at[b + 2];
    const ux = at[c] - bx, uy = at[c + 1] - by, uz = at[c + 2] - bz;
    const vx = at[a] - bx, vy = at[a + 1] - by, vz = at[a + 2] - bz;
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    normal[a] += x; normal[a + 1] += y; normal[a + 2] += z;
    normal[b] += x; normal[b + 1] += y; normal[b + 2] += z;
    normal[c] += x; normal[c + 1] += y; normal[c + 2] += z;
  }
  for (let i = 0; i < normal.length; i += 3) {
    const x = normals[i], y = normals[i + 1], z = normals[i + 2];
    let l = Math.sqrt(normal[i] ** 2 + normal[i + 1] ** 2 + normal[i + 2] ** 2);
    if (l < 1e-10 || (at[i] === rest[i] && at[i + 1] === rest[i + 1] && at[i + 2] === rest[i + 2])) {
      normal[i] = x;
      normal[i + 1] = y;
      normal[i + 2] = z;
      continue;
    }
    if (normal[i] * x + normal[i + 1] * y + normal[i + 2] * z < 0) l = -l;
    normal[i] /= l;
    normal[i + 1] /= l;
    normal[i + 2] /= l;
  }
}

/** Makes visible meshes follow the crush nodes of the physics model. */
export class Deformer {
  private readonly skins: Skin[] = [];
  private readonly trims: Trim[] = [];
  /** The nearest nodes of the place at hand, closest first, and one more */
  private readonly near = new Uint16Array(NEIGHBOURS + 1);
  private readonly far = new Float64Array(NEIGHBOURS + 1);
  private readonly nodeOffsets: Float32Array;
  /** Which nodes have moved since the last update */
  private readonly stirred: Uint8Array;
  private readonly shellX: Float32Array;
  private readonly shellY: Float32Array;
  private readonly shellZ: Float32Array;
  private readonly shellK: Uint16Array;
  private seen = 0;
  private wasIntact = true;

  /** @param brittle carbon: it does not fold, and flies to pieces where it is pushed in too far */
  constructor(private readonly body: Bodywork, cgHeight: number, private readonly brittle = false) {
    const all = body.nodes;
    this.nodeOffsets = new Float32Array(all.length * 3);
    this.stirred = new Uint8Array(all.length);
    let shellCount = 0;
    for (let i = 0; i < all.length; i++) if (!all[i].core) shellCount++;
    this.shellX = new Float32Array(shellCount);
    this.shellY = new Float32Array(shellCount);
    this.shellZ = new Float32Array(shellCount);
    this.shellK = new Uint16Array(shellCount);
    for (let i = 0, j = 0; i < all.length; i++) {
      const n = all[i];
      if (n.core) continue;
      this.shellX[j] = n.rest.x;
      this.shellY[j] = n.rest.y + cgHeight;
      this.shellZ[j] = n.rest.z;
      this.shellK[j] = i;
      j++;
    }
  }

  /** Tie each vertex of a mesh, which must sit untransformed in the shell, to its nearest nodes. */
  bind(mesh: THREE.Mesh, owners: Int8Array) {
    const { geometry } = mesh;
    mesh.frustumCulled = false;

    const rest = (geometry.attributes.position.array as Float32Array).slice();
    const count = rest.length / 3;
    const nodes = new Uint16Array(count * NEIGHBOURS);
    const weights = new Float32Array(count * NEIGHBOURS);
    for (let i = 0; i < count; i++) this.tie(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2], nodes, weights, i * NEIGHBOURS);
    const folds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2];
      folds[i] = Math.sin(z * 31 + x * 9 + 2 * Math.sin(x * 13 + y * 7)) * 0.65 + Math.sin(x * 37 - y * 29 + z * 17) * 0.35;
    }
    this.skins.push({ folds, geometry, rest, normals: (geometry.attributes.normal.array as Float32Array).slice(), nodes, weights, owners, index: geometry.index!.array.slice(), material: mesh.material as THREE.Material });
  }

  /**
   * Have a part inside the shell pushed along by it.
   * @param room how much air there is between a place and the shell, m. `userData.owners`: the panel each triangle leaves with
   */
  follow({ geometry, userData }: THREE.Mesh, room: (x: number, y: number, z: number) => number) {
    const rest = (geometry.attributes.position.array as Float32Array).slice();
    const own: number[] = [];
    const slack: number[] = [];
    for (let i = 0; i < rest.length; i += 3) {
      const gap = room(rest[i], rest[i + 1], rest[i + 2]);
      if (gap > 0.4) continue;
      own.push(i);
      // Never quite flat, so that what lies in front of something stays there
      slack.push(gap * 0.85);
    }
    const nodes = new Uint16Array(own.length * NEIGHBOURS);
    const weights = new Float32Array(own.length * NEIGHBOURS);
    own.forEach((i, n) => {
      this.tie(rest[i], rest[i + 1], rest[i + 2], nodes, weights, n * NEIGHBOURS);
    });
    this.trims.push({ geometry, rest, own: Uint32Array.from(own), slack: Float32Array.from(slack), nodes, weights, owners: userData.owners, index: geometry.index!.array.slice() });
  }

  /** The nodes nearest to a place, and how much each of them has to say there */
  private tie(x: number, y: number, z: number, nodes: Uint16Array, weights: Float32Array, base: number) {
    const { shellX, shellY, shellZ, shellK, near, far } = this;
    far.fill(Infinity);
    for (let s = 0; s < shellK.length; s++) {
      const dx = shellX[s] - x;
      const dy = shellY[s] - y;
      const dz = shellZ[s] - z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d >= far[NEIGHBOURS]) continue;
      let k = NEIGHBOURS;
      for (; k > 0 && far[k - 1] > d; k--) {
        far[k] = far[k - 1];
        near[k] = near[k - 1];
      }
      far[k] = d;
      near[k] = shellK[s];
    }
    // Weights reach zero at the first node left out, so the surface stays continuous.
    const edge = Math.sqrt(far[NEIGHBOURS]);
    let sum = 0;
    for (let k = 0; k < NEIGHBOURS; k++) sum += weights[base + k] = (1 - Math.sqrt(far[k]) / edge) ** 2 + 1e-6;
    for (let k = 0; k < NEIGHBOURS; k++) {
      weights[base + k] /= sum;
      nodes[base + k] = near[k];
    }
  }

  /** Returns true when the shape changed. */
  update() {
    if (this.seen === this.body.version) return false;
    this.seen = this.body.version;
    const bodyNodes = this.body.nodes;
    const { nodeOffsets: offsets, stirred } = this;
    let intact = true;
    for (let i = 0; i < bodyNodes.length; i++) {
      const { x, y, z } = bodyNodes[i].offset;
      const at = i * 3;
      stirred[i] = +(Math.fround(x) !== offsets[at] || Math.fround(y) !== offsets[at + 1] || Math.fround(z) !== offsets[at + 2]);
      offsets[at] = x;
      offsets[at + 1] = y;
      offsets[at + 2] = z;
      if (x !== 0 || y !== 0 || z !== 0) intact = false;
    }
    if (intact && this.wasIntact) return true;
    this.wasIntact = intact;
    for (const s of this.skins) {
      const { position, normal } = s.geometry.attributes as Record<string, THREE.BufferAttribute>;
      if (intact) {
        position.array.set(s.rest);
        normal.array.set(s.normals);
      } else if (this.press(s, position.array as Float32Array)) {
        if (this.brittle) this.shatter(s, position.array as Float32Array);
        smooth(position.array as Float32Array, normal.array as Float32Array, s.geometry.index!.array, s.rest, s.normals);
      }
      else continue;
      position.needsUpdate = normal.needsUpdate = true;
    }
    for (const t of this.trims) {
      const { position } = t.geometry.attributes as Record<string, THREE.BufferAttribute>;
      if (intact) position.array.set(t.rest);
      else if (!this.shove(t, position.array as Float32Array)) continue;
      position.needsUpdate = true;
    }
    return true;
  }

  /** Move what follows the shell. Returns whether there was any of it. */
  private shove({ rest, own, slack, nodes, weights }: Trim, out: Float32Array) {
    const { nodeOffsets: offsets, stirred } = this;
    let any = false;
    for (let i = 0, k = 0; i < own.length; i++, k += NEIGHBOURS) {
      let moved = 0;
      for (let j = k; j < k + NEIGHBOURS; j++) moved |= stirred[nodes[j]];
      if (!moved) continue;
      any = true;
      const at = own[i];
      let x = 0, y = 0, z = 0;
      for (let j = k; j < k + NEIGHBOURS; j++) {
        const n = nodes[j] * 3, w = weights[j];
        x += offsets[n] * w;
        y += offsets[n + 1] * w;
        z += offsets[n + 2] * w;
      }
      const pushed = Math.sqrt(x * x + y * y + z * z);
      const share = pushed > slack[i] ? 1 - slack[i] / pushed : 0;
      out[at] = rest[at] + x * share;
      out[at + 1] = rest[at + 1] + y * share;
      out[at + 2] = rest[at + 2] + z * share;
    }
    return any;
  }

  /** Move the vertices whose nodes have moved. Returns whether there were any. */
  private press({ rest, normals, nodes, weights, folds }: Skin, out: Float32Array) {
    const { nodeOffsets: offsets, stirred } = this;
    let any = false;
    for (let i = 0, k = 0; i < folds.length; i++, k += NEIGHBOURS) {
      let moved = 0;
      for (let j = k; j < k + NEIGHBOURS; j++) moved |= stirred[nodes[j]];
      if (!moved) continue;
      any = true;
      let dx = 0, dy = 0, dz = 0;
      for (let j = k; j < k + NEIGHBOURS; j++) {
        const n = nodes[j] * 3, w = weights[j];
        dx += offsets[n] * w;
        dy += offsets[n + 1] * w;
        dz += offsets[n + 2] * w;
      }
      // Buckling: folds across the panel, growing with the crush
      const wave = this.brittle ? 0 : Math.min(Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.13, 0.04) * folds[i];
      const at = i * 3;
      out[at] = rest[at] + dx + normals[at] * wave;
      out[at + 1] = rest[at + 1] + dy + normals[at + 1] * wave;
      out[at + 2] = rest[at + 2] + dz + normals[at + 2] * wave;
    }
    return any;
  }

  /** Leave out the triangles that have been pushed further than they can stand, each a little more or less than the next */
  private shatter({ geometry, rest, folds }: Skin, at: Float32Array) {
    const index = geometry.index!;
    const list = index.array;
    let any = false;
    for (let t = 0; t < list.length; t += 3) {
      const v = list[t];
      if (v === list[t + 1]) continue;
      const i = v * 3;
      const far = (at[i] - rest[i]) ** 2 + (at[i + 1] - rest[i + 1]) ** 2 + (at[i + 2] - rest[i + 2]) ** 2;
      if (far < 0.0081 || far < (0.15 + 0.06 * folds[v] + 0.02 * ((t / 3) % 3)) ** 2) continue;
      list[t] = list[t + 1] = list[t + 2] = 0;
      any = true;
    }
    if (any) index.needsUpdate = true;
  }

  /**
   * Cut a panel out of the bodywork as it is now. The pieces are placed relative to `centre` (shell axes).
   * @param shift how far its middle has been pushed
   * @param spring how much of its shape it takes back once free, 0..1: plastic a lot, metal little
   */
  cut(panel: number, centre: THREE.Vector3, shift: THREE.Vector3, depth: number, spring: number) {
    const pieces: THREE.Mesh[] = [];
    let largest: THREE.BufferGeometry | undefined;
    for (const { geometry, owners } of this.trims) {
      if (!owners?.includes(panel)) continue;
      const index = geometry.index!;
      owners.forEach((owner, t) => {
        if (owner === panel) for (let k = t * 3; k < t * 3 + 3; k++) index.setX(k, 0);
      });
      index.needsUpdate = true;
    }
    for (const { geometry, owners, material, rest } of this.skins) {
      if (!owners.includes(panel)) continue;
      const index = geometry.index!;
      const moved = new Map<number, number>();
      const faces: number[] = [];
      for (let t = 0; t < owners.length; t++) {
        if (owners[t] !== panel || index.getX(t * 3) === index.getX(t * 3 + 1)) continue;
        for (let k = t * 3; k < t * 3 + 3; k++) {
          const v = index.getX(k);
          if (!moved.has(v)) moved.set(v, moved.size);
          faces.push(moved.get(v)!);
          index.setX(k, 0); // a triangle without area is not drawn
        }
      }
      index.needsUpdate = true;
      if (!faces.length) continue;
      const piece = new THREE.BufferGeometry();
      for (const [name, from] of Object.entries(geometry.attributes) as [string, THREE.BufferAttribute][]) {
        const to = new Float32Array(moved.size * from.itemSize);
        for (const [v, i] of moved) for (let c = 0; c < from.itemSize; c++) to[i * from.itemSize + c] = from.getComponent(v, c);
        piece.setAttribute(name, new THREE.BufferAttribute(to, from.itemSize));
      }
      piece.setIndex(faces);
      const at = piece.attributes.position.array as Float32Array;
      for (const [v, i] of moved) for (let c = 0; c < 3; c++) at[i * 3 + c] += (rest[v * 3 + c] + shift.getComponent(c) - at[i * 3 + c]) * spring;
      piece.computeVertexNormals();
      piece.translate(-centre.x, -centre.y, -centre.z);
      if (!largest || faces.length > largest.index!.count) largest = piece;
      const mesh = new THREE.Mesh(piece, material);
      mesh.castShadow = true;
      pieces.push(mesh);
    }
    if (largest && depth) {
      const mesh = new THREE.Mesh(lining(largest, depth), LINING);
      mesh.castShadow = true;
      pieces.push(mesh);
    }
    return pieces;
  }

  /** Put every panel back. */
  mend() {
    for (const { geometry, index } of [...this.skins, ...this.trims]) {
      (geometry.index!.array as Uint32Array).set(index);
      geometry.index!.needsUpdate = true;
    }
  }
}
