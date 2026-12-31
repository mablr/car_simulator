import * as THREE from 'three';
import { CLIMATE, CLOUD_HIGH, CLOUD_TILE, cloudOver } from './climate';
import { HEADLIGHT, HEADLIGHT_GLSL } from './headlight';
import { MUD, MUD_LOOK, MUD_PARS } from './mud';
import { NOISE_PARS, RELIEF, SMOOTH_SHINE, SURFACE, useNoise } from './noise';
import { PUDDLE_PARS, PUDDLES } from './puddles';
import { STREET, STREET_RADIANCE, STREET_UNIFORMS } from './reflections';
import { isPatched, chainOnBeforeCompile } from './shaders';
import { pick } from './pick';

/** Rings where drops fall: slopes along x and z. Each cell of the grid gets a drop at its own moment. */
export const RINGS = /* glsl */ `
vec2 rainRings( vec2 p, float clock ) {
	vec2 slope = vec2( 0.0 );
	for ( int k = 0; k < 2; k ++ ) {
		vec2 at = p * ( k == 0 ? 3.1 : 4.7 ) + float( k ) * 17.3;
		vec2 cell = floor( at );
		vec3 q = fract( vec3( cell.xyx ) * 0.1031 + float( k ) * 0.37 );
		q += dot( q, q.yzx + 33.33 );
		vec2 luck = fract( ( q.xx + q.yz ) * q.zy );
		float beat = clock * ( 1.3 + luck.x * 0.7 ) + luck.y * 7.0;
		float age = fract( beat );
		// Another place each time
		vec2 spot = 0.32 + 0.36 * fract( luck + floor( beat ) * vec2( 0.754877, 0.569840 ) );
		vec2 off = fract( at ) - spot;
		float r = length( off );
		float ring = ( r - age * 0.42 ) * 26.0;
		slope += off / max( r, 0.02 ) * sin( ring ) * exp( - ring * ring * 0.16 ) * ( 1.0 - age ) * smoothstep( 0.5, 0.34, r );
	}
	return slope;
}
`;

/** Street lamps whose reflections are worked out one by one */
const NEAR_LAMPS = 6;
/** Worth no reflection from here on: 140 m straight ahead, 75 m to the side, 50 m behind */
const WORTH = 98;
/** Those nearest to the eye: where, and how bright */
export const SHINING = { uNearLamps: { value: Array.from({ length: NEAR_LAMPS }, () => new THREE.Vector4()) } };

const PARS = /* glsl */ `
uniform vec4 uArc;
// Which way it throws light back is no reason for a program of its own: it would be the same but for one number
uniform float uNight, uWet, uRain, uWeatherClock, uShore, uRetro;
uniform vec3 uCloudDrift;
uniform vec3 uCloudSun;
uniform float uCloudShare;
uniform sampler2D uCloudField;
uniform sampler2D uLampMap;
uniform vec4 uLampBox;
uniform vec3 uBeamAt, uBeam;
uniform mat3 uBeamTurn;
uniform vec4 uNearLamps[ ${NEAR_LAMPS} ];
${RINGS}
`;

/**
 * Weathering streaks, relief, and rain on whatever faces the sky. Water does three things, each once: what is porous
 * drinks it and turns dark and a little less dull; what is not carries a film that shines; and where the ground dips
 * it stands. Earth lets the film seep away, tarmac keeps it, a pane never had any pores.
 */
