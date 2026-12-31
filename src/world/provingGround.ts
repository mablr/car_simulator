import * as THREE from 'three';
import { stream } from '../random';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Ground, GroundSample } from '../physics/ground';
import { loosened, type Matter, Obstacle, ObstacleSet } from '../physics/obstacles';
import { clamp, smoothstep } from '../physics/util';
import { photo } from '../render/photo';
import { drawn, lettering } from '../render/texture';
import { Post } from '../physics/post';
import { Rail } from '../physics/rail';
import { railing } from './railing';
import { Wall } from '../physics/wall';
import { Breakage } from './breakage';
import { PowerLines } from './powerLines';
import { type Planted, Trees } from './trees';
import { SLENDER, treeStrength, trunkRadius } from './treeShapes';
import { CHART, type Chart, type Loose, noiseTexture, tumble, type World, worldUv } from './kit';
import { still } from './scatter';

/**
 * Test map: a flat proving ground with a long straight, a skidpad,
 * a washboard, speed humps, a crest and a crash test area.
 */
const STRAIGHT = { x0: -60, x1: 60, z0: -200, z1: 1400 };
const PAD = { x: 170, z: 40, r: 120 };
const WASHBOARD = { x0: 24, x1: 34, z0: 120, z1: 200 };
const HUMPS = { x0: 24, x1: 34, z0: 230, z1: 300 };
const CREST = { x0: -50, x1: -22, z0: 150, z1: 290 };

type Zone = { x0: number; x1: number; z0: number; z1: number };
const edgeFade = (v: number, a: number, b: number, w: number) => smoothstep(a, a + w, v) * (1 - smoothstep(b - w, b, v));

function height(x: number, z: number) {
  let h = 0;
  if (x > WASHBOARD.x0 && x < WASHBOARD.x1 && z > WASHBOARD.z0 && z < WASHBOARD.z1) {
    // Left and right sides out of phase: works the anti-roll bars.
    const phase = x < (WASHBOARD.x0 + WASHBOARD.x1) / 2 ? 0 : Math.PI;
    const blend = smoothstep(0, 0.6, Math.abs(x - (WASHBOARD.x0 + WASHBOARD.x1) / 2));
    const wave = 0.5 - 0.5 * Math.cos(((z - WASHBOARD.z0) * 2 * Math.PI) / 5 + phase);
    h += 0.07 * (0.5 + (wave - 0.5) * blend) * edgeFade(z, WASHBOARD.z0, WASHBOARD.z1, 4) * edgeFade(x, WASHBOARD.x0, WASHBOARD.x1, 0.8);
  }
  if (x > HUMPS.x0 && x < HUMPS.x1 && z > HUMPS.z0 && z < HUMPS.z1) {
    const local = (z - HUMPS.z0) % 23;
    if (local > 8 && local < 12) h += 0.1 * Math.sin(((local - 8) / 4) * Math.PI) ** 2 * edgeFade(x, HUMPS.x0, HUMPS.x1, 0.8);
  }
  if (x > CREST.x0 && x < CREST.x1 && z > CREST.z0 && z < CREST.z1) {
    h += 3.2 * Math.sin(((z - CREST.z0) / (CREST.z1 - CREST.z0)) * Math.PI) ** 2 * edgeFade(x, CREST.x0, CREST.x1, 9);
  }
  return h;
}

/** Distance outside the tarmac, m (0 when on it) */
function offRoad(x: number, z: number) {
  const dx = Math.max(STRAIGHT.x0 - x, x - STRAIGHT.x1, 0);
  const dz = Math.max(STRAIGHT.z0 - z, z - STRAIGHT.z1, 0);
  // Not Math.hypot: it makes garbage each time, and every wheel asks for this forty times in one step of the car
  const px = x - PAD.x, pz = z - PAD.z;
  return Math.min(Math.sqrt(dx * dx + dz * dz), Math.max(0, Math.sqrt(px * px + pz * pz) - PAD.r));
}

function groundHeight(x: number, z: number) {
  const off = offRoad(x, z);
  if (off === 0) return height(x, z);
  const rough = Math.sin(x * 1.7 + z * 0.4) * Math.sin(z * 1.3 - x * 0.6) + 0.6 * Math.sin(x * 0.31) * Math.sin(z * 0.37);
  return 0.018 * rough * clamp(off / 3, 0, 1);
}

