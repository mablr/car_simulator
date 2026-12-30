import * as THREE from 'three';
import { hash, HASH_GLSL } from '../random';

/**
 * No two trees of a species are alike: from where one stands follows which way it leans, how lopsided its crown is,
 * and which limbs it has lost. One geometry then does for a whole forest. The graphics card works this out for every
 * corner; `formOf` does the same for what the car runs into, and must be kept in step.
 */
export interface Form {
  /** Eight numbers from 0 to 1 */
  readonly f: readonly number[];
  /** One bit for each limb that is gone */
  readonly gone: number;
}

/** How much a species gives way to this, as a whole number added to the first number of `aSway` */
export const SHAPELY = 0, STIFF = 1, FIXED = 2;

const cell = (v: number) => Math.floor(Math.fround(v) * 4);

export function formOf(x: number, z: number, stiffness = SHAPELY): Form {
  const [i, j] = [cell(x), cell(z)];
  const [a, b, c, d] = [51, 52, 53, 54].map((k) => hash(i, j, k));
  const f = [a, b].flatMap((h) => [0, 8, 16, 24].map((s) => ((h >>> s) & 255) / 255));
  // A third of them are whole, most have lost a limb or two, a few are ragged. The top always stays.
  const luck = c >>> 24;
  const gone = stiffness === STIFF || luck < 90 ? 0 : c & (c >>> 12) & (luck > 236 ? 0xfff : d) & 0xfff;
  return { f, gone };
}

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Moves a spot on the plain tree to where it is on this one. @param limb whether it is on a limb, not on the stem */
export function bend(p: THREE.Vector3, { f }: Form, limb: boolean, stiffness = SHAPELY) {
  const r = Math.hypot(p.x, p.z), much = stiffness === SHAPELY ? 1 : stiffness === STIFF ? 0.55 : 0;
  const w = limb ? smooth(0.3, 1.7, r) * much : 0;
  const [dx, dz] = [p.x / Math.max(r, 1e-4), p.z / Math.max(r, 1e-4)];
  const h = Math.max(p.y, 0), TAU = 6.2831853;
  const to = (a: number) => dx * Math.cos(a * TAU) + dz * Math.sin(a * TAU);
  const s2 = 2 * to(f[1]) ** 2 - 1;
  const k = 1 + w * (0.2 * to(f[0]) + 0.17 * s2 * Math.sin(h * 0.42 + f[2] * TAU) + 0.15 * Math.sin(h * 0.85 + f[3] * TAU));
  const lean = 0.0036 * f[4] * h * h * [1, 0.4, 2.2][stiffness], swing = 0.24 * f[5] * Math.sin(h * 0.36) * much;
  p.set(
    p.x * k + Math.cos(f[6] * TAU) * lean + Math.cos(f[7] * TAU) * swing,
    p.y + w * r * (0.2 * to(f[7]) + 0.26 * (f[5] - 0.5)),
    p.z * k + Math.sin(f[6] * TAU) * lean + Math.sin(f[7] * TAU) * swing,
  );
  return p;
}

/** Needs `aSway`. `home` is where the tree was planted. */
export const FORM_GLSL = /* glsl */ `
${HASH_GLSL}
/** Whether a limb is gone from the tree that stands here */
bool limbGone( vec2 home, vec4 sway ) {
	// The boughs of a conifer stand in tiers: without some of them it would be open from top to bottom
	if ( sway.w > 11.5 || ( sway.x >= 1.0 && sway.x < 2.0 ) ) return false;
	ivec2 k = ivec2( floor( home * 4.0 ) );
	highp uint c = hash3( ivec3( k, 53 ) );
	highp uint fate = c >> 24u;
	if ( fate < 90u ) return false;
	highp uint gone = c & ( c >> 12u ) & ( fate > 236u ? 0xfffu : hash3( ivec3( k, 54 ) ) );
	return ( ( gone >> uint( sway.w + 0.5 ) ) & 1u ) != 0u;
}
/** Every tree its own lean and crown */
vec3 bent( vec3 p, vec2 home, vec4 sway ) {
	ivec2 k = ivec2( floor( home * 4.0 ) );
	highp uint a = hash3( ivec3( k, 51 ) ), b = hash3( ivec3( k, 52 ) );
	vec4 f = vec4( uvec4( a, a >> 8u, a >> 16u, a >> 24u ) & 255u ) / 255.0;
	vec4 g = vec4( uvec4( b, b >> 8u, b >> 16u, b >> 24u ) & 255u ) / 255.0;
	float much = sway.x < 1.0 ? 1.0 : sway.x < 2.0 ? 0.55 : 0.0;
	float r = length( p.xz ), h = max( p.y, 0.0 );
	float w = sway.w > 14.5 ? 0.0 : smoothstep( 0.3, 1.7, r ) * much;
	vec2 way = p.xz / max( r, 1e-4 );
	vec4 turn = vec4( f.xy, g.zw ) * 6.2831853;
	vec4 c = cos( turn ), s = sin( turn );
	float s2 = dot( way, vec2( c.y, s.y ) );
	float wide = 1.0 + w * ( 0.2 * dot( way, vec2( c.x, s.x ) ) + 0.17 * ( 2.0 * s2 * s2 - 1.0 ) * sin( h * 0.42 + f.z * 6.2831853 ) + 0.15 * sin( h * 0.85 + f.w * 6.2831853 ) );
	float lean = 0.0036 * g.x * h * h * ( much > 0.9 ? 1.0 : much > 0.0 ? 0.4 : 2.2 ), swing = 0.24 * g.y * sin( h * 0.36 ) * much;
	return vec3( 0.0, p.y + w * r * ( 0.2 * dot( way, vec2( c.w, s.w ) ) + 0.26 * ( g.y - 0.5 ) ), 0.0 )
		+ ( vec2( p.xz * wide ) + vec2( c.z, s.z ) * lean + vec2( c.w, s.w ) * swing ).xxy * vec3( 1.0, 0.0, 1.0 );
}
`;
