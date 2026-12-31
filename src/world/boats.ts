import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { chainOnBeforeCompile } from '../render/shaders';
import { CLIMATE } from '../render/climate';

type Paint = readonly [r: number, g: number, b: number];

/** A part in one colour; `lit` shines at night */
function part(g: THREE.BufferGeometry, [r, gr, b]: Paint, lit = 0) {
  const flat = g.index ? g.toNonIndexed() : g;
  flat.deleteAttribute('uv');
  flat.computeVertexNormals();
  const n = flat.attributes.position.count;
  const color = new Float32Array(n * 3), glow = new Float32Array(n).fill(lit);
  for (let i = 0; i < n; i++) color.set([r, gr, b], i * 3);
  flat.setAttribute('color', new THREE.BufferAttribute(color, 3));
  flat.setAttribute('aGlow', new THREE.BufferAttribute(glow, 1));
  return flat;
}
const box = (w: number, h: number, l: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, l).translate(x, y, z);

/** A hull that comes to a point in front. @param plan half widths from stern to bow at even steps, share of the whole */
function hull(long: number, wide: number, low: number, high: number, plan: number[], sheer: number) {
  const p: number[] = [];
  const at = (k: number, s: number, y: number): [number, number, number] => {
    const t = k / (plan.length - 1);
    return [s * plan[k] * wide * 0.5 * (y < 0 ? 0.72 : 1), y < 0 ? low : high + sheer * Math.max(0, t * 2 - 1) ** 2, (t - 0.5) * long - (y < 0 ? t * long * 0.04 : 0)];
  };
  const quad = (a: number[], b: number[], c: number[], d: number[]) => p.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (let k = 0; k + 1 < plan.length; k++) {
    quad(at(k, 1, -1), at(k + 1, 1, -1), at(k + 1, 1, 1), at(k, 1, 1));
    quad(at(k, -1, 1), at(k + 1, -1, 1), at(k + 1, -1, -1), at(k, -1, -1));
    quad(at(k, 1, 1), at(k + 1, 1, 1), at(k + 1, -1, 1), at(k, -1, 1));
  }
  quad(at(0, -1, -1), at(0, 1, -1), at(0, 1, 1), at(0, -1, 1));
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
}

/** One of the old barges people live on along the quays of Paris, 29 m */
function barge() {
  const black: Paint = [0.02, 0.022, 0.026], green: Paint = [0.03, 0.11, 0.08], white: Paint = [0.72, 0.7, 0.64], glass: Paint = [0.03, 0.035, 0.04], wood: Paint = [0.22, 0.11, 0.05];
  const parts = [
    part(hull(29, 5, -0.7, 1.05, [0.7, 0.94, 1, 1, 1, 1, 1, 0.98, 0.86, 0.5, 0.06], 0.7), black),
    part(hull(29.1, 5.08, 0.86, 1.12, [0.7, 0.94, 1, 1, 1, 1, 1, 0.98, 0.86, 0.5, 0.06], 0.7), white),
    part(box(3.9, 0.95, 15.5, 0, 1.5, 1.2), green),
    part(box(4.05, 0.08, 15.7, 0, 2.0, 1.2), white),
    part(box(3, 2.1, 3.1, 0, 2.05, -9.4), white),
    part(box(3.3, 0.1, 3.5, 0, 3.15, -9.4), wood),
    part(box(3.06, 0.8, 2.6, 0, 2.55, -9.4), glass, 1),
    part(box(2.5, 0.8, 3.16, 0, 2.55, -9.4), glass, 1),
    part(new THREE.CylinderGeometry(0.05, 0.07, 4.2, 6).translate(0, 3.4, 10.4), wood),
  ];
  for (let i = 0; i < 6; i++) parts.push(part(box(3.96, 0.42, 0.95, 0, 1.55, -5 + i * 2.5), glass, i % 3 === 1 ? 0 : 1));
  // Flower boxes on the roof
  for (let i = 0; i < 4; i++) parts.push(part(box(0.5, 0.32, 1.2, i % 2 ? 1.2 : -1.2, 2.2, -4 + i * 3.4), wood), part(new THREE.IcosahedronGeometry(0.42, 0).scale(0.8, 0.8, 1.6).translate(i % 2 ? 1.2 : -1.2, 2.5, -4 + i * 3.4), [0.06, 0.17, 0.05]));
  return mergeGeometries(parts)!;
}

