import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createGroundSample } from '../physics/ground';
import { PANELS, type LoosePart } from '../physics/parts';
import type { CarId, TireSpec } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { clamp, smoothstep } from '../physics/util';
import { Cockpit } from './cockpit';
import { Deformer } from './deform';
import { createGlowTexture, enhanceCarGlass, enhanceCarPaint } from './shaders';
import { curve, loft, type Point, Projector, range, type View } from './surface';
import { drawn, lettering } from './texture';

export type CarModelId = CarId;
export type CarAtmosphereMode = 'night' | 'dusk';

export interface CarLivery {
  readonly id: number;
  readonly name: string;
  readonly swatch: string;
  readonly accentSwatch: string;
  readonly paint: number;
  readonly metalness: number;
  readonly roughness: number;
  readonly clearcoatRoughness: number;
  readonly accent: number;
  readonly accentBase: number;
  readonly accentIntensity: number;
  readonly caliper: number;
  readonly caliperEmissive: number;
  readonly rimGlow: number;
}

/** 5 instant zero-cost Cyberpunk 2077 liveries shared across Alpine A110-2077 & Lamborghini Urus-2077. */
export const CAR_LIVERIES: readonly CarLivery[] = [
  {
    id: 0,
    name: 'Night Obsidian',
    swatch: '#111828',
    accentSwatch: '#00f0ff',
    paint: 0x111828,
    metalness: 0.62,
    roughness: 0.2,
    clearcoatRoughness: 0.025,
    accent: 0x00f0ff,
    accentBase: 0x042834,
    accentIntensity: 2.75,
    caliper: 0xf2cf0a,
    caliperEmissive: 0x5c4c00,
    rimGlow: 0x00f0ff,
  },
  {
    id: 1,
    name: 'Cyber Mantis',
    swatch: '#fcee0a',
    accentSwatch: '#00f0ff',
    paint: 0xfcee0a,
    metalness: 0.22,
    roughness: 0.17,
    clearcoatRoughness: 0.02,
    accent: 0x00f0ff,
    accentBase: 0x042834,
    accentIntensity: 2.85,
    caliper: 0xff1c4d,
    caliperEmissive: 0x660820,
    rimGlow: 0xfcee0a,
  },
  {
    id: 2,
    name: 'Arasaka Crimson',
    swatch: '#8c0f28',
    accentSwatch: '#ff1754',
    paint: 0x8c0f28,
    metalness: 0.44,
    roughness: 0.18,
    clearcoatRoughness: 0.022,
    accent: 0xff1754,
    accentBase: 0x330410,
    accentIntensity: 2.8,
    caliper: 0xff2a55,
    caliperEmissive: 0x620a1f,
    rimGlow: 0xff1754,
  },
  {
    id: 3,
    name: 'Kiroshi Chrome',
    swatch: '#7aa8c7',
    accentSwatch: '#00f0ff',
    paint: 0x7aa8c7,
    metalness: 0.85,
    roughness: 0.12,
    clearcoatRoughness: 0.018,
    accent: 0x00f0ff,
    accentBase: 0x062c3a,
    accentIntensity: 2.9,
    caliper: 0x00e5ff,
    caliperEmissive: 0x004c5c,
    rimGlow: 0x40f8ff,
  },
  {
    id: 4,
    name: 'Synthwave Violet',
    swatch: '#2c124d',
    accentSwatch: '#ff2a9d',
    paint: 0x2c124d,
    metalness: 0.5,
    roughness: 0.18,
    clearcoatRoughness: 0.024,
    accent: 0xff2a9d,
    accentBase: 0x320520,
    accentIntensity: 2.75,
    caliper: 0x00f0ff,
    caliperEmissive: 0x004c5c,
    rimGlow: 0xff2a9d,
  },
];

/** Badge on a transparent texture */
const badge = (text: string, color: string, spacing: number, background?: string) =>
  drawn(512, 96, (ctx) => {
    ctx.letterSpacing = `${spacing}px`;
    lettering(ctx, text, '600 66px', color, 256 + spacing / 2, 51, background);
  });

/** Illuminated cyber hexagonal crest emblem for the Lamborghini Urus-2077 prow. */
function urusCrestTexture() {
  return drawn(128, 128, (ctx) => {
    ctx.clearRect(0, 0, 128, 128);
    // Shield polygon
    ctx.beginPath();
    ctx.moveTo(64, 10);
    ctx.lineTo(110, 26);
    ctx.lineTo(100, 86);
    ctx.lineTo(64, 118);
    ctx.lineTo(28, 86);
    ctx.lineTo(18, 26);
    ctx.closePath();
    ctx.fillStyle = '#070b14';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#fcee0a';
    ctx.stroke();

    // Inner angular cyber bull / V-chevrons
    ctx.strokeStyle = '#fcee0a';
    ctx.fillStyle = '#fcee0a';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(40, 44);
    ctx.lineTo(64, 58);
    ctx.lineTo(88, 44);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(46, 62);
    ctx.lineTo(64, 96);
    ctx.lineTo(82, 62);
    ctx.lineTo(64, 72);
    ctx.closePath();
    ctx.fill();
  });
}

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
    lettering(ctx, main, '800 62px', bright ? '#fcee0a' : '#d8f6ff', 270, 80);
  });
}

/**
 * Shared 64x4 wheel texture pair so carbon spokes + glowing cyber rim rings
 * merge into ONE single draw call per spinning wheel (0 extra draw calls).
 * Left half [0..31]: matte carbon alloy, zero glow.
 * Right half [34..63]: dark lip + grayscale segmented glowing rim ring (tinted live by `alloy.emissive` on `setLivery`).
 */
function createCyberAlloyTextures() {
  const map = drawn(64, 4, (ctx) => {
    ctx.fillStyle = '#1b212e';
    ctx.fillRect(0, 0, 32, 4);
    ctx.fillStyle = '#26303d';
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
      const pulse = 0.74 + 0.26 * (0.5 + 0.5 * Math.cos(t * Math.PI * 10));
      const v = Math.round(255 * pulse);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(x, 0, 1, 4);
    }
  }, 1);
  emissiveMap.generateMipmaps = false;
  emissiveMap.minFilter = THREE.LinearFilter;
  emissiveMap.magFilter = THREE.LinearFilter;

  return { map, emissiveMap };
}

/**
 * Cross-drilled ventilated carbon-ceramic / steel brake rotor textures.
 * Center hub bell stays dark steel; swept outer friction track glows red-hot orange under `car.brakeHeat[i]`.
 */