export const provingGround: Ground & { sample(x: number, z: number, out?: GroundSample): GroundSample } = {
  level: (x, z) => groundHeight(x, z),
  sample(x, z, out): GroundSample {
    const e = 0.05;
    // With tarmac all round there is no edge to look for: five times less to work out for nearly every wheel
    const px = x - PAD.x, pz = z - PAD.z, r = PAD.r - 2 * e;
    const inside = (x > STRAIGHT.x0 + e && x < STRAIGHT.x1 - e && z > STRAIGHT.z0 + e && z < STRAIGHT.z1 - e) || px * px + pz * pz < r * r;
    const at = inside ? height : groundHeight;
    const h = at(x, z);
    const nx = (at(x - e, z) - at(x + e, z)) / (2 * e);
    const nz = (at(x, z - e) - at(x, z + e)) / (2 * e);
    const inv = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
    const grass = !inside && offRoad(x, z) > 0;
    if (out) {
      out.height = h;
      out.normal.set(nx * inv, inv, nz * inv);
      out.grip = grass ? 0.72 : 1;
      out.drag = grass ? 1.7 : 1;
      out.kind = grass ? 'grass' : 'asphalt';
      out.rough = grass ? 5 : 1;
      out.soil = grass ? 'turf' : undefined;
      out.kerb = undefined;
      return out;
    }
    return {
      height: h,
      normal: new THREE.Vector3(nx * inv, inv, nz * inv),
      grip: grass ? 0.72 : 1,
      drag: grass ? 1.7 : 1,
      kind: grass ? 'grass' : 'asphalt',
    };
  },
};

function flat(w: number, l: number, x: number, z: number, sx = 1, sz = 1) {
  return new THREE.PlaneGeometry(w, l, sx, sz).rotateX(-Math.PI / 2).translate(x, 0, z);
}

function label(text: string, w: number, h: number, background: string) {
  const height = Math.round((512 * h) / w);
  return drawn(512, height, (ctx) => lettering(ctx, text, `700 ${height * 0.72}px`, '#f2f2ee', 256, height * 0.54, background, 512 * 0.94));
}

/** Box whose first `plain` sides take material 0 and the rest material 1, in two draw calls rather than six */
function twoSided(box: THREE.BoxGeometry, plain: number) {
  box.clearGroups();
  box.addGroup(0, plain * 6, 0);
  box.addGroup(plain * 6, 36 - plain * 6, 1);
  return box;
}

/** Concrete with a band of warning stripes */
function stripes(w: number, h: number) {
  const [width, height] = [Math.round(64 * w), Math.round(64 * h)];
  return drawn(width, height, (ctx) => {
    ctx.fillStyle = '#a9aaa6';
    ctx.fillRect(0, 0, width, height);
    const band = Math.min(height * 0.3, 24);
    const top = height * 0.2;
    ctx.beginPath();
    ctx.rect(0, top, width, band);
    ctx.clip();
    for (let x = -40; x < width + 40; x += 20) {
      ctx.fillStyle = x % 40 ? '#1b1c1e' : '#d9a514';
      ctx.beginPath();
      ctx.moveTo(x, top + band);
      ctx.lineTo(x + 20, top + band);
      ctx.lineTo(x + 20 + band, top);
      ctx.lineTo(x + band, top);
      ctx.fill();
    }
  });
}

