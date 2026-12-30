import * as THREE from 'three';
import { chance } from '../random';

/** What a loose piece touches things with, in the axes and the size its shape is drawn in */
export interface Hull {
  /** Points on the drawn surface, three numbers each */
  points: Float32Array;
  /** Outer faces, four numbers each: the way out and how far from the middle. None for thin sheets: nothing rests inside those */
  planes: Float32Array;
  /** Mean of x², y² and z² over its volume: how hard it is to turn */
  moments: [number, number, number];
  /** m³ as drawn */
  volume: number;
}
export interface Shape { geometry: THREE.BufferGeometry; hull: Hull }

/** What a face is: fresh from the break, the old outside, or an edge crushed blunt */
const BROKEN = 0, SKIN = 1, EDGE = 2;
interface Face { n: THREE.Vector3; d: number; kind: number; at: THREE.Vector3[] }

/** A block whose corners lie at half its size */
function block(x: number, y: number, z: number): Face[] {
  const half = [x / 2, y / 2, z / 2], faces: Face[] = [];
  for (let axis = 0; axis < 3; axis++) for (const s of [1, -1]) {
    const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
    const at = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => new THREE.Vector3().setComponent(axis, s * half[axis]).setComponent(u, a * half[u]).setComponent(v, b * s * half[v]));
    faces.push({ n: new THREE.Vector3().setComponent(axis, s), d: half[axis], kind: BROKEN, at });
  }
  return faces;
}

/** Take off everything beyond a plane, and close the cut */
function cut(faces: Face[], n: THREE.Vector3, d: number, kind: number) {
  if (faces.every((f) => f.at.every((p) => p.dot(n) < d + 1e-7))) return faces;
  const rim: THREE.Vector3[] = [], left: Face[] = [];
  for (const f of faces) {
    const at: THREE.Vector3[] = [];
    f.at.forEach((p, i) => {
      const q = f.at[(i + 1) % f.at.length], a = p.dot(n) - d, b = q.dot(n) - d;
      if (a <= 1e-7) at.push(p);
      if (Math.abs(a) <= 1e-7) rim.push(p);
      if ((a < -1e-7 && b > 1e-7) || (a > 1e-7 && b < -1e-7)) {
        // Both faces that share an edge have to come to the very same point
        const [from, to, x, y] = a < b ? [p, q, a, b] : [q, p, b, a];
        const c = from.clone().lerp(to, x / (x - y));
        at.push(c);
        rim.push(c);
      }
    });
    if (at.length > 2) left.push({ ...f, at });
  }
  const own = rim.filter((p, i) => rim.findIndex((q) => q.distanceToSquared(p) < 1e-12) === i);
  if (own.length < 3) return left;
  const middle = own.reduce((m, p) => m.add(p), new THREE.Vector3()).divideScalar(own.length);
  const u = own[0].clone().sub(middle).normalize(), v = new THREE.Vector3().crossVectors(n, u);
  const round = (p: THREE.Vector3) => Math.atan2((p.x - middle.x) * v.x + (p.y - middle.y) * v.y + (p.z - middle.z) * v.z, (p.x - middle.x) * u.x + (p.y - middle.y) * u.y + (p.z - middle.z) * u.z);
  left.push({ n: n.clone(), d, kind, at: own.sort((p, q) => round(p) - round(q)) });
  return left;
}

/** Break the edges: all of what is sharp gets a narrow face of its own */
function blunt(faces: Face[], wide: number, seed: number) {
  const edges: { n: THREE.Vector3; d: number }[] = [];
  for (let i = 0; i < faces.length; i++) for (let j = i + 1; j < faces.length; j++) {
    const both = faces[i].at.filter((p) => faces[j].at.some((q) => q.distanceToSquared(p) < 1e-10));
    const n = faces[i].n.clone().add(faces[j].n);
    if (both.length < 2 || n.lengthSq() < 0.1 || n.lengthSq() > 3.6) continue;
    n.normalize();
    edges.push({ n, d: Math.min(...both.map((p) => p.dot(n))) - wide * (0.35 + 1.3 * chance(seed, i, j + 50)) });
  }
  return edges.reduce((f, { n, d }) => cut(f, n, d, EDGE), faces);
}

