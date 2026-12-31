import * as THREE from 'three';
import type { World } from '../world/kit';
import { GROW, LAYERS, LEVELS, type Lit, type Patch, type Shape, SHEETS, thrown } from './bounceField';
import type { Order, Reply } from './bounce.worker';
import { CLIMATE, type Daylight } from './climate';

/**
 * How much of the sky each spot of the map sees, and what the ground and the houses around throw back at it. A worker
 * keeps two grids of such spots around the eye (bounceField.ts). Here they become one texture, which every lit material
 * asks: four looks for each pixel, eight in the narrow strip where the fine grid gives way to the coarse one.
 *
 * It takes the place of light from below that was the same everywhere, and holds back sky that is out of sight: from
 * dull surfaces as from shining ones. Far off, and until the worker is done, everything is lit as in an open field.
 */

/**
 * Written once, it reaches all materials: three.js hands on a plain array as it is.
 * How much the fine and the coarse grid count, how bright ground is against the sky without any of this, the most that light thrown back may be |
 * light that open ground throws back, how far from a wall it is asked, m |
 * for each grid: middle x and z, one over its width, how far it reaches, m | for each grid: first height, and how layers follow from there
 */
export const BOUNCE = new Float32Array(6 * 4);
// Before there is a map, nothing is to be divided by zero
BOUNCE[2] = 0.4;
const DEPTH = SHEETS * LEVELS.length;
const neutral = new Uint16Array(4);

/** One for all, as it is asked for by materials long before there is a map */
const field = new THREE.Data3DTexture(neutral, 1, 1, 1);
field.format = THREE.RGBAFormat;
field.type = THREE.HalfFloatType;
field.magFilter = field.minFilter = THREE.LinearFilter;
field.wrapS = field.wrapT = THREE.RepeatWrapping;
field.wrapR = THREE.ClampToEdgeWrapping;
field.needsUpdate = true;
// three.js copies its own uniforms for each material, and textures in them as well: this one has to stay one
field.clone = () => field;
export const BOUNCE_UNIFORMS = { uBounce: { value: BOUNCE }, uBounceField: { value: field as THREE.Data3DTexture } };

/**
 * `bounceFind` once for each pixel, then `bounceDull` for light on what is dull and `bounceShine` for mirrored light.
 * With BOUNCE_LIGHT it leaves out from which side light is thrown back, and guesses it from how much sky there is.
 */
