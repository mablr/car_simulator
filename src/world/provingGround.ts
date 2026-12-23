import * as THREE from 'three';
import type { Ground, GroundSample } from '../physics/ground';
import { Obstacle, ObstacleSet } from '../physics/obstacles';
import { clamp, smoothstep } from '../physics/util';
import { enhanceRoadMaterial } from '../render/shaders';
import { drawn, lettering } from '../render/texture';
import { CHART, type Chart, type Loose, noiseTexture, tumble, type World, worldUv } from './kit';

/**
 * Test map: a Night City cyber test track with a long wet straight, a skidpad,
 * a washboard, speed humps, a crest, neon boundary curbs, glowing pylons and a crash test area.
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
  return Math.min(Math.hypot(dx, dz), Math.max(0, Math.hypot(x - PAD.x, z - PAD.z) - PAD.r));
}

function groundHeight(x: number, z: number) {
  const off = offRoad(x, z);
  if (off === 0) return height(x, z);
  const rough = Math.sin(x * 1.7 + z * 0.4) * Math.sin(z * 1.3 - x * 0.6) + 0.6 * Math.sin(x * 0.31) * Math.sin(z * 0.37);
  return 0.018 * rough * clamp(off / 3, 0, 1);
}

export const provingGround: Ground & { sample(x: number, z: number, out?: GroundSample): GroundSample } = {
  sample(x, z, out): GroundSample {
    const e = 0.05;
    const h = groundHeight(x, z);
    const nx = (groundHeight(x - e, z) - groundHeight(x + e, z)) / (2 * e);
    const nz = (groundHeight(x, z - e) - groundHeight(x, z + e)) / (2 * e);
    const inv = 1 / Math.hypot(nx, 1, nz);
    const grass = offRoad(x, z) > 0;
    if (out) {
      out.height = h;
      out.normal.set(nx * inv, inv, nz * inv);
      out.grip = grass ? 0.5 : 1;
      out.drag = grass ? 5 : 1;
      out.kind = grass ? 'grass' : 'asphalt';
      out.kerb = undefined;
      return out;
    }
    return {
      height: h,
      normal: new THREE.Vector3(nx * inv, inv, nz * inv),
      grip: grass ? 0.5 : 1,
      drag: grass ? 5 : 1,
      kind: grass ? 'grass' : 'asphalt',
    };
  },
};

function flat(w: number, l: number, x: number, z: number, sx = 1, sz = 1) {
  return new THREE.PlaneGeometry(w, l, sx, sz).rotateX(-Math.PI / 2).translate(x, 0, z);
}

/** High-contrast Cyberpunk glowing track board with dark obsidian background and neon frame */
function label(text: string, w: number, h: number, accent: string) {
  const height = Math.round((512 * h) / w);
  return drawn(512, height, (ctx) => {
    ctx.fillStyle = '#09101d';
    ctx.fillRect(0, 0, 512, height);
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(8, height * 0.06);
    ctx.strokeRect(10, 10, 492, height - 20);
    ctx.fillStyle = accent;
    ctx.fillRect(10, 10, 22, height - 20);
    lettering(ctx, text, `700 ${height * 0.58}px`, '#eff9ff', 266, height * 0.54, undefined, 450);
  });
}

/** Box whose first `plain` sides take material 0 and the rest material 1, in two draw calls rather than six */
function twoSided(box: THREE.BoxGeometry, plain: number) {
  box.clearGroups();
  box.addGroup(0, plain * 6, 0);
  box.addGroup(plain * 6, 36 - plain * 6, 1);
  return box;
}

