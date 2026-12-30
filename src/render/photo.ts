import * as THREE from 'three';
import { asset } from '../assets';
import { chosenQuality, effectiveCost, isHandheld } from './quality';
import { chainOnBeforeCompile } from './shaders';
import { CLIMATE } from './climate';
import { NOISE_PARS, RELIEF, SURFACE, useNoise } from './noise';
import { STREET, STREET_RADIANCE, STREET_UNIFORMS } from './reflections';
import { HASH_GLSL } from '../random';
import { condense, Doorman, heft, nextFrame, prominence, TextureStream } from './textureStream';

/**
 * Photographed surfaces (CC0, from ambientCG) laid over the materials drawn in code.
 * The drawn ones are there from the first picture and give each surface its tone; the photos
 * arrive afterwards, fade in, and bring grain, relief and shine. Without them the game still works.
 */
export type Photo =
  | 'asphalt' | 'concrete' | 'stone' | 'setts' | 'grass' | 'sand' | 'plaster' | 'slate'
  | 'meadow' | 'litter' | 'earth' | 'gravel' | 'chippings' | 'flags' | 'cobble'
  | 'roughcast' | 'limewash' | 'worn' | 'granite' | 'ashlar' | 'brick' | 'planks'
  | 'tiles' | 'flat-tile' | 'bark' | 'metal';

/** Width of the ground or wall each photo shows, m */
const SPAN: Record<Photo, number> = { asphalt: 2.4, concrete: 2.2, stone: 2.6, setts: 1.5, grass: 1.9, sand: 3.5, plaster: 2, slate: 2.2,
  meadow: 1.5, litter: 1.7, earth: 1.6, gravel: 0.9, chippings: 1.9, flags: 1.9, cobble: 1.15,
  roughcast: 0.9, limewash: 2.4, worn: 2.4, granite: 2, ashlar: 1.8, brick: 1.8, planks: 1,
  tiles: 2.9, 'flat-tile': 2.9, bark: 0.9, metal: 2.4,
};

/**
 * Physically calibrated dielectric PBR profile per material class.
 * - dryMin/dryMax: target dry roughness range (porous dirt/sand/grass 0.88–0.97; dry asphalt 0.78–0.88; stone/cobble 0.65–0.92)
 * - porous: how much water it drinks, 0..1. Little: a film that shines soon lies on it. Much: it turns dark, but stays dull (see weathered.ts)
 * - microNormal: amplitude of the noise's relief for raking sunlight
 * - grainFreq / grainAmp: world-space micro-grain frequency (m^-1) & tonal amplitude
 * - style: 0 neutral/mineral, 1 asphalt/road (aggregate + tire ruts), 2 gravel/earth (ochre pebbles + mineral sparkle),
 *          3 coastal sand (wind ripples + quartz glint), 4 organic grass/meadow/litter, 5 masonry/cobbles
 * - ao: crevice / wall-base / gutter contact AO strength
 * - bumpy: variance of the slopes in the photo, measured. Where its mipmaps flatten them, shine spreads by as much.
 */
interface SurfaceProfile {
  dryMin: number;
  dryMax: number;
  porous: number;
  microNormal: number;
  grainFreq: number;
  grainAmp: number;
  style: number;
  ao: number;
  bumpy: number;
}

const SURFACE_PROFILE: Record<Photo, SurfaceProfile> = {
  asphalt:     { dryMin: 0.78, dryMax: 0.88, porous: 0.38, microNormal: 0.34, grainFreq: 16.0, grainAmp: 0.13, style: 1, ao: 0.28, bumpy: 0.012 },
  chippings:   { dryMin: 0.82, dryMax: 0.92, porous: 0.45, microNormal: 0.42, grainFreq: 13.0, grainAmp: 0.16, style: 1, ao: 0.30, bumpy: 0.017 },
  gravel:      { dryMin: 0.88, dryMax: 0.96, porous: 0.82, microNormal: 0.44, grainFreq: 9.5,  grainAmp: 0.19, style: 2, ao: 0.26, bumpy: 0.048 },
  earth:       { dryMin: 0.89, dryMax: 0.97, porous: 0.90, microNormal: 0.40, grainFreq: 8.5,  grainAmp: 0.18, style: 2, ao: 0.28, bumpy: 0.053 },
  sand:        { dryMin: 0.88, dryMax: 0.96, porous: 0.80, microNormal: 0.36, grainFreq: 15.0, grainAmp: 0.14, style: 3, ao: 0.18, bumpy: 0.052 },
  grass:       { dryMin: 0.89, dryMax: 0.97, porous: 0.90, microNormal: 0.28, grainFreq: 4.5,  grainAmp: 0.16, style: 4, ao: 0.20, bumpy: 0.044 },
  meadow:      { dryMin: 0.89, dryMax: 0.97, porous: 0.90, microNormal: 0.30, grainFreq: 4.0,  grainAmp: 0.17, style: 4, ao: 0.22, bumpy: 0.028 },
  litter:      { dryMin: 0.90, dryMax: 0.97, porous: 0.85, microNormal: 0.36, grainFreq: 7.0,  grainAmp: 0.18, style: 4, ao: 0.26, bumpy: 0.048 },
  bark:        { dryMin: 0.88, dryMax: 0.96, porous: 0.75, microNormal: 0.38, grainFreq: 8.0,  grainAmp: 0.15, style: 4, ao: 0.22, bumpy: 0.061 },
  setts:       { dryMin: 0.65, dryMax: 0.88, porous: 0.22, microNormal: 0.42, grainFreq: 6.2,  grainAmp: 0.15, style: 5, ao: 0.34, bumpy: 0.068 },
  cobble:      { dryMin: 0.66, dryMax: 0.90, porous: 0.25, microNormal: 0.44, grainFreq: 5.5,  grainAmp: 0.16, style: 5, ao: 0.36, bumpy: 0.051 },
  flags:       { dryMin: 0.70, dryMax: 0.90, porous: 0.30, microNormal: 0.30, grainFreq: 3.6,  grainAmp: 0.12, style: 5, ao: 0.30, bumpy: 0.059 },
  concrete:    { dryMin: 0.76, dryMax: 0.92, porous: 0.50, microNormal: 0.30, grainFreq: 11.0, grainAmp: 0.12, style: 0, ao: 0.34, bumpy: 0.009 },
  stone:       { dryMin: 0.68, dryMax: 0.90, porous: 0.50, microNormal: 0.34, grainFreq: 4.8,  grainAmp: 0.13, style: 5, ao: 0.42, bumpy: 0.002 },
  granite:     { dryMin: 0.66, dryMax: 0.88, porous: 0.40, microNormal: 0.40, grainFreq: 5.2,  grainAmp: 0.16, style: 5, ao: 0.44, bumpy: 0.019 },
  ashlar:      { dryMin: 0.68, dryMax: 0.88, porous: 0.55, microNormal: 0.32, grainFreq: 4.2,  grainAmp: 0.13, style: 5, ao: 0.40, bumpy: 0.136 },
  brick:       { dryMin: 0.74, dryMax: 0.92, porous: 0.70, microNormal: 0.36, grainFreq: 6.8,  grainAmp: 0.15, style: 5, ao: 0.42, bumpy: 0.017 },
  worn:        { dryMin: 0.74, dryMax: 0.94, porous: 0.60, microNormal: 0.46, grainFreq: 6.5,  grainAmp: 0.18, style: 5, ao: 0.38, bumpy: 0.016 },
  plaster:     { dryMin: 0.74, dryMax: 0.92, porous: 0.60, microNormal: 0.24, grainFreq: 9.0,  grainAmp: 0.11, style: 0, ao: 0.40, bumpy: 0.011 },
  roughcast:   { dryMin: 0.80, dryMax: 0.94, porous: 0.70, microNormal: 0.36, grainFreq: 12.0, grainAmp: 0.14, style: 0, ao: 0.42, bumpy: 0.067 },
  limewash:    { dryMin: 0.76, dryMax: 0.92, porous: 0.60, microNormal: 0.24, grainFreq: 8.5,  grainAmp: 0.12, style: 0, ao: 0.40, bumpy: 0.026 },
  slate:       { dryMin: 0.56, dryMax: 0.78, porous: 0.12, microNormal: 0.28, grainFreq: 5.0,  grainAmp: 0.10, style: 5, ao: 0.08, bumpy: 0.114 },
  tiles:       { dryMin: 0.68, dryMax: 0.86, porous: 0.45, microNormal: 0.30, grainFreq: 4.5,  grainAmp: 0.11, style: 5, ao: 0.08, bumpy: 0.239 },
  'flat-tile': { dryMin: 0.66, dryMax: 0.85, porous: 0.40, microNormal: 0.28, grainFreq: 5.5,  grainAmp: 0.10, style: 5, ao: 0.08, bumpy: 0.122 },
  planks:      { dryMin: 0.76, dryMax: 0.92, porous: 0.60, microNormal: 0.28, grainFreq: 7.5,  grainAmp: 0.13, style: 0, ao: 0.24, bumpy: 0.020 },
  metal:       { dryMin: 0.36, dryMax: 0.62, porous: 0.00, microNormal: 0.14, grainFreq: 9.0,  grainAmp: 0.08, style: 0, ao: 0.16, bumpy: 0.183 },
};