export const BOUNCE_PARS = /* glsl */ `
#ifndef BOUNCE_ON
#define BOUNCE_ON
uniform highp sampler3D uBounceField;
uniform vec4 uBounce[ 6 ];
/** Twice the mean direction in which there is sky, and its share of all directions. Light from all else, and twice the direction of that. */
vec4 bounceSky = vec4( 0.0, 0.5, 0.0, 0.5 );
vec3 bounceGlow = vec3( 0.0 ), bounceWay = vec3( 0.0, -1.0, 0.0 );
void bounceRead( vec4 box, vec4 tall, float from, vec3 at, float much ) {
	vec2 on = at.xz * box.z;
	float high = at.y - textureLod( uBounceField, vec3( on, from * ${(1 / DEPTH).toFixed(8)} ), 0.0 ).r - tall.x;
	float layer = from + ( high < 0.0 ? 2.0 + max( high * tall.w, - 1.0 ) : min( 2.0 + log2( 1.0 + high * tall.y ) * tall.z, ${LAYERS}.0 ) );
	bounceSky += much * textureLod( uBounceField, vec3( on, layer * ${(1 / DEPTH).toFixed(8)} ), 0.0 );
	bounceGlow += much * textureLod( uBounceField, vec3( on, ( layer + ${LAYERS}.0 ) * ${(1 / DEPTH).toFixed(8)} ), 0.0 ).rgb;
#ifndef BOUNCE_LIGHT
	bounceWay += much * textureLod( uBounceField, vec3( on, ( layer + ${LAYERS * 2}.0 ) * ${(1 / DEPTH).toFixed(8)} ), 0.0 ).rgb;
#endif
}
bool bounceFound = false;
void bounceFind( vec3 at, vec3 face ) {
	// Whoever needs it first pays for it
	if ( bounceFound ) return;
	bounceFound = true;
	// Off the surface, so that a wall is lit by its own street
	at += face * uBounce[ 1 ].w;
	vec2 near = abs( at.xz - uBounce[ 2 ].xy ), far = abs( at.xz - uBounce[ 3 ].xy );
	float a = uBounce[ 0 ].x * clamp( ( uBounce[ 2 ].w - max( near.x, near.y ) ) * 0.0625, 0.0, 1.0 );
	float b = ( 1.0 - a ) * uBounce[ 0 ].y * clamp( ( uBounce[ 3 ].w - max( far.x, far.y ) ) * 0.008, 0.0, 1.0 );
	float rest = 1.0 - a - b;
	bounceSky = vec4( 0.0, 0.5, 0.0, 0.5 ) * rest;
	bounceGlow = vec3( 0.5 * rest );
	bounceWay = vec3( 0.0, - 1.0, 0.0 );
#ifndef BOUNCE_LIGHT
	bounceWay *= rest;
#endif
	// Read at one spot of the shader only: whatever is written twice is built twice, in every material
	for ( int grid = 0; grid < 2; grid ++ ) {
		float much = grid == 0 ? a : b;
		if ( much > 0.0 ) bounceRead( grid == 0 ? uBounce[ 2 ] : uBounce[ 3 ], grid == 0 ? uBounce[ 4 ] : uBounce[ 5 ], grid == 0 ? 0.5 : ${SHEETS}.5, at, much );
	}
	// It is a multiple of what open ground throws back. At dawn that is twenty times as much as at night, and until the worker has been there the lamps would be as well.
	bounceGlow = min( bounceGlow, uBounce[ 0 ].w ) * uBounce[ 1 ].rgb;
#ifdef BOUNCE_LIGHT
	// In the open it comes from the ground, in a lane from everywhere
	bounceWay.y = - min( 2.0 * bounceSky.w, 1.0 );
#endif
}
/** @param light of an open sky over plain ground, as it falls on a surface that faces this way */
vec3 bounceDull( vec3 light, vec3 face ) {
	return light * ( max( bounceSky.w + dot( bounceSky.xyz, face ), 0.0 ) / mix( uBounce[ 0 ].z, 1.0, 0.5 + 0.5 * face.y ) )
		+ bounceGlow * max( 1.0 + dot( bounceWay, face ), 0.0 );
}
/** How bright the day is there, against one in the open. For what is not lit by lamps of the scene, such as rooms behind windows. */
float bounceDay() {
	const vec3 lum = vec3( 0.2126, 0.7152, 0.0722 );
	float ground = max( dot( uBounce[ 1 ].rgb, lum ), 1e-5 ), sky = ground / max( uBounce[ 0 ].z, 0.05 );
	return min( 2.0 * ( bounceSky.w * sky + dot( bounceGlow, lum ) ) / ( sky + ground ), 1.5 );
}
/** Share of the sky there, for light mirrored from this direction. The coarser the surface, the wider it looks. */
float bounceOpen( vec3 way, float rough ) {
	float seen = clamp( ( bounceSky.w + dot( bounceSky.xyz, way ) ) / max( 0.5 + 0.5 * way.y, 0.2 ), 0.0, 1.0 );
	float open = mix( smoothstep( 0.12, 0.88, seen ), seen, rough ) * smoothstep( - 0.12 - 0.6 * rough, 0.12 + 0.6 * rough, way.y );
#ifdef BOUNCE_LIGHT
	// Nothing but the sky is mirrored here, and to that share trees and houses are a haze: a puddle far off would be a patch of snow.
	// How high they rise all around follows from how much sky there is, and on which side they do from where most of it is.
	float rise = max( 1.0 - 2.0 * bounceSky.w - 1.57 * dot( bounceSky.xz, way.xz ) / max( length( way.xz ), 0.05 ), 0.0 );
	// Between crowns and roofs a quarter of it still comes through.
	open *= mix( 0.25 + 0.75 * smoothstep( 0.5 * rise - 0.06, 1.5 * rise + 0.06, way.y ), 1.0, smoothstep( 0.1, 0.45, rough ) );
#endif
	return open;
}
vec3 bounceShine( vec3 light, vec3 way, float rough ) {
	float open = bounceOpen( way, rough ), glow = max( 1.0 + 1.2 * dot( bounceWay, way ), 0.0 );
#ifdef BOUNCE_LIGHT
	// A mirror that looks at a house sees that house, not the mean of it and all the sky beside it
	glow = mix( min( ( 1.0 - open ) / max( 1.0 - bounceSky.w, 0.3 ), 3.0 ), glow, smoothstep( 0.1, 0.45, rough ) );
#endif
	return light * open + bounceGlow * ( RECIPROCAL_PI * glow );
}
#endif
`;

