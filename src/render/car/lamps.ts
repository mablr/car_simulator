import * as THREE from 'three';
import type { Point } from '../surface';
import { chosenQuality, isHandheld } from '../quality';
import { chainOnBeforeCompile } from '../shaders';
import { NORMAL_MATRIX } from './finish';

/**
 * Lamps one can look into. Behind the lens there is no geometry: each dot follows its own line of sight into the housing,
 * to the bowl, the lens of the projector or the tubes, and from there on to the lamp or to the sky. So a bowl is dark
 * from the side and fills with light when it points at whoever looks, as real ones do.
 */
export type LampKind =
  /** A bowl with a ball of glass in it and a ring of daylight around */
  | { kind: 'projector' }
  /** A bowl with a bulb, behind glass with upright flutes */
  | { kind: 'bulb' }
  /** Bright tubes in a dark housing behind smoked red. `lines`: their ends, m from the middle of the car and up from the road; the same on both sides */
  | { kind: 'tubes'; lines: readonly Point[][] }
  /** A bulb behind plastic full of small prisms */
  | { kind: 'prisms' }
  /** Rows of diodes. `pitch`: from one to the next, m */
  | { kind: 'diodes'; pitch: number };

const PARS = /* glsl */ `
/** m, or in radii of the bowl, from the middle of its rim; w: that radius, m, or 1 */
varying vec4 vLamp;
${NORMAL_MATRIX}
#ifdef LAMP_PLAIN
	vec3 lampAll = vec3( 0.18 );
#endif
/** What comes in from the street or the sky along \`way\`, a direction as the eye sees it */
vec3 lampSky( vec3 eye, vec3 way, float rough ) {
	#if defined( LAMP_PLAIN )
		return lampAll;
	#elif defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
		return getIBLRadiance( eye, normalize( eye + way + 1e-4 ), rough );
	#else
		return vec3( 0.18 );
	#endif
}
float lampSegment( vec2 p, vec2 a, vec2 b ) {
	vec2 pa = p - a, ba = b - a;
	return length( pa - ba * clamp( dot( pa, ba ) / dot( ba, ba ), 0.0, 1.0 ) );
}
/** A bowl: y = depth * ( r2 - 1 ), its lamp at the focus. @return where the line of sight meets it, along the line */
float lampBowl( vec3 from, vec3 way, float deep ) {
	float a = deep * dot( way.xy, way.xy ), b = 2.0 * deep * dot( from.xy, way.xy ) - way.z, c = deep * ( dot( from.xy, from.xy ) - 1.0 ) - from.z;
	return - 2.0 * min( c, 0.0 ) / ( b + sqrt( max( b * b - 4.0 * a * min( c, 0.0 ), 0.0 ) ) + 1e-4 );
}
`;

/** Eye and housing in the axes of the car: x across, y up, z out of the lamp */
const LOOK = /* glsl */ `
{
	vec3 lampEye = normalize( vViewPosition );
	mat3 lampAxes = mat3( normalMatrix[ 0 ], normalMatrix[ 1 ], normalMatrix[ 2 ] * LAMP_FACES );
	vec3 way = - normalize( lampEye * lampAxes );
	vec3 facing = normalize( normal * lampAxes );
	vec3 at = vLamp.xyz * vec3( 1.0, 1.0, LAMP_FACES );
	#if defined( LAMP_PLAIN ) && defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
		lampAll = getIBLRadiance( lampEye, normal, 0.45 );
	#endif
	float power = max( emissive.r, max( emissive.g, emissive.b ) );
	vec3 tint = emissive / max( power, 1e-4 );
	vec3 glow = vec3( 0.0 );
`;