const SOAK = /* glsl */ `
vec3 weatherAt = surfAt;
#ifndef PHOTO
	float surfPorous = smoothstep( 0.45, 0.95, roughnessFactor ) * 0.75;
	float surfRough = smoothstep( 0.32, 0.65, roughnessFactor ) * 0.10;
	const float surfGrime = 1.0;
#endif
#ifdef WEATHER_MUD
${MUD_LOOK}
#endif
#ifdef WEATHER_PUDDLES
if ( weatherAt.y < uShore + 0.5 ) {
	// Sand the last waves have run over
	float tide = smoothstep( uShore + 0.4, uShore + 0.16, weatherAt.y + 0.05 * sin( weatherAt.x * 0.31 ) * sin( weatherAt.z * 0.27 ) );
	diffuseColor.rgb *= 1.0 - tide * vec3( 0.42, 0.45, 0.5 );
	roughnessFactor = mix( roughnessFactor, 0.24, tide * 0.85 );
}
#endif
#ifdef WEATHER_SOAKS
{
	vec3 upward = viewMatrix[ 1 ].xyz;
	float upDot = dot( nonPerturbedNormal, upward );
	// Leaves and blades hold no film that could mirror the sky
	float greens = ( 2.0 * diffuseColor.g - diffuseColor.r - diffuseColor.b ) / ( diffuseColor.r + diffuseColor.g + diffuseColor.b + 1e-4 );
	// Where it changes from dot to dot neither is right: in between, or puddles on sand with a little grass in it turn into static
	float unsure = min( 1.5 * fwidth( greens ), 0.3 );
	float growth = smoothstep( 0.06 - unsure, 0.2 + unsure, greens );
	#ifdef WEATHER_PUDDLES
	// Rings of rain a few centimetres wide would be single dark dots where one dot shows more ground than that
	float ringBlur = smoothstep( 0.025, 0.09, max( length( dFdx( weatherAt.xz ) ), length( dFdy( weatherAt.xz ) ) ) );
	#endif
	float dampVar = 0.5;
	#ifndef WEATHER_LEAF
	{
		// Porous mineral/road/masonry surfaces gain relief, vertical weathering streaks, and dusty-vs-damp roughness contrast
		float mineral = smoothstep( 0.32, 0.65, roughnessFactor ) * ( 1.0 - growth );
		float streak = smoothstep( 0.42, 0.82, surfRun ) * ( 1.0 - smoothstep( 0.35, 0.72, abs( upDot ) ) );
		dampVar = clamp( surfWide.g * 0.7 + streak * 0.55, 0.0, 1.0 );
		diffuseColor.rgb *= 1.0 - streak * ( 0.14 + 0.16 * uWet ) * mineral * surfGrime;
		float dustContrast = ( 0.5 - surfWide.g ) * 0.14 - streak * 0.10;
		roughnessFactor = clamp( roughnessFactor + dustContrast * mineral, 0.08, 0.98 );
		#ifndef PHOTO
			#ifdef WEATHER_MUD
				surfRough *= 1.0 - 0.85 * mudBare;
			#endif
			surfRough *= 1.0 - growth;
${RELIEF}
		#endif
	}
	#endif
	if ( uWet > 0.0 ) {
		float open = smoothstep( 0.25, 0.8, upDot );
		#ifdef WEATHER_LEAF
			open = 0.6;
		#endif
		// Moisture clings more strongly in weathered streaks and low damp patches than dusty sheltered spots
		float soaked = clamp( uWet * ( 0.28 + 0.72 * open ) * mix( 0.68, 1.24, dampVar ), 0.0, 1.0 );
		// Water in the pores lets less light back out, and more so of the colour it swallows anyway
		float drunk = soaked * mix( 0.14, 0.62, surfPorous );
		diffuseColor.rgb *= 1.0 - drunk * vec3( 0.80, 0.86, 0.95 );
		float dampRough = roughnessFactor * mix( 0.62, 0.86, surfPorous );
		#ifdef WEATHER_MUD
			// Preserve dry elevated mud crusts vs glossy damp mud troughs even in wet weather
			dampRough = mix( dampRough, max( roughnessFactor * 0.86, 0.65 ), mudBare * mudCrest );
		#endif
		roughnessFactor = mix( roughnessFactor, dampRough, soaked * ( 1.0 - 0.8 * growth ) );
		// A film fills the pores first: only then does it lie on top. Upright faces let it run off.
		float film = clamp( ( soaked * 1.25 - surfPorous * 0.9 ) / max( 1.0 - surfPorous * 0.72, 0.1 ), 0.0, 1.0 ) * ( 0.25 + 0.75 * open ) * ( 1.0 - growth );
		#ifdef WEATHER_PUDDLES
		vec4 stirred = puddleStir( weatherAt.xz );
		film *= 1.0 - 0.8 * stirred.w;
		#endif
		roughnessFactor = mix( roughnessFactor, min( roughnessFactor, mix( 0.16, 0.34, surfFine.g ) ), film * 0.85 );
		normal = normalize( mix( normal, nonPerturbedNormal, film * WEATHER_FILM ) );
		#ifdef PHOTO
			surfLost *= pow2( 1.0 - film * WEATHER_FILM );
		#endif
		#ifdef WEATHER_PUDDLES
		float level = smoothstep( 0.962, 0.988, upDot );
		if ( level > 0.0 ) {
			float dip = puddleDip( weatherAt.xz, uWet );
			level *= puddleOver( dip, growth );
			#ifdef WEATHER_MUD
				// Ruts reach down to the water, ridges stand out of it
				dip -= mudHigh * 4.2;
			#endif
			// A glossy damp rim around standing water, whose edge the waves shift
			float pool = level * smoothstep( 0.0, 0.035, dip + stirred.x * 0.02 ) * ( 1.0 - 0.75 * stirred.w );
			float rimOnly = level * uWet * smoothstep( - 0.085, 0.005, dip ) * ( 1.0 - 0.75 * stirred.w ) * ( 1.0 - pool );
			float froth = level * stirred.z * smoothstep( - 0.02, 0.03, dip );
			roughnessFactor = mix( roughnessFactor, 0.16, rimOnly * 0.55 );
			roughnessFactor = mix( roughnessFactor, 0.035, pool );
			// Stirred up earth hides the ground under it, the more the deeper, and froths brown
			float earthy = smoothstep( 0.03, 0.12, ( diffuseColor.r - diffuseColor.b ) / ( diffuseColor.r + diffuseColor.g + diffuseColor.b + 1e-4 ) );
			float murky = earthy * pool * ( 1.0 - exp( - 26.0 * puddleDeep( dip, 1.0 ) ) );
			diffuseColor.rgb *= 1.0 - 0.22 * rimOnly - 0.42 * pool;
			diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.125, 0.088, 0.054 ), 0.8 * murky );
			float still = max( pool * 0.985, rimOnly * 0.35 );
			normal = normalize( mix( normal, nonPerturbedNormal, still ) );
			#ifdef PHOTO
				surfLost *= pow2( 1.0 - still );
			#endif
			if ( pool > 0.0 && dot( stirred.xy, stirred.xy ) > 1e-6 ) normal = normalize( normal - ( viewMatrix * vec4( clamp( stirred.xy, - 0.7, 0.7 ) * pool, 0.0, 0.0 ).xzyw ).xyz );
			if ( froth > 0.01 ) {
				// White only where bubbles crowd
				float bubbles = froth * smoothstep( 0.3, 0.9, texture2D( uDips, weatherAt.xz * 0.23 ).r * 0.45 + texture2D( uDips, weatherAt.zx * 0.71 ).r * 0.55 );
				diffuseColor.rgb = mix( diffuseColor.rgb, mix( vec3( 0.5, 0.53, 0.54 ) * mix( vec3( 1.0 ), vec3( 0.72, 0.56, 0.4 ), earthy ), diffuseColor.rgb * 3.0, 0.45 ), bubbles * 0.62 );
				roughnessFactor = mix( roughnessFactor, 0.5, bubbles * 0.6 );
			}
			// On a mere film nothing is seen of them but close by
			float ringed = uRain * ( 0.2 * pool * ( 1.0 - surfAway / 34.0 ) + 0.05 * max( 1.0 - surfAway / 12.0, 0.0 ) );
			// All their slopes in one dot blur what is mirrored there
			roughnessFactor = max( roughnessFactor, 0.16 * pool * uRain * ringBlur );
			ringed *= 1.0 - ringBlur;
			if ( ringed > 0.004 && surfAway < 34.0 ) {
				vec2 rings = rainRings( weatherAt.xz, uWeatherClock ) * ringed * level;
				normal = normalize( normal + ( viewMatrix * vec4( rings.x, 0.0, rings.y, 0.0 ) ).xyz );
			}
		}
		#endif
	}
}
#endif
`;

