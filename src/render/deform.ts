import * as THREE from 'three';
import type { Bodywork } from '../physics/bodywork';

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
}

/** Bare plastic and trim behind the paint */
const LINING = new THREE.MeshStandardMaterial({ color: 0x1c1e21, roughness: 0.75, side: THREE.DoubleSide, flatShading: true });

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

/** Makes visible meshes follow the crush nodes of the physics model. */
export class Deformer {
  private readonly skins: Skin[] = [];
  private readonly nodeOffsets: Float32Array;
  private readonly shellX: Float32Array;
  private readonly shellY: Float32Array;
  private readonly shellZ: Float32Array;
  private readonly shellK: Uint16Array;
  private seen = 0;
  private wasIntact = true;

  constructor(private readonly body: Bodywork, cgHeight: number) {
    const all = body.nodes;
    this.nodeOffsets = new Float32Array(all.length * 3);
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
    const { shellX, shellY, shellZ, shellK } = this;
    const shellLen = shellK.length;
    // The nearest nodes of the vertex at hand, closest first, and one more
    const near = new Uint16Array(NEIGHBOURS + 1);
    const far = new Float64Array(NEIGHBOURS + 1);
    for (let i = 0; i < count; i++) {
      const x = rest[i * 3];
      const y = rest[i * 3 + 1];
      const z = rest[i * 3 + 2];
      far.fill(Infinity);
      for (let s = 0; s < shellLen; s++) {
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
      const base = i * NEIGHBOURS;
      for (let k = 0; k < NEIGHBOURS; k++) {
        const w = (1 - Math.sqrt(far[k]) / edge) ** 2 + 1e-6;
        weights[base + k] = w;
        sum += w;
      }
      const invSum = 1 / sum;
      for (let k = 0; k < NEIGHBOURS; k++) {
        weights[base + k] *= invSum;
        nodes[base + k] = near[k];
      }
    }
    this.skins.push({ geometry, rest, normals: (geometry.attributes.normal.array as Float32Array).slice(), nodes, weights, owners, index: geometry.index!.array.slice(), material: mesh.material as THREE.Material });
  }

  /** Have the next update shape everything again */
  touch() {
    this.seen = -1;
  }

  /** Returns true when the shape changed. */
  update() {
    if (this.seen === this.body.version) return false;
    this.seen = this.body.version;
    const bodyNodes = this.body.nodes;
    const offsets = this.nodeOffsets;
    let intact = true;
    for (let i = 0; i < bodyNodes.length; i++) {
      const o = bodyNodes[i].offset;
      const ox = o.x;
      const oy = o.y;
      const oz = o.z;
      offsets[i * 3] = ox;
      offsets[i * 3 + 1] = oy;
      offsets[i * 3 + 2] = oz;
      if (intact && (ox !== 0 || oy !== 0 || oz !== 0)) intact = false;
    }
    if (intact && this.wasIntact) return true;
    this.wasIntact = intact;
    for (let si = 0; si < this.skins.length; si++) {
      const s = this.skins[si];
      const position = s.geometry.attributes.position as THREE.BufferAttribute;
      const out = position.array as Float32Array;
      if (intact) {
        out.set(s.rest);
        (s.geometry.attributes.normal.array as Float32Array).set(s.normals);
        s.geometry.attributes.normal.needsUpdate = true;
        position.needsUpdate = true;
      } else {
        const { rest, normals, nodes, weights } = s;
        const vCount = out.length / 3;
        let skinDirty = false;
        for (let i = 0; i < vCount; i++) {
          let dx = 0;
          let dy = 0;
          let dz = 0;
          const kEnd = (i + 1) * NEIGHBOURS;
          for (let k = i * NEIGHBOURS; k < kEnd; k++) {
            const n3 = nodes[k] * 3;
            const w = weights[k];
            dx += offsets[n3] * w;
            dy += offsets[n3 + 1] * w;
            dz += offsets[n3 + 2] * w;
          }
          const i3 = i * 3;
          const x = rest[i3];
          const y = rest[i3 + 1];
          const z = rest[i3 + 2];
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq === 0) {
            if (out[i3] !== x || out[i3 + 1] !== y || out[i3 + 2] !== z) {
              out[i3] = x;
              out[i3 + 1] = y;
              out[i3 + 2] = z;
              skinDirty = true;
            }
            continue;
          }
          // Buckling: folds across the panel, growing with the crush
          const fold = Math.min(Math.sqrt(dSq) * 0.13, 0.04);
          const wave =
            fold * (Math.sin(z * 31 + x * 9 + 2 * Math.sin(x * 13 + y * 7)) * 0.65 + Math.sin(x * 37 - y * 29 + z * 17) * 0.35);
          out[i3] = x + dx + normals[i3] * wave;
          out[i3 + 1] = y + dy + normals[i3 + 1] * wave;
          out[i3 + 2] = z + dz + normals[i3 + 2] * wave;
          skinDirty = true;
        }
        if (skinDirty) {
          s.geometry.computeVertexNormals();
          position.needsUpdate = true;
        }
      }
    }
    return true;
  }

  /**
   * Cut a panel out of the bodywork as it is now. The pieces are placed relative to `centre` (shell axes).
   * @param shift how far its middle has been pushed
   * @param spring how much of its shape it takes back once free, 0..1: plastic a lot, metal little
   */
  cut(panel: number, centre: THREE.Vector3, shift: THREE.Vector3, depth: number, spring: number) {
    const pieces: THREE.Mesh[] = [];
    let largest: THREE.BufferGeometry | undefined;
    for (const { geometry, owners, material, rest } of this.skins) {
      if (!owners.includes(panel)) continue;
      const index = geometry.index!;
      const moved = new Map<number, number>();
      const faces: number[] = [];
      for (let t = 0; t < owners.length; t++) {
        if (owners[t] !== panel) continue;
        for (let k = t * 3; k < t * 3 + 3; k++) {
          const v = index.getX(k);
          if (!moved.has(v)) moved.set(v, moved.size);
          faces.push(moved.get(v)!);
          index.setX(k, 0); // a triangle without area is not drawn
        }
      }
      index.needsUpdate = true;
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
    for (const { geometry, index } of this.skins) {
      (geometry.index!.array as Uint32Array).set(index);
      geometry.index!.needsUpdate = true;
    }
  }
}