/**
 * Photos of straight courses. Each course slides along by an amount of its own, so that no wall repeats; joints stay
 * where they are. `rows` to a photo, where the first joint is (0..1 of a course, counted upwards), and into how many
 * steps the slide falls: for tiles, whose own joints run on from one course to the next. `upright`: boards, not courses.
 */
interface Courses { rows: number; joint: number; steps?: number; stepJoint?: number; upright?: boolean }
const COURSES: Partial<Record<Photo, Courses>> = {
  setts: { rows: 12, joint: 0.87 }, brick: { rows: 18, joint: 0.52 }, ashlar: { rows: 6, joint: 0.91 }, slate: { rows: 16, joint: 0.54 },
  tiles: { rows: 11, joint: 0.59, steps: 19, stepJoint: 0.01 }, 'flat-tile': { rows: 13, joint: 0.57, steps: 11, stepJoint: 0.07 },
  planks: { rows: 7, joint: 0.49, upright: true },
};
/** Stones of all shapes: no course to slide, and none may be turned */
const RUBBLE: ReadonlySet<Photo> = new Set(['cobble', 'flags', 'granite']);

interface Shot { map: { value: THREE.Texture }; relief: { value: THREE.Texture }; /** Average colour, and in w the average shine */ mean: { value: THREE.Vector4 }; on: { value: number } }

const pixel = (r: number, g: number, b: number) => {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
};
const shots = new Map<Photo, Shot>();
/** What to change once a photo is there */
const waiting = new Map<Photo, (() => void)[]>();

function shot(name: Photo): Shot {
  let s = shots.get(name);
  if (!s) shots.set(name, (s = { map: { value: pixel(255, 255, 255) }, relief: { value: pixel(128, 128, 230) }, mean: { value: new THREE.Vector4(1, 1, 1, 0.9) }, on: { value: 0 } }));
  return s;
}

/** Where the car stands: x, y, z and heading. It keeps the sky's light off the ground below it. */
export const CAR_SHADE = { value: new THREE.Vector4(0, -1e4, 0, 0) };

/** Where shopfronts have been broken lately: x, y, z and radius */
export const SHATTERED = { value: Array.from({ length: 8 }, () => new THREE.Vector4()) };
let shattered = 0;
export const shatter = (at: THREE.Vector3, radius: number) => void SHATTERED.value[shattered++ % 8].set(at.x, at.y, at.z, radius);
export const reglaze = () => SHATTERED.value.forEach((s) => s.setScalar(0));

export interface PhotoOptions {
  /** Take the photo's pattern in place of the drawn one, keeping only the drawn tone */
  replace?: boolean;
  /** How strongly the photo's colour and relief show, 0..1 and up */
  colour?: number;
  relief?: number;
  /** Break up the repeat, for surfaces without a regular pattern */
  loose?: boolean;
  /** Width and height of one bay, m, for facades: their panes get rooms behind them */
  bay?: [number, number];
  /** Whether the car can stand on it */
  ground?: boolean;
  /** Tarmac with a past: cracks and mended patches */
  road?: boolean;
  /** Only on the parts a building's own colour applies to: frames, doors and panes stay as drawn */
  wall?: boolean;
  /** Another photo wherever the ground is dark, as under trees */
  shade?: Photo;
}

/** Average colour of a drawing, linear light: what is left of it once a photo has taken its place */
function drawnMean(map: THREE.Texture) {
  const mean = new THREE.Color(1, 1, 1);
  if (typeof document === 'undefined' || !map.image) return mean;
  const c = document.createElement('canvas');
  const n = (c.width = c.height = 64);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(map.image as CanvasImageSource, 0, 0, n, n);
  const { data } = ctx.getImageData(0, 0, n, n);
  const [sum, dot] = [new THREE.Color(0, 0, 0), new THREE.Color()];
  for (let i = 0; i < data.length; i += 4) sum.add(dot.setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, THREE.SRGBColorSpace));
  return mean.copy(sum).multiplyScalar(4 / data.length);
}