/** Right after the sky has been looked up for a mirrored direction, before anything nearer is laid over it */
export const BOUNCE_MIRROR = /* glsl */ `
#ifdef BOUNCE_ON
	envMapColor.rgb = bounceShine( envMapColor.rgb * envMapIntensity, reflectVec, roughness ) / max( envMapIntensity, 1e-3 );
#endif`;

const LOOK_UP = 'vec4 envMapColor = textureLod( envMap, envMapRotation * reflectVec, roughnessToMip( roughness ) );';
const LIT = '#if defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG )';
const NAMES = ['envmap_common_pars_fragment', 'envmap_physical_pars_fragment', 'lights_fragment_begin', 'lights_fragment_maps'] as const;
let stock: Record<string, string> | undefined;

/** For every lit material at once. Call after whatever else changes the lights, and before the first shader is made. */
export function installBounce(light = false) {
  if (stock) return;
  const chunks = THREE.ShaderChunk as Record<string, string>;
  stock = Object.fromEntries(NAMES.map((n) => [n, chunks[n]]));
  if (!stock.envmap_physical_pars_fragment.includes(LOOK_UP)) throw new Error('three.js changed how it looks up the sky');
  chunks.envmap_common_pars_fragment = `${LIT}\n${light ? '#define BOUNCE_LIGHT' : ''}\n${BOUNCE_PARS}\n#endif\n${stock.envmap_common_pars_fragment}`;
  chunks.envmap_physical_pars_fragment = stock.envmap_physical_pars_fragment.replace(LOOK_UP, `${LOOK_UP}${BOUNCE_MIRROR}`);
  chunks.lights_fragment_begin = `${stock.lights_fragment_begin}
#ifdef BOUNCE_ON
	vec3 bounceFace = ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz;
	bounceFind( ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz + cameraPosition, bounceFace );
	#if defined( RE_IndirectSpecular )
		radiance *= bounceOpen( ( vec4( reflect( - geometryViewDir, geometryNormal ), 0.0 ) * viewMatrix ).xyz, material.roughness );
		#ifdef USE_CLEARCOAT
			clearcoatRadiance *= bounceOpen( ( vec4( reflect( - geometryViewDir, geometryClearcoatNormal ), 0.0 ) * viewMatrix ).xyz, material.clearcoatRoughness );
		#endif
	#endif
#endif
`;
  chunks.lights_fragment_maps = `${stock.lights_fragment_maps}
#if defined( BOUNCE_ON ) && defined( RE_IndirectDiffuse )
	irradiance = bounceDull( irradiance, bounceFace );
#endif
`;
  for (const { uniforms } of [...Object.values(THREE.ShaderLib), { uniforms: THREE.UniformsLib.lights }] as { uniforms: Record<string, THREE.IUniform> }[]) {
    if (uniforms.directionalLights) Object.assign(uniforms, BOUNCE_UNIFORMS);
  }
}

/** Back to three.js's own, for tests */
export function resetBounce() {
  if (stock) Object.assign(THREE.ShaderChunk, stock);
  stock = undefined;
}