/** Move it so that its middle is that of its volume, and find how that is spread */
function settle(faces: Face[]): Pick<Hull, 'moments' | 'volume'> {
  let volume = 0;
  const middle = new THREE.Vector3(), c = new THREE.Vector3(), square = new THREE.Vector3();
  const each = (visit: (v: number, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => void) => {
    for (const { at } of faces) for (let i = 2; i < at.length; i++) visit(c.crossVectors(at[i - 1], at[i]).dot(at[0]) / 6, at[0], at[i - 1], at[i]);
  };
  each((v, a, b, d) => { volume += v; middle.addScaledVector(a, v / 4).addScaledVector(b, v / 4).addScaledVector(d, v / 4); });
  middle.divideScalar(volume);
  for (const p of new Set(faces.flatMap((f) => f.at))) p.sub(middle);
  for (const f of faces) f.d -= f.n.dot(middle);
  each((v, a, b, d) => {
    for (const k of ['x', 'y', 'z'] as const) square[k] += (v / 10) * (a[k] ** 2 + b[k] ** 2 + d[k] ** 2 + a[k] * b[k] + b[k] * d[k] + d[k] * a[k]);
  });
  return { moments: [square.x / volume, square.y / volume, square.z / volume], volume };
}

const _way = new THREE.Vector3();
/** The outermost points of a shape in many directions: it lies on those */
export function outermost(position: ArrayLike<number>, most = 14) {
  const found: number[] = [];
  for (let k = 0; k < most * 2 && found.length < most; k++) {
    // Evenly round the sphere
    const y = 1 - (2 * k + 1) / (most * 2), r = Math.sqrt(1 - y * y), a = k * 2.399963;
    _way.set(Math.cos(a) * r, y, Math.sin(a) * r);
    let best = 0, far = -Infinity;
    for (let i = 0; i < position.length; i += 3) {
      const d = position[i] * _way.x + position[i + 1] * _way.y + position[i + 2] * _way.z;
      if (d > far + 1e-9) { far = d; best = i; }
    }
    if (!found.some((i) => (position[i] - position[best]) ** 2 + (position[i + 1] - position[best + 1]) ** 2 + (position[i + 2] - position[best + 2]) ** 2 < 1e-6)) found.push(best);
  }
  return new Float32Array(found.flatMap((i) => [position[i], position[i + 1], position[i + 2]]));
}

/** Brightness of fresh stone, of its old outside, and of edges ground to powder */
const SHADES = [1, 0.62, 1.16];

function build(faces: Face[], shades = SHADES): Shape {
  const spread = settle(faces);
  const position: number[] = [], normal: number[] = [], color: number[] = [];
  const planes: number[] = [];
  for (const { at, n, d, kind } of faces) {
    if (kind !== EDGE) planes.push(n.x, n.y, n.z, d);
    for (let i = 2; i < at.length; i++) for (const p of [at[0], at[i - 1], at[i]]) {
      position.push(p.x, p.y, p.z);
      normal.push(n.x, n.y, n.z);
      color.push(shades[kind], shades[kind], shades[kind]);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((position.length / 3) * 2), 2));
  return { geometry, hull: { points: outermost(position), planes: new Float32Array(planes), ...spread } };
}

/** The same shape with its box stretched to 1 along each axis, for whoever knows the size of that */
function filled(faces: Face[]) {
  const box = new THREE.Box3().setFromPoints(faces.flatMap((f) => f.at)), size = box.getSize(new THREE.Vector3()), middle = box.getCenter(new THREE.Vector3());
  for (const p of new Set(faces.flatMap((f) => f.at))) p.sub(middle).divide(size);
  for (const f of faces) {
    f.d = (f.d - f.n.dot(middle)) / f.n.multiply(size).length();
    f.n.normalize();
  }
  return faces;
}

/**
 * A lump of stone or concrete as it breaks: a few flat faces that meet at sharp angles, closed, with the edges a little crushed.
 * About 1 across. @param flat how thick it is compared to that: a spall is a scale off the surface, and has the old outside on one face
 */
export function chunk(seed: number, flat = 1, fill = false): Shape {
  let faces = block(1, flat, 0.8);
  if (flat < 0.7) faces.find((f) => f.n.y > 0.5)!.kind = SKIN;
  const n = new THREE.Vector3(), cuts = 9;
  for (let i = 0; i < cuts; i++) {
    const y = 1 - (2 * (i + 0.2 + 0.6 * chance(seed, i))) / cuts, r = Math.sqrt(1 - y * y), a = i * 2.399963 + 1.3 * chance(seed, i, 1) + seed;
    n.set(Math.cos(a) * r, y, Math.sin(a) * r);
    // Around the edge of a scale rather than across its two faces
    if (flat < 0.7) n.y = n.y * 0.75 - 0.25;
    n.normalize();
    const reach = Math.abs(n.x) * 0.5 + Math.abs(n.y) * 0.5 * flat + Math.abs(n.z) * 0.4;
    faces = cut(faces, n, reach * (0.56 + 0.26 * chance(seed, i, 2)), BROKEN);
  }
  if (fill) faces = filled(faces);
  return build(blunt(faces, 0.018, seed));
}

/** A splinter: split off along the grain, about 2 long, thin and running out into points that lean to one side */
export function sliver(seed: number): Shape {
  let faces = block(2, 0.16, 0.34);
  const n = new THREE.Vector3();
  for (let i = 0; i < 6; i++) {
    const end = i % 2 ? 1 : -1, a = 6.283 * chance(seed, i, 3);
    // Nearly along the grain, so the ends get long and sharp
    n.set(end * (0.1 + 0.16 * chance(seed, i, 4)), Math.cos(a) * 0.8, Math.sin(a)).normalize();
    faces = cut(faces, n, Math.abs(n.x) * (0.62 + 0.3 * chance(seed, i, 5)) + 0.02 * chance(seed, i, 6), BROKEN);
  }
  for (const end of [1, -1]) faces = cut(faces, n.set(end, 0.5 * (chance(seed, 9, end + 2) - 0.5), 0.8 * (chance(seed, 8, end + 2) - 0.5)).normalize(), 0.86, BROKEN);
  return build(faces, [1, 1, 1]);
}

/**
 * A torn piece of panel, about 1 across: a sheet with a slight curve, a ragged rim that runs out into points, painted outside and bare
 * inside. `thick` is its share of the size. Carbon breaks into straighter, sharper points than plastic.
 */
export function shard(seed: number, thick: number, sharp: boolean): Shape {
  const corners = 11 + (seed % 3) * 2, long = 0.45 + 0.4 * chance(seed, 1);
  const rim = Array.from({ length: corners }, (_, i) => {
    const a = ((i + 0.6 * chance(seed, i, 7)) / corners) * Math.PI * 2;
    const r = sharp ? (i % 2 ? 0.27 : 0.4) + 0.12 * chance(seed, i, 8) : 0.36 + 0.14 * chance(seed, i, 8);
    return [Math.cos(a) * r, Math.sin(a) * r * long];
  });
  const [bow, twist] = [0.16 + 0.24 * chance(seed, 2), 0.3 * (chance(seed, 3) - 0.5)];
  const position: number[] = [], color: number[] = [];
  const at = (i: number, r: number, below: number) => {
    const [x, z] = rim[i % corners];
    return [x * r, bow * x * x * r * r + twist * x * z * r * r - below, z * r];
  };
  const face = (shade: number, ...points: number[][]) => { for (const p of points) { position.push(...p); color.push(shade, shade, shade); } };
  const [out, inside, edge] = sharp ? [1, 0.16, 0.22] : [1, 0.12, 0.3];
  for (let i = 0; i < corners; i++) {
    for (const [r, s] of [[0, 0.55], [0.55, 1]]) {
      face(out, at(i, r, 0), at(i + 1, s, 0), at(i, s, 0));
      face(inside, at(i, r, thick), at(i, s, thick), at(i + 1, s, thick));
      if (!r) continue;
      face(out, at(i, r, 0), at(i + 1, r, 0), at(i + 1, s, 0));
      face(inside, at(i, r, thick), at(i + 1, s, thick), at(i + 1, r, thick));
    }
    face(edge, at(i, 1, 0), at(i + 1, 1, 0), at(i + 1, 1, thick), at(i, 1, 0), at(i + 1, 1, thick), at(i, 1, thick));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  geometry.computeVertexNormals();
  geometry.center();
  return { geometry, hull: sheet(geometry) };
}

/** The hull of anything thin, from the way it is drawn */
export function sheet(geometry: THREE.BufferGeometry): Hull {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = flat.attributes.position.array, moments: Hull['moments'] = [0, 0, 0];
  let volume = 0;
  for (let i = 0; i < p.length; i += 9) {
    volume += (p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) + p[i + 1] * (p[i + 5] * p[i + 6] - p[i + 3] * p[i + 8]) + p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6])) / 6;
  }
  // Evenly spread corners say nearly the same as evenly spread weight, only that they lie further out
  for (let i = 0; i < p.length; i++) moments[i % 3] += (p[i] * p[i] * 1.8) / p.length;
  return { points: outermost(p, 12), planes: new Float32Array(0), moments, volume: Math.max(1e-5, Math.abs(volume)) };
}