export class ProvingGround implements World {
  readonly name = 'Test track';
  readonly haze: World['haze'] = [350, 2600];
  readonly group = still(new THREE.Group());
  readonly ground = provingGround;
  readonly start = { x: 0, z: 0, heading: 0 };
  readonly shadowReach = 14;
  readonly trees: Trees;
  readonly lines: PowerLines[] = [];
  readonly chart: Chart = {
    bounds: [-140, -260, 320, 1440],
    background: CHART.green,
    north: false,
    labels: [
      { x: PAD.x, z: PAD.z, text: 'Skidpad' },
      { x: 29, z: 160, text: 'Washboard' },
      { x: 29, z: 265, text: 'Humps' },
      { x: -36, z: 220, text: 'Crest' },
      { x: 35, z: 75, text: 'Crash test' },
      { x: -34, z: 55, text: 'Movable' },
    ],
    paint: (ctx) => {
      const zone = (z: Zone) => ctx.fillRect(z.x0, z.z0, z.x1 - z.x0, z.z1 - z.z0);
      ctx.fillStyle = '#5b636c';
      zone(STRAIGHT);
      ctx.beginPath();
      ctx.arc(PAD.x, PAD.z, PAD.r, 0, 7);
      ctx.fill();
      ctx.fillStyle = CHART.road;
      for (const z of [WASHBOARD, HUMPS, CREST]) zone(z);
      ctx.strokeStyle = CHART.road;
      for (const r of [30, 50, 80]) {
        ctx.beginPath();
        ctx.arc(PAD.x, PAD.z, r, 0, 7);
        ctx.stroke();
      }
      ctx.fillStyle = '#c9ced4';
      for (const o of this.obstacles.items) {
        if (o.shape.kind !== 'box') continue;
        const { x, z } = o.shape.half;
        ctx.fillRect(o.position.x - Math.max(x, 0.6), o.position.z - Math.max(z, 0.6), Math.max(x, 0.6) * 2, Math.max(z, 0.6) * 2);
      }
    },
  };
  readonly cones: Loose[] = [];
  /** Everything solid, for the physics */
  readonly obstacles = new ObstacleSet();
  readonly breakage = new Breakage(this.obstacles);
  private readonly movable: { obstacle: Obstacle; mesh: THREE.Mesh }[] = [];
  private readonly signs: { obstacle: Obstacle; group: THREE.Group; half: THREE.Vector3; body: Obstacle | null }[] = [];
  private readonly coneMesh: THREE.InstancedMesh;
  private readonly coneHome: THREE.Vector3[] = [];
  private readonly _invRot = new THREE.Quaternion();
  private readonly _mat = new THREE.Matrix4();
  private readonly _quat = new THREE.Quaternion();
  private readonly _one = new THREE.Vector3(1, 1, 1);
  private readonly _local = new THREE.Vector3();
  private readonly _side = new THREE.Vector3();
  private conesDirty = true;