/** A mesh of the map, to be handed to the worker once the eye comes near */
interface Piece { x0: number; x1: number; z0: number; z1: number; bytes: number; sent: boolean; take(id: number): Shape }

const averages = new WeakMap<THREE.Texture, THREE.Color>();
/** Average colour of a drawing, linear light */
function average(map: THREE.Texture | null) {
  if (!map) return new THREE.Color(1, 1, 1);
  let mean = averages.get(map);
  if (mean) return mean;
  averages.set(map, (mean = new THREE.Color(0.5, 0.5, 0.5)));
  const image = map.image as (CanvasImageSource & { data?: ArrayLike<number> }) | undefined;
  let data = image?.data;
  if (!data && image && typeof document !== 'undefined') try {
    const c = document.createElement('canvas'), n = (c.width = c.height = 16);
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(image, 0, 0, n, n);
    ({ data } = ctx.getImageData(0, 0, n, n));
  } catch { /* a picture without pixels */ }
  if (!data || data.length < 4) return mean;
  // A few hundred dots of a large one will do
  const dot = new THREE.Color(), step = Math.max(1, data.length >> 11) * 4;
  let n = 0;
  mean.setRGB(0, 0, 0);
  for (let i = 0; i + 2 < data.length; i += step, n++) mean.add(dot.setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, map.colorSpace || THREE.SRGBColorSpace));
  mean.multiplyScalar(1 / n);
  return mean;
}

/** Everything on a map that stands still, is no mere trim, and cannot be seen through */
export function shapesOf(world: Pick<World, 'group' | 'trees'>): { list: Piece[]; crowns: Float32Array } {
  const list: Piece[] = [];
  const box = new THREE.Box3();
  world.group.updateMatrixWorld(true);
  world.group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || mesh.name.endsWith(':trim')) return;
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    if (!(mat.isMeshStandardMaterial || (mat as unknown as THREE.MeshLambertMaterial).isMeshLambertMaterial) || mat.transparent || mat.alphaTest > 0 || mat.alphaToCoverage) return;
    const g = mesh.geometry, position = g.attributes.position as THREE.BufferAttribute | undefined;
    if (!position || (position as unknown as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute || !(position.array instanceof Float32Array)) return;
    // Lists for the distance may lie behind the full one, or will, see world/thin.ts
    const { start } = g.drawRange, corners = Math.min(g.drawRange.count, (g.index ? g.index.count : position.count) - start);
    if (corners < 3) return;
    if (!g.boundingBox) g.computeBoundingBox();
    box.copy(g.boundingBox!).applyMatrix4(mesh.matrixWorld);
    // Now, as later on it may have been packed for the graphics card, and nobody can look at it any more
    const mean = average(mat.map);
    const still = mesh.matrixWorld.elements.every((v, i) => v === (i % 5 ? 0 : 1));
    list.push({
      x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z, bytes: position.array.byteLength + corners * 4, sent: false,
      take: (id) => {
        const { color } = mat, colour = mat.vertexColors ? (g.attributes.color as THREE.BufferAttribute | undefined) : undefined;
        const index = g.index ? (g.index.array.slice(start, start + corners) as Uint16Array | Uint32Array) : Uint32Array.from({ length: corners }, (_, i) => start + i);
        const bytes = colour?.array instanceof Uint8Array, light = colour?.array instanceof Float32Array;
        return {
          id, position: position.array.slice() as Float32Array, index, size: colour?.itemSize, rgb: [mean.r * color.r, mean.g * color.g, mean.b * color.b], thin: mat.side === THREE.DoubleSide,
          colour: bytes || light ? (colour!.array.slice() as Uint8Array) : undefined, matrix: still ? undefined : mesh.matrixWorld.toArray(),
        };
      },
    });
  });
  return { list, crowns: world.trees?.shelter() ?? new Float32Array(0) };
}

