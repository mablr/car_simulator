import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { colorGeo, openBox, welded } from './shapes';

/** Outlines seen from the side: z and y */
const BODY = [[-1.95, 0.32], [-1.98, 0.7], [-1.9, 0.92], [0.85, 0.95], [1.75, 0.8], [1.95, 0.62], [1.95, 0.32]];
const CABIN = [[-1.82, 0.9], [-1.55, 1.36], [-0.1, 1.42], [0.95, 0.92]];
const ROOF = [[-1.6, 1.38], [-1.5, 1.45], [-0.2, 1.5], [0.02, 1.44], [-0.1, 1.4]];
const DARK = 0x17181a, LIGHT = 0xe8ecee, REAR = 0x8a1512;

const extruded = (outline: number[][], width: number, bevel: number) =>
  new THREE.ExtrudeGeometry(new THREE.Shape(outline.map(([z, y]) => new THREE.Vector2(z, y))), { depth: width - bevel * 2, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1 })
    .translate(0, 0, -(width - bevel * 2) / 2)
    .rotateY(-Math.PI / 2);

/** An outline that runs clockwise, pushed outwards as a bevel would */
function grown(outline: number[][], by: number) {
  const n = outline.length;
  const out = outline.map(([z, y], i) => {
    const [r, s] = outline[(i + 1) % n];
    const l = Math.hypot(r - z, s - y);
    return [-(s - y) / l, (r - z) / l];
  });
  return outline.map(([z, y], i) => {
    const [a, b] = [out[(i + n - 1) % n], out[i]];
    // A sharp corner is cut short, as three.js does
    const k = by / Math.max(1, 1 + a[0] * b[0] + a[1] * b[1]);
    return [z + (a[0] + b[0]) * k, y + (a[1] + b[1]) * k];
  });
}

/** Leaves out the triangles that look straight down: what lies below hides them */
function noBelly(g: THREE.BufferGeometry) {
  const { position, normal } = g.attributes;
  const keep = Array.from({ length: position.count }, (_, i) => i).filter((i) => normal.getY(i) > -0.95);
  return new THREE.BufferGeometry().setAttribute('position', position).setAttribute('normal', normal).setAttribute('uv', g.attributes.uv).setIndex(keep).toNonIndexed();
}

function finished(paint: THREE.BufferGeometry[], cabin: THREE.BufferGeometry, trim: THREE.BufferGeometry[]) {
  const glass = welded(cabin);
  // The sloping front of the cabin is the windscreen
  const { normal } = glass.attributes;
  glass.setAttribute('aScreen', new THREE.BufferAttribute(Float32Array.from({ length: normal.count }, (_, i) => +(normal.getZ(i) > 0.3)), 1));
  return { paint: welded(mergeGeometries(paint)!), glass, trim: welded(mergeGeometries(trim)!) };
}

/** Small hatchback, 4.1 m: paint, glass and merged vertex-colored trim */
export function parkedCar() {
  const pillars = [-1, 1].flatMap((s) => [openBox(0.05, 0.5, 0.09, s * 0.77, 1.17, -0.62), openBox(0.05, 0.5, 0.2, s * 0.76, 1.15, -1.55)]);
  const wheels = [-1, 1].flatMap((s) => [-1.25, 1.27].map((z) => new THREE.CylinderGeometry(0.31, 0.31, 0.2, 8).toNonIndexed().rotateZ(Math.PI / 2).translate(s * 0.79, 0.31, z)));
  return finished([extruded(BODY, 1.76, 0.07), extruded(ROOF, 1.4, 0.04), ...pillars], extruded(CABIN, 1.5, 0.06), [
    ...[...wheels, openBox(1.7, 0.16, 3.7, 0, 0.27, 0), openBox(1.2, 0.14, 0.06, 0, 0.5, 2.0)].map((g) => colorGeo(g, DARK)),
    ...[-1, 1].map((s) => colorGeo(openBox(0.34, 0.12, 0.08, s * 0.62, 0.72, 1.95), LIGHT)),
    ...[-1, 1].map((s) => colorGeo(openBox(0.2, 0.26, 0.06, s * 0.74, 0.8, -2.0), REAR)),
  ]);
}

/** The same car from further off: sharp edges in place of bevels a dot wide, and nothing on the sides that are hidden */
export function parkedCarFar() {
  const pillars = [-1, 1].flatMap((s) => {
    const inside = s > 0 ? 'left' : 'right';
    return [openBox(0.05, 0.5, 0.09, s * 0.77, 1.17, -0.62, inside, 'top', 'bottom', 'front', 'back'), openBox(0.05, 0.5, 0.2, s * 0.76, 1.15, -1.55, inside, 'top', 'bottom', 'front', 'back')];
  });
  const wheels = [-1, 1].flatMap((s) => [-1.25, 1.27].flatMap((z) => {
    const side = new THREE.ShapeGeometry(new THREE.Shape(Array.from({ length: 8 }, (_, i) => new THREE.Vector2(Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)).multiplyScalar(0.31))));
    return [side.rotateY((s * Math.PI) / 2).translate(s * 0.89, 0.31, z), openBox(0.2, 0.3, 0.3, s * 0.79, 0.15, z, 'left', 'right', 'top', 'bottom')];
  }));
  const back = ['left', 'right', 'top', 'bottom', 'front'] as const, front = ['left', 'right', 'top', 'bottom', 'back'] as const;
  return finished([noBelly(extruded(grown(BODY, 0.07), 1.76, 0)), noBelly(extruded(grown(ROOF, 0.04), 1.4, 0)), ...pillars], noBelly(extruded(grown(CABIN, 0.06), 1.5, 0)), [
    ...[...wheels, openBox(1.7, 0.16, 3.7, 0, 0.27, 0, 'top', 'bottom'), openBox(1.2, 0.14, 0.06, 0, 0.5, 2.0, ...front)].map((g) => colorGeo(g, DARK)),
    ...[-1, 1].map((s) => colorGeo(openBox(0.34, 0.12, 0.08, s * 0.62, 0.72, 1.95, ...front), LIGHT)),
    ...[-1, 1].map((s) => colorGeo(openBox(0.2, 0.26, 0.06, s * 0.74, 0.8, -2.0, ...back), REAR)),
  ]);
}
