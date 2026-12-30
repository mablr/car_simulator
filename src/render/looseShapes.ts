import * as THREE from 'three';
import { chance, HASH_GLSL } from '../random';

/** What lies loose and can be thrown up */
export const STONE = 0;
/** Earth that holds together until it lands */
export const CLOD = 1;
/** A piece of turf with the grass on it */
export const SOD = 2;
/** Wet mud */
export const LUMP = 3;
/** A torn blade of grass */
export const BLADE = 4;

/** Which shapes there are of each: the first of them, and how many. Stones: worn round first, broken ones after them. */
const SHAPES = [[0, 8], [8, 3], [11, 2], [13, 1], [14, 2]] as const;
const ROUND = 4;
const COUNT = 16;
const CORNERS = 18;

/** Corners and faces of an octahedron, each face split in four */
function sphere() {
  const at: number[][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], index: number[] = [];
  const known = new Map<number, number>();
  const between = (a: number, b: number) => {
    const key = Math.min(a, b) * 32 + Math.max(a, b);
    let i = known.get(key);
    if (i === undefined) {
      known.set(key, (i = at.length));
      const m = at[a].map((v, k) => v + at[b][k]), l = Math.hypot(...m);
      at.push(m.map((v) => v / l));
    }
    return i;
  };
  for (const [x, y, z] of [[0, 2, 4], [4, 2, 1], [1, 2, 5], [5, 2, 0], [4, 3, 0], [1, 3, 4], [5, 3, 1], [0, 3, 5]]) {
    const [p, q, r] = [between(x, z), between(z, y), between(y, x)];
    index.push(x, r, p, r, y, q, p, q, z, p, r, q);
  }
  return { at, index };
}
const { at: SPHERE, index: INDEX } = sphere();

/** Corners of one shape, about as large all in all as a ball of radius 1 */
function carve(shape: number) {
  const luck = (n: number) => chance(shape, n, 771);
  const any = (n: number) => {
    const y = luck(n) * 2 - 1, a = luck(n + 1) * 6.283, r = Math.sqrt(1 - y * y);
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  };
  const cuts = Array.from({ length: 7 }, (_, i) => ({ n: any(40 + i * 2), d: 0.48 + 0.4 * luck(80 + i) }));
  const bumps = Array.from({ length: 3 }, (_, i) => any(20 + i * 2));
  const [sod, lump, blade] = [shape >= 11 && shape < 13, shape === 13, shape >= 14];
  const corners = SPHERE.map((u, i) => {
    let r = 1;
    if (shape < ROUND) {
      // Rolled in a river: an egg with a dent or two
      r = 1 + bumps.reduce((sum, b, k) => sum + 0.09 * Math.cos(2.2 * (k + 1) * (u[0] * b[0] + u[1] * b[1] + u[2] * b[2])), 0);
      return [u[0] * r * 1.18, u[1] * r * 0.78, u[2] * r];
    }
    // A thin strip, wide in the middle and bent
    if (blade) return [u[0], 0.012 * Math.sign(u[1]) * Number(Math.abs(u[1]) > 0.1) + (0.16 + 0.2 * luck(1)) * u[0] * u[0], 0.055 * u[2] * (1 - 0.3 * u[0]) + (shape - 14.5) * 0.24 * u[0] * u[0]];
    if (lump) return [u[0] * (1.25 + 0.2 * luck(i)), u[1] * 0.85, u[2] * (0.8 + 0.25 * luck(i + 30))];
    if (sod) {
      // Cut flat above and below, torn all around
      const flat = Math.max(Math.abs(u[1]) / 0.42, Math.hypot(u[0], u[2]));
      r = (1 / flat) * (Math.abs(u[1]) > 0.9 ? 1 : 0.82 + 0.4 * luck(i));
      return [u[0] * r * 1.2, u[1] * r, u[2] * r];
    }
    // Broken off along planes
    for (const { n, d } of cuts) {
      const c = n[0] * u[0] + n[1] * u[1] + n[2] * u[2];
      if (c > 0.05) r = Math.min(r, d / c);
    }
    if (shape >= 8) r = 0.55 * r + 0.3 + 0.32 * luck(i);
    return [u[0] * r * 1.12, u[1] * r * (shape >= 8 ? 0.9 : 0.8), u[2] * r];
  });
  // About its middle, and all of the same weight
  let volume = 0;
  const middle = [0, 0, 0];
  for (let t = 0; t < INDEX.length; t += 3) {
    const [a, b, c] = [corners[INDEX[t]], corners[INDEX[t + 1]], corners[INDEX[t + 2]]];
    const v = (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    volume += v;
    for (let k = 0; k < 3; k++) middle[k] += (v * (a[k] + b[k] + c[k])) / 4;
  }
  const grow = blade ? 1 : Math.cbrt(4.18879 / Math.abs(volume));
  return corners.map((p) => p.map((v, k) => (v - middle[k] / volume) * grow));
}

/** A side a shape can lie on: which way it faces, and how far it is from the middle */
interface Side { n: THREE.Vector3; d: number }

function sides(corners: number[][]) {
  const found: Side[] = [];
  const p = corners.map((c) => new THREE.Vector3(...(c as [number, number, number])));
  const n = new THREE.Vector3(), e = new THREE.Vector3(), f = new THREE.Vector3();
  for (let i = 0; i < CORNERS; i++) for (let j = i + 1; j < CORNERS; j++) for (let k = j + 1; k < CORNERS; k++) {
    n.crossVectors(e.subVectors(p[j], p[i]), f.subVectors(p[k], p[i]));
    if (n.lengthSq() < 1e-8) continue;
    n.normalize();
    let d = n.dot(p[i]);
    if (d < 0) { n.negate(); d = -d; }
    if (p.some((q) => n.dot(q) > d + 1e-3)) continue;
    if (found.some((s) => s.n.dot(n) > 0.9995)) continue;
    // Its weight has to be above it, or it tips over
    const on = p.filter((q) => n.dot(q) > d - 2e-3).map((q) => q.clone().addScaledVector(n, -d));
    const u = new THREE.Vector3(Math.abs(n.x) < 0.8 ? 1 : 0, Math.abs(n.x) < 0.8 ? 0 : 1, 0).cross(n).normalize(), v = new THREE.Vector3().crossVectors(n, u);
    const angles = on.map((q) => Math.atan2(q.dot(v), q.dot(u))).sort((a, b) => a - b);
    const widest = angles.reduce((most, a, m) => Math.max(most, (m ? a - angles[m - 1] : a + 2 * Math.PI - angles[angles.length - 1])), 0);
    if (widest < Math.PI) found.push({ n: n.clone(), d });
  }
  return found;
}

const CARVED = Array.from({ length: COUNT }, (_, shape) => carve(shape));
export const SIDES: readonly Side[][] = CARVED.map(sides);

/** One of the shapes of this kind. @param round for stones, whether water has worn them */
export function shapeOf(kind: number, round: boolean, luck: number) {
  const [first, many] = SHAPES[kind];
  return kind === STONE ? (round ? 0 : ROUND) + Math.floor(luck * ROUND) : first + Math.floor(luck * many);
}

/** How long, high and wide one of them is beside its shape: no two are alike. The shader has the same. */
export function stretch(id: number, shape: number, out: THREE.Vector3) {
  const much = shape < 8 ? 1 : 0.7;
  return out.set(1 + (chance(id, 101) - 0.5) * 0.44 * much, 1 + (chance(id, 102) - 0.5) * 0.44 * much, 1 + (chance(id, 103) - 0.5) * 0.44 * much);
}

/** The corners of a shape */
export const cornersOf = (shape: number) => CARVED[shape];

/** What every one of them is made from: the shader puts its 18 corners where its own shape has them */
export function looseGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(SPHERE.flat(), 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(SPHERE.flat(), 3));
  g.setIndex(INDEX);
  return g;
}

