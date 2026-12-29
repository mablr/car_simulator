import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PANELS, panelsFor, type LoosePart } from '../physics/parts';
import type { TireSpec } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { smoothstep } from '../physics/util';
import { Deformer } from './deform';
import type { Debris } from './debris';
import { Glazing, type Shed } from './glazing';
import { EYE, Interior } from './interior';
import { QUATTRO_EYE, QuattroInterior } from './quattroInterior';
import { buildQuattroExterior, quattroEncloses, quattroPanelAt } from './quattroModel';
import { CAR_LAYER } from './nearShadow';
import { clearCabin, cutOpenings } from './openings';
import { RB19_EYE, Rb19Interior } from './rb19Interior';
import { SuspensionArms } from './suspensionArms';
import { buildRb19Exterior, rb19Encloses, rb19PanelAt } from './rb19Model';
import { mirrorStreet } from './reflections';
import { chainOnBeforeCompile, enhanceCarPaint } from './shaders';
import { curve, loft, type Point, Projector, range, type View } from './surface';
import { lettering } from './texture';

/** Node-safe procedural CanvasTexture helper (returns a valid DataTexture in headless Node tests). */
function safeCanvasTexture(
  width: number,
  height: number,
  fallbackRgba: readonly [number, number, number, number],
  draw: (ctx: CanvasRenderingContext2D) => void,
  options?: { linear?: boolean; anisotropy?: number },
): THREE.Texture {
  const linear = options?.linear ?? false;
  if (typeof document === 'undefined') {
    const data = new Uint8Array([
      ...fallbackRgba, ...fallbackRgba,
      ...fallbackRgba, ...fallbackRgba,
    ]);
    const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
    tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const data = new Uint8Array([
      ...fallbackRgba, ...fallbackRgba,
      ...fallbackRgba, ...fallbackRgba,
    ]);
    const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
    tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  draw(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.anisotropy = options?.anisotropy ?? 8;
  return tex;
}

/**
 * Adds multi-layered backlit subsurface-scattering (SSS) optical diffusion to a lamp lens material.
 * Driven automatically by `totalEmissiveRadiance` so existing brake / reverse / headlight / ERS
 * dynamic `emissiveIntensity` updates work seamlessly with zero extra uniforms.
 */
function enhanceLampLens<T extends THREE.MeshPhysicalMaterial>(
  mat: T,
  tag: string,
  coreTint: readonly [number, number, number],
  scatterTint: readonly [number, number, number],
): T {
  const core = `vec3(${coreTint[0].toFixed(3)}, ${coreTint[1].toFixed(3)}, ${coreTint[2].toFixed(3)})`;
  const scatter = `vec3(${scatterTint[0].toFixed(3)}, ${scatterTint[1].toFixed(3)}, ${scatterTint[2].toFixed(3)})`;
  return chainOnBeforeCompile<T>(mat, `lamp-sss-${tag}`, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      /* glsl */ `
#include <emissivemap_fragment>
{
	float lensPower = max( totalEmissiveRadiance.r, max( totalEmissiveRadiance.g, totalEmissiveRadiance.b ) );
	if ( lensPower > 0.001 ) {
		vec3 lensV = normalize( vViewPosition );
		float lensNdotV = clamp( abs( dot( normalize( normal ), lensV ) ), 0.0, 1.0 );
		float lensCore = pow( lensNdotV, 1.55 );
		float lensRim = pow( 1.0 - lensNdotV, 2.0 );
		vec3 coreShift = mix( vec3( 1.0 ), ${core}, lensCore * 0.58 );
		vec3 rimScatter = ${scatter} * ( 0.24 + 0.68 * lensRim );
		totalEmissiveRadiance = totalEmissiveRadiance * coreShift * ( 0.86 + 0.52 * lensCore )
			+ rimScatter * lensPower * 0.42;
	}
}
`,
    );
  });
}

