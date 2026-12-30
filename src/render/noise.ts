import * as THREE from 'three';
import { hash, seedOf } from '../random';
import { dips } from './puddles';

/** Dots across the picture of noise, and squares of its regular part along each side */
export const NOISE_DOTS = 512;
export const NOISE_CELLS = 128;
/** Slopes from minus to plus this, per square, fill the two channels that hold them */
export const NOISE_STEEP = 1.5;

let field: Float32Array | undefined;
/** Where the ground dips. The car, the puddles and the picture of noise all use the same one. */
export const dipField = () => (field ??= dips(NOISE_DOTS));

/**
 * One picture that stands in for the noise every pixel used to work out for itself, a dozen times over. It repeats
 * without a seam, and its mipmaps fade to the average, so nothing glitters far away.
 * Red: hollows and lumps of many sizes, each height equally common. Green: a bump on every square of a fine grid.
 * Blue and alpha: how steep green is along both sides.
 */
export function noisePixels(lumps: Float32Array = dipField()) {
  const n = NOISE_DOTS, step = n / NOISE_CELLS, seed = seedOf('noise');
  const data = new Uint8Array(n * n * 4);
  const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));
  const corner = Float32Array.from({ length: NOISE_CELLS * NOISE_CELLS }, (_, k) => hash(k % NOISE_CELLS, Math.floor(k / NOISE_CELLS), seed) / 4294967296);
  // Where the dots of one square lie, how the corners mix there, and how fast that changes
  const mix = Array.from({ length: step }, (_, i) => {
    const f = (i + 0.5) / step;
    return [f * f * (3 - 2 * f), 6 * f * (1 - f)];
  });
  for (let j = 0, o = 0; j < n; j++) {
    const row = Math.floor(j / step), below = (row + 1) % NOISE_CELLS;
    const [v, dv] = mix[j % step];
    for (let i = 0; i < n; i++, o += 4) {
      const col = Math.floor(i / step), next = (col + 1) % NOISE_CELLS;
      const [u, du] = mix[i % step];
      const a = corner[row * NOISE_CELLS + col], b = corner[row * NOISE_CELLS + next] - a, c = corner[below * NOISE_CELLS + col] - a;
      const d = corner[below * NOISE_CELLS + next] - a - b - c;
      data[o] = byte(lumps[j * n + i]);
      data[o + 1] = byte(a + b * u + c * v + d * u * v);
      data[o + 2] = byte(0.5 + (du * (b + d * v)) / (2 * NOISE_STEEP));
      data[o + 3] = byte(0.5 + (dv * (c + d * u)) / (2 * NOISE_STEEP));
    }
  }
  return data;
}

/** Shared by everything in the scene, and never thrown away */
export const NOISE = { uNoise: { value: null as THREE.DataTexture | null } };

export function noiseMap() {
  if (NOISE.uNoise.value) return NOISE.uNoise.value;
  const t = new THREE.DataTexture(noisePixels(), NOISE_DOTS, NOISE_DOTS);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return (NOISE.uNoise.value = t);
}

/** Give a shader the picture. Its GLSL needs NOISE_PARS in front. */
export function useNoise(shader: { uniforms: Record<string, THREE.IUniform> }) {
  noiseMap();
  shader.uniforms.uNoise = NOISE.uNoise;
}

/** Can be put in more than once. `uDips` is what puddles and mud call the red channel. */
export const NOISE_PARS = /* glsl */ `
#ifndef NOISE_PARS
#define NOISE_PARS
uniform sampler2D uNoise;
#define uDips uNoise
/** One bump on every square of a grid of ones, 0 to 1 */
float noiseAt( vec2 p ) { return texture2D( uNoise, p * ${(1 / NOISE_CELLS).toFixed(7)} ).g; }
/**
 * A value as it is in the middle of the four pixels that a GPU works on together. Whoever rounds this, and not the value
 * itself, gets the same answer in all four: a texture may then be moved piece by piece without the GPU seeing a jump at
 * the seams and blurring them. The usual way around that, textureGrad, is several times slower.
 */
vec2 amongFour( vec2 v ) {
	vec2 at = mod( floor( gl_FragCoord.xy ), 2.0 );
	// Not all GPUs start their fours at an even pixel: the way the count runs tells
	return v - ( at.x - 0.5 ) * dFdx( at.x ) * dFdx( v ) - ( at.y - 0.5 ) * dFdy( at.y ) * dFdy( v );
}
vec2 noiseSlope( vec4 n ) { return ( n.ba - 0.5 ) * ${(2 * NOISE_STEEP).toFixed(1)}; }
#endif
`;