/** A small sailing yacht, 9 m */
function yacht() {
  const white: Paint = [0.82, 0.83, 0.84], sail: Paint = [0.92, 0.91, 0.87], navy: Paint = [0.03, 0.06, 0.16], metal: Paint = [0.5, 0.52, 0.55];
  const parts = [
    part(hull(9, 2.8, -0.5, 0.85, [0.62, 0.86, 1, 0.98, 0.82, 0.48, 0.03], 0.25), white),
    part(hull(9.03, 2.84, 0.5, 0.62, [0.62, 0.86, 1, 0.98, 0.82, 0.48, 0.03], 0.25), navy),
    part(box(1.5, 0.42, 3.2, 0, 1.08, 0.7), white),
    part(box(1.54, 0.16, 2.2, 0, 1.12, 0.7), navy, 1),
    part(new THREE.CylinderGeometry(0.05, 0.07, 11, 6).translate(0, 6.2, 0.9), metal),
    part(new THREE.CylinderGeometry(0.045, 0.045, 3.9, 5).rotateX(Math.PI / 2).translate(0, 1.85, -1.1), metal),
  ];
  // Sails, with the wind in them
  const cloth = (corner: [number, number, number][], belly: number) => {
    const p: number[] = [];
    const [a, b, c] = corner.map((v) => new THREE.Vector3(...v));
    const n = 5;
    const at = (i: number, j: number) => {
      const [u, v] = [i / n, j / n];
      const q = a.clone().addScaledVector(b.clone().sub(a), u * (1 - v)).addScaledVector(c.clone().sub(a), v);
      q.x += belly * Math.sin(Math.PI * u) * (1 - v) * (0.4 + v);
      return [q.x, q.y, q.z];
    };
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) p.push(...at(i, j), ...at(i + 1, j), ...at(i + 1, j + 1), ...at(i, j), ...at(i + 1, j + 1), ...at(i, j + 1));
    return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  };
  parts.push(part(cloth([[0, 1.95, 0.8], [0.5, 1.95, -3], [0, 11.4, 0.85]], 0.7), sail), part(cloth([[0, 1.2, 4.2], [0.6, 1.4, 0.5], [0, 10.2, 1]], 0.8), sail));
  return mergeGeometries(parts)!;
}

export interface Berth { x: number; z: number; heading: number }

