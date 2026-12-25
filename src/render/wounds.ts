import * as THREE from 'three';
import { chainOnBeforeCompile } from './shaders';

/** Pictures side by side in the texture: scuffs, deep scratches, chips, flakes, crater, and a second crater */
export const CELLS = 6;
export const SCUFF = 0, SCRATCH = 1, CHIP = 2, SPALL = 3, CRATER = 4;

const TABLE = Float32Array.from({ length: 4096 }, (_, i) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); });
/** Smooth noise, 0 to 1 */
function noise(x: number, y: number) {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  let [u, v] = [x - i, y - j];
  u *= u * (3 - 2 * u);
  v *= v * (3 - 2 * v);
  const at = (a: number, b: number) => TABLE[((a & 63) << 6) | (b & 63)];
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
}
const clamp = (x: number) => Math.min(1, Math.max(0, x));

/** Stone breaks in flat faces that meet at blunt edges: triangles between points of random height, 0 to 1 */
function facet(x: number, y: number) {
  const [a, b] = [x + 0.5 * noise(x * 0.9 + 3, y * 0.9) + 0.4 * y, y + 0.5 * noise(y * 0.9 + 9, x * 0.9)];
  const [i, j] = [Math.floor(a), Math.floor(b)];
  const [u, v] = [a - i, b - j];
  const at = (m: number, n: number) => TABLE[((m & 63) << 6) | (n & 63)];
  const [low, high] = [at(i, j), at(i + 1, j + 1)];
  return u > v ? low * (1 - u) + at(i + 1, j) * (u - v) + high * v : low * (1 - v) + at(i, j + 1) * (v - u) + high * u;
}

/** How deep, 0 to 1, and how much of it shows, at a point of a picture; x and y from -1 to 1 */
function hurt(cell: number, x: number, y: number, wood: boolean): [deep: number, seen: number, shade: number] {
  // Wood splits along the grain
  const [sx, sy] = wood ? [1.9, 0.45] : [1, 1];
  const n = 0.72 * noise(x * 3 * sx + 9 * cell + 20, y * 3 * sy + 20) + 0.28 * noise(x * 8 * sx + 40, y * 8 * sy + 9 * cell + 40);
  const r = Math.hypot(x, y);
  if (cell <= SCRATCH) {
    const ends = clamp((1 - Math.abs(x)) * 3.5) * clamp((1 - Math.abs(y)) * 2.5);
    const line = noise(y * (cell ? 13 : 24) + 0.25 * noise(x * 3 + 30, 7), x * 1.1 + 5 + cell * 9);
    const patchy = clamp(1.7 * noise(x * 5 + 11, y * 3 + 31));
    const d = clamp((line - (cell ? 0.55 : 0.6)) * 6) * ends * patchy;
    return [d * (cell ? 0.55 : 0.12), d * (cell ? 0.95 : 0.6), 0];
  }
  if (cell === CHIP) {
    const d = clamp((noise(x * 6 * sx + 33, y * 6 * sy + 12) - 0.5 - 0.42 * r * r) * 5);
    return [d * (0.3 + 0.35 * n), clamp(d * 4), 0];
  }
  // Straight breaks from corner to corner, with a little grit along them
  const turn = Math.atan2(y, x) / (2 * Math.PI) + 0.5;
  const sides = cell === SPALL ? 9 : 13;
  const k = Math.floor(turn * sides);
  const reach = (n: number) => (cell === SPALL ? 0.5 : 0.56) + 0.46 * (TABLE[(n % sides) + cell * 40] - 0.35);
  const edge = reach(k) + (reach(k + 1) - reach(k)) * (turn * sides - k) + (wood ? 0.5 : 0.22) * (n - 0.5) + (wood ? 0 : 0.16 * (noise(x * 13 + 5, y * 13 + 70) - 0.5));
  const d = clamp((edge - r) * (cell === SPALL ? 3 : 2.2));
  let seen = clamp((edge - r) * 40);
  let deep = seen ? 0.2 + 0.5 * d + (wood ? 0.5 : 1.1) * (facet(x * (wood ? 5 : 3.6) + cell * 7, y * (wood ? 1.2 : 3.6)) - 0.5) + 0.12 * (n - 0.5) : 0;
  // Smaller flakes have come off all round
  if (!wood && !seen && r < 0.95) {
    const flake = clamp((noise(x * 9 + 50, y * 9 + cell * 6) - 0.7) * 9) * clamp((0.95 - r) * 6);
    if (flake) return [0.35 * flake, clamp(flake * 3), 0.1];
  }
  // It lies in the shadow of its own rim, most of all under the upper one
  const shade = seen * clamp(1 - (edge - r) * (wood ? 5 : 8)) * (0.12 + 0.55 * clamp(y / (r + 0.01)));
  if (cell >= CRATER) {
    const a = Math.atan2(y, x) + 0.35 * (noise(r * 7 + cell * 5, 8) - 0.5);
    const rays = 9;
    const ray = Math.floor(((a + Math.PI) / (2 * Math.PI)) * rays);
    const off = Math.abs((((a + Math.PI) / (2 * Math.PI)) * rays) % 1 - 0.5) * r;
    const long = 0.72 + 0.28 * TABLE[ray + cell * 20];
    const crack = r < long ? clamp((0.03 * (1.1 - r) - off) * 90) : 0;
    if (crack > seen) { seen = crack; deep = Math.max(deep, 0.9); }
  }
  return [clamp(deep), seen, shade];
}