/** Corners of all shapes, a row each: where, and how sharp its edges are; behind them which way each faces, and how deep it lies in a hollow */
export function looseTexture() {
  const data = new Float32Array(CORNERS * 2 * COUNT * 4);
  const n = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  CARVED.forEach((corners, shape) => {
    const normals = corners.map(() => new THREE.Vector3());
    for (let t = 0; t < INDEX.length; t += 3) {
      const [i, j, k] = [INDEX[t], INDEX[t + 1], INDEX[t + 2]];
      a.fromArray(corners[i]); b.fromArray(corners[j]).sub(a); c.fromArray(corners[k]).sub(a);
      n.crossVectors(b, c);
      for (const m of [i, j, k]) normals[m].add(n);
    }
    const sharp = shape < ROUND ? 0.16 : shape < 8 ? 0.94 : shape < 11 ? 0.6 : shape < 13 ? 0.7 : 0.1;
    corners.forEach((p, i) => {
      const o = (shape * CORNERS * 2 + i) * 4;
      data.set([p[0], p[1], p[2], sharp], o);
      normals[i].normalize();
      data.set([normals[i].x, normals[i].y, normals[i].z, 0], o + CORNERS * 4);
    });
  });
  const texture = new THREE.DataTexture(data, CORNERS * 2, COUNT, THREE.RGBAFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

/** `looseCorner`: a corner of a shape in its own axes, stretched as `stretch` does. For vertex shaders. */
export const LOOSE_GLSL = /* glsl */ `
${HASH_GLSL}
uniform highp sampler2D uShapes;
vec3 looseCorner( int id, int shape, out vec3 n, out float sharp ) {
	vec3 k = 1.0 + ( vec3( luck( ivec2( id, 101 ) ), luck( ivec2( id, 102 ) ), luck( ivec2( id, 103 ) ) ) - 0.5 ) * ( shape < 8 ? 0.44 : 0.308 );
	int corner = gl_VertexID % ${CORNERS};
	vec4 p = texelFetch( uShapes, ivec2( corner, shape ), 0 );
	n = normalize( texelFetch( uShapes, ivec2( corner + ${CORNERS}, shape ), 0 ).xyz / k );
	sharp = p.w;
	return p.xyz * k;
}
`;
