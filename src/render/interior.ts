import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Vehicle } from '../physics/vehicle';
import { type Point, Projector, range } from './surface';
import { drawn, lettering } from './texture';

type Spot = [x: number, y: number, z: number];

/** Where the driver's eyes are: left-hand drive, y = 0 on the road */
export const EYE: Spot = [0.36, 1.075, -0.1];
/** Turns of the steering wheel for one of the front wheels */
const STEERING_RATIO = 12;

export interface WheelSpring {
  angle: number;
  vel: number;
}

const WHEEL_SPRING_OMEGA = 52;

/**
 * Critically damped spring step (C1 velocity-continuous, zero overshoot, unconditionally stable).
 * Animates the 1st-person steering wheel smoothly at 60–120 FPS without adding physics lag.
 */
export function stepWheelSpring(state: WheelSpring, target: number, dt: number, omega = WHEEL_SPRING_OMEGA): number {
  if (!(dt > 0)) return state.angle;
  const x = omega * dt;
  const exp = Math.exp(-x);
  const diff = state.angle - target;
  const temp = (state.vel + omega * diff) * dt;
  state.vel = (state.vel - omega * temp) * exp;
  state.angle = target + (diff + temp) * exp;
  if (Math.abs(state.angle - target) < 1e-4 && Math.abs(state.vel) < 1e-3) {
    state.angle = target;
    state.vel = 0;
  }
  return state.angle;
}

/** What the inside takes over from the body around it */
export interface Shell {
  glasshouse: THREE.BufferGeometry;
  paint: THREE.Material;
  /** Window outlines: the screens seen from above, the side windows from the side */
  screen: Point[];
  rear: Point[];
  side: Point[];
}

const BLACK = 0x212226;
const SOFT = 0x2d2e32;
const CARPET = 0x141416;
const SUEDE = 0x303136;
const STITCH = 0x2568b4;
const ALU = 0x9c958a;
const CHROME = 0xc4c6c9;

/** The same outline as a patch on the skin draws */
const smooth = (outline: Point[]) => new THREE.CatmullRomCurve3(outline.map(([a, b]) => new THREE.Vector3(a, b, 0)), true, 'centripetal').getSpacedPoints(120).map((p): Point => [p.x, p.y]);
function within(a: number, b: number, ring: Point[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [p, q] = [ring[i], ring[j]];
    if (p[1] > b !== q[1] > b && a < ((q[0] - p[0]) * (b - p[1])) / (q[1] - p[1]) + p[0]) inside = !inside;
  }
  return inside;
}

/** A sheet through at(u, v), both from 0 to 1. Texture coordinates are in metres when `scale` is the size of the sheet. */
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

const path = (points: Spot[], closed = false) => new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed, 'centripetal');
const tube = (points: Spot[], radius: number, steps = 24, sides = 6, closed = false) => new THREE.TubeGeometry(path(points, closed), steps, radius, sides, closed);
const block = (w: number, h: number, d: number, round = 0.006) => new RoundedBoxGeometry(w, h, d, 2, Math.min(round, w / 2.01, h / 2.01, d / 2.01));
const disc = (r: number, depth: number, steps = 28) => new THREE.CylinderGeometry(r, r, depth, steps).rotateX(Math.PI / 2);
const move = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);
/** Put something modelled facing +z, x to its right, in front of the driver: `up` tilts it towards the sky, `turn` to the car's right */
const facing = (g: THREE.BufferGeometry, x: number, y: number, z: number, up = 0, turn = 0) =>
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-up, Math.PI + turn, 0, 'YXZ')).setPosition(x, y, z));
function mirrored(g: THREE.BufferGeometry) {
  const m = (g.index ? g.toNonIndexed() : g.clone()).scale(-1, 1, 1);
  for (const { array, itemSize } of Object.values(m.attributes) as THREE.BufferAttribute[]) {
    for (let i = 0; i < array.length; i += itemSize * 3) {
      for (let c = 0; c < itemSize; c++) [array[i + itemSize + c], array[i + itemSize * 2 + c]] = [array[i + itemSize * 2 + c], array[i + itemSize + c]];
    }
  }
  return m;
}
/** A flat plate cut to an outline in (z, y), its face `depth` towards the middle of the car. For the left door. */
function plate(outline: Point[], x: number, depth: number, bevel = 0.004) {
  const s = new THREE.Shape(smooth(outline).map(([a, b]) => new THREE.Vector2(a, b)));
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2 });
  return g.rotateY(-Math.PI / 2).translate(x, 0, 0);
}

/** One mesh for each kind of surface; colours go into the corners */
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