/** Everything a blow can leave on stone or on a trunk, with the relief that goes with it */
export function woundMaterial(wood: boolean) {
  const S = wood ? 96 : 160;
  const W = S * CELLS;
  const deep = new Float32Array(W * S);
  const color = new Uint8Array(W * S * 4);
  const relief = new Uint8Array(W * S * 4);
  for (let j = 0; j < S; j++) for (let i = 0; i < W; i++) {
    const cell = Math.floor(i / S);
    const [x, y] = [(((i % S) + 0.5) / S) * 2 - 1, ((j + 0.5) / S) * 2 - 1];
    const [d, seen, shade] = hurt(cell, x, y, wood);
    const n = j * W + i;
    deep[n] = d;
    const grain = noise(i * (wood ? 0.45 : 0.32), j * (wood ? 0.05 : 0.32));
    const fine = noise(i * 0.08, j * 0.08);
    let rgb: number[];
    if (wood) {
      const v = 0.72 + 0.4 * grain - 0.38 * d;
      rgb = [222 * v, 178 * v, 122 * v];
    } else {
      const v = 0.86 + 0.1 * grain + 0.14 * fine - 0.42 * d;
      rgb = [216 * v, 202 * v, 176 * v];
      // A little paint stays behind where metal rubbed
      if (cell <= SCRATCH && noise(x * 2 + 3, y * 9 + 60) > 0.66) rgb = [86, 104, 138];
    }
    for (let c = 0; c < 3; c++) color[n * 4 + c] = Math.min(255, Math.max(0, rgb[c] * (1 - shade)));
    // Nothing at the rim, or a neighbour would bleed in from afar
    const rim = Math.min(i % S, S - 1 - (i % S), j, S - 1 - j);
    color[n * 4 + 3] = rim < 3 ? 0 : seen * 255;
  }
  for (let j = 0; j < S; j++) for (let i = 0; i < W; i++) {
    const at = (a: number, b: number) => deep[Math.min(S - 1, Math.max(0, b)) * W + Math.min(W - 1, Math.max(0, a))];
    const [dx, dy] = [(at(i + 1, j) - at(i - 1, j)) * 7, (at(i, j + 1) - at(i, j - 1)) * 7];
    const l = Math.hypot(dx, dy, 1);
    // Faces turned to the ground stay darker, whatever the light
    if (!wood) for (let c = 0; c < 3; c++) color[(j * W + i) * 4 + c] *= clamp(0.94 + (0.22 * (dy - 0.4 * dx)) / l);
    const n = (j * W + i) * 4;
    relief[n] = 127.5 + (127.5 * dx) / l;
    relief[n + 1] = 127.5 + (127.5 * dy) / l;
    relief[n + 2] = 127.5 + 127.5 / l;
    relief[n + 3] = 255;
  }
  const texture = (data: Uint8Array<ArrayBuffer>, srgb: boolean) => {
    const t = new THREE.DataTexture(data, W, S);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 4;
    t.needsUpdate = true;
    return t;
  };
  const mat = new THREE.MeshStandardMaterial({ map: texture(color, true), normalMap: texture(relief, false), roughness: 1, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  return chainOnBeforeCompile(mat, 'wounds', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCell;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>\nvMapUv = vec2( ( uv.x + aCell ) / ${CELLS}.0, uv.y );\nvNormalMapUv = vMapUv;`);
  });
}

/** A fixed number of marks in one draw call */
export class Marks {
  readonly mesh: THREE.InstancedMesh;
  private readonly cell: THREE.InstancedBufferAttribute;

  constructor(geometry: THREE.BufferGeometry, wood: boolean, readonly most: number) {
    this.cell = new THREE.InstancedBufferAttribute(new Float32Array(most), 1);
    geometry.setAttribute('aCell', this.cell);
    this.mesh = new THREE.InstancedMesh(geometry, woundMaterial(wood), most);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.matrixAutoUpdate = false;
    this.clear();
  }

  set(i: number, cell: number, m: THREE.Matrix4) {
    this.mesh.setMatrixAt(i, m);
    this.cell.setX(i, cell);
    this.mesh.count = Math.max(this.mesh.count, i + 1);
    this.mesh.visible = true;
    this.mesh.instanceMatrix.needsUpdate = this.cell.needsUpdate = true;
  }

  cellOf(i: number) {
    return this.cell.getX(i);
  }

  hide(i: number) {
    this.mesh.setMatrixAt(i, NOWHERE);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  clear() {
    for (let i = 0; i < this.most; i++) this.mesh.setMatrixAt(i, NOWHERE);
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  dispose() {
    const mat = this.mesh.material as THREE.MeshStandardMaterial;
    mat.map!.dispose();
    mat.normalMap!.dispose();
    mat.dispose();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}
const NOWHERE = new THREE.Matrix4().makeScale(0, 0, 0);

/** The side of a trunk that faces +z, radius 1 and height 1 */
export const sleeve = () => new THREE.CylinderGeometry(1, 1, 1, 14, 1, true, -1.35, 2.7);

/** Which picture suits a blow of so many kJ */
export const stage = (kJ: number) => (kJ < 1.5 ? SCUFF : kJ < 7 ? CHIP : kJ < 35 ? SPALL : CRATER);
