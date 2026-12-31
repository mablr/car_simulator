import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HASH_GLSL } from '../random';
import { chainOnBeforeCompile } from '../render/shaders';
import { curve, loft, type Point, Projector, range } from '../render/surface';
import { colorGeo, openBox, welded } from './shapes';

/** One kind of car. Heights over the road and places along the car, front at +z, m */
interface Body {
  long: number;
  wide: number;
  /** Where bonnet, belt line and boot run, from the tail to the nose: z and height */
  deck: Point[];
  /** Roof with both screens, from the tail to the foot of the windscreen */
  roof: Point[];
  /** The windscreen lies in front of this, the rear window behind it */
  screens: [rear: number, front: number];
  /** Between the side windows: from, to */
  pillars: Point[];
  axles: [rear: number, front: number];
  wheel: number;
  /** How far the sides lean in per metre of height */
  lean: number;
  /** How often it is met */
  share: number;
}

const BODIES: Record<string, Body> = {
  // Supermini
  mini: {
    long: 3.62, wide: 1.64, wheel: 0.29, lean: 0.24, axles: [-1.17, 1.2], share: 3,
    deck: [[-1.81, 0.76], [-1.74, 0.9], [-1.3, 0.93], [0.8, 0.93], [1.15, 0.9], [1.55, 0.79], [1.74, 0.68], [1.81, 0.58]],
    roof: [[-1.74, 0.92], [-1.56, 1.32], [-1.32, 1.46], [-0.5, 1.51], [0.1, 1.48], [0.45, 1.33], [1.12, 0.9]],
    screens: [-1.36, 0.1], pillars: [[-1.8, -1.08], [-0.42, -0.33]],
  },
  // Family hatchback
  hatch: {
    long: 4.12, wide: 1.76, wheel: 0.31, lean: 0.3, axles: [-1.27, 1.3], share: 4,
    deck: [[-2.06, 0.78], [-1.98, 0.93], [-1.5, 0.95], [0.7, 0.93], [1.1, 0.9], [1.7, 0.79], [1.97, 0.68], [2.06, 0.56]],
    roof: [[-1.92, 0.94], [-1.62, 1.31], [-1.38, 1.42], [-0.5, 1.47], [0.05, 1.43], [0.42, 1.27], [1.14, 0.89]],
    screens: [-1.42, 0.04], pillars: [[-2, -1.24], [-0.4, -0.31]],
  },
  // Saloon with a boot
  saloon: {
    long: 4.48, wide: 1.8, wheel: 0.32, lean: 0.34, axles: [-1.33, 1.42], share: 3,
    deck: [[-2.24, 0.8], [-2.17, 0.94], [-1.6, 0.97], [0.6, 0.92], [1.05, 0.9], [1.85, 0.78], [2.14, 0.67], [2.24, 0.55]],
    roof: [[-1.72, 0.96], [-1.2, 1.28], [-0.85, 1.39], [-0.3, 1.43], [0.1, 1.4], [0.45, 1.25], [1.16, 0.88]],
    screens: [-0.9, 0.08], pillars: [[-1.8, -1.12], [-0.38, -0.29]],
  },
  // Tall crossover
  crossover: {
    long: 4.36, wide: 1.83, wheel: 0.35, lean: 0.25, axles: [-1.3, 1.36], share: 2,
    deck: [[-2.18, 0.86], [-2.1, 1.02], [-1.6, 1.05], [0.7, 1.02], [1.1, 1], [1.75, 0.92], [2.08, 0.8], [2.18, 0.64]],
    roof: [[-2.05, 1.04], [-1.78, 1.44], [-1.52, 1.59], [-0.5, 1.66], [0.1, 1.63], [0.46, 1.46], [1.12, 1]],
    screens: [-1.56, 0.1], pillars: [[-2.1, -1.34], [-0.42, -0.32]],
  },
  // Small delivery van
  van: {
    long: 4.3, wide: 1.8, wheel: 0.32, lean: 0.1, axles: [-1.32, 1.36], share: 1,
    deck: [[-2.15, 0.94], [-2.12, 1.05], [-1.6, 1.06], [0.8, 1.02], [1.2, 0.98], [1.78, 0.86], [2.06, 0.74], [2.15, 0.6]],
    roof: [[-2.13, 1.06], [-2.09, 1.72], [-1.98, 1.82], [-0.5, 1.86], [0.35, 1.82], [0.66, 1.62], [1.3, 0.97]],
    screens: [-2.06, 0.38], pillars: [[-2.2, -0.35]],
  },
};
export type Kind = keyof typeof BODIES;
export const KINDS = Object.keys(BODIES) as Kind[];
/** Kinds as often as they are met on the street */
const MET = KINDS.flatMap((k) => Array<Kind>(BODIES[k].share).fill(k));
export const kindOf = (random: number) => MET[Math.floor(random * MET.length) % MET.length];