/** `tile` in metres is what one repeat of the drawn texture covers */
export function photo<T extends THREE.MeshStandardMaterial>(mat: T, name: Photo, options: PhotoOptions = {}): T {
  const handheld = isHandheld();
  const cost = effectiveCost(chosenQuality(), handheld);
  if (!mat.map) return mat;
  const mobileLow = handheld && !cost.fineSurroundings;
  const { replace = false, ground = false, bay } = options;
  // On handheld Low, skip the second and third look at each photo, the finest noise & 9-tap Voronoi road-crack loops for crisp 60 FPS fillrate.
  const fine = !mobileLow;
  const rubble = RUBBLE.has(name);
  const hex = fine && ((options.loose ?? false) || rubble);
  const road = fine && !!options.road;
  const s = shot(name);
  mat.userData.photos = options.shade ? [name, options.shade] : [name];
  const dark = options.shade && shot(options.shade);
  const tile: [number, number] = mat.map.userData.tile ?? [1 / mat.map.repeat.x, 1 / mat.map.repeat.y];
  const rooms = !!bay && cost.rooms;
  const prof = SURFACE_PROFILE[name];
  const courses = fine && !hex ? COURSES[name] : undefined;
  // Ground-floor facades have tile height matching 1 tall ground storey (>= 2.8m); upper facades pack 2–4 storeys per tile.
  const isGroundWall = !ground && !!bay && Math.abs(tile[1] - bay[1]) < 0.55 && bay[1] >= 2.8;
  const isUpperWall = !ground && !!bay && tile[1] > bay[1] * 1.45;
  const isMasonryWall = !ground && !bay && prof.ao >= 0.3;
  // Nothing of the drawing shows through but its average; and mere specks are not worth a look even before
  const whole = replace && !options.wall && !bay;
  const plain = whole && !!mat.map.userData.plain;
  const relief = options.relief ?? 1;
  const own = {
    uPhotoTile: { value: new THREE.Vector2(...tile) },
    uPhotoSpan: { value: 1 / SPAN[name] },
    uPhotoColour: { value: options.colour ?? 1 },
    uPhotoRelief: { value: relief },
    uPhotoBay: { value: new THREE.Vector2(...(bay ?? [1, 1])) },
    uPhotoDrawn: { value: replace ? drawnMean(mat.map) : new THREE.Color(1, 1, 1) },
    uPhotoCourse: { value: new THREE.Vector4(courses?.rows ?? 1, courses?.joint ?? 0, courses?.steps ?? 0, courses?.stepJoint ?? 0) },
    uPbrRough: { value: new THREE.Vector4(prof.dryMin, prof.dryMax, prof.porous, prof.microNormal) },
    uPbrDetail: { value: new THREE.Vector4(prof.grainFreq, prof.grainAmp, prof.style, prof.ao) },
    uPbrFlags: { value: new THREE.Vector4(isGroundWall ? 1 : 0, isUpperWall ? 1 : 0, isMasonryWall ? 1 : 0, prof.bumpy * relief * relief) },
  };
  if (replace && (mat.bumpMap || mat.normalMap)) {
    const clearDrawnRelief = () => {
      mat.bumpScale = 0;
      mat.normalScale?.set(0, 0);
    };
    if (loadedShots.has(name)) clearDrawnRelief();
    else waiting.set(name, [...(waiting.get(name) ?? []), clearDrawnRelief]);
  }

  const flags = ['PHOTO', fine && 'PHOTO_FINE', replace && 'PHOTO_REPLACE', whole && 'PHOTO_WHOLE', plain && 'PHOTO_PLAIN', hex && 'PHOTO_HEX', hex && ground && !rubble && 'PHOTO_TURNED', courses && 'PHOTO_COURSES', courses?.upright && 'PHOTO_UPRIGHT', ground && 'PHOTO_GROUND', road && 'PHOTO_ROAD', options.wall && 'PHOTO_WALL', options.shade && 'PHOTO_SHADE', rooms && 'PHOTO_ROOMS', bay && !rooms && 'PHOTO_BAYS'].filter(Boolean) as string[];
  return chainOnBeforeCompile<T>(mat, `photo-${flags.join('-')}`, (shader) => {
    useNoise(shader);
    Object.assign(shader.uniforms, own, { uPhoto: s.map, uPhotoNr: s.relief, uPhotoMean: s.mean, uPhotoOn: s.on, uCarShade: CAR_SHADE, uShattered: SHATTERED }, dark && { uShade: dark.map, uShadeNr: dark.relief, uShadeMean: dark.mean, uShadeSpan: { value: SPAN[name] / SPAN[options.shade!] } }, bay && { uDusk: CLIMATE.uNight }, rooms ? STREET_UNIFORMS : {});
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPhotoAt;')
      .replace('#include <project_vertex>', /* glsl */ `#include <project_vertex>
vec4 photoWp = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
	photoWp = batchingMatrix * photoWp;
#endif
#ifdef USE_INSTANCING
	photoWp = instanceMatrix * photoWp;
#endif
vPhotoAt = ( modelMatrix * photoWp ).xyz;`);
    const defines = flags.map((f) => `#define ${f}\n`).join('');
    shader.fragmentShader = defines + shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE_PARS}\n${HASH_GLSL}\n${PARS}`)
      .replace('#include <map_fragment>', COLOUR)
      .replace('#include <roughnessmap_fragment>', ROUGHNESS)
      .replace('#include <normal_fragment_maps>', NORMAL)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${ROOM}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>\n${SHADE}`);
    if (rooms) shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', `${STREET}\n${STREET_RADIANCE}`);
  });
}

const PARS = /* glsl */ `
varying vec3 vPhotoAt;
uniform sampler2D uPhoto;
uniform sampler2D uPhotoNr;
uniform vec4 uPhotoMean;
uniform float uPhotoOn;
uniform vec2 uPhotoTile;
uniform float uPhotoSpan;
uniform float uPhotoColour;
uniform float uPhotoRelief;
uniform vec2 uPhotoBay;
uniform vec3 uPhotoDrawn;
uniform vec4 uPhotoCourse;
uniform vec4 uPbrRough;
uniform vec4 uPbrDetail;
uniform vec4 uPbrFlags;
#ifdef PHOTO_SHADE
	uniform sampler2D uShade;
	uniform sampler2D uShadeNr;
	uniform vec4 uShadeMean;
	uniform float uShadeSpan;
#endif
uniform vec4 uCarShade;
#ifdef PHOTO_ROOMS
	uniform vec4 uShattered[ 8 ];
#endif
#if defined( PHOTO_ROOMS ) || defined( PHOTO_BAYS )
	uniform float uDusk;
#endif
#ifdef PHOTO_HEX
	/**
	 * The same photo on every hexagon of a honeycomb, but each time from another place and, on the ground, turned another
	 * way: nothing repeats. After Mikkelsen, "Practical real-time hex-tiling" (2022). Where one hexagon clearly rules
	 * nothing else is looked at, which leaves 1.3 looks on average. "rgb" comes back as a multiple of the average.
	 */
	void photoHex( sampler2D colours, sampler2D bumps, vec4 mean, vec2 st, vec2 mid, out vec3 rgb, out vec4 nr ) {
		// All by the middle of four pixels: see amongFour()
		vec2 grid = mid * 1.7;
		vec2 skewed = vec2( grid.x - 0.57735027 * grid.y, 1.15470054 * grid.y );
		ivec2 base = ivec2( floor( skewed ) );
		vec2 f = fract( skewed );
		float rest = 1.0 - f.x - f.y;
		int s = rest > 0.0 ? 0 : 1;
		vec3 w = s == 0 ? vec3( rest, f.y, f.x ) : vec3( - rest, 1.0 - f.y, 1.0 - f.x );
		w *= w; w *= w * w;
		w /= w.x + w.y + w.z;
		vec3 sum = vec3( 0.0 );
		vec4 sumNr = vec4( 0.0 );
		float all = 0.0, squares = 0.0;
		for ( int i = 0; i < 3; i ++ ) {
			float weight = w[ i ];
			if ( weight < 0.08 ) continue;
			ivec2 cell = base + ( i == 0 ? ivec2( s ) : i == 1 ? ivec2( s, 1 - s ) : ivec2( 1 - s, s ) );
			uint luck1 = hash3( ivec3( cell, 11 ) );
			vec2 shift = vec2( luck1 & 1023u, ( luck1 >> 10u ) & 1023u ) / 1024.0;
			#ifdef PHOTO_TURNED
				float turn = float( luck1 >> 20u ) * 0.00153398;
				mat2 way = mat2( cos( turn ), sin( turn ), - sin( turn ), cos( turn ) );
				vec2 at = way * st + shift;
			#else
				vec2 at = st + shift;
			#endif
			vec3 look = texture2D( colours, at ).rgb / max( mean.rgb, 0.004 );
			vec4 lookNr = texture2D( bumps, at ) - vec4( 0.5, 0.5, mean.w, 0.0 );
			#ifdef PHOTO_TURNED
				lookNr.xy = lookNr.xy * way;
			#endif
			// What stands out, stone rather than joint, wins where two meet
			weight *= 0.15 + min( dot( look, vec3( 0.333 ) ), 2.0 );
			sum += ( look - 1.0 ) * weight;
			sumNr += lookNr * weight;
			all += weight;
			squares += weight * weight;
		}
		// Two photos averaged are duller than either: give the contrast back
		float back = 1.0 / sqrt( max( squares, 1e-6 ) );
		rgb = 1.0 + sum * back;
		nr = vec4( 0.5, 0.5, mean.w, 1.0 ) + vec4( sumNr.xyz * back, 0.0 );
	}
#endif
`;

/** Anisotropy of the pictures of tilts. `surfLost` reckons with it too. */
const TILT_LOOKS = 2;