/** Shadows of clouds, street lamps, and the lamps of the car */
const LIGHTS = /* glsl */ `
{
	vec3 lampSpot = ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz + cameraPosition;
	if ( uCloudDrift.z > 0.0 ) {
		// Up along the sun's rays to where the clouds hang
		vec2 up = ( lampSpot.xz + uCloudSun.xz / max( uCloudSun.y, 0.12 ) * ${CLOUD_HIGH.toFixed(1)} ) * ${(1 / CLOUD_TILE).toExponential(5)} + uCloudDrift.xy;
		vec2 over = ${cloudOver('texture2D( uCloudField, up ).rg', 'uCloudShare')};
		float shine = 1.0 - over.x * over.y * uCloudDrift.z;
		reflectedLight.directDiffuse *= shine;
		reflectedLight.directSpecular *= shine;
	}
	#ifdef WEATHER_MUD
		reflectedLight.directDiffuse *= mudShade;
		reflectedLight.directSpecular *= mudShade;
	#endif
	if ( uArc.w != 0.0 ) {
		// An electric arc lights up all around it, by day as well; below 0 it is a shower of sparks, and warm
		vec3 toArc = uArc.xyz - lampSpot;
		float near2 = dot( toArc, toArc );
		if ( near2 < 900.0 ) {
			vec3 turned = ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz;
			reflectedLight.directDiffuse += ( uArc.w > 0.0 ? vec3( 0.62, 0.78, 1.0 ) : vec3( 1.0, 0.55, 0.2 ) ) * abs( uArc.w ) * ( 0.15 + 0.85 * max( dot( turned, toArc ) / sqrt( near2 + 0.01 ), 0.0 ) ) / ( 0.6 + near2 ) * ( 1.0 - near2 / 900.0 ) * diffuseColor.rgb;
		}
	}
	if ( uNight > 0.02 ) {
		vec3 facing = ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz;
		vec2 mapAt = ( lampSpot.xz - uLampBox.xy ) * uLampBox.zw;
		vec3 glow = vec3( 0.0 ), head = vec3( 0.0 );
		if ( mapAt.x > 0.0 && mapAt.y > 0.0 && mapAt.x < 1.0 && mapAt.y < 1.0 ) {
			// Red: how much light there is. Green: the same, times how high the lamps there stand
			vec2 lamps = texture2D( uLampMap, mapAt ).rg;
			if ( lamps.r > 0.002 ) {
				float below = lamps.g / lamps.r - lampSpot.y;
				float fall = below > 0.0 ? 1.0 / ( 1.0 + below * below * 0.012 ) : exp( below * 0.9 );
				glow += vec3( 1.0, 0.66, 0.34 ) * lamps.r * fall * ( 0.42 + 0.58 * max( facing.y, 0.0 ) ) * 2.3;
			}
		}
		if ( uBeam.x + uBeam.y > 0.0 ) {
			vec3 ray = lampSpot - uBeamAt;
			vec3 own = ray * uBeamTurn;
			if ( own.z > 0.35 && uBeam.x > 0.0 && own.z < 170.0 ) {
				head = headLight( own ) * uBeam.x;
				glow += head * ( 0.18 + 0.82 * max( - dot( facing, ray ) / length( own ), 0.0 ) );
				if ( uRetro > 0.0 ) reflectedLight.directDiffuse += head * uNight * diffuseColor.rgb * headBack( uRetro, cameraPosition - lampSpot, - ray ) * ( 1.0 - 0.75 * uWet * step( uRetro, 1.5 ) );
			}
			// The tail lamps redden what is close behind
			vec3 tail = own - vec3( 0.0, 0.1, - uBeam.z );
			if ( tail.z < 0.0 ) {
				float near2 = dot( tail, tail );
				if ( near2 < 90.0 ) glow += vec3( 1.0, 0.035, 0.015 ) * uBeam.y * 0.62 / ( 0.9 + near2 ) * smoothstep( 0.0, - 0.5, tail.z );
			}
		}
		#ifdef STANDARD
			reflectedLight.directDiffuse += glow * uNight * material.diffuseContribution;
			nightShine( lampSpot, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, head, reflectedLight );
		#else
			reflectedLight.directDiffuse += glow * uNight * diffuseColor.rgb;
		#endif
	}
}
`;