const KINDS: Record<LampKind['kind'], string> = {
  projector: /* glsl */ `
	// The rim lies a finger's width behind the lens, all along it
	at += way * ( 0.02 / vLamp.w ) / max( dot( - way, facing ), 0.25 );
	float r = length( at.xy ), edge = fwidth( r ) + 0.004;
	float inside = 1.0 - smoothstep( 0.99 - edge, 0.99 + edge, r );
	// Glossy black around it
	glow += lampSky( lampEye, lampAxes * reflect( way, vec3( 0.0, 0.0, 1.0 ) ), 0.25 ) * 0.045;
	float ring = smoothstep( 0.80 - edge, 0.80 + edge, r ) * ( 1.0 - smoothstep( 0.93 - edge, 0.93 + edge, r ) );
	ring *= smoothstep( 0.05, 0.05 + edge * 2.0, abs( at.x ) );
	float bezel = smoothstep( 0.74 - edge, 0.74 + edge, r ) * inside;
	vec3 inner = at;
	inner.z = min( inner.z, 0.0 );
	float t = lampBowl( inner / vec3( 0.76, 0.76, 1.0 ), way / vec3( 0.76, 0.76, 1.0 ), 0.9 );
	vec3 hit = inner + way * t;
	vec3 n = normalize( vec3( - 2.0 * 0.9 * hit.xy / 0.5776, 1.0 ) );
	// Steps pressed into the bowl
	n = normalize( n + vec3( hit.xy, 0.0 ) * 0.5 * sin( length( hit.xy ) * 42.0 ) * ( 1.0 - smoothstep( 0.02, 0.1, edge ) ) );
	vec3 off = reflect( way, n );
	vec3 cup = lampSky( lampEye, lampAxes * vec3( off.xy, abs( off.z ) ), 0.12 ) * diffuse * 0.62 * smoothstep( - 0.95, 0.0, hit.z );
	// Ball of glass: what is before the lamp, upside down, and its diode when it points here
	const vec3 middle = vec3( 0.0, 0.0, - 0.42 );
	vec3 to = inner - middle;
	float b = dot( to, way ), h = b * b - dot( to, to ) + 0.23;
	if ( h > 0.0 && b < 0.0 ) {
		float seen = smoothstep( 0.0, 0.05, h );
		vec3 ball = normalize( to - way * ( b + sqrt( h ) ) );
		vec3 through = refract( way, ball, 0.66 );
		float coat = 0.04 + 0.96 * pow( 1.0 - saturate( dot( - way, ball ) ), 5.0 );
		vec3 lens = lampSky( lampEye, lampAxes * normalize( vec3( - through.xy * 1.6, 0.6 ) ), 0.06 ) * vec3( 0.10, 0.12, 0.15 );
		lens += lampSky( lampEye, lampAxes * reflect( way, ball ), 0.03 ) * coat;
		// It throws its light forward and a little down
		float aim = dot( normalize( through + vec3( 0.0, 0.03, 0.0 ) ), vec3( 0.0, 0.0, - 1.0 ) );
		lens += tint * max( power - 0.8, 0.0 ) * ( 0.35 + 22.0 * smoothstep( 0.93, 1.0, aim ) );
		cup = mix( cup, lens, seen );
	}
	cup += tint * max( power - 0.8, 0.0 ) * 0.12;
	glow = mix( glow, cup, inside );
	glow = mix( glow, lampSky( lampEye, lampAxes * reflect( way, normalize( vec3( at.xy * 0.8, 1.0 ) ) ), 0.1 ) * diffuse * 0.55, bezel );
	glow = mix( glow, vec3( 0.22 ) * lampSky( lampEye, normal, 0.8 ) + tint * power * 2.6, ring * inside );
`,
  bulb: /* glsl */ `
	// Upright flutes in the glass spread the light sideways; from afar only that remains of them
	float flutes = at.x * vLamp.w * 145.0, blur = fwidth( flutes );
	float clear = 1.0 - smoothstep( 0.35, 1.0, blur );
	float wave = sin( flutes * 6.2832 ) * clear;
	vec3 bent = normalize( way + vec3( wave * 0.17, 0.0, 0.0 ) );
	normal = normalize( normal + lampAxes[ 0 ] * wave * 0.11 );
	vec3 start = vec3( at.xy, min( at.z, 0.0 ) );
	float t = lampBowl( start, bent, 0.62 );
	vec3 hit = start + bent * t;
	vec3 n = normalize( vec3( - 1.24 * hit.xy, 1.0 ) );
	vec3 off = reflect( bent, n );
	const vec3 bulbAt = vec3( 0.0, 0.0, - 0.62 + 0.403 );
	vec3 bowl = lampSky( lampEye, lampAxes * vec3( off.xy, abs( off.z ) ), 0.2 ) * diffuse * 0.78;
	float near = length( cross( bulbAt - hit, off ) ), wide = mix( 0.16, 0.10, clear );
	float straight = length( cross( bulbAt - start, bent ) );
	bowl *= 1.0 - 0.5 * smoothstep( 0.2, 0.08, near );
	// The glass of the bulb, and the cap over it
	bowl = mix( bowl, lampSky( lampEye, lampAxes * vec3( bent.xy * 0.4, 1.0 ), 0.3 ) * 0.5, 0.7 * smoothstep( 0.13, 0.1, straight ) );
	bowl += tint * power * ( 0.10 + 5.5 * exp( - near * near / ( wide * wide ) ) + 3.0 * exp( - straight * straight / 0.012 ) );
	glow = bowl * 0.86;
`,
  tubes: /* glsl */ `
	float glass = 1.0 / max( dot( - way, facing ), 0.3 );
	vec3 deep = at + way * 0.014 * glass, wall = at + way * 0.032 * glass;
	deep.x = abs( deep.x );
	float d = LAMP_LINES;
	float edge = fwidth( d ) * 0.7 + 0.0006;
	float tube = 1.0 - smoothstep( 0.0062 - edge, 0.0062 + edge, d );
	// Small mirrors in the back wall throw light back to where it comes from
	vec2 prism = wall.xy / 0.0052;
	float fine = 1.0 - smoothstep( 0.3, 0.9, fwidth( prism.x ) + fwidth( prism.y ) );
	vec2 tilt = ( fract( prism + vec2( 0.0, floor( prism.x ) * 0.5 ) ) - 0.5 ) * 1.5 * fine;
	vec3 back = lampSky( lampEye, lampAxes * normalize( vec3( tilt - way.xy * 0.4, 1.0 ) ), 0.35 ) * 0.42;
	back += tint * power * ( 0.55 * exp( - d / 0.012 ) + 0.03 );
	vec3 core = 0.5 * lampSky( lampEye, normal, 0.7 ) + tint * power * ( 2.2 + 1.6 * smoothstep( 0.0045, 0.0, d ) );
	// Smoked red: what comes from the sky passes twice
	glow = mix( back, core, tube ) * exp( - vec3( 0.12, 3.4, 3.7 ) * glass );
	glow += tint * power * vec3( 0.10, 0.012, 0.0 ) * tube;
`,
  prisms: /* glsl */ `
	float glass = 1.0 / max( dot( - way, facing ), 0.3 );
	vec3 wall = at + way * 0.006 * glass;
	vec2 prism = wall.xy / vec2( 0.0075, 0.0045 );
	float fine = 1.0 - smoothstep( 0.35, 1.0, fwidth( prism.x ) + fwidth( prism.y ) );
	vec2 tilt = ( fract( prism ) - 0.5 ) * fine;
	normal = normalize( normal + lampAxes[ 1 ] * sin( at.y * 698.0 ) * 0.10 * fine );
	// Some face forward, some back, some to the side
	vec3 bowlWay = normalize( vec3( tilt * 1.5 - wall.xy / ( vLamp.w * 2.2 ), way.z > 0.0 ? - 1.0 : 1.0 ) );
	vec3 back = lampSky( lampEye, lampAxes * bowlWay, 0.4 ) * 0.6;
	// Each prism shows its own small picture of the bulb
	vec2 bulb = wall.xy / vLamp.w + way.xy * 0.35;
	float spread = exp( - dot( bulb, bulb ) * 1.1 );
	back += tint * power * ( 0.30 + 1.5 * spread ) * ( 1.0 + 0.7 * fine * ( 1.0 - 4.0 * dot( tilt, tilt ) - 0.33 ) );
	glow = back * pow( max( diffuse, vec3( 0.004 ) ), vec3( 0.75 + 0.25 * glass ) );
	glow += tint * power * 0.12;
`,
  diodes: /* glsl */ `
	float glass = 1.0 / max( dot( - way, facing ), 0.3 );
	vec3 deep = at + way * 0.005 * glass;
	// Seen from the side the rows run along the car
	vec2 cell = ( abs( facing.x ) > 0.7 ? deep.zy : deep.xy ) / LAMP_PITCH;
	vec2 in1 = fract( cell ) - 0.5;
	float blur = fwidth( cell.x ) + fwidth( cell.y ), fine = 1.0 - smoothstep( 0.4, 1.3, blur );
	float d = length( in1 );
	float chip = smoothstep( 0.24 + blur * 0.5, 0.18, d ), dome = smoothstep( 0.46 + blur * 0.5, 0.40, d );
	vec3 dark = lampSky( lampEye, lampAxes * normalize( vec3( in1 * 2.4 * fine - way.xy * 0.3, 1.0 ) ), 0.25 ) * mix( 0.05, 0.38, dome );
	float light = mix( 0.55, 5.0 * chip + 0.65 * dome + 0.12, fine );
	glow = dark * vec3( 0.75, 0.03, 0.025 ) + tint * power * light;
	glow += vec3( 0.10, 0.03, 0.0 ) * power * chip * fine;
`,
};