const COLOUR = /* glsl */ `
#ifdef USE_ROUGHNESSMAP
	vec4 photoDrawnRough = texture2D( roughnessMap, vRoughnessMapUv );
#endif
#ifdef PHOTO_PLAIN
	diffuseColor.rgb *= uPhotoDrawn;
#elif defined( PHOTO_WHOLE )
	// Once the photo is there nothing is left of the drawing but its average
	{
		vec3 drawnColour = uPhotoDrawn;
		if ( uPhotoOn < 1.0 ) drawnColour = mix( texture2D( map, vMapUv ).rgb, uPhotoDrawn, uPhotoOn );
		diffuseColor.rgb *= drawnColour;
	}
#else
	#include <map_fragment>
#endif
${SURFACE}
vec2 photoAt = vMapUv * uPhotoTile;
vec2 photoUv = photoAt * uPhotoSpan;
vec2 photoDx = dFdx( photoUv ), photoDy = dFdy( photoUv ), photoMid = amongFour( photoUv );
// Every building has a number, told by the last colour byte of its walls (see painter.ts)
int photoSeed = 0;
#if defined( USE_COLOR_ALPHA ) && ! defined( PHOTO_GROUND )
	photoSeed = int( vColor.a * 255.0 + 0.5 ) / 10;
#endif
float photoLuck = luck( ivec2( photoSeed, 5 ) );
// Far off a photo blurs into its own average, which is what remains without it: spare the trouble
float photoMask = uPhotoOn;
float photoNear = uPhotoOn * ( 1.0 - smoothstep( 90.0, 170.0, surfAway ) );
float photoGlass = 0.0;
float photoWallWeight = 1.0;
#ifdef PHOTO_ROOMS
	// The drawn roughness tells wall, frame and pane apart
	float photoDrawn = photoDrawnRough.g;
	photoWallWeight = smoothstep( 0.68, 0.86, photoDrawn );
	photoMask *= photoWallWeight;
	photoGlass = uPhotoOn * ( 1.0 - smoothstep( 110.0, 160.0, surfAway ) ) * ( 1.0 - smoothstep( 0.14, 0.24, photoDrawn ) );
#elif defined( USE_ROUGHNESSMAP )
	photoWallWeight = smoothstep( 0.55, 0.82, photoDrawnRough.g );
#endif
#ifdef PHOTO_WALL
	photoWallWeight *= photoDrawnRough.r;
	photoMask *= photoDrawnRough.r;
#endif
float photoMicroVar = 0.5;
float photoTireRut = 0.0;
float photoCrackAo = 0.0;
float photoSlopeRock = 0.0;
/** How dirty this wall is compared to others */
float surfGrime = 0.45 + 1.2 * photoLuck;
vec4 photoNr = vec4( 0.5, 0.5, uPhotoMean.w, 1.0 );
// Slopes that the photo's mipmaps have flattened, as a variance
float surfLost = 0.0;
{
	vec3 grain = vec3( 1.0 );
	if ( photoNear > 0.0 ) {
		float photoWide = max( dot( photoDx, photoDx ), dot( photoDy, photoDy ) ), photoThin = min( dot( photoDx, photoDx ), dot( photoDy, photoDy ) );
		surfLost = uPbrFlags.w * photoMask * smoothstep( - 0.5, 5.0, 0.5 * log2( max( photoThin, photoWide / ${(TILT_LOOKS ** 2).toFixed(1)} ) * 1048576.0 ) );
		vec3 shotColour;
		#ifdef PHOTO_SHADE
			float gloom = 1.0 - smoothstep( 0.012, 0.05, dot( vColor.rgb, vec3( 0.3, 0.6, 0.1 ) ) + 0.02 * surfWide.g );
		#else
			const float gloom = 0.0;
		#endif
		#ifdef PHOTO_HEX
			if ( gloom < 1.0 ) photoHex( uPhoto, uPhotoNr, uPhotoMean, photoUv, photoMid, shotColour, photoNr );
		#else
			vec2 photoLookAt = photoUv;
			float photoPiece = 0.0;
			#ifdef PHOTO_COURSES
				#ifdef PHOTO_UPRIGHT
					photoLookAt = photoLookAt.yx;
					photoMid = photoMid.yx;
				#endif
				float course = floor( photoMid.y * uPhotoCourse.x - uPhotoCourse.y );
				float slide = luck( ivec3( int( course ), photoSeed, 3 ) );
				float piece = 0.0;
				if ( uPhotoCourse.z > 0.0 ) {
					slide = floor( slide * uPhotoCourse.z ) / uPhotoCourse.z;
					piece = floor( photoMid.x * uPhotoCourse.z - uPhotoCourse.w );
				}
				photoLookAt.x += slide;
				// No two courses, tiles or boards have the same tone
				photoPiece = ( luck( ivec3( int( course ), int( piece ), 7 ) ) - 0.5 ) * ( 1.0 - smoothstep( 40.0, 90.0, surfAway ) );
				#ifdef PHOTO_UPRIGHT
					photoLookAt = photoLookAt.yx;
					photoMid = photoMid.yx;
				#endif
			#else
				photoLookAt += vec2( photoLuck, fract( photoLuck * 7.0 ) );
			#endif
			photoNr = texture2D( uPhotoNr, photoLookAt );
			shotColour = texture2D( uPhoto, photoLookAt ).rgb / max( uPhotoMean.rgb, 0.004 );
			shotColour *= 1.0 + photoPiece * vec3( 0.2, 0.17, 0.13 );
		#endif
		#ifdef PHOTO_SHADE
			if ( gloom > 0.0 ) {
				vec3 shadeColour;
				vec4 shadeNr;
				#ifdef PHOTO_HEX
					photoHex( uShade, uShadeNr, uShadeMean, photoUv * uShadeSpan, photoMid * uShadeSpan, shadeColour, shadeNr );
				#else
					shadeColour = texture2D( uShade, photoUv * uShadeSpan ).rgb / max( uShadeMean.rgb, 0.004 );
					shadeNr = texture2D( uShadeNr, photoUv * uShadeSpan );
				#endif
				shotColour = gloom < 1.0 ? mix( shotColour, shadeColour, gloom ) : shadeColour;
				photoNr = gloom < 1.0 ? mix( photoNr, shadeNr, gloom ) : shadeNr;
			}
		#endif
		// Only how the photo differs from its own average: the drawn tone stays.
		// Tamed: a white petal in a photo that has next to no blue would shine out of all proportion
		grain = mix( grain, clamp( mix( vec3( 1.0 ), shotColour, uPhotoColour ), 0.0, 2.2 ), photoNear );
		photoNr = mix( vec4( 0.5, 0.5, uPhotoMean.w, 1.0 ), photoNr, photoNear );
	}
	#ifdef PHOTO_WHOLE
		diffuseColor.rgb *= mix( vec3( 1.0 ), grain, photoMask );
	#elif defined( PHOTO_REPLACE )
		diffuseColor.rgb = mix( diffuseColor.rgb, diffuse * uPhotoDrawn * grain, photoMask );
	#else
		diffuseColor.rgb *= mix( vec3( 1.0 ), grain, photoMask );
	#endif
	// Weather & anti-tiling macro variation (always active on walls/ground, even before photos stream in)
	float worn = surfFlat ? surfWide.r * 0.55 + surfMid.r * 0.45 : surfWide.r * 0.5 + surfRun * 0.5;
	float antiTileMask = max( photoMask, 0.55 * photoWallWeight );
	diffuseColor.rgb *= mix( vec3( 1.0 ), 0.82 + 0.36 * worn + ( surfWide.g - 0.5 ) * vec3( 0.07, 0.03, - 0.05 ), antiTileMask );
	#if defined( PHOTO_WHOLE ) && defined( PHOTO_TURNED )
		// Soil and turf: sun-bleached here, darker and damper there
		if ( uPbrDetail.z > 1.5 ) diffuseColor.rgb *= 1.0 + ( surfWide.r - 0.5 ) * vec3( 0.30, 0.17, - 0.04 ) + ( surfMid.r - 0.5 ) * vec3( 0.26, 0.17, 0.08 );
	#endif
	#ifndef PHOTO_GROUND
		// Each house a shade warmer or cooler than the next
		diffuseColor.rgb *= 1.0 + ( vec3( photoLuck, 0.5, 1.0 - photoLuck ) - 0.5 ) * 0.09 * photoWallWeight;
	#endif
	#ifdef PHOTO_FINE
		float fineNear = ( 1.0 - smoothstep( 26.0, 60.0, surfAway ) ) * photoWallWeight;
		float style = uPbrDetail.z;
		float macroVar = surfWide.r;
		if ( fineNear > 0.005 ) {
			float gAmp = uPbrDetail.y;
			photoMicroVar = surfMid.g * 0.55 + surfFine.g * 0.45;
			if ( style > 0.5 && style < 1.5 ) {
				// Asphalt / Chippings: bitumen-dark hollows + longitudinal tire-worn wheel ruts
				float rutBand = sin( photoAt.x * 1.65 + surfWide.g * 1.4 );
				#ifdef PHOTO_ROAD
					photoTireRut = smoothstep( 0.25, 0.88, abs( rutBand ) ) * ( 0.55 + 0.45 * macroVar );
				#endif
				diffuseColor.rgb *= 1.0 + ( ( surfFine.g - 0.5 ) * 0.22 + ( surfFine.r - 0.5 ) * 0.10 - photoTireRut * 0.095 ) * fineNear;
			} else if ( style > 1.5 && style < 2.5 ) {
				// Gravel / Earth (Fafe Portugal): ochre pebbles, dry aggregate quartz sparkle
				float pebbles = surfFine.r * 0.6 + surfFine.g * 0.4;
				vec3 ochreShift = mix( vec3( 0.92, 0.87, 0.80 ), vec3( 1.09, 1.01, 0.89 ), pebbles );
				diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * ochreShift, fineNear * gAmp * 3.2 );
				diffuseColor.rgb += vec3( 0.055, 0.048, 0.036 ) * pow4( surfFine.g ) * surfFine.g * fineNear * ( 1.0 - smoothstep( 10.0, 32.0, surfAway ) );
				photoMicroVar = pebbles;
			} else if ( style > 2.5 && style < 3.5 ) {
				// Sand (Copacabana): fine wind-rippled dune grain + golden quartz micro-glint
				float ripple = 0.5 + 0.5 * sin( dot( surfAt.xz, vec2( 0.78, 0.62 ) ) * 11.5 + surfWide.g * 5.5 + surfMid.g * 1.6 );
				diffuseColor.rgb *= 1.0 + ( ( ripple - 0.5 ) * 0.10 + ( surfFine.g - 0.5 ) * 0.10 ) * fineNear;
				diffuseColor.rgb += vec3( 0.06, 0.052, 0.038 ) * pow4( surfFine.g ) * pow2( surfFine.g ) * fineNear * ( 1.0 - smoothstep( 8.0, 26.0, surfAway ) );
				photoMicroVar = ripple * 0.5 + surfFine.g * 0.5;
			} else if ( style > 3.5 && style < 4.5 ) {
				// Organic Grass / Meadow / Pine Litter: warm sun-parched vs lush damp micro-patchiness
				vec3 organicTint = mix( vec3( 0.89, 0.94, 0.86 ), vec3( 1.08, 1.02, 0.86 ), surfMid.r );
				diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * organicTint, fineNear * 0.65 );
				diffuseColor.rgb *= 1.0 + ( surfFine.g - 0.5 ) * gAmp * fineNear;
				photoMicroVar = surfMid.r * 0.6 + surfFine.g * 0.4;
			} else {
				// Stone, concrete, plaster, wood: mineral speckle, stains and trowel marks
				diffuseColor.rgb *= 1.0 + ( ( surfFine.g - 0.5 ) * 0.7 + ( surfMid.r - 0.5 ) * 0.6 ) * gAmp * fineNear;
			}
		}
		#ifdef PHOTO_GROUND
			// Slope-aware mineral/strata blending on hillside terrain & rock embankments
			float rawSlope = 1.0 - clamp( surfN.y, 0.0, 1.0 );
			if ( rawSlope > 0.12 && abs( surfN.y ) > 0.35 ) {
				photoSlopeRock = smoothstep( 0.14, 0.46, rawSlope + ( macroVar - 0.5 ) * 0.08 );
				float strata = 0.5 + 0.5 * sin( vPhotoAt.y * 2.8 + surfWide.r * 5.2 + surfWide.g * 2.1 );
				float scree = surfMid.g;
				vec3 mineralTone = mix( vec3( 0.36, 0.33, 0.29 ), vec3( 0.56, 0.50, 0.42 ), strata * 0.65 + scree * 0.35 );
				diffuseColor.rgb = mix( diffuseColor.rgb, mix( diffuseColor.rgb * 0.85, mineralTone, 0.62 ), photoSlopeRock * 0.68 );
				photoCrackAo = max( photoCrackAo, ( 1.0 - strata ) * photoSlopeRock * 0.32 );
			}
		#else
			// Grounded wall-base rising damp & street-splash weathering over bottom 0.0–0.9 m
			float baseWall = uPbrFlags.x + uPbrFlags.z * ( 1.0 - smoothstep( 0.25, 0.55, abs( surfN.y ) ) );
			if ( baseWall > 0.5 && photoAt.y >= - 0.02 && photoAt.y < 1.35 ) {
				float splashNoise = 0.6 + 0.8 * surfWide.g;
				float damp = ( 1.0 - smoothstep( 0.0, 0.88 * splashNoise, max( photoAt.y, 0.0 ) ) ) * photoWallWeight;
				diffuseColor.rgb *= 1.0 - damp * 0.17 * surfGrime;
			}
		#endif
	#endif
	#ifdef PHOTO_ROAD
		float roadNear = max( photoMask, 0.5 ) * ( 1.0 - smoothstep( 35.0, 90.0, surfAway ) );
		if ( roadNear > 0.0 ) {
			vec2 at = vPhotoAt.xz;
			// Mended patches: darker, with a sealed edge
			vec2 lot = at / vec2( 11.0, 13.0 );
			ivec2 id = ivec2( floor( lot ) );
			if ( luck( id ) < 0.3 ) {
				vec2 size = vec2( 0.05 + 0.1 * luck( ivec3( id, 5 ) ), 0.05 + 0.13 * luck( ivec3( id, 9 ) ) );
				vec2 q = abs( fract( lot ) - vec2( 0.3 + 0.4 * luck( ivec3( id, 2 ) ), 0.3 + 0.4 * luck( ivec3( id, 3 ) ) ) ) - size;
				float inside = max( q.x * 11.0, q.y * 13.0 ) + ( surfMid.g - 0.5 ) * 0.05;
				float sealEdge = 1.0 - smoothstep( 0.0, 0.035, abs( inside ) );
				diffuseColor.rgb *= 1.0 - roadNear * ( 0.2 * ( 1.0 - smoothstep( 0.0, 0.03, inside ) ) + 0.35 * sealEdge );
				photoCrackAo = max( photoCrackAo, roadNear * sealEdge * 0.35 );
			}
			// Cracks run between irregular cells, only here and there
			float tired = smoothstep( 0.62, 0.86, surfWide.r );
			if ( tired > 0.0 ) {
				vec2 bent = at * 0.42 + 0.55 * vec2( surfWide.g, surfWide.r * 3.0 ) + 0.16 * vec2( surfMid.g, surfMid.r ) + 0.03 * surfFine.g;
				ivec2 base = ivec2( floor( bent ) );
				float first = 9.0, second = 9.0;
				for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
					ivec2 c = base + ivec2( x, y );
					uint luck2 = hash3( ivec3( c, 31 ) );
					float d = distance( bent, vec2( c ) + vec2( luck2 & 65535u, luck2 >> 16u ) / 65536.0 );
					if ( d < first ) { second = first; first = d; } else second = min( second, d );
				}
				float wide = max( 0.012, fwidth( second - first ) );
				float crackLine = roadNear * tired * ( 1.0 - smoothstep( 0.0, wide, second - first ) ) * ( 0.012 / wide * 0.6 + 0.4 );
				diffuseColor.rgb *= 1.0 - crackLine * 0.55;
				photoCrackAo = max( photoCrackAo, crackLine * 0.75 );
			}
		}
	#endif
}
`;