/** Letters and signs on buttons, in squares of one texture */
const SIGNS = ['D', 'N', 'R', 'START', 'A', 'P', 'SPORT', 'AUTO', '-', '+', 'MODE', 'OK', 'TEMP', 'FAN', 'WIN', ''];
function sign(name: string, g: THREE.BufferGeometry) {
  const i = SIGNS.indexOf(name);
  const uv = g.attributes.uv;
  for (let k = 0; k < uv.count; k++) uv.setXY(k, ((i % 4) + uv.getX(k)) / 4, (3 - Math.floor(i / 4) + uv.getY(k)) / 4);
  return g;
}
function signs(ctx: CanvasRenderingContext2D) {
  SIGNS.forEach((name, i) => {
    ctx.save();
    ctx.translate((i % 4) * 128, Math.floor(i / 4) * 128);
    ctx.beginPath();
    ctx.rect(0, 0, 128, 128);
    ctx.clip();
    ctx.fillStyle = name === 'START' ? '#c8230f' : name === 'SPORT' ? '#b3170f' : name === 'A' ? '#0b0d12' : '#101114';
    ctx.fillRect(0, 0, 128, 128);
    if (name === 'START') {
      lettering(ctx, 'START', '700 27px', '#ffe9e2', 64, 51);
      lettering(ctx, 'STOP', '700 27px', '#ffe9e2', 64, 80);
    } else if (name === 'A') {
      // An A leaning into an arrow, as on the badge
      ctx.strokeStyle = '#2f86e6';
      ctx.lineWidth = 11;
      ctx.beginPath();
      ctx.moveTo(28, 96);
      ctx.lineTo(70, 28);
      ctx.lineTo(84, 96);
      ctx.moveTo(46, 72);
      ctx.lineTo(108, 72);
      ctx.stroke();
    } else if (name === 'WIN') {
      ctx.strokeStyle = '#c9ccd2';
      ctx.lineWidth = 6;
      ctx.strokeRect(38, 42, 52, 44);
    } else lettering(ctx, name, `600 ${name.length > 2 ? 34 : 66}px`, '#e8eaee', 64, 66);
    ctx.restore();
  });
}

const tiled = (t: THREE.Texture, perMetre: number) => {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.setScalar(perMetre);
  return t;
};
/** Padded leather, stitched in diamonds */
const quilting = (ctx: CanvasRenderingContext2D) => {
  const picture = ctx.createImageData(64, 64);
  for (let i = 0; i < 4096; i++) {
    const [u, v] = [(i % 64) / 64, Math.floor(i / 64) / 64];
    const away = Math.min(...[u + v, u - v].map((d) => Math.abs(d - Math.round(d))));
    const k = 14 + 46 * Math.min(1, away / 0.3) ** 0.6;
    picture.data.set([k, k, k + 3, 255], i * 4);
  }
  ctx.putImageData(picture, 0, 0);
};
const weave = (ctx: CanvasRenderingContext2D) => {
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const over = (x + y) % 4 < 2;
      ctx.fillStyle = over ? '#34363b' : '#17181b';
      ctx.fillRect(x * 8, y * 8, 8, 8);
      ctx.fillStyle = over ? '#42454b' : '#101114';
      ctx.fillRect(x * 8 + (over ? 2 : 0), y * 8 + (over ? 0 : 2), over ? 3 : 8, over ? 8 : 3);
    }
  }
};

const inkBig = '#f4f6f9';
const inkSmall = '#8e98a6';

/**
 * The inside of the Alpine A110, seen from the driver's seat: digital instruments under a carbon cowl,
 * free-standing screen, floating console with its round gear buttons, one-piece quilted seats, blue door tops.
 * Modelled in code after photographs. Built when first looked at, and not drawn from outside.
 */
export class Interior {
  readonly group = new THREE.Group();
  /** Roof lining and pillars: give way in a crash like the body around them */
  readonly frame: THREE.Mesh;
  private readonly wheel = new THREE.Group();
  private readonly dials: THREE.CanvasTexture;
  private readonly display: THREE.CanvasTexture;
  private readonly cracks: THREE.LineSegments;
  private lastTime = -1;
  private readonly wheelSpring: WheelSpring = { angle: 0, vel: 0 };
  private shownAt = -1;
  private shown = '';
  private minute = '';