/** How dark shadows are without any of this, see lighting.ts */
const SHADE = 0.9;
/** Bytes handed to the worker in one frame */
const BITE = 1.5e6;
/** Meshes nearer than the first are sent, and forgotten beyond the second, m */
const WITHIN = 1080, BEYOND = 1500;

export interface BounceOptions {
  /** Spots along a side of each grid: 128, or 64 where the chip is small */
  spots: number;
  rays: number;
}

/** Keeps the grids around the eye, and their texture up to date. Costs the page next to nothing: the work is done elsewhere. */
export class Bounce {
  private readonly worker?: Worker;
  private readonly pieces: Piece[];
  private readonly part = new THREE.Data3DTexture(neutral, 1, 1, 1);
  private readonly region = new THREE.Box3();
  private readonly spot = new THREE.Vector3();
  /** What hangs in each place of the field */
  private readonly hung = new Map<number, Patch>();
  private readonly arrived: Patch[] = [];
  /** Where the grids have been sent, in blocks of the fine one, and whether they have got there */
  private readonly asked = { x: NaN, z: NaN, trip: 0 };
  private readonly want: [number, number] = [0, 0];
  /** Middle of each grid, to which what is shown glides: a jump would be seen where the fine one gives way to the coarse one */
  private readonly goal = new Float32Array(LEVELS.length * 2);
  private toSend = 0;
  private broken = false;
  private calm = false;
  private readonly spots: number;
  private hour = NaN;
  private now?: Lit;
  private told?: Lit;
  private sinceLight = 9;
  /** For tests and photographs: whether all is as it should be */
  settled = false;
  /** Without it, everything is lit as in an open field: to compare */
  shown = true;

