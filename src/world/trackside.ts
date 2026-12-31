import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Obstacle } from '../physics/obstacles';
import { Post } from '../physics/post';
import { Rail } from '../physics/rail';
import { WIND_TIME } from '../render/foliage';
import { armcoMetalPbr, asphaltTrackPbr, brushedMetalPbr, concreteBarrierPbr } from '../render/pbrTextures';
import { chainOnBeforeCompile } from '../render/shaders';
import { between, type Fixture, standing, supple } from './fixtures';
import { colorGeo, openBox } from './shapes';

/** What stands along a race track and gives way to a car. Each function returns all things of one kind. */

export interface Stand { x: number; y: number; z: number; heading: number }
type Spot = readonly [number, number, number];
/** From one post, or end, to the next */
export type Stretch = readonly [a: Spot, b: Spot];

/** Thinner things could slip between the points at which the body of a car feels what it touches, m */
const FELT = 0.12;
/** Which way the trees lean, too */
const WIND = Math.atan2(0.81, 0.58);

const merged = (parts: THREE.BufferGeometry[]) => mergeGeometries(parts.map((p) => {
  const g = p.index ? p.toNonIndexed() : p;
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  }
  return g;
}))!;
/** Weld coincident vertices while preserving UVs so PBR normal/roughness/metalness maps sample cleanly */
const weldUv = (g: THREE.BufferGeometry) => mergeVertices(g);
const lathe = (profile: number[][], sides: number) => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), sides);
/** With a ring every few centimetres where a post folds */
const rings = (from: number, to: number, r: (y: number) => number) => [...Array.from({ length: 12 }, (_, i) => i * 0.06), 0.8, 1.6, to].filter((y, i) => !i || y > from).map((y, i) => (i ? [r(y), y] : [r(from), from]));

/** An outline of x and y in turn, drawn along z with world- or profile-scaled UVs for PBR maps */
function drawnOut(outline: number[][], long: number, pieces: number, color: number, closed = true, uvScaleU = 1, uvScaleV = 0) {
  const [position, uv, index] = [[] as number[], [] as number[], [] as number[]];
  const n = outline.length;
  const sides = closed ? n : n - 1;
  const cum = [0];
  for (let i = 0; i < sides; i++) {
    const [[ax, ay], [bx, by]] = [outline[i], outline[(i + 1) % n]];
    cum.push(cum[i] + Math.hypot(bx - ax, by - ay));
  }
  const totalV = cum[sides] || 1;
  for (let i = 0; i < sides; i++) {
    const [[ax, ay], [bx, by]] = [outline[i], outline[(i + 1) % n]];
    const va = uvScaleV > 0 ? cum[i] * uvScaleV : cum[i] / totalV;
    const vb = uvScaleV > 0 ? cum[i + 1] * uvScaleV : cum[i + 1] / totalV;
    for (let k = 0; k <= pieces; k++) {
      const z = (k / pieces - 0.5) * long;
      const u = (k / pieces) * (long * uvScaleU);
      position.push(ax, ay, z, bx, by, z);
      uv.push(u, va, u, vb);
      const c = position.length / 3 - 4;
      if (k) index.push(c, c + 1, c + 3, c, c + 3, c + 2);
    }
  }
  const g = new THREE.BufferGeometry().setIndex(index);
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return colorGeo(g, color);
}

// ---- Steel guardrails

const ARMCO = 5.4;
/** Two beams with two waves each on either side of their posts */
function armco(pieces: number, waves: boolean) {
  const parts: THREE.BufferGeometry[] = [];
  for (const [y, color] of [[0.7, 0xe8edf2], [0.36, 0xcfd6de]]) {
    const wave = waves ? [[0.045, -0.155], [0.095, -0.115], [0.095, -0.055], [0.05, 0], [0.095, 0.055], [0.095, 0.115], [0.045, 0.155]] : [[0.08, -0.155], [0.08, 0.155]];
    for (const s of [1, -1]) parts.push(drawnOut((s > 0 ? wave : [...wave].reverse()).map(([x, dy]) => [s * x, y + dy]), ARMCO, pieces, color, false, 1 / 2.7, 0));
  }
  const post = pieces > 1 ? new THREE.BoxGeometry(0.09, 1.3, 0.12, 1, 14, 1) : openBox(0.09, 1.3, 0.12, 0, 0, 0, 'bottom');
  parts.push(colorGeo(post.translate(0, 0.21, 0.06 - ARMCO / 2), 0x9ea6ae));
  return merged(parts);
}