  constructor(private readonly car: Vehicle, shell: Shell) {
    const matte = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, emissive: 0x060606, side: THREE.DoubleSide, envMapIntensity: 0.8 });
    const metal = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.9, roughness: 0.38, side: THREE.DoubleSide, envMapIntensity: 0.6 });
    const gloss = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.22, envMapIntensity: 0.5 });
    const quiltMap = tiled(drawn(64, 64, quilting), 26);
    const quilt = new THREE.MeshStandardMaterial({ map: quiltMap, bumpMap: quiltMap, bumpScale: 1.5, roughness: 0.55, side: THREE.DoubleSide, envMapIntensity: 0.5 });
    const carbon = new THREE.MeshStandardMaterial({ map: tiled(drawn(64, 64, weave), 40), roughness: 0.5, side: THREE.DoubleSide, envMapIntensity: 0.5 });
    const print = new THREE.MeshStandardMaterial({ map: drawn(512, 512, signs), roughness: 0.4, envMapIntensity: 0.4 });
    const screen = (w: number, h: number) => {
      const t = drawn(w, h, () => {});
      t.generateMipmaps = false;
      t.minFilter = THREE.LinearFilter;
      return t;
    };
    this.dials = screen(1024, 400);
    this.display = screen(512, 300);
    const lit = (map: THREE.Texture) => new THREE.MeshBasicMaterial({ map, toneMapped: false, fog: false });

    const kit = new Kit();
    this.dashboard(kit, matte, metal, gloss, carbon, print);
    kit.add(lit(this.dials), facing(new THREE.PlaneGeometry(0.262, 0.1023), 0.36, 0.87, 0.638, 0.25));
    kit.add(lit(this.display), facing(new THREE.PlaneGeometry(0.152, 0.089), 0, 0.881, 0.6225, 0.2));
    this.console(kit, matte, metal, gloss, carbon, print);
    this.doors(kit, matte, metal, gloss, quilt, shell.paint);
    this.seats(kit, matte, quilt);
    this.floor(kit, matte, metal);
    this.top(kit, matte, metal);
    kit.build(this.group);
    this.steering(matte, metal, gloss, print);

    // --- Roof lining and pillars: the body's own shape, open where the windows are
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
    this.frame = new THREE.Mesh(shell.glasshouse, new THREE.MeshStandardMaterial({ color: 0x3a3a3c, emissive: 0x070707, roughness: 0.95, side: THREE.BackSide, envMapIntensity: 0.9 }));
    this.frame.castShadow = true;
    this.group.add(this.frame);

    // Black seals round the windows
    const whole = shell.glasshouse.clone().setIndex(from);
    const top = new Projector([whole], 'top');
    const seal = new THREE.MeshStandardMaterial({ color: 0x08090a, roughness: 0.6, side: THREE.DoubleSide, envMapIntensity: 0.4 });
    const closed = (ring: Point[]) => [...ring, ring[0], ring[1]];
    const seals = [
      ...[shell.screen, shell.rear].map((ring) => top.ribbon(closed(ring), 0.05, -0.004, true)),
      ...(['left', 'right'] as const).map((view) => new Projector([whole], view).ribbon(closed(shell.side), 0.04, -0.004, true)),
    ];
    this.group.add(new THREE.Mesh(mergeGeometries(seals), seal));

    // --- A broken windscreen: cracks running out from where it gave way
    const lines: number[] = [];
    const rays = 17;
    const hit: Point = [0.12, 0.72];
    const random = (n: number) => Math.abs((Math.sin(n * 91.7) * 43758.5) % 1);
    const ends: (THREE.Vector3 | undefined)[][] = range(0, rays - 1, rays - 1).map((r) => {
      const points: (THREE.Vector3 | undefined)[] = [];
      for (let k = 0; k < 14; k++) {
        const angle = ((r + 0.5 * random(r)) / rays) * Math.PI * 2 + (random(r * 20 + k) - 0.5) * 0.16;
        const [a, b] = [hit[0] + Math.cos(angle) * k * 0.055, hit[1] + Math.sin(angle) * k * 0.055];
        points.push(within(a, b, above[0]) ? top.at(a, b)?.p : undefined);
      }
      return points;
    });
    const line = (a?: THREE.Vector3, b?: THREE.Vector3) => a && b && lines.push(...a.toArray(), ...b.toArray());
    ends.forEach((points, r) => points.forEach((p, k) => {
      if (k) line(points[k - 1], p);
      if (k && random(r * 7 + k * 3) < 0.75 / Math.sqrt(k)) line(p, ends[(r + 1) % rays][k]);
    }));
    const web = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    this.cracks = new THREE.LineSegments(web, new THREE.LineBasicMaterial({ color: 0xe8f0f4, transparent: true, opacity: 0.6 }));
    this.cracks.visible = false;
    this.group.add(this.cracks);
  }

  private dashboard(kit: Kit, matte: THREE.Material, metal: THREE.Material, gloss: THREE.Material, carbon: THREE.Material, print: THREE.Material) {
    // From the foot of the windscreen over the top and down the face to the driver's knees
    kit.add(matte, sheet((u, v) => {
      const x = 0.775 - u * 1.55;
      const front = 1.08 - 0.3 * (x / 0.8) ** 2;
      const edge = Math.max(0, Math.abs(x) - 0.6) * 0.12;
      const back = 0.66 + edge;
      const line: Point[] = [[front, 0.925], [front - (front - back) * 0.35, 0.926], [back + 0.07, 0.915], [back + 0.012, 0.888], [back, 0.83], [back + 0.012, 0.778], [back + 0.05, 0.755], [back + 0.075, 0.69], [back + 0.15, 0.62]];
      const p = path(line.map(([z, y]): Spot => [x, y, z])).getPoint(v);
      return [p.x, p.y, p.z];
    }, 36, 40), SOFT);
    // Bright line across the passenger's side, and its short counterpart beside the driver's door
    kit.add(metal, tube([[-0.135, 0.776, 0.664], [-0.4, 0.778, 0.662], [-0.6, 0.782, 0.664], [-0.735, 0.79, 0.676]], 0.0055, 16), ALU);
    kit.add(metal, tube([[0.565, 0.778, 0.66], [0.65, 0.782, 0.664], [0.735, 0.79, 0.676]], 0.0055, 8), ALU);
    // Seams
    kit.add(matte, tube([[-0.13, 0.906, 0.7], [-0.4, 0.906, 0.7], [-0.72, 0.906, 0.712]], 0.0011, 16, 4), 0x0a0a0b);

    // Cowl over the instruments
    const cowl = (u: number, v: number): Spot => {
      const s = u * 2 - 1;
      const arch = 1 - Math.abs(s) ** 3.2;
      return [0.36 - s * (0.185 - 0.02 * v), 0.846 + (0.1 - 0.02 * v) * arch, 0.588 + 0.27 * v];
    };
    kit.add(carbon, sheet(cowl, 36, 10, [0.45, 0.22]));
    kit.add(matte, sheet((u, v) => { const [x, y, z] = cowl(u, v); return [x, y - 0.007, z]; }, 36, 4), 0x0b0b0d);
    kit.add(matte, tube(range(0, 1, 24).map((u) => { const [x, y, z] = cowl(u, 0); return [x, y - 0.0035, z]; }), 0.005, 48), BLACK);
    kit.add(matte, facing(block(0.34, 0.15, 0.03, 0.01), 0.36, 0.848, 0.664, 0.25), 0x0a0a0c);
    kit.add(matte, move(block(0.34, 0.03, 0.09, 0.012), 0.36, 0.8, 0.635), BLACK);
    for (const s of [-1, 1]) {
      kit.add(metal, tube([[0.36 + s * 0.133, 0.922, 0.632], [0.36 + s * 0.146, 0.868, 0.632], [0.36 + s * 0.133, 0.814, 0.615]], 0.0026, 16), CHROME);
      // Round vents at either end of the dashboard
      const vent = [
        [matte, disc(0.043, 0.05), 0x050506], [metal, new THREE.TorusGeometry(0.041, 0.0045, 10, 36).translate(0, 0, 0.026), CHROME], [matte, new THREE.TorusGeometry(0.047, 0.007, 10, 36).translate(0, 0, 0.02), BLACK],
        ...[-0.022, -0.0075, 0.0075, 0.022].map((o) => [matte, block(0.07 - Math.abs(o) * 0.9, 0.0035, 0.018, 0.001).translate(0, o, 0.024).rotateZ(0.7), 0x2a2b2f] as const),
        [metal, disc(0.0075, 0.03, 16).translate(0, 0, 0.022), ALU],
      ] as [THREE.Material, THREE.BufferGeometry, number][];
      for (const [material, g, color] of vent) kit.add(material, facing(g, s * 0.672, 0.872, 0.672, 0.12, s * 0.3), color);
    }

    // The free-standing screen
    kit.add(metal, facing(block(0.188, 0.121, 0.012, 0.01), 0, 0.879, 0.634, 0.2), CHROME);
    kit.add(gloss, facing(block(0.183, 0.116, 0.014, 0.008), 0, 0.88, 0.6315, 0.2), 0x07080a);
    kit.add(matte, move(block(0.12, 0.09, 0.05, 0.01), 0, 0.87, 0.665), BLACK);
    // Toggles, vent, and the panel for heating with its two dials
    kit.add(matte, facing(block(0.215, 0.17, 0.05, 0.02), 0, 0.745, 0.672, 0.12), BLACK);
    for (let i = -2; i <= 2; i++) {
      kit.add(metal, facing(block(0.024, 0.0075, 0.02, 0.003), i * 0.031, 0.803, 0.634, 0.5), CHROME);
      kit.add(gloss, facing(block(0.026, 0.014, 0.01, 0.003), i * 0.031, 0.813, 0.644, 0.3), 0x0c0d0f);
    }
    kit.add(matte, facing(block(0.17, 0.036, 0.01, 0.008), 0, 0.773, 0.643, 0.12), 0x030304);
    for (const y of [0.765, 0.774, 0.783]) kit.add(matte, facing(block(0.162, 0.002, 0.01, 0.001), 0, y, 0.638, 0.12), 0x2c2d31);
    kit.add(gloss, facing(block(0.19, 0.05, 0.012, 0.012), 0, 0.712, 0.649, 0.12), 0x0e0f12);
    for (const s of [-1, 1]) {
      kit.add(metal, facing(new THREE.TorusGeometry(0.019, 0.0025, 8, 32).translate(0, 0, 0.018), s * 0.068, 0.712, 0.644, 0.12), CHROME);
      kit.add(matte, facing(disc(0.0185, 0.032), s * 0.068, 0.712, 0.64, 0.12), 0x0d0e10);
      kit.add(print, facing(sign(s > 0 ? 'TEMP' : 'FAN', new THREE.CircleGeometry(0.0155, 24)), s * 0.068, 0.7142, 0.6235, 0.12));
    }
    kit.add(print, facing(sign('AUTO', new THREE.PlaneGeometry(0.018, 0.018)), 0.016, 0.7125, 0.6422, 0.12));
    kit.add(print, facing(sign('A', new THREE.PlaneGeometry(0.018, 0.018)), -0.016, 0.7125, 0.6422, 0.12));
  }

  /** The steering wheel, on its column, with aluminium paddles behind it */
  private steering(matte: THREE.Material, metal: THREE.Material, gloss: THREE.Material, print: THREE.Material) {
    const column = new THREE.Group();
    column.position.set(0.36, 0.8, 0.42);
    column.rotation.set(-0.38, Math.PI, 0, 'YXZ');
    const fixed = new Kit();
    fixed.add(matte, move(block(0.095, 0.085, 0.2, 0.025), 0, -0.012, -0.135), BLACK);
    for (const s of [-1, 1]) {
      fixed.add(metal, sheet((u, v) => [s * (0.082 + 0.03 * u + 0.022 * v), -0.02 + 0.115 * v - 0.02 * u, -0.045 - 0.008 * u], 3, 8), 0x55575b);
      fixed.add(matte, tube([[s * 0.04, -0.02, -0.1], [s * 0.1, -0.012, -0.095], [s * 0.145, -0.004, -0.085]], 0.007, 10, 8), 0x101012);
    }
    fixed.build(column);

    // A little flat at the bottom
    const rim = range(0, 47, 47).map((i): Spot => {
      const a = (i / 48) * Math.PI * 2;
      const y = Math.cos(a) * 0.178;
      return [Math.sin(a) * 0.178, y < -0.158 ? -0.158 - (-0.158 - y) * 0.25 : y, 0];
    });
    const kit = new Kit();
    kit.add(matte, tube(rim, 0.0158, 96, 14, true), 0x1a1b1e);
    // Blue mark at the top, thumb rests, and the seam on the inside
    kit.add(matte, new THREE.TorusGeometry(0.178, 0.0163, 12, 4, 0.05).rotateZ(Math.PI / 2 - 0.025), STITCH);
    kit.add(matte, tube(rim.map(([x, y]): Spot => [x * 0.912, y * 0.912, 0.002]), 0.0011, 96, 4, true), STITCH);
    for (const s of [-1, 1]) {
      kit.add(matte, tube([[s * 0.05, 0.012, 0.004], [s * 0.1, 0.02, 0.002], [s * 0.166, 0.018, 0]], 0.0155, 12, 10), 0x141518);
      kit.add(gloss, move(block(0.05, 0.034, 0.012, 0.005), s * 0.09, 0.02, 0.016), 0x0d0e11);
      kit.add(print, move(sign(s > 0 ? 'OK' : 'MODE', new THREE.PlaneGeometry(0.018, 0.018)), s * 0.099, 0.02, 0.0225));
      kit.add(print, move(sign(s > 0 ? '+' : '-', new THREE.PlaneGeometry(0.014, 0.014)), s * 0.078, 0.02, 0.0225));
      // The lower spokes are bare metal
      const spoke = sheet((u, v) => [s * (0.022 + 0.05 * v + (0.015 - 0.005 * v) * (u - 0.5) * 2), -0.045 - 0.1 * v, 0.016 - 0.012 * v - 0.012 * (u - 0.5) ** 2], 6, 8);
      kit.add(metal, spoke, ALU);
    }
    const boss = new THREE.LatheGeometry([[0, 0.034], [0.03, 0.033], [0.052, 0.027], [0.061, 0.014], [0.063, -0.03]].map(([r, z]) => new THREE.Vector2(r, z)), 40).rotateX(Math.PI / 2);
    kit.add(matte, boss, 0x18191c);
    kit.add(metal, new THREE.TorusGeometry(0.024, 0.0016, 8, 36).translate(0, 0, 0.0345), CHROME);
    kit.add(print, sign('A', new THREE.CircleGeometry(0.0235, 32)).translate(0, 0, 0.0352));
    kit.add(metal, disc(0.0125, 0.012, 24).translate(0.05, -0.055, 0.016), CHROME);
    kit.add(print, sign('SPORT', new THREE.CircleGeometry(0.0105, 24)).translate(0.05, -0.055, 0.0225));
    kit.build(this.wheel);
    column.add(this.wheel);
    this.group.add(column);
  }

  /** The bridge between the seats: carbon top in a bright edge, open space underneath */
  private console(kit: Kit, matte: THREE.Material, metal: THREE.Material, gloss: THREE.Material, carbon: THREE.Material, print: THREE.Material) {
    // Lies on its back: modelled in (x, along, up), rising towards the dashboard
    const lay = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-Math.PI / 2 + 0.1, Math.PI, 0, 'YXZ')).setPosition(0, 0.585, 0.2);
    const on = (material: THREE.Material, g: THREE.BufferGeometry, color?: number) => kit.add(material, g.applyMatrix4(lay), color);
    on(matte, block(0.205, 0.86, 0.06, 0.026).translate(0, 0, -0.033), SOFT);
    for (const s of [-1, 1]) for (const x of [0.082, 0.09]) on(matte, tube([[s * x, -0.41, -0.0035], [s * x, 0, -0.0028], [s * x, 0.4, -0.0035]], 0.0011, 12, 4), STITCH);
    on(metal, block(0.142, 0.62, 0.006, 0.003).translate(0, 0.08, -0.001), CHROME);
    on(carbon, sheet((u, v) => [-0.067 + 0.134 * u, -0.226 + 0.612 * v, 0.0026], 1, 1, [0.134, 0.612]));
    for (const [name, x, y] of [['D', -0.027, 0.285], ['N', 0, 0.335], ['R', 0.03, 0.315]] as const) {
      on(metal, new THREE.TorusGeometry(0.0165, 0.0028, 8, 32).translate(x, y, 0.008), CHROME);
      on(matte, disc(0.0165, 0.012).translate(x, y, 0.005), 0x0c0d0f);
      on(print, sign(name, new THREE.CircleGeometry(0.0145, 28)).translate(x, y, 0.0115));
    }
    for (const s of [-1, 1]) on(print, sign('WIN', new THREE.PlaneGeometry(0.021, 0.021)).translate(s * 0.013, 0.215, 0.0085));
    on(gloss, block(0.06, 0.036, 0.01, 0.004).translate(0, 0.215, 0.003), 0x0b0c0e);
    on(metal, new THREE.TorusGeometry(0.0225, 0.0035, 8, 36).translate(0, 0.115, 0.007), CHROME);
    on(matte, disc(0.0225, 0.01).translate(0, 0.115, 0.004), 0x0c0d0f);
    on(print, sign('START', new THREE.CircleGeometry(0.0205, 32)).translate(0, 0.115, 0.0095));
    on(gloss, block(0.05, 0.09, 0.012, 0.005).translate(0, 0.01, 0.003), 0x0b0c0e);
    on(print, sign('P', new THREE.PlaneGeometry(0.024, 0.024)).translate(0, 0.03, 0.0095));
    // The bracket that carries it, and the tunnel
    for (const s of [-1, 1]) kit.add(metal, tube([[s * 0.092, 0.6, 0.52], [s * 0.1, 0.5, 0.45], [s * 0.1, 0.415, 0.3], [s * 0.1, 0.4, -0.1]], 0.009, 20), ALU);
    kit.add(matte, move(block(0.21, 0.24, 1.5, 0.03), 0, 0.29, 0.2), BLACK);
    kit.add(matte, move(block(0.2, 0.26, 0.2, 0.02), 0, 0.6, 0.76), BLACK);
  }

  private doors(kit: Kit, matte: THREE.Material, metal: THREE.Material, gloss: THREE.Material, quilt: THREE.Material, paint: THREE.Material) {
    const both = (material: THREE.Material, g: THREE.BufferGeometry, color?: number) => {
      kit.add(material, mirrored(g), color);
      kit.add(material, g, color);
    };
    both(matte, sheet((u, v) => {
      const p = path([[0.81, 0.868, 0], [0.775, 0.872, 0], [0.757, 0.845, 0], [0.752, 0.72, 0], [0.735, 0.62, 0], [0.752, 0.45, 0], [0.765, 0.2, 0]]).getPoint(v);
      return [p.x - 0.012 * Math.sin(u * Math.PI), p.y, -0.6 + 1.42 * u];
    }, 16, 28), SOFT);
    // The top is painted like the car, with a quilted pad, the handle and the flag
    both(paint, plate([[0.66, 0.856], [0.2, 0.858], [-0.25, 0.858], [-0.44, 0.85], [-0.45, 0.79], [-0.36, 0.716], [-0.2, 0.703], [0.1, 0.722], [0.4, 0.757], [0.6, 0.78], [0.68, 0.815]], 0.748, 0.012, 0.006));
    const pad: Point[] = [[0.36, 0.826], [0, 0.836], [-0.32, 0.836], [-0.385, 0.81], [-0.33, 0.748], [-0.2, 0.732], [0.1, 0.752], [0.33, 0.79]];
    both(gloss, plate(pad, 0.734, 0.002, 0.004), 0x050506);
    both(quilt, plate(pad, 0.7335, 0.005, 0.003));
    both(gloss, plate([[0.6, 0.835], [0.5, 0.843], [0.42, 0.836], [0.41, 0.81], [0.47, 0.794], [0.58, 0.802]], 0.734, 0.003, 0.003), 0x0a0b0d);
    both(metal, tube([[0.744, 0.822, 0.43], [0.717, 0.82, 0.47], [0.716, 0.818, 0.54], [0.744, 0.816, 0.585]], 0.0075, 14, 8), CHROME);
    [0x1f3f9e, 0xf4f4f4, 0xd8232a].forEach((c, i) => both(matte, move(block(0.004, 0.008, 0.022, 0.001), 0.7255, 0.822, -0.255 - i * 0.022), c));
    // Pull strap, armrest, loudspeaker
    both(matte, tube([[0.735, 0.7, 0.33], [0.7, 0.67, 0.325], [0.695, 0.6, 0.29], [0.722, 0.565, 0.275]], 0.011, 16, 8), BLACK);
    for (const [y, z] of [[0.703, 0.33], [0.563, 0.274]]) both(metal, move(block(0.014, 0.012, 0.05, 0.004), 0.73, y, z), ALU);
    both(matte, move(block(0.075, 0.06, 0.42, 0.025), 0.72, 0.585, -0.08), BLACK);
    both(matte, tube([[0.688, 0.612, 0.11], [0.686, 0.612, -0.08], [0.688, 0.612, -0.27]], 0.0012, 10, 4), STITCH);
    both(metal, new THREE.TorusGeometry(0.078, 0.004, 8, 40).rotateY(Math.PI / 2).translate(0.735, 0.42, 0.52), 0x55585d);
    both(matte, disc(0.077, 0.02).rotateY(Math.PI / 2).translate(0.742, 0.42, 0.52), 0x08080a);
    for (const o of [-0.045, -0.015, 0.015, 0.045]) both(matte, move(block(0.006, 0.006, 0.13 - Math.abs(o) * 0.9, 0.002), 0.731, 0.42 + o, 0.52), 0x2b2c30);
  }

  /** One-piece bucket seats: suede down the middle, quilted leather at the sides, blue stitching along the edge */
  private seats(kit: Kit, matte: THREE.Material, quilt: THREE.Material) {
    const spine = path([[0, 0.375, 0.36], [0, 0.415, 0.33], [0, 0.4, 0.2], [0, 0.355, -0.05], [0, 0.35, -0.17], [0, 0.43, -0.255], [0, 0.62, -0.33], [0, 0.82, -0.4], [0, 0.93, -0.44], [0, 1.02, -0.455], [0, 1.1, -0.475]]);
    const mix = (list: Point[]) => (v: number) => {
      const i = Math.max(1, list.findIndex(([t]) => t >= v));
      const [[a, p], [b, q]] = [list[i - 1], list[i]];
      return THREE.MathUtils.lerp(p, q, THREE.MathUtils.smoothstep(v, a, b));
    };
    const width = mix([[0, 0.24], [0.2, 0.255], [0.45, 0.25], [0.7, 0.262], [0.82, 0.235], [0.92, 0.135], [1, 0.11]]);
    const height = mix([[0, 0.03], [0.15, 0.075], [0.45, 0.115], [0.7, 0.115], [0.85, 0.05], [1, 0.02]]);
    for (const middle of [0.36, -0.36]) {
      const at = (s: number, v: number, out = 0): Spot => {
        const p = spine.getPoint(v);
        const t = spine.getTangent(v);
        const raise = height(v) * THREE.MathUtils.smoothstep(Math.abs(s), 0.42, 0.95) - out;
        // Square to the seat: up from the cushion, forward from the back
        return [middle + s * width(v) + Math.sign(s) * out * 0.25, p.y - t.z * raise, p.z + t.y * raise];
      };
      kit.add(matte, sheet((u, v) => at((u - 0.5) * 1.12, v), 10, 48), SUEDE);
      for (const s of [-1, 1]) {
        kit.add(quilt, sheet((u, v) => at(s * (0.55 + 0.42 * u), v), 8, 48, [0.14, 1.35]));
        kit.add(matte, sheet((u, v) => at(s * (0.97 + 0.03 * Math.sin(u * Math.PI)), v, u * 0.17), 6, 48), BLACK);
        kit.add(matte, tube(range(0.02, 0.98, 40).map((v) => at(s * 0.965, v, -0.001)), 0.0014, 80, 5), STITCH);
        kit.add(matte, tube(range(0.02, 0.98, 40).map((v) => at(s * 0.55, v, -0.001)), 0.0013, 80, 4), 0x0a0a0b);
      }
    }
  }

  private floor(kit: Kit, matte: THREE.Material, metal: THREE.Material) {
    kit.add(matte, move(new THREE.BoxGeometry(1.54, 0.02, 1.66), 0, 0.2, 0.2), CARPET);
    kit.add(matte, move(new THREE.BoxGeometry(1.5, 0.75, 0.02), 0, 0.5, 1), CARPET);
    // Space the front wheels take
    for (const s of [-1, 1]) kit.add(matte, sheet((u, v) => [s * (0.765 - 0.27 * u), 0.2 + 0.55 * v, 0.67 + 0.33 * u], 1, 1), CARPET);
    // Bulkhead behind the seats, and the cover over the engine
    kit.add(matte, move(new THREE.BoxGeometry(1.56, 0.72, 0.02), 0, 0.55, -0.6), CARPET);
    kit.add(matte, sheet((u, v) => [0.78 - 1.56 * u, 0.905 + 0.02 * v, -0.6 - 0.72 * v], 1, 1), CARPET);
    for (const [x, w] of [[0.41, 0.07], [0.29, 0.05]]) {
      kit.add(metal, facing(block(w, w > 0.06 ? 0.055 : 0.13, 0.008, 0.004), x, 0.37, 0.88, 0.5), ALU);
      kit.add(matte, tube([[x, 0.38, 0.89], [x, 0.5, 0.96]], 0.007, 4), BLACK);
    }
    kit.add(metal, facing(block(0.055, 0.2, 0.006, 0.003), 0.53, 0.32, 0.86, 0.6), ALU);
    kit.add(metal, facing(block(0.3, 0.13, 0.006, 0.004), -0.33, 0.33, 0.86, 0.7), ALU);
  }

  private top(kit: Kit, matte: THREE.Material, metal: THREE.Material) {
    for (const s of [-1, 1]) kit.add(matte, move(block(0.34, 0.012, 0.13, 0.006).rotateX(0.3), s * 0.29, 1.216, 0.29), SOFT);
    // Mirror
    kit.add(matte, tube([[0, 1.2, 0.42], [0, 1.165, 0.445], [0, 1.15, 0.43]], 0.007, 8), BLACK);
    kit.add(matte, facing(block(0.215, 0.062, 0.022, 0.011), 0, 1.143, 0.42, -0.05, -0.35), 0x0d0d0f);
    const glass = new THREE.ShapeGeometry(new THREE.Shape(smooth([[-0.1, 0], [-0.092, 0.024], [0, 0.027], [0.092, 0.024], [0.1, 0], [0.092, -0.024], [0, -0.027], [-0.092, -0.024]]).map(([x, y]) => new THREE.Vector2(x, y))));
    kit.add(metal, facing(glass.translate(0, 0, 0.0125), 0, 1.143, 0.42, -0.05, -0.35), 0x6c757c);
  }

  /** Everything that moves. `now` in seconds. */
  update(now: number, broken: boolean) {
    const { car } = this;
    const targetWheel = ((car.wheels[0].steerAngle + car.wheels[1].steerAngle) * 0.5) * STEERING_RATIO;
    const rawDt = this.lastTime < 0 ? -1 : now - this.lastTime;
    this.lastTime = now;
    if (rawDt < 0 || rawDt > 0.15) {
      this.wheelSpring.angle = targetWheel;
      this.wheelSpring.vel = 0;
    } else if (rawDt > 0) {
      stepWheelSpring(this.wheelSpring, targetWheel, Math.min(rawDt, 0.05));
    }
    this.wheel.rotation.z = this.wheelSpring.angle;
    this.cracks.visible = broken;
    // Twenty pictures a second are plenty for the instruments
    if (now - this.shownAt < 0.05 && now >= this.shownAt) return;
    this.shownAt = now;
    this.instruments();
    const clock = new Date();
    const minute = `${clock.getHours()}`.padStart(2, '0') + ':' + `${clock.getMinutes()}`.padStart(2, '0');
    if (minute === this.minute) return;
    this.minute = minute;
    const ctx = (this.display.image as HTMLCanvasElement).getContext('2d')!;
    ctx.fillStyle = '#03050a';
    ctx.fillRect(0, 0, 512, 300);
    const glow = ctx.createRadialGradient(256, 178, 10, 256, 178, 240);
    glow.addColorStop(0, '#1c5fd0');
    glow.addColorStop(0.5, '#0a2a6b');
    glow.addColorStop(1, '#03050a');
    ctx.save();
    ctx.translate(0, 125);
    ctx.scale(1, 0.3);
    ctx.fillStyle = glow;
    ctx.fillRect(0, -200, 512, 800);
    ctx.restore();
    lettering(ctx, minute, '600 62px', inkBig, 256, 150);
    this.display.needsUpdate = true;
  }

  private instruments() {
    const { car } = this;
    const { engine, gear } = car.drivetrain;
    const redline = car.spec.engine.redlineRpm;
    const rpm = Math.round(Math.max(0, engine.rpm) / 25) * 25;
    const speed = Math.round(Math.abs(car.forwardSpeed) * 3.6);
    const boost = Math.round(THREE.MathUtils.clamp(engine.boost, 0, 1) * 40) / 40;
    const [gx, gz] = [car.acceleration.x, car.acceleration.z].map((a) => Math.round(THREE.MathUtils.clamp(a / 9.81, -1.2, 1.2) * 20) / 20);
    const state = [rpm, speed, boost, gx, gz, gear].join();
    if (state === this.shown) return;
    this.shown = state;

    const ctx = (this.dials.image as HTMLCanvasElement).getContext('2d')!;
    ctx.fillStyle = '#04060a';
    ctx.fillRect(0, 0, 1024, 400);
    const top = Math.ceil(redline / 1000 + 0.5);
    const [cx, cy, r] = [512, 214, 176];
    const angle = (v: number) => Math.PI * (0.78 + 1.44 * (v / (top * 1000)));
    const arc = (radius: number, from: number, to: number, width: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, from, to);
      ctx.stroke();
    };
    arc(r, angle(0), angle(top * 1000), 5, '#39424f');
    arc(r, angle(redline), angle(top * 1000), 9, '#d3261c');
    arc(r - 17, angle(0), angle(Math.max(rpm, 1)), 24, rpm > redline - 300 ? '#e0372a' : '#2b7fe0');
    for (let k = 0; k <= top; k++) {
      const a = angle(k * 1000);
      ctx.strokeStyle = k * 1000 >= redline ? '#ff5a4c' : inkBig;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r + 2), cy + Math.sin(a) * (r + 2));
      ctx.lineTo(cx + Math.cos(a) * (r - 30), cy + Math.sin(a) * (r - 30));
      ctx.stroke();
      lettering(ctx, `${k}`, '600 25px', k * 1000 >= redline ? '#ff5a4c' : '#c9d0d9', cx + Math.cos(a) * (r - 50), cy + Math.sin(a) * (r - 50));
    }
    lettering(ctx, `${speed}`, '600 104px', inkBig, cx, cy - 6);
    lettering(ctx, 'km/h', '500 25px', inkSmall, cx, cy + 55);
    lettering(ctx, gear < 0 ? 'R' : gear === 0 ? 'N' : `${gear}`, '700 60px', '#4a9bf5', cx, cy + 122);

    // Left: turbo pressure. Right: the forces on the car.
    lettering(ctx, 'TURBO', '600 24px', inkSmall, 222, 110);
    ctx.fillStyle = '#1b222c';
    ctx.fillRect(142, 200, 160, 18);
    ctx.fillStyle = '#2b7fe0';
    ctx.fillRect(142, 200, 160 * boost, 18);
    lettering(ctx, `${(boost * 1.1).toFixed(1)} bar`, '600 38px', inkBig, 222, 162);
    ctx.strokeStyle = '#39424f';
    ctx.lineWidth = 3;
    for (const radius of [32, 64]) {
      ctx.beginPath();
      ctx.arc(802, 200, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = '#4a9bf5';
    ctx.beginPath();
    // The dot goes where the driver is pushed
    ctx.arc(802 + gx * 52, 200 + gz * 52, 10, 0, Math.PI * 2);
    ctx.fill();
    lettering(ctx, 'G', '600 24px', inkSmall, 802, 98);
    this.dials.needsUpdate = true;
  }
}
