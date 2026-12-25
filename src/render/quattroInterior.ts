import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Vehicle } from '../physics/vehicle';
import { stepWheelSpring, type Shell, type WheelSpring } from './interior';
import { type Point, Projector, range } from './surface';
import { drawn, lettering } from './texture';

type Spot = [x: number, y: number, z: number];

/** Driver eye position for the 1985 Audi Sport Quattro S1 (LHD, y = 0 on the road). */
export const QUATTRO_EYE: [number, number, number] = [0.35, 1.15, -0.08];

/** Quick-ratio Group B rally steering rack turns per wheel steer radian. */
const STEERING_RATIO = 10.8;

// Authentic 1980s Group B rally cockpit palette (zero neon/sci-fi)
const FLOCK = 0x1e1f22;
const CHARCOAL = 0x26282c;
const SATIN_BLACK = 0x161719;
const DEEP_BLACK = 0x0d0e10;
const CAGE_WHITE = 0xe2e0d7;
const CAGE_PAD = 0x18191c;
const GUNMETAL = 0x454950;
const ALU = 0xa9adb2;
const CHROME = 0xc9cdd2;
const RALLY_YELLOW = 0xebb914;
const RALLY_RED = 0xc92218;
const NOMEX = 0x23252a;
const FLOOR_STEEL = 0x323438;

/** Smooth closed 2D outline matching CarModel / Interior window patches. */
const smooth = (outline: Point[]) =>
  new THREE.CatmullRomCurve3(outline.map(([a, b]) => new THREE.Vector3(a, b, 0)), true, 'centripetal')
    .getSpacedPoints(120)
    .map((p): Point => [p.x, p.y]);

function within(a: number, b: number, ring: Point[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [p, q] = [ring[i], ring[j]];
    if (p[1] > b !== q[1] > b && a < ((q[0] - p[0]) * (b - p[1])) / (q[1] - p[1]) + p[0]) inside = !inside;
  }
  return inside;
}

/** Parametric quad-strip surface through at(u, v) for u, v in [0, 1]. */
function sheet(at: (u: number, v: number) => Spot, nu: number, nv: number, scale: Point = [1, 1]) {
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      pos.push(...at(i / nu, j / nv));
      uv.push((i / nu) * scale[0], (j / nv) * scale[1]);
      if (i < nu && j < nv) {
        const a = j * (nu + 1) + i;
        index.push(a, a + 1, a + nu + 1, a + 1, a + nu + 2, a + nu + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

const path = (points: Spot[], closed = false) =>
  new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed, 'centripetal');

const tube = (points: Spot[], radius: number, steps = 20, sides = 8, closed = false) =>
  new THREE.TubeGeometry(path(points, closed), steps, radius, sides, closed);

/** Straight welded tubular steel member between two 3D points (low poly, crisp corners). */
function strut(a: Spot, b: Spot, radius: number, sides = 10) {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const dir = vb.clone().sub(va);
  const len = dir.length();
  const g = new THREE.CylinderGeometry(radius, radius, len, sides);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  const mid = va.add(vb).multiplyScalar(0.5);
  return g.applyMatrix4(new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)));
}

const block = (w: number, h: number, d: number, round = 0.005) =>
  new RoundedBoxGeometry(w, h, d, 2, Math.min(round, w / 2.01, h / 2.01, d / 2.01));

const disc = (r: number, depth: number, steps = 24) =>
  new THREE.CylinderGeometry(r, r, depth, steps).rotateX(Math.PI / 2);

const move = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);

/** Place local +z facing geometry toward the driver (`up` tilts skyward, `turn` rotates right). */
const facing = (g: THREE.BufferGeometry, x: number, y: number, z: number, up = 0, turn = 0) =>
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-up, Math.PI + turn, 0, 'YXZ')).setPosition(x, y, z));

function mirrored(g: THREE.BufferGeometry) {
  const m = (g.index ? g.toNonIndexed() : g.clone()).scale(-1, 1, 1);
  for (const { array, itemSize } of Object.values(m.attributes) as THREE.BufferAttribute[]) {
    for (let i = 0; i < array.length; i += itemSize * 3) {
      for (let c = 0; c < itemSize; c++) {
        [array[i + itemSize + c], array[i + itemSize * 2 + c]] = [array[i + itemSize * 2 + c], array[i + itemSize + c]];
      }
    }
  }
  return m;
}

/** Merge geometries sharing the same material into a single draw call with per-vertex colors. */
class Kit {
  private readonly parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(material: THREE.Material, g: THREE.BufferGeometry, color = 0xffffff) {
    const flat = g.index ? g.toNonIndexed() : g;
    const n = flat.attributes.position.count;
    const c = new THREE.Color(color);
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(colors, i * 3);
    flat.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    if (!flat.attributes.uv) flat.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    this.parts.set(material, [...(this.parts.get(material) ?? []), flat]);
    return this;
  }

  build(into: THREE.Object3D) {
    for (const [material, list] of this.parts) {
      const mesh = new THREE.Mesh(mergeGeometries(list), material);
      mesh.receiveShadow = !(material instanceof THREE.MeshBasicMaterial);
      into.add(mesh);
    }
  }
}

const tiled = (t: THREE.Texture, repeat: number) => {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.setScalar(repeat);
  return t;
};

/** Fine matte suede / flocked anti-glare rally dashboard grain. */
function flockGrain(ctx: CanvasRenderingContext2D) {
  const img = ctx.createImageData(128, 128);
  let seed = 1337;
  for (let i = 0; i < 128 * 128; i++) {
    seed = (seed * 16807) % 2147483647;
    const n = (seed / 2147483647) * 24;
    const v = Math.round(28 + n);
    img.data.set([v, v, v + 2, 255], i * 4);
  }
  ctx.putImageData(img, 0, 0);
}

/** Brushed satin crinkle-metal texture for rally switch panels & alloy plates. */
function brushedMetal(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = '#25272b';
  ctx.fillRect(0, 0, 128, 128);
  let seed = 4242;
  for (let y = 0; y < 128; y++) {
    seed = (seed * 48271) % 2147483647;
    const v = 32 + (seed % 18);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
    ctx.fillRect(0, y, 128, 1);
  }
  for (let i = 0; i < 600; i++) {
    seed = (seed * 48271) % 2147483647;
    const x = seed % 128;
    seed = (seed * 48271) % 2147483647;
    const y = seed % 128;
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, 14, 1);
  }
}

/** Woven amber-gold Kevlar backing texture for Group B rally bucket seats. */
function kevlarWeave(ctx: CanvasRenderingContext2D) {
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const over = (x + y) % 4 < 2;
      ctx.fillStyle = over ? '#8d742c' : '#2a261c';
      ctx.fillRect(x * 4, y * 4, 4, 4);
      ctx.fillStyle = over ? '#a88c38' : '#1b1913';
      ctx.fillRect(x * 4 + (over ? 1 : 0), y * 4 + (over ? 0 : 1), over ? 2 : 4, over ? 4 : 2);
    }
  }
}

/** Classic 1985 Audi Sport steering wheel horn pad emblem (four interlocking rings + heritage stripe). */
function audiHornEmblem(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = '#121316';
  ctx.fillRect(0, 0, 256, 256);
  const grad = ctx.createRadialGradient(128, 118, 10, 128, 128, 124);
  grad.addColorStop(0, '#272a30');
  grad.addColorStop(0.75, '#15171b');
  grad.addColorStop(1, '#0b0c0e');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(128, 128, 124, 0, Math.PI * 2);
  ctx.fill();

  // Four interlocking silver Audi rings
  ctx.strokeStyle = '#d9dde3';
  ctx.lineWidth = 7.5;
  const r = 24;
  const step = 34;
  const startX = 128 - step * 1.5;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.arc(startX + i * step, 114, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Audi Sport heritage angled stripes (grey, brown-gold, red)
  const stripes: [number, string][] = [[-36, '#8d9094'], [-12, '#c89b1c'], [12, '#cf241c']];
  for (const [ox, col] of stripes) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(128 + ox, 174);
    ctx.lineTo(128 + ox + 19, 174);
    ctx.lineTo(128 + ox + 28, 156);
    ctx.lineTo(128 + ox + 9, 156);
    ctx.closePath();
    ctx.fill();
  }
  lettering(ctx, 'SPORT', '700 18px', '#d8dce2', 128, 198);
}

/** Authentic 1985 Audi Sport Quattro center switch-panel silkscreen labels. */
function switchPanelFace(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = '#191b1f';
  ctx.fillRect(0, 0, 512, 512);
  // Subtle brushed metal lines
  ctx.fillStyle = 'rgba(255,255,255,0.025)';
  for (let y = 0; y < 512; y += 3) ctx.fillRect(0, y, 512, 1);

  // Outer mounting border + screw marks
  ctx.strokeStyle = '#3a3e46';
  ctx.lineWidth = 4;
  ctx.strokeRect(12, 12, 488, 488);

  // Header badge
  ctx.fillStyle = '#111215';
  ctx.fillRect(28, 26, 456, 42);
  ctx.fillStyle = '#cf241c';
  ctx.fillRect(36, 35, 14, 24);
  ctx.fillStyle = '#e8b81a';
  ctx.fillRect(54, 35, 14, 24);
  ctx.fillStyle = '#7e8186';
  ctx.fillRect(72, 35, 14, 24);
  lettering(ctx, 'AUDI SPORT  ·  QUATTRO S1', '700 22px', '#e4e2d8', 284, 48);

  // Row 1 labels (toggle switches)
  const row1 = ['IGN', 'FUEL 1', 'FUEL 2', 'FAN', 'LAMPS'];
  row1.forEach((lbl, i) => {
    const x = 64 + i * 96;
    lettering(ctx, lbl, '700 17px', '#d6d4cc', x, 118);
    ctx.fillStyle = '#2d3036';
    ctx.fillRect(x - 24, 132, 48, 4);
  });

  // Row 2 labels (diff locks & master cut-off)
  const row2 = ['MASTER', 'START', 'DIFF CTR', 'DIFF RR'];
  row2.forEach((lbl, i) => {
    const x = 84 + i * 114;
    lettering(ctx, lbl, '700 17px', i === 0 ? '#ff6454' : '#d6d4cc', x, 268);
  });

  // Audi Quattro drivetrain schematic box at lower center
  ctx.strokeStyle = '#5c6068';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(110, 368, 292, 114);
  // Axles & center shaft diagram
  ctx.strokeStyle = '#d4d8de';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(160, 405);
  ctx.lineTo(160, 455);
  ctx.moveTo(352, 405);
  ctx.lineTo(352, 455);
  ctx.moveTo(160, 430);
  ctx.lineTo(352, 430);
  ctx.stroke();
  // Wheel ticks
  ctx.fillStyle = '#d4d8de';
  for (const wx of [146, 338]) {
    ctx.fillRect(wx, 392, 28, 12);
    ctx.fillRect(wx, 456, 28, 12);
  }
  // Green diff lock dots (center & rear)
  for (const dx of [256, 352]) {
    ctx.fillStyle = '#33d65a';
    ctx.beginPath();
    ctx.arc(dx, 430, 9, 0, Math.PI * 2);
    ctx.fill();
  }
  lettering(ctx, 'QUATTRO 4WD LOCK', '600 15px', '#b8bcc4', 256, 384);
}