const ROUGHNESS = /* glsl */ `
float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
	roughnessFactor *= photoDrawnRough.g;
#endif
/** How much water it drinks, for the weather */
float surfPorous = uPbrRough.z * photoWallWeight;
{
	// Physically calibrated dry dielectric roughness; the weather wets it later (weathered.ts):
	// - Porous gravel/dirt/sand/grass stay ultra-matte (0.88–0.97, zero plastic sheen)
	// - Dry asphalt matte aggregate (0.78–0.88) with tire-polished wheel tracks (0.58–0.68)
	// - Stone/cobbles/plaster vary (0.65–0.92) while window glass stays mirror-gloss (0.06–0.12)
	float calRough = mix( uPbrRough.x, uPbrRough.y, photoMicroVar );
	// Blend photo's measured roughness variation around its mean
	calRough = clamp( calRough + ( photoNr.b - uPhotoMean.w ) * 0.65 * photoMask, uPbrRough.x * 0.88, min( 0.99, uPbrRough.y * 1.04 ) );
	// Tire-worn wheel paths on asphalt polish smoothly for raking golden-hour glints
	calRough = mix( calRough, clamp( uPbrRough.x - 0.17, 0.56, 0.68 ), photoTireRut * 0.78 );
	// Steep exposed rock strata tighten slightly relative to loose flat earth/grass
	calRough = mix( calRough, 0.80, photoSlopeRock * 0.55 );
	// Road cracks and mortar crevices are ultra-matte
	calRough = mix( calRough, 0.96, photoCrackAo * 0.7 );
	#ifdef USE_ROUGHNESSMAP
		// Preserve crisp glossy window glass (0.06–0.12) and painted metal/wood frames; apply calibration to walls
		float glassKeep = 1.0 - smoothstep( 0.14, 0.24, photoDrawnRough.g );
		roughnessFactor = mix( roughnessFactor, clamp( photoDrawnRough.g * 0.82, 0.06, 0.12 ), glassKeep );
		roughnessFactor = mix( roughnessFactor, calRough, photoWallWeight );
	#else
		roughnessFactor = calRough;
	#endif
}
`;