/** Lamps mirrored in whatever is smooth or wet: each is a point, and the shape of its reflection is worked out exactly. beam: what gets there from the lamps of the car */
const SHINE = /* glsl */ `
#ifdef STANDARD
void nightShine( vec3 spot, vec3 geometryPosition, vec3 geometryNormal, vec3 geometryViewDir, vec3 geometryClearcoatNormal, PhysicalMaterial material, vec3 beam, inout ReflectedLight reflectedLight ) {
	#ifndef USE_CLEARCOAT
		// On what is dull they are part of the light above
		float gloss = 1.0 - smoothstep( 0.5, 0.68, material.roughness );
		if ( gloss <= 0.0 ) return;
	#else
		const float gloss = 1.0;
	#endif
	vec3 dull = reflectedLight.directDiffuse;
	float alpha = pow2( material.roughness );
	#ifdef USE_CLEARCOAT
		float alphaCoat = pow2( material.clearcoatRoughness );
	#endif
	IncidentLight lamp;
	lamp.visible = true;
	// Last the lamps of the car. All of them shine at one spot of the shader: whatever is written twice is built twice, in every material
	for ( int i = 0; i <= ${NEAR_LAMPS}; i ++ ) {
		vec3 to;
		float wideness = 0.0;
		if ( i < ${NEAR_LAMPS} ) {
			vec4 lantern = ${pick('uNearLamps', 'i', NEAR_LAMPS)};
			if ( lantern.w <= 0.0 ) continue;
			to = lantern.xyz - spot;
			float away2 = dot( to, to );
			// A lantern is no point: a calm puddle shows it as wide as it is
			wideness = 0.16 / sqrt( away2 + 0.1 );
			// As bright as on the map of lamps, see LampMap, but without its limit: the water shows a lamp from afar
			lamp.color = vec3( 1.0, 0.66, 0.34 ) * ( 7.2 * gloss * uNight * lantern.w / ( 1.0 + away2 / 15.0 ) );
		} else {
			if ( beam.r + beam.g + beam.b <= 0.0 ) continue;
			to = uBeamAt - spot;
			lamp.color = beam * ( 3.14 * gloss * uNight );
		}
		lamp.direction = normalize( ( viewMatrix * vec4( to, 0.0 ) ).xyz );
		material.roughness = sqrt( min( alpha + wideness, 1.0 ) );
		#ifdef USE_CLEARCOAT
			material.clearcoatRoughness = sqrt( min( alphaCoat + wideness, 1.0 ) );
		#endif
		RE_Direct( lamp, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}
	reflectedLight.directDiffuse = dull;
}
#endif
`;