/** Static 3-pod auxiliary Ur-Quattro console gauges (VOLT, OIL TEMP, FUEL). */
function auxPodFace(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = '#111214';
  ctx.fillRect(0, 0, 512, 176);
  const pods: { cx: number; label: string; unit: string; marks: string[]; needleFrac: number }[] = [
    { cx: 88, label: 'VOLT', unit: 'V', marks: ['10', '12', '14', '16'], needleFrac: 0.68 },
    { cx: 256, label: 'ÖL TEMP', unit: '°C', marks: ['60', '100', '130', '170'], needleFrac: 0.44 },
    { cx: 424, label: 'FUEL', unit: 'L', marks: ['R', '1/2', '1/1'], needleFrac: 0.72 },
  ];
  for (const p of pods) {
    const cy = 92;
    const r = 68;
    const bg = ctx.createRadialGradient(p.cx, cy, 8, p.cx, cy, r);
    bg.addColorStop(0, '#181410');
    bg.addColorStop(0.82, '#0e0d0c');
    bg.addColorStop(1, '#3b2410');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(p.cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#303236';
    ctx.lineWidth = 4;
    ctx.stroke();

    const a0 = Math.PI * 0.8;
    const a1 = Math.PI * 2.2;
    const n = p.marks.length - 1;
    for (let i = 0; i <= n * 2; i++) {
      const f = i / (n * 2);
      const a = a0 + (a1 - a0) * f;
      const major = i % 2 === 0;
      ctx.strokeStyle = major ? '#ffcf91' : '#a87d4a';
      ctx.lineWidth = major ? 3 : 1.5;
      ctx.beginPath();
      ctx.moveTo(p.cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6));
      ctx.lineTo(p.cx + Math.cos(a) * (r - (major ? 16 : 11)), cy + Math.sin(a) * (r - (major ? 16 : 11)));
      ctx.stroke();
      if (major) {
        lettering(ctx, p.marks[i / 2], '700 14px', '#ffe6c0', p.cx + Math.cos(a) * (r - 29), cy + Math.sin(a) * (r - 29));
      }
    }
    lettering(ctx, p.label, '700 12px', '#d8a66a', p.cx, cy + 28);
    lettering(ctx, p.unit, '600 11px', '#9a8060', p.cx, cy + 43);
    // Static warm red-orange needle
    const na = a0 + (a1 - a0) * p.needleFrac;
    ctx.strokeStyle = '#ff4b1e';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(p.cx - Math.cos(na) * 12, cy - Math.sin(na) * 12);
    ctx.lineTo(p.cx + Math.cos(na) * (r - 12), cy + Math.sin(na) * (r - 12));
    ctx.stroke();
    ctx.fillStyle = '#18191c';
    ctx.beginPath();
    ctx.arc(p.cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();
  }
}

interface DialSpec {
  cx: number;
  cy: number;
  r: number;
  startAngle: number;
  endAngle: number;
  min: number;
  max: number;
  majorStep: number;
  minorDivs: number;
  title: string;
  subtitle: string;
  amberZone?: [number, number];
  redZone?: [number, number];
  formatLabel?: (v: number) => string;
  odometer?: boolean;
}

const CLUSTER_W = 1024;
const CLUSTER_H = 384;
const CLUSTER_PHYS_W = 0.376;
const CLUSTER_PHYS_H = CLUSTER_PHYS_W * (CLUSTER_H / CLUSTER_W);

const DIAL_TACH: DialSpec = {
  cx: 512,
  cy: 190,
  r: 136,
  startAngle: Math.PI * 0.75,
  endAngle: Math.PI * 2.25,
  min: 0,
  max: 9,
  majorStep: 1,
  minorDivs: 5,
  title: '×1000 U/min',
  subtitle: 'VDO',
  amberZone: [7.2, 7.8],
  redZone: [7.8, 9.0],
};

const DIAL_SPEED: DialSpec = {
  cx: 252,
  cy: 202,
  r: 106,
  startAngle: Math.PI * 0.75,
  endAngle: Math.PI * 2.25,
  min: 0,
  max: 240,
  majorStep: 20,
  minorDivs: 2,
  title: 'km/h',
  subtitle: 'VDO',
  odometer: true,
};

const DIAL_BOOST: DialSpec = {
  cx: 772,
  cy: 202,
  r: 106,
  startAngle: Math.PI * 0.75,
  endAngle: Math.PI * 2.25,
  min: -0.5,
  max: 2.5,
  majorStep: 0.5,
  minorDivs: 5,
  title: 'TURBO BAR',
  subtitle: 'VDO',
  amberZone: [1.8, 2.2],
  redZone: [2.2, 2.5],
  formatLabel: (v) => (v === 0 ? '0' : v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1)),
};

const DIAL_OIL: DialSpec = {
  cx: 76,
  cy: 132,
  r: 57,
  startAngle: Math.PI * 0.78,
  endAngle: Math.PI * 2.22,
  min: 0,
  max: 10,
  majorStep: 2,
  minorDivs: 2,
  title: 'ÖL BAR',
  subtitle: 'VDO',
  redZone: [0, 1.2],
};

const DIAL_TEMP: DialSpec = {
  cx: 948,
  cy: 132,
  r: 57,
  startAngle: Math.PI * 0.78,
  endAngle: Math.PI * 2.22,
  min: 50,
  max: 130,
  majorStep: 20,
  minorDivs: 2,
  title: '°C',
  subtitle: 'H₂O',
  amberZone: [105, 115],
  redZone: [115, 130],
};

function dialAngle(spec: DialSpec, value: number) {
  const f = THREE.MathUtils.clamp((value - spec.min) / (spec.max - spec.min), 0, 1);
  return spec.startAngle + (spec.endAngle - spec.startAngle) * f;
}

/** Paint a single 1980s amber-lit VDO analog dial face (static; needles are live 3D meshes). */
function drawVdoDial(ctx: CanvasRenderingContext2D, d: DialSpec) {
  const { cx, cy, r } = d;
  // Subtle recessed dark bezel shadow + warm 1980s tungsten/amber perimeter backlight
  const bg = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
  bg.addColorStop(0, '#161310');
  bg.addColorStop(0.76, '#0d0c0b');
  bg.addColorStop(0.93, '#2d1a0b');
  bg.addColorStop(1, '#543012');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();

  // Thin crisp amber backlit ring
  ctx.strokeStyle = 'rgba(255, 152, 56, 0.32)';
  ctx.lineWidth = r > 80 ? 3 : 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r - 3, d.startAngle - 0.06, d.endAngle + 0.06);
  ctx.stroke();

  // Colored warning / redline bands
  const band = (zone: [number, number] | undefined, color: string) => {
    if (!zone) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = r > 80 ? 11 : 7;
    ctx.beginPath();
    ctx.arc(cx, cy, r - (r > 80 ? 13 : 9), dialAngle(d, zone[0]), dialAngle(d, zone[1]));
    ctx.stroke();
  };
  band(d.amberZone, '#e8931a');
  band(d.redZone, '#d6281c');

  // Tick marks & crisp VDO numerals
  const steps = Math.round(((d.max - d.min) / d.majorStep) * d.minorDivs);
  const big = r > 120;
  const med = r > 80 && !big;
  for (let i = 0; i <= steps; i++) {
    const val = d.min + (i / steps) * (d.max - d.min);
    const a = dialAngle(d, val);
    const major = i % d.minorDivs === 0;
    const inRed = d.redZone ? val >= d.redZone[0] - 1e-4 && val <= d.redZone[1] + 1e-4 : false;
    const inAmber = d.amberZone ? val >= d.amberZone[0] - 1e-4 && val <= d.amberZone[1] + 1e-4 : false;
    const tickCol = inRed ? '#ff4634' : inAmber ? '#ffbe55' : major ? '#ffe8c2' : '#c99352';

    const rOut = r - 6;
    const rIn = r - (major ? (big ? 24 : med ? 19 : 13) : (big ? 15 : med ? 12 : 9));
    ctx.strokeStyle = tickCol;
    ctx.lineWidth = major ? (big ? 4 : med ? 3 : 2.2) : (big ? 2 : 1.5);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * rOut, cy + Math.sin(a) * rOut);
    ctx.lineTo(cx + Math.cos(a) * rIn, cy + Math.sin(a) * rIn);
    ctx.stroke();

    if (major) {
      // Skip 220/20 crowding only if tiny; all 5 gauges have generous spacing
      const label = d.formatLabel ? d.formatLabel(val) : `${Math.round(val)}`;
      const labelR = r - (big ? 43 : med ? 35 : 23);
      const fontSize = big ? 24 : med ? (d === DIAL_SPEED ? 16 : 17) : 13;
      lettering(ctx, label, `700 ${fontSize}px`, inRed ? '#ff5c4a' : '#fff0d6', cx + Math.cos(a) * labelR, cy + Math.sin(a) * labelR);
    }
  }

  // Dial legends
  lettering(ctx, d.title, `700 ${big ? 18 : med ? 15 : 12}px`, '#f4b56a', cx, cy + (big ? 58 : med ? 42 : 24));
  lettering(ctx, d.subtitle, `600 ${big ? 15 : med ? 13 : 10}px`, '#9e8160', cx, cy - (big ? 44 : med ? 34 : 17));

  // Classic mechanical drum odometer window inside the speedometer
  if (d.odometer) {
    ctx.fillStyle = '#08090a';
    ctx.fillRect(cx - 38, cy + 54, 76, 20);
    ctx.strokeStyle = '#484a4f';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(cx - 38, cy + 54, 76, 20);
    lettering(ctx, '085412', '700 13px', '#e8e4da', cx, cy + 65);
  }
}

/** Draw the full 1024×384 1985 Audi Sport Quattro S1 VDO instrument cluster plate. */
function drawQuattroCluster(ctx: CanvasRenderingContext2D) {
  // Crinkle matte charcoal backing plate
  ctx.fillStyle = '#111214';
  ctx.fillRect(0, 0, CLUSTER_W, CLUSTER_H);
  ctx.strokeStyle = '#25272b';
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, CLUSTER_W - 6, CLUSTER_H - 6);

  // Subtle Audi Sport heritage bar above center tach
  ctx.fillStyle = '#7c7e83';
  ctx.fillRect(466, 22, 26, 6);
  ctx.fillStyle = '#e6b41c';
  ctx.fillRect(496, 22, 32, 6);
  ctx.fillStyle = '#cf241c';
  ctx.fillRect(532, 22, 26, 6);

  drawVdoDial(ctx, DIAL_TACH);
  drawVdoDial(ctx, DIAL_SPEED);
  drawVdoDial(ctx, DIAL_BOOST);
  drawVdoDial(ctx, DIAL_OIL);
  drawVdoDial(ctx, DIAL_TEMP);

  // Left telltale frame & legends (live jewel meshes sit right above these labels)
  ctx.fillStyle = '#0a0b0d';
  ctx.fillRect(18, 224, 116, 126);
  ctx.strokeStyle = '#32343a';
  ctx.lineWidth = 2;
  ctx.strokeRect(18, 224, 116, 126);
  const telltales = ['DIFF', 'BOOST', 'OIL', 'BRAKE'];
  telltales.forEach((name, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const tx = 48 + col * 56;
    const ty = 266 + row * 56;
    lettering(ctx, name, '700 11px', '#b8b2a6', tx, ty + 14);
  });

  // Right gear indicator housing legend
  ctx.fillStyle = '#0a0b0d';
  ctx.fillRect(890, 224, 116, 126);
  ctx.strokeStyle = '#32343a';
  ctx.lineWidth = 2;
  ctx.strokeRect(890, 224, 116, 126);
  lettering(ctx, 'GEAR', '700 13px', '#c4aa82', 948, 240);
  lettering(ctx, '5-SPD', '600 11px', '#767066', 948, 338);
}