/**
 * What the blocks that dress up a surface all need: where it is, which way it faces, and its noise at three sizes.
 * Whichever block comes first in the shader works it out, for all of them. Needs `vViewPosition` and `vNormal`.
 *
 * surfAt, surfN: in the world. surfUv: metres along the ground, or along a wall and up it. surfT, surfB: those two ways.
 * surfWide: lumps of 25 m and bumps of 1.7 m. surfMid: 3.5 m and 25 cm. surfFine: the grain, only near by.
 * surfRun: long marks down walls, as rain leaves them.
 */
export const SURFACE = /* glsl */ `
#ifndef SURFACE
#define SURFACE
vec3 surfAt = ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz + cameraPosition;
float surfAway = length( vViewPosition );
#ifdef FLAT_SHADED
	vec3 surfN = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
#else
	vec3 surfN = normalize( vNormal );
	#ifdef DOUBLE_SIDED
		surfN *= gl_FrontFacing ? 1.0 : - 1.0;
	#endif
#endif
surfN = ( vec4( surfN, 0.0 ) * viewMatrix ).xyz;
bool surfFlat = abs( surfN.y ) > 0.55;
// Not at 45 degrees sharp, which many a street has: there a wall would flicker between the two
vec3 surfT = ! surfFlat && abs( surfN.x ) > 1.13 * abs( surfN.z ) ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 );
vec3 surfB = surfFlat ? vec3( 0.0, 0.0, 1.0 ) : vec3( 0.0, 1.0, 0.0 );
vec2 surfUv = vec2( dot( surfAt, surfT ), dot( surfAt, surfB ) );
// Turned against each other, so that their grids never line up
const mat2 SURF_TURN_WIDE = mat2( 0.921, 0.390, - 0.390, 0.921 ), SURF_TURN_MID = mat2( 0.799, - 0.602, 0.602, 0.799 );
vec4 surfWide = texture2D( uNoise, SURF_TURN_WIDE * surfUv * 0.0045 + 0.31 );
vec4 surfMid = texture2D( uNoise, SURF_TURN_MID * surfUv * 0.031 ), surfFine = vec4( 0.5 );
float surfRun = 0.5;
#ifdef PHOTO_FINE
	float surfGrain = uPbrDetail.x;
#else
	const float surfGrain = 13.0;
#endif
#if ! defined( PHOTO ) || defined( PHOTO_FINE )
	surfFine = texture2D( uNoise, surfUv * surfGrain * 0.0078125 );
#endif
if ( ! surfFlat ) surfRun = texture2D( uNoise, surfUv * vec2( 0.0172, 0.0028 ) ).g;
#endif
`;

/** Turns a slope along surfT and surfB into a tilt of `normal`. Once per shader, from the same noise. */
export const RELIEF = /* glsl */ `
#ifndef SURFACE_RELIEF
#define SURFACE_RELIEF
if ( surfAway < 60.0 && surfRough > 0.0 ) {
	vec2 surfFineTilt = noiseSlope( surfFine ) * surfRough * ( 1.0 - smoothstep( 20.0, 60.0, surfAway ) );
	// Pits and pebbles stand out of the even grain
	surfFineTilt *= 0.7 + 1.3 * smoothstep( 0.62, 0.9, surfFine.g );
	vec2 surfMidTilt = ( transpose( SURF_TURN_MID ) * noiseSlope( surfMid ) ) * surfRough * 0.55;
	vec3 surfPush = surfT * ( surfFineTilt.x + surfMidTilt.x ) + surfB * ( surfFineTilt.y + surfMidTilt.y );
	surfPush -= surfN * dot( surfPush, surfN );
	normal = normalize( normal - ( viewMatrix * vec4( surfPush, 0.0 ) ).xyz );
}
#endif
`;

/**
 * Small tilts that no longer show as such make a surface look rougher from afar, not smoother: without this, wet
 * setts shine like glass in the distance and glitter close by. After Tokuyoshi and Kaplanyan, "Improved geometric
 * specular antialiasing" (2019), plus `surfLost`: the variance of slopes that the photo's mipmaps have averaged away.
 */
export const SMOOTH_SHINE = /* glsl */ `
{
	vec3 shineX = dFdx( normal ), shineY = dFdy( normal );
	float shineLost = min( 0.3183 * ( dot( shineX, shineX ) + dot( shineY, shineY ) ), 0.18 );
	#ifdef PHOTO
		shineLost += surfLost;
	#endif
	float shineAlpha = material.roughness * material.roughness;
	material.roughness = sqrt( sqrt( min( shineAlpha * shineAlpha + shineLost, 1.0 ) ) );
}
`;