export interface Exposed {
  /** Gets wet */
  soaks?: boolean;
  /** Water can stand on it */
  puddles?: boolean;
  leaf?: boolean;
  /** Takes ruts. 'grown': there is grass or litter on top, and earth below */
  soft?: 'bare' | 'grown';
  /** Throws the light of the headlamps back. 1: painted lines, 2: signs */
  retro?: number;
  /** Mirrors the street once it is wet */
  mirrors?: boolean;
}

type Lit = THREE.MeshStandardMaterial | THREE.MeshLambertMaterial;
const lit = (m: THREE.Material): m is Lit => (m as THREE.MeshStandardMaterial).isMeshStandardMaterial || (m as THREE.MeshLambertMaterial).isMeshLambertMaterial;
const seen = new WeakSet<THREE.Material>();

/** Hand a material over to the weather and the hour. Each only once, and before it is first drawn. */
export function expose(mat: THREE.Material, { soaks = false, puddles = false, leaf = false, soft, retro, mirrors = false }: Exposed = {}) {
  if (seen.has(mat)) return;
  seen.add(mat);
  if ((mat as THREE.ShaderMaterial).isShaderMaterial) return;
  // Where some that share a program are moved towards the eye and others are not, everything is made twice, once for each.
  // So all of them are moved, these by far less than a depth can tell.
  if (!mat.polygonOffset) Object.assign(mat, { polygonOffset: true, polygonOffsetFactor: 1e-12, polygonOffsetUnits: 0 });
  if (!lit(mat) || isPatched(mat, 'weather-')) return;
  const standard = (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial;
  const wet = soaks && standard;
  const defines = [wet && 'WEATHER_SOAKS', wet && puddles && 'WEATHER_PUDDLES', leaf && 'WEATHER_LEAF', wet && soft && 'WEATHER_MUD', soft === 'grown' && 'MUD_GROWN', `WEATHER_FILM ${soft ? '0.45 * ( 1.0 - 0.8 * mudBare )' : '0.45'}`].filter(Boolean).map((d) => `#define ${d}\n`).join('');
  chainOnBeforeCompile(mat, `weather-${defines.length}-${soft}-${mirrors}`, (shader) => {
    Object.assign(shader.uniforms, SHINING, HEADLIGHT, { uRetro: { value: retro ?? 0 } });
    const u = CLIMATE;
    Object.assign(shader.uniforms, {
      uArc: u.uArc, uNight: u.uNight, uWet: u.uWet, uRain: u.uRain, uWeatherClock: u.uClock, uShore: u.uShore, uCloudDrift: u.uCloudAt, uCloudSun: u.uSkySun, uCloudShare: u.uCloudCover, uCloudField: u.uCloudMap,
      uLampMap: u.uLampMap, uLampBox: u.uLampBox, uBeamAt: u.uBeamAt, uBeam: u.uBeam, uBeamTurn: u.uBeamTurn,
    });
    shader.fragmentShader = defines + shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}${HEADLIGHT_GLSL}`)
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${SHINE}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${LIGHTS}`);
    if (standard ) shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>\n${SMOOTH_SHINE}`);
    if (!wet) return;
    useNoise(shader);
    if (soft) {
      Object.assign(shader.uniforms, MUD);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${MUD_PARS}`);
    }
    if (puddles) {
      Object.assign(shader.uniforms, { uRipple: PUDDLES.uRipple, uRippleAt: PUDDLES.uRippleAt });
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${PUDDLE_PARS}`);
    }
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${NOISE_PARS}`).replace('#include <lights_physical_fragment>', `${SURFACE}\n${SOAK}\n#include <lights_physical_fragment>`);
    if (mirrors && !shader.fragmentShader.includes('uStreetOn')) {
      Object.assign(shader.uniforms, STREET_UNIFORMS);
      shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', `${STREET}\n${STREET_RADIANCE}`);
    }
  });
}