/** Half the size of the box that is felt */
export const halfSize = (kind: Kind) => {
  const { wide, long, roof } = BODIES[kind];
  return new THREE.Vector3(wide / 2, Math.max(...roof.map((p) => p[1])) / 2, long / 2 - 0.05);
};

const PAINT = 0xffffff, GLASS = 0x0d1012, DARK = 0x17181a, LINING = 0x26282b, SEAM = 0x0c0d0e, RIM = 0xa9adb1, LAMP = 0xf2f5f6, HOUSING = 0x6d757b, REAR = 0x8a1512, PLATE = 0xd9dad4;

/** Only place and light are kept, so that all parts can be put together */
function plain(g: THREE.BufferGeometry, keep?: (triangle: number) => boolean) {
  const own = new THREE.BufferGeometry().setAttribute('position', g.attributes.position).setAttribute('normal', g.attributes.normal);
  const index = Array.from(g.index?.array ?? range(0, g.attributes.position.count - 1, g.attributes.position.count - 1));
  return own.setIndex(keep ? index.filter((_, i) => keep(Math.floor(i / 3))) : index).toNonIndexed();
}

/** @param detail 0 from afar, 1 across the street, 2 close by */
function build(kind: Kind, detail: 0 | 1 | 2) {
  const { long, wide, deck, roof, screens, pillars, axles, wheel, lean } = BODIES[kind];
  const half = wide / 2, end = long / 2, sill = 0.21, arch = wheel + 0.055;
  const deckAt = curve(deck), roofAt = curve(roof);

  // --- Bodywork up to the belt line, with the wheel arches cut out
  const plan = curve([[-end, half - 0.07], [-end + 0.35, half - 0.01], [-end + 0.8, half], [end - 0.9, half], [end - 0.35, half - 0.03], [end, half - 0.13]]);
  const steps = [[-end, -end + 0.12, -0.2, end - 0.5, end - 0.15, end], [...range(-end, end, 9), -end + 0.06, end - 0.06], [...range(-end, end, 18), -end + 0.03, -end + 0.09, end - 0.03, end - 0.09]][detail];
  const round = [[1, 0.6, -0.6, -1], [1, 0.8, 0.35, -0.35, -0.8, -1], [1, 0.97, 0.88, 0.7, 0.4, 0, -0.4, -0.7, -0.88, -0.97, -1]][detail];
  const clear = steps.filter((z) => axles.every((a) => Math.abs(z - a) > arch + 0.03));
  const zs = [...clear, ...axles.flatMap((a) => [...round.map((c) => a + c * arch), a - arch - 0.004, a + arch + 0.004])].filter((z) => Math.abs(z) <= end).sort((a, b) => a - b);
  const open = (z: number) => Math.max(sill, ...axles.map((a) => (Math.abs(z - a) <= arch + 1e-6 ? wheel + Math.sqrt(Math.max(0, arch ** 2 - (z - a) ** 2)) : 0)));
  const section = (z: number): Point[] => {
    const [w, top, low] = [plan(z), deckAt(z), open(z)];
    const at = (t: number) => sill + (top - 0.02 - sill) * t;
    const side: Point[] = [[w - 0.05, sill], [w - 0.012, at(0.16)], [w, at(0.45)], [w - 0.012, at(0.7)], [w - 0.03, at(0.9)], [w - 0.075, at(0.985)]];
    const over: Point[] = [[w - 0.14, top], [w * 0.55, top + 0.012], [0, top + 0.02]];
    const all = [...side.map(([x, y]): Point => [x, Math.max(y, Math.min(low, top - 0.03))]), ...over];
    return detail ? all : [0, 2, 5, 8].map((i) => all[i]);
  };
  const bow = (x: number, z: number) => -((x / half) ** 2) * (0.16 * THREE.MathUtils.smoothstep(z, end - 0.7, end) - 0.1 * THREE.MathUtils.smoothstep(-z, end - 0.6, end));
  const shell = loft(zs, section, bow, [2, 6, 12][detail]);

  // --- Roof, pillars and windows: one skin, sorted by what each part of it is
  const [back, foot] = [roof[0][0], roof[roof.length - 1][0]];
  const marks = [...screens, ...pillars.flat()].filter((z) => z > back && z < foot);
  const cabinZs = [...new Set([...range(back, foot, [6, 9, 16][detail]).filter((z) => marks.every((m) => Math.abs(m - z) > 0.05)), ...marks])].sort((a, b) => a - b);
  const cabinWide = half - 0.1;
  const cabin = loft(cabinZs, (z) => {
    const base = deckAt(z) - 0.03;
    const top = Math.max(base + 0.012, roofAt(z));
    const h = top - base;
    const x = (y: number) => cabinWide - lean * (y - base);
    const rail = Math.min(0.09, h * 0.4);
    return [[x(base), base], [x(top - rail), top - rail], [x(top - rail * 0.3) - 0.012, top - rail * 0.3], [x(top) - 0.075, top], [cabinWide * 0.42, top + 0.018], [0, top + 0.024]];
  }, (x, z) => -((x / cabinWide) ** 2) * (0.12 * THREE.MathUtils.smoothstep(z, screens[1] - 0.2, foot) - 0.08 * THREE.MathUtils.smoothstep(-z, -screens[0] - 0.2, -back)), 2);
  const across = 10;
  /** 0 paint, 1 side or rear window, 2 windscreen */
  const what = (t: number) => {
    const quad = Math.floor(t / 2);
    const row = Math.floor(quad / across);
    if (row >= cabinZs.length - 1) return 0;
    const z = (cabinZs[row] + cabinZs[row + 1]) / 2;
    const column = Math.min(quad % across, across - 1 - (quad % across));
    if (column === 0) return pillars.some(([a, b]) => z > a && z < b) ? 0 : 1;
    if (column < 3) return 0;
    return z > screens[1] ? 2 : z < screens[0] ? 1 : 0;
  };
  const panes = [1, 2].map((k) => {
    const g = plain(cabin, (t) => what(t) === k);
    return g.setAttribute('aScreen', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(k - 1), 1));
  });

  const paint = [plain(shell), plain(cabin, (t) => what(t) === 0)];
  const trim: THREE.BufferGeometry[] = [];
  const add = (color: number, ...parts: THREE.BufferGeometry[]) => trim.push(...parts.map((g) => colorGeo(plain(g), color)));

  // --- Underneath and in the arches it is dark
  add(DARK, openBox(wide - 0.42, 0.12, long - 0.62, 0, sill + 0.02, 0, 'top'));
  for (const a of axles) add(DARK, openBox(wide - 0.36, arch + wheel - sill + 0.03, arch * 2.05, 0, (arch + wheel + sill) / 2, a, 'bottom', 'top'));
  for (const s of [-1, 1]) for (const a of axles) {
    const x = s * (half - 0.115);
    const tyre = new THREE.CylinderGeometry(wheel, wheel, 0.2, [8, 14, 24][detail], 1, true).rotateZ(Math.PI / 2);
    add(DARK, tyre.translate(x, wheel, a));
    if (!detail) {
      add(DARK, new THREE.CircleGeometry(wheel, 8).rotateY((s * Math.PI) / 2).translate(x + s * 0.1, wheel, a));
      add(RIM, new THREE.CircleGeometry(wheel * 0.6, 6).rotateY((s * Math.PI) / 2).translate(x + s * 0.11, wheel, a));
      continue;
    }
    const face = (g: THREE.BufferGeometry, out: number) => g.rotateY((s * Math.PI) / 2).translate(x + s * out, wheel, a);
    add(DARK, face(new THREE.RingGeometry(wheel * 0.68, wheel, detail * 12, 1), 0.1), face(new THREE.CircleGeometry(wheel * 0.68, detail * 8), 0.07));
    add(RIM, face(new THREE.RingGeometry(wheel * 0.61, wheel * 0.7, detail * 12, 1), 0.102), face(new THREE.CircleGeometry(wheel * 0.17, 8), 0.092));
    for (let k = 0; k < 5; k++) add(RIM, face(new THREE.PlaneGeometry(wheel * 0.17, wheel * 0.5).translate(0, wheel * 0.38, 0).rotateZ((k / 5) * Math.PI * 2 + a), 0.09));
  }

  // --- Lamps, plates and seams lie on the finished skin
  const skins = [shell];
  const both = (outline: Point[]): Point[][] => [outline, outline.map(([x, y]): Point => [-x, y]).reverse()];
  const fine = { rings: [1, 2, 4][detail], steps: [6, 10, 24][detail] };
  const proud = [0.02, 0.014, 0.009][detail];
  const front = new Projector(skins, 'front'), rear = new Projector(skins, 'rear');
  const [nose, tail] = [deckAt(end - 0.12), deckAt(-end + 0.05)];
  const w = plan(end);
  for (const o of both([[w - 0.03, nose - 0.02], [w - 0.32, nose - 0.075], [w - 0.34, nose - 0.13], [w - 0.02, nose - 0.13]])) add(detail ? HOUSING : LAMP, front.patch(o, proud, { ...fine, round: detail > 0 }));
  if (detail) for (const s of [-1, 1]) for (const [x, r] of [[0.13, 0.036], [0.225, 0.028]]) add(LAMP, front.patch(range(0, 7, 7).map((k): Point => [s * (w - x) + Math.cos((k / 8) * Math.PI * 2) * r, nose - 0.09 + Math.sin((k / 8) * Math.PI * 2) * r]), proud + 0.004, { rings: 1, steps: 10 }));
  const tall = kind === 'van' || kind === 'crossover' ? 0.3 : 0.17;
  for (const o of both([[half - 0.1, tail - 0.04], [half - (tall > 0.2 ? 0.24 : 0.38), tail - 0.05], [half - (tall > 0.2 ? 0.23 : 0.36), tail - tall], [half - 0.1, tail - tall]])) add(REAR, rear.patch(o, proud, { ...fine, round: detail > 0 }));
  if (detail) {
    const slab = (view: Projector, x: number, y0: number, y1: number, color: number, lift = proud) => add(color, view.patch([[-x, y1], [x, y1], [x, y0], [-x, y0]], lift, { rings: detail, steps: 8 * detail, round: false }));
    slab(front, w - 0.16, 0.25, 0.37, DARK);
    slab(front, w - 0.4, nose - 0.15, nose - 0.09, SEAM);
    slab(rear, half - 0.24, 0.25, 0.36, DARK);
    slab(front, 0.26, 0.4, 0.5, PLATE, 0.012);
    slab(rear, 0.26, 0.43, 0.53, PLATE, 0.012);
    // What broken windows show: seats, dash and the lining of the roof
    const belt = deckAt(0) - 0.01;
    add(DARK, openBox(cabinWide * 1.8, 0.03, foot - back - 0.75, 0, belt + 0.03, (foot + back) / 2 - 0.15, 'bottom'));
    if (kind !== 'van') for (const x of [-0.36, 0.36]) for (const z of [-0.95, -0.15]) if (z - 0.2 > back + 0.3) add(LINING, openBox(0.42, 0.34, 0.12, x, belt + 0.17, z, 'bottom'));
    const lining = plain(cabin, (t) => what(t) === 0);
    const { position, normal } = lining.attributes;
    for (let i = 0; i < position.count; i++) for (let c = 0; c < 3; c++) position.setComponent(i, c, position.getComponent(i, c) - normal.getComponent(i, c) * 0.012);
    lining.setIndex(range(0, position.count - 1, position.count - 1).map((i) => (i % 3 === 1 ? i + 1 : i % 3 === 2 ? i - 1 : i)));
    add(LINING, lining);
    for (const s of [-1, 1]) paint.push(plain(new THREE.SphereGeometry(1, 4 + detail * 3, 3 + detail).scale(0.09, 0.062, 0.05).translate(s * (half + 0.02), deckAt(0.72) + 0.06, foot - 0.42)));
  }
  if (detail > 1) for (const view of ['left', 'right'] as const) {
    const side = new Projector(skins, view);
    const line = (points: Point[], width = 0.009) => add(SEAM, side.ribbon(points, width, 0.003));
    const belt = deckAt(0) - 0.05;
    const doors = kind === 'van' || kind === 'mini' ? [foot - 0.28, pillars[pillars.length - 1][1] - 0.02] : [foot - 0.28, pillars[1][0] + 0.03, axles[0] + arch - 0.12];
    doors.forEach((z, i) => line(i === 2 ? [[z, belt], [z + 0.03, wheel + arch], [z + 0.14, sill + 0.17]] : [[z, belt], [z, sill + 0.17]]));
    line([[doors[0], sill + 0.17], [doors[doors.length - 1] + (doors.length > 2 ? 0.14 : 0), sill + 0.17]]);
    for (const z of doors.slice(1)) add(SEAM, side.patch([[z + 0.07, belt - 0.08], [z + 0.23, belt - 0.08], [z + 0.23, belt - 0.115], [z + 0.07, belt - 0.115]], 0.012, { rings: 1, steps: 8 }));
    line([[axles[0] + arch + 0.02, sill + 0.05], [axles[1] - arch - 0.02, sill + 0.05]], 0.07);
    line([[back + 0.25, deckAt(back + 0.25) - 0.035], [foot - 0.3, deckAt(foot - 0.3) - 0.035]], 0.016);
  }
  if (detail > 1) {
    // The gap round the bonnet, and the wipers at rest
    const top = new Projector([shell, cabin], 'top'), x = half - 0.2, [from, to] = [foot + 0.06, end - 0.2];
    add(SEAM, top.ribbon([[-x, from], [-x + 0.03, to - 0.08], [-x + 0.14, to], [x - 0.14, to], [x - 0.03, to - 0.08], [x, from]], 0.009, 0.003));
    for (const [a, b] of [[0.62, 0.02], [-0.06, -0.6]]) add(SEAM, top.ribbon([[a, foot - 0.03 - 0.1 * a * a], [b, foot - 0.12 - 0.1 * b * b]], 0.016, 0.014));
  }
  return { paint, glass: panes, trim };
}

