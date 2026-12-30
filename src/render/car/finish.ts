import * as THREE from 'three';
import { HASH_GLSL } from '../../random';
import { CLIMATE } from '../climate';
import { NOISE_PARS, useNoise } from '../noise';
import { chosenQuality, isHandheld } from '../quality';
import { mirrorStreet } from '../reflections';
import { chainOnBeforeCompile } from '../shaders';

/**
 * What the outside of a car is made of. All of it takes the same patch: it knows where on the car a dot is, how much
 * of the sky the car itself hides there, and mirrors things as bright as they are. On top come the layers of paint,
 * woven carbon, turned discs, and many small parts of different stuff drawn as one.
 */
export interface Finish {
  /** Lacquer over a coat of colour. `flakes`: how much of the colour's gleam comes from single flakes of metal, 0..1 */
  paint?: { flakes?: number; peel?: number };
  /** Carbon in twill: width of one tow, m */
  weave?: number;
  /** Turned on a lathe around the x axis */
  turned?: boolean;
  /** Colour, roughness, metalness and lacquer come with each vertex, see `paintOn` */
  mixed?: boolean;
  /** Two faces of a pane, one of them coated against the sun */
  glass?: boolean;
  /** Part of a wheel, whose axes turn */
  wheel?: boolean;
  /** Rubber: dull with road dust while dry, dark and slick once the road is wet. Radius, m */
  tyre?: number;
  /** Turns in a wheel arch of this radius, m, which hides the sky from whatever is on top */
  arch?: number;
  /** Shows the street around the car */
  mirrors?: boolean;
  /** Without what is only seen close by. Missing: as the quality says */
  plain?: boolean;
}

/** Spacing of the flakes of metal in the paint, m */
const FLAKE = 0.00028;
/** How far apart two flakes must lean to be told apart: the sun is half a degree wide, and flakes are not quite flat */
const FLAKE_LOBE = 0.03;
/** Clouds and houses in the lacquer are as bright as they are; the scene's own setting dims the sky's light by half */
const FULL = 2;

const VERTEX_PARS = /* glsl */ `
attribute float aShade;
varying vec3 vCoachAt;
varying float vCoachShade;
#ifdef COACH_MIXED
	attribute vec3 aFinish;
	varying vec3 vFinish;
#endif
`;

/** Vertex shaders get it for nothing; here it takes the axes of the car to those of the eye */
export const NORMAL_MATRIX = /* glsl */ `
#ifndef NORMAL_MATRIX
#define NORMAL_MATRIX
uniform mat3 normalMatrix;
#endif
`;

const PARS = /* glsl */ `
${NORMAL_MATRIX}
varying vec3 vCoachAt;
varying float vCoachShade;
/** Two ways along the surface, as seen by the eye, that stay with the car */
vec3 coachT, coachB;
#ifdef COACH_MIXED
	varying vec3 vFinish;
#endif
#ifdef COACH_WEAVE
	/** 1 where the tow on top runs along coachB, 0 where along coachT, and between from afar */
	float coachWarp;
#endif
#ifdef COACH_TYRE
	uniform float uCoachWet;
#endif
#ifdef COACH_FLAKES
	uniform float uCoachFlakes;
	vec3 coachN;
	vec4 coachLean;
	vec2 coachFew;
	float coachSpread;
	/**
	 * How much brighter than on average the few flakes under this dot are, for one light. Each leans its own way and
	 * shows only when it faces halfway between eye and light. The mean is one, so they add no light, and the more
	 * of them share a dot, the less they stand out: by the root of their number.
	 */
	float coachGlint( vec3 halfway ) {
		float up = dot( halfway, coachN );
		if ( up < 0.3 || coachFew.x + coachFew.y < 0.004 ) return 1.0;
		vec2 lean = vec2( dot( halfway, coachT ), dot( halfway, coachB ) ) / up;
		vec2 a = lean - coachLean.xy, b = lean - coachLean.zw;
		const float narrow = ${(1 / (2 * FLAKE_LOBE ** 2)).toFixed(2)};
		// One over how many of all flakes lean like this, by the same law that shapes the highlight
		float most = pow2( coachSpread + ${(1.2 * FLAKE_LOBE ** 2).toFixed(5)} + dot( lean, lean ) ) / coachSpread * ${(1 / (2 * FLAKE_LOBE ** 2)).toFixed(2)};
		vec2 lit = min( most * exp( - narrow * vec2( dot( a, a ), dot( b, b ) ) ), vec2( 60.0 ) );
		return max( 1.0 + dot( lit - 1.0, coachFew ), 0.0 );
	}
#endif
${HASH_GLSL}
`;