/** Everything in a part of the scene */
export function exposeAll(root: THREE.Object3D, how: (mat: THREE.Material, mesh: THREE.Mesh) => Exposed | undefined) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.material) return;
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const as = how(mat, mesh);
      if (as) expose(mat, as);
    }
  });
}

/** How far a street lamp reaches, m */
const REACH = 21;

/**
 * Where the street lamps shine, as a map of the whole place seen from above. However many there are,
 * each pixel looks up one spot of it. Each can be put out and lit again.
 */
export class LampMap {
  private readonly half: Uint16Array;
  private readonly map?: THREE.DataTexture;
  private readonly tops: Float32Array;
  private readonly shine: Float32Array;
  private readonly order: number[] = [];
  private readonly score: Float32Array;
  /** x0, z0, and dots per metre along each */
  private readonly from: [number, number, number, number] = [0, 0, 1, 1];

  constructor(private readonly lamps: readonly (readonly [x: number, z: number])[], heightAt: (x: number, z: number) => number, private readonly size: number, tall = 4.2) {
    CLIMATE.uLampMap.value?.dispose();
    this.tops = Float32Array.from(lamps, ([x, z]) => heightAt(x, z) + tall);
    this.shine = new Float32Array(lamps.length).fill(1);
    this.score = new Float32Array(lamps.length);
    for (const l of SHINING.uNearLamps.value) l.set(0, 0, 0, 0);
    if (!lamps.length) {
      this.half = new Uint16Array(0);
      CLIMATE.uLampBox.value.set(0, 0, 0, 0);
      CLIMATE.uLampMap.value = new THREE.DataTexture(new Uint8Array(4), 1, 1);
      CLIMATE.uLampMap.value.needsUpdate = true;
      return;
    }
    let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, z] of lamps) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
    x0 -= REACH + 2; z0 -= REACH + 2; x1 += REACH + 2; z1 += REACH + 2;
    const [w, d] = [x1 - x0, z1 - z0];
    this.from = [x0, z0, size / w, size / d];
    const light = new Float32Array(size * size * 2);
    lamps.forEach((_, i) => this.add(i, light, 0, 0, size, size));
    this.half = new Uint16Array(light.length);
    for (let i = 0; i < light.length; i++) if (light[i]) this.half[i] = THREE.DataUtils.toHalfFloat(light[i]);
    this.map = new THREE.DataTexture(this.half, size, size, THREE.RGFormat, THREE.HalfFloatType);
    this.map.magFilter = this.map.minFilter = THREE.LinearFilter;
    this.map.needsUpdate = true;
    CLIMATE.uLampMap.value = this.map;
    CLIMATE.uLampBox.value.set(x0, z0, 1 / w, 1 / d);
  }

  /** The dots one lamp lights, both ends included */
  private span(lamp: number, axis: 0 | 1): [number, number] {
    const at = (this.lamps[lamp][axis] - this.from[axis]) * this.from[axis + 2], r = REACH * this.from[axis + 2];
    return [Math.max(0, Math.ceil(at - r - 0.5)), Math.min(this.size - 1, Math.floor(at + r - 0.5))];
  }

  /** Light of one lamp, into a window of the map */
  private add(lamp: number, light: Float32Array, i0: number, j0: number, wide: number, deep: number) {
    const [x0, z0, sx, sz] = this.from;
    const [x, z] = this.lamps[lamp];
    const [a, b] = this.span(lamp, 0), [c, d] = this.span(lamp, 1);
    for (let j = Math.max(c, j0); j <= Math.min(d, j0 + deep - 1); j++) for (let i = Math.max(a, i0); i <= Math.min(b, i0 + wide - 1); i++) {
      const dx = x0 + (i + 0.5) / sx - x, dz = z0 + (j + 0.5) / sz - z;
      const r2 = dx * dx + dz * dz;
      if (r2 > REACH * REACH) continue;
      const v = this.shine[lamp] * (1 / (1 + r2 / 15)) * (1 - r2 / (REACH * REACH)) ** 2;
      const k = ((j - j0) * wide + i - i0) * 2;
      light[k] += v;
      light[k + 1] += v * this.tops[lamp];
    }
  }

  /**
   * Picks the lamps whose reflections are worth working out: the nearest, those ahead before those behind. Each fades
   * out before another takes its place. @param ahead which way the eye looks, more or less
   */
  gather(eye: THREE.Vector3, ahead: THREE.Vector3) {
    const { order, score } = this;
    const near = SHINING.uNearLamps.value;
    order.length = 0;
    for (let i = 0; i < this.lamps.length; i++) {
      const dx = this.lamps[i][0] - eye.x, dz = this.lamps[i][1] - eye.z;
      score[i] = Math.hypot(dx, dz) * 1.3 - 0.6 * (dx * ahead.x + dz * ahead.z);
      if (score[i] >= WORTH || this.shine[i] <= 0) continue;
      // The best few, in order, and the first that does not make it
      let k = order.length;
      if (k > NEAR_LAMPS) { if (score[i] >= score[order[k - 1]]) continue; k--; }
      while (k > 0 && score[order[k - 1]] > score[i]) { order[k] = order[k - 1]; k--; }
      order[k] = i;
    }
    // Where lamps are few there may be no such one: then the limit itself, or they would pop in there
    const last = order.length > NEAR_LAMPS ? score[order[NEAR_LAMPS]] : WORTH;
    for (let k = 0; k < NEAR_LAMPS; k++) {
      if (k >= order.length) { near[k].w = 0; continue; }
      const i = order[k];
      const seen = last > 0 ? Math.min(1, (last - score[i]) / (0.3 * last)) : 0;
      near[k].set(this.lamps[i][0], this.tops[i], this.lamps[i][1], this.shine[i] * seen);
    }
  }

  /** @param shine 0 to 1. Only the few dots around it are worked out and sent again. */
  dim(lamp: number, shine: number) {
    if (!this.map || this.shine[lamp] === shine) return;
    this.shine[lamp] = shine;
    const [i0, i1] = this.span(lamp, 0), [j0, j1] = this.span(lamp, 1);
    const [wide, deep] = [i1 - i0 + 1, j1 - j0 + 1];
    if (wide <= 0 || deep <= 0) return;
    const light = new Float32Array(wide * deep * 2);
    const [x, z] = this.lamps[lamp];
    for (let k = 0; k < this.lamps.length; k++) {
      const [ox, oz] = this.lamps[k];
      if (this.shine[k] > 0 && Math.abs(ox - x) < REACH * 2 && Math.abs(oz - z) < REACH * 2) this.add(k, light, i0, j0, wide, deep);
    }
    for (let j = 0; j < deep; j++) {
      const row = (j0 + j) * this.size + i0;
      for (let i = 0; i < wide * 2; i++) this.half[row * 2 + i] = THREE.DataUtils.toHalfFloat(light[j * wide * 2 + i]);
      // three.js counts four numbers to a dot here, whatever the format
      this.map.addUpdateRange(row * 4, wide * 4);
    }
    this.map.needsUpdate = true;
  }
}