/** They fold where they are hit, and come off their posts at last */
export function guardrails(runs: Stretch[]): Fixture {
  const armcoPbr = armcoMetalPbr();
  const steel = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: armcoPbr.map,
    normalMap: armcoPbr.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: armcoPbr.roughnessMap,
    roughness: 1.0,
    metalnessMap: armcoPbr.metalnessMap,
    metalness: 0.92,
    side: THREE.DoubleSide,
  });
  return {
    levels: [
      { upTo: 70, pieces: [{ geometry: weldUv(armco(1, true)), material: steel, casts: true }] },
      { upTo: 1500, pieces: [{ geometry: weldUv(armco(1, false)), material: steel, casts: true }] },
    ],
    homes: runs.map(([a, b]) => between(a, b, ARMCO)),
    obstacles: runs.map(([a, b]) => {
      const long = Math.hypot(b[0] - a[0], b[2] - a[2]);
      return new Rail(new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), Math.atan2(b[0] - a[0], b[2] - a[2]), long, 0.88, 95000, 12 + 34 * long, true, true);
    }),
    bent: [{ geometry: supple(armco(18, true)), material: steel }],
  };
}

// ---- Blocks that soak up a crash

const BLOCK = 1.85;
/** Loose blocks in a row, pushed out of line and tumbled by whoever runs into them. `mass` counts what the straps drag along. */
function blocks(runs: Stretch[], normal: (x: number, z: number) => THREE.Vector3, tall: number, thick: number, mass: number, levels: Fixture['levels'], color?: (i: number) => number): Fixture {
  const obstacles = runs.map(([a, b]) => {
    const long = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const [x, y, z] = [0, 1, 2].map((k) => (a[k] + b[k]) / 2);
    const up = normal(x, z);
    const kg = (mass * long) / BLOCK;
    const o = new Obstacle({ kind: 'box', half: new THREE.Vector3(thick / 2, tall / 2, long * 0.485) }, new THREE.Vector3(x, y, z).addScaledVector(up, tall / 2), { heading: Math.atan2(b[0] - a[0], b[2] - a[2]), mass: kg, matter: 'soft', up });
    // They give before they move
    o.heft = kg * 0.7;
    return o;
  });
  return {
    levels, obstacles,
    homes: obstacles.map((o) => new THREE.Matrix4().compose(new THREE.Vector3(0, -o.hy, 0).applyQuaternion(o.rotation).add(o.position), o.rotation, new THREE.Vector3(1, 1, o.hz / (BLOCK / 2)))),
    colors: color && runs.map((_, i) => new THREE.Color(color(i))),
  };
}

export function tecpro(runs: Stretch[], normal: (x: number, z: number) => THREE.Vector3) {
  const barrierPbr = concreteBarrierPbr();
  const plastic = new THREE.MeshStandardMaterial({
    vertexColors: true,
    normalMap: barrierPbr.normalMap,
    normalScale: new THREE.Vector2(0.42, 0.42),
    roughnessMap: barrierPbr.roughnessMap,
    roughness: 0.78,
    metalness: 0.04,
  });
  const [t, h] = [0.42, 1.08];
  // Two grooves on either side for the straps that hold them together
  const side = [[t - 0.05, 0], [t, 0.05], [t, 0.3], [t - 0.045, 0.33], [t - 0.045, 0.4], [t, 0.43], [t, 0.68], [t - 0.045, 0.71], [t - 0.045, 0.78], [t, 0.81], [t, h - 0.05], [t - 0.05, h]];
  const outline = [...side, ...[...side].reverse().map(([x, y]) => [-x, y])];
  const plain = [[t, 0], [t, h], [-t, h], [-t, 0]];
  const block = (o: number[][]) => {
    const g = merged([drawnOut(o, BLOCK, 1, 0xffffff, true, 1 / 1.5, 1 / 1.5), ...[1, -1].map((s) => {
      const end = new THREE.ShapeGeometry(new THREE.Shape(o.map(([x, y]) => new THREE.Vector2(x, y)))).translate(0, 0, BLOCK / 2);
      return colorGeo(s > 0 ? end : end.rotateY(Math.PI), 0xcfcfcf);
    })]);
    return weldUv(g);
  };
  return blocks(runs, normal, h, 2 * t, 380, [
    { upTo: 60, pieces: [{ geometry: block(outline), material: plastic, casts: true, tinted: true }] },
    { upTo: 1200, pieces: [{ geometry: block(plain), material: plastic, casts: true, tinted: true }] },
  ], (i) => (i % 2 ? 0xf2f2ee : 0xd92020));
}