/** Procedural Michelin Pilot Sport 4 tire maps for the Alpine A110 (ultra-matte tread vs molded sidewall). */
function createSportTyreMaps(): { map: THREE.Texture; roughnessMap: THREE.Texture } {
  const map = safeCanvasTexture(512, 512, [24, 25, 28, 255], (ctx) => {
    const cx = 256;
    const cy = 256;
    const R = 226;

    // Corner tread swatch (u,v in [0..0.12]): scrubbed matte vulcanized tread rubber with subtle longitudinal grooves
    ctx.fillStyle = '#141518';
    ctx.fillRect(0, 0, 512, 512);
    ctx.fillStyle = '#0e0f12';
    for (const gx of [12, 24, 38, 50]) ctx.fillRect(gx, 0, 3, 72);
    ctx.fillStyle = '#191a1e';
    for (let gy = 0; gy < 72; gy += 6) ctx.fillRect(0, gy, 72, 2);

    // Warm vulcanized charcoal-black sidewall disc (#18191c)
    const grad = ctx.createRadialGradient(cx, cy, R * 0.68, cx, cy, R);
    grad.addColorStop(0, '#131417');
    grad.addColorStop(0.35, '#191a1e');
    grad.addColorStop(0.75, '#17181b');
    grad.addColorStop(1, '#141518');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // Subtle molded concentric sidewall ribs & bead guard lip
    ctx.strokeStyle = '#1f2126';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.89, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#121316';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.81, 0, Math.PI * 2);
    ctx.stroke();

    // Subtle embossed dark-grey sidewall lettering ("MICHELIN" / "PILOT SPORT 4")
    const drawArcText = (text: string, radius: number, centerAngle: number, stepRad: number, sizePx: number) => {
      ctx.save();
      ctx.fillStyle = '#292c32';
      ctx.font = `700 ${sizePx}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const start = centerAngle - ((text.length - 1) * stepRad) / 2;
      for (let i = 0; i < text.length; i++) {
        const a = start + i * stepRad;
        ctx.save();
        ctx.translate(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
        ctx.rotate(a + Math.PI / 2);
        ctx.fillText(text[i], 0, 0);
        ctx.restore();
      }
      ctx.restore();
    };
    drawArcText('MICHELIN', R * 0.85, -Math.PI / 2, 0.085, 16);
    drawArcText('PILOT SPORT 4', R * 0.85, Math.PI / 2, 0.062, 13);
  }, { anisotropy: 12 });
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;

  const roughnessMap = safeCanvasTexture(512, 512, [236, 236, 236, 255], (ctx) => {
    // Tread corner: ultra-matte vulcanized rubber (~0.94)
    ctx.fillStyle = 'rgb(240,240,240)';
    ctx.fillRect(0, 0, 512, 512);
    // Sidewall disc: crisp molded matte rubber (~0.90) with subtle shoulder contrast (~0.93)
    const grad = ctx.createRadialGradient(256, 256, 150, 256, 256, 226);
    grad.addColorStop(0, 'rgb(232,232,232)');
    grad.addColorStop(0.55, 'rgb(228,228,228)');
    grad.addColorStop(0.92, 'rgb(236,236,236)');
    grad.addColorStop(1, 'rgb(240,240,240)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(256, 256, 226, 0, Math.PI * 2);
    ctx.fill();
  }, { linear: true, anisotropy: 8 });
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.ClampToEdgeWrapping;

  return { map, roughnessMap };
}

/** Indexed 56-segment sport tire with clean planar radial sidewall UVs vs grooved tread strip UVs. */
function buildSportTyreGeometry(r: number, rim: number, width: number): THREE.BufferGeometry {
  const h = width / 2;
  const profile: Point[] = [
    [rim, -h * 0.9],
    [r * 0.86, -h * 1.03],
    [r * 0.96, -h * 0.95],
    [r, -h * 0.76],
    [r, 0],
    [r, h * 0.76],
    [r * 0.96, h * 0.95],
    [r * 0.86, h * 1.03],
    [rim, h * 0.9],
  ];
  const raw = new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), 56).rotateZ(-Math.PI / 2);
  const pos = raw.attributes.position;
  const nor = raw.attributes.normal;
  const srcIdx = raw.index!;

  const outPos: number[] = [];
  const outNor: number[] = [];
  const outUv: number[] = [];
  const outIdx: number[] = [];
  const remap = new Map<number, number>();
  const sideScale = 226 / 512;

  for (let t = 0; t < srcIdx.count; t += 3) {
    const a = srcIdx.getX(t);
    const b = srcIdx.getX(t + 1);
    const c = srcIdx.getX(t + 2);
    const avgAbsX = (Math.abs(pos.getX(a)) + Math.abs(pos.getX(b)) + Math.abs(pos.getX(c))) / 3;
    const avgR = (
      Math.hypot(pos.getY(a), pos.getZ(a)) +
      Math.hypot(pos.getY(b), pos.getZ(b)) +
      Math.hypot(pos.getY(c), pos.getZ(c))
    ) / 3;
    const isSidewall = avgAbsX > h * 0.82 && avgR < r * 0.992 ? 1 : 0;

    for (const orig of [a, b, c]) {
      const key = orig * 2 + isSidewall;
      let next = remap.get(key);
      if (next === undefined) {
        next = outPos.length / 3;
        remap.set(key, next);
        const px = pos.getX(orig);
        const py = pos.getY(orig);
        const pz = pos.getZ(orig);
        outPos.push(px, py, pz);
        outNor.push(nor.getX(orig), nor.getY(orig), nor.getZ(orig));
        if (isSidewall) {
          const sign = px >= 0 ? 1 : -1;
          outUv.push(0.5 + (pz / r) * sideScale * sign, 0.5 + (py / r) * sideScale);
        } else {
          // Map lateral tread coordinate cleanly across the grooved tread swatch in [0.01..0.11]
          const tx = Math.max(0, Math.min(1, px / (2 * h) + 0.5));
          outUv.push(0.01 + tx * 0.10, 0.06);
        }
      }
      outIdx.push(next);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(outNor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  out.setIndex(outIdx);
  return out;
}

/** Procedural radially brushed and cross-drilled ventilated steel brake disc texture. */
function createSteelBrakeDiscTexture(): THREE.Texture {
  const tex = safeCanvasTexture(256, 256, [154, 158, 165, 255], (ctx) => {
    const cx = 128;
    const cy = 128;
    ctx.fillStyle = '#8b9098';
    ctx.fillRect(0, 0, 256, 256);

    // Concentric radial turning & pad-wear grooves
    for (let r = 50; r <= 122; r += 2) {
      const shade = 148 + Math.round(Math.sin(r * 0.72) * 18 + Math.cos(r * 1.9) * 9);
      ctx.strokeStyle = `rgb(${shade},${shade + 2},${shade + 6})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Dark anodized inner rotor hat
    ctx.fillStyle = '#2d3138';
    ctx.beginPath();
    ctx.arc(cx, cy, 48, 0, Math.PI * 2);
    ctx.fill();

    // Cross-drilled ventilation holes in curved 3-hole radial arcs
    ctx.fillStyle = '#181a1f';
    for (let arm = 0; arm < 16; arm++) {
      const base = (arm / 16) * Math.PI * 2;
      for (let k = 0; k < 3; k++) {
        const rr = 66 + k * 21;
        const a = base + k * 0.085;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 3.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, { anisotropy: 8 });
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Generates a soft, dark-grounded under-chassis & 4-wheel contact AO plane texture
 * tailored to the exact wheelbase, track width, overhangs, and tire sizes of `spec`.
 */
function createContactAoTexture(
  spec: Vehicle['spec'],
  isRb19: boolean,
  aoWidth: number,
  aoLength: number,
  aoCenterZ: number,
): THREE.Texture {
  const tex = safeCanvasTexture(512, 512, [6, 7, 10, 0], (ctx) => {
    const W = 512;
    const H = 512;
    ctx.clearRect(0, 0, W, H);

    // Map car-local (x, z) to canvas pixels: PlaneGeometry rotated -PI/2 around X puts +X -> +U (px=W),
    // and +Z (front, from y=-H/2 -> v=0 with flipY=true) -> bottom of canvas (py=H).
    const toPx = (x: number) => ((x / aoWidth) + 0.5) * W;
    const toPy = (z: number) => (0.5 + (z - aoCenterZ) / aoLength) * H;
    const sx = (m: number) => (m / aoWidth) * W;
    const sy = (m: number) => (m / aoLength) * H;

    const drawSoftEllipse = (cx: number, cy: number, rx: number, ry: number, peakAlpha: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(rx, ry);
      const grad = ctx.createRadialGradient(0, 0, 0.06, 0, 0, 1);
      grad.addColorStop(0.0, `rgba(4,5,8,${peakAlpha.toFixed(3)})`);
      grad.addColorStop(0.38, `rgba(5,6,9,${(peakAlpha * 0.86).toFixed(3)})`);
      grad.addColorStop(0.68, `rgba(6,7,11,${(peakAlpha * 0.42).toFixed(3)})`);
      grad.addColorStop(0.88, `rgba(7,8,12,${(peakAlpha * 0.11).toFixed(3)})`);
      grad.addColorStop(1.0, 'rgba(7,8,12,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    const bodyHalfW = isRb19 ? 0.92 : Math.max(spec.front.halfTrack, spec.rear.halfTrack) + 0.16;
    const midAxleZ = (spec.front.z + spec.rear.z) * 0.5;
    const wheelbase = spec.front.z - spec.rear.z;

    // 1. Broad soft ambient occlusion halo spanning the full vehicle envelope
    drawSoftEllipse(toPx(0), toPy(aoCenterZ), sx(aoWidth * 0.47), sy(aoLength * 0.47), isRb19 ? 0.36 : 0.42);

    // 2. Deep under-chassis floorpan occlusion core (tighter under Venturi floor for RB19)
    if (isRb19) {
      drawSoftEllipse(toPx(0), toPy(-0.25), sx(0.86), sy(1.88), 0.64);
      // Slender nosecone & low sweeping front-wing contact shadow
      drawSoftEllipse(toPx(0), toPy(2.54), sx(1.04), sy(0.42), 0.46);
      drawSoftEllipse(toPx(0), toPy(1.55), sx(0.36), sy(1.05), 0.34);
    } else {
      drawSoftEllipse(toPx(0), toPy(midAxleZ), sx(bodyHalfW * 0.94), sy(wheelbase * 0.66 + 0.56), 0.58);
      // Extra axle-line grounding shadow bars connecting left/right tires
      drawSoftEllipse(toPx(0), toPy(spec.front.z), sx(spec.front.halfTrack * 1.04), sy(0.48), 0.30);
      drawSoftEllipse(toPx(0), toPy(spec.rear.z), sx(spec.rear.halfTrack * 1.04), sy(0.50), 0.32);
    }

    // 3. Deep localized 4-wheel tire-to-road contact patch occlusion pools
    const axles = [spec.front, spec.rear];
    for (const axle of axles) {
      const rx = sx(axle.tire.width * 1.05 + 0.12);
      const ry = sy(axle.tire.radius * 0.95 + 0.10);
      for (const s of [-1, 1]) {
        drawSoftEllipse(toPx(s * axle.halfTrack), toPy(axle.z), rx, ry, 0.64);
        // Tighter darkest rubber-meets-road core right beneath each tire footprint
        drawSoftEllipse(toPx(s * axle.halfTrack), toPy(axle.z), rx * 0.56, ry * 0.52, 0.58);
      }
    }
  }, { anisotropy: 4 });
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Badge on a transparent texture */
const badge = (text: string, color: string, spacing: number, background?: string) =>
  safeCanvasTexture(512, 96, [0, 0, 0, 0], (ctx) => {
    ctx.letterSpacing = `${spacing}px`;
    lettering(ctx, text, '600 66px', color, 256 + spacing / 2, 51, background);
  });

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
    const height = 0.4 + 0.45 * noise(piece) + 0.12 * noise(Math.round(x * 500) + Math.round(y * 500) * 1.7 + Math.round(z * 500) * 2.3);
    const k = r > rim ? (rim + (r - rim) * height) / r : 1;
    p.setXYZ(i, x * (1 + (r > rim ? 0.3 * noise(piece + 50) : 0)) + (r > rim * 1.1 ? 0.03 * (noise(piece + 9) - 0.5) : 0), y * k, z * k);
  }
  const from = g.index!.array.slice();
  // Whole triangles only
  const size = Math.floor(from.length / 3 / chunks) * 3;
  const mixed = new Uint32Array(size * chunks);
  for (let c = 0; c < chunks; c++) mixed.set(from.subarray(((c * 5) % chunks) * size, (((c * 5) % chunks) + 1) * size), c * size);
  g.setIndex(new THREE.BufferAttribute(mixed, 1));
  g.computeVertexNormals();
  return g;
}

/** Windows: the screens as seen from above, a side window from the side */
const SCREEN: Point[] = [[0, 1.115], [0.4, 1.06], [0.66, 0.92], [0.735, 0.815], [0.68, 0.66], [0.575, 0.42], [0.5, 0.365], [0.25, 0.42], [0, 0.435], [-0.25, 0.42], [-0.5, 0.365], [-0.575, 0.42], [-0.68, 0.66], [-0.735, 0.815], [-0.66, 0.92], [-0.4, 1.06]];
const REAR: Point[] = [[0, -0.7], [0.36, -0.69], [0.52, -0.71], [0.6, -0.86], [0.655, -1.03], [0.6, -1.13], [0.4, -1.24], [0, -1.29], [-0.4, -1.24], [-0.6, -1.13], [-0.655, -1.03], [-0.6, -0.86], [-0.52, -0.71], [-0.36, -0.69]];
const SIDE: Point[] = [[0.79, 0.872], [0.3, 0.872], [-0.2, 0.882], [-0.55, 0.9], [-0.63, 0.94], [-0.56, 1.01], [-0.4, 1.068], [-0.1, 1.108], [0.15, 1.108], [0.35, 1.068], [0.58, 0.975]];
/** Bodywork the driver sits inside of; from the driver's seat the interior takes its place */
const encloses = (x: number, y: number, z: number) => y > 0.828 && Math.abs(x) < 0.8 && z < 1.04 - 0.34 * x * x && z > -1.32 + 0.35 * x * x;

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
function owners(mesh: THREE.Mesh, panelAtFn: (x: number, y: number, z: number) => number) {
  const { index, attributes: { position } } = mesh.geometry;
  const { panel } = mesh.userData as { panel?: number | 'skin' | typeof panelAtFn };
  const list = new Int8Array(index!.count / 3);
  if (typeof panel === 'number' || !panel) return list.fill(panel ?? -1);
  const find = panel === 'skin' ? panelAtFn : panel;
  const middle = (t: number, get: (i: number) => number) => (get(index!.getX(t * 3)) + get(index!.getX(t * 3 + 1)) + get(index!.getX(t * 3 + 2))) / 3;
  return list.map((_, t) => find(middle(t, (i) => position.getX(i)), middle(t, (i) => position.getY(i)), middle(t, (i) => position.getZ(i))));
}

/** Join meshes that look the same: one draw call for each material instead of one for each detail */
function merged(
  meshes: THREE.Mesh[],
  panelAtFn: (x: number, y: number, z: number) => number = panelAt,
  enclosesFn: (x: number, y: number, z: number) => boolean = encloses,
) {
  const groups = new Map<string, THREE.Mesh[]>();
  for (const m of meshes) {
    const key = `${(m.material as THREE.Material).uuid}/${m.castShadow}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  return [...groups.values()].map((group) => {
    const { material, castShadow } = group[0];
    const mat = material as THREE.MeshPhysicalMaterial;
    const keepUv = !!(
      mat.map ||
      mat.roughnessMap ||
      mat.metalnessMap ||
      mat.bumpMap ||
      mat.normalMap ||
      mat.emissiveMap ||
      mat.clearcoatMap ||
      mat.clearcoatRoughnessMap ||
      (mat.defines && 'USE_UV' in mat.defines)
    );
    const geometry = mergeGeometries(group.map((m) => {
      m.removeFromParent();
      m.updateMatrix();
      m.geometry.applyMatrix4(m.matrix);
      if (!keepUv) {
        m.geometry.deleteAttribute('uv');
      } else if (!m.geometry.attributes.uv) {
        m.geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(m.geometry.attributes.position.count * 2), 2));
      }
      return m.geometry;
    }));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = castShadow;
    // What surrounds the driver comes last in the list, so that it can be left out
    const { array } = geometry.index!;
    const { position } = geometry.attributes;
    const owner = group.flatMap((m) => [...owners(m, panelAtFn)]);
    const inside = group.flatMap((m) => Array<boolean>(m.geometry.index!.count / 3).fill(!!m.userData.cabin));
    const all = owner.map((_, t) => t);
    const hidden = all.map((t) => {
      const [x, y, z] = [0, 1, 2].map((c) => [0, 1, 2].reduce((sum, k) => sum + position.getComponent(array[t * 3 + k], c), 0) / 3);
      return inside[t] || enclosesFn(x, y, z);
    });
    const order = all.sort((a, b) => +hidden[a] - +hidden[b]);
    geometry.setIndex(order.flatMap((t) => [array[t * 3], array[t * 3 + 1], array[t * 3 + 2]]));
    mesh.userData.owners = Int8Array.from(order, (t) => owner[t]);
    mesh.userData.outside = order.filter((t) => !hidden[t]).length * 3;
    return mesh;
  });
}

/** Whether what is in `object` belongs to the car, and leaves the wide shadow map alone */
const aboard = (object: THREE.Object3D, yes: boolean) => object.traverse((o) => { if (o.castShadow) o.layers.set(yes ? CAR_LAYER : 0); });

interface CockpitView {
  readonly group: THREE.Group;
  readonly frame: THREE.Mesh;
  update(now: number, close: boolean): void;
}

export class CarModel {
  /** Driver eye position in car axes with y = 0 on the road */
  readonly eye: readonly [number, number, number];
  /** Moves with the sprung body */
  readonly body = new THREE.Group();
  readonly root = new THREE.Group();
  /** How far it stands in soft ground, m: only seen, not felt */
  sink = 0;
  /** Parts torn off, in world axes */
  readonly loose = new THREE.Group();
  private readonly shown = new Map<LoosePart, THREE.Object3D>();
  private readonly wheels: { hub: THREE.Group; spin: THREE.Group; tyre: THREE.Mesh; whole: THREE.BufferGeometry; torn?: THREE.BufferGeometry; upright?: THREE.Group }[] = [];
  private readonly arms?: SuspensionArms;
  private readonly deformer: Deformer;
  /** Right, left */
  private readonly brakeLights: THREE.MeshStandardMaterial[];
  private readonly headlights: THREE.MeshStandardMaterial[];
  readonly glazing: Glazing;
  private shed?: Shed;
  private readonly skins: THREE.Mesh[] = [];
  private readonly interior: CockpitView;
  private seated = false;
  private readonly reverseLights: THREE.MeshStandardMaterial;
  private readonly brakeBroken = [false, false];
  /** Whether the lamps are on, and which of them still work: right, left */
  lampsOn = false;
  readonly beams = [1, 1];
  private readonly lampPt = new THREE.Vector3();
  private readonly lampOff = new THREE.Vector3();
  private readonly isQuattro: boolean;
  private readonly isRb19: boolean;
  private readonly headlightColor: number;
  private readonly headlightIntensity: number;
  private readonly lampFrontZ: number;
  private readonly lampRearZ: number;
  private brakeHeat = 0;
  private readonly contactAo: THREE.Mesh;
  private readonly contactAoMat: THREE.MeshBasicMaterial;
  private readonly aoLift: number;
  private readonly aoMaxY: number;
  private readonly aoBaseOpacity: number;
  private aoOpacity: number;
  private readonly wheelMaterials: {
    rubber: THREE.MeshStandardMaterial;
    alloy: THREE.MeshStandardMaterial;
    steel: THREE.MeshStandardMaterial;
    caliper: THREE.MeshStandardMaterial;
  };

  constructor(private readonly car: Vehicle) {
    const { spec } = car;
    const isQuattro = spec.id === 'quattro';
    const isRb19 = spec.id === 'rb19';
    this.isQuattro = isQuattro;
    this.isRb19 = isRb19;
    this.eye = isRb19 ? RB19_EYE : isQuattro ? QUATTRO_EYE : EYE;
    this.headlightColor = isQuattro ? 0xfff3d4 : 0xe4eef8;
    this.headlightIntensity = isQuattro ? 0.72 : 0.55;
    this.lampFrontZ = isRb19 ? 2.5 : isQuattro ? 1.96 : 2;
    this.lampRearZ = isRb19 ? -2.45 : isQuattro ? -1.95 : -1.85;

    // Grounded under-chassis & 4-wheel contact AO plane attached directly to `this.body`
    // (follows chassis pitch/roll cleanly without interfering with crash panels, deformer, or wheel spin).
    const aoWidth = isRb19 ? 2.48 : isQuattro ? 2.34 : 2.28;
    const aoLength = isRb19 ? 5.76 : 4.68;
    const aoCenterZ = isRb19 ? 0.14 : isQuattro ? 0.025 : 0.145;
    this.aoLift = isRb19 ? 0.026 : 0.032;
    this.aoMaxY = isRb19 ? 0.052 : isQuattro ? 0.20 : 0.125;
    this.aoBaseOpacity = isRb19 ? 0.90 : 0.86;
    this.aoOpacity = this.aoBaseOpacity;
    const aoTex = createContactAoTexture(spec, isRb19, aoWidth, aoLength, aoCenterZ);
    this.contactAoMat = new THREE.MeshBasicMaterial({
      map: aoTex,
      transparent: true,
      opacity: this.aoBaseOpacity,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -6,
      fog: true,
    });
    const aoGeo = new THREE.PlaneGeometry(aoWidth, aoLength).rotateX(-Math.PI / 2);
    this.contactAo = new THREE.Mesh(aoGeo, this.contactAoMat);
    this.contactAo.position.set(0, -spec.cgHeight + this.aoLift, aoCenterZ);
    this.contactAo.castShadow = false;
    this.contactAo.receiveShadow = false;
    this.contactAo.renderOrder = 0;

    const windows = [0, 1, 2, 3].map(() =>
      mirrorStreet(
        new THREE.MeshPhysicalMaterial({
          color: 0x0a0f15,
          metalness: 0.05,
          roughness: 0.05,
          ior: 1.52,
          reflectivity: 1.0,
          clearcoat: 1.0,
          clearcoatRoughness: 0.04,
          envMapIntensity: 2.1,
          opacity: 0.34,
        }),
      ),
    );
    this.glazing = new Glazing(windows);
    this.brakeLights = [0, 1].map(() =>
      mirrorStreet(
        enhanceLampLens(
          new THREE.MeshPhysicalMaterial({
            color: 0x7c080a,
            emissive: 0xff1608,
            emissiveIntensity: 0.18,
            roughness: 0.07,
            metalness: 0.04,
            ior: 1.52,
            reflectivity: 1.0,
            clearcoat: 1.0,
            clearcoatRoughness: 0.04,
            envMapIntensity: 1.85,
          }),
          'brake',
          [1.38, 0.54, 0.20],
          [1.18, 0.05, 0.02],
        ),
      ),
    );
    this.reverseLights = mirrorStreet(
      enhanceLampLens(
        new THREE.MeshPhysicalMaterial({
          color: 0xd0d4da,
          emissive: 0xfff8ee,
          emissiveIntensity: 0,
          roughness: 0.08,
          metalness: 0.04,
          ior: 1.5,
          clearcoat: 1.0,
          clearcoatRoughness: 0.04,
          envMapIntensity: 1.75,
        }),
        'reverse',
        [1.22, 1.18, 1.10],
        [0.92, 0.90, 0.84],
      ),
    );
    this.headlights = [0, 1].map(() =>
      mirrorStreet(
        enhanceLampLens(
          new THREE.MeshPhysicalMaterial({
            color: this.headlightColor,
            emissive: isQuattro ? 0xffd27a : 0xe4f0ff,
            emissiveIntensity: this.headlightIntensity,
            roughness: 0.06,
            metalness: 0.04,
            ior: 1.52,
            reflectivity: 1.0,
            clearcoat: 1.0,
            clearcoatRoughness: 0.03,
            envMapIntensity: 2.0,
          }),
          isQuattro ? 'head-halogen' : 'head-led',
          isQuattro ? [1.36, 1.12, 0.72] : [1.16, 1.24, 1.38],
          isQuattro ? [1.18, 0.72, 0.24] : [0.64, 0.82, 1.14],
        ),
      ),
    );

    // Everything below is modelled with y = 0 on the road.
    const shell = new THREE.Group();
    shell.position.y = -spec.cgHeight;
    this.body.add(shell);

    if (isRb19) {
      const rb19 = buildRb19Exterior({
        car,
        shell,
        windows,
        brakeLights: this.brakeLights,
        headlights: this.headlights,
        reverseLights: this.reverseLights,
      });
      const r = new Rb19Interior(rb19.makeInteriorShell());
      this.interior = { group: r.group, frame: r.frame, update: (now, close) => { if (close) r.update(car, now, car.damage.glass[0] > 0); } };

      this.deformer = new Deformer(car.bodywork, spec.cgHeight, true);
      for (const part of merged(shell.children as THREE.Mesh[], rb19PanelAt, rb19Encloses)) {
        part.matrixAutoUpdate = false;
        part.updateMatrix();
        shell.add(part);
        this.deformer.bind(part, part.userData.owners);
        if (!this.glazing.fit(part)) this.skins.push(part);
      }
      this.furnish(shell);
      this.interior.group.visible = false;
      shell.matrixAutoUpdate = false;
      shell.updateMatrix();
      this.body.matrixAutoUpdate = false;
      this.body.updateMatrix();
      this.root.add(this.body);

      rb19.wheelMaterials.steel.emissive.setHex(0xff5212);
      rb19.wheelMaterials.steel.emissiveIntensity = 0;
      this.wheelMaterials = rb19.wheelMaterials;
      const arms = this.arms = new SuspensionArms(rb19.arms, rb19.armMaterial, spec.cgHeight);
      this.body.add(arms.mesh);
      for (const w of car.wheels) {
        const hub = new THREE.Group();
        const spin = new THREE.Group();
        hub.add(spin);
        const rubber = rb19.buildWheel(spin, hub, w.axle.tire, w.side, 0.175);
        for (const part of [hub, spin]) {
          const meshes = merged(part.children.filter((c) => c !== spin) as THREE.Mesh[], rb19PanelAt, rb19Encloses);
          for (const m of meshes) {
            m.matrixAutoUpdate = false;
            m.updateMatrix();
          }
          part.add(...meshes);
        }
        this.body.add(hub);
        const tyre = spin.children.find((c) => (c as THREE.Mesh).material === rubber) as THREE.Mesh;
        // The upright and what is on it leave with the wheel
        const upright = new THREE.Group().add(...hub.children.filter((c) => c !== spin), arms.stumps[w.index]);
        hub.add(upright);
        this.wheels.push({ hub, spin, tyre, whole: tyre.geometry, upright });
      }
      this.body.add(this.contactAo);
      aboard(this.root, true);
      return;
    }

    if (isQuattro) {
      const quattro = buildQuattroExterior({
        car,
        shell,
        windows,
        brakeLights: this.brakeLights,
        headlights: this.headlights,
        reverseLights: this.reverseLights,
      });
      const q = new QuattroInterior(quattro.interiorShell);
      this.interior = { group: q.group, frame: q.frame, update: (now, close) => q.update(car, now, close) };

      this.deformer = new Deformer(car.bodywork, spec.cgHeight);
      for (const part of merged(shell.children as THREE.Mesh[], quattroPanelAt, quattroEncloses)) {
        part.matrixAutoUpdate = false;
        part.updateMatrix();
        shell.add(part);
        this.deformer.bind(part, part.userData.owners);
        if (!this.glazing.fit(part)) this.skins.push(part);
      }
      this.furnish(shell);
      shell.matrixAutoUpdate = false;
      shell.updateMatrix();
      this.body.matrixAutoUpdate = false;
      this.body.updateMatrix();
      this.root.add(this.body);

      quattro.wheelMaterials.steel.emissive.setHex(0xff4510);
      quattro.wheelMaterials.steel.emissiveIntensity = 0;
      this.wheelMaterials = quattro.wheelMaterials;
      for (const w of car.wheels) {
        const hub = new THREE.Group();
        const spin = new THREE.Group();
        hub.add(spin);
        const rubber = quattro.buildWheel(spin, hub, w.axle.tire, w.side, 0.155);
        for (const part of [hub, spin]) {
          const meshes = merged(part.children.filter((c) => c !== spin) as THREE.Mesh[], quattroPanelAt, quattroEncloses);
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
      this.body.add(this.contactAo);
      aboard(this.root, true);
      return;
    }

    const paint = mirrorStreet(
      enhanceCarPaint(
        new THREE.MeshPhysicalMaterial({ color: 0x0054ac, side: THREE.DoubleSide }),
        { metalness: 0.52, roughness: 0.24, clearcoatRoughness: 0.045, envMapIntensity: 1.75, flopStrength: 1.05 },
      ),
    );
    const black = new THREE.MeshStandardMaterial({ color: 0x101215, roughness: 0.85, metalness: 0.02, envMapIntensity: 0.5 });
    const liner = new THREE.MeshStandardMaterial({ color: 0x07080a, roughness: 0.96, metalness: 0.0, envMapIntensity: 0.25, side: THREE.DoubleSide });
    const chrome = mirrorStreet(new THREE.MeshStandardMaterial({ color: 0xd4d8de, metalness: 0.95, roughness: 0.16, envMapIntensity: 1.75 }));
    const exhaust = mirrorStreet(new THREE.MeshStandardMaterial({ color: 0x56575e, metalness: 0.92, roughness: 0.22, envMapIntensity: 1.55 }));
    const mirrorGlass = mirrorStreet(new THREE.MeshPhysicalMaterial({ color: 0xd0d8e2, metalness: 0.96, roughness: 0.04, clearcoat: 1.0, clearcoatRoughness: 0.03, envMapIntensity: 2.0 }));
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      shell.add(m);
      return m;
    };

    // Outline of the Alpine A110: 4.18 m long, 1.798 m wide, 1.252 m high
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
    const wrap = (x: number, z: number) => {
      const k = Math.min(1, Math.abs(x) / 0.8);
      return -0.3 * k * k * smoothstep(0.15, 1.12, z) + 0.26 * k * k * smoothstep(-0.4, -1.62, z);
    };
    const glasshouse = loft(range(-1.62, 1.12, 110), cabin, wrap);
    add(clearCabin(skin, glasshouse), paint).userData = { panel: 'skin' };
    /** The cabin's skin in finer steps, for close looks and clean edges round the windows */
    const fine = (steps: number) => {
      const lining = (z: number) => cabin(z).flatMap(([x, y], i, all): Point[] => {
        const [a, b] = all[i + 1] ?? [x, y];
        return i === all.length - 1 ? [[x, y]] : [0, 1 / 3, 2 / 3].map((t): Point => [x + (a - x) * t, y + (b - y) * t]);
      });
      return loft(range(-1.62, 1.12, steps), lining, wrap);
    };
    const openings = { screen: SCREEN, rear: REAR, side: SIDE };
    add(cutOpenings(fine(110), openings), paint).userData = { panel: 'skin', cabin: true };
    this.interior = new Interior(car, { glasshouse: fine(200), paint, ...openings });

    // --- Details laid onto the skins
    const views = new Map<View, Projector>();
    const on = (view: View) => {
      if (!views.has(view)) views.set(view, new Projector([skin, glasshouse], view));
      return views.get(view)!;
    };
    const cabinSide = new Map(([ 'top', 'left', 'right'] as const).map((v) => [v as View, new Projector([glasshouse], v)]));
    const gap = new THREE.MeshStandardMaterial({ color: 0x04070d, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.2 });
    const gloss = mirrorStreet(new THREE.MeshPhysicalMaterial({ color: 0x090b0f, roughness: 0.08, metalness: 0.04, clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 1.6 }));
    const headlampGlass = mirrorStreet(new THREE.MeshPhysicalMaterial({ color: 0xe8f2fc, roughness: 0.045, metalness: 0.04, ior: 1.52, reflectivity: 1.0, clearcoat: 1.0, clearcoatRoughness: 0.03, envMapIntensity: 2.1, transparent: true, opacity: 0.24, depthWrite: false }));
    const taillampRubyGlass = mirrorStreet(new THREE.MeshPhysicalMaterial({ color: 0x58060a, roughness: 0.055, metalness: 0.04, ior: 1.52, reflectivity: 1.0, clearcoat: 1.0, clearcoatRoughness: 0.03, envMapIntensity: 1.9, transparent: true, opacity: 0.34, depthWrite: false }));
    const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 });
    const flagBlue = new THREE.MeshStandardMaterial({ color: 0x1f3f9e, roughness: 0.5 });
    const flagRed = new THREE.MeshStandardMaterial({ color: 0xd8232a, roughness: 0.5 });
    const print = (map: THREE.Texture, metal = 0) => new THREE.MeshStandardMaterial({ map, transparent: true, metalness: metal, roughness: 0.35 });
    const alpineBadge = print(badge('ALPINE', '#e9edf2', 34), 0.5);
    const a110Badge = print(badge('A110', '#f2f2f2', 4, '#0d0f12'));
    const mirrorX = (pts: Point[], s: number) => pts.map(([a, b]): Point => [a * s, b]);
    const flat = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const m = add(geo, mat);
      m.castShadow = false;
      const at = geo.boundingBox ?? (geo.computeBoundingBox(), geo.boundingBox!);
      const { x, y, z } = at.getCenter(new THREE.Vector3());
      m.userData.panel = panelAt(x, y, z);
    };

    const [screen, rearGlass, leftGlass, rightGlass] = windows;
    flat(cabinSide.get('top')!.patch(SCREEN, 0.004, { rings: 9, steps: 80 }), screen);
    flat(cabinSide.get('top')!.patch(REAR, 0.004, { rings: 9, steps: 80 }), rearGlass);
    // Slats over the engine, at the foot of the rear window
    for (const z of [-1.33, -1.385, -1.44]) {
      flat(on('top').ribbon([[0.47, z + 0.09], [0.3, z + 0.03], [0, z], [-0.3, z + 0.03], [-0.47, z + 0.09]], 0.03, 0.007, true), gloss);
    }
    // Bonnet: shut line and the two creases beside the spine
    flat(on('top').ribbon([[0.72, 1.12], [0.66, 1.4], [0.52, 1.72], [0.3, 1.9], [0, 1.95], [-0.3, 1.9], [-0.52, 1.72], [-0.66, 1.4], [-0.72, 1.12]], 0.005, 0.0015, true), gap);

    // --- Nose
    flat(on('front').patch([[0, 0.335], [0.35, 0.345], [0.585, 0.375], [0.66, 0.315], [0.7, 0.255], [0.62, 0.215], [0.35, 0.185], [0, 0.18], [-0.35, 0.185], [-0.62, 0.215], [-0.7, 0.255], [-0.66, 0.315], [-0.585, 0.375], [-0.35, 0.345]], 0.004, { steps: 80 }), black);
    for (const y of [0.295, 0.255, 0.218]) {
      flat(on('front').ribbon([[-0.66 + (0.295 - y) * 0.2, y + 0.022], [-0.35, y], [0, y - 0.006], [0.35, y], [0.66 - (0.295 - y) * 0.2, y + 0.022]], 0.007, 0.012, true), gloss);
    }
    flat(on('front').label(0, 0.425, 0.5, 0.075), alpineBadge);
    flat(on('front').label(0, 0.262, 0.42, 0.09, 0.018), a110Badge);

    // --- Tail
    flat(on('rear').patch([[-0.6, 0.4], [-0.45, 0.415], [0.45, 0.415], [0.6, 0.4], [0.57, 0.31], [0.46, 0.262], [-0.46, 0.262], [-0.57, 0.31]], 0.004, { round: false }), black);
    flat(on('rear').patch([[-0.27, 0.46], [0.27, 0.46], [0.27, 0.59], [-0.27, 0.59]], 0.003, { round: false }), gloss);
    flat(on('rear').label(0, 0.525, 0.5, 0.1, 0.008), a110Badge);
    flat(on('rear').label(0, 0.715, 0.5, 0.075), alpineBadge);
    add(new THREE.CylinderGeometry(0.056, 0.056, 0.14, 28, 1, true).rotateX(Math.PI / 2), exhaust, 0, 0.335, back + 0.005);
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.02, 28).rotateX(Math.PI / 2), liner, 0, 0.335, back + 0.0);
    for (const x of [-0.42, -0.28, 0.28, 0.42]) add(new THREE.BoxGeometry(0.012, 0.08, 0.16), gloss, x, 0.3, back + 0.085).userData.panel = PANEL['rear bumper'];

    for (const s of [-1, 1]) {
      const lamp = this.headlights[s > 0 ? 1 : 0];
      const stop = this.brakeLights[s > 0 ? 1 : 0];
      const flank = on(s > 0 ? 'left' : 'right');

      // Main lamps under a dark cover with parabolic chrome reflector bezel + translucent clearcoat lens dome
      const mainLampOutline = mirrorX([[0.735, 0.75], [0.772, 0.68], [0.75, 0.59], [0.675, 0.545], [0.575, 0.54], [0.52, 0.575], [0.55, 0.655], [0.635, 0.73]], s);
      flat(on('front').patch(mainLampOutline), gloss);
      for (const [x, y, r] of [[0.65, 0.628, 0.058], [0.4, 0.51, 0.074]]) {
        if (r > 0.07) {
          flat(on('front').ring(s * x, y, r + 0.008, 0, 0.005), gloss);
          flat(on('front').ring(s * x, y, r + 0.006, r * 0.96, 0.0075), chrome);
        }
        flat(on('front').ring(s * x, y, r * 0.96, r * 0.74, 0.007), chrome);
        for (const half of [0, Math.PI]) flat(on('front').ring(s * x, y, r, r * 0.8, 0.0085, half + 0.1, half + Math.PI - 0.1), lamp);
        flat(on('front').ring(s * x, y, r * 0.52, 0, 0.0085), lamp);
        if (r > 0.07) flat(on('front').ring(s * x, y, r + 0.005, 0, 0.012), headlampGlass);
      }
      flat(on('front').patch(mainLampOutline, 0.012), headlampGlass);
      // Air curtain at the corner of the bumper
      flat(on('front').patch(mirrorX([[0.785, 0.535], [0.72, 0.41], [0.755, 0.33]], s), 0.004, { round: false }), black);

      // Tail lamps: backlit translucent X-signature LED light guides under a smoked ruby polycarbonate lens
      const tailOutline = mirrorX([[0.36, 0.7], [0.52, 0.74], [0.68, 0.755], [0.728, 0.73], [0.725, 0.63], [0.68, 0.605], [0.54, 0.635], [0.42, 0.665]], s);
      flat(on('rear').patch(tailOutline), gloss);
      flat(on('rear').ribbon(mirrorX([[0.4, 0.7], [0.56, 0.69], [0.71, 0.732]], s), 0.013, 0.008, true), stop);
      flat(on('rear').ribbon(mirrorX([[0.46, 0.67], [0.6, 0.692], [0.715, 0.638]], s), 0.013, 0.0085, true), stop);
      flat(on('rear').patch(tailOutline, 0.0125), taillampRubyGlass);
      flat(on('rear').patch(mirrorX([[0.42, 0.435], [0.55, 0.435], [0.54, 0.457], [0.43, 0.457]], s), 0.005, { round: false, rings: 2 }), this.reverseLights);

      // Flank: glass, door, handle, badges
      flat(cabinSide.get(s > 0 ? 'left' : 'right')!.patch(SIDE, 0.004, { rings: 8, steps: 80 }), s > 0 ? leftGlass : rightGlass);
      flat(flank.ribbon([[0.86, 0.83], [0.89, 0.6], [0.87, 0.23], [0.3, 0.2], [-0.24, 0.23], [-0.42, 0.5], [-0.42, 0.88]], 0.005, 0.0015, true), gap);
      flat(flank.patch([[-0.13, 0.675], [-0.33, 0.68], [-0.33, 0.71], [-0.13, 0.705]], 0.012, { rings: 2 }), paint);
      flat(flank.ribbon([[-0.12, 0.665], [-0.34, 0.67]], 0.006, 0.006), gap);
      const flagMats = [flagBlue, white, flagRed];
      for (let i = 0; i < 3; i++) {
        const z = -0.7 - i * 0.03;
        flat(flank.patch([[z, 0.925], [z - 0.03, 0.927], [z - 0.03, 0.943], [z, 0.941]], 0.004, { round: false, rings: 1, steps: 12 }), flagMats[i]);
      }
      flat(flank.ribbon([[0.9, 0.205], [0, 0.2], [-0.62, 0.205]], 0.05, 0.004), black);

      // Mirrors
      const cut = 0.62 * Math.PI;
      const mirror = add(new THREE.SphereGeometry(1, 24, 14, 0, Math.PI * 2, 0, cut).rotateX(Math.PI / 2), paint, s * 0.905, 0.94, 0.6);
      const glass = add(new THREE.CircleGeometry(Math.sin(cut), 24).rotateY(Math.PI).translate(0, 0, Math.cos(cut)), mirrorGlass, s * 0.905, 0.94, 0.6);
      for (const m of [mirror, glass]) {
        m.scale.set(0.088, 0.058, 0.075);
        m.rotation.y = -s * 0.2;
      }
      const arm = add(new THREE.BoxGeometry(0.13, 0.022, 0.05), gloss, s * 0.83, 0.888, 0.62);
      arm.rotation.z = s * 0.35;
      for (const m of [mirror, glass, arm]) m.userData.panel = PANEL[s > 0 ? 'left mirror' : 'right mirror'];

      // Dark liners inside the wheel arches
      for (const a of arches) {
        add(new THREE.CylinderGeometry(a.r + 0.003, a.r + 0.003, 0.36, 40, 1, true, 0, Math.PI).rotateZ(Math.PI / 2), liner, s * 0.688, a.axle, a.z);
      }
    }

    // --- Underbody
    for (const a of arches) add(new THREE.BoxGeometry(1.02, 0.46, 0.76, 6, 1, 6), black, 0, 0.47, a.z).userData.cabin = true;
    // Below the cabin only a flat floor: the windows let you look in
    for (const [from, to] of [[-1.63, -0.62], [1.02, 1.87]]) add(new THREE.BoxGeometry(1.06, 0.4, to - from, 6, 1, 8), black, 0, 0.38, (from + to) / 2).userData.cabin = true;
    add(new THREE.BoxGeometry(1.06, 0.015, 1.7, 6, 1, 12), black, 0, 0.18, 0.2).userData.cabin = true;
    add(new THREE.BoxGeometry(1.6, 0.015, 1.56, 6, 1, 14), black, 0, 0.178, 0.15).userData.cabin = true;

    // --- What shows once panels are gone: bumper beams, radiator, luggage tub, engine, door frames
    const metal = new THREE.MeshStandardMaterial({ color: 0x8b9096, metalness: 0.8, roughness: 0.45 });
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
      if (!this.glazing.fit(part)) this.skins.push(part);
    }
    this.furnish(shell);
    shell.matrixAutoUpdate = false;
    shell.updateMatrix();
    this.body.matrixAutoUpdate = false;
    this.body.updateMatrix();

    this.root.add(this.body);

    // --- Wheels hang off the body but follow their own suspension travel
    const tyreMaps = createSportTyreMaps();
    const discMap = createSteelBrakeDiscTexture();
    this.wheelMaterials = {
      rubber: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: tyreMaps.map,
        roughnessMap: tyreMaps.roughnessMap,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: 0.34,
        side: THREE.DoubleSide,
      }),
      alloy: mirrorStreet(new THREE.MeshStandardMaterial({
        color: 0xd2d6de,
        metalness: 0.93,
        roughness: 0.18,
        envMapIntensity: 1.75,
        side: THREE.DoubleSide,
      })),
      steel: mirrorStreet(new THREE.MeshStandardMaterial({
        color: 0xc2c6cc,
        map: discMap,
        metalness: 0.90,
        roughness: 0.26,
        envMapIntensity: 1.45,
      })),
      caliper: mirrorStreet(new THREE.MeshPhysicalMaterial({
        color: 0x1664cc,
        metalness: 0.45,
        roughness: 0.24,
        clearcoat: 0.85,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.4,
      })),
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
    this.body.add(this.contactAo);
    aboard(this.root, true);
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
    mesh(buildSportTyreGeometry(r, rim, width), rubber, spin);
    mesh(lathe([[rim, -h * 0.9], [rim * 0.93, -h * 0.7], [rim * 0.93, h * 0.7], [rim, h * 0.92]]), alloy, spin);

    // Five split spokes, close together at the hub and apart at the rim
    for (let i = 0; i < 5; i++) {
      for (const o of [-1, 1]) {
        const mid = (i / 5) * Math.PI * 2;
        const at = (radius: number, angle: number) => new THREE.Vector3(0, Math.cos(angle) * radius, Math.sin(angle) * radius);
        const from = at(0.04, mid + o * 0.3);
        const to = at(rim * 0.955, mid + o * 0.2);
        const spoke = mesh(new THREE.BoxGeometry(0.026, from.distanceTo(to), 0.027), alloy, spin);
        spoke.position.copy(from).add(to).multiplyScalar(0.5);
        spoke.position.x = side * h * 0.72;
        spoke.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
      }
    }
    const cap = mesh(new THREE.CylinderGeometry(0.052, 0.06, 0.04, 20).rotateZ(-side * Math.PI / 2), alloy, spin);
    cap.position.x = side * h * 0.76;
    mesh(new THREE.CylinderGeometry(discR, discR, 0.026, 40).rotateZ(Math.PI / 2), steel, spin);
    const caliper = mesh(new THREE.BoxGeometry(0.07, 0.15, 0.08), caliperMat, hub);
    caliper.position.set(side * 0.01, 0.02, -discR * 0.86);
    return rubber;
  }

  /** Put the interior in. The body pushes it along once the room between them is used up. */
  private furnish(shell: THREE.Group) {
    const { group, frame } = this.interior;
    aboard(group, true);
    this.deformer.bind(frame, new Int8Array(frame.geometry.index!.count / 3).fill(-1));
    const room = (x: number, y: number, z: number) => Math.max(0, Math.min(0.74 - Math.abs(x), 1 - z, 1.2 - y, z + 1.3));
    for (const part of group.children) if (part instanceof THREE.Mesh && part !== frame && part.geometry.index) this.deformer.follow(part, part.userData.shell ? () => 0 : room);
    shell.add(group);
  }

  /** From the driver's seat the roof and windows are left out: the lining takes their place */
  sit(inside: boolean, now: number) {
    this.interior.update(now, inside);
    if (this.seated === inside) return;
    this.seated = inside;
    if (this.isRb19) this.interior.group.visible = inside;
    for (const { geometry, userData } of this.skins) geometry.setDrawRange(0, inside ? userData.outside : Infinity);
    this.glazing.sit(inside);
  }

  /** Break and shed the windows. @param share how many dice one of them may fall into. @returns what there is to hear */
  glaze(dt: number, share: number, debris: Pick<Debris, 'crumb' | 'joinFlake'>) {
    const { car } = this;
    const { cgHeight } = car.spec;
    const shake = Math.min(4, car.crash.frameG * 0.3) + 0.15 + car.speed / 40;
    this.shed ??= {
      crumb: (at, v) => {
        at.y -= cgHeight;
        debris.crumb(at.applyQuaternion(car.orientation).add(car.position), v.applyQuaternion(car.orientation).addScaledVector(car.velocity, 0.75 + 0.2 * Math.random()));
      },
      flake: (f) => {
        f.p.y -= cgHeight;
        if (f.inside) return; // goes along with the car
        f.p.applyQuaternion(car.orientation).add(car.position);
        f.v.applyQuaternion(car.orientation).add(car.velocity);
        f.spin.applyQuaternion(car.orientation);
        f.q.copy(car.orientation);
      },
      die: (f, off, size, sill) => debris.joinFlake(f, off, size, sill),
    };
    return this.glazing.update(car.damage, dt, shake, share, this.shed);
  }

  update(brake: number) {
    const { car, wheels } = this;
    this.root.position.copy(car.position);
    this.root.position.y -= this.sink;
    this.root.quaternion.copy(car.orientation);
    const carWheels = car.wheels;
    const dmgWheels = car.damage.wheels;
    let bottomSum = 0;
    let intact = 0;
    let grounded = 0;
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
      if (!dw.lost) {
        spin.rotation.set(w.spinAngle, 0, 0);
        bottomSum += hub.position.y - w.axle.tire.radius;
        intact++;
        if (w.onGround) grounded++;
      }
      this.arms?.follow(i, hub, dw.lost);
    }
    // Keep under-chassis contact AO tightly planted just above road contact without clipping floor or floating during jumps
    const roadY = intact > 0 ? bottomSum / intact : -car.spec.cgHeight;
    this.contactAo.position.y = Math.min(roadY + this.aoLift, -car.spec.cgHeight + this.aoMaxY);
    const q = car.orientation;
    const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
    const targetAo = smoothstep(0.35, 0.85, upY) * (grounded > 0 ? 0.25 + 0.75 * (grounded / 4) : 0) * this.aoBaseOpacity;
    this.aoOpacity += (targetAo - this.aoOpacity) * (targetAo > this.aoOpacity ? 0.28 : 0.16);
    this.contactAoMat.opacity = this.aoOpacity;
    this.contactAo.visible = this.aoOpacity > 0.01;
    if (this.deformer.update()) this.breakParts();
    this.showLoose();
    if (this.isRb19) {
      const braking = smoothstep(0, 0.1, brake);
      const blink = Math.sin(performance.now() * 0.025) > 0 ? 1 : 0.2;
      const harvest = car.speed > 25 && car.acceleration.z < -6;
      const rainIntensity = braking > 0.05 ? 0.8 + 2.8 * braking : harvest ? 0.35 + 2.2 * blink : this.lampsOn ? 1.4 : 0.45;
      const sideIntensity = braking > 0.05 ? 0.6 + 2.4 * braking : harvest ? 0.25 + 1.8 * blink : this.lampsOn ? 1.1 : 0.35;
      this.brakeLights[0].emissiveIntensity = this.brakeBroken[0] ? 0 : rainIntensity;
      this.brakeLights[1].emissiveIntensity = this.brakeBroken[1] ? 0 : sideIntensity;
    } else {
      const brakeIntensity = (this.lampsOn ? 0.9 : 0.15) + 2.6 * smoothstep(0, 0.1, brake);
      this.brakeLights[0].emissiveIntensity = this.brakeBroken[0] ? 0 : brakeIntensity;
      this.brakeLights[1].emissiveIntensity = this.brakeBroken[1] ? 0 : brakeIntensity;
    }
    for (let i = 0; i < 2; i++) this.headlights[i].emissiveIntensity = this.beams[i] * this.headlightIntensity * (this.lampsOn ? 7 : 1);
    this.reverseLights.emissiveIntensity = car.drivetrain.gear < 0 ? 1.5 : 0;
    if (this.isQuattro || this.isRb19) {
      const load = smoothstep(0.08, 0.9, brake) * smoothstep(4, this.isRb19 ? 55 : 32, car.speed);
      this.brakeHeat += (load - this.brakeHeat) * (load > this.brakeHeat ? (this.isRb19 ? 0.22 : 0.14) : 0.025);
      this.wheelMaterials.steel.emissiveIntensity = smoothstep(0.14, 0.92, this.brakeHeat) * (this.isRb19 ? 3.2 : 2.2);
    }
  }

  /** Move torn-off parts from the car into the world, and back after a repair. */
  private showLoose() {
    const { loose } = this.car.parts;
    if (loose.length === 0 && this.shown.size === 0) return;
    if (loose.length < this.shown.size) {
      this.shown.forEach((object, part) => {
        if (part.kind === 'wheel') {
          const { hub, spin, upright } = this.wheels[part.index];
          hub.add(spin);
          if (upright) {
            hub.add(upright);
            upright.rotation.x = 0;
          }
          aboard(spin, true);
          spin.position.set(0, 0, 0);
        } else {
          for (const piece of object.children) (piece as THREE.Mesh).geometry.dispose();
        }
      });
      this.shown.clear();
      this.loose.clear();
      this.deformer.mend();
    }
    const panels = panelsFor(this.car.spec.bodyProfile);
    for (let i = 0; i < loose.length; i++) {
      const part = loose[i];
      let object = this.shown.get(part);
      if (!object) {
        if (part.kind === 'wheel') {
          const { spin, upright } = this.wheels[part.index];
          object = spin;
          if (upright) {
            upright.rotation.x = -this.car.wheels[part.index].spinAngle;
            object.add(upright);
          }
          aboard(object, false);
        } else {
          const { cgHeight } = this.car.spec;
          const { at, thick, spring } = panels[part.index];
          const centre = part.centre.clone().setY(part.centre.y + cgHeight);
          object = new THREE.Group();
          for (const piece of this.deformer.cut(part.index, centre, centre.clone().sub(at), thick, spring)) object.add(piece);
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
    this.brakeBroken[0] = this.lampBroken(0, this.lampRearZ);
    this.brakeBroken[1] = this.lampBroken(1, this.lampRearZ);
    for (let i = 0; i < this.headlights.length; i++) {
      const m = this.headlights[i];
      const broken = this.lampBroken(i, this.lampFrontZ);
      this.beams[i] = broken ? 0 : 1;
      m.color.setHex(broken ? 0x3a3d40 : this.headlightColor);
    }
  }
}