/** Boats that lie at the quay or sail along the coast, and rock on the same waves that are seen */
export class Boats {
  readonly mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly boats: Berth[];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly p = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);

  constructor(private readonly sailing: boolean, berths: Berth[], private readonly level: number, private readonly wave: (x: number, z: number) => number, private readonly covers: (x: number, z: number) => boolean, private readonly sails: THREE.Vector4[] = []) {
    this.boats = berths;
    if (sailing) for (const b of berths) sails.push(new THREE.Vector4(b.x, b.z, 0, 0));
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide });
    chainOnBeforeCompile(material, 'boats', (shader) => {
      shader.uniforms.uBoatNight = CLIMATE.uNight;
      shader.vertexShader = `attribute float aGlow;\nvarying float vGlow;\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
      shader.fragmentShader = `uniform float uBoatNight;\nvarying float vGlow;\n${shader.fragmentShader}`.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vGlow * uBoatNight * vec3( 0.85, 0.5, 0.2 );');
    });
    this.mesh = new THREE.InstancedMesh(sailing ? yacht() : barge(), material, berths.length);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.receiveShadow = true;
    const color = new THREE.Color();
    // Half of the barges are painted another colour
    berths.forEach((_, i) => this.mesh.setColorAt(i, sailing || i % 3 ? color.setRGB(1, 1, 1) : color.setRGB(1, 0.86, 0.72)));
  }

  update(dt: number, wind: number) {
    const { boats, mesh, sailing, wave } = this;
    const long = sailing ? 3 : 9;
    for (let i = 0; i < boats.length; i++) {
      const b = boats[i];
      const [s, c] = [Math.sin(b.heading), Math.cos(b.heading)];
      if (sailing) {
        const pace = 1.6 + 1.3 * wind, v = pace * dt;
        // Goes about when it comes near the shore
        if (!this.covers(b.x + s * 90, b.z + c * 90)) b.heading += dt * 0.16 * (i % 2 ? 1 : -1);
        b.x += s * v;
        b.z += c * v;
        // The water draws what they leave behind them
        this.sails[i].set(b.x, b.z, s * pace, c * pace);
      }
      const bow = wave(b.x + s * long, b.z + c * long), stern = wave(b.x - s * long, b.z - c * long);
      const left = wave(b.x + c * 1.8, b.z - s * 1.8), right = wave(b.x - c * 1.8, b.z + s * 1.8);
      const calm = sailing ? 1 : 0.35;
      this.e.set(Math.atan2(stern - bow, 2 * long), b.heading, Math.atan2(left - right, 3.6) * calm * 0.7 + (sailing ? 0.05 + 0.09 * wind : 0));
      this.m.compose(this.p.set(b.x, this.level + ((bow + stern) / 2) * calm, b.z), this.q.setFromEuler(this.e), this.one).toArray(mesh.instanceMatrix.array, i * 16);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}

/** What stands in the river on a map is no house but a boat. @param ring its outline, x and z in turn */
export function mooring(ring: readonly number[]): Berth {
  let [x0, x1, z0, z1, long, heading] = [Infinity, -Infinity, Infinity, -Infinity, 0, 0];
  for (let i = 0; i < ring.length; i += 2) {
    const [x, z] = [ring[i], ring[i + 1]], j = (i + 2) % ring.length, [dx, dz] = [ring[j] - x, ring[j + 1] - z], l = Math.hypot(dx, dz);
    [x0, x1, z0, z1] = [Math.min(x0, x), Math.max(x1, x), Math.min(z0, z), Math.max(z1, z)];
    if (l > long) [long, heading] = [l, Math.atan2(dx, dz)];
  }
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, heading };
}

/** Places along walls where a long boat fits. @param bounds x0, z0, x1, z1. @param taken where boats lie already */
export function berthsAlong(covers: (x: number, z: number) => boolean, bounds: readonly number[], most: number, taken: readonly Berth[] = [], seed = 7): Berth[] {
  const found = [...taken];
  let s = seed;
  const random = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  for (let t = 0; t < 9000 && found.length < most; t++) {
    const x = bounds[0] + random() * (bounds[2] - bounds[0]), z = bounds[1] + random() * (bounds[3] - bounds[1]);
    if (!covers(x, z)) continue;
    // The nearest wall, felt for in all directions
    let [near, way] = [9, 0];
    for (let a = 0; a < 24; a++) for (let d = 1; d < near; d += 0.5) if (!covers(x + Math.sin(a * 0.2618) * d, z + Math.cos(a * 0.2618) * d)) { near = d; way = a * 0.2618; break; }
    if (near >= 9 || near < 3) continue;
    const heading = way + Math.PI / 2;
    const [bx, bz] = [x + Math.sin(way) * (near - 3.4), z + Math.cos(way) * (near - 3.4)];
    let fits = true;
    for (let l = -17; l <= 17 && fits; l += 3.4) for (const w of [-2.8, 2.8, 12]) if (!covers(bx + Math.sin(heading) * l - Math.sin(way) * w, bz + Math.cos(heading) * l - Math.cos(way) * w)) { fits = false; break; }
    // Parallel to the wall over its whole length
    if (fits) for (const l of [-13, 13]) if (covers(bx + Math.sin(heading) * l + Math.sin(way) * 5.5, bz + Math.cos(heading) * l + Math.cos(way) * 5.5)) fits = false;
    if (!fits || found.some((f) => Math.hypot(f.x - bx, f.z - bz) < 36)) continue;
    found.push({ x: bx, z: bz, heading });
  }
  return found;
}

/** Places out at sea, some way off the beach but still to be seen from it */
export function atSea(covers: (x: number, z: number) => boolean, bounds: readonly number[], count: number, seed = 5): Berth[] {
  const found: Berth[] = [];
  let s = seed;
  const random = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  for (let t = 0; t < 4000 && found.length < count; t++) {
    const x = bounds[0] + random() * (bounds[2] - bounds[0]), z = bounds[1] + random() * (bounds[3] - bounds[1]);
    let open = true;
    for (let a = 0; a < 8 && open; a++) open = covers(x + Math.sin(a * 0.785) * 95, z + Math.cos(a * 0.785) * 95);
    if (open && !found.some((f) => Math.hypot(f.x - x, f.z - z) < 70)) found.push({ x, z, heading: random() * 6.283 });
  }
  return found;
}