/** Before the material is put together: where the dot is, and what the weave or the flakes do there */
const PLACE = /* glsl */ `
vec3 coachFace = abs( cross( dFdx( vCoachAt ), dFdy( vCoachAt ) ) );
bool coachTop = coachFace.y >= coachFace.x && coachFace.y >= coachFace.z, coachSide = ! coachTop && coachFace.x >= coachFace.z;
vec2 coachUv = coachTop ? vCoachAt.xz : coachSide ? vCoachAt.zy : vCoachAt.xy;
coachT = normalMatrix * ( coachSide ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 ) );
coachB = normalMatrix * ( coachTop ? vec3( 0.0, 0.0, 1.0 ) : vec3( 0.0, 1.0, 0.0 ) );
coachT = normalize( coachT - nonPerturbedNormal * dot( coachT, nonPerturbedNormal ) + 1e-5 );
coachB = normalize( coachB - nonPerturbedNormal * dot( coachB, nonPerturbedNormal ) - coachT * dot( coachB, coachT ) + 1e-5 );
#ifdef COACH_WEAVE
{
	vec2 tows = coachUv * COACH_WEAVE;
	float blur = max( length( dFdx( tows ) ), length( dFdy( tows ) ) );
	vec2 cell = floor( tows ), in1 = tows - cell - 0.5;
	// Over two, under two, one further with each row
	coachWarp = mix( step( mod( cell.x + cell.y, 4.0 ), 1.5 ), 0.5, smoothstep( 0.45, 1.25, blur ) );
	float near = 1.0 - smoothstep( 0.2, 0.55, blur );
	float across = coachWarp > 0.5 ? in1.x : in1.y;
	// Each tow is a low arch; resin fills the grooves between them
	normal = normalize( normal + ( coachWarp > 0.5 ? coachT : coachB ) * across * 0.42 * near );
	float groove = smoothstep( 0.36, 0.5, abs( across ) ) * near;
	diffuseColor.rgb *= 1.0 - 0.55 * groove;
	// What the arches no longer show makes the surface duller
	roughnessFactor = mix( roughnessFactor + 0.07, roughnessFactor, near );
}
#endif
`;

const FLAKES = /* glsl */ `
#ifdef COACH_FLAKES
{
	coachN = normal;
	coachSpread = pow4( material.roughness );
	// Turned so that no panel lies along the grid
	vec3 at = mat3( 0.36, 0.48, - 0.8, - 0.8, 0.6, 0.0, 0.48, 0.64, 0.6 ) * vCoachAt * ${(1 / FLAKE).toFixed(1)};
	// Always cells wider than a dot: narrower ones would be hit or missed anew with every move, and crackle
	float level = max( log2( max( length( dFdx( at ) ), length( dFdy( at ) ) ) + 1e-4 ) + 1.0, 0.0 );
	float coarse = floor( level ), share = level - coarse;
	ivec3 one = ivec3( floor( at * exp2( - coarse ) ) ), two = ivec3( floor( at * exp2( - coarse - 1.0 ) ) );
	uvec2 bits = uvec2( hash3( one ), hash3( two + 7919 ) );
	vec4 roll = vec4( bits >> 16u, bits & 65535u ) * ( 1.0 / 65536.0 );
	vec2 far = sqrt( coachSpread * roll.xy / ( 1.0001 - roll.xy ) );
	coachLean = vec4( far.x * cos( roll.z * 6.2832 ), far.x * sin( roll.z * 6.2832 ), far.y * cos( roll.w * 6.2832 ), far.y * sin( roll.w * 6.2832 ) );
	coachFew = uCoachFlakes * vec2( 1.0 - share, share * 0.5 ) * exp2( - coarse );
}
#endif
`;