function createBrakeRotorTextures() {
  const size = 128;
  const cx = size * 0.5;
  const cy = size * 0.5;
  const maxR = size * 0.49;

  const map = drawn(size, size, (ctx) => {
    ctx.fillStyle = '#252a32';
    ctx.fillRect(0, 0, size, size);

    // Swept metallic brake friction ring
    const grad = ctx.createRadialGradient(cx, cy, maxR * 0.44, cx, cy, maxR);
    grad.addColorStop(0.0, '#303642');
    grad.addColorStop(0.08, '#7a8392');
    grad.addColorStop(0.55, '#959fae');
    grad.addColorStop(0.92, '#7c8594');
    grad.addColorStop(1.0, '#444b57');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
    ctx.fill();

    // Subtle radial brushed brake grooves
    ctx.strokeStyle = 'rgba(20, 24, 30, 0.24)';
    ctx.lineWidth = 1;
    for (let r = maxR * 0.52; r < maxR * 0.94; r += 3.5) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Dark center rotor hat
    ctx.fillStyle = '#1b1f27';
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * 0.45, 0, Math.PI * 2);
    ctx.fill();

    // Cross-drilled ventilation holes (12 spiral banks x 3 holes)
    ctx.fillStyle = '#0c0f14';
    for (let b = 0; b < 12; b++) {
      const baseAngle = (b / 12) * Math.PI * 2;
      for (let k = 0; k < 3; k++) {
        const rr = maxR * (0.56 + k * 0.145);
        const ang = baseAngle + k * 0.085;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, 2.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, 4);

  const emissiveMap = drawn(size, size, (ctx) => {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, size, size);

    // Hot glowing friction band (brightest at outer swept track where pad pressure peaks)
    const grad = ctx.createRadialGradient(cx, cy, maxR * 0.44, cx, cy, maxR);
    grad.addColorStop(0.0, '#000000');
    grad.addColorStop(0.10, '#666666');
    grad.addColorStop(0.35, '#e8e8e8');
    grad.addColorStop(0.75, '#ffffff');
    grad.addColorStop(0.95, '#d4d4d4');
    grad.addColorStop(1.0, '#444444');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
    ctx.fill();

    // Center hat never glows
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * 0.46, 0, Math.PI * 2);
    ctx.fill();

    // Dark drilled holes stand out crisply against the glowing molten rotor!
    ctx.fillStyle = '#181818';
    for (let b = 0; b < 12; b++) {
      const baseAngle = (b / 12) * Math.PI * 2;
      for (let k = 0; k < 3; k++) {
        const rr = maxR * (0.56 + k * 0.145);
        const ang = baseAngle + k * 0.085;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, 4);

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

/**
 * Reactive zero-allocation road-hugging neon underglow ShaderMaterial (2 triangles, 0 texture taps!).
 * Shifts seamlessly: Electric Cyan (cruise) -> Hot Magenta (drift) -> Cyber-Yellow/Hyper-Cyan Overdrive (nitro)
 * + Crimson rear edge pulse on hard braking!
 */
interface UnderglowUniforms {
  [key: string]: THREE.IUniform;
  uCoreColor: THREE.IUniform<THREE.Color>;
  uEdgeColor: THREE.IUniform<THREE.Color>;
  uBrakePulse: THREE.IUniform<number>;
  uOpacity: THREE.IUniform<number>;
  uInvHalf: THREE.IUniform<THREE.Vector2>;
}

function createReactiveUnderglowGeometry(width: number, length: number) {
  const geo = new THREE.PlaneGeometry(width, length, 1, 1);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

function createReactiveUnderglowMaterial(width: number, length: number) {
  const uniforms: UnderglowUniforms = {
    uCoreColor: { value: new THREE.Color(0x00e5ff) },
    uEdgeColor: { value: new THREE.Color(0xc81cb8) },
    uBrakePulse: { value: 0 },
    uOpacity: { value: UNDERGLOW_BASE_OPACITY },
    uInvHalf: { value: new THREE.Vector2(2 / width, 2 / length) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      varying vec2 vLocalNorm;
      uniform vec2 uInvHalf;
      void main() {
        vLocalNorm = vec2( position.x * uInvHalf.x, position.z * uInvHalf.y );
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vLocalNorm;
      uniform vec3 uCoreColor;
      uniform vec3 uEdgeColor;
      uniform float uBrakePulse;
      uniform float uOpacity;
      void main() {
        float r = length( vLocalNorm );
        if ( r >= 1.0 ) discard;
        float radial = exp( -3.4 * r * r ) * smoothstep( 1.0, 0.70, r );
        float centerSoft = 0.48 + 0.52 * smoothstep( 0.05, 0.36, r );
        float edgeMix = smoothstep( 0.42, 0.88, r );
        vec3 col = mix( uCoreColor, uEdgeColor, edgeMix ) * centerSoft;
        float rearMask = smoothstep( -0.05, -0.64, vLocalNorm.y ) * smoothstep( 1.0, 0.48, r );
        col = mix( col, vec3( 1.0, 0.08, 0.24 ) * 1.28, uBrakePulse * rearMask * 0.78 );
        gl_FragColor = vec4( col, radial * uOpacity );
      }
    `,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -16,
  });
  return { material, uniforms };
}

/**
 * Clean indexed tapered 3D blade/wing builder for sculpted Lamborghini spoilers, splitters, and mirrors.
 * Always indexed so `merged()`, `owners()`, and `Deformer` handle it identically to primitives.
 */
function sculptedWing(
  halfSpan: number,
  chordCenter: number,
  chordTip: number,
  thickCenter: number,
  thickTip: number,
  sweepBack: number,
  dihedral: number,
  steps = 10,
) {
  const pos: number[] = [];
  const faces: number[] = [];
  const ringPts = 4; // top-front, top-rear, bottom-rear, bottom-front
  for (let i = 0; i <= steps; i++) {
    const u = -1 + (2 * i) / steps; // -1..+1 across X
    const a = Math.abs(u);
    const x = u * halfSpan;
    const chord = chordCenter + (chordTip - chordCenter) * a;
    const th = (thickCenter + (thickTip - thickCenter) * a) * 0.5;
    const zOff = -sweepBack * a * a;
    const yOff = dihedral * a;
    const zF = zOff + chord * 0.5;
    const zR = zOff - chord * 0.5;
    // Slight aero pitch (rear edge slightly higher)
    pos.push(
      x, yOff + th * 0.9, zF,
      x, yOff + th * 1.15, zR,
      x, yOff - th * 0.85, zR,
      x, yOff - th * 0.95, zF,
    );
  }
  for (let i = 0; i < steps; i++) {
    const b0 = i * ringPts;
    const b1 = (i + 1) * ringPts;
    for (let k = 0; k < ringPts; k++) {
      const kn = (k + 1) % ringPts;
      faces.push(b0 + k, b0 + kn, b1 + k, b0 + kn, b1 + kn, b1 + k);
    }
  }
  // End caps
  const last = steps * ringPts;
  faces.push(0, 2, 1, 0, 3, 2);
  faces.push(last, last + 1, last + 2, last, last + 2, last + 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(faces);
  geo.computeVertexNormals();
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

const PANEL = Object.fromEntries(PANELS.map((p, i) => [p.name, i]));
type PanelAtFn = (x: number, y: number, z: number) => number;

const ALPINE_BONNET = curve([[1.12, 0.72], [1.4, 0.66], [1.72, 0.52], [1.9, 0.3], [1.95, 0]]);
const alpinePanelAt: PanelAtFn = (x, y, z) => {
  const side = x > 0 ? 'left' : 'right';
  const wide = Math.abs(x);
  if (y > 0.6 && z > 1.12 && z < 1.95 && wide < ALPINE_BONNET(z)) return PANEL.bonnet;
  if (y > 0.78 && z < -1.33 && z > -1.86 && wide < 0.58) return PANEL['engine lid'];
  if (y < 0.47 && z > 1.72) return PANEL['front bumper'];
  if (y < 0.6 && z < -1.46) return PANEL['rear bumper'];
  if (wide > 0.76 && y > 0.19 && y < 0.84 && z > -0.42 && z < 0.87) return PANEL[`${side} door`];
  if (y > 0.47 && z > 0.95 && z < 1.88) return PANEL[`${side} wing`];
  return -1;
};

const URUS_BONNET = curve([[1.18, 0.84], [1.55, 0.80], [1.95, 0.72], [2.28, 0.56], [2.44, 0]]);
const urusPanelAt: PanelAtFn = (x, y, z) => {
  const side = x > 0 ? 'left' : 'right';
  const wide = Math.abs(x);
  if (y > 0.72 && z > 1.18 && z < 2.44 && wide < URUS_BONNET(z)) return PANEL.bonnet;
  if (y > 0.90 && z < -1.96 && z > -2.50 && wide < 0.74) return PANEL['engine lid'];
  if (y < 0.68 && z > 2.02) return PANEL['front bumper'];
  if (y < 0.84 && z < -1.96) return PANEL['rear bumper'];
  if (wide > 0.84 && y > 0.22 && y < 1.12 && z > -0.98 && z < 1.02) return PANEL[`${side} door`];
  if (y > 0.56 && z > 1.02 && z < 2.18) return PANEL[`${side} wing`];
  return -1;
};

/** Whole details go with the panel they sit on; the skin itself is divided triangle by triangle. */
function owners(mesh: THREE.Mesh, panelAt: PanelAtFn) {
  const { index, attributes: { position } } = mesh.geometry;
  const { panel } = mesh.userData as { panel?: number | 'skin' };
  const list = new Int8Array(index!.count / 3);
  if (panel !== 'skin') return list.fill(panel ?? -1);
  const middle = (t: number, get: (i: number) => number) =>
    (get(index!.getX(t * 3)) + get(index!.getX(t * 3 + 1)) + get(index!.getX(t * 3 + 2))) / 3;
  return list.map((_, t) => panelAt(middle(t, (i) => position.getX(i)), middle(t, (i) => position.getY(i)), middle(t, (i) => position.getZ(i))));
}

type CockpitHideFn = (x: number, y: number, z: number) => boolean;

/** Join meshes that look the same: one draw call for each material instead of one for each detail. */
function merged(meshes: THREE.Mesh[], panelAt: PanelAtFn, hideInCockpit?: CockpitHideFn) {
  const groups = new Map<string, THREE.Mesh[]>();
  for (const m of meshes) {
    const key = `${(m.material as THREE.Material).uuid}/${m.castShadow}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  return [...groups.values()].map((group) => {
    const { material, castShadow } = group[0];
    const hasMap = !!(material as THREE.MeshStandardMaterial).map;
    const sources: THREE.BufferGeometry[] = [];
    const perMeshHide: boolean[] = [];
    const perMeshSkin: boolean[] = [];
    const ownerChunks: Int8Array[] = [];
    for (const m of group) {
      m.removeFromParent();
      m.updateMatrix();
      m.geometry.applyMatrix4(m.matrix);
      if (!hasMap) m.geometry.deleteAttribute('uv');
      ownerChunks.push(owners(m, panelAt));
      perMeshHide.push(Boolean(m.userData.cockpitHide));
      perMeshSkin.push(m.userData.panel === 'skin');
      sources.push(m.geometry);
    }
    const geometry = mergeGeometries(sources);
    const triCounts = sources.map((s) => s.index!.count / 3);
    for (const src of sources) src.dispose();

    const ownerList = Int8Array.from(ownerChunks.flatMap((c) => [...c]));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = castShadow;

    // Partition exterior vs interior-obstructing triangles (glasshouse + hidden cabin-top skin deck)
    // so setCockpitView() hides cabin backfaces in O(1) via setDrawRange with 0 extra draw calls & 0 shader recompiles!
    const hasCockpitSplit = perMeshHide.some(Boolean) || (Boolean(hideInCockpit) && perMeshSkin.some(Boolean));
    if (hasCockpitSplit && geometry.index) {
      const srcIdx = geometry.index.array;
      const pos = geometry.attributes.position;
      const totalTris = ownerList.length;
      const keepIdx: number[] = [];
      const hideIdx: number[] = [];
      const keepOwners: number[] = [];
      const hideOwners: number[] = [];
      let triCursor = 0;
      for (let gi = 0; gi < triCounts.length; gi++) {
        const count = triCounts[gi];
        const forceHide = perMeshHide[gi];
        const testSkin = !forceHide && perMeshSkin[gi] && Boolean(hideInCockpit);
        for (let t = 0; t < count; t++) {
          const globalT = triCursor + t;
          const i0 = srcIdx[globalT * 3];
          const i1 = srcIdx[globalT * 3 + 1];
          const i2 = srcIdx[globalT * 3 + 2];
          let hide = forceHide;
          if (testSkin && hideInCockpit) {
            const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
            const cy = (pos.getY(i0) + pos.getY(i1) + pos.getY(i2)) / 3;
            const cz = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3;
            hide = hideInCockpit(cx, cy, cz);
          }
          if (hide) {
            hideIdx.push(i0, i1, i2);
            hideOwners.push(ownerList[globalT]);
          } else {
            keepIdx.push(i0, i1, i2);
            keepOwners.push(ownerList[globalT]);
          }
        }
        triCursor += count;
      }
      const nextIdx = srcIdx instanceof Uint32Array ? new Uint32Array(totalTris * 3) : new Uint16Array(totalTris * 3);
      nextIdx.set(keepIdx, 0);
      nextIdx.set(hideIdx, keepIdx.length);
      geometry.setIndex(new THREE.BufferAttribute(nextIdx, 1));
      const nextOwners = new Int8Array(totalTris);
      nextOwners.set(keepOwners, 0);
      nextOwners.set(hideOwners, keepOwners.length);
      mesh.userData.owners = nextOwners;
      mesh.userData.exteriorIndexCount = keepIdx.length;
    } else {
      mesh.userData.owners = ownerList;
    }
    return mesh;
  });
}

interface ShellMaterials {
  paint: THREE.MeshPhysicalMaterial;
  windows: THREE.MeshPhysicalMaterial[];
  black: THREE.MeshStandardMaterial;
  liner: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  cyberAccent: THREE.MeshStandardMaterial;
  cyberYellow: THREE.MeshStandardMaterial;
  cyberMagenta: THREE.MeshStandardMaterial;
  gap: THREE.MeshStandardMaterial;
  gloss: THREE.MeshPhysicalMaterial;
  metal: THREE.MeshStandardMaterial;
  brakeLights: THREE.MeshStandardMaterial[];
  reverseLights: THREE.MeshStandardMaterial;
  headlights: THREE.MeshStandardMaterial[];
}

interface ShellBuildResult {
  front: number;
  back: number;
  mainHeadlightAnchors: (THREE.Vector3 | undefined)[];
  innerHeadlightAnchors: (THREE.Vector3 | undefined)[];
  tailGlowAnchors: (THREE.Vector3 | undefined)[];
  exhaustShellPositions: [number, number, number][];
  tailRibbonShellPositions: [number, number, number][];
  headlightSpotPos: [number, number, number];
  headlightSpotTarget: [number, number, number];
  brakeLightPos: [number, number, number];
  panelAt: PanelAtFn;
  hideInCockpit: CockpitHideFn;
  windowProbes: [number, number, number][];
  lampProbeX: number;
  lampProbeY: number;
  headlightProbeZ: number;
  brakeProbeZ: number;
  tailGlowWidth: number;
  tailGlowHeight: number;
  underglowWidth: number;
  underglowLength: number;
  underglowZCenter: number;
  discRadius: number;
  ownedMaterials: THREE.Material[];
  ownedTextures: THREE.Texture[];
}

const HEADLIGHT_SPOT_FULL_NIGHT = 56;
const HEADLIGHT_SPOT_HALF_NIGHT = 31;
const HEADLIGHT_SPOT_FULL_DUSK = 36;
const HEADLIGHT_SPOT_HALF_DUSK = 20;
const HEADLIGHT_BEAM_OPACITY_NIGHT = 0.17;
const HEADLIGHT_BEAM_OPACITY_DUSK = 0.11;
const UNDERGLOW_BASE_OPACITY = 1.08;
const UNDERGLOW_BASE_OPACITY_DUSK = 0.90;

const mirrorX = (pts: Point[], s: number) => pts.map(([a, b]): Point => [a * s, b]);

/** Build the sculpted Alpine A110-2077 coupe bodywork in road-level shell coordinates (`y = 0` on road). */
function buildAlpineShell(car: Vehicle, shell: THREE.Group, mats: ShellMaterials): ShellBuildResult {
  const { spec } = car;
  const ownedMaterials: THREE.Material[] = [];
  const ownedTextures: THREE.Texture[] = [];
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    shell.add(m);
    return m;
  };
  const { paint, black, liner, chrome, cyberAccent, cyberYellow, cyberMagenta, gap, gloss, metal } = mats;

  // Outline of the Alpine A110-2077: 4.18 m long, 1.798 m wide, 1.252 m high
  const front = 2.235;
  const back = -1.945;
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
    const tuck = smoothstep(-1.55, back, z);
    const side = raw.slice(0, 10).map(([x, y]): Point => [y, x * (1 - 0.1 * tuck * smoothstep(0.5, 0.2, y))]);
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
  whole.dispose();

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
  add(skin, paint).userData.panel = 'skin';
  const glasshouseMesh = add(glasshouse, paint);
  glasshouseMesh.userData.panel = 'skin';
  glasshouseMesh.userData.cockpitHide = true;

  const views = new Map<View, Projector>();
  const on = (view: View) => {
    if (!views.has(view)) views.set(view, new Projector([skin, glasshouse], view));
    return views.get(view)!;
  };
  const cabinSide = new Map((['top', 'left', 'right'] as const).map((v) => [v as View, new Projector([glasshouse], v)]));

  const alpineFrontTex = badge('ALPINE', '#d6f5ff', 34);
  const alpineRearTex = badge('ALPINE', '#cff8ff', 34);
  const frontPlateTex = cyberPlate('A110·77', 'NEO-RIO // A110', false);
  const rearPlateTex = cyberPlate('2077', 'ALPINE // NIGHT-CITY', true);
  ownedTextures.push(alpineFrontTex, alpineRearTex, frontPlateTex, rearPlateTex);

  const alpineFrontBadge = new THREE.MeshStandardMaterial({
    map: alpineFrontTex, emissive: 0x8ef2ff, emissiveMap: alpineFrontTex, emissiveIntensity: 0.65,
    transparent: true, metalness: 0.45, roughness: 0.28,
  });
  const alpineRearBadge = new THREE.MeshStandardMaterial({
    map: alpineRearTex, emissive: 0xaaf6ff, emissiveMap: alpineRearTex, emissiveIntensity: 1.4,
    transparent: true, metalness: 0.35, roughness: 0.22,
  });
  const frontPlateMat = new THREE.MeshStandardMaterial({
    map: frontPlateTex, emissive: 0xffffff, emissiveMap: frontPlateTex, emissiveIntensity: 0.6,
    roughness: 0.28, metalness: 0.2,
  });
  const rearPlateMat = new THREE.MeshStandardMaterial({
    map: rearPlateTex, emissive: 0xffffff, emissiveMap: rearPlateTex, emissiveIntensity: 1.45,
    roughness: 0.22, metalness: 0.2,
  });
  ownedMaterials.push(alpineFrontBadge, alpineRearBadge, frontPlateMat, rearPlateMat);

  const centerScratch = new THREE.Vector3();
  const flat = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
    const m = add(geo, mat);
    m.castShadow = false;
    const at = geo.boundingBox ?? (geo.computeBoundingBox(), geo.boundingBox!);
    const { x, y, z } = at.getCenter(centerScratch);
    m.userData.panel = alpinePanelAt(x, y, z);
  };

  const [screen, rearGlass, sideGlass] = mats.windows;
  flat(cabinSide.get('top')!.patch([[0, 1.115], [0.4, 1.06], [0.66, 0.92], [0.735, 0.815], [0.68, 0.66], [0.575, 0.42], [0.5, 0.365], [0.25, 0.42], [0, 0.435], [-0.25, 0.42], [-0.5, 0.365], [-0.575, 0.42], [-0.68, 0.66], [-0.735, 0.815], [-0.66, 0.92], [-0.4, 1.06]], 0.004, { rings: 9, steps: 80 }), screen);
  flat(cabinSide.get('top')!.patch([[0, -0.7], [0.36, -0.69], [0.52, -0.71], [0.6, -0.86], [0.655, -1.03], [0.6, -1.13], [0.4, -1.24], [0, -1.29], [-0.4, -1.24], [-0.6, -1.13], [-0.655, -1.03], [-0.6, -0.86], [-0.52, -0.71], [-0.36, -0.69]], 0.004, { rings: 9, steps: 80 }), rearGlass);
  for (const z of [-1.33, -1.385, -1.44]) {
    flat(on('top').ribbon([[0.47, z + 0.09], [0.3, z + 0.03], [0, z], [-0.3, z + 0.03], [-0.47, z + 0.09]], 0.03, 0.007, true), gloss);
  }
  flat(on('top').ribbon([[0.32, -1.36], [0, -1.39], [-0.32, -1.36]], 0.006, 0.009, true), cyberAccent);
  flat(on('top').ribbon([[0.72, 1.12], [0.66, 1.4], [0.52, 1.72], [0.3, 1.9], [0, 1.95], [-0.3, 1.9], [-0.52, 1.72], [-0.66, 1.4], [-0.72, 1.12]], 0.005, 0.0015, true), gap);

  // Nose
  flat(on('front').patch([[0, 0.335], [0.35, 0.345], [0.585, 0.375], [0.66, 0.315], [0.7, 0.255], [0.62, 0.215], [0.35, 0.185], [0, 0.18], [-0.35, 0.185], [-0.62, 0.215], [-0.7, 0.255], [-0.66, 0.315], [-0.585, 0.375], [-0.35, 0.345]], 0.004, { steps: 80 }), black);
  for (const y of [0.295, 0.255, 0.218]) {
    flat(on('front').ribbon([[-0.66 + (0.295 - y) * 0.2, y + 0.022], [-0.35, y], [0, y - 0.006], [0.35, y], [0.66 - (0.295 - y) * 0.2, y + 0.022]], 0.007, 0.012, true), gloss);
  }
  flat(on('front').ribbon([[-0.61, 0.208], [-0.35, 0.186], [0, 0.181], [0.35, 0.186], [0.61, 0.208]], 0.01, 0.014, true), cyberAccent);
  flat(on('front').label(0, 0.425, 0.5, 0.075), alpineFrontBadge);
  flat(on('front').label(0, 0.262, 0.44, 0.095, 0.018), frontPlateMat);

  // Tail: full-width gloss cyber light-bar visor, diffuser trim, twin center-dual cyber exhausts
  flat(on('rear').patch([[-0.6, 0.4], [-0.45, 0.415], [0.45, 0.415], [0.6, 0.4], [0.57, 0.31], [0.46, 0.262], [-0.46, 0.262], [-0.57, 0.31]], 0.004, { round: false }), black);
  flat(on('rear').ribbon([[-0.56, 0.278], [-0.42, 0.266], [0.42, 0.266], [0.56, 0.278]], 0.011, 0.0075, false), cyberAccent);
  flat(on('rear').patch([[-0.28, 0.455], [0.28, 0.455], [0.28, 0.595], [-0.28, 0.595]], 0.003, { round: false }), gloss);
  flat(on('rear').label(0, 0.525, 0.52, 0.115, 0.0085), rearPlateMat);
  flat(on('rear').patch([
    [-0.73, 0.625], [-0.675, 0.602], [-0.42, 0.65], [0, 0.658], [0.42, 0.65], [0.675, 0.602], [0.73, 0.625],
    [0.734, 0.732], [0.678, 0.758], [0.44, 0.726], [0, 0.722], [-0.44, 0.726], [-0.678, 0.758], [-0.734, 0.732],
  ], 0.004, { round: true, steps: 72 }), gloss);
  flat(on('rear').label(0, 0.772, 0.48, 0.068, 0.006), alpineRearBadge);

  // Twin center-dual titanium cyber exhaust tips (2 exact flame anchors!)
  const exhaustShellPositions: [number, number, number][] = [];
  for (const ex of [-0.088, 0.088]) {
    add(new THREE.CylinderGeometry(0.048, 0.052, 0.14, 24, 1, true).rotateX(Math.PI / 2), chrome, ex, 0.335, back + 0.002);
    add(new THREE.CylinderGeometry(0.043, 0.043, 0.02, 24).rotateX(Math.PI / 2), black, ex, 0.335, back + 0.025);
    exhaustShellPositions.push([ex, 0.335, back - 0.068]);
  }
  for (const x of [-0.42, -0.28, 0.28, 0.42]) {
    add(new THREE.BoxGeometry(0.012, 0.08, 0.16), gloss, x, 0.3, back + 0.085).userData.panel = PANEL['rear bumper'];
    const finGlow = add(new THREE.BoxGeometry(0.014, 0.01, 0.155), cyberAccent, x, 0.262, back + 0.082);
    finGlow.castShadow = false;
    finGlow.userData.panel = PANEL['rear bumper'];
  }

  const mainHeadlightAnchors: (THREE.Vector3 | undefined)[] = [undefined, undefined];
  const innerHeadlightAnchors: (THREE.Vector3 | undefined)[] = [undefined, undefined];
  const tailGlowAnchors: (THREE.Vector3 | undefined)[] = [undefined, undefined];
  const tailRibbonShellPositions: [number, number, number][] = [[-0.71, 0.722, back + 0.09], [0.71, 0.722, back + 0.09]];

  for (const s of [-1, 1]) {
    const idx = s > 0 ? 1 : 0;
    const lamp = mats.headlights[idx];
    const stop = mats.brakeLights[idx];
    const flank = on(s > 0 ? 'left' : 'right');

    flat(on('front').patch(mirrorX([[0.735, 0.75], [0.772, 0.68], [0.75, 0.59], [0.675, 0.545], [0.575, 0.54], [0.52, 0.575], [0.55, 0.655], [0.635, 0.73]], s)), gloss);
    flat(on('front').ribbon(mirrorX([[0.735, 0.732], [0.65, 0.712], [0.545, 0.648]], s), 0.01, 0.009, true), lamp);
    for (const [x, y, r] of [[0.65, 0.628, 0.058], [0.4, 0.51, 0.074]]) {
      if (r > 0.07) flat(on('front').ring(s * x, y, r + 0.007, 0, 0.005), gloss);
      for (const half of [0, Math.PI]) flat(on('front').ring(s * x, y, r, r * 0.78, 0.0085, half + 0.1, half + Math.PI - 0.1), lamp);
      flat(on('front').ring(s * x, y, r * 0.54, 0, 0.0085), lamp);
    }
    mainHeadlightAnchors[idx] = on('front').at(s * 0.65, 0.628)?.p;
    innerHeadlightAnchors[idx] = on('front').at(s * 0.4, 0.51)?.p;

    flat(on('front').patch(mirrorX([[0.785, 0.535], [0.72, 0.41], [0.755, 0.33]], s), 0.004, { round: false }), black);
    flat(on('front').ribbon(mirrorX([[0.772, 0.512], [0.732, 0.412], [0.752, 0.345]], s), 0.008, 0.0065), cyberAccent);

    flat(on('rear').ribbon(mirrorX([[0, 0.688], [0.24, 0.688], [0.52, 0.692], [0.714, 0.724]], s), 0.02, 0.009, true), stop);
    flat(on('rear').ribbon(mirrorX([[0.42, 0.664], [0.58, 0.678], [0.715, 0.634]], s), 0.012, 0.0088, true), stop);
    flat(on('rear').ribbon(mirrorX([[0, 0.668], [0.36, 0.666]], s), 0.006, 0.0085), stop);
    flat(on('rear').patch(mirrorX([[0.42, 0.435], [0.55, 0.435], [0.54, 0.457], [0.43, 0.457]], s), 0.005, { round: false, rings: 2 }), mats.reverseLights);
    tailGlowAnchors[idx] = on('rear').at(s * 0.38, 0.69)?.p;
    const cornerHit = on('rear').at(s * 0.705, 0.72)?.p;
    if (cornerHit) tailRibbonShellPositions[idx] = [cornerHit.x, cornerHit.y, cornerHit.z - 0.02];

    flat(cabinSide.get(s > 0 ? 'left' : 'right')!.patch([[0.79, 0.872], [0.3, 0.872], [-0.2, 0.882], [-0.55, 0.9], [-0.63, 0.94], [-0.56, 1.01], [-0.4, 1.068], [-0.1, 1.108], [0.15, 1.108], [0.35, 1.068], [0.58, 0.975]], 0.004, { rings: 8, steps: 80 }), sideGlass);
    flat(flank.ribbon([[0.86, 0.83], [0.89, 0.6], [0.87, 0.23], [0.3, 0.2], [-0.24, 0.23], [-0.42, 0.5], [-0.42, 0.88]], 0.005, 0.0015, true), gap);
    flat(flank.patch([[-0.13, 0.675], [-0.33, 0.68], [-0.33, 0.71], [-0.13, 0.705]], 0.012, { rings: 2 }), paint);
    flat(flank.ribbon([[-0.12, 0.665], [-0.34, 0.67]], 0.006, 0.006), gap);
    const badgeMats = [cyberAccent, cyberYellow, cyberMagenta];
    for (let i = 0; i < 3; i++) {
      const z = -0.7 - i * 0.03;
      flat(flank.patch([[z, 0.925], [z - 0.03, 0.927], [z - 0.03, 0.943], [z, 0.941]], 0.0045, { round: false, rings: 1, steps: 12 }), badgeMats[i]);
    }
    flat(flank.ribbon([[0.9, 0.205], [0, 0.2], [-0.62, 0.205]], 0.05, 0.004), black);
    flat(flank.ribbon([[0.92, 0.264], [0.18, 0.258], [-0.62, 0.264]], 0.015, 0.007), cyberAccent);

    const mirror = add(new THREE.SphereGeometry(1, 24, 16), paint, s * 0.905, 0.94, 0.6);
    mirror.scale.set(0.088, 0.058, 0.075);
    mirror.rotation.y = -s * 0.2;
    const glass = add(new THREE.CircleGeometry(1, 24).rotateY(Math.PI), gloss, s * 0.905, 0.94, 0.532);
    glass.scale.set(0.07, 0.045, 1);
    const arm = add(new THREE.BoxGeometry(0.13, 0.022, 0.05), gloss, s * 0.83, 0.888, 0.62);
    arm.rotation.z = s * 0.35;
    for (const m of [mirror, glass, arm]) m.userData.panel = PANEL[s > 0 ? 'left mirror' : 'right mirror'];

    for (const a of arches) {
      add(new THREE.CylinderGeometry(a.r + 0.003, a.r + 0.003, 0.36, 40, 1, true, 0, Math.PI).rotateZ(Math.PI / 2), liner, s * 0.688, a.axle, a.z);
    }
  }

  for (const a of arches) add(new THREE.BoxGeometry(1.02, 0.46, 0.76, 6, 1, 6), black, 0, 0.47, a.z);
  add(new THREE.BoxGeometry(1.06, 0.4, 3.5, 6, 1, 24), black, 0, 0.38, 0.12);
  add(new THREE.BoxGeometry(1.6, 0.4, 1.56, 6, 1, 14), black, 0, 0.37, 0.15);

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

  return {
    front,
    back,
    mainHeadlightAnchors,
    innerHeadlightAnchors,
    tailGlowAnchors,
    exhaustShellPositions,
    tailRibbonShellPositions,
    headlightSpotPos: [0, 0.68, 2.2],
    headlightSpotTarget: [0, -0.08, 21.0],
    brakeLightPos: [0, 0.56, back - 0.18],
    panelAt: alpinePanelAt,
    hideInCockpit: (x, y, z) => y > 0.828 && z > -0.72 && z < 1.04 - 0.34 * x * x && Math.abs(x) < 0.78,
    windowProbes: [[0, 1.03, 0.75], [0, 1.03, -1.05], [0.7, 1.03, 0.1], [-0.7, 1.03, 0.1]],
    lampProbeX: 0.6,
    lampProbeY: 0.2,
    headlightProbeZ: 2.0,
    brakeProbeZ: -1.85,
    tailGlowWidth: 1.26,
    tailGlowHeight: 0.36,
    underglowWidth: 4.6,
    underglowLength: 6.9,
    underglowZCenter: 0.145,
    discRadius: 0.155,
    ownedMaterials,
    ownedTextures,
  };
}

/**
 * Build the sculpted 3D Lamborghini Urus-2077 Performante Cyber-SUV bodywork (`y = 0` on road):
 * - 5.08 m long, 2.09 m muscular flared track, 1.635 m fastback coupe-SUV roof
 * - Sharp hexagonal snout, deep carbon front splitter + glowing twin intake accent fangs
 * - Twin V-hood power creases + Performante carbon hood extractors
 * - Chamfered trapezoidal Lamborghini hexagonal wheel arches with matte carbon arch flares
 * - Steeply raked supercar windshield + sloping coupe-SUV roofline + roof aero wing + ducktail lip
 * - Signature Lamborghini horizontal Y-shaped laser headlights & full-width Y-pattern crimson tail bar
 * - Chunky 6-fin rear diffuser + QUAD cyber exhaust tips (4 exact flame anchors!)
 */
function buildUrusShell(car: Vehicle, shell: THREE.Group, mats: ShellMaterials): ShellBuildResult {
  const { spec } = car;
  const ownedMaterials: THREE.Material[] = [];
  const ownedTextures: THREE.Texture[] = [];
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    shell.add(m);
    return m;
  };
  const { paint, black, liner, chrome, cyberAccent, cyberYellow, cyberMagenta, gap, gloss, metal } = mats;

  // Proportions matched to URUS_2077 (wheelbase ~3.00 m: front.z ≈ +1.52, rear.z ≈ -1.48)
  const front = Math.max(2.56, spec.front.z + 1.04);
  const back = Math.min(-2.52, spec.rear.z - 1.04);

  // --- Lower body curves: wedge-profile Lamborghini Performante silhouette
  const deck = curve([
    [back, 1.105], [-2.36, 1.152], [-2.12, 1.185], [-1.72, 1.188], [-1.1, 1.168],
    [0.0, 1.148], [0.95, 1.132], [1.22, 1.116], [1.58, 1.076], [1.94, 1.002],
    [2.24, 0.892], [2.44, 0.785], [front, 0.675],
  ]);
  const crest = curve([
    [back, 1.045], [-2.28, 1.112], [-1.85, 1.138], [-1.45, 1.142], [-0.85, 1.116],
    [0.0, 1.084], [0.75, 1.056], [1.28, 1.042], [1.62, 1.024], [1.96, 0.946],
    [2.24, 0.848], [2.44, 0.742], [front, 0.628],
  ]);
  // Muscular wide hips over 23" wheels, subtly sculpted waist along doors, sharp tapered hexagonal snout
  const frontHalfW = Math.max(1.032, spec.front.halfTrack + spec.front.tire.width * 0.5 + 0.028);
  const rearHalfW = Math.max(1.052, spec.rear.halfTrack + spec.rear.tire.width * 0.5 + 0.022);
  const waistW = frontHalfW - 0.036;
  const plan = curve([
    [back, 0.915], [-2.28, 0.985], [-1.82, rearHalfW - 0.008], [-1.48, rearHalfW],
    [-1.08, rearHalfW - 0.024], [-0.45, waistW], [0.55, waistW], [1.05, frontHalfW - 0.022],
    [1.52, frontHalfW], [1.90, frontHalfW - 0.018], [2.25, 0.962], [2.45, 0.905], [front, 0.858],
  ]);
  const sill = curve([
    [back, 0.325], [-2.26, 0.258], [-1.96, 0.222], [-1.2, 0.212],
    [1.2, 0.210], [2.05, 0.208], [2.38, 0.206], [front, 0.215],
  ]);
  // Deep Lamborghini diagonal lower-door Y-channel recess
  const dish = curve([[-1.04, 0], [-0.62, 0.052], [0.05, 0.046], [0.68, 0.038], [1.06, 0]]);

  // Signature Lamborghini chamfered hexagonal/trapezoidal wheel arches!
  const hexShape = curve([
    [0.0, 1.0], [0.34, 0.992], [0.46, 0.955], [0.60, 0.832], [0.78, 0.555], [0.92, 0.24], [1.0, 0.0],
  ]);
  const arches = [spec.front, spec.rear].map((a) => {
    const rx = a.tire.radius + 0.082;
    const topY = a.tire.radius * 2 + 0.105;
    return { z: a.z, axle: a.tire.radius, rx, topY, halfTrack: a.halfTrack, tireWidth: a.tire.width };
  });
  const arch = (z: number) => {
    let y = 0;
    for (const a of arches) {
      const d = Math.abs(z - a.z);
      if (d < a.rx) {
        const baseSill = sill(z);
        y = Math.max(y, baseSill + hexShape(d / a.rx) * (a.topY - baseSill));
      }
    }
    return y;
  };

  const rounding = (z: number) => {
    const t = Math.max(0, 1 - Math.min(front - z, z - back) / 0.055);
    return 0.055 * (1 - Math.sqrt(1 - t * t));
  };

  let zs = [...range(back, front, 155), ...[0.004, 0.012, 0.025, 0.04].flatMap((d) => [back + d, front - d])];
  const archEdges = arches.flatMap((a) => [a.z - a.rx, a.z + a.rx]);
  for (const a of arches) {
    // Sample densely around hexagonal knees (0.34, 0.46, 0.60, 0.78, 0.92, 1.0) so trapezoidal arches stay razor-crisp!
    for (let i = 0; i <= 32; i++) zs.push(a.z - Math.cos((i / 32) * Math.PI) * a.rx);
    for (const k of [0.34, 0.46, 0.60, 0.78, 0.92]) zs.push(a.z - k * a.rx, a.z + k * a.rx);
    zs.push(a.z - a.rx - 0.006, a.z + a.rx + 0.006);
  }
  zs.sort((a, b) => a - b);
  zs = zs.filter((z) => archEdges.some((e) => Math.abs(z - e) < 1e-9 || Math.abs(Math.abs(z - e) - 0.006) < 1e-9) || !archEdges.some((e) => Math.abs(z - e) < 0.011));
  zs = zs.filter((z, i) => i === 0 || z - zs[i - 1] > (z > front - 0.06 || z < back + 0.06 ? 0.002 : 0.0055));

  const lower = (z: number, cut = true): Point[] => {
    const r = rounding(z);
    const w = plan(z) - r;
    const top = deck(z) - r;
    const c = crest(z) - r;
    const rise = top - c;
    const bottom = Math.max(sill(z) + r, cut ? arch(z) : 0);
    const at = (t: number) => 0.21 + (c - 0.21) * t;
    const hollow = dish(z);
    // Twin V-shaped Lamborghini hood power-dome ridges converging toward the nose shield!
    const hoodFactor = smoothstep(1.14, 1.48, z) * (1 - smoothstep(2.15, 2.46, z));
    const ridgeOuter = 0.017 * hoodFactor;
    const ridgeCenter = 0.012 * hoodFactor;
    // Crisp faceted Lamborghini origami cross-section: tight lower rocker bevel -> deep concave lower door channel ->
    // razor-sharp upper shoulder/tornado crease at at(0.76) -> strong inward tumblehome up to beltline crest
    const raw: Point[] = [
      [w * 0.92, bottom],
      [w * 0.978, at(0.11)],
      [w * (0.988 - hollow * 0.65), at(0.24)],
      [w * (0.985 - hollow), at(0.39)],
      [w * (0.994 - hollow * 0.45), at(0.55)],
      [w * 1.004, at(0.71)],
      [w * 0.998, at(0.80)],
      [w * 0.972, at(0.89)],
      [w * 0.942, at(0.955)],
      [w * 0.908, c],
      // Sculpted hood/deck top with V-creases
      [w * 0.82, c + rise * 0.28],
      [w * 0.68, c + rise * 0.50 + ridgeOuter * 0.35],
      [w * 0.50, c + rise * 0.72 + ridgeOuter],
      [w * 0.34, c + rise * 0.84 + ridgeOuter * 0.45],
      [w * 0.20, c + rise * 0.94 + ridgeCenter],
      [w * 0.10, c + rise * 0.985 + ridgeCenter * 0.6],
      [0, top],
    ];
    // Rear lower diffuser tuck-in
    const tuck = smoothstep(-2.02, back, z);
    const side = raw.slice(0, 10).map(([x, y]): Point => [y, x * (1 - 0.085 * tuck * smoothstep(0.62, 0.26, y))]);
    side[0][0] = Math.min(sill(z) + r, at(0.05));
    const shape = curve(side);
    const low = side[0][0];
    return raw.map(([x, y], i) => {
      if (i > 9) return [x, y];
      const up = bottom + ((side[i][0] - low) * (c - bottom)) / (c - low);
      return [shape(up), up];
    });
  };

  // Sharp angular hexagonal Lamborghini snout prow (less round than Alpine, aggressive swept corners!)
  const bend = (t: number) => Math.max(0, t) ** 1.15;
  const bow = (x: number, z: number) => {
    const k = Math.min(1, Math.abs(x) / 0.98);
    return -0.34 * k ** 1.95 * bend((z - 1.96) / (front - 1.96)) + 0.25 * k ** 2.1 * bend((-1.96 - z) / (-1.96 - back));
  };

  const skin = loft(zs, (z) => lower(z), bow);
  const whole = loft(zs, (z) => lower(z, false), bow);
  for (const [view, s] of [['left', 1], ['right', -1]] as const) {
    const plain = new Projector([whole], view);
    const { position, normal } = skin.attributes;
    for (let i = 0; i < position.count; i++) {
      const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
      if (x * s < 0.78 || y > crest(z) - 0.02 || !arches.some((a) => Math.abs(z - a.z) < a.rx + 0.05)) continue;
      const hit = plain.at(z, y);
      if (hit) normal.setXYZ(i, ...(hit.n.toArray() as [number, number, number]));
    }
  }
  whole.dispose();

  // --- Coupe-SUV Glasshouse: steeply raked supercar windshield + sleek fastback sloping roof (1.635 m peak!)
  const roof = curve([
    [-2.20, 1.145], [-1.95, 1.268], [-1.68, 1.388], [-1.38, 1.502], [-1.02, 1.578],
    [-0.58, 1.622], [-0.15, 1.636], [0.22, 1.622], [0.46, 1.575], [0.76, 1.402],
    [1.02, 1.235], [1.22, 1.105],
  ]);
  const cabin = (z: number): Point[] => {
    const base = 1.02;
    const h = Math.max(0.05, roof(z) - base);
    // Strong supercar tumblehome: 0.905 m shoulder base tapering sharply inward to ~0.64 m roof rail!
    const rearPinch = 0.055 * smoothstep(-0.7, -2.18, z);
    const frontPinch = 0.045 * smoothstep(0.35, 1.20, z);
    const x = (y: number) => 0.905 - rearPinch - frontPinch - 0.45 * Math.max(0, y - 1.05);
    const side = (t: number, inset = 0): Point => [Math.max(0.04, x(base + h * t) - inset), base + h * t];
    return [
      side(0), side(0.24), side(0.48), side(0.68), side(0.79, 0.010),
      side(0.87, 0.028), side(0.93, 0.062), side(0.97, 0.115),
      [Math.min(0.42, side(0.985)[0] * 0.72), base + h * 0.988],
      [0.20, base + h * 0.998],
      [0, base + h],
    ];
  };
  const glasshouse = loft(range(-2.20, 1.22, 118), cabin, (x, z) => {
    const k = Math.min(1, Math.abs(x) / 0.88);
    return -0.28 * k * k * smoothstep(0.28, 1.22, z) + 0.24 * k * k * smoothstep(-0.85, -2.20, z);
  });
  add(skin, paint).userData.panel = 'skin';
  const glasshouseMesh = add(glasshouse, paint);
  glasshouseMesh.userData.panel = 'skin';
  glasshouseMesh.userData.cockpitHide = true;

  // Projectors for crisp flush glazing, Y-lights, hex intakes, plates, and carbon arch flares
  const views = new Map<View, Projector>();
  const on = (view: View) => {
    if (!views.has(view)) views.set(view, new Projector([skin, glasshouse], view));
    return views.get(view)!;
  };
  const cabinSide = new Map((['top', 'left', 'right'] as const).map((v) => [v as View, new Projector([glasshouse], v)]));

  // Urus illuminated badges & cyber plates
  const crestTex = urusCrestTexture();
  const urusRearTex = badge('URUS', '#d6f7ff', 42);
  const frontPlateTex = cyberPlate('URUS·77', 'NEO-RIO // V8 BITURBO', false);
  const rearPlateTex = cyberPlate('URUS 77', 'URUS // 2077', true);
  ownedTextures.push(crestTex, urusRearTex, frontPlateTex, rearPlateTex);

  const crestMat = new THREE.MeshStandardMaterial({
    map: crestTex, emissive: 0xfcee0a, emissiveMap: crestTex, emissiveIntensity: 0.75,
    transparent: true, metalness: 0.45, roughness: 0.22,
  });
  const urusRearBadge = new THREE.MeshStandardMaterial({
    map: urusRearTex, emissive: 0xb0f8ff, emissiveMap: urusRearTex, emissiveIntensity: 1.5,
    transparent: true, metalness: 0.35, roughness: 0.2,
  });
  const frontPlateMat = new THREE.MeshStandardMaterial({
    map: frontPlateTex, emissive: 0xffffff, emissiveMap: frontPlateTex, emissiveIntensity: 0.6,
    roughness: 0.26, metalness: 0.2,
  });
  const rearPlateMat = new THREE.MeshStandardMaterial({
    map: rearPlateTex, emissive: 0xffffff, emissiveMap: rearPlateTex, emissiveIntensity: 1.55,
    roughness: 0.2, metalness: 0.2,
  });
  ownedMaterials.push(crestMat, urusRearBadge, frontPlateMat, rearPlateMat);

  const centerScratch = new THREE.Vector3();
  const flat = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
    const m = add(geo, mat);
    m.castShadow = false;
    const at = geo.boundingBox ?? (geo.computeBoundingBox(), geo.boundingBox!);
    const { x, y, z } = at.getCenter(centerScratch);
    m.userData.panel = urusPanelAt(x, y, z);
  };

  // --- Glazing: steeply raked windshield, panoramic dark cyber roof insert, fastback rear hatch glass
  const [screen, rearGlass, sideGlass] = mats.windows;
  flat(cabinSide.get('top')!.patch([
    [0, 1.155], [0.44, 1.11], [0.71, 0.99], [0.76, 0.87], [0.68, 0.62],
    [0.57, 0.42], [0.46, 0.365], [0.22, 0.40], [0, 0.415],
    [-0.22, 0.40], [-0.46, 0.365], [-0.57, 0.42], [-0.68, 0.62], [-0.76, 0.87], [-0.71, 0.99], [-0.44, 1.11],
  ], 0.005, { rings: 9, steps: 80 }), screen);
  // Gloss black panoramic cyber roof center panel (breaks up roof surface dramatically on yellow/silver liveries!)
  flat(cabinSide.get('top')!.patch([
    [0, 0.26], [0.46, 0.24], [0.48, -0.35], [0.45, -0.92], [0.40, -1.24],
    [0, -1.26], [-0.40, -1.24], [-0.45, -0.92], [-0.48, -0.35], [-0.46, 0.24],
  ], 0.004, { round: false, rings: 5, steps: 48 }), gloss);
  // Raked coupe-SUV rear tailgate glass
  flat(cabinSide.get('top')!.patch([
    [0, -1.52], [0.43, -1.54], [0.54, -1.68], [0.64, -1.94], [0.60, -2.07],
    [0.36, -2.12], [0, -2.14], [-0.36, -2.12], [-0.60, -2.07], [-0.64, -1.94], [-0.54, -1.68], [-0.43, -1.54],
  ], 0.005, { rings: 8, steps: 72 }), rearGlass);

  // --- Sculpted Hood shut lines & Performante Carbon Hood Air Extractor Vents!
  flat(on('top').ribbon([[0.82, 1.24], [0.78, 1.62], [0.68, 2.02], [0.48, 2.34], [0, 2.45], [-0.48, 2.34], [-0.68, 2.02], [-0.78, 1.62], [-0.82, 1.24]], 0.006, 0.002, false), gap);
  for (const s of [-1, 1]) {
    // Performante angled twin hood extractor louvers
    flat(on('top').patch(mirrorX([[0.30, 1.44], [0.56, 1.50], [0.50, 1.92], [0.27, 1.84]], s), 0.005, { round: false, rings: 3, steps: 24 }), black);
    flat(on('top').ribbon(mirrorX([[0.33, 1.54], [0.52, 1.59]], s), 0.014, 0.008, false), gloss);
    flat(on('top').ribbon(mirrorX([[0.31, 1.70], [0.49, 1.75]], s), 0.014, 0.008, false), gloss);
    flat(on('top').ribbon(mirrorX([[0.28, 1.83], [0.48, 1.90]], s), 0.009, 0.009, false), cyberAccent);
  }

  // --- Aggressive Hexagonal Lamborghini Snout, Deep Grille & Twin Cyber Aero Intakes
  // Massive center hexagonal lower intake grille
  flat(on('front').patch([
    [0, 0.56], [0.44, 0.54], [0.54, 0.44], [0.48, 0.25], [0, 0.235],
    [-0.48, 0.25], [-0.54, 0.44], [-0.44, 0.54],
  ], 0.004, { round: false, steps: 56 }), black);
  // Horizontal gloss-carbon hexagonal grille cross-bars + glowing accent lower blade
  for (const y of [0.48, 0.40, 0.32]) {
    flat(on('front').ribbon([[-0.48, y + 0.015], [-0.24, y], [0, y - 0.008], [0.24, y], [0.48, y + 0.015]], 0.011, 0.011, false), gloss);
  }
  flat(on('front').ribbon([[-0.47, 0.252], [-0.22, 0.242], [0, 0.238], [0.22, 0.242], [0.47, 0.252]], 0.014, 0.014, false), cyberAccent);
  // Hexagonal cyber crest on the nose prow & front cyber plate
  flat(on('front').label(0, 0.625, 0.125, 0.125, 0.009), crestMat);
  flat(on('front').label(0, 0.395, 0.46, 0.105, 0.017), frontPlateMat);

  // 3D Sculpted Deep Front Carbon Splitter + Corner Aero Canards + Glowing Edge Blade
  const frontSplitter = add(sculptedWing(0.86, 0.34, 0.22, 0.034, 0.026, 0.16, 0.008, 12), gloss, 0, 0.205, front - 0.11);
  frontSplitter.userData.panel = PANEL['front bumper'];
  const frontSplitterGlow = add(sculptedWing(0.84, 0.036, 0.032, 0.014, 0.012, 0.16, 0.008, 12), cyberAccent, 0, 0.204, front + 0.048);
  frontSplitterGlow.castShadow = false;
  frontSplitterGlow.userData.panel = PANEL['front bumper'];

  // --- Sculpted 3D Coupe-SUV Roof-Mounted Rear Aero Wing & Tailgate Ducktail Lip Spoiler!
  // 1. Roof-mounted twin-delta rear aero wing overhanging top of rear glass
  const roofWing = add(sculptedWing(0.64, 0.28, 0.34, 0.038, 0.030, 0.08, 0.022, 12), gloss, 0, 1.525, -1.44);
  roofWing.rotation.x = -0.14;
  roofWing.userData.panel = -1;
  const roofWingGlow = add(sculptedWing(0.62, 0.022, 0.022, 0.012, 0.010, 0.08, 0.022, 10), cyberAccent, 0, 1.545, -1.585);
  roofWingGlow.castShadow = false;
  roofWingGlow.userData.panel = -1;
  // Twin C-pillar vertical aero winglet endplates framing the rear glass
  for (const s of [-1, 1]) {
    const endplate = add(new THREE.BoxGeometry(0.026, 0.22, 0.36), gloss, s * 0.635, 1.44, -1.52);
    endplate.rotation.x = 0.46;
    endplate.rotation.z = -s * 0.22;
    endplate.userData.panel = -1;
  }
  // 2. Performante Rear Tailgate Carbon Ducktail Lip Spoiler (just below rear glass!)
  const ducktail = add(sculptedWing(0.76, 0.20, 0.16, 0.032, 0.024, 0.06, 0.012, 10), gloss, 0, 1.158, -2.26);
  ducktail.rotation.x = 0.16;
  ducktail.userData.panel = PANEL['engine lid'];

  // --- Rear Fascia: Full-Width Lamborghini Y-Tail-Light Visor, URUS // 2077 Plate, Chunky Diffuser & QUAD EXHAUSTS!
  // Chunky black aggressive lower rear diffuser surround
  flat(on('rear').patch([
    [-0.82, 0.565], [-0.56, 0.59], [0.56, 0.59], [0.82, 0.565],
    [0.78, 0.36], [0.56, 0.335], [-0.56, 0.335], [-0.78, 0.36],
  ], 0.004, { round: false, steps: 56 }), black);
  flat(on('rear').ribbon([[-0.76, 0.352], [-0.52, 0.338], [0.52, 0.338], [0.76, 0.352]], 0.014, 0.009, false), cyberAccent);
  // Sculpted trapezoidal rear license plate recess + glowing URUS // 2077 cyber plate
  flat(on('rear').patch([[-0.36, 0.615], [0.36, 0.615], [0.32, 0.775], [-0.32, 0.775]], 0.003, { round: false }), gloss);
  flat(on('rear').label(0, 0.695, 0.56, 0.125, 0.0095), rearPlateMat);
  // Full-width dark gloss Lamborghini rear light-bar housing
  flat(on('rear').patch([
    [-0.85, 0.875], [-0.74, 0.855], [-0.44, 0.885], [0, 0.892], [0.44, 0.885], [0.74, 0.855], [0.85, 0.875],
    [0.855, 0.992], [0.75, 1.015], [0.46, 0.985], [0, 0.980], [-0.46, 0.985], [-0.75, 1.015], [-0.855, 0.992],
  ], 0.004, { round: false, steps: 64 }), gloss);
  flat(on('rear').label(0, 1.036, 0.56, 0.072, 0.008), urusRearBadge);

  // QUAD CYBER EXHAUST TIPS (4 aggressive round chrome/carbon pipes -> 4 exact flame anchors!)
  const exhaustShellPositions: [number, number, number][] = [];
  for (const ex of [-0.68, -0.52, 0.52, 0.68]) {
    const ez = back + 0.04;
    const ey = 0.405;
    add(new THREE.CylinderGeometry(0.056, 0.060, 0.17, 24, 1, true).rotateX(Math.PI / 2), chrome, ex, ey, ez).userData.panel = PANEL['rear bumper'];
    add(new THREE.CylinderGeometry(0.050, 0.050, 0.025, 24).rotateX(Math.PI / 2), black, ex, ey, ez + 0.025).userData.panel = PANEL['rear bumper'];
    // Subtle inner cyber titanium heat ring at tip mouth
    const tipRing = add(new THREE.CylinderGeometry(0.052, 0.052, 0.016, 20, 1, true).rotateX(Math.PI / 2), cyberAccent, ex, ey, ez - 0.076);
    tipRing.castShadow = false;
    tipRing.userData.panel = PANEL['rear bumper'];
    exhaustShellPositions.push([ex, ey, ez - 0.088]);
  }
  // 6 aggressive vertical rear diffuser aero strakes
  for (const x of [-0.81, -0.34, -0.15, 0.15, 0.34, 0.81]) {
    const fin = add(new THREE.BoxGeometry(0.018, 0.145, 0.22), gloss, x, 0.385, back + 0.115);
    fin.userData.panel = PANEL['rear bumper'];
    const finGlow = add(new THREE.BoxGeometry(0.020, 0.012, 0.215), cyberAccent, x, 0.318, back + 0.112);
    finGlow.castShadow = false;
    finGlow.userData.panel = PANEL['rear bumper'];
  }

  // --- Symmetric Left/Right Sculpted Features: Y-Headlights, Side Intakes, Y-Tail Optics, Hex Arch Flares, Coupe DLO, Mirrors
  const mainHeadlightAnchors: (THREE.Vector3 | undefined)[] = [undefined, undefined];
  const innerHeadlightAnchors: (THREE.Vector3 | undefined)[] = [undefined, undefined];
  const tailGlowAnchors: (THREE.Vector3 | undefined)[] = [undefined, undefined];
  const tailRibbonShellPositions: [number, number, number][] = [[-0.835, 0.942, back + 0.08], [0.835, 0.942, back + 0.08]];

  for (const s of [-1, 1]) {
    const idx = s > 0 ? 1 : 0;
    const lamp = mats.headlights[idx];
    const stop = mats.brakeLights[idx];
    const flank = on(s > 0 ? 'left' : 'right');

    // 1. Signature Lamborghini Y-Shaped LED Laser Headlights!
    flat(on('front').patch(mirrorX([
      [0.42, 0.69], [0.54, 0.755], [0.71, 0.80], [0.825, 0.805],
      [0.845, 0.735], [0.79, 0.665], [0.64, 0.645], [0.46, 0.65],
    ], s), 0.004, { round: false, steps: 48 }), gloss);
    // Razor-sharp glowing horizontal Y DRL blade (stem + upper fork + lower fork)
    flat(on('front').ribbon(mirrorX([[0.45, 0.688], [0.61, 0.718], [0.70, 0.736]], s), 0.020, 0.011, false), lamp);
    flat(on('front').ribbon(mirrorX([[0.69, 0.735], [0.765, 0.768], [0.822, 0.792]], s), 0.017, 0.011, false), lamp);
    flat(on('front').ribbon(mirrorX([[0.69, 0.733], [0.76, 0.705], [0.818, 0.682]], s), 0.017, 0.011, false), lamp);
    // Dual laser projector optics nestled cleanly inside the Y forks
    flat(on('front').ring(s * 0.56, 0.738, 0.026, 0, 0.010), lamp);
    flat(on('front').ring(s * 0.77, 0.736, 0.024, 0, 0.010), lamp);
    mainHeadlightAnchors[idx] = on('front').at(s * 0.70, 0.736)?.p;
    innerHeadlightAnchors[idx] = on('front').at(s * 0.54, 0.712)?.p;

    // 2. Twin Aggressive Side Aero Intakes with Glowing Cyan + Cyber-Yellow Accent Blades!
    flat(on('front').patch(mirrorX([
      [0.57, 0.535], [0.82, 0.575], [0.86, 0.44], [0.81, 0.285], [0.55, 0.27],
    ], s), 0.004, { round: false, steps: 40 }), black);
    // Diagonal Lamborghini Y-strut splitting the side intake + glowing accent fangs
    flat(on('front').ribbon(mirrorX([[0.58, 0.41], [0.72, 0.425], [0.835, 0.49]], s), 0.016, 0.010, false), cyberAccent);
    flat(on('front').ribbon(mirrorX([[0.71, 0.42], [0.805, 0.325]], s), 0.013, 0.010, false), cyberYellow);
    // 3D Vertical Corner Splitter Canard Endplate
    const canard = add(new THREE.BoxGeometry(0.024, 0.135, 0.20), gloss, s * 0.875, 0.265, front - 0.16);
    canard.rotation.y = -s * 0.24;
    canard.userData.panel = PANEL['front bumper'];

    // 3. Signature Full-Width Lamborghini Y-Pattern Crimson LED Tail-Light Bar!
    // Main horizontal full-width crimson LED bar (seamless at x=0, left/right crash-independent)
    flat(on('rear').ribbon(mirrorX([[0, 0.936], [0.28, 0.936], [0.54, 0.938], [0.68, 0.942]], s), 0.024, 0.011, false), stop);
    // Iconic outer Y-arms flaring toward the rear haunches
    flat(on('rear').ribbon(mirrorX([[0.67, 0.942], [0.755, 0.974], [0.838, 0.996]], s), 0.022, 0.011, false), stop);
    flat(on('rear').ribbon(mirrorX([[0.67, 0.940], [0.755, 0.908], [0.835, 0.886]], s), 0.022, 0.011, false), stop);
    // Secondary inner Y-chevrons for unmistakable Lamborghini triple-Y signature
    flat(on('rear').ribbon(mirrorX([[0.46, 0.940], [0.535, 0.972]], s), 0.015, 0.010, false), stop);
    flat(on('rear').ribbon(mirrorX([[0.46, 0.936], [0.535, 0.904]], s), 0.015, 0.010, false), stop);
    // Crisp white-cyan reverse lamp bars tucked along bottom visor edge
    flat(on('rear').patch(mirrorX([[0.52, 0.868], [0.68, 0.866], [0.67, 0.886], [0.53, 0.888]], s), 0.008, { round: false, rings: 2 }), mats.reverseLights);
    // Rear bumper corner vertical exhaust/air extraction vents
    flat(on('rear').patch(mirrorX([[0.77, 0.78], [0.86, 0.75], [0.84, 0.59], [0.76, 0.61]], s), 0.004, { round: false, rings: 2 }), black);
    tailGlowAnchors[idx] = on('rear').at(s * 0.44, 0.94)?.p;
    const cornerHit = on('rear').at(s * 0.835, 0.942)?.p;
    if (cornerHit) tailRibbonShellPositions[idx] = [cornerHit.x, cornerHit.y, cornerHit.z - 0.025];

    // 4. Side Coupe-SUV Glazing (DLO) with Lamborghini Hexagonal Rear Quarter Window & Gloss B/C Pillars
    const sideCabin = cabinSide.get(s > 0 ? 'left' : 'right')!;
    flat(sideCabin.patch([
      [0.92, 1.13], [0.22, 1.145], [-0.52, 1.17], [-1.18, 1.20], [-1.62, 1.245],
      [-1.50, 1.35], [-1.12, 1.46], [-0.55, 1.53], [0.05, 1.545], [0.36, 1.50], [0.70, 1.31],
    ], 0.005, { round: false, rings: 8, steps: 72 }), sideGlass);
    // Sleek gloss-black B-pillar & angled C-pillar dividing front/rear doors and hexagonal quarter window!
    flat(sideCabin.ribbon([[-0.06, 1.14], [-0.14, 1.55]], 0.072, 0.008, false), gloss);
    flat(sideCabin.ribbon([[-0.98, 1.18], [-1.14, 1.48]], 0.065, 0.008, false), gloss);

    // 5. Flank: 4-Door Shut Lines, Flush Handles, Signature Urus Front-Fender Diagonal Vent & Carbon Rocker Skirts
    flat(flank.ribbon([[1.00, 1.04], [1.02, 0.70], [0.98, 0.28], [-0.04, 0.26], [-0.08, 0.72], [-0.08, 1.09]], 0.0055, 0.002, false), gap);
    flat(flank.ribbon([[-0.08, 1.09], [-0.08, 0.72], [-0.04, 0.26], [-0.88, 0.28], [-1.02, 0.68], [-0.94, 1.11]], 0.0055, 0.002, false), gap);
    // Flush aerodynamic door handles (front & rear doors)
    for (const hz of [0.16, -0.68]) {
      flat(flank.patch([[hz, 0.91], [hz - 0.20, 0.918], [hz - 0.20, 0.952], [hz, 0.944]], 0.011, { round: false, rings: 2 }), gloss);
    }
    // Iconic Urus diagonal front-fender Y-air extractor behind front wheel + glowing accent bar + cyber-tri emblem
    flat(flank.patch([[1.02, 0.94], [0.94, 0.95], [0.87, 0.68], [0.96, 0.66]], 0.005, { round: false, rings: 2 }), black);
    flat(flank.ribbon([[0.99, 0.92], [0.92, 0.69]], 0.014, 0.008, false), cyberAccent);
    const badgeMats = [cyberAccent, cyberYellow, cyberMagenta];
    for (let i = 0; i < 3; i++) {
      const bz = 0.84 - i * 0.036;
      flat(flank.patch([[bz, 0.97], [bz - 0.034, 0.972], [bz - 0.034, 0.992], [bz, 0.990]], 0.005, { round: false, rings: 1, steps: 12 }), badgeMats[i]);
    }
    // Muscular carbon side skirt + glowing livery-accent neon sill blade!
    flat(flank.ribbon([[1.00, 0.255], [0.02, 0.248], [-0.96, 0.255]], 0.075, 0.005, false), black);
    flat(flank.ribbon([[0.98, 0.305], [0.02, 0.296], [-0.94, 0.305]], 0.019, 0.009, false), cyberAccent);

    // 6. Signature Matte-Carbon Hexagonal Wheel-Arch Flares hugging all 4 trapezoidal arches!
    for (const a of arches) {
      const baseSill = sill(a.z);
      const flareR = a.rx + 0.044;
      const flareTop = a.topY + 0.044;
      const rise = flareTop - baseSill;
      const flarePts: Point[] = [
        [a.z - flareR * 0.97, baseSill + 0.06],
        [a.z - flareR * 0.84, baseSill + rise * 0.44],
        [a.z - flareR * 0.62, baseSill + rise * 0.82],
        [a.z - flareR * 0.46, flareTop - 0.022],
        [a.z, flareTop],
        [a.z + flareR * 0.46, flareTop - 0.022],
        [a.z + flareR * 0.62, baseSill + rise * 0.82],
        [a.z + flareR * 0.84, baseSill + rise * 0.44],
        [a.z + flareR * 0.97, baseSill + 0.06],
      ];
      flat(flank.ribbon(flarePts, 0.062, 0.012, false), black);
    }

    // 7. Sculpted Angular Lamborghini Wing Mirrors
    const mirror = add(sculptedWing(0.095, 0.145, 0.095, 0.075, 0.042, 0.032, 0.014, 4), paint, s * 1.035, 1.155, 0.72);
    mirror.rotation.y = -s * 0.22;
    const mirrorGlass = add(new THREE.BoxGeometry(0.14, 0.055, 0.008), gloss, s * 1.035, 1.155, 0.652);
    mirrorGlass.rotation.y = -s * 0.22;
    const mirrorArm = add(new THREE.BoxGeometry(0.16, 0.028, 0.062), gloss, s * 0.94, 1.095, 0.75);
    mirrorArm.rotation.z = s * 0.42;
    for (const m of [mirror, mirrorGlass, mirrorArm]) m.userData.panel = PANEL[s > 0 ? 'left mirror' : 'right mirror'];

    // 8. Deep Dark Wheel-Well Arch Liners (wide enough for 325-section 23" SUV tires!)
    for (const a of arches) {
      add(new THREE.CylinderGeometry(a.rx + 0.012, a.rx + 0.012, 0.50, 40, 1, true, 0, Math.PI).rotateZ(Math.PI / 2), liner, s * (a.halfTrack - 0.05), a.axle + 0.02, a.z);
    }
  }

  // --- Solid Underbody Chassis Floor (eliminates daylight bleed under high-clearance SUV)
  for (const a of arches) add(new THREE.BoxGeometry(1.18, 0.54, 0.96, 6, 1, 6), black, 0, 0.56, a.z);
  add(new THREE.BoxGeometry(1.26, 0.50, 4.35, 6, 1, 24), black, 0, 0.48, 0.02);
  add(new THREE.BoxGeometry(1.82, 0.48, 1.98, 6, 1, 14), black, 0, 0.47, 0.04);

  // --- Internal Crash Structure (bumper beams, twin-turbo V8 block, radiator, door beams)
  const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) => add(new THREE.BoxGeometry(w, h, d, 6, 2, 2), mat, x, y, z);
  box(1.36, 0.14, 0.07, metal, 0, 0.50, front - 0.18);
  box(0.98, 0.36, 0.07, black, 0, 0.44, front - 0.28);
  box(0.76, 0.34, 0.62, metal, 0, 0.74, 1.64); // 4.0L V8 Twin-Turbo block under the hood!
  box(1.36, 0.14, 0.07, metal, 0, 0.54, back + 0.18);
  for (const s of [-1, 1]) {
    box(0.11, 0.12, 0.78, metal, s * 0.50, 0.50, 2.02);
    box(0.11, 0.12, 0.66, metal, s * 0.50, 0.54, -2.02);
    box(0.04, 0.09, 1.68, metal, s * 0.92, 0.56, 0.02);
  }

  return {
    front,
    back,
    mainHeadlightAnchors,
    innerHeadlightAnchors,
    tailGlowAnchors,
    exhaustShellPositions,
    tailRibbonShellPositions,
    headlightSpotPos: [0, 0.80, front - 0.04],
    headlightSpotTarget: [0, -0.06, front + 20.5],
    brakeLightPos: [0, 0.74, back - 0.20],
    panelAt: urusPanelAt,
    hideInCockpit: (x, y, z) => y > 1.042 && z > -1.35 && z < 1.11 - 0.34 * x * x && Math.abs(x) < 0.88,
    windowProbes: [[0, 1.32, 0.86], [0, 1.32, -1.78], [0.80, 1.32, -0.10], [-0.80, 1.32, -0.10]],
    lampProbeX: 0.72,
    lampProbeY: 0.18,
    headlightProbeZ: front - 0.24,
    brakeProbeZ: back + 0.20,
    tailGlowWidth: 1.54,
    tailGlowHeight: 0.40,
    underglowWidth: 5.3,
    underglowLength: 7.9,
    underglowZCenter: 0.02,
    discRadius: 0.215,
    ownedMaterials,
    ownedTextures,
  };
}

export class CarModel {
  readonly carId: CarModelId;
  /** Moves with the sprung body */
  readonly body = new THREE.Group();
  readonly root = new THREE.Group();
  /** Parts torn off, in world axes */
  readonly loose = new THREE.Group();
  /** Exact exhaust pipe tip positions in car-root (CG) local space (2 on Alpine, 4 quad on Urus). */
  readonly exhaustLocalPositions: readonly [number, number, number][];
  /** Exact left/right outer rear LED tail-light bar corners in car-root (CG) local space [right, left]. */
  readonly tailRibbonLocalPositions: readonly [number, number, number][];
  /** Sculpted 3D animated 1st-person cockpit (hidden in 3rd-person -> 0 draw calls, 0 CPU!). */
  readonly cockpit: Cockpit;
  /** Exact left-hand driver-eye anchor in car-root (CG) local space (`+X` left, `+Y` up, `+Z` forward). */
  readonly driverEyeLocal: readonly [number, number, number];

  private readonly shown = new Map<LoosePart, THREE.Object3D>();
  private readonly wheels: { hub: THREE.Group; spin: THREE.Group; tyre: THREE.Mesh; whole: THREE.BufferGeometry; torn?: THREE.BufferGeometry }[] = [];
  private readonly deformer: Deformer;
  private readonly paintMat: THREE.MeshPhysicalMaterial;
  private readonly accentMat: THREE.MeshStandardMaterial;
  private readonly cockpitSplitMeshes: { mesh: THREE.Mesh; exteriorIndexCount: number }[] = [];
  /** Right (0), left (1) */
  private readonly brakeLights: THREE.MeshStandardMaterial[];
  private readonly headlights: THREE.MeshStandardMaterial[];
  private readonly headlightFlares: THREE.Mesh[];
  private readonly headlightFlareMat: THREE.MeshBasicMaterial;
  private readonly headlightBeams: THREE.Mesh[];
  private readonly headlightBeamMat: THREE.ShaderMaterial;
  private readonly brakeGlows: THREE.Mesh[];
  private readonly brakeGlowMats: THREE.MeshBasicMaterial[];
  private readonly brakeRotorMats: THREE.MeshStandardMaterial[];
  private readonly headlightSpot: THREE.SpotLight;
  private readonly brakePointLight: THREE.PointLight;
  private readonly underglow: THREE.Mesh;
  private readonly underglowMat: THREE.ShaderMaterial;
  private readonly underglowUniforms: UnderglowUniforms;
  private readonly underglowZCenter: number;
  /** Windscreen, rear window, side windows, each with the point that decides when it shatters */
  private readonly windows: { material: THREE.MeshPhysicalMaterial; at: THREE.Vector3 }[];
  private readonly reverseLights: THREE.MeshStandardMaterial;
  private readonly brakeBroken = [false, false];
  private readonly headlightBroken = [false, false];
  private readonly lampProbeX: number;
  private readonly lampProbeY: number;
  private readonly headlightProbeZ: number;
  private readonly brakeProbeZ: number;
  private readonly lampPt = new THREE.Vector3();
  private readonly lampOff = new THREE.Vector3();

  // Reactive underglow smoothing state (zero per-frame allocations)
  private underglowDrift = 0;
  private underglowBoost = 0;
  private underglowBrake = 0;
  private underglowPhase = 0;
  private liveryId = 0;
  private atmosphere: CarAtmosphereMode = 'night';
  private _cockpitView = false;
  private lastBrake = 0;
  private disposed = false;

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
    caliper: THREE.MeshStandardMaterial;
  };
  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();
  private readonly ownedMaterials = new Set<THREE.Material>();
  private readonly ownedTextures = new Set<THREE.Texture>();

  constructor(private readonly car: Vehicle, carId?: CarModelId) {
    this.carId = carId ?? (car.spec.mass > 1600 ? 'urus' : 'alpine');
    const { spec } = car;
    const glowTex = createGlowTexture(); // Shared singleton — NEVER disposed by CarModel!

    // Stealth Cyber Bodywork (live-swappable across CAR_LIVERIES via setLivery)
    const defaultLivery = CAR_LIVERIES[0];
    const paint = enhanceCarPaint(new THREE.MeshPhysicalMaterial({
      color: defaultLivery.paint,
      metalness: defaultLivery.metalness,
      roughness: defaultLivery.roughness,
      clearcoat: 1,
      clearcoatRoughness: defaultLivery.clearcoatRoughness,
      side: THREE.DoubleSide,
    }));
    this.paintMat = paint;

    const windowMats = [0, 1, 2, 3].map(() =>
      enhanceCarGlass(new THREE.MeshPhysicalMaterial({
        color: 0x091620,
        metalness: 0.25,
        roughness: 0.04,
        clearcoat: 1,
        transparent: true,
        opacity: 1,
        depthWrite: true,
        side: THREE.DoubleSide,
      })),
    );
    const black = new THREE.MeshStandardMaterial({ color: 0x090b11, roughness: 0.72 });
    const liner = new THREE.MeshStandardMaterial({ color: 0x05070c, roughness: 0.95, side: THREE.DoubleSide });
    const chrome = new THREE.MeshStandardMaterial({ color: 0x90a6bc, metalness: 1, roughness: 0.22 });
    const cyberAccent = new THREE.MeshStandardMaterial({
      color: defaultLivery.accentBase,
      emissive: defaultLivery.accent,
      emissiveIntensity: defaultLivery.accentIntensity,
      roughness: 0.18,
      metalness: 0.3,
    });
    this.accentMat = cyberAccent;
    const cyberYellow = new THREE.MeshStandardMaterial({
      color: 0x332d00,
      emissive: 0xfcee0a,
      emissiveIntensity: 1.85,
      roughness: 0.22,
    });
    const cyberMagenta = new THREE.MeshStandardMaterial({
      color: 0x320416,
      emissive: 0xff2a6d,
      emissiveIntensity: 1.9,
      roughness: 0.22,
    });
    const gap = new THREE.MeshStandardMaterial({ color: 0x040812, roughness: 0.8 });
    const gloss = new THREE.MeshPhysicalMaterial({ color: 0x070a12, metalness: 0.22, roughness: 0.1, clearcoat: 1 });
    const metal = new THREE.MeshStandardMaterial({ color: 0x6f7b8a, metalness: 0.85, roughness: 0.42 });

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

    for (const m of [
      paint, ...windowMats, black, liner, chrome, cyberAccent, cyberYellow, cyberMagenta,
      gap, gloss, metal, ...this.brakeLights, this.reverseLights, ...this.headlights,
    ]) {
      this.ownedMaterials.add(m);
    }

    // Build sculpted vehicle shell (`y = 0` on road, shifted by `-spec.cgHeight` in `this.body`)
    const shell = new THREE.Group();
    shell.position.y = -spec.cgHeight;
    this.body.add(shell);

    const shellMats: ShellMaterials = {
      paint,
      windows: windowMats,
      black,
      liner,
      chrome,
      cyberAccent,
      cyberYellow,
      cyberMagenta,
      gap,
      gloss,
      metal,
      brakeLights: this.brakeLights,
      reverseLights: this.reverseLights,
      headlights: this.headlights,
    };
    const built = this.carId === 'urus' ? buildUrusShell(car, shell, shellMats) : buildAlpineShell(car, shell, shellMats);
    for (const m of built.ownedMaterials) this.ownedMaterials.add(m);
    for (const t of built.ownedTextures) this.ownedTextures.add(t);

    // Clamp crash-detection probes cleanly inside actual bodywork node bounds so breakParts() always fires accurately
    car.bodywork.ensureBounds();
    const bw = car.bodywork;
    const clampX = (x: number) => Math.sign(x) * Math.min(Math.abs(x), Math.max(0.35, bw.maxX - 0.12));
    const clampY = (y: number) => clamp(y, bw.minY + 0.08, bw.maxY - 0.06);
    const clampZ = (z: number) => clamp(z, bw.minZ + 0.14, bw.maxZ - 0.14);

    this.windows = built.windowProbes.map(([wx, wy, wz], i) => ({
      material: windowMats[i],
      at: new THREE.Vector3(clampX(wx), clampY(wy - spec.cgHeight), clampZ(wz)),
    }));
    this.lampProbeX = Math.min(built.lampProbeX, Math.max(0.45, bw.maxX - 0.12));
    this.lampProbeY = clampY(built.lampProbeY);
    this.headlightProbeZ = clampZ(built.headlightProbeZ);
    this.brakeProbeZ = clampZ(built.brakeProbeZ);

    // Export exact zero-alloc effect anchors in car-root (CG) local space (`y = shellY - spec.cgHeight`)
    this.exhaustLocalPositions = built.exhaustShellPositions.map(
      ([x, y, z]): [number, number, number] => [x, y - spec.cgHeight, z],
    );
    this.tailRibbonLocalPositions = built.tailRibbonShellPositions.map(
      ([x, y, z]): [number, number, number] => [x, y - spec.cgHeight, z],
    );

    // Merge shell bodywork by material + bind to crash Deformer
    this.deformer = new Deformer(car.bodywork, spec.cgHeight);
    for (const part of merged(shell.children as THREE.Mesh[], built.panelAt, built.hideInCockpit)) {
      part.matrixAutoUpdate = false;
      part.updateMatrix();
      shell.add(part);
      this.ownedGeometries.add(part.geometry);
      this.deformer.bind(part, part.userData.owners);
      if (typeof part.userData.exteriorIndexCount === 'number') {
        this.cockpitSplitMeshes.push({ mesh: part, exteriorIndexCount: part.userData.exteriorIndexCount });
      }
    }

    // Mount sculpted 3D 1st-person cockpit directly inside shell (inherits roll/pitch/suspension; 0 cost in 3rd-person!)
    this.cockpit = new Cockpit(car, this.carId);
    this.cockpit.setLiveryAccent(defaultLivery.accent);
    shell.add(this.cockpit.group);
    const [eyeX, eyeShellY, eyeZ] = this.cockpit.driverEyeShell;
    this.driverEyeLocal = [eyeX, eyeShellY - spec.cgHeight, eyeZ];

    // --- Non-deforming Cyberpunk light optics attached to shell (AFTER merged() + deformer.bind())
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
    const beamLength = this.carId === 'urus' ? 16.0 : 14.0;
    const beamGeo = createHeadlightBeamGeometry(beamLength, 0.08, this.carId === 'urus' ? 1.56 : 1.42);
    const beamMat = createHeadlightBeamMaterial(beamLength);
    this.headlightFlareMat = flareMat;
    this.headlightBeamMat = beamMat;
    this.ownedGeometries.add(beamGeo);
    this.ownedMaterials.add(flareMat);
    this.ownedMaterials.add(beamMat);

    this.headlightFlares = [];
    this.headlightBeams = [];
    this.brakeGlows = [];
    this.brakeGlowMats = [];

    const flareScale = this.carId === 'urus' ? 1.12 : 1.0;
    for (const s of [-1, 1]) {
      const idx = s > 0 ? 1 : 0;
      const mainPt = built.mainHeadlightAnchors[idx] ?? new THREE.Vector3(s * 0.68, 0.72, built.front - 0.14);
      const innerPt = built.innerHeadlightAnchors[idx] ?? new THREE.Vector3(s * 0.48, 0.64, built.front - 0.08);

      const qMain = new THREE.PlaneGeometry(0.64 * flareScale, 0.34 * flareScale);
      qMain.rotateY(s * 0.28);
      qMain.translate(mainPt.x + s * 0.025, mainPt.y, mainPt.z + 0.065);

      const qSide = new THREE.PlaneGeometry(0.38 * flareScale, 0.24 * flareScale);
      qSide.rotateY(s * 0.68);
      qSide.translate(mainPt.x + s * 0.025, mainPt.y, mainPt.z + 0.03);

      const qInner = new THREE.PlaneGeometry(0.48 * flareScale, 0.28 * flareScale);
      qInner.rotateY(s * 0.16);
      qInner.translate(innerPt.x, innerPt.y, innerPt.z + 0.055);

      const flareGeo = mergeGeometries([qMain, qSide, qInner]);
      qMain.dispose();
      qSide.dispose();
      qInner.dispose();
      this.ownedGeometries.add(flareGeo);

      const flareMesh = new THREE.Mesh(flareGeo, flareMat);
      flareMesh.castShadow = false;
      flareMesh.receiveShadow = false;
      flareMesh.matrixAutoUpdate = false;
      flareMesh.updateMatrix();
      shell.add(flareMesh);
      this.headlightFlares[idx] = flareMesh;

      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.set(mainPt.x * 0.94, mainPt.y - 0.01, mainPt.z + 0.04);
      beam.rotation.set(this.carId === 'urus' ? 0.024 : 0.016, s * 0.02, 0);
      beam.castShadow = false;
      beam.receiveShadow = false;
      beam.matrixAutoUpdate = false;
      beam.updateMatrix();
      shell.add(beam);
      this.headlightBeams[idx] = beam;

      const tailPt = built.tailGlowAnchors[idx] ?? new THREE.Vector3(s * 0.42, 0.90, built.back - 0.01);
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
      this.ownedMaterials.add(tailGlowMat);
      const tailGlowGeo = new THREE.PlaneGeometry(built.tailGlowWidth, built.tailGlowHeight);
      tailGlowGeo.rotateY(Math.PI - s * 0.12);
      tailGlowGeo.translate(tailPt.x, tailPt.y, tailPt.z - 0.036);
      this.ownedGeometries.add(tailGlowGeo);

      const tailGlow = new THREE.Mesh(tailGlowGeo, tailGlowMat);
      tailGlow.castShadow = false;
      tailGlow.receiveShadow = false;
      tailGlow.matrixAutoUpdate = false;
      tailGlow.updateMatrix();
      shell.add(tailGlow);
      this.brakeGlows[idx] = tailGlow;
      this.brakeGlowMats[idx] = tailGlowMat;
    }

    // Single dynamic non-shadow SpotLight mounted on nose (target parented to shell -> 0 per-frame allocs!)
    this.headlightSpot = new THREE.SpotLight(0xdff6ff, HEADLIGHT_SPOT_FULL_NIGHT, 72, 0.72, 0.86, 1.55);
    this.headlightSpot.castShadow = false;
    this.headlightSpot.position.set(...built.headlightSpotPos);
    this.headlightSpot.target.position.set(...built.headlightSpotTarget);
    shell.add(this.headlightSpot, this.headlightSpot.target);
    this.headlightSpot.matrixAutoUpdate = false;
    this.headlightSpot.updateMatrix();
    this.headlightSpot.target.matrixAutoUpdate = false;
    this.headlightSpot.target.updateMatrix();

    // Brake-only non-shadow rear crimson PointLight (always visible=true -> 0 mid-drive shader recompiles)
    this.brakePointLight = new THREE.PointLight(0xff1448, 0, 7.0, 1.75);
    this.brakePointLight.castShadow = false;
    this.brakePointLight.position.set(...built.brakeLightPos);
    shell.add(this.brakePointLight);
    this.brakePointLight.matrixAutoUpdate = false;
    this.brakePointLight.updateMatrix();

    shell.matrixAutoUpdate = false;
    shell.updateMatrix();
    this.body.matrixAutoUpdate = false;
    this.body.updateMatrix();
    this.root.add(this.body);

    // Reactive Color-Shifting Neon Underglow ground projection plane
    this.underglowZCenter = built.underglowZCenter;
    const ug = createReactiveUnderglowMaterial(built.underglowWidth, built.underglowLength);
    this.underglowMat = ug.material;
    this.underglowUniforms = ug.uniforms;
    const ugGeo = createReactiveUnderglowGeometry(built.underglowWidth, built.underglowLength);
    this.ownedGeometries.add(ugGeo);
    this.ownedMaterials.add(this.underglowMat);

    this.underglow = new THREE.Mesh(ugGeo, this.underglowMat);
    this.underglow.position.set(0, -spec.cgHeight + 0.025, this.underglowZCenter);
    this.underglow.castShadow = false;
    this.underglow.receiveShadow = false;
    this.underglow.frustumCulled = false;
    this.underglow.renderOrder = 1;
    this.root.add(this.underglow);

    // --- Wheels & Per-Wheel Glowing Ventilated Brake Discs
    const cyberAlloyTex = createCyberAlloyTextures();
    const brakeRotorTex = createBrakeRotorTextures();
    this.ownedTextures.add(cyberAlloyTex.map);
    this.ownedTextures.add(cyberAlloyTex.emissiveMap);
    this.ownedTextures.add(brakeRotorTex.map);
    this.ownedTextures.add(brakeRotorTex.emissiveMap);

    this.wheelMaterials = {
      rubber: new THREE.MeshStandardMaterial({ color: 0x12141a, roughness: 0.9, side: THREE.DoubleSide }),
      alloy: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: cyberAlloyTex.map,
        emissive: defaultLivery.rimGlow,
        emissiveMap: cyberAlloyTex.emissiveMap,
        emissiveIntensity: 2.15,
        metalness: 0.72,
        roughness: 0.32,
        side: THREE.DoubleSide,
      }),
      caliper: new THREE.MeshStandardMaterial({
        color: defaultLivery.caliper,
        emissive: defaultLivery.caliperEmissive,
        emissiveIntensity: 0.72,
        metalness: 0.35,
        roughness: 0.28,
      }),
    };
    this.ownedMaterials.add(this.wheelMaterials.rubber);
    this.ownedMaterials.add(this.wheelMaterials.alloy);
    this.ownedMaterials.add(this.wheelMaterials.caliper);

    this.brakeRotorMats = car.wheels.map(() => {
      const rotorMat = new THREE.MeshStandardMaterial({
        color: 0xbec7d4,
        map: brakeRotorTex.map,
        emissive: 0xff3b08,
        emissiveMap: brakeRotorTex.emissiveMap,
        emissiveIntensity: 0,
        metalness: 0.88,
        roughness: 0.34,
      });
      this.ownedMaterials.add(rotorMat);
      return rotorMat;
    });

    for (let i = 0; i < car.wheels.length; i++) {
      const w = car.wheels[i];
      const hub = new THREE.Group();
      const spin = new THREE.Group();
      hub.add(spin);
      const rubber = this.buildWheel(spin, hub, w.axle.tire, w.side, built.discRadius, this.brakeRotorMats[i]);
      for (const part of [hub, spin]) {
        const meshes = merged(part.children.filter((c) => c !== spin) as THREE.Mesh[], built.panelAt);
        for (const m of meshes) {
          m.matrixAutoUpdate = false;
          m.updateMatrix();
          this.ownedGeometries.add(m.geometry);
        }
        part.add(...meshes);
      }
      this.body.add(hub);
      const tyre = spin.children.find((c) => (c as THREE.Mesh).material === rubber) as THREE.Mesh;
      this.wheels.push({ hub, spin, tyre, whole: tyre.geometry });
    }

    // Default to Deep Night high-beam & vivid cyber glow tuning
    this.setAtmosphere('night');
  }

  get livery(): number {
    return this.liveryId;
  }

  get atmosphereMode(): CarAtmosphereMode {
    return this.atmosphere;
  }

  get cockpitView(): boolean {
    return this._cockpitView;
  }

  /**
   * Toggle 1st-person cockpit interior visibility and crystal-clear windshield glass
   * (zero shader recompiles, zero extra draw calls in 3rd-person!).
   */
  setCockpitView(active: boolean): void {
    const next = Boolean(active);
    if (this._cockpitView === next) return;
    this._cockpitView = next;
    this.cockpit.setVisible(next);

    // Hide exterior cabin glasshouse & hidden cabin-top skin deck in 1st-person; restore full shell in 3rd-person
    for (let i = 0; i < this.cockpitSplitMeshes.length; i++) {
      const entry = this.cockpitSplitMeshes[i];
      entry.mesh.geometry.setDrawRange(0, next ? entry.exteriorIndexCount : Infinity);
    }

    // Switch cabin glazing cleanly between ultra-clear rain-night windshield (1st-person) and dark cyber-visor (3rd-person)
    for (let i = 0; i < this.windows.length; i++) {
      const mat = this.windows[i].material;
      if (next) {
        mat.opacity = mat.flatShading ? 0.18 : 0.08;
        mat.depthWrite = false;
        mat.envMapIntensity = 0.50;
      } else {
        mat.opacity = 1.0;
        mat.depthWrite = true;
        mat.envMapIntensity = 2.15;
      }
    }

    // Prime steering wheel & animated gauges immediately so the first cockpit frame is live!
    if (next) this.cockpit.update(this.car, this.lastBrake, 0);
  }

  /** Instant zero-allocation, zero-recompile atmosphere tuning for Deep Night vs Neon Dusk. */
  setAtmosphere(mode: CarAtmosphereMode): void {
    this.atmosphere = mode;
    const isNight = mode === 'night';

    // Dynamic non-shadow high-beam laser headlight SpotLight throw & punch
    this.headlightSpot.color.setHex(isNight ? 0xdff6ff : 0xd2f6ff);
    this.headlightSpot.distance = isNight ? 72 : 62;
    this.headlightSpot.angle = isNight ? 0.72 : 0.68;
    this.headlightSpot.penumbra = isNight ? 0.86 : 0.90;
    this.headlightSpot.decay = isNight ? 1.55 : 1.65;
    this.syncHeadlightIntensities();

    // Volumetric headlight beam cones & front laser optic flares
    this.headlightBeamMat.uniforms.uOpacity.value = isNight ? HEADLIGHT_BEAM_OPACITY_NIGHT : HEADLIGHT_BEAM_OPACITY_DUSK;
    this.headlightFlareMat.opacity = isNight ? 0.96 : 0.86;

    // Vivid glowing LED rim rings, calipers & livery neon body accents
    const liv = CAR_LIVERIES[this.liveryId] ?? CAR_LIVERIES[0];
    this.accentMat.emissiveIntensity = liv.accentIntensity * (isNight ? 1.18 : 1.0);
    this.wheelMaterials.alloy.emissiveIntensity = isNight ? 2.65 : 2.15;
    this.wheelMaterials.caliper.emissiveIntensity = isNight ? 0.96 : 0.72;
  }

  private syncHeadlightIntensities(): void {
    const isNight = this.atmosphere === 'night';
    const lampEmissive = isNight ? 4.1 : 3.4;
    let intactHeadlights = 0;
    for (let i = 0; i < this.headlights.length; i++) {
      const broken = this.headlightBroken[i];
      if (!broken) intactHeadlights++;
      this.headlights[i].emissiveIntensity = broken ? 0 : lampEmissive;
    }
    const full = isNight ? HEADLIGHT_SPOT_FULL_NIGHT : HEADLIGHT_SPOT_FULL_DUSK;
    const half = isNight ? HEADLIGHT_SPOT_HALF_NIGHT : HEADLIGHT_SPOT_HALF_DUSK;
    this.headlightSpot.intensity = intactHeadlights === 2 ? full : intactHeadlights === 1 ? half : 0;
  }

  /** Instant zero-allocation, zero-recompile livery switch across all 5 Cyberpunk 2077 palettes. */
  setLivery(id: number): void {
    const n = CAR_LIVERIES.length;
    const idx = ((Math.floor(id) % n) + n) % n;
    const liv = CAR_LIVERIES[idx];
    this.liveryId = liv.id;
    this.paintMat.color.setHex(liv.paint);
    this.paintMat.metalness = liv.metalness;
    this.paintMat.roughness = liv.roughness;
    this.paintMat.clearcoatRoughness = liv.clearcoatRoughness;
    this.accentMat.color.setHex(liv.accentBase);
    this.accentMat.emissive.setHex(liv.accent);
    this.accentMat.emissiveIntensity = liv.accentIntensity * (this.atmosphere === 'night' ? 1.18 : 1.0);
    this.wheelMaterials.caliper.color.setHex(liv.caliper);
    this.wheelMaterials.caliper.emissive.setHex(liv.caliperEmissive);
    this.wheelMaterials.alloy.emissive.setHex(liv.rimGlow);
    this.cockpit.setLiveryAccent(liv.accent);
  }

  private buildWheel(
    spin: THREE.Group,
    hub: THREE.Group,
    { radius: r, rimRadius: rim, width }: TireSpec,
    side: number,
    discR: number,
    rotorMat: THREE.MeshStandardMaterial,
  ) {
    const { rubber, alloy, caliper: caliperMat } = this.wheelMaterials;
    const h = width / 2;
    const isUrus = this.carId === 'urus';
    // Lathe runs around Y; rotate so the axle is X.
    const lathe = (pts: Point[]) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 56).rotateZ(-Math.PI / 2);
    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D) => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    // Tire profile
    mesh(lathe([[rim, -h * 0.9], [r * 0.86, -h * 1.03], [r * 0.96, -h * 0.95], [r, -h * 0.76], [r, h * 0.76], [r * 0.96, h * 0.95], [r * 0.86, h * 1.03], [rim, h * 0.9]]), rubber, spin);
    // Matte carbon rim barrel (UV locked in left half of atlas -> 0 glow)
    mesh(setConstantUV(lathe([[rim, -h * 0.9], [rim * 0.925, -h * 0.7], [rim * 0.925, h * 0.7], [rim, h * 0.92]]), 0.2, 0.5), alloy, spin);

    // Glowing cyber outer LED rim ring (UV in right half of alloy atlas -> 0 extra draw calls!)
    const lipOut = side * h * 0.94;
    const lipIn = side * h * 0.88;
    const cyberRimRing = lathe([
      [rim * 0.915, lipIn],
      [rim * 0.915, lipOut],
      [rim * 0.988, lipOut],
      [rim * 0.988, lipIn],
    ]);
    const ringUv = cyberRimRing.attributes.uv;
    for (let i = 0; i < ringUv.count; i++) {
      ringUv.setXY(i, 0.58 + 0.38 * ringUv.getX(i), 0.5);
    }
    mesh(cyberRimRing, alloy, spin);

    const addStrut = (from: THREE.Vector3, to: THREE.Vector3, thickX: number, thickW: number) => {
      const spoke = mesh(setConstantUV(new THREE.BoxGeometry(thickX, from.distanceTo(to), thickW), 0.2, 0.5), alloy, spin);
      spoke.position.copy(from).add(to).multiplyScalar(0.5);
      spoke.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
    };

    if (isUrus) {
      // Massive 23" Deep-Concave Angular Lamborghini Y-Spoke Turbine Wheels!
      const xHub = side * h * 0.54;
      const xFork = side * h * 0.69;
      const xRim = side * h * 0.85;
      const at3 = (x: number, radius: number, angle: number) => new THREE.Vector3(x, Math.cos(angle) * radius, Math.sin(angle) * radius);
      for (let i = 0; i < 5; i++) {
        const mid = (i / 5) * Math.PI * 2;
        const inner = at3(xHub, 0.056, mid);
        const fork = at3(xFork, rim * 0.44, mid);
        addStrut(inner, fork, 0.032, 0.038);
        for (const o of [-1, 1]) {
          const tip = at3(xRim, rim * 0.95, mid + o * 0.305);
          addStrut(fork, tip, 0.028, 0.028);
        }
      }
      // Sculpted hexagonal center-lock hub cap
      const cap = mesh(setConstantUV(new THREE.CylinderGeometry(0.064, 0.072, 0.048, 6).rotateZ(-side * Math.PI / 2), 0.2, 0.5), alloy, spin);
      cap.position.x = side * h * 0.62;
    } else {
      // Alpine A110-2077 5 split matte-carbon spokes
      for (let i = 0; i < 5; i++) {
        for (const o of [-1, 1]) {
          const mid = (i / 5) * Math.PI * 2;
          const at = (radius: number, angle: number) => new THREE.Vector3(side * h * 0.72, Math.cos(angle) * radius, Math.sin(angle) * radius);
          addStrut(at(0.04, mid + o * 0.3), at(rim * 0.955, mid + o * 0.2), 0.026, 0.027);
        }
      }
      const cap = mesh(setConstantUV(new THREE.CylinderGeometry(0.052, 0.06, 0.04, 20).rotateZ(-side * Math.PI / 2), 0.2, 0.5), alloy, spin);
      cap.position.x = side * h * 0.76;
    }

    // Ventilated cross-drilled glowing brake rotor positioned cleanly behind the spokes!
    const rotorX = side * h * (isUrus ? 0.36 : 0.34);
    const rotor = mesh(new THREE.CylinderGeometry(discR, discR, isUrus ? 0.032 : 0.026, 40).rotateZ(Math.PI / 2), rotorMat, spin);
    rotor.position.x = rotorX;

    // High-contrast oversized neon brake caliper wrapping the outer rotor arc (non-spinning on hub)
    const caliper = mesh(
      isUrus ? new THREE.BoxGeometry(0.088, 0.20, 0.098) : new THREE.BoxGeometry(0.07, 0.15, 0.08),
      caliperMat,
      hub,
    );
    caliper.position.set(rotorX + side * 0.008, 0.02, -discR * 0.84);
    return rubber;
  }

  /** Zero-allocation per-frame vehicle visual update. */
  update(brake: number, dt = 0) {
    const { car, wheels, brakeRotorMats } = this;
    this.root.position.copy(car.position);
    this.root.quaternion.copy(car.orientation);
    const carWheels = car.wheels;
    const dmgWheels = car.damage.wheels;
    const brakeHeat = car.brakeHeat;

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

      // Glowing red-hot ventilated brake disc driven live by `car.brakeHeat[i]`
      const rotorMat = brakeRotorMats[i];
      const heat = clamp(brakeHeat[i], 0, 1);
      if (heat > 0.02) {
        const glow = heat * heat;
        rotorMat.emissiveIntensity = glow * 5.2;
        // Deep cherry-red (#ff2906) -> blazing molten orange-amber (#ff6a14) at peak heat
        rotorMat.emissive.setRGB(1.0, 0.16 + 0.28 * heat, 0.02 + 0.06 * glow);
      } else if (rotorMat.emissiveIntensity !== 0) {
        rotorMat.emissiveIntensity = 0;
      }
    }

    if (this.deformer.update()) this.breakParts();
    this.showLoose();

    // Tail-light LED blade + additive halos + brake-only crimson road wash PointLight
    const isNight = this.atmosphere === 'night';
    const brakeAmt = smoothstep(0, 0.1, brake);
    const brakeIntensity = (isNight ? 2.45 : 1.9) + (isNight ? 4.3 : 3.8) * brakeAmt;
    const glowOpacity = (isNight ? 0.54 : 0.44) + (isNight ? 0.46 : 0.56) * brakeAmt;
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
    this.brakePointLight.intensity = intactBrakes > 0 ? (isNight ? 14.5 : 11.5) * brakeAmt * (intactBrakes * 0.5) : 0;
    this.reverseLights.emissiveIntensity = car.drivetrain.gear < 0 ? (isNight ? 2.8 : 2.4) : 0;

    // Reactive color-shifting road-hugging neon underglow (zero allocations!)
    this.updateUnderglow(brake, dt);

    // Animated 3D cockpit interior (zero CPU / zero canvas redraws when not in cockpit view!)
    this.lastBrake = brake;
    if (this._cockpitView) this.cockpit.update(car, brake, dt);
  }

  private updateUnderglow(brake: number, dt: number) {
    const { car } = this;
    const g = car.ground.sample(car.position.x, car.position.z, this.groundSample);
    const clearance = (car.position.y - g.height) * g.normal.y;
    this.carUp.set(0, 1, 0).applyQuaternion(car.orientation);
    const upright = smoothstep(0.15, 0.55, this.carUp.dot(g.normal));
    const airFade = clamp(1 - Math.max(0, clearance - car.spec.cgHeight - 0.08) / 1.25, 0, 1);
    const fade = upright * airFade;
    this.underglow.visible = fade > 0.01;
    if (!this.underglow.visible) return;

    // Smooth real-time color response (cruise cyan -> drift hot magenta -> nitro yellow/hyper-cyan overdrive + brake rear crimson)
    const rate = dt > 0 ? 1 - Math.exp(-dt * 9.5) : 1;
    const targetDrift = clamp(car.driftIntensity ?? 0, 0, 1);
    const targetBoost = car.boosting ? 1 : 0;
    const targetBrake = smoothstep(0.15, 0.72, brake) * (car.speed > 3 ? 1 : 0.4);
    this.underglowDrift += (targetDrift - this.underglowDrift) * rate;
    this.underglowBoost += (targetBoost - this.underglowBoost) * rate;
    this.underglowBrake += (targetBrake - this.underglowBrake) * rate;
    if (dt > 0) this.underglowPhase = (this.underglowPhase + dt) % 62.83185;

    const d = this.underglowDrift;
    const b = this.underglowBoost;
    const pulse = 0.5 + 0.5 * Math.sin(this.underglowPhase * 22);

    // Base Cruise Electric Cyan (#00e5ff) -> Drift Hot Neon Magenta (#ff1e8a)
    let coreR = 0.0 + 1.0 * d;
    let coreG = 0.90 + (0.12 - 0.90) * d;
    let coreB = 1.0 + (0.54 - 1.0) * d;

    let edgeR = 0.78 + (1.0 - 0.78) * d;
    let edgeG = 0.14 + (0.06 - 0.14) * d;
    let edgeB = 0.78 + (0.42 - 0.78) * d;

    // Nitro Boost Overdrive: flares into blazing Cyber-Yellow (#fcee0a) <-> Hyper-Cyan (#40ffff) pulse!
    if (b > 0.005) {
      const cyanWave = 0.32 + 0.36 * pulse;
      const boostCoreR = 0.99 * (1 - cyanWave) + 0.25 * cyanWave;
      const boostCoreG = 0.93 * (1 - cyanWave) + 1.0 * cyanWave;
      const boostCoreB = 0.04 * (1 - cyanWave) + 1.0 * cyanWave;

      const boostEdgeR = 0.08 + 0.78 * pulse;
      const boostEdgeG = 0.92 - 0.62 * pulse;
      const boostEdgeB = 1.0 - 0.32 * pulse;

      coreR += (boostCoreR - coreR) * b;
      coreG += (boostCoreG - coreG) * b;
      coreB += (boostCoreB - coreB) * b;
      edgeR += (boostEdgeR - edgeR) * b;
      edgeG += (boostEdgeG - edgeG) * b;
      edgeB += (boostEdgeB - edgeB) * b;
    }

    const u = this.underglowUniforms;
    u.uCoreColor.value.setRGB(coreR, coreG, coreB);
    u.uEdgeColor.value.setRGB(edgeR, edgeG, edgeB);
    u.uBrakePulse.value = this.underglowBrake;
    const isNight = this.atmosphere === 'night';
    const baseOpacity = isNight ? UNDERGLOW_BASE_OPACITY : UNDERGLOW_BASE_OPACITY_DUSK;
    const maxOpacity = isNight ? 1.35 : 1.20;
    const energy = 1 + 0.12 * d + b * (0.24 + 0.08 * pulse);
    u.uOpacity.value = Math.min(maxOpacity, baseOpacity * energy) * fade;

    this.invQuat.copy(car.orientation).invert();
    this.localNormal.copy(g.normal).applyQuaternion(this.invQuat).normalize();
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
      .addScaledVector(this.localFwd, this.underglowZCenter);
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
    this.lampPt.set(side ? this.lampProbeX : -this.lampProbeX, this.lampProbeY, z);
    return this.car.bodywork.offsetNear(this.lampPt, 0.35, this.lampOff).lengthSq() > 0.0081;
  }

  private breakParts() {
    this.brakeBroken[0] = this.lampBroken(0, this.brakeProbeZ);
    this.brakeBroken[1] = this.lampBroken(1, this.brakeProbeZ);
    for (let i = 0; i < 2; i++) this.brakeGlows[i].visible = !this.brakeBroken[i];

    for (let i = 0; i < this.headlights.length; i++) {
      const m = this.headlights[i];
      const broken = this.lampBroken(i, this.headlightProbeZ);
      this.headlightBroken[i] = broken;
      m.color.setHex(broken ? 0x262c36 : 0xe6fbff);
      this.headlightFlares[i].visible = !broken;
      this.headlightBeams[i].visible = !broken;
    }
    this.syncHeadlightIntensities();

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
      if (this._cockpitView) material.opacity = broken ? 0.18 : 0.08;
      material.needsUpdate = true;
    }
  }

  /** Cleanly release all per-car geometries, materials, and textures for live car switching (never disposes shared glow texture). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Dispose any loose panel cut geometries currently detached in the world
    this.shown.forEach((object, part) => {
      if (part.kind !== 'wheel') {
        for (const piece of object.children) (piece as THREE.Mesh).geometry.dispose();
      }
    });
    this.shown.clear();

    // Dispose any lazily generated punctured tyre geometries
    for (const w of this.wheels) {
      if (w.torn) w.torn.dispose();
    }

    for (const geo of this.ownedGeometries) geo.dispose();
    this.ownedGeometries.clear();

    for (const mat of this.ownedMaterials) mat.dispose();
    this.ownedMaterials.clear();

    for (const tex of this.ownedTextures) tex.dispose();
    this.ownedTextures.clear();

    this.cockpit.dispose();
    this.deformer.dispose();
    this.root.clear();
    this.loose.clear();
  }
}