/** A soft light around every street lamp, each drawn as a small disc that always faces the camera */
export class LampGlow {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;

  private readonly shine: THREE.InstancedBufferAttribute;
  private readonly at: THREE.InstancedBufferAttribute;
  private readonly home: Float32Array;
  /** Lanterns on their way down that still flicker: the light goes with them */
  private readonly falling = new Map<number, THREE.Vector3>();

  constructor(lamps: readonly (readonly [x: number, z: number])[], heightAt: (x: number, z: number) => number, tall: number) {
    const geometry = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2);
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.attributes.position);
    const at = new Float32Array(lamps.length * 3);
    lamps.forEach(([x, z], i) => at.set([x, heightAt(x, z) + tall, z], i * 3));
    this.home = at.slice();
    this.at = new THREE.InstancedBufferAttribute(at, 3);
    geometry.setAttribute('aLamp', this.at);
    this.shine = new THREE.InstancedBufferAttribute(new Float32Array(lamps.length).fill(1), 1);
    geometry.setAttribute('aShine', this.shine);
    geometry.instanceCount = lamps.length;
    const u = CLIMATE;
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'LampGlow', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uNight: u.uNight, uWet: u.uWet, uFar: { value: 1 } },
      vertexShader: /* glsl */ `
attribute vec3 aLamp;
attribute float aShine;
varying vec2 vSpot;
varying float vShare;
uniform float uWet;
void main() {
	vec4 mv = viewMatrix * vec4( aLamp, 1.0 );
	float away = - mv.z;
	// A little towards the eye, or the lantern hides its own light
	mv.xyz *= 1.0 - min( 0.35 / max( away, 1.0 ), 0.3 );
	float size = ( 0.95 + 0.75 * uWet ) * ( 1.0 + away * 0.011 );
	vShare = aShine * smoothstep( 620.0, 260.0, away ) * smoothstep( 0.5, 3.0, away );
	mv.xy += position.xy * size * step( 0.001, vShare );
	vSpot = position.xy;
	gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
varying vec2 vSpot;
varying float vShare;
uniform float uNight;
void main() {
	float r = length( vSpot );
	if ( r > 1.0 ) discard;
	float core = smoothstep( 0.2, 0.05, r );
	float halo = pow( 1.0 - r, 3.0 );
	gl_FragColor = vec4( ( vec3( 1.0, 0.86, 0.6 ) * core * 3.0 + vec3( 1.0, 0.56, 0.22 ) * halo * 0.42 ) * uNight * vShare, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 6;
  }

  /** @param at where its lantern has got to, if it is no longer where it was */
  dim(lamp: number, shine: number, at?: THREE.Vector3) {
    this.shine.setX(lamp, shine);
    this.shine.needsUpdate = true;
    if (at) {
      this.at.setXYZ(lamp, at.x, at.y, at.z);
      if (shine > 0) this.falling.set(lamp, at);
      else this.falling.delete(lamp);
      return void (this.at.needsUpdate = true);
    }
    this.falling.delete(lamp);
    this.at.setXYZ(lamp, this.home[lamp * 3], this.home[lamp * 3 + 1], this.home[lamp * 3 + 2]);
    this.at.needsUpdate = true;
  }

  update() {
    for (const [lamp, at] of this.falling) {
      this.at.setXYZ(lamp, at.x, at.y, at.z);
      this.at.needsUpdate = true;
    }
    this.mesh.visible = CLIMATE.uNight.value > 0.02 && this.mesh.geometry.instanceCount > 0;
  }
}