/** Draw a vintage 1980s crimson-red 7-segment LED gear digit (`R`, `N`, `1`..`5`). */
function drawGearLed(ctx: CanvasRenderingContext2D, label: string) {
  ctx.fillStyle = '#140504';
  ctx.fillRect(0, 0, 128, 128);
  // Faint unlit segment ghosting
  lettering(ctx, '8', '700 94px', 'rgba(95, 16, 12, 0.25)', 64, 68);
  // Warm red LED bloom
  const glow = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
  glow.addColorStop(0, 'rgba(255, 58, 24, 0.42)');
  glow.addColorStop(1, 'rgba(255, 30, 10, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 128, 128);
  lettering(ctx, label, '700 92px', '#ff3b1f', 64, 68);
}

/** Draw co-driver Halda / Tripmaster vintage red LED readout canvas. */
function drawHaldaScreen(ctx: CanvasRenderingContext2D, tripKm: number, stageSec: number, kmh: number) {
  ctx.fillStyle = '#0c0909';
  ctx.fillRect(0, 0, 256, 160);
  // Outer metal faceplate border
  ctx.strokeStyle = '#383a40';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 252, 156);
  lettering(ctx, 'HALDA  TRIPMASTER', '700 14px', '#d8d5cc', 128, 18);

  // Two dark-red acrylic LED windows
  const win = (y: number, h: number, tag: string, value: string, size: number) => {
    ctx.fillStyle = '#190505';
    ctx.fillRect(14, y, 228, h);
    ctx.strokeStyle = '#401818';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(14, y, 228, h);
    ctx.font = `700 11px "Helvetica Neue", Helvetica, Arial, sans-serif`;
    ctx.fillStyle = '#b98d84';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, 20, y + 12);
    lettering(ctx, value, `700 ${size}px`, '#ff341e', 142, y + h * 0.62);
  };

  const mins = Math.floor(stageSec / 60) % 100;
  const secs = Math.floor(stageSec) % 60;
  const timeStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  win(32, 54, 'TOTAL KM', tripKm.toFixed(2).padStart(5, '0'), 34);
  win(94, 52, 'STAGE / KMH', `${timeStr}  ${String(Math.min(299, Math.round(kmh))).padStart(3, '0')}`, 25);
}

/** Create a physical 3D tapered VDO gauge needle mesh pointing along +X with counterweight tail. */
function createNeedleGeometry(length: number, tail: number, baseHalfW: number) {
  const shape = new THREE.Shape([
    new THREE.Vector2(-tail, -baseHalfW * 1.15),
    new THREE.Vector2(length, -baseHalfW * 0.28),
    new THREE.Vector2(length, baseHalfW * 0.28),
    new THREE.Vector2(-tail, baseHalfW * 1.15),
  ]);
  return new THREE.ExtrudeGeometry(shape, { depth: 0.0014, bevelEnabled: false });
}

/**
 * Authentic 1985 Audi Sport Quattro S1 (Group B) first-person rally cockpit:
 * - Boxy matte-black flocked Ur-Quattro rally dashboard & angular binnacle hood
 * - Live amber-lit analog VDO gauge cluster with 5 real 3D rotating needles (Tach, Speed, Turbo Boost -0.5..+2.5 bar, Oil, Water),
 *   warm orange shift lamp, rally telltales, and red 7-segment gear indicator
 * - Deep-dish 3-spoke black suede rally steering wheel with yellow 12-o'clock centering stripe & Audi Sport horn pad
 * - Full welded tubular steel Group B roll cage (A-pillars, header, roof rails, diagonal, B-pillar main hoop, rear stays, door X-bars)
 * - Tall vertical aluminum hydraulic handbrake lever, 5-speed dog-leg gear shifter, co-driver Halda Tripmaster,
 *   Kevlar/Nomex rally bucket seats, stripped door cards with red fabric pull straps, and deformed headliner/window seals.
 */
export class QuattroInterior {
  readonly group = new THREE.Group();
  /** Roof lining and pillars built from `shell.glasshouse` so `Deformer` bends them in crashes. */
  readonly frame: THREE.Mesh;

  private readonly wheel = new THREE.Group();
  private readonly tachNeedle = new THREE.Group();
  private readonly speedNeedle = new THREE.Group();
  private readonly boostNeedle = new THREE.Group();
  private readonly oilNeedle = new THREE.Group();
  private readonly tempNeedle = new THREE.Group();

  private readonly shiftLampMat: THREE.MeshBasicMaterial;
  private readonly diffLampMat: THREE.MeshBasicMaterial;
  private readonly boostLampMat: THREE.MeshBasicMaterial;
  private readonly oilLampMat: THREE.MeshBasicMaterial;
  private readonly brakeLampMat: THREE.MeshBasicMaterial;

  private readonly gearTex: THREE.CanvasTexture;
  private readonly haldaTex: THREE.CanvasTexture;
  private readonly handbrakePivot = new THREE.Group();
  private readonly shifterPivot = new THREE.Group();
  private readonly cracks: THREE.LineSegments;

  // Smoothed analog animation states (zero per-frame allocations)
  private lastTime = -1;
  private readonly wheelSpring: WheelSpring = { angle: 0, vel: 0 };
  private smoothRpm = 1050;
  private smoothSpeed = 0;
  private smoothBoostBar = -0.38;
  private smoothOilBar = 2.4;
  private smoothWaterC = 86;
  private smoothHandbrake = 0;
  private shiftPitch = 0;
  private shiftRoll = 0;
  private tripKm = 0;
  private lastGear = 99;
  private haldaAt = -1;
  private haldaStamp = '';

