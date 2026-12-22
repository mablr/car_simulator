import * as THREE from 'three';
import type { Bodywork } from '../physics/bodywork';

const NEIGHBOURS = 8;

interface Skin {
  geometry: THREE.BufferGeometry;
  rest: Float32Array;
  normals: Float32Array;
  nodes: Uint16Array;
  weights: Float32Array;
}

/** Makes visible meshes follow the crush nodes of the physics model. */
export class Deformer {
  private readonly skins: Skin[] = [];
  private seen = 0;

  constructor(private readonly body: Bodywork, private readonly cgHeight: number) {}

  /** Tie each vertex of a mesh, which must sit untransformed in the shell, to its nearest nodes. */
  bind(mesh: THREE.Mesh) {
    const { geometry } = mesh;
    mesh.frustumCulled = false;

    const rest = (geometry.attributes.position.array as Float32Array).slice();
    const count = rest.length / 3;
    const nodes = new Uint16Array(count * NEIGHBOURS);
    const weights = new Float32Array(count * NEIGHBOURS);
    const shell = this.body.nodes.flatMap(({ core, rest: { x, y, z } }, k) => (core ? [] : [{ x, y: y + this.cgHeight, z, k }]));
    // The nearest nodes of the vertex at hand, closest first, and one more
    const near = new Uint16Array(NEIGHBOURS + 1);
    const far = new Float64Array(NEIGHBOURS + 1);
    for (let i = 0; i < count; i++) {
      const [x, y, z] = [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]];
      far.fill(Infinity);
      for (const n of shell) {
        const d = (n.x - x) ** 2 + (n.y - y) ** 2 + (n.z - z) ** 2;
        if (d >= far[NEIGHBOURS]) continue;
        let k = NEIGHBOURS;
        for (; k > 0 && far[k - 1] > d; k--) {
          far[k] = far[k - 1];
          near[k] = near[k - 1];
        }
        far[k] = d;
        near[k] = n.k;
      }
      // Weights reach zero at the first node left out, so the surface stays continuous.
      const edge = Math.sqrt(far[NEIGHBOURS]);
      let sum = 0;
      for (let k = 0; k < NEIGHBOURS; k++) sum += weights[i * NEIGHBOURS + k] = (1 - Math.sqrt(far[k]) / edge) ** 2 + 1e-6;
      for (let k = 0; k < NEIGHBOURS; k++) {
        weights[i * NEIGHBOURS + k] /= sum;
        nodes[i * NEIGHBOURS + k] = near[k];
      }
    }
    this.skins.push({ geometry, rest, normals: (geometry.attributes.normal.array as Float32Array).slice(), nodes, weights });
  }

  /** Returns true when the shape changed. */
  update() {
    if (this.seen === this.body.version) return false;
    this.seen = this.body.version;
    const offsets = this.body.nodes.map((n) => n.offset);
    const intact = offsets.every((o) => o.lengthSq() === 0);
    for (const s of this.skins) {
      const position = s.geometry.attributes.position as THREE.BufferAttribute;
      const out = position.array as Float32Array;
      if (intact) {
        out.set(s.rest);
        (s.geometry.attributes.normal.array as Float32Array).set(s.normals);
        s.geometry.attributes.normal.needsUpdate = true;
      } else {
        for (let i = 0; i < out.length / 3; i++) {
          let dx = 0;
          let dy = 0;
          let dz = 0;
          for (let k = i * NEIGHBOURS; k < (i + 1) * NEIGHBOURS; k++) {
            const o = offsets[s.nodes[k]];
            const w = s.weights[k];
            dx += o.x * w;
            dy += o.y * w;
            dz += o.z * w;
          }
          const x = s.rest[i * 3];
          const y = s.rest[i * 3 + 1];
          const z = s.rest[i * 3 + 2];
          // Buckling: folds across the panel, growing with the crush
          const fold = Math.min(Math.hypot(dx, dy, dz) * 0.13, 0.04);
          const wave =
            fold * (Math.sin(z * 31 + x * 9 + 2 * Math.sin(x * 13 + y * 7)) * 0.65 + Math.sin(x * 37 - y * 29 + z * 17) * 0.35);
          out[i * 3] = x + dx + s.normals[i * 3] * wave;
          out[i * 3 + 1] = y + dy + s.normals[i * 3 + 1] * wave;
          out[i * 3 + 2] = z + dz + s.normals[i * 3 + 2] * wave;
        }
        s.geometry.computeVertexNormals();
      }
      position.needsUpdate = true;
    }
    return true;
  }
}