const NORMAL = /* glsl */ `
#if defined( PHOTO_REPLACE ) && defined( USE_NORMALMAP_TANGENTSPACE )
	// Drawn relief is switched off once a photo has taken its place: spare its look at the texture
	{
		if ( normalScale != vec2( 0.0 ) ) {
			vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
			mapN.xy *= normalScale;
			normal = normalize( tbn * mapN );
		}
	}
#elif defined( USE_BUMPMAP ) && ! defined( USE_NORMALMAP )
	if ( bumpScale != 0.0 ) {
		#include <normal_fragment_maps>
	}
#else
	#include <normal_fragment_maps>
#endif
// Directions in which the photo runs right and up, from how it changes across the screen
vec3 photoT, photoB;
float surfRough = uPbrRough.w * photoWallWeight * 0.3;
{
	vec3 q0 = dFdx( - vViewPosition ), q1 = dFdy( - vViewPosition );
	vec2 st0 = dFdx( photoAt ), st1 = dFdy( photoAt );
	vec3 q1perp = cross( q1, nonPerturbedNormal ), q0perp = cross( nonPerturbedNormal, q0 );
	photoT = q1perp * st0.x + q0perp * st1.x;
	photoB = q1perp * st0.y + q0perp * st1.y;
	float longest = max( dot( photoT, photoT ), dot( photoB, photoB ) );
	float inv = longest == 0.0 ? 0.0 : inversesqrt( longest );
	photoT *= inv * faceDirection;
	photoB *= inv * faceDirection;
	vec2 slope = ( photoNr.xy * 2.0 - 1.0 ) * uPhotoRelief * photoMask;
	#ifdef PHOTO_ROOMS
		// Panes and their frames are smooth: painted relief there would only glitter
		normal = normalize( mix( nonPerturbedNormal, normal, smoothstep( 0.3, 0.7, photoDrawn ) ) );
	#endif
	normal = normalize( normal + photoT * slope.x + photoB * slope.y );
	#ifdef PHOTO_FINE
		// Wind-rippled sand
		if ( uPbrDetail.z > 2.5 && uPbrDetail.z < 3.5 && surfFlat && surfAway < 52.0 ) {
			float ripD = cos( dot( surfAt.xz, vec2( 0.78, 0.62 ) ) * 11.5 + surfWide.g * 5.5 + surfMid.g * 1.6 ) * 0.16 * ( 1.0 - smoothstep( 12.0, 52.0, surfAway ) );
			normal = normalize( normal - ( viewMatrix * vec4( 0.78 * ripD, 0.0, 0.62 * ripD, 0.0 ) ).xyz );
		}
	#endif
}
${RELIEF}
`;

