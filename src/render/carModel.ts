import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createGroundSample } from '../physics/ground';
import { PANELS, type LoosePart } from '../physics/parts';
import type { TireSpec } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { clamp, smoothstep } from '../physics/util';
import { Deformer } from './deform';
import { createGlowTexture, enhanceCarGlass, enhanceCarPaint } from './shaders';
import { curve, loft, type Point, Projector, range, type View } from './surface';
import { drawn, lettering } from './texture';

/** Badge on a transparent texture */
const badge = (text: string, color: string, spacing: number, background?: string) =>
  drawn(512, 96, (ctx) => {
    ctx.letterSpacing = `${spacing}px`;
    lettering(ctx, text, '600 66px', color, 256 + spacing / 2, 51, background);
  });

/** Illuminated Cyberpunk 2077 rear/front license plate texture (used as map + emissiveMap). */
function cyberPlate(main: string, tag: string, bright: boolean) {
  return drawn(512, 128, (ctx) => {
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, 512, 128);

    // Subtle dark cyber scanlines
    ctx.fillStyle = 'rgba(0, 240, 255, 0.06)';
    for (let y = 10; y < 118; y += 8) ctx.fillRect(14, y, 484, 2);

    // Outer neon cyan border & chamfered corner brackets
    ctx.strokeStyle = bright ? '#00f0ff' : '#00b8cc';
    ctx.lineWidth = 4;
    ctx.strokeRect(8, 8, 496, 112);

    ctx.fillStyle = '#00f0ff';
    ctx.fillRect(8, 8, 42, 8);
    ctx.fillRect(462, 8, 42, 8);
    ctx.fillRect(8, 112, 42, 8);
    ctx.fillRect(462, 112, 42, 8);

    // Crimson side status bar
    ctx.fillStyle = '#ff1754';
    ctx.fillRect(20, 24, 10, 80);

    // Top micro header tag
    ctx.letterSpacing = '6px';
    lettering(ctx, tag, '700 20px', '#00f0ff', 266, 30);

    // Hero cyber plate numeral
    ctx.letterSpacing = '14px';
    lettering(ctx, main, '800 64px', bright ? '#fcee0a' : '#d8f6ff', 270, 80);
  });
}

/**
 * Shared 64x4 wheel texture pair so carbon spokes + glowing electric-cyan rim rings
 * merge into ONE single draw call per spinning wheel (0 extra draw calls).
 * Left half [0..27]: matte carbon alloy, zero glow.
 * Right half [36..63]: dark cyan lip + 5-segment glowing electric-cyan rim ring.
 */
function createCyberAlloyTextures() {
  const map = drawn(64, 4, (ctx) => {
    ctx.fillStyle = '#1d2432';
    ctx.fillRect(0, 0, 32, 4);
    ctx.fillStyle = '#0b3848';
    ctx.fillRect(32, 0, 32, 4);
  }, 1);
  map.generateMipmaps = false;
  map.minFilter = THREE.LinearFilter;
  map.magFilter = THREE.LinearFilter;

  const emissiveMap = drawn(64, 4, (ctx) => {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, 34, 4);
    for (let x = 35; x < 64; x++) {
      const t = (x - 36) / 26;
      const pulse = 0.72 + 0.28 * (0.5 + 0.5 * Math.cos(t * Math.PI * 10));
      const g = Math.round(235 * pulse);
      const b = Math.round(255 * pulse);
      ctx.fillStyle = `rgb(0,${g},${b})`;
      ctx.fillRect(x, 0, 1, 4);
    }
  }, 1);
  emissiveMap.generateMipmaps = false;
  emissiveMap.minFilter = THREE.LinearFilter;
  emissiveMap.magFilter = THREE.LinearFilter;

  return { map, emissiveMap };
}

function setConstantUV(geo: THREE.BufferGeometry, u: number, v: number) {
  const uv = geo.attributes.uv;
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u, v);
  return geo;
}

/** Smooth Fresnel-softened additive volumetric headlight beam cone (0 hard silhouette or road-clip edges). */
function createHeadlightBeamGeometry(length: number, rNear: number, rFar: number) {
  const geo = new THREE.CylinderGeometry(rFar, rNear, length, 24, 1, true);
  geo.translate(0, length * 0.5, 0);
  geo.rotateX(Math.PI / 2);
  geo.scale(1.08, 0.36, 1);
  return geo;
}

function createHeadlightBeamMaterial(length: number) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uLength: { value: length },
      uOpacity: { value: 0.13 },
    },
    vertexShader: /* glsl */ `
      varying float vAlong;
      varying float vLocalY;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      uniform float uLength;
      void main() {
        vAlong = clamp( position.z / uLength, 0.0, 1.0 );
        vLocalY = position.y;
        vec4 mvPos = modelViewMatrix * vec4( position, 1.0 );
        vNormalView = normalize( normalMatrix * normal );
        vViewDir = normalize( -mvPos.xyz );
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAlong;
      varying float vLocalY;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      uniform float uOpacity;
      void main() {
        float nearIn = smoothstep( 0.0, 0.14, vAlong );
        float farOut = pow( max( 1.0 - vAlong, 1e-4 ), 2.45 );
        float groundSoft = smoothstep( -0.44, -0.04, vLocalY );
        float ndv = abs( dot( normalize( vNormalView ), normalize( vViewDir ) ) );
        float edgeSoft = pow( max( ndv, 1e-4 ), 1.9 );
        float alpha = nearIn * farOut * groundSoft * edgeSoft * uOpacity;
        vec3 col = mix( vec3( 0.80, 0.97, 1.0 ), vec3( 0.04, 0.84, 1.0 ), vAlong * 0.72 );
        gl_FragColor = vec4( col, alpha );
      }
    `,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    fog: false,
  });
}

/** Vertex-colored electric-cyan core + subtle magenta-rim underglow ground projection plane. */
function createUnderglowGeometry(width = 4.6, length = 6.9) {
  const geo = new THREE.PlaneGeometry(width, length, 8, 8);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const invHalfW = 2 / width;
  const invHalfL = 2 / length;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i) * invHalfW, pos.getZ(i) * invHalfL);
    // Soften dead center so it never blows out white beneath the exhaust, peak richly along the sills
    const centerSoft = 0.42 + 0.58 * smoothstep(0.05, 0.34, r);
    const mag = smoothstep(0.46, 0.90, r);
    // Electric cyan (#00e5ff) sill halo -> subtle cyber magenta (#d81cb8) outer edge tint
    colors[i * 3] = (mag * 0.84) * centerSoft;
    colors[i * 3 + 1] = (0.94 * (1 - mag) + 0.12 * mag) * centerSoft;
    colors[i * 3 + 2] = (1.0 * (1 - mag) + 0.76 * mag) * centerSoft;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * What a burst tyre looks like: collapsed onto the rim, its tread in ragged pieces of different heights.
 * The pieces are listed in a mixed order, so drawing only the first few leaves random gaps.
 */