/** Turn a material whose `emissive` is the lamp's light into a lens with a housing behind it. Needs `aLamp`, see `lampFrame`. */
export function lampOptics<T extends THREE.MeshPhysicalMaterial>(mat: T, look: LampKind, faces: 1 | -1, plain = chosenQuality() === 'low' || isHandheld()): T {
  mat.metalness = 0;
  const line = (list: readonly Point[][]) => list.flatMap((pts) => pts.slice(1).map((b, i) => `lampSegment( deep.xy, vec2( ${pts[i].map((v) => v.toFixed(4)).join(', ')} ), vec2( ${b.map((v) => v.toFixed(4)).join(', ')} ) )`));
  const defines = `#define LAMP_FACES ${faces.toFixed(1)}\n`
    + (plain ? '#define LAMP_PLAIN\n' : '')
    + (look.kind === 'tubes' ? `#define LAMP_LINES ${line(look.lines).reduce((a, b) => `min( ${a}, ${b} )`)}\n` : '')
    + (look.kind === 'diodes' ? `#define LAMP_PITCH ${look.pitch.toFixed(4)}\n` : '');
  return chainOnBeforeCompile(mat, `lamp-${look.kind}`, (shader) => {
    shader.vertexShader = `attribute vec4 aLamp;\nvarying vec4 vLamp;\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\n	vLamp = aLamp;');
    shader.fragmentShader = defines + shader.fragmentShader
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${PARS}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${LOOK}${KINDS[look.kind]}
	totalEmissiveRadiance = glow;
	// All that is left for the lens itself is what it mirrors
	diffuseColor.rgb = vec3( 0.0 );
}`);
  }, defines);
}

/**
 * Tell each point of a lens where it is in its lamp.
 * @param middle of the rim of its bowl, in the axes of the geometry. @param radius of the bowl, m. @param unit 1 to keep metres
 */
export function lampFrame<T extends THREE.BufferGeometry>(geometry: T, [x, y, z]: readonly [number, number, number], radius: number, unit = radius): T {
  const { position } = geometry.attributes;
  const at = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) at.set([(position.getX(i) - x) / unit, (position.getY(i) - y) / unit, (position.getZ(i) - z) / unit, radius], i * 4);
  geometry.setAttribute('aLamp', new THREE.BufferAttribute(at, 4));
  return geometry;
}