export function tyreWalls(runs: Stretch[], normal: (x: number, z: number) => THREE.Vector3) {
  const tarmacPbr = asphaltTrackPbr();
  const rubber = new THREE.MeshStandardMaterial({
    vertexColors: true,
    normalMap: tarmacPbr.normalMap,
    normalScale: new THREE.Vector2(0.5, 0.5),
    roughnessMap: tarmacPbr.roughnessMap,
    roughness: 1.0,
    metalness: 0.02,
  });
  const belts = () => [1, -1].map((s) => colorGeo(openBox(0.03, 0.72, BLOCK, s * 0.36, 0.5, 0, s > 0 ? 'left' : 'right'), 0xeae8e0));
  const r = BLOCK / 6;
  // Of the tyres behind the belts only the treads at the ends and the topmost sidewalls are seen
  const stack = [[r - 0.03, 0], [r, 0.05], [r, 0.2], [r - 0.03, 0.25], [r, 0.3], [r, 0.45], [r - 0.03, 0.5], [r, 0.55], [r, 0.7], [r - 0.03, 0.75], [r, 0.8], [r, 0.95], [r - 0.05, 1], [r * 0.62, 1.01], [r * 0.56, 0.9], [r * 0.5, 0.78]];
  const near = [-1, 0, 1].map((k) => colorGeo(lathe(stack, 10).translate(0, 0, (k * BLOCK) / 3), k ? 0x2a2c30 : 0x232529));
  return blocks(runs, normal, 1, 0.74, 430, [
    { upTo: 45, pieces: [{ geometry: weldUv(merged([...near, ...belts()])), material: rubber, casts: true }] },
    { upTo: 1200, pieces: [{ geometry: weldUv(merged([colorGeo(openBox(0.6, 1, BLOCK * 0.98, 0, 0.5, 0, 'bottom'), 0x24262a), ...belts()])), material: rubber, casts: true }] },
  ]);
}

// ---- Boards, booths

/** How far it is to the corner. Light, and only stuck in the turf. `u` cuts the picture into columns. */
export function brakingBoards(at: Stand[], map: THREE.Texture, u: [number, number]): Fixture {
  const [w, top] = [1.42, 1.38];
  const metalPbr = brushedMetalPbr('aluminum');
  const face = new THREE.MeshStandardMaterial({
    map,
    normalMap: metalPbr.normalMap,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughnessMap: metalPbr.roughnessMap,
    roughness: 1.0,
    metalness: 0.16,
  });
  const sides = [Math.PI, 0].map((turn) => {
    const g = new THREE.PlaneGeometry(w, 0.96).translate(0, top - 0.48, 0.035).rotateY(turn);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u[0] + uv.getX(i) * (u[1] - u[0]), 0.005 + 0.99 * uv.getY(i));
    return g;
  });
  const edge = openBox(w, 0.96, 0.066, 0, top - 0.48, 0, 'front', 'back');
  const stakes = [-1, 1].map((s) => openBox(0.055, top + 0.08, 0.055, s * w * 0.34, top / 2 - 0.05, 0, 'top'));
  // They take their colour from the white of the picture, so that all of it is drawn at once
  for (const g of [edge, ...stakes]) {
    const plain = g.attributes.uv;
    for (let i = 0; i < plain.count; i++) plain.setXY(i, u[0] + 0.12 * (u[1] - u[0]), 0.5);
  }
  return {
    levels: [{ upTo: 900, pieces: [{ geometry: mergeGeometries([...sides, edge, ...stakes].map((g) => (g.index ? g.toNonIndexed() : g)))!, material: face, casts: true }] }],
    homes: at.map((s) => standing(s.x, s.y, s.z, s.heading)),
    obstacles: at.map((s) => new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, top / 2, FELT) }, new THREE.Vector3(s.x, s.y + top / 2, s.z), { heading: s.heading, breakForce: 9000, matter: 'metal' })),
    loose: { half: new THREE.Vector3(w / 2, top / 2, 0.05), mass: 16 },
  };
}