const LAYERS = /* glsl */ `
#ifdef COACH_MIXED
	material.clearcoat *= vFinish.z;
#endif
#ifdef COACH_GLASS
	material.specularColor *= vec3( 1.12, 0.94, 1.22 );
	material.specularColorBlended = material.specularColor;
#elif defined( USE_CLEARCOAT )
	// Lacquer and the binder below it bend light alike: nothing is mirrored between them but by metal
	material.specularColor *= 1.0 - 0.92 * material.clearcoat;
	material.specularF90 = mix( 1.0, max( max( material.diffuseColor.r, material.diffuseColor.g ), material.diffuseColor.b ) * material.metalness, material.clearcoat );
#endif
// What is as rough as rubber or felt loses the light it would mirror at a glance in its own grain
float coachGrain = ( 1.0 - material.metalness ) * smoothstep( 0.45, 0.85, material.roughness );
#ifdef USE_CLEARCOAT
	coachGrain *= 1.0 - material.clearcoat;
#endif
material.specularColor *= 1.0 - 0.6 * coachGrain;
material.specularColorBlended = mix( material.specularColor, material.diffuseColor, material.metalness );
material.specularF90 *= 1.0 - 0.65 * coachGrain;
#if defined( COACH_WEAVE ) || defined( COACH_TURNED )
	#ifdef COACH_TURNED
		// Grooves run around the axle
		vec3 coachRound = normalMatrix * vec3( 0.0, - vCoachAt.z, vCoachAt.y );
		float coachFlat = smoothstep( 0.6, 0.9, abs( dot( nonPerturbedNormal, normalize( normalMatrix * vec3( 1.0, 0.0, 0.0 ) ) ) ) );
		material.anisotropyB = normalize( coachRound - normal * dot( coachRound, normal ) + 1e-6 );
		material.anisotropyT = cross( material.anisotropyB, normal );
		material.anisotropy = 0.75 * coachFlat;
	#else
		material.anisotropyT = coachWarp > 0.5 ? coachT : coachB;
		material.anisotropyB = coachWarp > 0.5 ? coachB : coachT;
		material.anisotropy = 0.7 * abs( 2.0 * coachWarp - 1.0 );
	#endif
	// Light is spread across the fibres or grooves, not along them
	material.alphaT = mix( pow2( material.roughness ), 1.0, ${(0.7 ** 2).toFixed(2)} );
#endif
`;

const SHADE = /* glsl */ `
#ifndef COACH_WHEEL
{
	// What is mirrored from the road under the car is in its shade, however bright the road beside it
	vec3 coachRay = reflect( - geometryViewDir, geometryNormal ) * normalMatrix;
	if ( coachRay.y < - 0.01 ) {
		vec2 under = abs( vCoachAt.xz - coachRay.xz * max( vCoachAt.y, 0.0 ) / coachRay.y );
		float dark = 1.0 - 0.93 * smoothstep( 1.1, 0.75, under.x ) * smoothstep( 2.4, 1.85, under.y );
		reflectedLight.indirectSpecular *= dark;
		#ifdef USE_CLEARCOAT
			clearcoatSpecularIndirect *= dark;
		#endif
	}
}
#endif
if ( vCoachShade > 0.004 ) {
	float coachOpen = 1.0 - vCoachShade;
	reflectedLight.indirectDiffuse *= computeMultiBounceOcclusion( coachOpen, material.diffuseContribution );
	reflectedLight.indirectSpecular *= computeMultiBounceOcclusion( computeSpecularOcclusion( saturate( dot( geometryNormal, geometryViewDir ) ), coachOpen, material.roughness ), material.specularColorBlended );
	#ifdef USE_CLEARCOAT
		clearcoatSpecularIndirect *= computeSpecularOcclusion( saturate( dot( geometryClearcoatNormal, geometryViewDir ) ), coachOpen, material.clearcoatRoughness );
	#endif
}
`;