function tattered(whole: THREE.BufferGeometry, rim: number) {
  const chunks = 14;
  const g = whole.clone();
  const p = g.attributes.position;
  const noise = (n: number) => Math.abs((Math.sin(n * 127.1) * 43758.5) % 1);
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const r = Math.hypot(y, z);
    const piece = Math.floor(((Math.atan2(z, y) / Math.PI + 1) / 2) * chunks * 1.999);
    const height = 0.4 + 0.45 * noise(piece) + 0.12 * noise(i);
    const k = r > rim ? (rim + (r - rim) * height) / r : 1;
    p.setXYZ(i, x * (1 + (r > rim ? 0.3 * noise(piece + 50) : 0)) + (r > rim * 1.1 ? 0.03 * (noise(piece + 9) - 0.5) : 0), y * k, z * k);
  }
  const from = g.index!.array.slice();
  const size = from.length / chunks;
  for (let c = 0; c < chunks; c++) g.index!.array.set(from.subarray(((c * 5) % chunks) * size, (((c * 5) % chunks) + 1) * size), c * size);
  g.computeVertexNormals();
  return g;
}

const BONNET = curve([[1.12, 0.72], [1.4, 0.66], [1.72, 0.52], [1.9, 0.3], [1.95, 0]]);
const PANEL = Object.fromEntries(PANELS.map((p, i) => [p.name, i]));

/** Which removable panel a point of the outer skin belongs to, or -1. y = 0 on the road. */
function panelAt(x: number, y: number, z: number) {
  const side = x > 0 ? 'left' : 'right';
  const wide = Math.abs(x);
  if (y > 0.6 && z > 1.12 && z < 1.95 && wide < BONNET(z)) return PANEL.bonnet;
  if (y > 0.78 && z < -1.33 && z > -1.86 && wide < 0.58) return PANEL['engine lid'];
  if (y < 0.47 && z > 1.72) return PANEL['front bumper'];
  if (y < 0.6 && z < -1.46) return PANEL['rear bumper'];
  if (wide > 0.76 && y > 0.19 && y < 0.84 && z > -0.42 && z < 0.87) return PANEL[`${side} door`];
  if (y > 0.47 && z > 0.95 && z < 1.88) return PANEL[`${side} wing`];
  return -1;
}

/** Whole details go with the panel they sit on; the skin itself is divided triangle by triangle. */
function owners(mesh: THREE.Mesh) {
  const { index, attributes: { position } } = mesh.geometry;
  const { panel } = mesh.userData as { panel?: number | 'skin' };
  const list = new Int8Array(index!.count / 3);
  if (panel !== 'skin') return list.fill(panel ?? -1);
  const middle = (t: number, get: (i: number) => number) => (get(index!.getX(t * 3)) + get(index!.getX(t * 3 + 1)) + get(index!.getX(t * 3 + 2))) / 3;
  return list.map((_, t) => panelAt(middle(t, (i) => position.getX(i)), middle(t, (i) => position.getY(i)), middle(t, (i) => position.getZ(i))));
}