/**
 * What one sees through the windows, worked out dot by dot, so that the panes stay solid and cost no pass of their own: two rows of
 * seats against the light of the windows across, and the dark below them. For instances that are only turned and moved.
 */
export function cabin<T extends THREE.MeshStandardMaterial>(mat: T): T {
  return chainOnBeforeCompile<T>(mat, 'cabin', (shader) => {
    shader.vertexShader = `varying vec3 vPane, vPeer;\n${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
#include <begin_vertex>
vPane = position;
#ifdef USE_INSTANCING
	vPeer = position - ( cameraPosition - instanceMatrix[ 3 ].xyz ) * mat3( instanceMatrix );
#else
	vPeer = vec3( 0.0, - 1.0, 0.0 );
#endif`);
    shader.fragmentShader = `varying vec3 vPane, vPeer;\n${shader.fragmentShader}`.replace('#include <color_fragment>', /* glsl */ `
#include <color_fragment>
{
	vec3 way = normalize( vPeer );
	way = mix( vec3( 1e-3 ), way, step( vec3( 1e-3 ), abs( way ) ) );
	float soft = 0.004 + 0.0022 * length( vPeer );
	// Where the look leaves the cabin again: by the windows across, those in front or behind, or not at all
	float across = ( sign( way.x ) * 0.72 - vPane.x ) / way.x, along = ( ( way.z > 0.0 ? 0.8 : - 1.5 ) - vPane.z ) / way.z, far = max( min( across, along ), 0.0 );
	vec3 out1 = vPane + way * far;
	float open = smoothstep( 0.99 - soft, 0.99 + soft, out1.y ) * smoothstep( 1.42 + soft, 1.42 - soft, out1.y );
	open *= across < along ? smoothstep( 0.05 - soft, 0.05 + soft, abs( out1.z + 0.37 ) ) : smoothstep( 0.64 + soft, 0.64 - soft, abs( out1.x ) );
	vec3 seen = mix( vec3( 0.012, 0.0125, 0.0135 ), vec3( 0.15, 0.165, 0.165 ), open );
	for ( int i = 0; i < 2; i ++ ) {
		float t = ( ( way.z > 0.0 ? - 0.95 + 0.8 * float( i ) : - 0.15 - 0.8 * float( i ) ) - vPane.z ) / way.z;
		if ( t < 0.0 || t > far ) continue;
		vec3 q = vPane + way * t;
		// A back with round shoulders, and a head rest over it
		vec2 back = abs( vec2( abs( q.x ) - 0.36, q.y - 0.86 ) ) - vec2( 0.15, 0.2 ), rest = abs( vec2( abs( q.x ) - 0.36, q.y - 1.2 ) ) - vec2( 0.08, 0.04 );
		float edge = min( length( max( back, 0.0 ) ) - 0.08, length( max( rest, 0.0 ) ) - 0.045 );
		float is = smoothstep( soft, - soft, edge );
		seen = mix( seen, vec3( 0.03, 0.031, 0.034 ) * ( 0.6 + 0.9 * smoothstep( 0.8, 1.25, q.y ) ), is );
		if ( is > 0.99 ) break;
	}
	diffuseColor.rgb = seen;
}`);
  });
}