/** Dark brutalist concrete barrier with bold Cyberpunk 2077 yellow & black hazard chevrons */
function stripes(w: number, h: number) {
  const [width, height] = [Math.round(64 * w), Math.round(64 * h)];
  return drawn(width, height, (ctx) => {
    ctx.fillStyle = '#363d4b';
    ctx.fillRect(0, 0, width, height);
    const band = Math.min(height * 0.34, 28);
    const top = height * 0.18;
    ctx.beginPath();
    ctx.rect(0, top, width, band);
    ctx.clip();
    for (let x = -40; x < width + 40; x += 20) {
      ctx.fillStyle = x % 40 ? '#12151c' : '#fcee0a';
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
  readonly group = new THREE.Group();
  readonly ground = provingGround;
  readonly start = { x: 0, z: 0, heading: 0 };
  readonly shadowReach = 14;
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
      ctx.fillStyle = '#242c38';
      zone(STRAIGHT);
      ctx.beginPath();
      ctx.arc(PAD.x, PAD.z, PAD.r, 0, 7);
      ctx.fill();
      ctx.fillStyle = CHART.road;
      for (const z of [WASHBOARD, HUMPS, CREST]) zone(z);
      ctx.strokeStyle = '#00e8ff';
      for (const r of [30, 50, 80]) {
        ctx.beginPath();
        ctx.arc(PAD.x, PAD.z, r, 0, 7);
        ctx.stroke();
      }
      ctx.fillStyle = '#fcee0a';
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
  private readonly movable: { obstacle: Obstacle; mesh: THREE.Mesh }[] = [];
  private readonly signs: { obstacle: Obstacle; group: THREE.Group; loose: Loose | null }[] = [];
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
    const asphaltMap = noiseTexture([26, 29, 36], 20, 0.8, 1 / 7);
    const asphalt = enhanceRoadMaterial(new THREE.MeshStandardMaterial({ map: asphaltMap, roughness: 0.6 }), {
      wetness: 0.92,
      puddleRoughness: 0.09,
      dampRoughness: 0.62,
      neonReflection: 0.85,
      envMapIntensity: 1.15,
    });
    const grass = new THREE.MeshStandardMaterial({ map: noiseTexture([24, 44, 34], 32, 3, 1 / 16), roughness: 0.94 });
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

    add(worldUv(flat(9000, 9000, 0, 600)).translate(0, -0.03, 0), grass);
    add(worldUv(flat(120, 1600, 0, 600)), asphalt);
    add(worldUv(new THREE.CircleGeometry(PAD.r, 128).rotateX(-Math.PI / 2).translate(PAD.x, -0.004, PAD.z)), asphalt);

    // Relief patches, tinted so they read sharply under night lighting
    const patch = (zone: Zone, step: number, tint: number, emissive: number) => {
      const w = zone.x1 - zone.x0;
      const l = zone.z1 - zone.z0;
      const geo = flat(w, l, (zone.x0 + zone.x1) / 2, (zone.z0 + zone.z1) / 2, Math.round(w / step), Math.round(l / step));
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) p.setY(i, height(p.getX(i), p.getZ(i)));
      geo.computeVertexNormals();
      const mat = enhanceRoadMaterial(
        new THREE.MeshStandardMaterial({
          map: asphaltMap,
          color: tint,
          emissive,
          emissiveIntensity: 0.4,
          roughness: 0.55,
          ...layer(1),
        }),
        { wetness: 0.85, puddleRoughness: 0.12, dampRoughness: 0.62, neonReflection: 0.8 },
      );
      add(worldUv(geo), mat).castShadow = true;
    };
    patch(WASHBOARD, 0.25, 0x7096b8, 0x0b2538);
    patch(HUMPS, 0.25, 0xb07c5e, 0x2c1608);
    patch(CREST, 1, 0x7682b8, 0x161838);

    // Painted cyber lane markings (cyan-white) & iconic Cyberpunk 2077 yellow track boundary curbs
    const paint = new THREE.MeshStandardMaterial({
      color: 0xdaf6ff,
      emissive: 0x00d8f0,
      emissiveIntensity: 0.52,
      roughness: 0.45,
      ...layer(2),
    });
    const boundary = new THREE.MeshStandardMaterial({
      color: 0xfcee0a,
      emissive: 0xfcee0a,
      emissiveIntensity: 0.85,
      roughness: 0.4,
      ...layer(2),
    });
    for (const x of [-59.4, 59.4]) add(flat(0.32, 1596, x, 600), boundary);
    for (const x of [-5.5, 5.5]) add(flat(0.2, 1596, x, 600), paint);
    const dash = new THREE.InstancedMesh(flat(0.15, 3, 0, 0), paint, 178);
    const dashMat = new THREE.Matrix4();
    for (let i = 0; i < 178; i++) dash.setMatrixAt(i, dashMat.makeTranslation(0, 0, -196 + i * 9));
    dash.instanceMatrix.needsUpdate = true;
    dash.computeBoundingBox();
    dash.computeBoundingSphere();
    dash.receiveShadow = true;
    dash.matrixAutoUpdate = false;
    dash.updateMatrix();
    this.group.add(dash);
    add(flat(11, 0.6, 0, 3), boundary);
    for (const r of [30, 50, 80]) {
      add(new THREE.RingGeometry(r - 0.12, r + 0.12, 160).rotateX(-Math.PI / 2).translate(PAD.x, 0, PAD.z), paint);
    }
    add(new THREE.RingGeometry(PAD.r - 0.45, PAD.r - 0.1, 160).rotateX(-Math.PI / 2).translate(PAD.x, 0, PAD.z), boundary);

    // Glowing cyber track marker pylons along straightaway & skidpad perimeter (2 lightweight InstancedMeshes, 0 shadows)
    this.pylons();

    // Glowing Night City distance & zone boards
    const post = new THREE.MeshStandardMaterial({ color: 0x1f2634, roughness: 0.36, metalness: 0.65 });
    for (let d = 100; d <= 1300; d += 100) {
      for (const x of [-9, 9]) this.sign(`${d} m`, x, d + 3, 2, 0.9, '#00f0ff', post);
    }
    this.sign('WASHBOARD', 21.5, WASHBOARD.z0 - 4, 3.4, 0.8, '#fcee0a', post);
    this.sign('HUMPS', 21.5, HUMPS.z0 - 4, 2.6, 0.8, '#ff7820', post);
    this.sign('CREST', -20, CREST.z0 - 4, 2.6, 0.8, '#a84cff', post);
    this.sign('SKIDPAD', 58, 10, 3, 0.8, '#00ff9d', post);

    this.crashArea(post);
    this.trees();

    // Slalom cones in glowing cyber orange
    for (let i = 0; i < 12; i++) this.coneHome.push(new THREE.Vector3(-14, 0, 40 + i * 18));
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      this.coneHome.push(new THREE.Vector3(PAD.x + Math.cos(a) * 25, 0, PAD.z + Math.sin(a) * 25));
    }
    const profile = [[0.19, 0], [0.19, 0.03], [0.13, 0.03], [0.025, 0.5], [0, 0.5]].map(([x, y]) => new THREE.Vector2(x, y));
    this.coneMesh = new THREE.InstancedMesh(
      new THREE.LatheGeometry(profile, 16),
      new THREE.MeshStandardMaterial({ color: 0xff5a18, emissive: 0xff3c00, emissiveIntensity: 0.45, roughness: 0.45 }),
      this.coneHome.length,
    );
    this.coneMesh.castShadow = true;
    this.coneMesh.frustumCulled = false;
    this.group.add(this.coneMesh);
    this.reset();
  }

  /** Instanced glowing cyber marker pylons lining track boundaries & skidpad (0 shadows, 2 draw calls total) */
  private pylons() {
    const spots: { x: number; z: number; color: number }[] = [];
    for (let z = -200; z <= 1400; z += 100) {
      const col = z % 200 === 0 ? 0x00f0ff : 0xfcee0a;
      spots.push({ x: -61.5, z, color: col }, { x: 61.5, z, color: col });
    }
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const x = PAD.x + Math.cos(a) * (PAD.r + 2.5);
      const z = PAD.z + Math.sin(a) * (PAD.r + 2.5);
      if (x < 62) continue;
      spots.push({ x, z, color: i % 2 === 0 ? 0x00f0ff : 0xff2a78 });
    }
    const baseGeo = new THREE.BoxGeometry(0.32, 2.6, 0.32).translate(0, 1.3, 0);
    const bandGeo = new THREE.BoxGeometry(0.36, 0.72, 0.36).translate(0, 2.25, 0);
    const baseMat = new THREE.MeshStandardMaterial({ color: 0x1b2230, roughness: 0.35, metalness: 0.7 });
    const bandMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    const bases = new THREE.InstancedMesh(baseGeo, baseMat, spots.length);
    const bands = new THREE.InstancedMesh(bandGeo, bandMat, spots.length);
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      m.makeTranslation(s.x, 0, s.z);
      bases.setMatrixAt(i, m);
      bands.setMatrixAt(i, m);
      bands.setColorAt(i, col.set(s.color));
    }
    bases.instanceMatrix.needsUpdate = true;
    bands.instanceMatrix.needsUpdate = true;
    if (bands.instanceColor) bands.instanceColor.needsUpdate = true;
    bases.computeBoundingBox();
    bases.computeBoundingSphere();
    bands.computeBoundingBox();
    bands.computeBoundingSphere();
    bases.castShadow = bases.receiveShadow = false;
    bands.castShadow = bands.receiveShadow = false;
    bases.frustumCulled = bands.frustumCulled = true;
    bases.matrixAutoUpdate = bands.matrixAutoUpdate = false;
    bases.updateMatrix();
    bands.updateMatrix();
    this.group.add(bases, bands);
  }

  private sign(text: string, x: number, z: number, w: number, h: number, color: string, post: THREE.Material) {
    const tex = label(text, w, h, color);
    const face = new THREE.MeshStandardMaterial({
      map: tex,
      emissive: 0xffffff,
      emissiveMap: tex,
      emissiveIntensity: 0.9,
      roughness: 0.45,
    });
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
    const obstacle = new Obstacle({ kind: 'cylinder', radius: 0.12, half: 1 }, new THREE.Vector3(x, 1, z), { breakForce: 9000 });
    this.obstacles.items.push(obstacle);
    this.signs.push({ obstacle, group, loose: null });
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
      const o = new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, h / 2, d / 2) }, new THREE.Vector3(x, h / 2, z), { heading });
      const face = new THREE.MeshStandardMaterial({ map: stripes(w, h), roughness: 0.72 });
      const side = new THREE.MeshStandardMaterial({ color: 0x363d4b, roughness: 0.8 });
      solid(o, twoSided(new THREE.BoxGeometry(w, h, d), 4), [side, face]);
    };
    block(20, 75, 8, 1.5, 0.8); // full-width wall
    block(31, 75, 1.6, 1.5, 1.2); // narrow block for offset hits
    block(50, 70, 0.6, 1.0, 26, 0.35); // angled barrier for glancing blows
    const steel = new THREE.MeshStandardMaterial({ color: 0x6c7a90, metalness: 0.72, roughness: 0.32 });
    solid(new Obstacle({ kind: 'cylinder', radius: 0.18, half: 3 }, new THREE.Vector3(39, 3, 75)), new THREE.CylinderGeometry(0.18, 0.18, 6, 24), steel);

    const light = (x: number, z: number, w: number, h: number, d: number, mass: number, geo: THREE.BufferGeometry, mat: THREE.Material) =>
      solid(new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, h / 2, d / 2) }, new THREE.Vector3(x, h / 2, z), { mass }), geo, mat);
    const barrel = new THREE.MeshStandardMaterial({ color: 0x165a7e, roughness: 0.42, metalness: 0.45 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x62503e, roughness: 0.82 });
    const plastic = new THREE.MeshStandardMaterial({ color: 0xd8285a, emissive: 0x380818, emissiveIntensity: 0.45, roughness: 0.45 });
    const white = new THREE.MeshStandardMaterial({ color: 0xc2d6e6, roughness: 0.48 });
    for (let i = 0; i < 6; i++) {
      light(-26 + (i % 3) * 0.85, 55 + Math.floor(i / 3) * 1.1, 0.58, 0.88, 0.58, 28, new THREE.CylinderGeometry(0.29, 0.29, 0.88, 24), barrel);
      light(-34 + (i % 3) * 1.15, 55 + Math.floor(i / 3) * 1.3, 0.9, 0.9, 0.9, 70, new THREE.BoxGeometry(0.9, 0.9, 0.9), wood);
    }
    for (let i = 0; i < 4; i++) {
      light(-45 + i * 1.65, 56, 1.55, 0.85, 0.5, 260, new THREE.BoxGeometry(1.55, 0.85, 0.5), i % 2 ? white : plastic);
    }
    this.sign('CRASH TEST', 13, 50, 3.4, 0.8, '#ff2a78', post);
    this.sign('MOVABLE', -21, 40, 2.8, 0.8, '#ff2a78', post);
  }

  private trees() {
    const count = 1100;
    const crown = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }),
      count * 2,
    );
    const trunk = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.16, 0.24, 1, 6).translate(0, 0.5, 0),
      new THREE.MeshStandardMaterial({ color: 0x2c282e, roughness: 0.95 }),
      count,
    );
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const color = new THREE.Color();
    let n = 0;
    while (n < count) {
      const x = -420 + Math.random() * 1000;
      const z = -480 + Math.random() * 2200;
      if (offRoad(x, z) < 35) continue;
      const s = 0.8 + Math.random() * 0.8;
      this.obstacles.items.push(new Obstacle({ kind: 'cylinder', radius: 0.22 * s, half: 2 }, new THREE.Vector3(x, 2, z)));
      trunk.setMatrixAt(n, m.compose(new THREE.Vector3(x, -0.1, z), q, new THREE.Vector3(s, 3.2 * s, s)));
      for (const [k, y, r] of [[0, 4.4, 2.3], [1, 6.4, 1.6]]) {
        q.setFromEuler(new THREE.Euler(Math.random() * 3, Math.random() * 3, 0));
        crown.setMatrixAt(n * 2 + k, m.compose(new THREE.Vector3(x + k * 0.4, y * s, z), q, new THREE.Vector3(r * s, r * s * 1.15, r * s)));
        crown.setColorAt(n * 2 + k, color.setHSL(0.36 + Math.random() * 0.08, 0.30, 0.10 + Math.random() * 0.06));
      }
      q.identity();
      n++;
    }
    crown.instanceMatrix.needsUpdate = true;
    if (crown.instanceColor) crown.instanceColor.needsUpdate = true;
    trunk.instanceMatrix.needsUpdate = true;
    crown.computeBoundingBox();
    crown.computeBoundingSphere();
    trunk.computeBoundingBox();
    trunk.computeBoundingSphere();
    crown.matrixAutoUpdate = trunk.matrixAutoUpdate = false;
    crown.updateMatrix();
    trunk.updateMatrix();
    this.group.add(crown, trunk);
  }

  lost(at: THREE.Vector3) {
    return at.y < -4;
  }

  reset() {
    this.obstacles.reset();
    for (const s of this.signs) {
      s.loose = null;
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
      s.loose ??= {
        position: s.group.position.clone(),
        velocity: hit.clone().multiplyScalar(0.7).setY(1.5 + hit.length() * 0.08),
        rotation: new THREE.Euler(),
        spin: new THREE.Vector3(-hit.z, 2, hit.x).multiplyScalar(0.35),
        hit: true,
      };
      tumble(s.loose, groundHeight, dt);
      s.group.position.copy(s.loose.position);
      s.group.rotation.copy(s.loose.rotation);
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
        if (std.emissiveMap) texs.add(std.emissiveMap);
        if (std.roughnessMap) texs.add(std.roughnessMap);
        if (std.bumpMap) texs.add(std.bumpMap);
        if (std.normalMap) texs.add(std.normalMap);
      }
    });
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
    for (const t of texs) t.dispose();
  }
}