/** Sheet-metal shelters of the marshals, bolted to a block of concrete */
export function booths(at: Stand[]): Fixture {
  const [w, h, d] = [1.65, 1.86, 1.15];
  const metalPbr = brushedMetalPbr('aluminum');
  const paint = new THREE.MeshStandardMaterial({
    vertexColors: true,
    normalMap: metalPbr.normalMap,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughnessMap: metalPbr.roughnessMap,
    roughness: 1.0,
    metalness: 0.35,
  });
  const shell = weldUv(merged([
    colorGeo(openBox(w, h, d, 0, h / 2, -0.15, 'bottom'), 0xe8641c),
    colorGeo(new THREE.BoxGeometry(1.95, 0.1, 1.45).translate(0, h + 0.02, -0.05), 0xf0f1f4),
    // The slot they look out of, with a sill
    colorGeo(openBox(1.32, 0.56, 0.05, 0, 1.12, 0.43, 'back'), 0x14171d),
    colorGeo(openBox(1.44, 0.05, 0.16, 0, 0.82, 0.47, 'back'), 0xf0f1f4),
  ]));
  return {
    levels: [{ upTo: 900, pieces: [{ geometry: shell, material: paint, casts: true }] }],
    homes: at.map((s) => standing(s.x, s.y, s.z, s.heading)),
    obstacles: at.map((s) => new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, h / 2, d / 2 + 0.08) }, new THREE.Vector3(s.x, s.y + h / 2, s.z), { heading: s.heading, breakForce: 42000, matter: 'metal' })),
    loose: { half: new THREE.Vector3(w / 2, h / 2, d / 2), mass: 190 },
  };
}

// ---- Posts

const posts = (at: Stand[], radius: number, tall: number, strength: number, weight: number) => at.map((s) => new Post(radius, tall, new THREE.Vector3(s.x, s.y, s.z), strength, weight));

/** Light panels of the marshals: a steel mast that buckles, and a panel of lamps that shatters */
export function lightPanels(at: Stand[], color: number): Fixture {
  const metalPbr = brushedMetalPbr('aluminum');
  const steel = new THREE.MeshStandardMaterial({
    vertexColors: true,
    normalMap: metalPbr.normalMap,
    normalScale: new THREE.Vector2(0.5, 0.5),
    roughnessMap: metalPbr.roughnessMap,
    roughness: 1.0,
    metalness: 0.62,
  });
  const lamps = new THREE.MeshBasicMaterial({ color });
  const mast = (sides: number, profile: number[][]) => colorGeo(lathe(profile, sides), 0xb8c0c8);
  const box = () => colorGeo(new THREE.BoxGeometry(1.04, 0.78, 0.2).translate(0, 3.35, 0), 0x181b20);
  const glow = mergeGeometries([0, Math.PI].map((turn) => new THREE.PlaneGeometry(0.88, 0.62).translate(0, 3.35, 0.106).rotateY(turn)))!;
  return {
    levels: [{ upTo: 1200, pieces: [{ geometry: weldUv(merged([mast(6, [[0.08, -0.3], [0.06, 3.76], [0, 3.77]]), box()])), material: steel, casts: true }, { geometry: glow, material: lamps }] }],
    homes: at.map((s) => standing(s.x, s.y, s.z, s.heading)),
    obstacles: posts(at, FELT, 3.75, 32000, 70),
    bent: [
      { geometry: supple(merged([mast(10, [...rings(-0.3, 3.76, (y) => 0.08 - 0.005 * y), [0, 3.77]]), box()])), material: steel },
      { geometry: glow.clone(), material: lamps, glass: true },
    ],
  };
}