  constructor() {
    const tarmac = () => photo(new THREE.MeshStandardMaterial({ map: noiseTexture([82, 80, 77], 34, 0.8, 1 / 7), roughness: 0.93 }), 'asphalt', { replace: true, loose: true, ground: true });
    const asphalt = tarmac();
    const grass = photo(new THREE.MeshStandardMaterial({ map: noiseTexture([92, 112, 58], 40, 3, 1 / 16), roughness: 1 }), 'grass', { replace: true, loose: true, ground: true });
    const layer = (order: number) => ({ polygonOffset: true, polygonOffsetFactor: -order, polygonOffsetUnits: -order * 4 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      const m = new THREE.Mesh(geo, mat);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      this.group.add(m);
      return m;
    };

    // In squares: across a triangle of many kilometres depth is too coarse, and the grass comes through the tarmac
    add(worldUv(flat(9000, 9000, 0, 600, 36, 36)).translate(0, -0.03, 0), grass);
    add(worldUv(flat(120, 1600, 0, 600, 1, 12)), asphalt);
    add(worldUv(new THREE.CircleGeometry(PAD.r, 128).rotateX(-Math.PI / 2).translate(PAD.x, -0.004, PAD.z)), asphalt);

    // Relief patches, tinted so they can be read from a distance
    const patch = (zone: Zone, step: number, tint: number) => {
      const w = zone.x1 - zone.x0;
      const l = zone.z1 - zone.z0;
      const geo = flat(w, l, (zone.x0 + zone.x1) / 2, (zone.z0 + zone.z1) / 2, Math.round(w / step), Math.round(l / step));
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) p.setY(i, height(p.getX(i), p.getZ(i)));
      geo.computeVertexNormals();
      const mat = tarmac();
      mat.color.set(tint);
      Object.assign(mat, layer(1));
      add(worldUv(geo), mat).castShadow = true;
    };
    patch(WASHBOARD, 0.25, 0xd9c79a);
    patch(HUMPS, 0.25, 0xd9b48f);
    patch(CREST, 1, 0xc4cbd6);

    // Painted markings
    const paint = new THREE.MeshStandardMaterial({ color: 0xe9e8e2, roughness: 0.7, ...layer(2) });
    paint.userData.retro = 1;
    for (const x of [-59.4, 59.4, -5.5, 5.5]) add(flat(0.2, 1596, x, 600), paint);
    // Paint of their own: one shader draws many at once, another one at a time, and a material would change over twice a picture
    const dash = new THREE.InstancedMesh(flat(0.15, 3, 0, 0), paint.clone(), 178);
    const dashMat = new THREE.Matrix4();
    for (let i = 0; i < 178; i++) dash.setMatrixAt(i, dashMat.makeTranslation(0, 0, -196 + i * 9));
    dash.instanceMatrix.needsUpdate = true;
    dash.computeBoundingBox();
    dash.computeBoundingSphere();
    dash.receiveShadow = true;
    dash.matrixAutoUpdate = false;
    dash.updateMatrix();
    this.group.add(dash);
    add(flat(11, 0.6, 0, 3), paint);
    for (const r of [30, 50, 80]) {
      add(new THREE.RingGeometry(r - 0.1, r + 0.1, 160).rotateX(-Math.PI / 2).translate(PAD.x, 0, PAD.z), paint);
    }

    // Distance boards
    const post = new THREE.MeshStandardMaterial({ color: 0x4a4d52, roughness: 0.6 });
    for (let d = 100; d <= 1300; d += 100) {
      for (const x of [-9, 9]) this.sign(`${d} m`, x, d + 3, 2, 0.9, '#1c4f8f', post);
    }
    this.sign('WASHBOARD', 21.5, WASHBOARD.z0 - 4, 3.4, 0.8, '#8a5a12', post);
    this.sign('HUMPS', 21.5, HUMPS.z0 - 4, 2.6, 0.8, '#8a5a12', post);
    this.sign('CREST', -20, CREST.z0 - 4, 2.6, 0.8, '#8a5a12', post);
    this.sign('SKIDPAD', 58, 10, 3, 0.8, '#1f6b45', post);

    this.group.add(this.breakage.group);
    this.crashArea(post);
    this.trees = this.plant();

    // Slalom
    for (let i = 0; i < 12; i++) this.coneHome.push(new THREE.Vector3(-14, 0, 40 + i * 18));
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      this.coneHome.push(new THREE.Vector3(PAD.x + Math.cos(a) * 25, 0, PAD.z + Math.sin(a) * 25));
    }
    const profile = [[0.19, 0], [0.19, 0.03], [0.13, 0.03], [0.025, 0.5], [0, 0.5]].map(([x, y]) => new THREE.Vector2(x, y));
    this.coneMesh = new THREE.InstancedMesh(
      new THREE.LatheGeometry(profile, 16),
      new THREE.MeshStandardMaterial({ color: 0xf2540f, roughness: 0.6 }),
      this.coneHome.length,
    );
    this.coneMesh.castShadow = true;
    this.coneMesh.frustumCulled = false;
    this.group.add(this.coneMesh);
    this.reset();
  }

  private sign(text: string, x: number, z: number, w: number, h: number, color: string, post: THREE.Material) {
    const face = new THREE.MeshStandardMaterial({ map: label(text, w, h, color), roughness: 0.6 });
    face.userData.retro = 2;
    const board = new THREE.Mesh(twoSided(new THREE.BoxGeometry(w, h, 0.05), 5), [post, face]);
    board.position.set(0, 1.6, 0);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.3), post);
    pole.position.set(0, 0.65, 0);
    board.castShadow = pole.castShadow = true;
    const group = new THREE.Group();
    group.add(board, pole);
    group.position.set(x, 0, z);
    this.group.add(group);
    // Thin sheet-metal post: wider than it looks so it cannot slip between crush nodes.
    const obstacle = new Obstacle({ kind: 'cylinder', radius: 0.12, half: 1 }, new THREE.Vector3(x, 1, z), { breakForce: 9000, matter: 'metal' });
    this.obstacles.items.push(obstacle);
    this.signs.push({ obstacle, group, half: new THREE.Vector3(w / 2, (1.6 + h / 2) / 2, 0.06), body: null });
  }

  /** Targets from gentle to brutal, all reachable from the start line. */
  private crashArea(post: THREE.Material) {
    const solid = (o: Obstacle, geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[]) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(o.position);
      mesh.quaternion.copy(o.rotation);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
      this.obstacles.items.push(o);
      if (o.movable) this.movable.push({ obstacle: o, mesh });
    };
    const block = (x: number, z: number, w: number, h: number, d: number, heading = 0) => {
      const face = new THREE.MeshStandardMaterial({ map: stripes(w, h), roughness: 0.9 });
      const side = new THREE.MeshStandardMaterial({ color: 0xa9aaa6, roughness: 0.95 });
      const wide = w > d;
      const [dx, dz] = wide ? [(Math.cos(heading) * w) / 2, (-Math.sin(heading) * w) / 2] : [(Math.sin(heading) * d) / 2, (Math.cos(heading) * d) / 2];
      const o = new Wall([x - dx, z - dz], [x + dx, z + dz], wide ? d : w, [0, 0], h, 6500);
      const mesh = new THREE.Mesh(twoSided(new THREE.BoxGeometry(w, h, d), 4), [side, face]);
      mesh.position.set(x, h / 2, z);
      mesh.rotation.y = heading;
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
      this.obstacles.items.push(o);
      this.breakage.wall(o, wide ? { skin: face, cap: side, fit: true } : { skin: side }, (on) => { mesh.visible = on; });
    };
    block(20, 75, 8, 1.5, 0.8); // full-width wall
    block(31, 75, 1.6, 1.5, 1.2); // narrow block for offset hits
    block(50, 70, 0.6, 1.0, 26, 0.35); // angled barrier for glancing blows
    const steel = new THREE.MeshStandardMaterial({ color: 0xc8ccd0, metalness: 0.6, roughness: 0.4 });
    solid(new Obstacle({ kind: 'cylinder', radius: 0.18, half: 3 }, new THREE.Vector3(39, 3, 75), { matter: 'metal' }), new THREE.CylinderGeometry(0.18, 0.18, 6, 24), steel);

    this.columns();
    this.fence();
    this.poles();

    const light = (x: number, z: number, w: number, h: number, d: number, mass: number, geo: THREE.BufferGeometry, mat: THREE.Material, matter: Matter) =>
      solid(new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, h / 2, d / 2) }, new THREE.Vector3(x, h / 2, z), { mass, matter }), geo, mat);
    const barrel = new THREE.MeshStandardMaterial({ color: 0x2f6f9f, roughness: 0.5, metalness: 0.3 });
    const wood = new THREE.MeshStandardMaterial({ color: 0xb08850, roughness: 0.9 });
    const plastic = new THREE.MeshStandardMaterial({ color: 0xd8402a, roughness: 0.55 });
    const white = new THREE.MeshStandardMaterial({ color: 0xe6e6e2, roughness: 0.55 });
    for (let i = 0; i < 6; i++) {
      light(-26 + (i % 3) * 0.85, 55 + Math.floor(i / 3) * 1.1, 0.58, 0.88, 0.58, 28, new THREE.CylinderGeometry(0.29, 0.29, 0.88, 24), barrel, 'metal');
      light(-34 + (i % 3) * 1.15, 55 + Math.floor(i / 3) * 1.3, 0.9, 0.9, 0.9, 70, new THREE.BoxGeometry(0.9, 0.9, 0.9), wood, 'wood');
    }
    for (let i = 0; i < 4; i++) {
      light(-45 + i * 1.65, 56, 1.55, 0.85, 0.5, 260, new THREE.BoxGeometry(1.55, 0.85, 0.5), i % 2 ? white : plastic, 'soft');
    }
    this.sign('CRASH TEST', 13, 50, 3.4, 0.8, '#9c2b20', post);
    this.sign('MOVABLE', -21, 40, 2.8, 0.8, '#9c2b20', post);
  }

  readonly lamps = { at: [95, 120, 145, 170].map((z): [number, number] => [11.35, z]), tall: 6.15 };

  /** Street lights to run into: a tapered steel mast with an arm and a glass lamp */
  private columns() {
    const steel = new THREE.MeshStandardMaterial({ color: 0x8f979c, metalness: 0.65, roughness: 0.42 });
    const lens = new THREE.MeshStandardMaterial({ color: 0xf6f1e2, roughness: 0.2, transparent: true, opacity: 0.8 });
    const tall = 6.2;
    const heights = [0, 0.02, 0.08, 0.14, 0.2, 0.26, 0.32, 0.38, 0.44, 0.5, 0.56, 0.62, 1, 2.5, 4.5, tall];
    const mast = new THREE.LatheGeometry(heights.map((y) => new THREE.Vector2(y < 0.05 ? 0.15 : 0.085 - 0.006 * y, y)), 16);
    const arm = new THREE.CylinderGeometry(0.035, 0.045, 1.5, 10).rotateZ(Math.PI / 2 - 0.08).translate(-0.72, tall + 0.03, 0);
    const head = new THREE.BoxGeometry(0.62, 0.09, 0.26).translate(-1.65, tall + 0.11, 0);
    const body = mergeGeometries([mast, arm, head])!;
    const glass = new THREE.BoxGeometry(0.5, 0.05, 0.2).translate(-1.65, tall + 0.04, 0);
    for (const [lamp, [, z]] of this.lamps.at.entries()) {
      const o = new Post(0.13, tall, new THREE.Vector3(13, 0, z), 40000, 95);
      const meshes = [[body, steel], [glass, lens]].map(([g, m]) => new THREE.Mesh(g as THREE.BufferGeometry, m as THREE.Material));
      for (const m of meshes) {
        m.position.set(13, 0, z);
        m.castShadow = m.receiveShadow = true;
        this.group.add(m);
      }
      this.obstacles.items.push(o);
      this.breakage.post(o, [{ geometry: body, material: steel }, { geometry: glass, material: lens, glass: true }], new THREE.Matrix4().makeTranslation(13, 0, z), (on) => { for (const m of meshes) m.visible = on; }, lamp);
    }
  }

  /** A wooden power line to run into */
  private poles() {
    const lines = new PowerLines([[125, 160, 195, 230].map((z) => ({ x: 44, y: 0, z, yaw: 0 }))], {
      geometry: new THREE.CylinderGeometry(0.09, 0.14, 8.5, 12).translate(0, 3.95, 0),
      material: photo(new THREE.MeshStandardMaterial({ map: noiseTexture([128, 112, 92], 26, 1.5, 1), roughness: 0.95 }), 'planks', { replace: true }),
      radius: 0.14, height: 8.2, grain: 1 / 8.5,
      arms: [[0.28, 7.8, 0], [0, 7.95, 0], [-0.28, 7.8, 0]],
      sag: (span) => (span * span) / 1300,
      cable: { color: 0x14161a, opacity: 0.55 },
      seen: 700,
    }, this.obstacles, groundHeight, (o) => this.obstacles.items.push(o));
    this.lines.push(lines);
    this.group.add(lines.group);
  }

  /** Iron railings to run into */
  private fence() {
    const iron = new THREE.MeshStandardMaterial({ color: 0x20302a, roughness: 0.5, metalness: 0.4 });
    const [whole, fine] = [railing(2), railing(2, true)];
    for (let i = 0; i < 6; i++) {
      const at = new THREE.Vector3(18 + i * 2, 0, 112);
      const o = new Rail(at, Math.PI / 2, 2, 1.1, 38000, 35);
      const mesh = new THREE.Mesh(whole, iron);
      mesh.position.copy(at);
      mesh.rotation.y = Math.PI / 2;
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
      this.obstacles.items.push(o);
      this.breakage.rail(o, fine, iron, new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(at), (on) => { mesh.visible = on; });
    }
  }

  private plant() {
    const planted: Planted[] = [];
    const random = stream('proving ground trees');
    while (planted.length < 1100) {
      const x = -420 + random() * 1000;
      const z = -480 + random() * 2200;
      if (offRoad(x, z) < 35) continue;
      const height = 5 + random() ** 1.6 * 13;
      const obstacle = new Obstacle({ kind: 'cylinder', radius: Math.max(SLENDER, trunkRadius(height)), half: 2 }, new THREE.Vector3(x, 2, z), { breakForce: treeStrength(height), matter: 'wood' });
      this.obstacles.items.push(obstacle);
      planted.push({ x, z, y: 0, height, obstacle, soil: true });
    }
    const trees = new Trees(planted, this.obstacles, groundHeight, 5);
    this.group.add(trees.group);
    return trees;
  }

  get stirring() {
    return this.trees.stirring || this.breakage.moving || this.lines[0].stirring;
  }

  lost(at: THREE.Vector3) {
    return at.y < -4;
  }

  reset() {
    this.obstacles.reset();
    this.trees.reset();
    this.breakage.reset();
    this.lines[0].reset();
    for (const s of this.signs) {
      s.body = null;
      s.group.position.set(s.obstacle.position.x, 0, s.obstacle.position.z);
      s.group.rotation.set(0, 0, 0);
    }
    this.cones.length = 0;
    for (const p of this.coneHome) {
      this.cones.push({
        position: p.clone(), velocity: new THREE.Vector3(), rotation: new THREE.Euler(), spin: new THREE.Vector3(), hit: false,
      });
    }
    this.conesDirty = true;
    this.update(new THREE.Vector3(0, 100, 0), new THREE.Quaternion(), new THREE.Vector3(), 0);
  }

  /** Cones weigh nothing next to a car: they get thrown, the car does not notice. */
  update(carPos: THREE.Vector3, carRot: THREE.Quaternion, carVel: THREE.Vector3, dt: number) {
    this.trees.update(carPos, carVel, dt);
    this.breakage.update(dt);
    this.lines[0].update(carPos, carRot, carVel, dt);
    for (let i = 0; i < this.movable.length; i++) {
      const { obstacle, mesh } = this.movable[i];
      if (!obstacle.awake && dt > 0) continue;
      mesh.position.copy(obstacle.position);
      mesh.quaternion.copy(obstacle.rotation);
    }
    for (let i = 0; i < this.signs.length; i++) {
      const s = this.signs[i];
      const hit = s.obstacle.broken;
      if (!hit) continue;
      if (!s.body) {
        s.body = loosened(s.group.position.clone().setY(s.half.y), 0, s.half, 16, hit);
        this.obstacles.add(s.body);
        this.breakage.events.push({ kind: 'metal', at: s.body.position, v: hit, size: 0.35 });
      }
      if (!s.body.awake) continue;
      s.group.quaternion.copy(s.body.rotation);
      s.group.position.set(0, -s.half.y, 0).applyQuaternion(s.body.rotation).add(s.body.position);
    }
    const inverse = this._invRot.copy(carRot).invert();
    const m = this._mat;
    const q = this._quat;
    const one = this._one;
    const local = this._local;
    const side = this._side;
    const carSpeed = carVel.length();
    let updated = this.conesDirty;
    for (let i = 0; i < this.cones.length; i++) {
      const c = this.cones[i];
      let moved = this.conesDirty;
      if (carSpeed > 0.3) {
        const dx = c.position.x - carPos.x, dz = c.position.z - carPos.z;
        if (dx * dx + dz * dz < 16) {
          local.copy(c.position).sub(carPos).applyQuaternion(inverse);
          if (Math.abs(local.x) < 1 && Math.abs(local.z) < 2.3 && Math.abs(local.y) < 0.8) {
            if (carSpeed > 2 && Math.abs(c.velocity.x) + Math.abs(c.velocity.z) < 1) this.breakage.events.push({ kind: 'thump', at: c.position.clone(), v: carVel.clone(), size: Math.min(0.4, 0.1 + carSpeed / 60) });
            c.hit = true;
            side.set(Math.sign(local.x) * 2, 0, 0).applyQuaternion(carRot);
            c.velocity.copy(carVel).multiplyScalar(1.1).add(side);
            c.velocity.y = 1 + carSpeed * 0.12;
            c.spin.set(carVel.z, Math.random() * 6 - 3, -carVel.x).multiplyScalar(0.6);
          }
        }
      }
      if (c.hit) {
        tumble(c, groundHeight, dt);
        moved = true;
      }
      if (moved) {
        this.coneMesh.setMatrixAt(i, m.compose(c.position, q.setFromEuler(c.rotation), one));
        updated = true;
      }
    }
    if (updated) {
      this.coneMesh.instanceMatrix.needsUpdate = true;
      this.conesDirty = false;
    }
  }

  dispose() {
    this.trees.dispose();
    this.breakage.dispose();
    this.lines[0].dispose();
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const texs = new Set<THREE.Texture>();
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (mesh.geometry) geos.add(mesh.geometry);
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of list) {
        if (!mat) continue;
        mats.add(mat);
        const std = mat as THREE.MeshStandardMaterial;
        if (std.map) texs.add(std.map);
      }
    });
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
    for (const t of texs) t.dispose();
  }
}