/** The lacquer is never quite level: fine dimples from the spray gun, and long gentle waves of the panel below */
const PEEL = /* glsl */ `
#ifdef COACH_PEEL
{
	vec2 dimples = noiseSlope( texture2D( uNoise, coachUv * 0.93 ) ) * 0.0042 + noiseSlope( texture2D( uNoise, coachUv.yx * 0.145 + 0.37 ) ) * 0.004;
	clearcoatNormal = normalize( clearcoatNormal - ( coachT * dimples.x + coachB * dimples.y ) * COACH_PEEL );
}
#endif
`;

const TYRE = /* glsl */ `
#ifdef COACH_TYRE
{
	float tyreOut = length( vCoachAt.yz ) / COACH_TYRE;
	vec4 tyreWear = texture2D( uNoise, vec2( vCoachAt.y, vCoachAt.z ) * 1.9 + vCoachAt.x * vec2( 2.3, 1.7 ) );
	// Dust stays on the wall of the tyre; the road wipes the tread
	float tyreDust = ( 0.06 + 0.07 * smoothstep( 0.1, 0.9, tyreWear.r ) + 0.05 * ( tyreWear.g - 0.5 ) ) * smoothstep( 0.6, 0.86, tyreOut ) * ( 1.0 - 0.75 * smoothstep( 0.955, 0.985, tyreOut ) );
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.082, 0.075, 0.066 ), tyreDust * ( 1.0 - uCoachWet ) );
	diffuseColor.rgb *= 1.0 - 0.4 * uCoachWet;
	roughnessFactor = mix( roughnessFactor, 0.2 + 0.3 * tyreWear.g, uCoachWet * 0.85 );
}
#endif
`;

const swap = (text: string, from: string, to: string) => {
  if (!text.includes(from)) throw new Error(`three.js changed its lights: ${from}`);
  return text.replace(from, to);
};