/** Panes show a room behind them, worked out for each pixel without any extra geometry */
const ROOM = /* glsl */ `
#ifdef PHOTO_ROOMS
if ( photoGlass > 0.01 ) {
	vec3 look = normalize( - vViewPosition );
	vec3 ray = vec3( dot( look, photoT ), dot( look, photoB ), max( - dot( look, nonPerturbedNormal ), 0.05 ) );
	ray.xy += step( abs( ray.xy ), vec2( 1e-4 ) ) * 1e-3;
	vec2 cell = floor( photoAt / uPhotoBay );
	vec3 room = vec3( uPhotoBay, 4.2 );
	vec3 from = vec3( photoAt - cell * uPhotoBay, 0.0 );
	vec3 t = ( step( 0.0, ray ) * room - from ) / ray;
	float reach = min( t.x, min( t.y, t.z ) );
	vec3 hit = from + ray * reach;
	ivec3 home3 = ivec3( cell, photoSeed );
	float luckA = luck( home3 ), other = luck( home3 + ivec3( 0, 0, 100 ) ), veil = luck( home3 + ivec3( 0, 0, 200 ) );
	vec3 wall = mix( vec3( 0.62, 0.55, 0.45 ), vec3( 0.42, 0.47, 0.5 ), other );
	vec3 inside = wall;
	if ( reach == t.y ) inside = ray.y < 0.0 ? vec3( 0.24, 0.15, 0.09 ) : vec3( 0.75, 0.73, 0.68 );
	else if ( reach == t.z ) {
		// Something against the far wall: a door, a picture, a shelf
		vec2 w = hit.xy / uPhotoBay - vec2( 0.25 + 0.5 * luckA, 0.3 );
		if ( abs( w.x ) < 0.17 && abs( w.y ) < 0.3 ) inside *= mix( vec3( 0.3, 0.22, 0.17 ), vec3( 0.8, 0.8, 0.85 ), step( 0.6, other ) );
	}
	// After dark somebody is at home behind some of the windows
	float home = uDusk * step( 0.56, luck( home3 + ivec3( 0, 0, 300 ) ) );
	vec3 bulb = mix( vec3( 1.0, 0.62, 0.3 ), vec3( 0.95, 0.85, 0.7 ), step( 0.75, other ) );
	float day = 1.0 - 0.96 * uDusk;
	#ifdef BOUNCE_ON
		// By day a room is as bright as the lane before it
		bounceFind( ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz + cameraPosition, ( vec4( nonPerturbedNormal, 0.0 ) * viewMatrix ).xyz );
		day *= bounceDay();
	#endif
	inside *= mix( ( 0.35 + 0.9 * luckA ) * exp( - hit.z * 0.42 ) * day, 1.0, home ) * mix( vec3( 1.0 ), bulb * ( 1.3 + 1.6 * luckA ), home );
	if ( veil < 0.62 ) {
		// Curtains to both sides, a blind let down some way, or a net across it all, a hand's breadth behind the glass
		vec2 hang = ( from.xy + ray.xy / ray.z * 0.09 ) / uPhotoBay;
		float folds = 0.82 + 0.18 * sin( hang.x * 70.0 + other * 40.0 );
		float cloth = veil < 0.3 ? step( 0.10 + 0.17 * other, abs( hang.x - 0.5 ) ) : veil < 0.46 ? step( 0.35 + 0.55 * other, hang.y ) : 0.55;
		if ( veil >= 0.3 && veil < 0.46 ) folds = 0.9 + 0.1 * step( 0.5, fract( hang.y * 36.0 ) );
		vec3 stuff = mix( vec3( 0.62, 0.58, 0.5 ), luckA < 0.3 ? vec3( 0.42, 0.2, 0.15 ) : vec3( 0.72, 0.72, 0.68 ), other ) * folds;
		inside = mix( inside, stuff * mix( vec3( 0.62 * day ), bulb * ( 0.6 + 0.7 * luckA ), home ), cloth );
	}
	diffuseColor.rgb *= 1.0 - 0.85 * photoGlass;
	// Broken panes: big ragged pieces are out, and nothing mirrors there any more
	float gone = 0.0, edge = 0.0;
	for ( int i = 0; i < 8; i ++ ) {
		float wide = uShattered[ i ].w;
		if ( wide <= 0.0 ) continue;
		float away = distance( vPhotoAt, uShattered[ i ].xyz );
		if ( away > wide * 1.3 ) continue;
		vec2 at = photoAt * 5.0 + 0.6 * vec2( surfMid.g, surfMid.r );
		vec2 f = fract( at );
		ivec3 id = ivec3( floor( at ), f.x + f.y > 1.0 ? 1 : 0 );
		float left = away - wide * ( 0.55 + 0.7 * luck( id ) );
		gone = max( gone, 1.0 - step( 0.0, left ) );
		edge = max( edge, 1.0 - smoothstep( 0.0, 0.05, min( min( f.x, f.y ), abs( f.x + f.y - 1.0 ) ) ) );
	}
	gone *= photoGlass;
	roughnessFactor = mix( roughnessFactor, 1.0, gone );
	// Double glazing mirrors more of the street than one clean surface does
	#ifdef USE_ENVMAP
		inside = mix( inside * 0.34, getIBLRadiance( - look, nonPerturbedNormal, 0.04 ), ( 0.13 + 0.05 * other ) * ( 1.0 - gone ) );
	#endif
	inside = mix( inside, vec3( 0.55, 0.62, 0.62 ), edge * ( 1.0 - gone ) * 0.5 );
	totalEmissiveRadiance += inside * photoGlass;
}
#endif
#if ( defined( PHOTO_BAYS ) || defined( PHOTO_ROOMS ) ) && defined( USE_ROUGHNESSMAP )
#ifdef PHOTO_ROOMS
	// There are rooms only once the photo is there
	float plain = 1.0 - uPhotoOn * ( 1.0 - smoothstep( 110.0, 160.0, surfAway ) );
#else
	const float plain = 1.0;
#endif
{
	ivec3 home3 = ivec3( floor( photoAt / uPhotoBay ), photoSeed );
	float pane = ( 1.0 - smoothstep( 0.14, 0.24, photoDrawnRough.g ) ) * plain;
	// Some rooms are darker than others, by day too
	diffuseColor.rgb *= 1.0 + pane * ( luck( home3 + ivec3( 0, 0, 100 ) ) - 0.5 ) * 0.9;
	if ( uDusk * plain > 0.02 ) totalEmissiveRadiance += vec3( 0.62, 0.38, 0.18 ) * pane * uDusk * step( 0.56, luck( home3 + ivec3( 0, 0, 300 ) ) ) * ( 0.4 + 0.8 * luck( home3 ) );
}
#endif
`;

const SHADE = /* glsl */ `
{
	float pbrAo = 1.0;
	#ifdef PHOTO_GROUND
		// Grounded under-car occlusion
		vec2 off = vPhotoAt.xz - uCarShade.xz;
		if ( dot( off, off ) < 9.0 ) {
			float s = sin( uCarShade.w ), c = cos( uCarShade.w );
			vec2 q = abs( vec2( off.x * c - off.y * s, off.x * s + off.y * c ) ) - vec2( 0.62, 1.75 );
			float away = length( max( q, 0.0 ) ) + min( max( q.x, q.y ), 0.0 );
			float open = mix( 0.12, 1.0, smoothstep( - 0.35, 0.75, away ) );
			open = mix( open, 1.0, smoothstep( 0.25, 1.2, abs( vPhotoAt.y - uCarShade.y ) ) );
			pbrAo *= open;
		}
		// Curb-to-gutter & step-riser contact crevice AO on vertical kerb/stone faces
		if ( abs( surfN.y ) < 0.45 && photoAt.y >= - 0.01 && photoAt.y < 0.24 ) {
			float kerbBase = smoothstep( 0.0, 0.12, max( photoAt.y, 0.0 ) );
			pbrAo *= mix( 0.44, 1.0, kerbBase );
		}
		// Crevice AO inside road cracks, cobble joints & rock strata fissures
		if ( photoCrackAo > 0.005 ) {
			pbrAo *= 1.0 - photoCrackAo * 0.48;
		}
	#else
		// Grounded building-base contact crevice AO (bottom 0.6–1.4 m where walls meet pavements/ground)
		float verticalWall = 1.0 - smoothstep( 0.25, 0.58, abs( surfN.y ) );
		if ( uPbrDetail.w > 0.05 && verticalWall > 0.01 ) {
			float groundedWall = max( uPbrFlags.x, uPbrFlags.z );
			if ( groundedWall > 0.5 && photoAt.y >= - 0.02 && photoAt.y < 1.6 ) {
				float baseH = max( photoAt.y, 0.0 );
				float tightSeam = 1.0 - smoothstep( 0.0, 0.32, baseH );
				float broadContact = 1.0 - smoothstep( 0.0, 1.38, baseH );
				float baseAo = 1.0 - ( tightSeam * 0.34 + broadContact * 0.22 ) * uPbrDetail.w * 2.1 * verticalWall * ( 0.4 + 0.6 * photoWallWeight );
				pbrAo *= clamp( baseAo, 0.42, 1.0 );
			} else if ( uPbrFlags.y > 0.5 ) {
				// Subtle under-cornice / floor-band overhang crevice AO on upper facades
				float inFloor = fract( max( photoAt.y, 0.0 ) / max( uPhotoBay.y, 0.5 ) );
				float underLedge = smoothstep( 0.86, 0.99, inFloor );
				pbrAo *= 1.0 - underLedge * 0.16 * uPbrDetail.w * verticalWall * photoWallWeight;
			}
			// Recessed masonry mortar / block crevice AO
			if ( photoCrackAo > 0.005 ) {
				pbrAo *= 1.0 - photoCrackAo * 0.32;
			}
		}
	#endif
	reflectedLight.indirectDiffuse *= pbrAo;
	reflectedLight.indirectSpecular *= mix( 1.0, pbrAo, 0.72 );
}
`;