/** Outer posts of an awning, the rest of which hangs from a lorry */
export function awningPosts(at: Stand[], tall: number): Fixture {
  const metalPbr = brushedMetalPbr('aluminum');
  const steel = new THREE.MeshStandardMaterial({
    color: 0xe4e8ec,
    map: metalPbr.map,
    normalMap: metalPbr.normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: metalPbr.roughnessMap,
    roughness: 1.0,
    metalness: 0.78,
  });
  return {
    levels: [{ upTo: 700, pieces: [{ geometry: weldUv(lathe([[0.05, -0.8], [0.05, tall]], 6)), material: steel, casts: true }] }],
    homes: at.map((s) => standing(s.x, s.y, s.z, s.heading)),
    obstacles: posts(at, FELT, tall, 11000, 14),
    bent: [{ geometry: supple(lathe(rings(-0.8, tall, () => 0.05), 10)), material: steel }],
  };
}

/** Cloth flies downwind from the pole it hangs on, and rests once that lies on the ground */
function flying(map: THREE.Texture) {
  const cloth = new THREE.MeshStandardMaterial({ map, roughness: 0.8, side: THREE.DoubleSide });
  chainOnBeforeCompile(cloth, 'flag', (shader) => {
    shader.uniforms.uWind = WIND_TIME;
    shader.vertexShader = `uniform float uWind;\n${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
#include <begin_vertex>
{
	mat4 stands = modelMatrix;
	#ifdef USE_INSTANCING
		stands = modelMatrix * instanceMatrix;
	#endif
	float own = dot( stands[ 3 ].xz, vec2( 0.37, 0.53 ) ), t = uWind * 4.8 + own, u = uv.x;
	float gust = ( 0.7 + 0.3 * sin( uWind * 0.43 - dot( stands[ 3 ].xz, vec2( 0.031, 0.022 ) ) ) ) * smoothstep( 0.35, 0.8, stands[ 1 ].y );
	float wave = sin( t - u * 4.4 ) * 0.24 + sin( t * 1.7 + own - u * 7.2 ) * 0.06;
	transformed += normal * wave * u * gust;
	transformed.y += ( cos( t * 0.8 - u * 2.5 ) * 0.04 - 0.16 * ( 1.6 - gust ) * u ) * u;
}`);
  });
  return cloth;
}

export const FLAG_POLE = 7.8;
/** `v` cuts the picture into rows, one for each kind of flag */
export function flags(at: Stand[], map: THREE.Texture, v: [number, number]): Fixture {
  const metalPbr = brushedMetalPbr('aluminum');
  const paint = new THREE.MeshStandardMaterial({
    vertexColors: true,
    normalMap: metalPbr.normalMap,
    normalScale: new THREE.Vector2(0.4, 0.4),
    roughnessMap: metalPbr.roughnessMap,
    roughness: 1.0,
    metalness: 0.55,
  });
  const cloth = flying(map);
  const [wide, tall] = [2.15, 1.28];
  const sheet = new THREE.PlaneGeometry(wide, tall, 8, 2);
  const uv = sheet.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, v[0] + uv.getY(i) * (v[1] - v[0]));
  // Along z, where the wind blows
  sheet.rotateY(-Math.PI / 2).translate(0, 7.65 - tall / 2, 0.06 + wide / 2);
  const knob = () => colorGeo(new THREE.SphereGeometry(0.085, 8, 6).translate(0, FLAG_POLE + 0.06, 0), 0xf5c818);
  const pole = (sides: number, profile: number[][]) => merged([colorGeo(lathe(profile, sides), 0xe8ecef), knob()]);
  const homes = at.map((s, i) => standing(s.x, s.y, s.z, WIND + 0.16 * Math.sin(i * 2.3)));
  return {
    levels: [{ upTo: 1500, pieces: [{ geometry: weldUv(pole(6, [[0.095, -1], [0.045, FLAG_POLE]])), material: paint, casts: true }, { geometry: sheet, material: cloth }] }],
    homes,
    obstacles: posts(at, FELT, FLAG_POLE, 15000, 32),
    bent: [{ geometry: supple(pole(10, rings(-1, FLAG_POLE, (y) => 0.095 - 0.0062 * Math.max(0, y)))), material: paint }, { geometry: sheet.clone(), material: cloth }],
  };
}
