import * as THREE from 'three';
import { chosenQuality, effectiveCost, isHandheld, isHeavyShadowFrame, markPhotoUpload } from './quality';
import { chainOnBeforeCompile } from './shaders';
import { CLIMATE } from './climate';
import { STREET, STREET_RADIANCE, STREET_UNIFORMS } from './reflections';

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

/** `tile` in metres is what one repeat of the drawn texture covers */
export function photo<T extends THREE.MeshStandardMaterial>(mat: T, name: Photo, options: PhotoOptions = {}): T {
  const handheld = isHandheld();
  const cost = effectiveCost(chosenQuality(), handheld);
  if (!mat.map) return mat;
  const mobileLow = handheld && !cost.fineSurroundings;
  const { replace = false, ground = false, bay } = options;
  // On handheld Low, skip optional double-sampled noise & 9-tap Voronoi road-crack loops for crisp 60 FPS fillrate.
  const loose = !mobileLow && (options.loose ?? false);
  const road = !mobileLow && !!options.road;
  const s = shot(name);
  const dark = options.shade && shot(options.shade);
  const tile: [number, number] = mat.map.userData.tile ?? [1 / mat.map.repeat.x, 1 / mat.map.repeat.y];
  const rooms = !!bay && cost.rooms;
  const own = {
    uPhotoTile: { value: new THREE.Vector2(...tile) },
    uPhotoSpan: { value: 1 / SPAN[name] },
    uPhotoColour: { value: options.colour ?? 1 },
    uPhotoRelief: { value: options.relief ?? 1 },
    uPhotoBay: { value: new THREE.Vector2(...(bay ?? [1, 1])) },
  };
  if (replace && mat.bumpMap) waiting.set(name, [...(waiting.get(name) ?? []), () => { mat.bumpScale = 0; }]);

  const flags = [replace && 'PHOTO_REPLACE', loose && 'PHOTO_LOOSE', ground && 'PHOTO_GROUND', road && 'PHOTO_ROAD', options.wall && 'PHOTO_WALL', options.shade && 'PHOTO_SHADE', rooms && 'PHOTO_ROOMS', bay && !rooms && 'PHOTO_BAYS'].filter(Boolean) as string[];
  return chainOnBeforeCompile<T>(mat, `photo-${flags.join('-')}`, (shader) => {
    Object.assign(shader.uniforms, own, { uPhoto: s.map, uPhotoNr: s.relief, uPhotoMean: s.mean, uPhotoOn: s.on, uPhotoDice: { value: photoDice() }, uCarShade: CAR_SHADE, uShattered: SHATTERED }, dark && { uShade: dark.map, uShadeNr: dark.relief, uShadeMean: dark.mean, uShadeSpan: { value: SPAN[name] / SPAN[options.shade!] } }, bay && { uDusk: CLIMATE.uNight }, rooms ? STREET_UNIFORMS : {});
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPhotoAt;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvPhotoAt = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    const defines = flags.map((f) => `#define ${f}\n`).join('');
    shader.fragmentShader = defines + shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <map_fragment>', COLOUR)
      .replace('#include <roughnessmap_fragment>', ROUGHNESS)
      .replace('#include <normal_fragment_maps>', NORMAL)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${ROOM}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>\n${SHADE}`);
    if (rooms) shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', `${STREET}\n${STREET_RADIANCE}`);
  });
}

let dice: THREE.DataTexture | undefined;
/** 256 by 256 random numbers, each its own dot */
function photoDice() {
  if (dice) return dice;
  dice = new THREE.DataTexture(Uint8Array.from({ length: 65536 }, () => Math.random() * 256), 256, 256, THREE.RedFormat);
  dice.wrapS = dice.wrapT = THREE.RepeatWrapping;
  dice.magFilter = dice.minFilter = THREE.LinearFilter;
  dice.needsUpdate = true;
  return dice;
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
float photoHash( vec2 p ) {
	vec3 q = fract( vec3( p.xyx ) * 0.1031 );
	q += dot( q, q.yzx + 33.33 );
	return fract( ( q.x + q.y ) * q.z );
}
uniform sampler2D uPhotoDice;
/** Random numbers on a grid, smoothly joined: the graphics chip does the joining while it reads them */
float photoNoise( vec2 p ) {
	vec2 i = floor( p ), f = p - i;
	return textureLod( uPhotoDice, ( i + f * f * ( 3.0 - 2.0 * f ) + 0.5 ) / 256.0, 0.0 ).r;
}
`;

const COLOUR = /* glsl */ `
#include <map_fragment>
#ifdef USE_ROUGHNESSMAP
	vec4 photoDrawnRough = texture2D( roughnessMap, vRoughnessMapUv );
#endif
vec2 photoAt = vMapUv * uPhotoTile;
vec2 photoUv = photoAt * uPhotoSpan;
// Far off a photo blurs into its own average, which is what remains without it: spare the trouble
float photoAway = length( vViewPosition );
float photoMask = uPhotoOn;
float photoNear = uPhotoOn * ( 1.0 - smoothstep( 150.0, 230.0, photoAway ) );
float photoGlass = 0.0;
#ifdef PHOTO_ROOMS
	// The drawn roughness tells wall, frame and pane apart
	float photoDrawn = photoDrawnRough.g;
	photoMask *= smoothstep( 0.68, 0.86, photoDrawn );
	photoGlass = uPhotoOn * ( 1.0 - smoothstep( 110.0, 160.0, photoAway ) ) * ( 1.0 - smoothstep( 0.14, 0.24, photoDrawn ) );
#endif
#ifdef PHOTO_WALL
	photoMask *= photoDrawnRough.r;
#endif
vec4 photoNr = vec4( 0.5, 0.5, uPhotoMean.w, 1.0 );
{
	vec3 grain = vec3( 1.0 );
	if ( photoNear > 0.0 ) {
	photoNr = texture2D( uPhotoNr, photoUv );
	vec3 shotColour = texture2D( uPhoto, photoUv ).rgb;
	#ifdef PHOTO_LOOSE
		// A second look at the same photo, turned and shifted, in patches
		float patchy = smoothstep( 0.35, 0.65, photoNoise( vPhotoAt.xz * 0.45 + vPhotoAt.y * 0.4 ) ) * ( 1.0 - smoothstep( 45.0, 80.0, photoAway ) );
		if ( patchy > 0.0 ) {
		vec2 turned = mat2( 0.8, 0.6, -0.6, 0.8 ) * photoUv * 0.83 + 0.37;
		shotColour = mix( shotColour, texture2D( uPhoto, turned ).rgb, patchy );
		vec4 turnedNr = texture2D( uPhotoNr, turned );
		turnedNr.xy = ( turnedNr.xy - 0.5 ) * mat2( 0.8, 0.6, -0.6, 0.8 ) + 0.5;
		photoNr = mix( photoNr, turnedNr, patchy );
		}
	#endif
	// Only how the photo differs from its own average: the drawn tone stays
	vec3 photoMean = max( uPhotoMean.rgb, 0.004 );
	#ifdef PHOTO_SHADE
		float gloom = 1.0 - smoothstep( 0.012, 0.05, dot( vColor.rgb, vec3( 0.3, 0.6, 0.1 ) ) + 0.02 * photoNoise( vPhotoAt.xz * 0.6 ) );
		shotColour /= photoMean;
		if ( gloom > 0.0 ) {
		shotColour = mix( shotColour, texture2D( uShade, photoUv * uShadeSpan ).rgb / max( uShadeMean.rgb, 0.004 ), gloom );
		photoNr = mix( photoNr, texture2D( uShadeNr, photoUv * uShadeSpan ), gloom );
		}
		photoMean = vec3( 1.0 );
	#endif
	// Tamed: a white petal in a photo that has next to no blue would shine out of all proportion
	grain = mix( grain, clamp( mix( vec3( 1.0 ), shotColour / photoMean, uPhotoColour ), 0.0, 2.2 ), photoNear );
	photoNr = mix( vec4( 0.5, 0.5, uPhotoMean.w, 1.0 ), photoNr, photoNear );
	}
	#ifdef PHOTO_REPLACE
		diffuseColor.rgb = mix( diffuseColor.rgb, diffuse * textureLod( map, vMapUv, 12.0 ).rgb * grain, photoMask );
	#else
		diffuseColor.rgb *= mix( vec3( 1.0 ), grain, photoMask );
	#endif
	// Weather: broad lighter and darker areas, so no two stretches look alike
	#ifdef PHOTO_GROUND
		float worn = photoNoise( vPhotoAt.xz * 0.07 ) * 0.6 + photoNoise( vPhotoAt.xz * 0.31 ) * 0.4;
	#else
		vec2 across = vec2( vPhotoAt.x + vPhotoAt.z, vPhotoAt.y );
		float worn = photoNoise( across * vec2( 0.9, 0.09 ) ) * 0.5 + photoNoise( across * 0.13 ) * 0.5;
	#endif
	diffuseColor.rgb *= mix( 1.0, 0.8 + 0.4 * worn, photoMask );
	#ifdef PHOTO_ROAD
		float roadNear = photoMask * ( 1.0 - smoothstep( 35.0, 90.0, distance( vPhotoAt, cameraPosition ) ) );
		if ( roadNear > 0.0 ) {
			vec2 at = vPhotoAt.xz;
			// Mended patches: darker, with a sealed edge
			vec2 lot = at / vec2( 11.0, 13.0 ), id = floor( lot );
			float luck = photoHash( id );
			if ( luck < 0.3 ) {
				vec2 size = vec2( 0.05 + 0.1 * photoHash( id + 5.0 ), 0.05 + 0.13 * photoHash( id + 9.0 ) );
				vec2 q = abs( fract( lot ) - vec2( 0.3 + 0.4 * photoHash( id + 2.0 ), 0.3 + 0.4 * photoHash( id + 3.0 ) ) ) - size;
				float inside = max( q.x * 11.0, q.y * 13.0 );
				diffuseColor.rgb *= 1.0 - roadNear * ( 0.2 * ( 1.0 - smoothstep( 0.0, 0.03, inside ) ) + 0.35 * ( 1.0 - smoothstep( 0.0, 0.035, abs( inside ) ) ) );
			}
			// Cracks run between irregular cells, only here and there
			float tired = smoothstep( 0.56, 0.72, photoNoise( at * 0.085 + 40.0 ) );
			if ( tired > 0.0 ) {
				vec2 bent = at * 0.42 + 0.35 * vec2( photoNoise( at * 1.7 ), photoNoise( at * 1.7 + 19.0 ) ) + 0.05 * photoNoise( at * 11.0 );
				vec2 base = floor( bent );
				float first = 9.0, second = 9.0;
				for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
					vec2 c = base + vec2( x, y );
					float d = distance( bent, c + vec2( photoHash( c ), photoHash( c + 31.0 ) ) );
					if ( d < first ) { second = first; first = d; } else second = min( second, d );
				}
				float wide = max( 0.012, fwidth( second - first ) );
				diffuseColor.rgb *= 1.0 - roadNear * tired * 0.55 * ( 1.0 - smoothstep( 0.0, wide, second - first ) ) * ( 0.012 / wide * 0.6 + 0.4 );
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
// Photos are scanned under studio light and come out too glossy: keep only their variation
roughnessFactor = mix( roughnessFactor, clamp( roughnessFactor + ( photoNr.b - uPhotoMean.w ) * 0.8, 0.05, 1.0 ), photoMask );
`;

const NORMAL = /* glsl */ `
#if defined( USE_BUMPMAP ) && ! defined( USE_NORMALMAP )
	// Drawn relief is switched off once a photo has taken its place: spare its three looks at the texture
	if ( bumpScale != 0.0 ) {
		#include <normal_fragment_maps>
	}
#else
	#include <normal_fragment_maps>
#endif
// Directions in which the photo runs right and up, from how it changes across the screen
vec3 photoT, photoB;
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
}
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
	float luck = photoHash( cell + 7.0 ), other = photoHash( cell.yx * 1.7 + 3.0 );
	vec3 wall = mix( vec3( 0.62, 0.55, 0.45 ), vec3( 0.42, 0.47, 0.5 ), other );
	vec3 inside = wall;
	if ( reach == t.y ) inside = ray.y < 0.0 ? vec3( 0.24, 0.15, 0.09 ) : vec3( 0.75, 0.73, 0.68 );
	else if ( reach == t.z ) {
		// Something against the far wall: a door, a picture, a shelf
		vec2 w = hit.xy / uPhotoBay - vec2( 0.25 + 0.5 * luck, 0.3 );
		if ( abs( w.x ) < 0.17 && abs( w.y ) < 0.3 ) inside *= mix( vec3( 0.3, 0.22, 0.17 ), vec3( 0.8, 0.8, 0.85 ), step( 0.6, other ) );
	}
	// After dark somebody is at home behind some of the windows
	float home = uDusk * step( 0.56, photoHash( cell * 1.3 + 21.0 ) );
	vec3 bulb = mix( vec3( 1.0, 0.62, 0.3 ), vec3( 0.95, 0.85, 0.7 ), step( 0.75, other ) );
	inside *= mix( ( 0.35 + 0.9 * luck ) * exp( - hit.z * 0.42 ) * ( 1.0 - 0.96 * uDusk ), 1.0, home ) * mix( vec3( 1.0 ), bulb * ( 1.3 + 1.6 * luck ), home );
	diffuseColor.rgb *= 1.0 - 0.85 * photoGlass;
	// Broken panes: big ragged pieces are out, and nothing mirrors there any more
	float gone = 0.0, edge = 0.0;
	for ( int i = 0; i < 8; i ++ ) {
		float wide = uShattered[ i ].w;
		if ( wide <= 0.0 ) continue;
		float away = distance( vPhotoAt, uShattered[ i ].xyz );
		if ( away > wide * 1.3 ) continue;
		vec2 at = photoAt * 5.0 + 0.6 * vec2( photoNoise( photoAt * 3.0 ), photoNoise( photoAt * 3.0 + 9.0 ) );
		vec2 f = fract( at );
		vec2 id = floor( at ) + ( f.x + f.y > 1.0 ? 0.5 : 0.0 );
		float left = away - wide * ( 0.55 + 0.7 * photoHash( id ) );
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
	float plain = 1.0 - uPhotoOn * ( 1.0 - smoothstep( 110.0, 160.0, photoAway ) );
#else
	const float plain = 1.0;
#endif
if ( uDusk * plain > 0.02 ) {
	vec2 cell = floor( photoAt / uPhotoBay );
	float pane = 1.0 - smoothstep( 0.14, 0.24, photoDrawnRough.g );
	totalEmissiveRadiance += vec3( 0.62, 0.38, 0.18 ) * pane * plain * uDusk * step( 0.56, photoHash( cell * 1.3 + 21.0 ) ) * ( 0.4 + 0.8 * photoHash( cell + 7.0 ) );
}
#endif
`;

const SHADE = /* glsl */ `
#ifdef PHOTO_GROUND
{
	vec2 off = vPhotoAt.xz - uCarShade.xz;
	// Further away it is out of the car's shade
	if ( dot( off, off ) < 9.0 ) {
		float s = sin( uCarShade.w ), c = cos( uCarShade.w );
		vec2 q = abs( vec2( off.x * c - off.y * s, off.x * s + off.y * c ) ) - vec2( 0.62, 1.75 );
		float away = length( max( q, 0.0 ) ) + min( max( q.x, q.y ), 0.0 );
		float open = mix( 0.12, 1.0, smoothstep( -0.35, 0.75, away ) );
		open = mix( open, 1.0, smoothstep( 0.25, 1.2, abs( vPhotoAt.y - uCarShade.y ) ) );
		reflectedLight.indirectDiffuse *= open;
		reflectedLight.indirectSpecular *= open;
	}
}
#endif
`;

const nextFrame = () => new Promise<void>((resolve) => {
  let done = false;
  let raf = 0;
  let timer = 0;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(raf);
    resolve();
  };
  if (typeof requestAnimationFrame !== 'undefined') raf = requestAnimationFrame(finish);
  timer = setTimeout(finish, 100); // fallback while the page is hidden
});

/** Load foreground road & terrain textures first so the area right around the car crisps up immediately. */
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

/**
 * Fetch and upload what the open map uses without decode storms or GPU spikes:
 * - Decodes at most 1 photo pair ahead in the background (never 50+ AVIFs at once)
 * - Uploads at most 1–2 textures per rAF within a <= 2.5 ms budget, deferring around heavy shadow frames
 * - Fades all uploaded materials smoothly in parallel via one shared rAF loop
 */
export async function loadPhotos(renderer: THREE.WebGLRenderer) {
  const handheld = isHandheld();
  const cost = effectiveCost(chosenQuality(), handheld);
  const size = cost.photos;
  const sharp = Math.min(renderer.capabilities.getMaxAnisotropy(), handheld ? 2 : size > 512 ? 8 : 4);
  const uploadBudget = handheld ? 1.5 : UPLOAD_BUDGET_MS;
  const maxPerFrame = 1;

  const fetchOne = async (file: string, colour: boolean) => {
    const image = new Image();
    image.decoding = 'async';
    image.src = `${import.meta.env.BASE_URL}textures/${size}/${file}.avif`;
    await image.decode();
    const t = new THREE.Texture(image);
    t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = sharp;
    t.needsUpdate = true;
    return t;
  };

  const pending = [...shots.entries()]
    .filter(([name]) => !loadedShots.has(name))
    .sort(([a], [b]) => (PRIORITY[a] ?? 50) - (PRIORITY[b] ?? 50));

  if (!pending.length) return;

  const decodePair = async (name: Photo): Promise<[THREE.Texture, THREE.Texture] | null> => {
    try {
      // Decode albedo and normal/roughness sequentially within the pair so CPU AV1 decoding
      // stays gentle and never saturates worker threads during the first seconds of driving.
      const map = await fetchOne(name, true);
      await nextFrame();
      const relief = await fetchOne(`${name}.nr`, false);
      return [map, relief];
    } catch {
      /* an old browser or no network: the drawn surface stays */
      return null;
    }
  };

  const uploadBudgeted = async (textures: readonly THREE.Texture[]) => {
    let idx = 0;
    while (idx < textures.length) {
      await nextFrame();
      // Never stack a texture upload onto the same frame as a wide shadow map rebuild
      if (isHeavyShadowFrame()) await nextFrame();
      const t0 = performance.now();
      let count = 0;
      while (idx < textures.length && count < maxPerFrame) {
        renderer.initTexture(textures[idx++]);
        markPhotoUpload();
        count++;
        if (performance.now() - t0 >= uploadBudget) break;
      }
      // If a slow GPU/software rasterizer took > 3 ms, give the compositor a clean breath frame
      if (performance.now() - t0 > (handheld ? 2 : 3) && idx < textures.length) await nextFrame();
    }
  };

  const averager = createAverager(renderer);
  try {
    // Pipeline 1 pair ahead: while pair i uploads to GPU, pair i+1 fetches & decodes off-thread
    let nextDecoded: Promise<[THREE.Texture, THREE.Texture] | null> | null = decodePair(pending[0][0]);
    for (let i = 0; i < pending.length; i++) {
      const [name, s] = pending[i];
      const current = nextDecoded;
      nextDecoded = i + 1 < pending.length ? decodePair(pending[i + 1][0]) : null;
      const pair = await current;
      if (!pair) continue;

      const [map, relief] = pair;
      await uploadBudgeted(pair);
      await averager.measure(map, relief, s.mean.value);
      s.map.value.dispose();
      s.relief.value.dispose();
      s.map.value = map;
      s.relief.value = relief;
      loadedShots.add(name);

      const hooks = waiting.get(name);
      if (hooks) {
        for (let h = 0; h < hooks.length; h++) hooks[h]();
        waiting.delete(name);
      }
      fading.push({ shot: s, began: performance.now() });
      void driveFades();
    }
  } finally {
    averager.dispose();
  }
  if (fadeLoop) await fadeLoop;
}