  constructor(shell: Shell) {
    const flockTex = tiled(drawn(128, 128, flockGrain, 4), 16);
    const flock = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: flockTex,
      bumpMap: flockTex,
      bumpScale: 0.0025,
      roughness: 0.96,
      metalness: 0.02,
      emissive: 0x050506,
      side: THREE.DoubleSide,
      envMapIntensity: 0.35,
    });
    const matte = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.84,
      emissive: 0x060606,
      side: THREE.DoubleSide,
      envMapIntensity: 0.65,
    });
    const cageMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.25,
      emissive: 0x0a0a09,
      side: THREE.DoubleSide,
      envMapIntensity: 0.75,
    });
    const metal = new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.86,
      roughness: 0.34,
      side: THREE.DoubleSide,
      envMapIntensity: 0.75,
    });
    const panelMat = new THREE.MeshStandardMaterial({
      map: tiled(drawn(128, 128, brushedMetal, 4), 3),
      vertexColors: true,
      metalness: 0.55,
      roughness: 0.52,
      side: THREE.DoubleSide,
      envMapIntensity: 0.55,
    });
    const kevlar = new THREE.MeshStandardMaterial({
      map: tiled(drawn(64, 64, kevlarWeave, 4), 28),
      roughness: 0.48,
      metalness: 0.1,
      side: THREE.DoubleSide,
      envMapIntensity: 0.55,
    });
    const switchFaceMat = new THREE.MeshStandardMaterial({
      map: drawn(512, 512, switchPanelFace),
      roughness: 0.45,
      metalness: 0.45,
      envMapIntensity: 0.5,
    });
    const auxPodMat = new THREE.MeshBasicMaterial({
      map: drawn(512, 176, auxPodFace),
      toneMapped: false,
      fog: false,
    });
    const hornMat = new THREE.MeshStandardMaterial({
      map: drawn(256, 256, audiHornEmblem),
      roughness: 0.42,
      metalness: 0.2,
      envMapIntensity: 0.6,
    });

    const dynamicTex = (w: number, h: number, init: (ctx: CanvasRenderingContext2D) => void) => {
      const t = drawn(w, h, init, 4);
      t.generateMipmaps = false;
      t.minFilter = THREE.LinearFilter;
      return t;
    };
    this.gearTex = dynamicTex(128, 128, (ctx) => drawGearLed(ctx, '1'));
    this.haldaTex = dynamicTex(256, 160, (ctx) => drawHaldaScreen(ctx, 0, 0, 0));

    this.shiftLampMat = new THREE.MeshBasicMaterial({ color: 0x3b1a07, toneMapped: false, fog: false });
    this.diffLampMat = new THREE.MeshBasicMaterial({ color: 0x24d44c, toneMapped: false, fog: false });
    this.boostLampMat = new THREE.MeshBasicMaterial({ color: 0x2d1b06, toneMapped: false, fog: false });
    this.oilLampMat = new THREE.MeshBasicMaterial({ color: 0x2d0a08, toneMapped: false, fog: false });
    this.brakeLampMat = new THREE.MeshBasicMaterial({ color: 0x2d0a08, toneMapped: false, fog: false });

    // --- Merged static cockpit assemblies (low draw calls via Kit)
    const kit = new Kit();
    this.buildDashboard(kit, flock, matte, metal, panelMat, switchFaceMat, auxPodMat);
    this.buildHalda(kit, matte, metal);
    this.buildConsoleAndTunnel(kit, matte, metal, panelMat);
    this.buildRollCage(kit, cageMat, matte, metal);
    this.buildDoors(kit, matte, metal, panelMat, shell.paint);
    this.buildSeats(kit, matte, kevlar);
    this.buildFloorAndPedals(kit, matte, metal, panelMat);
    this.buildRoofDetails(kit, matte, metal);
    kit.build(this.group);

    // --- Live animated sub-assemblies
    this.buildVdoCluster(matte, metal);
    this.buildSteeringWheel(matte, metal, hornMat);
    this.buildHydraulicHandbrake(matte, metal);
    this.buildDogLegShifter(matte, metal);

    // --- Interior headliner & pillars from shell.glasshouse (carved open at windows)
    const above = [smooth(shell.screen), smooth(shell.rear)];
    const beside = smooth(shell.side);
    const { position } = shell.glasshouse.attributes;
    const from = shell.glasshouse.index!;
    const kept: number[] = [];
    for (let i = 0; i < from.count; i += 3) {
      const t = [from.getX(i), from.getX(i + 1), from.getX(i + 2)];
      const [x, y, z] = [0, 1, 2].map((c) => t.reduce((sum, v) => sum + position.getComponent(v, c), 0) / 3);
      if (above.some((ring) => within(x, z, ring)) || within(z, y, beside)) continue;
      kept.push(...t);
    }
    shell.glasshouse.setIndex(kept);
    this.frame = new THREE.Mesh(
      shell.glasshouse,
      new THREE.MeshStandardMaterial({
        color: 0x2d2f33,
        emissive: 0x060607,
        roughness: 0.92,
        side: THREE.BackSide,
        envMapIntensity: 0.75,
      }),
    );
    this.frame.castShadow = true;
    this.group.add(this.frame);

    // --- Rubber window seals projected onto the uncut glasshouse
    const whole = shell.glasshouse.clone().setIndex(from);
    const top = new Projector([whole], 'top');
    const sealMat = new THREE.MeshStandardMaterial({
      color: 0x090a0c,
      roughness: 0.65,
      side: THREE.DoubleSide,
      envMapIntensity: 0.35,
    });
    const closed = (ring: Point[]) => [...ring, ring[0], ring[1]];
    const seals = [
      ...[shell.screen, shell.rear].map((ring) => top.ribbon(closed(ring), 0.044, -0.004, true)),
      ...(['left', 'right'] as const).flatMap((view) => {
        const proj = new Projector([whole], view);
        return [
          proj.ribbon(closed(shell.side), 0.036, -0.004, true),
          // Interior matte-black B-pillar divider matching Quattro's exterior B-pillar at z = -0.43
          proj.ribbon([[-0.43, 0.93], [-0.43, 1.288]], 0.058, -0.005, false),
        ];
      }),
    ].filter((g) => g.attributes.position.count > 0);
    if (seals.length > 0) this.group.add(new THREE.Mesh(mergeGeometries(seals), sealMat));

    // --- Cracked windscreen spiderweb projected cleanly onto shell.screen
    const screenCx = shell.screen.reduce((s, p) => s + p[0], 0) / Math.max(1, shell.screen.length);
    const screenCz = shell.screen.reduce((s, p) => s + p[1], 0) / Math.max(1, shell.screen.length);
    const hit: Point = [screenCx + 0.14, screenCz + 0.03];
    const lines: number[] = [];
    const rays = 17;
    const random = (n: number) => Math.abs((Math.sin(n * 91.7) * 43758.5) % 1);
    const ends: (THREE.Vector3 | undefined)[][] = range(0, rays - 1, rays - 1).map((r) => {
      const points: (THREE.Vector3 | undefined)[] = [];
      for (let k = 0; k < 14; k++) {
        const angle = ((r + 0.5 * random(r)) / rays) * Math.PI * 2 + (random(r * 20 + k) - 0.5) * 0.16;
        const [a, b] = [hit[0] + Math.cos(angle) * k * 0.052, hit[1] + Math.sin(angle) * k * 0.052];
        points.push(within(a, b, above[0]) ? top.at(a, b)?.p : undefined);
      }
      return points;
    });
    const pushSeg = (a?: THREE.Vector3, b?: THREE.Vector3) => a && b && lines.push(...a.toArray(), ...b.toArray());
    ends.forEach((points, r) =>
      points.forEach((p, k) => {
        if (k) pushSeg(points[k - 1], p);
        if (k && random(r * 7 + k * 3) < 0.72 / Math.sqrt(k)) pushSeg(p, ends[(r + 1) % rays][k]);
      }),
    );
    const web = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    this.cracks = new THREE.LineSegments(web, new THREE.LineBasicMaterial({ color: 0xeaf0f4, transparent: true, opacity: 0.62 }));
    this.cracks.visible = false;
    this.group.add(this.cracks);
  }

  /** Boxy 1980s matte-black flocked Audi Ur-Quattro / Sport Quattro S1 dashboard & angular binnacle. */
  private buildDashboard(
    kit: Kit,
    flock: THREE.Material,
    matte: THREE.Material,
    metal: THREE.Material,
    panelMat: THREE.Material,
    switchFaceMat: THREE.Material,
    auxPodMat: THREE.Material,
  ) {
    // Full-width boxy flocked anti-glare top pad + stepped vertical fascia matching Quattro SCREEN curve
    kit.add(
      flock,
      sheet(
        (u, v) => {
          const x = 0.725 - u * 1.45;
          const front = 0.75 - 0.145 * (x / 0.725) ** 2;
          const back = 0.502 + 0.025 * (x / 0.725) ** 2;
          const profile: Point[] = [
            [front, 0.916],
            [front - (front - back) * 0.45, 0.922],
            [back + 0.015, 0.922],
            [back, 0.905],
            [back + 0.006, 0.815],
            [back + 0.032, 0.785],
            [back + 0.055, 0.71],
            [back + 0.12, 0.645],
          ];
          const p = path(profile.map(([z, y]): Spot => [x, y, z])).getPoint(v);
          return [p.x, p.y, p.z];
        },
        32,
        32,
        [2.2, 0.9],
      ),
      FLOCK,
    );

    // Defroster vent louver strip recessed near the windscreen base
    kit.add(matte, move(block(1.02, 0.012, 0.034, 0.003), 0, 0.921, 0.668), DEEP_BLACK);
    for (let i = -8; i <= 8; i++) {
      kit.add(matte, move(block(0.034, 0.006, 0.026, 0.001), i * 0.058, 0.925, 0.668), CHARCOAL);
    }

    // --- Iconic angular boxy Audi Ur-Quattro instrument binnacle hood (centered on driver x = 0.35)
    // Sloped forward shell keeps all front corners strictly inside the steep Quattro windscreen glass
    kit.add(
      flock,
      sheet(
        (u, v) => {
          const x = 0.142 + u * 0.416;
          const hoodPts: Point[] = [
            [0.455, 0.992],
            [0.495, 0.995],
            [0.562, 0.99],
            [0.625, 0.92],
          ];
          const p = path(hoodPts.map(([z, y]): Spot => [x, y, z])).getPoint(v);
          return [p.x, p.y, p.z];
        },
        10,
        14,
        [0.45, 0.25],
      ),
      FLOCK,
    );
    // Underside lip of the anti-glare visor hood so it has realistic thickness
    kit.add(flock, move(block(0.416, 0.016, 0.112, 0.004), 0.35, 0.986, 0.511), FLOCK);
    // Left & right angular binnacle side cheeks (tucked inside z <= 0.58)
    for (const s of [-1, 1]) {
      kit.add(flock, move(block(0.024, 0.142, 0.132, 0.005), 0.35 + s * 0.198, 0.924, 0.522), FLOCK);
      // Classic Audi Ur-Quattro flanking vertical switch pods on left/right edges of binnacle
      kit.add(matte, facing(block(0.034, 0.116, 0.032, 0.004), 0.35 + s * 0.214, 0.918, 0.498, 0.12), SATIN_BLACK);
      for (let k = 0; k < 3; k++) {
        const py = 0.954 - k * 0.034;
        kit.add(matte, facing(block(0.022, 0.022, 0.018, 0.003), 0.35 + s * 0.214, py, 0.484, 0.12), k === 0 && s < 0 ? RALLY_RED : CHARCOAL);
      }
    }
    // Lower binnacle shelf / recess floor & gauge backing bulkhead
    kit.add(matte, move(block(0.41, 0.022, 0.125, 0.005), 0.35, 0.85, 0.525), DEEP_BLACK);
    kit.add(matte, move(block(0.4, 0.145, 0.024, 0.004), 0.35, 0.922, 0.562), DEEP_BLACK);

    // Rectangular 1980s slatted Audi outer air vents (driver left & passenger right)
    for (const s of [-1, 1]) {
      const vx = s * 0.625;
      kit.add(matte, facing(block(0.092, 0.054, 0.024, 0.004), vx, 0.874, 0.522, 0.06, s * 0.15), DEEP_BLACK);
      for (const oy of [-0.015, -0.005, 0.005, 0.015]) {
        kit.add(matte, facing(block(0.082, 0.0035, 0.016, 0.001), vx, 0.874 + oy, 0.514, 0.06, s * 0.15), CHARCOAL);
      }
    }

    // --- Unified Center Ur-Quattro angled stack: vents, 3-pod aux gauges & rally metal switch panel
    // All details share one local coordinate plane so faces sit flush with zero offset or z-fighting.
    const stackMat = new THREE.Matrix4()
      .makeRotationFromEuler(new THREE.Euler(-0.14, Math.PI - 0.14, 0, 'YXZ'))
      .setPosition(0, 0.742, 0.548);
    const onStack = (material: THREE.Material, g: THREE.BufferGeometry, color?: number) =>
      kit.add(material, g.applyMatrix4(stackMat), color);

    // Outer boxy center stack housing (front face at local z = +0.04)
    onStack(matte, block(0.244, 0.336, 0.08, 0.008), SATIN_BLACK);

    // Twin rectangular center air vents at top of center stack (local y = +0.132)
    onStack(matte, block(0.204, 0.042, 0.012, 0.003).translate(0, 0.132, 0.041), DEEP_BLACK);
    for (const oy of [-0.011, 0, 0.011]) {
      onStack(matte, block(0.19, 0.003, 0.01, 0.001).translate(0, 0.132 + oy, 0.045), CHARCOAL);
    }
    onStack(matte, block(0.008, 0.038, 0.01, 0.001).translate(0, 0.132, 0.045), SATIN_BLACK);

    // Classic Audi Ur-Quattro 3-pod auxiliary gauges (VOLT / OIL TEMP / FUEL, local y = +0.068)
    onStack(auxPodMat, new THREE.PlaneGeometry(0.196, 0.067).translate(0, 0.068, 0.0415));
    for (const ox of [-0.065, 0, 0.065]) {
      onStack(matte, new THREE.TorusGeometry(0.0265, 0.0034, 8, 24).translate(ox, 0.068, 0.0445), DEEP_BLACK);
    }

    // Textured brushed-metal rally switch panel below aux pods (local y = -0.066)
    const spY = -0.066;
    const spW = 0.202;
    const spH = 0.184;
    onStack(panelMat, block(0.214, 0.194, 0.01, 0.003).translate(0, spY, 0.042), 0x8d9198);
    onStack(switchFaceMat, new THREE.PlaneGeometry(spW, spH).translate(0, spY, 0.0478));

    const spX = (px: number) => (px / 512 - 0.5) * spW;
    const spPosY = (py: number) => spY + (0.5 - py / 512) * spH;

    // Corner hex bolts on the rally switch panel
    for (const bx of [-0.092, 0.092]) {
      for (const by of [-0.082, 0.082]) {
        onStack(metal, disc(0.0045, 0.0045, 6).translate(bx, spY + by, 0.0495), ALU);
      }
    }

    // Row 1: 5 heavy-duty motorsport chrome toggle switches aligned pixel-exact below IGN/FUEL1/FUEL2/FAN/LAMPS
    for (let i = 0; i < 5; i++) {
      const tx = spX(64 + i * 96);
      const ty = spPosY(186);
      onStack(metal, disc(0.0065, 0.006, 6).translate(tx, ty, 0.05), CHROME);
      const bat = new THREE.CylinderGeometry(0.0022, 0.0028, 0.024, 8)
        .rotateX(Math.PI / 2 - (i % 2 === 0 ? 0.35 : -0.3))
        .translate(tx, ty, 0.061);
      onStack(metal, bat, CHROME);
      if (i < 2) {
        // Bright red flip-up FIA safety switch cover
        onStack(matte, block(0.016, 0.026, 0.018, 0.002).translate(tx, ty + 0.014, 0.058), RALLY_RED);
      }
    }

    // Row 2: Red FIA battery master cut-off key, red START button, and Quattro center/rear diff lock knobs
    const row2Y = spPosY(318);
    const masterX = spX(84);
    const startX = spX(198);
    onStack(matte, disc(0.014, 0.01, 16).translate(masterX, row2Y, 0.052), DEEP_BLACK);
    onStack(matte, block(0.032, 0.008, 0.015, 0.002).rotateZ(0.45).translate(masterX, row2Y, 0.061), RALLY_RED);
    onStack(metal, disc(0.0125, 0.007, 20).translate(startX, row2Y, 0.05), ALU);
    onStack(matte, disc(0.01, 0.011, 20).translate(startX, row2Y, 0.055), RALLY_RED);
    for (const px of [312, 426]) {
      const kx = spX(px);
      onStack(metal, disc(0.012, 0.009, 18).translate(kx, row2Y, 0.051), GUNMETAL);
      onStack(matte, block(0.0065, 0.021, 0.011, 0.002).translate(kx, row2Y, 0.059), CHARCOAL);
    }

    // Passenger grab bar / knee rail along passenger lower dash
    kit.add(matte, tube([[-0.18, 0.815, 0.505], [-0.21, 0.815, 0.47], [-0.55, 0.815, 0.47], [-0.58, 0.815, 0.505]], 0.012, 16, 8), SATIN_BLACK);
  }

  /** Co-driver's Halda / Tripmaster rally computer with crisp red LED trip digits & map light. */
  private buildHalda(kit: Kit, matte: THREE.Material, metal: THREE.Material) {
    const hx = -0.32;
    const hy = 0.962;
    const hz = 0.53;
    const hUp = 0.16;
    const hTurn = 0.12; // angled gently toward co-driver & visible from driver glance

    // Steel mounting bracket bolted to passenger dashboard top
    kit.add(metal, move(block(0.14, 0.012, 0.09, 0.002), hx, 0.925, hz + 0.02), GUNMETAL);
    for (const sx of [-0.062, 0.062]) {
      kit.add(metal, move(block(0.008, 0.055, 0.055, 0.002), hx + sx, 0.945, hz + 0.018), GUNMETAL);
    }
    // Boxy matte-black cast aluminum Halda Tripmaster body
    kit.add(matte, facing(block(0.168, 0.106, 0.072, 0.006), hx, hy, hz, hUp, hTurn), SATIN_BLACK);
    // Small top glare hood
    kit.add(matte, facing(block(0.172, 0.008, 0.032, 0.002).translate(0, 0.051, 0.044), hx, hy, hz, hUp, hTurn), DEEP_BLACK);

    // Live red LED display face
    const haldaMat = new THREE.MeshBasicMaterial({ map: this.haldaTex, toneMapped: false, fog: false });
    kit.add(haldaMat, facing(new THREE.PlaneGeometry(0.15, 0.094).translate(0, 0, 0.037), hx, hy, hz, hUp, hTurn));

    // Mechanical reset knobs & calibration toggle switches on the side/bottom of the Tripmaster
    for (const kx of [-0.052, 0.052]) {
      kit.add(matte, facing(disc(0.009, 0.014, 14).translate(kx, -0.058, 0.022), hx, hy, hz, hUp, hTurn), CHARCOAL);
      kit.add(metal, facing(disc(0.004, 0.016, 10).translate(kx, -0.058, 0.023), hx, hy, hz, hUp, hTurn), CHROME);
    }
    for (const sx of [-0.018, 0.018]) {
      kit.add(
        metal,
        facing(new THREE.CylinderGeometry(0.002, 0.0025, 0.018, 8).rotateX(Math.PI / 2 - 0.3).translate(sx, -0.058, 0.024), hx, hy, hz, hUp, hTurn),
        CHROME,
      );
    }

    // Flexible gooseneck co-driver map reading light anchored near passenger A-pillar
    kit.add(matte, tube([[-0.60, 0.918, 0.56], [-0.56, 1.03, 0.49], [-0.47, 1.06, 0.43], [-0.43, 1.01, 0.41]], 0.006, 16, 8), SATIN_BLACK);
    kit.add(matte, facing(new THREE.CylinderGeometry(0.009, 0.015, 0.036, 14).rotateX(Math.PI / 2), -0.43, 1.005, 0.41, -0.6, 0.25), DEEP_BLACK);
  }

  /** Live 5-gauge VDO analog cluster with 3D matte-black bezels, 3D rotating needles, shift light & gear LED. */
  private buildVdoCluster(matte: THREE.Material, metal: THREE.Material) {
    const cluster = new THREE.Group();
    cluster.position.set(0.35, 0.924, 0.528);
    cluster.rotation.set(-0.17, Math.PI, 0, 'YXZ');

    const dialTex = drawn(CLUSTER_W, CLUSTER_H, drawQuattroCluster);
    const dialMat = new THREE.MeshBasicMaterial({ map: dialTex, toneMapped: false, fog: false });
    const faceMesh = new THREE.Mesh(new THREE.PlaneGeometry(CLUSTER_PHYS_W, CLUSTER_PHYS_H), dialMat);
    cluster.add(faceMesh);

    // Helper: convert 1024×384 canvas pixels into cluster-local metres
    const toLocal = (px: number, py: number): [number, number] => [
      (px / CLUSTER_W - 0.5) * CLUSTER_PHYS_W,
      (0.5 - py / CLUSTER_H) * CLUSTER_PHYS_H,
    ];
    const pxScale = CLUSTER_PHYS_W / CLUSTER_W;

    // 3D cylindrical recessed bezels around all 5 VDO gauges + hooded shift light housing (merged into 1 Kit!)
    const bezelKit = new Kit();
    const allDials: [DialSpec, THREE.Group][] = [
      [DIAL_TACH, this.tachNeedle],
      [DIAL_SPEED, this.speedNeedle],
      [DIAL_BOOST, this.boostNeedle],
      [DIAL_OIL, this.oilNeedle],
      [DIAL_TEMP, this.tempNeedle],
    ];

    const needleMat = new THREE.MeshBasicMaterial({ color: 0xff461a, toneMapped: false, fog: false });

    for (const [spec, pivot] of allDials) {
      const [lx, ly] = toLocal(spec.cx, spec.cy);
      const pr = spec.r * pxScale;
      // Outer matte-black 3D VDO bezel ring protruding forward toward driver
      bezelKit.add(
        matte,
        new THREE.TorusGeometry(pr + 0.0012, spec.r > 80 ? 0.0036 : 0.0026, 8, 36).translate(lx, ly, 0.0065),
        SATIN_BLACK,
      );
      // Inner cylinder wall so dial feels deeply recessed
      bezelKit.add(
        matte,
        new THREE.CylinderGeometry(pr + 0.001, pr + 0.001, 0.009, 32, 1, true).rotateX(Math.PI / 2).translate(lx, ly, 0.004),
        DEEP_BLACK,
      );
      // Stationary matte-black center hub cap merged into bezelKit (saves 5 draw calls)
      const hubR = spec.r > 120 ? 0.0068 : spec.r > 80 ? 0.0054 : 0.0038;
      bezelKit.add(matte, disc(hubR, 0.0032, 18).translate(lx, ly, 0.0048), SATIN_BLACK);

      // Live rotating 3D needle
      const needleLen = pr * 0.84;
      const tailLen = pr * 0.22;
      const halfW = spec.r > 120 ? 0.0021 : spec.r > 80 ? 0.0017 : 0.0013;
      const needleMesh = new THREE.Mesh(createNeedleGeometry(needleLen, tailLen, halfW), needleMat);
      needleMesh.position.z = 0.0005;
      pivot.add(needleMesh);
      pivot.position.set(lx, ly, 0.0025);
      pivot.rotation.z = -dialAngle(spec, spec.min);
      cluster.add(pivot);
    }

    // Hooded external warm-orange motorsport shift light at top of tachometer binnacle
    bezelKit.add(metal, new THREE.CylinderGeometry(0.011, 0.011, 0.022, 18, 1, true).rotateX(Math.PI / 2).translate(0, 0.072, 0.012), GUNMETAL);
    bezelKit.add(matte, disc(0.0105, 0.008, 16).translate(0, 0.072, 0.003), DEEP_BLACK);
    bezelKit.build(cluster);

    const shiftBulb = new THREE.Mesh(new THREE.SphereGeometry(0.0082, 14, 10), this.shiftLampMat);
    shiftBulb.scale.set(1, 1, 0.65);
    shiftBulb.position.set(0, 0.072, 0.01);
    cluster.add(shiftBulb);

    // 4 Live rally telltale warning jewel lamps (left lower panel: DIFF, BOOST, OIL, BRAKE)
    const lamps: [number, number, THREE.MeshBasicMaterial][] = [
      [48, 256, this.diffLampMat],
      [104, 256, this.boostLampMat],
      [48, 312, this.oilLampMat],
      [104, 312, this.brakeLampMat],
    ];
    const lampGeo = new THREE.PlaneGeometry(0.013, 0.0075);
    for (const [px, py, mat] of lamps) {
      const [lx, ly] = toLocal(px, py);
      const m = new THREE.Mesh(lampGeo, mat);
      m.position.set(lx, ly, 0.0018);
      cluster.add(m);
    }

    // Live red 7-segment LED gear readout (right lower panel)
    const [gx, gy] = toLocal(948, 289);
    const gearMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.032, 0.032),
      new THREE.MeshBasicMaterial({ map: this.gearTex, toneMapped: false, fog: false }),
    );
    gearMesh.position.set(gx, gy, 0.0018);
    cluster.add(gearMesh);

    this.group.add(cluster);
  }

  /** Deep-dish 3-spoke black suede rally steering wheel with yellow centering stripe & Audi Sport horn pad. */
  private buildSteeringWheel(matte: THREE.Material, metal: THREE.Material, hornMat: THREE.Material) {
    const column = new THREE.Group();
    column.position.set(0.35, 0.87, 0.365);
    column.rotation.set(-0.32, Math.PI, 0, 'YXZ');

    // Fixed steering column shroud + classic 1980s Audi turn-signal & wiper stalks
    const fixed = new Kit();
    fixed.add(matte, move(block(0.092, 0.088, 0.21, 0.018), 0, -0.006, -0.175), SATIN_BLACK);
    // Collapsible corrugated column neck behind wheel hub
    fixed.add(matte, disc(0.044, 0.065, 22).translate(0, 0, -0.088), DEEP_BLACK);
    for (const s of [-1, 1]) {
      fixed.add(
        matte,
        tube(
          [
            [s * 0.038, -0.006, -0.11],
            [s * 0.105, 0.002, -0.102],
            [s * 0.155, 0.012, -0.09],
          ],
          0.0055,
          10,
          8,
        ),
        DEEP_BLACK,
      );
      fixed.add(matte, move(block(0.022, 0.014, 0.014, 0.004), s * 0.156, 0.013, -0.089), CHARCOAL);
    }
    fixed.build(column);

    // Rotating deep-dish 3-spoke black suede rally steering wheel
    const R = 0.168;
    const DISH = -0.056;
    const wKit = new Kit();

    // Thick matte-black suede circular rim
    wKit.add(matte, new THREE.TorusGeometry(R, 0.0165, 14, 64), 0x18191d);
    // Iconic yellow top-center 12-o'clock centering stripe
    wKit.add(matte, new THREE.TorusGeometry(R, 0.0172, 12, 8, 0.14).rotateZ(Math.PI / 2 - 0.07), RALLY_YELLOW);
    // Subtle yellow inner stitching ring
    wKit.add(matte, new THREE.TorusGeometry(R - 0.014, 0.0011, 5, 48), 0x997c1e);

    // 3 matte-black anodized aluminum deep-dish spokes (left, right, bottom) with drilled lightening holes
    const spokeAngles = [Math.PI + 0.13, -0.13, -Math.PI / 2];
    for (const ang of spokeAngles) {
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const tx = -sa;
      const ty = ca;
      const spoke = sheet(
        (u, v) => {
          const r = 0.044 + (R - 0.05) * v;
          const halfW = (0.019 - 0.0055 * v) * (u * 2 - 1);
          const z = DISH * (1 - v) ** 1.15;
          return [ca * r + tx * halfW, sa * r + ty * halfW, z];
        },
        4,
        10,
      );
      wKit.add(metal, spoke, 0x26282d);
      // Spoke back thickness so side angles look solid
      const spokeBack = sheet(
        (u, v) => {
          const r = 0.044 + (R - 0.05) * v;
          const halfW = (0.019 - 0.0055 * v) * (1 - u * 2);
          const z = DISH * (1 - v) ** 1.15 - 0.0045;
          return [ca * r + tx * halfW, sa * r + ty * halfW, z];
        },
        4,
        10,
      );
      wKit.add(matte, spokeBack, DEEP_BLACK);

      // 2 iconic circular lightening holes along each spoke (recessed dark disc + silver chamfer ring)
      for (const frac of [0.36, 0.68]) {
        const hr = 0.044 + (R - 0.05) * frac;
        const hz = DISH * (1 - frac) ** 1.15 + 0.0012;
        const holeR = frac < 0.5 ? 0.0082 : 0.0068;
        const tilt = Math.atan2(-DISH, R - 0.05);
        const holeMatrix = new THREE.Matrix4()
          .makeRotationZ(ang)
          .multiply(new THREE.Matrix4().makeRotationY(-tilt));
        const nx = -ca * Math.sin(tilt);
        const ny = -sa * Math.sin(tilt);
        const nz = Math.cos(tilt);
        const darkHole = new THREE.CircleGeometry(holeR, 16)
          .applyMatrix4(holeMatrix)
          .translate(ca * hr + nx * 0.001, sa * hr + ny * 0.001, hz + nz * 0.001);
        const chamfer = new THREE.TorusGeometry(holeR, 0.0013, 6, 18)
          .applyMatrix4(holeMatrix)
          .translate(ca * hr + nx * 0.0015, sa * hr + ny * 0.0015, hz + nz * 0.0015);
        wKit.add(matte, darkHole, 0x050506);
        wKit.add(metal, chamfer, 0x6f737a);
      }
    }

    // Recessed center hub plate + 6 silver Allen mounting bolts
    wKit.add(metal, disc(0.052, 0.012, 28).translate(0, 0, DISH - 0.004), 0x232529);
    wKit.add(metal, new THREE.TorusGeometry(0.032, 0.0022, 8, 28).translate(0, 0, DISH + 0.004), ALU);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      wKit.add(metal, disc(0.0028, 0.004, 6).translate(Math.cos(a) * 0.041, Math.sin(a) * 0.041, DISH + 0.004), CHROME);
    }

    // Classic Audi Sport horn button boss
    wKit.add(matte, disc(0.0295, 0.012, 28).translate(0, 0, DISH + 0.006), SATIN_BLACK);
    wKit.add(hornMat, new THREE.CircleGeometry(0.028, 28).translate(0, 0, DISH + 0.0125));

    wKit.build(this.wheel);
    column.add(this.wheel);
    this.group.add(column);
  }

  /** Raised motorsport center transmission tunnel & rear floor brace. */
  private buildConsoleAndTunnel(kit: Kit, matte: THREE.Material, metal: THREE.Material, panelMat: THREE.Material) {
    // Boxy raised sheet-metal Quattro transmission / center-diff tunnel
    kit.add(panelMat, move(block(0.24, 0.28, 1.24, 0.018), 0, 0.42, 0.08), 0x3b3e44);
    // Forward bulkhead rise joining center console
    kit.add(matte, move(block(0.23, 0.22, 0.24, 0.012), 0, 0.56, 0.62), SATIN_BLACK);
    // Exposed aluminum dog-leg shifter base plate with corner bolts
    kit.add(metal, move(block(0.135, 0.014, 0.155, 0.004), -0.01, 0.564, 0.305), ALU);
    for (const bx of [-0.056, 0.056]) {
      for (const bz of [-0.064, 0.064]) {
        kit.add(metal, move(disc(0.004, 0.006, 6).rotateX(Math.PI / 2), -0.01 + bx, 0.573, 0.305 + bz), CHROME);
      }
    }
    // Pleated rubber shift boot collar
    kit.add(
      matte,
      new THREE.CylinderGeometry(0.028, 0.044, 0.045, 16).translate(-0.01, 0.59, 0.305),
      DEEP_BLACK,
    );

    // Hydraulic handbrake mounting tower beside the right side of the steering column
    kit.add(metal, move(block(0.068, 0.10, 0.115, 0.004), 0.118, 0.595, 0.39), GUNMETAL);
    // Horizontal master cylinder + braided stainless hydraulic brake line
    kit.add(metal, new THREE.CylinderGeometry(0.018, 0.018, 0.095, 16).rotateX(Math.PI / 2).translate(0.118, 0.615, 0.465), ALU);
    kit.add(metal, tube([[0.118, 0.615, 0.51], [0.105, 0.59, 0.58], [0.09, 0.54, 0.66]], 0.0045, 10, 6), CHROME);

    // Red FIA Halon fire extinguisher strapped to the co-driver floorboard
    kit.add(matte, new THREE.CylinderGeometry(0.052, 0.052, 0.30, 20).rotateZ(Math.PI / 2).translate(-0.36, 0.335, 0.44), RALLY_RED);
    kit.add(metal, new THREE.CylinderGeometry(0.016, 0.022, 0.055, 12).rotateZ(Math.PI / 2).translate(-0.195, 0.335, 0.44), CHROME);
    for (const ox of [-0.08, 0.08]) {
      kit.add(metal, new THREE.TorusGeometry(0.054, 0.0045, 6, 20).rotateY(Math.PI / 2).translate(-0.36 + ox, 0.335, 0.44), ALU);
    }
  }

  /** Tall vertical billet-aluminum hydraulic rally handbrake lever beside the steering wheel. */
  private buildHydraulicHandbrake(matte: THREE.Material, metal: THREE.Material) {
    this.handbrakePivot.position.set(0.118, 0.62, 0.39);
    this.handbrakePivot.rotation.set(-0.06, 0, -0.05, 'YXZ');

    const hbKit = new Kit();
    // Machined billet aluminum clevis & tapered vertical lever shaft
    hbKit.add(metal, move(block(0.026, 0.042, 0.032, 0.004), 0, 0.012, 0), ALU);
    hbKit.add(metal, move(block(0.014, 0.175, 0.024, 0.003), 0, 0.105, 0), ALU);
    // 3 machined rally lightening dimples on the vertical aluminum shaft
    for (const ly of [0.065, 0.105, 0.145]) {
      hbKit.add(matte, new THREE.CylinderGeometry(0.0055, 0.0055, 0.016, 12).rotateZ(Math.PI / 2).translate(0, ly, 0), DEEP_BLACK);
    }
    // Tall grooved dark foam/rubber vertical rally handgrip right beside wheel rim
    hbKit.add(matte, new THREE.CylinderGeometry(0.0155, 0.0145, 0.105, 18).translate(0, 0.232, 0), 0x191a1d);
    // Machined gold/red anodized rally top button & collar rings
    hbKit.add(metal, new THREE.CylinderGeometry(0.016, 0.016, 0.008, 18).translate(0, 0.18, 0), RALLY_RED);
    hbKit.add(metal, new THREE.CylinderGeometry(0.013, 0.015, 0.014, 18).translate(0, 0.289, 0), ALU);
    hbKit.build(this.handbrakePivot);

    this.group.add(this.handbrakePivot);
  }

  /** 5-speed dog-leg rally gear shifter with brushed steel rod & matte-black golfball knob. */
  private buildDogLegShifter(matte: THREE.Material, metal: THREE.Material) {
    this.shifterPivot.position.set(-0.01, 0.575, 0.305);

    const sKit = new Kit();
    // Brushed steel rally shift stalk
    sKit.add(metal, new THREE.CylinderGeometry(0.0065, 0.008, 0.215, 14).translate(0, 0.11, 0), CHROME);
    // Reverse lockout collar ring
    sKit.add(metal, new THREE.CylinderGeometry(0.012, 0.011, 0.022, 16).translate(0, 0.178, 0), GUNMETAL);
    // Classic matte-black rally golfball/sphere gear knob
    sKit.add(matte, new THREE.SphereGeometry(0.024, 20, 16).translate(0, 0.228, 0), 0x16171a);
    // Subtle silver/red shift cap insert on top of knob
    sKit.add(metal, new THREE.CylinderGeometry(0.012, 0.012, 0.003, 18).translate(0, 0.251, 0), 0x3b3d42);
    sKit.build(this.shifterPivot);

    this.group.add(this.shifterPivot);
  }

  /** Full FIA Group B welded tubular steel roll cage aligned precisely inside the Quattro glasshouse. */
  private buildRollCage(kit: Kit, cageMat: THREE.Material, matte: THREE.Material, metal: THREE.Material) {
    const MAIN_R = 0.021;
    const BAR_R = 0.0185;
    const DIAG_R = 0.0165;

    // --- B-pillar Main Hoop (at z = -0.42, right behind the bucket seats & B-pillar)
    const hoopPts: Spot[] = [
      [0.685, 0.28, -0.42],
      [0.685, 0.87, -0.42],
      [0.635, 1.07, -0.42],
      [0.525, 1.282, -0.42],
      [0.24, 1.298, -0.42],
      [-0.24, 1.298, -0.42],
      [-0.525, 1.282, -0.42],
      [-0.635, 1.07, -0.42],
      [-0.685, 0.87, -0.42],
      [-0.685, 0.28, -0.42],
    ];
    kit.add(cageMat, tube(hoopPts, MAIN_R, 44, 10), CAGE_WHITE);

    // Main hoop horizontal harness bar & iconic full diagonal brace behind the seats
    kit.add(cageMat, strut([0.67, 0.77, -0.42], [-0.67, 0.77, -0.42], BAR_R), CAGE_WHITE);
    kit.add(cageMat, strut([0.505, 1.268, -0.42], [-0.66, 0.31, -0.42], DIAG_R), CAGE_WHITE);
    // Secondary lower cross-strut on main hoop
    kit.add(cageMat, strut([0.67, 0.31, -0.42], [-0.67, 0.31, -0.42], DIAG_R), CAGE_WHITE);

    // --- Windshield header crossbar (cleanly beneath roof y = 1.325 at z = 0.25)
    kit.add(
      cageMat,
      tube(
        [
          [0.505, 1.272, 0.265],
          [0.24, 1.284, 0.25],
          [0, 1.288, 0.245],
          [-0.24, 1.284, 0.25],
          [-0.505, 1.272, 0.265],
        ],
        BAR_R,
        24,
        10,
      ),
      CAGE_WHITE,
    );

    // Roof diagonal stiffening tube
    kit.add(cageMat, strut([0.50, 1.274, 0.258], [-0.515, 1.284, -0.415], 0.015), CAGE_WHITE);
    // Under-dash firewall tie bar connecting left & right A-pillar legs
    kit.add(cageMat, strut([0.68, 0.74, 0.56], [-0.68, 0.74, 0.56], DIAG_R), CAGE_WHITE);

    // Left & right symmetrical cage members: A-pillar legs, roof rails, door X-bars, rear stays & gussets
    for (const s of [-1, 1]) {
      // Front A-pillar leg: floor footplate -> dash flank -> steep A-pillar up to cantrail
      kit.add(
        cageMat,
        tube(
          [
            [s * 0.685, 0.28, 0.55],
            [s * 0.685, 0.62, 0.565],
            [s * 0.66, 0.88, 0.582],
            [s * 0.618, 0.98, 0.54],
            [s * 0.562, 1.13, 0.42],
            [s * 0.505, 1.272, 0.265],
          ],
          BAR_R,
          28,
          10,
        ),
        CAGE_WHITE,
      );

      // Roof longitudinal cantrail bar (A-pillar top -> B-pillar main hoop)
      kit.add(cageMat, strut([s * 0.505, 1.272, 0.265], [s * 0.525, 1.282, -0.42], BAR_R), CAGE_WHITE);

      // Side door protection X-bars + sill bar (below side window beltline y = 0.935)
      kit.add(cageMat, strut([s * 0.685, 0.36, 0.55], [s * 0.685, 0.74, -0.42], DIAG_R), CAGE_WHITE);
      kit.add(cageMat, strut([s * 0.685, 0.70, 0.56], [s * 0.685, 0.36, -0.42], DIAG_R), CAGE_WHITE);
      kit.add(cageMat, strut([s * 0.685, 0.32, 0.55], [s * 0.685, 0.32, -0.42], 0.015), CAGE_WHITE);

      // Rear strut-tower backstay sloping back behind the main hoop
      kit.add(cageMat, strut([s * 0.52, 1.252, -0.42], [s * 0.535, 0.60, -1.16], BAR_R), CAGE_WHITE);

      // Welded steel floor mounting footplates & A-pillar perforated reinforcement gusset
      kit.add(metal, move(block(0.085, 0.012, 0.11, 0.002), s * 0.685, 0.275, 0.55), GUNMETAL);
      kit.add(metal, move(block(0.085, 0.012, 0.11, 0.002), s * 0.685, 0.275, -0.42), GUNMETAL);
      kit.add(metal, move(block(0.014, 0.075, 0.05, 0.002).rotateX(-0.7), s * 0.582, 1.115, 0.45), GUNMETAL);
    }

    // Rear turret cross-brace linking left & right backstays
    kit.add(cageMat, strut([0.535, 0.60, -1.16], [-0.535, 0.60, -1.16], DIAG_R), CAGE_WHITE);

    // Matte-black high-density FIA rollbar foam padding near driver's head (left cantrail + driver header)
    kit.add(matte, strut([0.512, 1.275, 0.20], [0.523, 1.281, -0.34], 0.025), CAGE_PAD);
    kit.add(matte, strut([0.45, 1.276, 0.26], [0.16, 1.286, 0.248], 0.024), CAGE_PAD);
    // Zip-tie bands securing the foam padding
    for (const pz of [0.14, -0.05, -0.25]) {
      kit.add(matte, new THREE.TorusGeometry(0.0255, 0.0022, 6, 16).translate(0.518, 1.278, pz), DEEP_BLACK);
    }
  }

  /** Lightweight stripped Group B door cards with painted steel upper sills & bright red fabric pull straps. */
  private buildDoors(kit: Kit, matte: THREE.Material, metal: THREE.Material, panelMat: THREE.Material, paint: THREE.Material) {
    const both = (material: THREE.Material, g: THREE.BufferGeometry, color?: number) => {
      kit.add(material, mirrored(g), color);
      kit.add(material, g, color);
    };

    // Outer painted steel upper door sill strip visible beneath side glass (y = 0.87..0.934)
    // If shell.paint carries a UV-mapped livery map, match its pearl-white base cleanly so livery text doesn't stretch across the sill.
    const doorPaint = (paint as THREE.MeshStandardMaterial).map
      ? new THREE.MeshStandardMaterial({
          color: 0xf2f1eb,
          roughness: 0.34,
          metalness: 0.12,
          side: THREE.DoubleSide,
          envMapIntensity: 0.72,
        })
      : paint;
    both(
      doorPaint,
      sheet(
        (u, v) => {
          const z = -0.45 + 1.04 * u;
          const frontTaper = 0.018 * Math.max(0, (z - 0.32) / 0.27);
          const x = 0.742 - frontTaper - 0.016 * v;
          const y = 0.934 - 0.066 * v;
          return [x, y, z];
        },
        12,
        4,
      ),
    );

    // Flat lightweight stripped matte-black GRP/alloy inner door card below beltline
    both(
      panelMat,
      sheet(
        (u, v) => {
          const z = -0.45 + 1.04 * u;
          const frontTaper = 0.018 * Math.max(0, (z - 0.32) / 0.27);
          const y = 0.868 - 0.58 * v;
          const x = 0.728 - frontTaper + 0.012 * v;
          return [x, y, z];
        },
        10,
        10,
        [1.1, 0.6],
      ),
      0x2c2e33,
    );

    // Rear quarter interior panels behind B-pillar (-0.45 to -1.22)
    both(
      matte,
      sheet(
        (u, v) => {
          const z = -0.45 - 0.78 * u;
          const y = 0.925 - 0.62 * v;
          const x = 0.735 - 0.045 * u + 0.01 * v;
          return [x, y, z];
        },
        8,
        8,
      ),
      SATIN_BLACK,
    );

    // Exposed silver rivets along the stripped door card perimeter
    for (const rz of [-0.36, -0.1, 0.16, 0.42]) {
      const ft = 0.018 * Math.max(0, (rz - 0.32) / 0.27);
      both(metal, move(disc(0.004, 0.004, 8).rotateY(Math.PI / 2), 0.725 - ft, 0.845, rz), ALU);
      both(metal, move(disc(0.004, 0.004, 8).rotateY(Math.PI / 2), 0.734 - ft, 0.34, rz), ALU);
    }

    // Recessed inner metal door-release latch pocket + chrome pull handle
    both(matte, move(block(0.014, 0.056, 0.11, 0.004), 0.726, 0.822, 0.32), DEEP_BLACK);
    both(metal, move(block(0.012, 0.018, 0.072, 0.003), 0.717, 0.822, 0.32), CHROME);

    // Iconic bright red woven nylon rally door pull strap mounted cleanly above the door X-bars
    both(
      matte,
      tube(
        [
          [0.725, 0.825, 0.18],
          [0.698, 0.79, 0.16],
          [0.698, 0.735, 0.11],
          [0.725, 0.705, 0.09],
        ],
        0.0095,
        14,
        8,
      ),
      RALLY_RED,
    );
    for (const [y, z] of [
      [0.828, 0.18],
      [0.702, 0.09],
    ]) {
      both(metal, move(block(0.01, 0.016, 0.036, 0.002), 0.726, y, z), ALU);
    }
  }

  /** Deep-bolstered Kevlar/Nomex Group B fixed-back rally bucket seats + red 4-point Sabelt harnesses. */
  private buildSeats(kit: Kit, matte: THREE.Material, kevlar: THREE.Material) {
    // Upright motorsport seating posture matching QUATTRO_EYE = [0.35, 1.15, -0.08]
    const spine = path([
      [0, 0.435, 0.30],
      [0, 0.455, 0.24],
      [0, 0.425, 0.10],
      [0, 0.395, -0.07],
      [0, 0.425, -0.19],
      [0, 0.56, -0.25],
      [0, 0.76, -0.295],
      [0, 0.96, -0.335],
      [0, 1.10, -0.36],
      [0, 1.21, -0.375],
    ]);

    const mix = (list: Point[]) => (v: number) => {
      const i = Math.max(1, list.findIndex(([t]) => t >= v));
      const [[a, p], [b, q]] = [list[i - 1], list[i]];
      return THREE.MathUtils.lerp(p, q, THREE.MathUtils.smoothstep(v, a, b));
    };
    const width = mix([
      [0, 0.235],
      [0.25, 0.25],
      [0.55, 0.258],
      [0.76, 0.265],
      [0.88, 0.17],
      [1, 0.125],
    ]);
    const bolster = mix([
      [0, 0.04],
      [0.18, 0.105],
      [0.45, 0.145],
      [0.72, 0.138],
      [0.86, 0.075],
      [1, 0.03],
    ]);

    for (const middle of [0.35, -0.35]) {
      const at = (s: number, v: number, out = 0): Spot => {
        const p = spine.getPoint(v);
        const t = spine.getTangent(v);
        const raise = bolster(v) * THREE.MathUtils.smoothstep(Math.abs(s), 0.38, 0.94) - out;
        return [middle + s * width(v) + Math.sign(s) * out * 0.22, p.y - t.z * raise, p.z + t.y * raise];
      };

      // Fireproof charcoal Nomex center cushion
      kit.add(matte, sheet((u, v) => at((u - 0.5) * 1.1, v), 8, 36), NOMEX);
      // Deep side thigh/rib bolsters + iconic woven yellow-ochre Kevlar outer bucket shell
      for (const s of [-1, 1]) {
        kit.add(matte, sheet((u, v) => at(s * (0.52 + 0.44 * u), v), 6, 36), 0x1a1c20);
        kit.add(kevlar, sheet((u, v) => at(s * (0.96 + 0.04 * Math.sin(u * Math.PI)), v, u * 0.16), 5, 36, [0.18, 1.3]));
      }
      // Kevlar rear shell backing closing the seat back
      kit.add(kevlar, sheet((u, v) => at((u - 0.5) * 1.85, v, 0.155), 6, 28, [0.5, 1.2]));

      // Twin shoulder harness pass-through eyelets + bright red 4-point rally shoulder belts
      for (const hs of [-0.085, 0.085]) {
        kit.add(matte, move(block(0.052, 0.024, 0.022, 0.004), middle + hs, 0.98, -0.33), DEEP_BLACK);
        // Red woven harness webbing looping from the B-pillar roll-cage harness bar through the seat
        kit.add(
          matte,
          tube(
            [
              [middle + hs, 0.77, -0.42],
              [middle + hs, 0.97, -0.355],
              [middle + hs, 0.985, -0.305],
              [middle + hs * 0.9, 0.80, -0.265],
              [middle + hs * 0.75, 0.56, -0.215],
            ],
            0.011,
            16,
            6,
          ),
          RALLY_RED,
        );
      }

      // Steel side-mount seat brackets bolted to the floor pan
      for (const s of [-1, 1]) {
        kit.add(matte, move(block(0.01, 0.12, 0.42, 0.002), middle + s * 0.21, 0.34, 0.02), SATIN_BLACK);
      }
    }
  }

  /** Bare rally floor pan, bulkhead, 3-pedal aluminum rally box & co-driver alloy footrest. */
  private buildFloorAndPedals(kit: Kit, matte: THREE.Material, metal: THREE.Material, panelMat: THREE.Material) {
    // Higher rally floor pan matching Quattro ground clearance (y = 0.27), strictly inside cabin Z
    kit.add(panelMat, move(new THREE.BoxGeometry(1.46, 0.02, 1.84), 0, 0.27, -0.2), FLOOR_STEEL);
    // Front firewall bulkhead
    kit.add(matte, move(new THREE.BoxGeometry(1.46, 0.66, 0.02), 0, 0.59, 0.72), SATIN_BLACK);
    // Front inner wheelhouse tubs
    for (const s of [-1, 1]) {
      kit.add(matte, sheet((u, v) => [s * (0.73 - 0.22 * u), 0.27 + 0.48 * v, 0.51 + 0.21 * u], 1, 1), SATIN_BLACK);
    }
    // Stripped rear parcel shelf / fuel cell bulkhead behind rear seats
    kit.add(matte, move(new THREE.BoxGeometry(1.44, 0.42, 0.02), 0, 0.48, -1.14), FLOOR_STEEL);
    kit.add(matte, sheet((u, v) => [0.7 - 1.4 * u, 0.68 + 0.23 * v, -1.14 - 0.28 * v], 1, 1), SATIN_BLACK);

    // 3 perforated aluminum rally pedals (Clutch, Brake, Throttle) + driver dead-pedal footrest
    const pedals: [number, number, number][] = [
      [0.455, 0.056, 0.075], // clutch
      [0.355, 0.064, 0.075], // brake (heel-toe ready!)
      [0.265, 0.048, 0.135], // accelerator
    ];
    for (const [px, pw, ph] of pedals) {
      kit.add(metal, facing(block(pw, ph, 0.008, 0.003), px, 0.415, 0.67, 0.45), ALU);
      kit.add(matte, tube([[px, 0.43, 0.68], [px, 0.58, 0.72]], 0.0065, 4, 6), SATIN_BLACK);
    }
    // Driver alloy heel plate & dead pedal
    kit.add(metal, move(block(0.32, 0.006, 0.26, 0.002), 0.36, 0.285, 0.54), GUNMETAL);
    kit.add(metal, facing(block(0.065, 0.18, 0.008, 0.003), 0.56, 0.39, 0.64, 0.55), ALU);

    // Co-driver's tilted rally alloy footrest brace plate (classic WRC detail!)
    kit.add(metal, facing(block(0.36, 0.22, 0.01, 0.004), -0.35, 0.40, 0.62, 0.65), ALU);
    for (const rx of [-0.46, -0.35, -0.24]) {
      kit.add(matte, facing(disc(0.012, 0.012, 10), rx, 0.41, 0.616, 0.65), DEEP_BLACK);
    }
  }

  /** Interior rally rear-view mirror and matte-black anti-glare sunstrip visor. */
  private buildRoofDetails(kit: Kit, matte: THREE.Material, metal: THREE.Material) {
    // Compact rally rear-view mirror mounted below the windshield header roll bar
    kit.add(matte, tube([[0, 1.30, 0.27], [0, 1.262, 0.30], [0, 1.245, 0.295]], 0.0065, 8, 6), DEEP_BLACK);
    kit.add(matte, facing(block(0.195, 0.056, 0.02, 0.008), 0, 1.238, 0.29, -0.06, -0.32), SATIN_BLACK);
    kit.add(metal, facing(new THREE.PlaneGeometry(0.182, 0.044).translate(0, 0, 0.011), 0, 1.238, 0.29, -0.06, -0.32), 0x707980);

    // Driver & co-driver compact flip-up anti-glare rally visors tucked behind header bar
    for (const s of [-1, 1]) {
      kit.add(matte, move(block(0.28, 0.01, 0.095, 0.004).rotateX(0.24), s * 0.27, 1.305, 0.175), SATIN_BLACK);
    }
  }

  /** Animate steering wheel, 5 live VDO analog needles, shift/warning lamps, dog-leg shifter, hydraulic handbrake & Halda. */
  update(car: Vehicle, time: number, broken = car.damage.glass[0] > 0) {
    const rawDt = this.lastTime < 0 ? -1 : time - this.lastTime;
    const dt = rawDt < 0 ? 0.016 : THREE.MathUtils.clamp(rawDt, 0, 0.1);
    this.lastTime = time;

    // 1. Deep-dish rally steering wheel rotation (critically damped spring for silky 60–120 FPS motion)
    const targetWheel = (car.wheels[0].steerAngle + car.wheels[1].steerAngle) * 0.5 * STEERING_RATIO;
    if (rawDt < 0 || rawDt > 0.15) {
      this.wheelSpring.angle = targetWheel;
      this.wheelSpring.vel = 0;
    } else if (rawDt > 0) {
      stepWheelSpring(this.wheelSpring, targetWheel, Math.min(rawDt, 0.05));
    }
    this.wheel.rotation.z = this.wheelSpring.angle;

    // 2. Windscreen crack visibility
    this.cracks.visible = broken;

    // 3. Live 5-dial VDO analog needle physics (smooth damped response, zero GC)
    const { engine, gear } = car.drivetrain;
    const redline = car.spec.engine.redlineRpm;
    const targetRpm = THREE.MathUtils.clamp(engine.rpm, 0, 9000);
    const targetSpeed = THREE.MathUtils.clamp(Math.abs(car.forwardSpeed) * 3.6, 0, 240);

    // Authentic Group B turbo manifold pressure: vacuum at idle/closed throttle -> up to 2.22 BAR on full boost!
    const rawBoost = THREE.MathUtils.clamp(engine.boost, 0, 1);
    const rawCharge = THREE.MathUtils.clamp(engine.charge, 0, 1);
    const effBoost = rawBoost * 0.78 + rawCharge * 0.22;
    let targetBoostBar: number;
    if (effBoost <= 0.22) {
      targetBoostBar = -0.46 + (effBoost / 0.22) * 0.46;
    } else {
      const bNorm = (effBoost - 0.22) / 0.78;
      // Subtle high-boost wastegate flutter tremor near 2.2 BAR
      const ripple = bNorm > 0.78 ? Math.sin(time * 29) * 0.035 * ((bNorm - 0.78) / 0.22) : 0;
      targetBoostBar = bNorm * 2.24 + ripple;
    }

    const targetOilBar = THREE.MathUtils.clamp(
      (1.6 + (targetRpm / 7800) * 4.9) * (0.25 + 0.75 * engine.health),
      0.2,
      9.6,
    );
    const targetWaterC = THREE.MathUtils.clamp(
      85 + rawBoost * 11 + (1 - engine.health) * 28,
      60,
      128,
    );

    const fast = 1 - Math.exp(-26 * dt);
    const boostFollow = 1 - Math.exp(-18 * dt);
    const slow = 1 - Math.exp(-4.5 * dt);

    // Sharp rev-limiter bounce on the analog tach needle when hitting 8,000 rpm
    const limiterJitter = engine.limiting ? Math.sin(time * 54) * 140 : 0;
    this.smoothRpm += (targetRpm + limiterJitter - this.smoothRpm) * fast;
    this.smoothSpeed += (targetSpeed - this.smoothSpeed) * (1 - Math.exp(-14 * dt));
    this.smoothBoostBar += (targetBoostBar - this.smoothBoostBar) * boostFollow;
    this.smoothOilBar += (targetOilBar - this.smoothOilBar) * slow;
    this.smoothWaterC += (targetWaterC - this.smoothWaterC) * (1 - Math.exp(-0.8 * dt));

    this.tachNeedle.rotation.z = -dialAngle(DIAL_TACH, this.smoothRpm / 1000);
    this.speedNeedle.rotation.z = -dialAngle(DIAL_SPEED, this.smoothSpeed);
    this.boostNeedle.rotation.z = -dialAngle(DIAL_BOOST, this.smoothBoostBar);
    this.oilNeedle.rotation.z = -dialAngle(DIAL_OIL, this.smoothOilBar);
    this.tempNeedle.rotation.z = -dialAngle(DIAL_TEMP, this.smoothWaterC);

    // 4. Warm incandescent orange shift indicator lamp & rally telltales
    if (engine.limiting || targetRpm >= redline - 200) {
      const flash = Math.sin(time * 42) > 0;
      this.shiftLampMat.color.setHex(flash ? 0xffb830 : 0xd44e0c);
    } else if (targetRpm >= redline - 750) {
      this.shiftLampMat.color.setHex(0xff7c14);
    } else {
      this.shiftLampMat.color.setHex(0x3b1a07);
    }

    this.boostLampMat.color.setHex(this.smoothBoostBar >= 1.75 ? 0xff9e1a : 0x2d1b06);
    this.oilLampMat.color.setHex(targetRpm < 550 || engine.health < 0.6 ? 0xff2818 : 0x2d0a08);

    // 5. Hydraulic rally handbrake lever animation (reads explicit handbrake if present or detects rear-only lock flick)
    const explicitHb = (car as { handbrake?: number }).handbrake;
    let hbTarget = 0;
    if (typeof explicitHb === 'number') {
      hbTarget = THREE.MathUtils.clamp(explicitHb, 0, 1);
    } else if (Math.abs(car.forwardSpeed) > 1.5) {
      const rearSlip = Math.min(car.wheels[2].tire.slipX, car.wheels[3].tire.slipX);
      const frontSlip = Math.min(car.wheels[0].tire.slipX, car.wheels[1].tire.slipX);
      if (rearSlip < -0.35 && frontSlip > -0.2) hbTarget = 1;
    }
    this.smoothHandbrake += (hbTarget - this.smoothHandbrake) * (1 - Math.exp(-22 * dt));
    this.handbrakePivot.rotation.x = -0.06 - this.smoothHandbrake * 0.36;
    this.brakeLampMat.color.setHex(this.smoothHandbrake > 0.25 ? 0xff2818 : 0x2d0a08);

    // 6. 5-speed dog-leg gear shifter H-pattern animation (R=L-fwd, 1=L-back, 2=C-fwd, 3=C-back, 4=R-fwd, 5=R-back)
    let goalPitch = 0;
    let goalRoll = 0;
    if (gear < 0) {
      goalPitch = 0.16;
      goalRoll = -0.15;
    } else if (gear === 1) {
      goalPitch = -0.16;
      goalRoll = -0.15;
    } else if (gear === 2) {
      goalPitch = 0.16;
      goalRoll = 0;
    } else if (gear === 3) {
      goalPitch = -0.16;
      goalRoll = 0;
    } else if (gear === 4) {
      goalPitch = 0.16;
      goalRoll = 0.15;
    } else if (gear >= 5) {
      goalPitch = -0.16;
      goalRoll = 0.15;
    }
    const shiftRate = 1 - Math.exp(-22 * dt);
    this.shiftPitch += (goalPitch - this.shiftPitch) * shiftRate;
    this.shiftRoll += (goalRoll - this.shiftRoll) * shiftRate;
    this.shifterPivot.rotation.x = this.shiftPitch;
    this.shifterPivot.rotation.z = this.shiftRoll;

    // 7. Red 7-segment LED gear readout (redraws ONLY on gear change)
    if (gear !== this.lastGear) {
      this.lastGear = gear;
      const gLabel = gear < 0 ? 'R' : gear === 0 ? 'N' : `${Math.min(gear, 5)}`;
      const ctx = (this.gearTex.image as HTMLCanvasElement).getContext('2d');
      if (ctx) {
        drawGearLed(ctx, gLabel);
        this.gearTex.needsUpdate = true;
      }
    }

    // 8. Co-driver Halda / Tripmaster odometer & stage clock (throttled ~4 Hz, zero churn when static)
    this.tripKm += car.speed * dt * 0.001;
    if (this.haldaAt < 0 || time - this.haldaAt >= 0.25) {
      this.haldaAt = time;
      const kmKey = Math.floor(this.tripKm * 100);
      const secKey = Math.floor(Math.max(0, time));
      const spdKey = Math.round(targetSpeed);
      const stamp = `${kmKey}:${secKey}:${spdKey}`;
      if (stamp !== this.haldaStamp) {
        this.haldaStamp = stamp;
        const ctx = (this.haldaTex.image as HTMLCanvasElement).getContext('2d');
        if (ctx) {
          drawHaldaScreen(ctx, this.tripKm, Math.max(0, time), targetSpeed);
          this.haldaTex.needsUpdate = true;
        }
      }
    }
  }
}