/** Join meshes that look the same: one draw call for each material instead of one for each detail */
function merged(meshes: THREE.Mesh[]) {
  const groups = new Map<string, THREE.Mesh[]>();
  for (const m of meshes) {
    const key = `${(m.material as THREE.Material).uuid}/${m.castShadow}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  return [...groups.values()].map((group) => {
    const { material, castShadow } = group[0];
    const hasMap = !!(material as THREE.MeshStandardMaterial).map;
    const geometry = mergeGeometries(group.map((m) => {
      m.removeFromParent();
      m.updateMatrix();
      m.geometry.applyMatrix4(m.matrix);
      if (!hasMap) m.geometry.deleteAttribute('uv');
      return m.geometry;
    }));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = castShadow;
    mesh.userData.owners = Int8Array.from(group.flatMap((m) => [...owners(m)]));
    return mesh;
  });
}

const HEADLIGHT_SPOT_FULL = 36;
const HEADLIGHT_SPOT_HALF = 20;
const UNDERGLOW_BASE_OPACITY = 0.92;
const UNDERGLOW_Z_CENTER = 0.145;

export class CarModel {
  /** Moves with the sprung body */
  readonly body = new THREE.Group();
  readonly root = new THREE.Group();
  /** Parts torn off, in world axes */
  readonly loose = new THREE.Group();
  private readonly shown = new Map<LoosePart, THREE.Object3D>();
  private readonly wheels: { hub: THREE.Group; spin: THREE.Group; tyre: THREE.Mesh; whole: THREE.BufferGeometry; torn?: THREE.BufferGeometry }[] = [];
  private readonly deformer: Deformer;
  /** Right (0), left (1) */
  private readonly brakeLights: THREE.MeshStandardMaterial[];
  private readonly headlights: THREE.MeshStandardMaterial[];
  private readonly headlightFlares: THREE.Mesh[];
  private readonly headlightBeams: THREE.Mesh[];
  private readonly brakeGlows: THREE.Mesh[];
  private readonly brakeGlowMats: THREE.MeshBasicMaterial[];
  private readonly headlightSpot: THREE.SpotLight;
  private readonly brakePointLight: THREE.PointLight;
  private readonly underglow: THREE.Mesh;
  private readonly underglowMat: THREE.MeshBasicMaterial;
  /** Windscreen, rear window, side windows, each with the point that decides when it shatters */
  private readonly windows: { material: THREE.MeshPhysicalMaterial; at: THREE.Vector3 }[];
  private readonly reverseLights: THREE.MeshStandardMaterial;
  private readonly brakeBroken = [false, false];
  private readonly headlightBroken = [false, false];
  private readonly lampPt = new THREE.Vector3();
  private readonly lampOff = new THREE.Vector3();
  // Zero-allocation scratch objects for road-hugging neon underglow projection
  private readonly groundSample = createGroundSample();
  private readonly invQuat = new THREE.Quaternion();
  private readonly localNormal = new THREE.Vector3();
  private readonly localRight = new THREE.Vector3();
  private readonly localFwd = new THREE.Vector3();
  private readonly localBasis = new THREE.Matrix4();
  private readonly carUp = new THREE.Vector3();
  private readonly wheelMaterials: {
    rubber: THREE.MeshStandardMaterial;
    alloy: THREE.MeshStandardMaterial;
    steel: THREE.MeshStandardMaterial;
    caliper: THREE.MeshStandardMaterial;
  };

  constructor(private readonly car: Vehicle) {
    const { spec } = car;
    const glowTex = createGlowTexture();

    // Stealth Cyber Bodywork: deep metallic obsidian-navy/gunmetal with cyan/magenta Night City reflections
    const paint = enhanceCarPaint(new THREE.MeshPhysicalMaterial({
      color: 0x111828,
      metalness: 0.62,
      roughness: 0.2,
      clearcoat: 1,
      clearcoatRoughness: 0.025,
      side: THREE.DoubleSide,
    }));
    // Dark cyan-iridescent armored cockpit glass
    this.windows = [[0, 0.75], [0, -1.05], [0.7, 0.1], [-0.7, 0.1]].map(([x, z]) => ({
      material: enhanceCarGlass(new THREE.MeshPhysicalMaterial({ color: 0x091620, metalness: 0.25, roughness: 0.04, clearcoat: 1 })),
      at: new THREE.Vector3(x, 1.03 - spec.cgHeight, z),
    }));
    const black = new THREE.MeshStandardMaterial({ color: 0x090b11, roughness: 0.72 });
    const liner = new THREE.MeshStandardMaterial({ color: 0x05070c, roughness: 0.95, side: THREE.DoubleSide });
    const chrome = new THREE.MeshStandardMaterial({ color: 0x90a6bc, metalness: 1, roughness: 0.22 });
    // Sleek emissive electric-cyan body/diffuser accent trim (1 shared draw call)
    const cyberCyan = new THREE.MeshStandardMaterial({
      color: 0x042834,
      emissive: 0x00f0ff,
      emissiveIntensity: 2.75,
      roughness: 0.18,
      metalness: 0.3,
    });
    const cyberYellow = new THREE.MeshStandardMaterial({
      color: 0x332d00,
      emissive: 0xfcee0a,
      emissiveIntensity: 1.7,
      roughness: 0.22,
    });
    const cyberMagenta = new THREE.MeshStandardMaterial({
      color: 0x320416,
      emissive: 0xff2a6d,
      emissiveIntensity: 1.9,
      roughness: 0.22,
    });
    // Full-width neon crimson-magenta (#ff1754) LED tail-light bar materials [right, left]
    this.brakeLights = [0, 1].map(() => new THREE.MeshStandardMaterial({
      color: 0x4d0418,
      emissive: 0xff1754,
      emissiveIntensity: 1.9,
      roughness: 0.15,
      metalness: 0.2,
    }));
    this.reverseLights = new THREE.MeshStandardMaterial({
      color: 0xb8d4e0,
      emissive: 0xd8f8ff,
      emissiveIntensity: 0,
      roughness: 0.25,
    });
    // Blazing white-cyan laser headlight optics [right, left]
    this.headlights = [0, 1].map(() => new THREE.MeshStandardMaterial({
      color: 0xe6fbff,
      emissive: 0xa0f6ff,
      emissiveIntensity: 3.4,
      roughness: 0.08,
    }));

    // Everything below is modelled with y = 0 on the road.
    const shell = new THREE.Group();
    shell.position.y = -spec.cgHeight;
    this.body.add(shell);
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      shell.add(m);
      return m;
    };

    // Outline of the Alpine A110-2077: 4.18 m long, 1.798 m wide, 1.252 m high
    const front = 2.235;
    const back = -1.945;
    // --- Lower body: centreline height, fender crest height, half width, lower edge
    const deck = curve([[back, 0.845], [-1.86, 0.872], [-1.7, 0.888], [-1.45, 0.915], [-1.2, 0.94], [-0.9, 0.95], [0.6, 0.95], [1, 0.945], [1.2, 0.918], [1.5, 0.872], [1.8, 0.8], [2, 0.735], [2.15, 0.665], [front, 0.6]]);
    const crest = curve([[back, 0.79], [-1.8, 0.835], [-1.5, 0.878], [-1.1, 0.9], [-0.6, 0.87], [0, 0.845], [0.9, 0.835], [1.3, 0.815], [1.6, 0.78], [1.9, 0.7], [2.1, 0.62], [front, 0.545]]);
    const plan = curve([[back, 0.735], [-1.75, 0.82], [-1.5, 0.872], [-1.25, 0.896], [-1, 0.899], [-0.5, 0.876], [0.2, 0.866], [0.8, 0.872], [1.2, 0.892], [1.45, 0.893], [1.75, 0.872], [2, 0.83], [front, 0.77]]);
    const sill = curve([[back, 0.25], [-1.7, 0.18], [-1.3, 0.15], [1.7, 0.14], [2.1, 0.14], [front, 0.15]]);
    const dish = curve([[-0.75, 0], [-0.2, 0.03], [0.5, 0.03], [1.05, 0]]);
    const arches = [spec.front, spec.rear].map((a) => ({ z: a.z, axle: a.tire.radius, r: a.tire.radius + 0.042 }));
    const arch = (z: number) => {
      let y = 0;
      for (const a of arches) if (Math.abs(z - a.z) < a.r) y = Math.max(y, a.axle + Math.sqrt(a.r ** 2 - (z - a.z) ** 2));
      return y;
    };
    // The last few centimetres round over into the front and rear faces
    const rounding = (z: number) => {
      const t = Math.max(0, 1 - Math.min(front - z, z - back) / 0.05);
      return 0.05 * (1 - Math.sqrt(1 - t * t));
    };
    let zs = [...range(back, front, 140), ...[0.004, 0.012, 0.024, 0.038].flatMap((d) => [back + d, front - d])];
    const edges = arches.flatMap((a) => [a.z - a.r, a.z + a.r]);
    for (const a of arches) {
      for (let i = 0; i <= 28; i++) zs.push(a.z - Math.cos((i / 28) * Math.PI) * a.r);
      zs.push(a.z - a.r - 0.006, a.z + a.r + 0.006);
    }
    zs.sort((a, b) => a - b);
    // Near-coincident rings make slivers with noisy normals
    zs = zs.filter((z) => edges.some((e) => Math.abs(z - e) < 1e-9 || Math.abs(Math.abs(z - e) - 0.006) < 1e-9) || !edges.some((e) => Math.abs(z - e) < 0.012));
    zs = zs.filter((z, i) => i === 0 || z - zs[i - 1] > (z > front - 0.06 || z < back + 0.06 ? 0.002 : 0.0055));
    const lower = (z: number, cut = true): Point[] => {
      const r = rounding(z);
      const w = plan(z) - r;
      const top = deck(z) - r;
      const c = crest(z) - r;
      const rise = top - c;
      const bottom = Math.max(sill(z) + r, cut ? arch(z) : 0);
      const at = (t: number) => 0.16 + (c - 0.16) * t;
      const hollow = dish(z);
      const raw: Point[] = [
        [w * 0.93, bottom], [w * 0.965, at(0.1)], [w * (0.978 - hollow * 0.7), at(0.24)], [w * (0.985 - hollow), at(0.4)], [w * (0.996 - hollow * 0.4), at(0.54)],
        [w, at(0.66)], [w * 0.994, at(0.77)], [w * 0.977, at(0.87)], [w * 0.95, at(0.95)], [w * 0.91, c],
        [w * 0.84, c + rise * 0.3], [w * 0.74, c + rise * 0.5], [w * 0.6, c + rise * 0.7], [w * 0.42, c + rise * 0.87], [w * 0.24, c + rise * 0.955], [w * 0.13, c + rise * 0.99], [0, top],
      ];
      // The tail tucks in below the bumper line
      const tuck = smoothstep(-1.55, back, z);
      const side = raw.slice(0, 10).map(([x, y]): Point => [y, x * (1 - 0.1 * tuck * smoothstep(0.5, 0.2, y))]);
      // Over a wheel the same panel shape is spread between arch and crest, so it stays smooth
      side[0][0] = Math.min(sill(z) + r, at(0.05));
      const shape = curve(side);
      const low = side[0][0];
      return raw.map(([x, y], i) => {
        if (i > 9) return [x, y];
        const up = bottom + ((side[i][0] - low) * (c - bottom)) / (c - low);
        return [shape(up), up];
      });
    };
    const bend = (t: number) => Math.max(0, t) ** 1.2;
    const bow = (x: number, z: number) => {
      const k = Math.min(1, Math.abs(x) / 0.9);
      return -0.36 * k ** 2.6 * bend((z - 1.72) / (front - 1.72)) + 0.3 * k ** 2.4 * bend((-1.47 - z) / (-1.47 - back));
    };
    const skin = loft(zs, (z) => lower(z), bow);
    // Light the panels round the arches as if the holes were not there, or the cut edges show as creases
    const whole = loft(zs, (z) => lower(z, false), bow);
    for (const [view, s] of [['left', 1], ['right', -1]] as const) {
      const plain = new Projector([whole], view);
      const { position, normal } = skin.attributes;
      for (let i = 0; i < position.count; i++) {
        const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
        if (x * s < 0.7 || y > crest(z) - 0.02 || !arches.some((a) => Math.abs(z - a.z) < a.r + 0.05)) continue;
        const hit = plain.at(z, y);
        if (hit) normal.setXYZ(i, ...(hit.n.toArray() as [number, number, number]));
      }
    }

    // --- Cabin: screens wrap round, roof runs down into the tail
    const roof = curve([[-1.62, 0.86], [-1.4, 0.94], [-1.2, 1.005], [-1, 1.075], [-0.7, 1.163], [-0.4, 1.223], [0, 1.252], [0.2, 1.243], [0.42, 1.198], [0.75, 1.065], [1.12, 0.9]]);
    const cabin = (z: number): Point[] => {
      const base = 0.8;
      const h = roof(z) - base;
      const x = (y: number) => 0.805 - 0.62 * Math.max(0, y - 0.84);
      const side = (t: number, inset = 0): Point => [x(base + h * t) - inset, base + h * t];
      return [side(0), side(0.25), side(0.5), side(0.68), side(0.78, 0.008), side(0.86, 0.028), side(0.92, 0.065), side(0.96, 0.13), [0.33, base + h * 0.985], [0.16, base + h * 0.997], [0, base + h]];
    };
    const glasshouse = loft(range(-1.62, 1.12, 110), cabin, (x, z) => {
      const k = Math.min(1, Math.abs(x) / 0.8);
      return -0.3 * k * k * smoothstep(0.15, 1.12, z) + 0.26 * k * k * smoothstep(-0.4, -1.62, z);
    });
    for (const geo of [skin, glasshouse]) add(geo, paint).userData.panel = 'skin';

    // --- Details laid onto the skins
    const views = new Map<View, Projector>();
    const on = (view: View) => {
      if (!views.has(view)) views.set(view, new Projector([skin, glasshouse], view));
      return views.get(view)!;
    };
    const cabinSide = new Map((['top', 'left', 'right'] as const).map((v) => [v as View, new Projector([glasshouse], v)]));
    const gap = new THREE.MeshStandardMaterial({ color: 0x040812, roughness: 0.8 });
    const gloss = new THREE.MeshPhysicalMaterial({ color: 0x070a12, metalness: 0.22, roughness: 0.1, clearcoat: 1 });
    const alpineFrontTex = badge('ALPINE', '#d6f5ff', 34);
    const alpineRearTex = badge('ALPINE', '#cff8ff', 34);
    const frontPlateTex = cyberPlate('A110·77', 'NEO-RIO // A110', false);
    const rearPlateTex = cyberPlate('2077', 'ALPINE // NIGHT-CITY', true);
    const alpineFrontBadge = new THREE.MeshStandardMaterial({
      map: alpineFrontTex,
      emissive: 0x8ef2ff,
      emissiveMap: alpineFrontTex,
      emissiveIntensity: 0.65,
      transparent: true,
      metalness: 0.45,
      roughness: 0.28,
    });
    const alpineRearBadge = new THREE.MeshStandardMaterial({
      map: alpineRearTex,
      emissive: 0xaaf6ff,
      emissiveMap: alpineRearTex,
      emissiveIntensity: 1.4,
      transparent: true,
      metalness: 0.35,
      roughness: 0.22,
    });
    const frontPlateMat = new THREE.MeshStandardMaterial({
      map: frontPlateTex,
      emissive: 0xffffff,
      emissiveMap: frontPlateTex,
      emissiveIntensity: 0.6,
      roughness: 0.28,
      metalness: 0.2,
    });
    const rearPlateMat = new THREE.MeshStandardMaterial({
      map: rearPlateTex,
      emissive: 0xffffff,
      emissiveMap: rearPlateTex,
      emissiveIntensity: 1.45,
      roughness: 0.22,
      metalness: 0.2,
    });
    const mirrorX = (pts: Point[], s: number) => pts.map(([a, b]): Point => [a * s, b]);
    const flat = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const m = add(geo, mat);
      m.castShadow = false;
      const at = geo.boundingBox ?? (geo.computeBoundingBox(), geo.boundingBox!);
      const { x, y, z } = at.getCenter(new THREE.Vector3());
      m.userData.panel = panelAt(x, y, z);
    };

    const [screen, rearGlass, sideGlass] = this.windows.map((w) => w.material);
    flat(cabinSide.get('top')!.patch([[0, 1.115], [0.4, 1.06], [0.66, 0.92], [0.735, 0.815], [0.68, 0.66], [0.575, 0.42], [0.5, 0.365], [0.25, 0.42], [0, 0.435], [-0.25, 0.42], [-0.5, 0.365], [-0.575, 0.42], [-0.68, 0.66], [-0.735, 0.815], [-0.66, 0.92], [-0.4, 1.06]], 0.004, { rings: 9, steps: 80 }), screen);
    flat(cabinSide.get('top')!.patch([[0, -0.7], [0.36, -0.69], [0.52, -0.71], [0.6, -0.86], [0.655, -1.03], [0.6, -1.13], [0.4, -1.24], [0, -1.29], [-0.4, -1.24], [-0.6, -1.13], [-0.655, -1.03], [-0.6, -0.86], [-0.52, -0.71], [-0.36, -0.69]], 0.004, { rings: 9, steps: 80 }), rearGlass);
    // Slats over the mid-engine deck + subtle electric-cyan cyber cooling vent accents
    for (const z of [-1.33, -1.385, -1.44]) {
      flat(on('top').ribbon([[0.47, z + 0.09], [0.3, z + 0.03], [0, z], [-0.3, z + 0.03], [-0.47, z + 0.09]], 0.03, 0.007, true), gloss);
    }
    flat(on('top').ribbon([[0.32, -1.36], [0, -1.39], [-0.32, -1.36]], 0.006, 0.009, true), cyberCyan);
    // Bonnet: shut line
    flat(on('top').ribbon([[0.72, 1.12], [0.66, 1.4], [0.52, 1.72], [0.3, 1.9], [0, 1.95], [-0.3, 1.9], [-0.52, 1.72], [-0.66, 1.4], [-0.72, 1.12]], 0.005, 0.0015, true), gap);

    // --- Nose: dark aero intake, cyber splitter cyan accent blade, illuminated front badges
    flat(on('front').patch([[0, 0.335], [0.35, 0.345], [0.585, 0.375], [0.66, 0.315], [0.7, 0.255], [0.62, 0.215], [0.35, 0.185], [0, 0.18], [-0.35, 0.185], [-0.62, 0.215], [-0.7, 0.255], [-0.66, 0.315], [-0.585, 0.375], [-0.35, 0.345]], 0.004, { steps: 80 }), black);
    for (const y of [0.295, 0.255, 0.218]) {
      flat(on('front').ribbon([[-0.66 + (0.295 - y) * 0.2, y + 0.022], [-0.35, y], [0, y - 0.006], [0.35, y], [0.66 - (0.295 - y) * 0.2, y + 0.022]], 0.007, 0.012, true), gloss);
    }
    flat(on('front').ribbon([[-0.61, 0.208], [-0.35, 0.186], [0, 0.181], [0.35, 0.186], [0.61, 0.208]], 0.01, 0.014, true), cyberCyan);
    flat(on('front').label(0, 0.425, 0.5, 0.075), alpineFrontBadge);
    flat(on('front').label(0, 0.262, 0.44, 0.095, 0.018), frontPlateMat);

    // --- Tail: full-width gloss cyber light-bar visor, diffuser cyan trim, glowing ALPINE / 2077 plate
    flat(on('rear').patch([[-0.6, 0.4], [-0.45, 0.415], [0.45, 0.415], [0.6, 0.4], [0.57, 0.31], [0.46, 0.262], [-0.46, 0.262], [-0.57, 0.31]], 0.004, { round: false }), black);
    flat(on('rear').ribbon([[-0.56, 0.278], [-0.42, 0.266], [0.42, 0.266], [0.56, 0.278]], 0.011, 0.0075, false), cyberCyan);
    flat(on('rear').patch([[-0.28, 0.455], [0.28, 0.455], [0.28, 0.595], [-0.28, 0.595]], 0.003, { round: false }), gloss);
    flat(on('rear').label(0, 0.525, 0.52, 0.115, 0.0085), rearPlateMat);
    // Full-width dark glass visor housing spanning the entire rear deck
    flat(on('rear').patch([
      [-0.73, 0.625], [-0.675, 0.602], [-0.42, 0.65], [0, 0.658], [0.42, 0.65], [0.675, 0.602], [0.73, 0.625],
      [0.734, 0.732], [0.678, 0.758], [0.44, 0.726], [0, 0.722], [-0.44, 0.726], [-0.678, 0.758], [-0.734, 0.732],
    ], 0.004, { round: true, steps: 72 }), gloss);
    flat(on('rear').label(0, 0.772, 0.48, 0.068, 0.006), alpineRearBadge);
    add(new THREE.CylinderGeometry(0.056, 0.056, 0.14, 28, 1, true).rotateX(Math.PI / 2), chrome, 0, 0.335, back + 0.005);
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.02, 28).rotateX(Math.PI / 2), black, 0, 0.335, back + 0.0);
    for (const x of [-0.42, -0.28, 0.28, 0.42]) {
      add(new THREE.BoxGeometry(0.012, 0.08, 0.16), gloss, x, 0.3, back + 0.085).userData.panel = PANEL['rear bumper'];
      const finGlow = add(new THREE.BoxGeometry(0.014, 0.01, 0.155), cyberCyan, x, 0.262, back + 0.082);
      finGlow.castShadow = false;
      finGlow.userData.panel = PANEL['rear bumper'];
    }

    // Track exact surface points for laser flares & tail-bar glow halos
    const mainHeadlightAnchors: (THREE.Vector3 | undefined)[] = [undefined, undefined];
    const innerHeadlightAnchors: (THREE.Vector3 | undefined)[] = [undefined, undefined];
    const tailGlowAnchors: (THREE.Vector3 | undefined)[] = [undefined, undefined];

    for (const s of [-1, 1]) {
      const idx = s > 0 ? 1 : 0;
      const lamp = this.headlights[idx];
      const stop = this.brakeLights[idx];
      const flank = on(s > 0 ? 'left' : 'right');

      // Main laser lamps under a dark cyber cover, round driving lamps + razor DRL brow
      flat(on('front').patch(mirrorX([[0.735, 0.75], [0.772, 0.68], [0.75, 0.59], [0.675, 0.545], [0.575, 0.54], [0.52, 0.575], [0.55, 0.655], [0.635, 0.73]], s)), gloss);
      flat(on('front').ribbon(mirrorX([[0.735, 0.732], [0.65, 0.712], [0.545, 0.648]], s), 0.01, 0.009, true), lamp);
      for (const [x, y, r] of [[0.65, 0.628, 0.058], [0.4, 0.51, 0.074]]) {
        if (r > 0.07) flat(on('front').ring(s * x, y, r + 0.007, 0, 0.005), gloss);
        for (const half of [0, Math.PI]) flat(on('front').ring(s * x, y, r, r * 0.78, 0.0085, half + 0.1, half + Math.PI - 0.1), lamp);
        flat(on('front').ring(s * x, y, r * 0.54, 0, 0.0085), lamp);
      }
      mainHeadlightAnchors[idx] = on('front').at(s * 0.65, 0.628)?.p;
      innerHeadlightAnchors[idx] = on('front').at(s * 0.4, 0.51)?.p;

      // Air curtain at the corner of the bumper + electric-cyan aero fang
      flat(on('front').patch(mirrorX([[0.785, 0.535], [0.72, 0.41], [0.755, 0.33]], s), 0.004, { round: false }), black);
      flat(on('front').ribbon(mirrorX([[0.772, 0.512], [0.732, 0.412], [0.752, 0.345]], s), 0.008, 0.0065), cyberCyan);

      // Iconic full-width Cyberpunk LED tail-light blade (seamless at x=0, left/right crash-independent)
      flat(on('rear').ribbon(mirrorX([[0, 0.688], [0.24, 0.688], [0.52, 0.692], [0.714, 0.724]], s), 0.02, 0.009, true), stop);
      // Lower layered Quadra/A110 wing-fang optics
      flat(on('rear').ribbon(mirrorX([[0.42, 0.664], [0.58, 0.678], [0.715, 0.634]], s), 0.012, 0.0088, true), stop);
      flat(on('rear').ribbon(mirrorX([[0, 0.668], [0.36, 0.666]], s), 0.006, 0.0085), stop);
      flat(on('rear').patch(mirrorX([[0.42, 0.435], [0.55, 0.435], [0.54, 0.457], [0.43, 0.457]], s), 0.005, { round: false, rings: 2 }), this.reverseLights);
      tailGlowAnchors[idx] = on('rear').at(s * 0.38, 0.69)?.p;

      // Flank: cyber armored glass, door gap, handle, glowing cyber emblem, rocker neon blade
      flat(cabinSide.get(s > 0 ? 'left' : 'right')!.patch([[0.79, 0.872], [0.3, 0.872], [-0.2, 0.882], [-0.55, 0.9], [-0.63, 0.94], [-0.56, 1.01], [-0.4, 1.068], [-0.1, 1.108], [0.15, 1.108], [0.35, 1.068], [0.58, 0.975]], 0.004, { rings: 8, steps: 80 }), sideGlass);
      flat(flank.ribbon([[0.86, 0.83], [0.89, 0.6], [0.87, 0.23], [0.3, 0.2], [-0.24, 0.23], [-0.42, 0.5], [-0.42, 0.88]], 0.005, 0.0015, true), gap);
      flat(flank.patch([[-0.13, 0.675], [-0.33, 0.68], [-0.33, 0.71], [-0.13, 0.705]], 0.012, { rings: 2 }), paint);
      flat(flank.ribbon([[-0.12, 0.665], [-0.34, 0.67]], 0.006, 0.006), gap);
      const badgeMats = [cyberCyan, cyberYellow, cyberMagenta];
      for (let i = 0; i < 3; i++) {
        const z = -0.7 - i * 0.03;
        flat(flank.patch([[z, 0.925], [z - 0.03, 0.927], [z - 0.03, 0.943], [z, 0.941]], 0.0045, { round: false, rings: 1, steps: 12 }), badgeMats[i]);
      }
      flat(flank.ribbon([[0.9, 0.205], [0, 0.2], [-0.62, 0.205]], 0.05, 0.004), black);
      // Sleek electric-cyan rocker accent line hugging the side sill (clearly visible on 3/4 flanks)
      flat(flank.ribbon([[0.92, 0.264], [0.18, 0.258], [-0.62, 0.264]], 0.015, 0.007), cyberCyan);

      // Mirrors
      const mirror = add(new THREE.SphereGeometry(1, 24, 16), paint, s * 0.905, 0.94, 0.6);
      mirror.scale.set(0.088, 0.058, 0.075);
      mirror.rotation.y = -s * 0.2;
      const glass = add(new THREE.CircleGeometry(1, 24).rotateY(Math.PI), gloss, s * 0.905, 0.94, 0.532);
      glass.scale.set(0.07, 0.045, 1);
      const arm = add(new THREE.BoxGeometry(0.13, 0.022, 0.05), gloss, s * 0.83, 0.888, 0.62);
      arm.rotation.z = s * 0.35;
      for (const m of [mirror, glass, arm]) m.userData.panel = PANEL[s > 0 ? 'left mirror' : 'right mirror'];

      // Dark liners inside the wheel arches
      for (const a of arches) {
        add(new THREE.CylinderGeometry(a.r + 0.003, a.r + 0.003, 0.36, 40, 1, true, 0, Math.PI).rotateZ(Math.PI / 2), liner, s * 0.688, a.axle, a.z);
      }
    }

    // --- Underbody
    for (const a of arches) add(new THREE.BoxGeometry(1.02, 0.46, 0.76, 6, 1, 6), black, 0, 0.47, a.z);
    add(new THREE.BoxGeometry(1.06, 0.4, 3.5, 6, 1, 24), black, 0, 0.38, 0.12);
    add(new THREE.BoxGeometry(1.6, 0.4, 1.56, 6, 1, 14), black, 0, 0.37, 0.15);

    // --- What shows once panels are gone: bumper beams, radiator, luggage tub, engine, door frames
    const metal = new THREE.MeshStandardMaterial({ color: 0x6f7b8a, metalness: 0.85, roughness: 0.42 });
    const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) => add(new THREE.BoxGeometry(w, h, d, 6, 2, 2), mat, x, y, z);
    box(1.1, 0.1, 0.05, metal, 0, 0.4, 2.06);
    box(0.8, 0.26, 0.05, black, 0, 0.33, 1.98);
    box(1.1, 0.1, 0.05, metal, 0, 0.42, -1.8);
    box(0.62, 0.12, 0.34, metal, 0, 0.75, -1.5);
    for (const s of [-1, 1]) {
      box(0.09, 0.1, 0.62, metal, s * 0.42, 0.4, 1.76);
      box(0.09, 0.1, 0.5, metal, s * 0.42, 0.42, -1.6);
      box(0.03, 0.07, 1.2, metal, s * 0.79, 0.45, 0.22);
    }

    this.deformer = new Deformer(car.bodywork, spec.cgHeight);
    for (const part of merged(shell.children as THREE.Mesh[])) {
      part.matrixAutoUpdate = false;
      part.updateMatrix();
      shell.add(part);
      this.deformer.bind(part, part.userData.owners);
    }

    // --- Non-deforming Cyberpunk light optics attached to shell (AFTER merged() + deformer.bind())
    // 1. Additive laser headlight lens-flare quads (FrontSide facing forward -> zero bleed in chase/bonnet cams)
    const flareMat = new THREE.MeshBasicMaterial({
      map: glowTex,
      color: 0xa2f6ff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      side: THREE.FrontSide,
      toneMapped: false,
      fog: false,
    });
    const beamLength = 14.0;
    const beamGeo = createHeadlightBeamGeometry(beamLength, 0.075, 1.42);
    const beamMat = createHeadlightBeamMaterial(beamLength);
    this.headlightFlares = [];
    this.headlightBeams = [];
    this.brakeGlows = [];
    this.brakeGlowMats = [];

    for (const s of [-1, 1]) {
      const idx = s > 0 ? 1 : 0;
      const mainPt = mainHeadlightAnchors[idx] ?? new THREE.Vector3(s * 0.65, 0.628, 2.02);
      const innerPt = innerHeadlightAnchors[idx] ?? new THREE.Vector3(s * 0.4, 0.51, 2.12);

      // Combine main front anamorphic flare + angled side flare + inner driving flare into 1 mesh per side
      const qMain = new THREE.PlaneGeometry(0.64, 0.34);
      qMain.rotateY(s * 0.28);
      qMain.translate(mainPt.x + s * 0.025, mainPt.y, mainPt.z + 0.065);

      const qSide = new THREE.PlaneGeometry(0.38, 0.24);
      qSide.rotateY(s * 0.68);
      qSide.translate(mainPt.x + s * 0.025, mainPt.y, mainPt.z + 0.03);

      const qInner = new THREE.PlaneGeometry(0.48, 0.28);
      qInner.rotateY(s * 0.16);
      qInner.translate(innerPt.x, innerPt.y, innerPt.z + 0.055);

      const flareMesh = new THREE.Mesh(mergeGeometries([qMain, qSide, qInner]), flareMat);
      flareMesh.castShadow = false;
      flareMesh.receiveShadow = false;
      flareMesh.matrixAutoUpdate = false;
      flareMesh.updateMatrix();
      shell.add(flareMesh);
      this.headlightFlares[idx] = flareMesh;

      // Subtle forward volumetric headlight beam cone (soft vertical taper clears road plane cleanly)
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.set(mainPt.x * 0.94, mainPt.y - 0.01, mainPt.z + 0.04);
      beam.rotation.set(0.016, s * 0.02, 0);
      beam.castShadow = false;
      beam.receiveShadow = false;
      beam.matrixAutoUpdate = false;
      beam.updateMatrix();
      shell.add(beam);
      this.headlightBeams[idx] = beam;

      // Rear additive crimson tail-bar / brake glow halo (FrontSide facing -Z)
      const tailPt = tailGlowAnchors[idx] ?? new THREE.Vector3(s * 0.38, 0.69, back - 0.01);
      const tailGlowMat = new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0xff1754,
        blending: THREE.AdditiveBlending,
        transparent: true,
        opacity: 0.44,
        depthWrite: false,
        side: THREE.FrontSide,
        toneMapped: false,
        fog: false,
      });
      const tailGlowGeo = new THREE.PlaneGeometry(1.26, 0.36);
      tailGlowGeo.rotateY(Math.PI - s * 0.12);
      tailGlowGeo.translate(tailPt.x, tailPt.y, tailPt.z - 0.036);
      const tailGlow = new THREE.Mesh(tailGlowGeo, tailGlowMat);
      tailGlow.castShadow = false;
      tailGlow.receiveShadow = false;
      tailGlow.matrixAutoUpdate = false;
      tailGlow.updateMatrix();
      shell.add(tailGlow);
      this.brakeGlows[idx] = tailGlow;
      this.brakeGlowMats[idx] = tailGlowMat;
    }

    // 2. Single dynamic non-shadow SpotLight mounted on nose (target parented to shell -> 0 per-frame allocs!)
    this.headlightSpot = new THREE.SpotLight(0xd2f6ff, HEADLIGHT_SPOT_FULL, 58, 0.68, 0.9, 1.65);
    this.headlightSpot.castShadow = false;
    this.headlightSpot.position.set(0, 0.68, 2.2);
    this.headlightSpot.target.position.set(0, -0.08, 21.0);
    shell.add(this.headlightSpot, this.headlightSpot.target);
    this.headlightSpot.matrixAutoUpdate = false;
    this.headlightSpot.updateMatrix();
    this.headlightSpot.target.matrixAutoUpdate = false;
    this.headlightSpot.target.updateMatrix();

    // 3. Brake-only non-shadow rear crimson PointLight (always visible=true so 0 mid-drive shader recompiles; intensity=0 when off)
    this.brakePointLight = new THREE.PointLight(0xff1448, 0, 6.5, 1.75);
    this.brakePointLight.castShadow = false;
    this.brakePointLight.position.set(0, 0.56, back - 0.18);
    shell.add(this.brakePointLight);
    this.brakePointLight.matrixAutoUpdate = false;
    this.brakePointLight.updateMatrix();

    shell.matrixAutoUpdate = false;
    shell.updateMatrix();
    this.body.matrixAutoUpdate = false;
    this.body.updateMatrix();
    this.root.add(this.body);

    // 4. Neon Cyan Underglow ground-projection plane (follows exact road plane beneath car without clipping)
    this.underglowMat = new THREE.MeshBasicMaterial({
      map: glowTex,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: UNDERGLOW_BASE_OPACITY,
      depthWrite: false,
      toneMapped: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -16,
    });
    this.underglow = new THREE.Mesh(createUnderglowGeometry(4.6, 6.9), this.underglowMat);
    this.underglow.position.set(0, -spec.cgHeight + 0.025, UNDERGLOW_Z_CENTER);
    this.underglow.castShadow = false;
    this.underglow.receiveShadow = false;
    this.underglow.frustumCulled = false;
    this.underglow.renderOrder = 1;
    this.root.add(this.underglow);

    // --- Wheels hang off the body but follow their own suspension travel
    const cyberAlloyTex = createCyberAlloyTextures();
    this.wheelMaterials = {
      rubber: new THREE.MeshStandardMaterial({ color: 0x12141a, roughness: 0.9, side: THREE.DoubleSide }),
      alloy: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: cyberAlloyTex.map,
        emissive: 0xffffff,
        emissiveMap: cyberAlloyTex.emissiveMap,
        emissiveIntensity: 2.1,
        metalness: 0.72,
        roughness: 0.34,
        side: THREE.DoubleSide,
      }),
      steel: new THREE.MeshStandardMaterial({ color: 0x6f7784, metalness: 0.9, roughness: 0.36 }),
      caliper: new THREE.MeshStandardMaterial({
        color: 0xf2cf0a,
        emissive: 0x4a3d00,
        emissiveIntensity: 0.55,
        metalness: 0.35,
        roughness: 0.32,
      }),
    };
    for (const w of car.wheels) {
      const hub = new THREE.Group();
      const spin = new THREE.Group();
      hub.add(spin);
      const rubber = this.buildWheel(spin, hub, w.axle.tire, w.side, 0.148);
      for (const part of [hub, spin]) {
        const meshes = merged(part.children.filter((c) => c !== spin) as THREE.Mesh[]);
        for (const m of meshes) {
          m.matrixAutoUpdate = false;
          m.updateMatrix();
        }
        part.add(...meshes);
      }
      this.body.add(hub);
      const tyre = spin.children.find((c) => (c as THREE.Mesh).material === rubber) as THREE.Mesh;
      this.wheels.push({ hub, spin, tyre, whole: tyre.geometry });
    }
  }

  private buildWheel(spin: THREE.Group, hub: THREE.Group, { radius: r, rimRadius: rim, width }: TireSpec, side: number, discR: number) {
    const { rubber, alloy, steel, caliper: caliperMat } = this.wheelMaterials;
    const h = width / 2;
    // Lathe runs around Y; rotate so the axle is X.
    const lathe = (pts: Point[]) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 56).rotateZ(-Math.PI / 2);
    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D) => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    mesh(lathe([[rim, -h * 0.9], [r * 0.86, -h * 1.03], [r * 0.96, -h * 0.95], [r, -h * 0.76], [r, h * 0.76], [r * 0.96, h * 0.95], [r * 0.86, h * 1.03], [rim, h * 0.9]]), rubber, spin);
    // Matte carbon rim barrel (UV locked in left half of atlas -> 0 glow)
    mesh(setConstantUV(lathe([[rim, -h * 0.9], [rim * 0.93, -h * 0.7], [rim * 0.93, h * 0.7], [rim, h * 0.92]]), 0.2, 0.5), alloy, spin);

    // Glowing electric-cyan outer cyber rim ring (UV in right half of alloy atlas -> 0 extra draw calls!)
    const lipOut = side * h * 0.935;
    const lipIn = side * h * 0.885;
    const cyberRimRing = lathe([
      [rim * 0.92, lipIn],
      [rim * 0.92, lipOut],
      [rim * 0.985, lipOut],
      [rim * 0.985, lipIn],
    ]);
    const ringUv = cyberRimRing.attributes.uv;
    for (let i = 0; i < ringUv.count; i++) {
      ringUv.setXY(i, 0.58 + 0.38 * ringUv.getX(i), 0.5);
    }
    mesh(cyberRimRing, alloy, spin);

    // Five split matte-carbon spokes, close together at the hub and apart at the rim
    for (let i = 0; i < 5; i++) {
      for (const o of [-1, 1]) {
        const mid = (i / 5) * Math.PI * 2;
        const at = (radius: number, angle: number) => new THREE.Vector3(0, Math.cos(angle) * radius, Math.sin(angle) * radius);
        const from = at(0.04, mid + o * 0.3);
        const to = at(rim * 0.955, mid + o * 0.2);
        const spoke = mesh(setConstantUV(new THREE.BoxGeometry(0.026, from.distanceTo(to), 0.027), 0.2, 0.5), alloy, spin);
        spoke.position.copy(from).add(to).multiplyScalar(0.5);
        spoke.position.x = side * h * 0.72;
        spoke.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
      }
    }
    const cap = mesh(setConstantUV(new THREE.CylinderGeometry(0.052, 0.06, 0.04, 20).rotateZ(-side * Math.PI / 2), 0.2, 0.5), alloy, spin);
    cap.position.x = side * h * 0.76;
    mesh(new THREE.CylinderGeometry(discR, discR, 0.026, 40).rotateZ(Math.PI / 2), steel, spin);
    const caliper = mesh(new THREE.BoxGeometry(0.07, 0.15, 0.08), caliperMat, hub);
    caliper.position.set(side * 0.01, 0.02, -discR * 0.86);
    return rubber;
  }

  /** Zero-allocation per-frame vehicle visual update. */
  update(brake: number, _dt = 0) {
    const { car, wheels } = this;
    this.root.position.copy(car.position);
    this.root.quaternion.copy(car.orientation);
    const carWheels = car.wheels;
    const dmgWheels = car.damage.wheels;
    for (let i = 0; i < carWheels.length; i++) {
      const w = carWheels[i];
      const wheel = wheels[i];
      const { hub, spin, tyre } = wheel;
      const dw = dmgWheels[i];
      const nextGeo = dw.punctured ? (wheel.torn ??= tattered(wheel.whole, w.axle.tire.rimRadius)) : wheel.whole;
      if (tyre.geometry !== nextGeo) tyre.geometry = nextGeo;
      if (dw.punctured) {
        const all = tyre.geometry.index!.count;
        tyre.geometry.setDrawRange(0, Math.ceil(dw.carcass * 14) * (all / 14));
      }
      car.hubPosition(w, hub.position);
      hub.rotation.set(0, w.steerAngle, -w.side * w.camber, 'YXZ');
      if (!dw.lost) spin.rotation.set(w.spinAngle, 0, 0);
    }
    if (this.deformer.update()) this.breakParts();
    this.showLoose();

    // Tail-light LED blade + additive halos + brake-only crimson road wash PointLight
    const brakeAmt = smoothstep(0, 0.1, brake);
    const brakeIntensity = 1.9 + 3.8 * brakeAmt;
    const glowOpacity = 0.44 + 0.56 * brakeAmt;
    const glowG = 0.09 + 0.14 * brakeAmt;
    const glowB = 0.33 - 0.07 * brakeAmt;
    let intactBrakes = 0;
    for (let i = 0; i < 2; i++) {
      if (this.brakeBroken[i]) {
        this.brakeLights[i].emissiveIntensity = 0;
      } else {
        intactBrakes++;
        this.brakeLights[i].emissiveIntensity = brakeIntensity;
        this.brakeGlowMats[i].opacity = glowOpacity;
        this.brakeGlowMats[i].color.setRGB(1, glowG, glowB);
      }
    }
    this.brakePointLight.intensity = intactBrakes > 0 ? 11.5 * brakeAmt * (intactBrakes * 0.5) : 0;
    this.reverseLights.emissiveIntensity = car.drivetrain.gear < 0 ? 2.4 : 0;

    // Road-hugging neon cyan underglow projection (zero allocations, zero road clipping on hills/bumps)
    this.updateUnderglow();
  }

  private updateUnderglow() {
    const { car } = this;
    const g = car.ground.sample(car.position.x, car.position.z, this.groundSample);
    const clearance = (car.position.y - g.height) * g.normal.y;
    this.carUp.set(0, 1, 0).applyQuaternion(car.orientation);
    const upright = smoothstep(0.15, 0.55, this.carUp.dot(g.normal));
    const airFade = clamp(1 - Math.max(0, clearance - car.spec.cgHeight - 0.08) / 1.15, 0, 1);
    const fade = upright * airFade;
    this.underglow.visible = fade > 0.01;
    if (!this.underglow.visible) return;

    this.underglowMat.opacity = UNDERGLOW_BASE_OPACITY * fade;
    this.invQuat.copy(car.orientation).invert();
    this.localNormal.copy(g.normal).applyQuaternion(this.invQuat).normalize();
    // Orthonormal local frame aligned to road normal + car forward Z
    this.localFwd.set(0, 0, 1);
    this.localRight.crossVectors(this.localNormal, this.localFwd);
    if (this.localRight.lengthSq() < 1e-6) this.localRight.set(1, 0, 0);
    else this.localRight.normalize();
    this.localFwd.crossVectors(this.localRight, this.localNormal).normalize();
    this.localBasis.makeBasis(this.localRight, this.localNormal, this.localFwd);
    this.underglow.quaternion.setFromRotationMatrix(this.localBasis);

    const groundDist = Math.max(0.08, clearance) - 0.032;
    this.underglow.position
      .copy(this.localNormal)
      .multiplyScalar(-groundDist)
      .addScaledVector(this.localFwd, UNDERGLOW_Z_CENTER);
  }

  /** Move torn-off parts from the car into the world, and back after a repair. */
  private showLoose() {
    const { loose } = this.car.parts;
    if (loose.length === 0 && this.shown.size === 0) return;
    if (loose.length < this.shown.size) {
      this.shown.forEach((object, part) => {
        if (part.kind === 'wheel') {
          const { hub, spin } = this.wheels[part.index];
          hub.add(spin);
          spin.position.set(0, 0, 0);
        } else {
          for (const piece of object.children) (piece as THREE.Mesh).geometry.dispose();
        }
      });
      this.shown.clear();
      this.loose.clear();
      this.deformer.mend();
    }
    for (let i = 0; i < loose.length; i++) {
      const part = loose[i];
      let object = this.shown.get(part);
      if (!object) {
        if (part.kind === 'wheel') {
          object = this.wheels[part.index].spin;
        } else {
          const { cgHeight } = this.car.spec;
          object = new THREE.Group().add(...this.deformer.cut(part.index, part.centre.clone().setY(part.centre.y + cgHeight)));
        }
        this.loose.add(object);
        this.shown.set(part, object);
      }
      object.position.copy(part.body.position);
      object.quaternion.copy(part.body.rotation);
    }
  }

  private lampBroken(side: number, z: number) {
    this.lampPt.set(side ? 0.6 : -0.6, 0.2, z);
    return this.car.bodywork.offsetNear(this.lampPt, 0.35, this.lampOff).lengthSq() > 0.0081;
  }

  private breakParts() {
    this.brakeBroken[0] = this.lampBroken(0, -1.85);
    this.brakeBroken[1] = this.lampBroken(1, -1.85);
    for (let i = 0; i < 2; i++) this.brakeGlows[i].visible = !this.brakeBroken[i];

    let intactHeadlights = 0;
    for (let i = 0; i < this.headlights.length; i++) {
      const m = this.headlights[i];
      const broken = this.lampBroken(i, 2);
      this.headlightBroken[i] = broken;
      if (!broken) intactHeadlights++;
      m.emissiveIntensity = broken ? 0 : 3.4;
      m.color.setHex(broken ? 0x262c36 : 0xe6fbff);
      this.headlightFlares[i].visible = !broken;
      this.headlightBeams[i].visible = !broken;
    }
    this.headlightSpot.intensity =
      intactHeadlights === 2 ? HEADLIGHT_SPOT_FULL : intactHeadlights === 1 ? HEADLIGHT_SPOT_HALF : 0;

    // The two side windows share a material, so either one breaking marks both.
    const s0 = this.car.bodywork.offsetNear(this.windows[0].at, 0.6, this.lampOff).lengthSq();
    const s1 = this.car.bodywork.offsetNear(this.windows[1].at, 0.6, this.lampOff).lengthSq();
    const s2 = Math.max(
      this.car.bodywork.offsetNear(this.windows[2].at, 0.6, this.lampOff).lengthSq(),
      this.car.bodywork.offsetNear(this.windows[3].at, 0.6, this.lampOff).lengthSq(),
    );
    const threshSq = 0.035 * 0.035;
    for (let i = 0; i < 4; i++) {
      const { material } = this.windows[i];
      const strainSq = i === 0 ? s0 : i === 1 ? s1 : s2;
      const broken = strainSq > threshSq;
      if (material.flatShading === broken) continue;
      material.color.setHex(broken ? 0x5c8496 : 0x091620);
      material.roughness = broken ? 0.65 : 0.04;
      material.clearcoat = broken ? 0 : 1;
      material.flatShading = broken;
      material.needsUpdate = true;
    }
  }
}