  constructor(private readonly renderer: THREE.WebGLRenderer, world: World, options: BounceOptions, make = () => new Worker(new URL('./bounce.worker.ts', import.meta.url), { type: 'module' })) {
    this.spots = options.spots;
    BOUNCE.fill(0);
    BOUNCE[7] = LEVELS[0].probe * 0.5;
    BOUNCE[2] = 0.4;
    LEVELS.forEach((l, i) => {
      const wide = l.probe * options.spots;
      BOUNCE.set([0, 0, 1 / wide, wide / 2 - l.probe * 8], (2 + i) * 4);
      BOUNCE.set([l.first, (GROW - 1) / l.step, 1 / Math.log2(GROW), 1 / (l.first + 0.6)], (4 + i) * 4);
    });
    const { list, crowns } = shapesOf(world);
    this.pieces = list;
    this.part.format = THREE.RGBAFormat;
    this.part.type = THREE.HalfFloatType;
    if (typeof Worker === 'undefined') return;
    try { this.worker = make(); } catch { return; }
    this.worker.onerror = () => this.stop();
    this.worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ('data' in data) this.arrived.push(data);
      else this.there(data);
    };
    const n = options.spots, data = new Uint16Array(n * n * DEPTH * 4);
    field.dispose();
    field.image = { data: data, width: n, height: n, depth: DEPTH } as typeof field.image;
    field.needsUpdate = true;
    renderer.domElement?.addEventListener('webglcontextlost', this.gather);
    this.send({ open: { ...options, bed: world.water ? world.water.level : -1e4 }, lamps: (world.lamps?.at ?? []) as [number, number][], crowns }, [crowns.buffer]);
  }

  private send(order: Order, give: ArrayBufferLike[] = []) { this.worker?.postMessage(order, give as Transferable[]); }

  /** Light of this hour, as the materials get it from the lamps of the scene */
  private relight(light: Daylight, power: number) {
    const u = CLIMATE, sun = light.sun, lum = (c: { r: number; g: number; b: number }) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    // What the picture of the sky brings on top of the plain light from above, see lighting.ts
    const from = (c: 'r' | 'g' | 'b') => light.hemiSky[c] * light.hemi + 0.5 * Math.PI * (0.5 * u.uSkyZenith.value[c] + 0.5 * u.uSkySide.value[c]);
    const sky = { r: from('r'), g: from('g'), b: from('b') };
    const ground = lum(light.hemiGround) * light.hemi + 0.5 * Math.PI * 0.27 * light.bounce;
    BOUNCE[2] = Math.min(1.2, Math.max(0.05, ground / Math.max(lum(sky), 1e-3)));
    const night = u.uNight.value * 1.4, { toLight: w } = light;
    const now: Lit = { way: [w.x, w.y, w.z], sun: [sun.r * power, sun.g * power, sun.b * power], sky: [sky.r, sky.g, sky.b], lamp: [night, night * 0.66, night * 0.34] };
    const unit = thrown(now), one = 0.2126 * unit[0] + 0.7152 * unit[1] + 0.0722 * unit[2];
    BOUNCE.set(unit, 4);
    // More than all but one spot in a thousand has: walls in a low sun, and what is right below a lamp
    BOUNCE[3] = 2.4 + (0.07 * lum(sun) * power * Math.hypot(w.x, w.z) + 0.22 * night) / one;
    return now;
  }

  /** @param eye whoever looks. @param light and the hour he does it at. @param sun and its lamp. @returns whether the light has just come to rest: time for mirrors to look again */
  update(eye: THREE.Vector3, light: Daylight, dt: number, sun?: THREE.DirectionalLight) {
    const { toLight: w, hemiSky: h } = light, u = CLIMATE;
    // One number that is another as soon as any of them is
    const hour = w.x * 7.13 + w.y * 11.7 + w.z * 3.31 + light.power * 0.0913 + light.hemi * 0.771 + light.bounce * 0.517 + u.uNight.value * 1.93 + h.r * 0.31 + h.b * 0.57 + u.uSkyZenith.value.b * 0.213 + u.uSkySide.value.r * 0.173;
    if (hour !== this.hour) { this.hour = hour; this.now = this.relight(light, light.power); }
    if (!this.worker) return false;
    // Shade is let have a tenth of the sun, for want of all this. Now it need not.
    if (sun) sun.shadow.intensity = SHADE + (1 - SHADE) * BOUNCE[1];
    if (this.broken) return false;
    this.sinceLight += dt;
    // Gliding from one hour to the next, now and then is enough: how bright it is follows at once in any case
    if (this.now !== this.told && this.sinceLight > 0.7) {
      this.told = this.now;
      this.sinceLight = 0;
      this.settled = false;
      this.send({ light: this.now });
    }
    this.fetch(eye);
    // One part a frame while driving; more at the start, or when another hour has to be hung up
    for (let i = BOUNCE[0] > 0 ? Math.min(6, 1 + (this.arrived.length >> 4)) : 6; i > 0 && this.arrived.length; i--) this.hang(this.arrived.shift()!);
    let calm = this.settled && !this.arrived.length;
    for (let i = 0; i < LEVELS.length; i++) {
      if (Math.abs((this.shown ? this.want[i] : 0) - BOUNCE[i]) > 0.03) calm = false;
      BOUNCE[i] += Math.max(-1, Math.min(1, (this.shown ? this.want[i] : 0) - BOUNCE[i])) * Math.min(1, dt * 1.6);
      // What comes in ahead takes the place of what lies behind. Until the middle has followed, that rim is not to be looked at.
      const at = (2 + i) * 4, block = LEVELS[i].probe * 8, half = (LEVELS[i].probe * this.spots) / 2, glide = Math.min(1, dt * 3);
      for (let k = 0; k < 2; k++) {
        const off = this.goal[i * 2 + k] - BOUNCE[at + k];
        BOUNCE[at + k] = Math.abs(off) < 0.02 ? this.goal[i * 2 + k] : BOUNCE[at + k] + off * glide;
      }
      const late = Math.max(Math.abs(Math.round(eye.x / block) * block - BOUNCE[at]), Math.abs(Math.round(eye.z / block) * block - BOUNCE[at + 1]));
      BOUNCE[at + 3] = Math.min(Math.max(0, half - block - Math.max(0, late - block)), BOUNCE[at + 3] + dt * block * 2);
    }
    const news = calm && !this.calm;
    this.calm = calm;
    return news;
  }

  /** Hands over the meshes around the eye, then tells the worker to go there */
  private fetch(eye: THREE.Vector3) {
    const block = LEVELS[0].probe * 8, x = Math.round(eye.x / block), z = Math.round(eye.z / block), { asked, pieces } = this;
    if (x === asked.x && z === asked.z) return;
    let bytes = 0;
    for (let n = pieces.length; n > 0; n--) {
      const id = this.toSend++ % pieces.length, p = pieces[id];
      const away = Math.hypot(Math.max(p.x0 - eye.x, eye.x - p.x1, 0), Math.max(p.z0 - eye.z, eye.z - p.z1, 0));
      if (p.sent) {
        if (away > BEYOND) { p.sent = false; this.send({ drop: id }); }
      } else if (away < WITHIN) {
        p.sent = true;
        const shape = p.take(id);
        this.send({ shape }, [shape.position.buffer, shape.index.buffer, ...(shape.colour ? [shape.colour.buffer] : [])]);
        // The rest with the next picture
        if ((bytes += p.bytes) > BITE) return;
      }
    }
    // After a leap nothing of what is there fits any more
    if (!(Math.abs(x - asked.x) + Math.abs(z - asked.z) < 3)) { BOUNCE[0] = BOUNCE[1] = this.want[0] = this.want[1] = 0; asked.trip++; }
    asked.x = x;
    asked.z = z;
    this.settled = false;
    this.send({ to: [eye.x, eye.z], trip: asked.trip });
  }

  private there({ level, middle, trip, all }: Exclude<Reply, Patch>) {
    if (trip !== this.asked.trip) return;
    if (all) this.settled = true;
    // Only once every part before it hangs in place
    this.arrived.push({ level: level - 9, x: middle[0], z: middle[1] } as Patch);
  }

  private hang(p: Patch) {
    if (p.level < 0) {
      const l = p.level + 9;
      this.goal[l * 2] = p.x;
      this.goal[l * 2 + 1] = p.z;
      // Nothing is to be seen of it yet: no need to glide there
      if (!BOUNCE[l]) { BOUNCE[(2 + l) * 4] = p.x; BOUNCE[(2 + l) * 4 + 1] = p.z; }
      this.want[l] = 1;
      return;
    }
    const { part, region, spot } = this, from = p.level * SHEETS;
    // Kept as well, for the day the graphics chip forgets everything: only then is it put together
    // The last to come is the last in it, as their rims lie over each other
    const place = (p.level * 1024 + p.z) * 1024 + p.x;
    this.hung.delete(place);
    this.hung.set(place, p);
    part.image = { data: p.data, width: p.w, height: p.d, depth: SHEETS } as typeof part.image;
    region.min.set(0, 0, 0);
    region.max.set(p.w, p.d, SHEETS);
    this.renderer.copyTextureToTexture(part, field, region, spot.set(p.x, p.z, from));
  }

  /** The graphics chip has forgotten everything: `field` is about to be sent again, with all that hangs in it. Two numbers at a time. */
  private readonly gather = () => {
    const { data, width: n } = field.image as unknown as { data: Uint16Array; width: number }, all = new Uint32Array(data.buffer, data.byteOffset, data.length / 2);
    for (const p of this.hung.values()) {
      const fresh = new Uint32Array(p.data.buffer, p.data.byteOffset, p.data.length / 2), row = p.w * 2;
      for (let k = 0, at = 0; k < SHEETS; k++) for (let j = 0; j < p.d; j++, at += row) all.set(fresh.subarray(at, at + row), ((p.level * SHEETS + k) * n * n + (p.z + j) * n + p.x) * 2);
    }
  };

  /** Everything is lit as in an open field again */
  dispose() { this.stop(); }

  private stop() {
    this.renderer.domElement?.removeEventListener('webglcontextlost', this.gather);
    this.worker?.terminate();
    this.broken = true;
    this.arrived.length = 0;
    BOUNCE[0] = BOUNCE[1] = this.want[0] = this.want[1] = 0;
  }
}