/** Dress a material of the car. Call it last: it takes the street with it. */
export function coachwork<T extends THREE.MeshStandardMaterial>(mat: T, { paint, weave, turned, glass, tyre, wheel = !!(tyre || turned), mixed, arch, mirrors = true, plain = chosenQuality() === 'low' || isHandheld() }: Finish = {}): T {
  if (mirrors) mirrorStreet(mat);
  // It has more to it than a colour: never merge it with what has not
  if (paint) mat.userData.lacquer = true;
  const flakes = paint && !plain && (paint.flakes ?? 0) > 0;
  const peel = paint && !plain ? (paint.peel ?? 1) : 0;
  if ((weave || turned) && (mat as unknown as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) (mat as unknown as THREE.MeshPhysicalMaterial).anisotropy = 0.7;
  const rubber = tyre && !plain;
  const defines = [
    rubber && `COACH_TYRE ${tyre.toFixed(3)}`, flakes && 'COACH_FLAKES', peel && `COACH_PEEL ${peel.toFixed(2)}`, weave && `COACH_WEAVE ${(1 / weave).toFixed(1)}`, turned && 'COACH_TURNED', glass && 'COACH_GLASS', mixed && 'COACH_MIXED', wheel && 'COACH_WHEEL', arch && `COACH_ARCH ${arch.toFixed(3)}`,
  ].filter(Boolean).map((d) => `#define ${d}\n`).join('');
  const strength = { value: paint?.flakes ?? 0 };
  return chainOnBeforeCompile(mat, 'coachwork', (shader) => {
    if (flakes) shader.uniforms.uCoachFlakes = strength;
    if (peel || rubber) useNoise(shader);
    if (rubber) shader.uniforms.uCoachWet = CLIMATE.uWet;
    shader.vertexShader = defines + VERTEX_PARS + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
	vCoachAt = position;
	vCoachShade = aShade;
	#ifdef COACH_ARCH
	{
		float archUp = ( mat3( modelMatrix ) * position ).y / COACH_ARCH;
		vCoachShade = 1.0 - ( 1.0 - vCoachShade ) * ( 1.0 - ( 0.9 - 0.5 * abs( normal.x ) ) * smoothstep( - 0.35, 0.75, archUp ) );
	}
	#endif
	#ifdef COACH_MIXED
		vFinish = aFinish;
	#endif`);
    const { ShaderChunk } = THREE;
    let lights = ShaderChunk.lights_physical_pars_fragment;
    if (flakes) {
      // The base coat only: the lacquer, whose lobe comes first in the text, has the same line
      const [lacquer, base] = [lights.slice(0, lights.indexOf('vec3 BRDF_GGX( ')), lights.slice(lights.indexOf('vec3 BRDF_GGX( '))];
      lights = lacquer + swap(base, 'float D = D_GGX( alpha, dotNH );', 'float D = D_GGX( alpha, dotNH ) * coachGlint( halfDir );');
    }
    if (weave) lights = swap(lights, 'float D = D_GGX_Anisotropic( alphaT, alpha, dotNH, dotTH, dotBH );', 'float D = mix( D_GGX_Anisotropic( alphaT, alpha, dotNH, dotBH, dotTH ), D_GGX_Anisotropic( alphaT, alpha, dotNH, dotTH, dotBH ), max( coachWarp, 1.0 - coachWarp ) );');
    const mirrored = 'return envMapColor.rgb * envMapIntensity;';
    let f = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', ShaderChunk.envmap_physical_pars_fragment);
    f = swap(f, mirrored, `return envMapColor.rgb * envMapIntensity * ${FULL.toFixed(1)};`);
    // The street was brightened to make up for some of that
    if (mirrors) f = swap(f, 'vec3( 40.0 ) ) * 1.3', 'vec3( 40.0 ) )');
    shader.fragmentShader = (defines + f)
      .replace('#include <common>', `#include <common>\n${PARS}${peel || rubber ? NOISE_PARS : ''}`)
      // Others look for this line to put their own behind it
      .replace('#include <lights_physical_pars_fragment>', `${lights}\n// #include <lights_physical_pars_fragment>`)
      .replace('#include <clearcoat_normal_fragment_maps>', `#include <clearcoat_normal_fragment_maps>\n${PLACE}${PEEL}${TYRE}`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>\n${LAYERS}${FLAKES}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>\n${SHADE}`);
    if (mixed) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vFinish.x;')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vFinish.y;');
    }
  }, defines);
}

/** Whether a material is nothing but a colour and how it shines */
export function isPlainStuff(material: THREE.Material): material is THREE.MeshStandardMaterial {
  const m = material as THREE.MeshPhysicalMaterial;
  return m.isMeshStandardMaterial && !m.userData.lacquer && !m.transparent && !m.alphaTest && !m.emissive.getHex() && !m.vertexColors && !m.flatShading
    && !m.iridescence && !m.transmission && !m.sheen && !m.anisotropy && !Object.values(m).some((v) => v instanceof THREE.Texture);
}

/** Write what a plain material looks like onto the vertices, so that parts of many materials can be drawn as one */
export function paintOn(geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial) {
  const { count } = geometry.attributes.position;
  const { r, g, b } = material.color;
  const coat = (material as THREE.MeshPhysicalMaterial).clearcoat ?? 0;
  const colour = new Float32Array(count * 3), finish = new Float32Array(count * 3);
  for (let i = 0; i < colour.length; i += 3) {
    colour[i] = r; colour[i + 1] = g; colour[i + 2] = b;
    finish[i] = material.roughness; finish[i + 1] = material.metalness; finish[i + 2] = coat;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colour, 3));
  geometry.setAttribute('aFinish', new THREE.BufferAttribute(finish, 3));
}

/** What parts of many materials are drawn with after `paintOn` */
export const mixedStuff = (wheel?: boolean, arch?: number) => coachwork(new THREE.MeshPhysicalMaterial({
  color: 0xffffff, vertexColors: true, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.05, side: THREE.DoubleSide,
}), { mixed: true, wheel, arch });

/** Bare carbon under lacquer: graphite in resin mirrors a few hundredths of the light, and lets hardly any out again */
export const carbonStuff = (coat = 1, coatRoughness = 0.06, tow = 0.0032, wheel?: boolean) => coachwork(new THREE.MeshPhysicalMaterial({
  color: 0x37393d, metalness: 0.94, roughness: 0.42, clearcoat: coat, clearcoatRoughness: coatRoughness, side: THREE.DoubleSide,
}), { weave: tow, wheel });

/** Bare metals, linear F0 as measured, and how they come out of the workshop */
const METALS = { chrome: [0xc4c9ce, 0.09], aluminium: [0xc9cbcd, 0.34], titanium: [0x9d958c, 0.33], dark: [0x3b3d42, 0.38], steel: [0xb3b0ab, 0.3] } as const;
export const bareMetal = (kind: keyof typeof METALS, side: THREE.Side = THREE.FrontSide) => new THREE.MeshStandardMaterial({ color: METALS[kind][0], metalness: 1, roughness: METALS[kind][1], side });

/** Width of the ribbon that a gap between two panels is drawn on, m */
export const SEAM = 0.044;
/**
 * Gaps between panels: a few millimetres of darkness, and beside it the grime that no sponge gets at. Works out how much
 * of each dot the gap covers, so that it stays a fine even line from afar instead of a row of dots.
 */
export function seamStuff(): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({ color: 0x050403, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  mat.defines = { USE_UV: '' };
  return chainOnBeforeCompile(mat, 'seam', (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', /* glsl */ `
float seamAt = abs( vUv.x ), seamDot = max( fwidth( vUv.x ), 1e-5 ) * 0.6;
float seamGap = max( min( seamAt + seamDot, 0.0021 ) - max( seamAt - seamDot, - 0.0021 ), 0.0 ) / ( 2.0 * seamDot );
float seamGrime = 0.34 * exp( - seamAt * 260.0 ) + 0.10 * exp( - seamAt * 90.0 );
diffuseColor.a = ( 1.0 - ( 1.0 - 0.97 * seamGap ) * ( 1.0 - seamGrime ) ) * smoothstep( ${(SEAM / 2).toFixed(4)}, ${(SEAM / 3).toFixed(4)}, seamAt );
`);
  });
}

/** A number plate shines in the light of the small lamps above it. @param top where on the picture the plate ends */
export function plateLit<T extends THREE.MeshStandardMaterial>(mat: T, top = 1): T {
  return chainOnBeforeCompile(mat, 'plate', (shader) => {
    shader.uniforms.uPlateLamps = CLIMATE.uBeam;
    shader.fragmentShader = `uniform vec3 uPlateLamps;\n${shader.fragmentShader}`.replace('#include <emissivemap_fragment>', /* glsl */ `#include <emissivemap_fragment>
if ( uPlateLamps.y > 0.0 && vMapUv.y < ${top.toFixed(4)} ) {
	vec2 plateOff = vec2( min( abs( vMapUv.x - 0.28 ), abs( vMapUv.x - 0.72 ) ) * 4.5, 1.15 - vMapUv.y / ${top.toFixed(4)} );
	totalEmissiveRadiance += diffuseColor.rgb * vec3( 1.0, 0.96, 0.88 ) * 0.5 / ( 1.0 + 4.0 * dot( plateOff, plateOff ) );
}`);
  }, `${top}`);
}