/** Paint, windows and the rest, each on its own, for close by */
export function parkedCar(kind: Kind, detail: 1 | 2) {
  const { paint, glass, trim } = build(kind, detail);
  return { paint: welded(mergeGeometries(paint)), glass: welded(mergeGeometries(glass)), trim: welded(mergeGeometries(trim)) };
}

/** Across the street the paint and the rest are one, all to be tinted like the paint. The windows can still break. */
export function parkedCarAcross(kind: Kind) {
  const { paint, glass, trim } = build(kind, 1);
  return { whole: welded(mergeGeometries([...paint.map((g) => colorGeo(g, PAINT)), ...trim])), glass: welded(mergeGeometries(glass)) };
}

/** From further off: all in one piece, to be tinted like the paint */
export function parkedCarFar(kind: Kind) {
  const { paint, glass, trim } = build(kind, 0);
  for (const g of glass) g.deleteAttribute('aScreen');
  return welded(mergeGeometries([...paint.map((g) => colorGeo(g, PAINT)), ...glass.map((g) => colorGeo(g, GLASS)), ...trim]));
}

/** Down the street it takes no more than the outline: body, windows, roof and four dark spots */
export function parkedCarOutline(kind: Kind) {
  const { long, wide, deck, roof, screens, axles, wheel, lean } = BODIES[kind];
  const at: number[] = [], color: number[] = [];
  const c = new THREE.Color();
  const face = (hex: number, a: number[], b: number[], d: number[], e: number[]) => {
    c.set(hex);
    for (const p of [a, b, d, a, d, e]) { at.push(...p); color.push(c.r, c.g, c.b); }
  };
  const half = wide / 2, sill = 0.24;
  const deckAt = curve(deck), roofAt = curve(roof);
  // The nose and the tail are narrower than the rest
  const plan = (z: number) => half - 0.12 * THREE.MathUtils.smoothstep(Math.abs(z), long / 2 - 0.5, long / 2);
  const along = (zs: number[], hex: (z: number) => [top: number, side: number], low: (z: number) => Point, high: (z: number) => Point) => {
    for (let i = 1; i < zs.length; i++) {
      const [p, q] = [zs[i - 1], zs[i]];
      const [top, side] = hex((p + q) / 2);
      const [[pl, py], [ql, qy], [ph, pt], [qh, qt]] = [low(p), low(q), high(p), high(q)];
      face(top, [-ph, pt, p], [-qh, qt, q], [qh, qt, q], [ph, pt, p]);
      face(side, [pl, py, p], [ph, pt, p], [qh, qt, q], [ql, qy, q]);
      face(side, [-pl, py, p], [-ql, qy, q], [-qh, qt, q], [-ph, pt, p]);
    }
  };
  const [end, back, foot] = [long / 2, roof[0][0], roof[roof.length - 1][0]];
  along([-end, -end + 0.1, Math.max(back, -end + 0.16), foot, end - 0.45, end], () => [PAINT, PAINT], (z) => [plan(z), sill], (z) => [plan(z) - 0.03, deckAt(z)]);
  along([back, (back * 0.4 + screens[0] * 0.6), screens[0], screens[1], foot], (z) => [z > screens[0] && z < screens[1] ? PAINT : GLASS, GLASS], (z) => [half - 0.1, deckAt(z) - 0.02], (z) => { const y = Math.max(deckAt(z), roofAt(z)); return [half - 0.12 - lean * (y - deckAt(z)), y]; });
  for (const s of [-1, 1]) {
    const [z, y] = [s * end, deckAt(s * end)];
    const w = plan(z) * s;
    face(PAINT, [-w, sill, z], [w, sill, z], [w, y, z], [-w, y, z]);
    // Lamps
    for (const o of [-1, 1]) face(s > 0 ? LAMP : REAR, [w * o * 0.74 - s * 0.16, y - 0.13, z + s * 0.012], [w * o * 0.74 + s * 0.16, y - 0.13, z + s * 0.012], [w * o * 0.74 + s * 0.16, y - 0.03, z + s * 0.012], [w * o * 0.74 - s * 0.16, y - 0.03, z + s * 0.012]);
    for (const a of axles) {
      const x = s * (half + 0.012), r = wheel * 0.94, o = r * 0.55 * s;
      face(DARK, [x, 0, a + o], [x, 0, a - o], [x, wheel, a - r * s], [x, wheel, a + r * s]);
      face(DARK, [x, wheel, a + r * s], [x, wheel, a - r * s], [x, r * 2, a - o], [x, r * 2, a + o]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  g.computeVertexNormals();
  return welded(g);
}

/**
 * No two parked cars have had the same life. From the shade of its paint follows what a car is like: washed yesterday or
 * left in the street for months, faded, with a black roof or sills of bare plastic, and what the birds think of it.
 */
export function lived(mat: THREE.MeshPhysicalMaterial) {
  chainOnBeforeCompile(mat, 'lived-car', (shader) => {
    shader.vertexShader = `varying vec4 vCar;\nvarying vec2 vCarTop;\nflat varying uint vCarFate;\n${HASH_GLSL}\n${shader.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>
	vCar = vec4( position, 0.0 );
	vCarFate = 0u;
	vCarTop = vec2( normal.y, 1.0 );
	#ifdef USE_COLOR
		// All in one piece: only what is white has the paint on it
		vCarTop.y = step( 2.9, color.r + color.g + color.b );
	#endif
	#ifdef USE_INSTANCING_COLOR
		vCarFate = hash3( ivec3( instanceColor * 8191.0 ) );
		vCar.w = pow2( float( vCarFate >> 8u ) / 16777216.0 );
	#endif`);
    shader.fragmentShader = `varying vec4 vCar;\nvarying vec2 vCarTop;\nflat varying uint vCarFate;\n${HASH_GLSL}\n${shader.fragmentShader}`
      .replace('#include <color_fragment>', `#include <color_fragment>
	float carMonths = vCar.w, carDull = 0.0;
	{
		uint kind = vCarFate & 15u;
		vec3 plastic = vec3( 0.021, 0.022, 0.024 );
		if ( kind < 3u ) diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.007 ), vCarTop.y * smoothstep( 1.2, 1.3, vCar.y ) * smoothstep( 0.62, 0.78, vCarTop.x ) );
		else if ( kind < 7u ) {
			// Sills and the lower halves of the bumpers
			carDull = vCarTop.y * ( 1.0 - smoothstep( 0.395, 0.405, vCar.y ) );
			diffuseColor.rgb = mix( diffuseColor.rgb, plastic, carDull );
		}
		// Years of sun turn paint chalky, most of all where it lies flat
		float faded = kind > 12u ? vCarTop.y * ( 0.3 + 0.5 * smoothstep( 0.2, 0.9, vCarTop.x ) ) : 0.0;
		float grey = dot( diffuseColor.rgb, vec3( 0.3, 0.6, 0.1 ) );
		diffuseColor.rgb = mix( diffuseColor.rgb, mix( vec3( grey ), diffuseColor.rgb, 0.7 ) + 0.035, faded );
		carDull = max( carDull, 0.75 * faded );
	}
	// Dust from the sills up, streaked by the rain, and on all that lies flat
	vec3 dustAt = vCar.xyz * vec3( 5.0, 9.0, 5.0 );
	float cloudy = 0.5 + 0.25 * ( sin( dustAt.x + 1.7 * sin( dustAt.z * 0.7 + carMonths * 40.0 ) ) + sin( dustAt.z * 1.3 + dustAt.y + carMonths * 90.0 ) );
	float runs = 0.5 + 0.5 * sin( vCar.z * 41.0 + 3.0 * sin( vCar.z * 13.0 + carMonths * 70.0 ) );
	float dusty = carMonths * clamp( 0.24 * cloudy + 0.85 - 0.85 * smoothstep( 0.2, 0.55 + 0.16 * cloudy + 0.12 * runs, vCar.y ), 0.0, 0.85 );
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.25, 0.205, 0.15 ), dusty );
	float birdDot = 0.02 + fwidth( vCar.x ) * 3.1;
	if ( vCarTop.x > 0.55 && carMonths > 0.12 && vCar.y > 0.6 ) {
		// Birds
		vec2 spot = vCar.xz * 3.1;
		uint fell = hash3( ivec3( ivec2( floor( spot ) ), int( vCarFate & 1023u ) ) );
		if ( float( fell & 255u ) < 34.0 * carMonths ) {
			vec2 off = fract( spot ) - 0.3 - 0.4 * vec2( ( fell >> 8u ) & 255u, ( fell >> 16u ) & 255u ) / 255.0;
			float around = atan( off.y, off.x );
			float blot = length( off ) - ( 0.055 + 0.05 * float( fell >> 28u ) / 15.0 ) * ( 1.0 + 0.35 * sin( around * 5.0 + float( fell & 7u ) ) );
			float mess = 1.0 - smoothstep( 0.0, birdDot, blot );
			diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.62, 0.61, 0.54 ), mess * 0.9 );
			dusty = max( dusty, mess * 0.8 );
		}
	}
	dusty = max( dusty, carDull );`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = mix( roughnessFactor, 0.92, dusty );')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n\t#ifdef USE_CLEARCOAT\n\t\tmaterial.clearcoat *= 1.0 - dusty;\n\t#endif');
  });
}