/** Which photos matter most where nothing is known about the view: road and ground first */
const PRIORITY: Partial<Record<Photo, number>> = {
  earth: 0, gravel: 1, asphalt: 2, setts: 3, cobble: 4, chippings: 5,
  meadow: 6, grass: 7, sand: 8, concrete: 9, flags: 10, litter: 11,
};

/** Max per-frame GPU texture upload budget (ms). */
const UPLOAD_BUDGET_MS = 2.5;
const loadedShots = new Set<Photo>();
const fading: { shot: Shot; began: number }[] = [];
let fadeLoop: Promise<void> | null = null;

function driveFades(): Promise<void> {
  if (fadeLoop) return fadeLoop;
  fadeLoop = (async () => {
    while (fading.length > 0) {
      await nextFrame();
      const now = performance.now();
      let kept = 0;
      for (let i = 0; i < fading.length; i++) {
        const item = fading[i];
        const v = Math.min(1, (now - item.began) / 250);
        item.shot.on.value = v;
        if (v < 1) fading[kept++] = item;
      }
      fading.length = kept;
    }
    fadeLoop = null;
  })();
  return fadeLoop;
}

/** Reusable 1x1 render pass for computing average photo colour/shine without allocating 20+ FBOs during startup. */
function createAverager(renderer: THREE.WebGLRenderer) {
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const material = new THREE.ShaderMaterial({
    uniforms: { map: { value: null as THREE.Texture | null }, relief: { value: null as THREE.Texture | null } },
    vertexShader: 'void main() { gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }',
    fragmentShader: 'uniform sampler2D map, relief; void main() { gl_FragColor = vec4( textureLod( map, vec2( 0.5 ), 12.0 ).rgb, textureLod( relief, vec2( 0.5 ), 12.0 ).b ); }',
    depthTest: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  quad.frustumCulled = false;
  const camera = new THREE.Camera();
  const out = new Uint16Array(4);

  return {
    async measure(map: THREE.Texture, relief: THREE.Texture, dst: THREE.Vector4) {
      material.uniforms.map.value = map;
      material.uniforms.relief.value = relief;
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(quad, camera);
      renderer.setRenderTarget(before);
      await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1, out);
      dst.set(
        THREE.DataUtils.fromHalfFloat(out[0]),
        THREE.DataUtils.fromHalfFloat(out[1]),
        THREE.DataUtils.fromHalfFloat(out[2]),
        THREE.DataUtils.fromHalfFloat(out[3]),
      );
    },
    dispose() {
      target.dispose();
      material.dispose();
      quad.geometry.dispose();
    },
  };
}

/** Everything the graphics card gets while driving goes through here */
let streaming: Promise<void> = Promise.resolve();
let opening: ReturnType<typeof TextureStream.open> | undefined;
/** Start the worker early: it gets ready while the map is built */
export const expectPhotos = (renderer: THREE.WebGLRenderer) => void (opening = TextureStream.open(renderer, isHandheld()));
/** Until the textures asked for so far are all there */
export const texturesSettled = () => streaming;

/**
 * Fetch and upload what the open map uses while the game already runs, what fills most of the view first.
 * Where the card reads packed textures, a worker prepares them, and then does the same with those drawn in code.
 */
export function loadPhotos(renderer: THREE.WebGLRenderer, scene?: THREE.Object3D, eye?: THREE.Vector3) {
  // Trouble with one map must not keep the next from getting its photos
  return (streaming = streaming.catch(() => {}).then(() => stream(renderer, scene, eye)));
}

async function stream(renderer: THREE.WebGLRenderer, scene?: THREE.Object3D, eye?: THREE.Vector3) {
  const handheld = isHandheld();
  const cost = effectiveCost(chosenQuality(), handheld);
  const size = cost.photos;
  const sharp = Math.min(renderer.capabilities.getMaxAnisotropy(), handheld ? 2 : size > 512 ? 8 : 4);
  const doorman = new Doorman(handheld ? 1.5 : UPLOAD_BUDGET_MS);

  const weight = new Map<string, number>();
  if (scene && eye) for (const [mat, w] of prominence(scene, eye, (m) => !!m.userData.photos)) for (const p of mat.userData.photos as Photo[]) weight.set(p, (weight.get(p) ?? 0) + w);
  const pending = [...shots.entries()]
    .filter(([name]) => !loadedShots.has(name))
    .sort(([a], [b]) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0) || (PRIORITY[a] ?? 50) - (PRIORITY[b] ?? 50));

  const worker = await (opening ?? TextureStream.open(renderer, handheld));
  opening = undefined;
  const averager = createAverager(renderer);

  const fetchOne = async (file: string, colour: boolean) => {
    const url = asset(`textures/${size}/${file}.avif`);
    let t: THREE.Texture | undefined;
    let mean: number[] | undefined;
    let bytes = size * size * 4;
    if (worker) {
      try {
        const packed = await worker.fetch(url, colour ? 'colour' : 'relief');
        ({ texture: t, mean } = packed);
        bytes = heft(packed.texture.mipmaps as { data: Uint8Array; width: number; height: number }[]);
      } catch { /* the plain way, then */ }
    }
    if (!t) {
      const image = new Image();
      image.decoding = 'async';
      image.src = url;
      await image.decode();
      t = new THREE.Texture(image);
      t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.needsUpdate = true;
    }
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    // Tilts need less than colours: where they blur, the surface gets rougher instead (see surfLost)
    t.anisotropy = colour ? sharp : TILT_LOOKS;
    return { t, mean, bytes };
  };

  type Half = Awaited<ReturnType<typeof fetchOne>>;
  const decodePair = async (name: Photo): Promise<[Half, Half] | null> => {
    try {
      // The worker takes them one by one. Without it, the browser's decoders are asked for one at a time as well
      if (worker) return await Promise.all([fetchOne(name, true), fetchOne(`${name}.nr`, false)]);
      const map = await fetchOne(name, true);
      await nextFrame();
      return [map, await fetchOne(`${name}.nr`, false)];
    } catch {
      /* an old browser or no network: the drawn surface stays */
      return null;
    }
  };

  try {
    // One pair ahead: while one goes to the card, the next is fetched and decoded
    let nextDecoded = pending.length ? decodePair(pending[0][0]) : null;
    for (let i = 0; i < pending.length; i++) {
      const [name, s] = pending[i];
      const current = nextDecoded;
      nextDecoded = i + 1 < pending.length ? decodePair(pending[i + 1][0]) : null;
      const pair = await current;
      if (!pair) continue;

      const [map, relief] = pair;
      await Promise.all(pair.map(({ t, bytes }) => doorman.admit(bytes, () => renderer.initTexture(t))));
      // Of the full picture: the smaller copies of a relief are rougher
      if (map.mean && relief.mean) s.mean.value.set(map.mean[0], map.mean[1], map.mean[2], relief.mean[2]);
      else {
        await averager.measure(map.t, relief.t, s.mean.value);
        // One free picture between reading back and the next upload
        await nextFrame();
      }
      s.map.value.dispose();
      s.relief.value.dispose();
      s.map.value = map.t;
      s.relief.value = relief.t;
      loadedShots.add(name);

      const hooks = waiting.get(name);
      if (hooks) {
        for (let h = 0; h < hooks.length; h++) hooks[h]();
        waiting.delete(name);
      }
      fading.push({ shot: s, began: performance.now() });
      void driveFades();
    }
    if (worker && scene) await condense(renderer, [scene], worker, doorman);
  } finally {
    averager.dispose();
    worker?.close();
  }
  if (fadeLoop) await fadeLoop;
}
