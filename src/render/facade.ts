import * as THREE from 'three';
import { AWAKE } from './awake';
import { CLIMATE } from './climate';
import { pick } from './pick';

/**
 * What makes a drawn front stand up to a close look, without a single triangle: openings with depth that shade
 * themselves, railings, dirt where rain leaves it, furnished rooms, and panes that each hang a little crooked.
 * render/photo.ts puts these pieces in place.
 */

/** What a front is told of itself: one bay of it, m, measured from the middle of the bay and from its floor */
export interface Front {
  /** The opening: half its width, its sill and its head */
  hole: [half: number, sill: number, head: number];
  /** An iron railing before it: half its width, its foot and its top */
  rail?: [half: number, foot: number, top: number];
  /** With rings between the bars */
  rings?: boolean;
  /** Water runs down below the sills. Not where doors and garages take the place of windows */
  drips?: boolean;
  /** Render comes off in places, 0 to 1 */
  flakes?: number;
  /** Shops in place of homes: after how many bays each of the four in the picture ends */
  shops?: [number, number, number, number];
}

/** The wall itself, as Painter draws relief: what is lighter stands out, what is darker lies back */
export const WALL_HIGH = 0.7;
/** From the drawn relief to metres behind the wall: panes 20 cm, frames 10, and joints next to nothing */
const DEPTH = 0.8;
export const wallDepth = (relief: number) => (WALL_HIGH - relief) * Math.abs(WALL_HIGH - relief) * DEPTH;
const PROUD = -wallDepth(1), BACK = wallDepth(0.2);

/** How far neighbours may slide apart, as the square of a share of a dot, before a plain look at a picture would be blurred by it */
const SLID_APART = 0.06;

export function frontUniforms({ hole, rail, rings, drips, flakes, shops }: Front) {
  return {
    uFront: { value: new THREE.Vector4(...hole, drips ? 1 : 0) },
    uFrontRail: { value: new THREE.Vector4(...(rail ?? [0, 0, 0]), rings ? 1 : 0) },
    uFrontWear: { value: new THREE.Vector2(flakes ?? 0, shops ? 1 : 0) },
    uFrontShops: { value: new THREE.Vector4(...(shops ?? [1, 1, 1, 1])) },
    uAwake: AWAKE,
    uRoomClock: CLIMATE.uClock,
  };
}

export const FRONT_PARS = /* glsl */ `
uniform vec4 uFront, uFrontRail, uFrontShops;
uniform vec2 uFrontWear, uAwake;
uniform float uRoomClock;
/** Which way the pane faces */
vec3 wallPane = vec3( 0.0 );
/** Metres behind the wall, from the drawn relief (see Painter) */
float wallDepth( float relief ) { float low = ${WALL_HIGH.toFixed(1)} - relief; return low * abs( low ) * ${DEPTH.toFixed(1)}; }
/** The home or the shop behind a spot of the wall: its first bay, its storey, and how many bays it takes */
vec3 wallHome( vec2 at ) {
	vec3 home = vec3( floor( at / uPhotoBay ), 1.0 );
	if ( uFrontWear.y > 0.5 ) {
		vec4 ends = uFrontShops;
		float k = mod( home.x, ends.w );
		vec2 mine = k < ends.x ? vec2( 0.0, ends.x ) : k < ends.y ? ends.xy : k < ends.z ? ends.yz : ends.zw;
		home.xz = vec2( home.x - k + mine.x, mine.y - mine.x );
	}
	return home;
}
/** How much of a dot something thin covers: \`off\` from its middle, \`wide\` across, a dot being \`dot1\` across. Thinner than a dot it fades and never flickers. */
float wallThin( float off, float wide, float dot1 ) { return min( 1.0, wide / dot1 ) * clamp( 0.5 + ( 0.5 * max( wide, dot1 ) - off ) / dot1, 0.0, 1.0 ); }
/** The same for bars that stand \`apart\` */
float wallBars( float at, float apart, float wide, float dot1 ) {
	return mix( wallThin( abs( fract( at / apart ) - 0.5 ) * apart, wide, dot1 ), wide / apart, smoothstep( 0.45, 1.0, dot1 / apart ) );
}
`;

/**
 * Before anything drawn is looked up: where the line of sight ends up in the relief, and whether the sun gets there.
 * The wall itself stays exactly where its triangles are, so corners, kerbs and neighbours meet as before; openings lie
 * back from it, and what stands out does so only within the triangles, which leaves outlines alone.
 */
export const FRONT_DEEP = /* glsl */ `
vec2 wallUv = vMapUv, wallAt = vMapUv * uPhotoTile;
vec2 wallDx = dFdx( vMapUv ), wallDy = dFdy( vMapUv );
/** Width and height of a dot of the picture on the wall, m */
vec2 wallDot = ( abs( wallDx ) + abs( wallDy ) ) * uPhotoTile;
/** How far back from the wall the spot seen lies, m, and how much of the sun gets there */
float wallBack = 0.0, wallSun = 1.0;
vec3 wallToSun = vec3( 0.0 );
#ifdef PHOTO_DEEP
// Changes across the screen are only known for certain where every dot asks for them
vec3 wallQ0 = dFdx( - vViewPosition ), wallQ1 = dFdy( - vViewPosition );
if ( surfAway < 120.0 ) {
	vec3 wallN = normalize( vNormal ), wallLook = normalize( - vViewPosition );
	vec3 across0 = cross( wallQ1, wallN ), across1 = cross( wallN, wallQ0 );
	vec3 wallT = normalize( across0 * wallDx.x + across1 * wallDy.x ), wallB = normalize( across0 * wallDx.y + across1 * wallDy.y );
	// Along the wall a metre deeper in. Grazed by the eye it would run on for ever: held back where nothing could be made out anyway
	vec2 slide = vec2( dot( wallLook, wallT ), dot( wallLook, wallB ) ) / max( - dot( wallLook, wallN ), 0.28 );
	vec2 dots = vec2( textureSize( normalMap, 0 ) );
	// Between the sharpest that could be and the one that never flickers
	float blur = 0.25 * log2( max( dot( wallDx * dots, wallDx * dots ), 1.0 ) * max( dot( wallDy * dots, wallDy * dots ), 1.0 ) ) + 0.35;
	float run = length( slide ) * ${(PROUD + BACK).toFixed(3)} / max( min( wallDot.x, wallDot.y ), 1e-4 );
	float deep = ( 1.0 - smoothstep( 45.0, 75.0, surfAway ) ) * ( 1.0 - smoothstep( 0.05, 0.12, wallDot.x ) );
	// Bare wall between the openings has nothing to look for
	vec2 inBay = ( fract( wallAt / uPhotoBay ) - vec2( 0.5, 0.0 ) ) * uPhotoBay;
	vec2 reach = abs( slide ) * ${BACK.toFixed(2)} + 0.12;
	bool near = uFront.x + 0.5 > uPhotoBay.x * 0.5 || ( abs( inBay.x ) < uFront.x + 0.55 && inBay.y > uFront.y - 0.2 - reach.y && inBay.y < uFront.z + 0.3 + reach.y );
	if ( near ) {
		if ( deep * run > 1.2 ) {
			slide *= deep / uPhotoTile;
			int steps = int( clamp( run * 0.45, 4.0, 12.0 ) );
			float stride = ${(PROUD + BACK).toFixed(3)} / float( steps ), at = ${(-PROUD).toFixed(3)}, before = 0.0;
			// Bars thinner than a stride would be stepped over here and hit there: they are blurred to its width
			float soft = max( blur, log2( max( length( slide * dots ) * stride * 0.8, 1.0 ) ) );
			for ( int i = 0; i <= steps; i ++ ) {
				float gap = at - wallDepth( textureLod( normalMap, vMapUv + slide * at, soft ).b );
				if ( gap >= 0.0 ) {
					if ( i > 0 ) at -= stride * gap / max( gap - before, 1e-4 );
					break;
				}
				before = gap;
				at += stride;
			}
			wallBack = min( at, ${BACK.toFixed(3)} );
			wallUv += slide * wallBack;
			wallAt = wallUv * uPhotoTile;
		} else wallBack = wallDepth( textureLod( normalMap, vMapUv, blur ).b );
		#if NUM_DIR_LIGHTS > 0
			vec3 sun = directionalLights[ 0 ].direction;
			wallToSun = vec3( dot( sun, wallT ), dot( sun, wallB ), dot( sun, wallN ) );
			if ( wallToSun.z > 0.01 ) {
				vec2 up = wallToSun.xy / max( wallToSun.z, 0.2 ) / uPhotoTile;
				int looks = surfAway < 60.0 ? 5 : 2;
				float climb = ( wallBack + ${PROUD.toFixed(3)} ) / float( looks );
				float soft = max( blur, log2( max( length( up * dots ) * climb * 0.8, 1.0 ) ) );
				for ( int i = 1; i <= looks; i ++ ) {
					float high = climb * ( float( i ) - 0.4 );
					wallSun = min( wallSun, 1.0 - smoothstep( 0.008, 0.035, wallBack - high - wallDepth( textureLod( normalMap, wallUv + up * high, soft ).b ) ) );
				}
			}
		#endif
		// By where nothing is looked up any more, nothing may be left that could vanish at once
		float lost = smoothstep( 90.0, 120.0, surfAway );
		wallBack *= 1.0 - lost;
		wallSun = mix( wallSun, 1.0, lost );
	}
}
	// Next to an edge the place looked up jumps: how fine a copy to take is known from the wall there, and not from the
	// neighbours. textureGrad, which can be told, is several times slower, so only fours of pixels that differ pay for it.
	vec2 wallSlidX = dFdx( wallUv - vMapUv ), wallSlidY = dFdy( wallUv - vMapUv );
	float wallJump = step( ${SLID_APART.toFixed(2)} * ( dot( wallDx, wallDx ) + dot( wallDy, wallDy ) ), dot( wallSlidX, wallSlidX ) + dot( wallSlidY, wallSlidY ) - 1e-20 );
	// All four, or none of them
	wallJump += abs( dFdx( wallJump ) ) + abs( dFdy( wallJump ) );
	vec4 wallLookRough = texture2D( roughnessMap, wallUv ), wallLookColour = texture2D( map, wallUv ), wallLookTilt = texture2D( normalMap, wallUv );
	if ( wallJump > 0.0 ) {
		wallLookRough = textureGrad( roughnessMap, wallUv, wallDx, wallDy );
		wallLookColour = textureGrad( map, wallUv, wallDx, wallDy );
		wallLookTilt = textureGrad( normalMap, wallUv, wallDx, wallDy );
	}
	#define wallRough wallLookRough
	#define wallColour wallLookColour
	#define wallTilt wallLookTilt
#else
	#define wallRough texture2D( roughnessMap, vMapUv )
	#define wallColour texture2D( map, vMapUv )
	#define wallTilt texture2D( normalMap, vMapUv )
#endif
`;

/** Iron before the windows, right in the plane of the wall. After the drawn roughness is known, which tells panes apart. */
export const FRONT_RAIL = /* glsl */ `
float wallIron = 0.0;
if ( uFrontRail.x > 0.0 && surfAway < 260.0 ) {
	vec2 at = ( fract( photoAt / uPhotoBay ) - vec2( 0.5, 0.0 ) ) * uPhotoBay;
	at.y -= uFrontRail.y;
	float tall = uFrontRail.z - uFrontRail.y;
	vec2 fine = max( wallDot, vec2( 1e-4 ) );
	float inside = clamp( 0.5 + ( uFrontRail.x - abs( at.x ) ) / fine.x, 0.0, 1.0 ) * clamp( 0.5 + min( at.y, tall - at.y ) / fine.y, 0.0, 1.0 );
	if ( inside > 0.0 ) {
		wallIron = wallBars( at.x, 0.112, 0.018, fine.x );
		wallIron = max( wallIron, max( wallThin( abs( at.y - tall + 0.025 ), 0.05, fine.y ), wallThin( abs( at.y - 0.05 ), 0.03, fine.y ) ) );
		if ( uFrontRail.w > 0.0 ) {
			wallIron = max( wallIron, wallThin( abs( at.y - tall + 0.16 ), 0.022, fine.y ) );
			float ring = length( vec2( ( fract( at.x / 0.224 ) - 0.5 ) * 0.224, at.y - tall * 0.42 ) );
			wallIron = max( wallIron, wallThin( abs( ring - 0.085 ), 0.018, max( fine.x, fine.y ) ) * ( 1.0 - smoothstep( 0.03, 0.1, fine.x ) ) );
		}
		wallIron *= inside * ( 1.0 - smoothstep( 190.0, 260.0, surfAway ) );
	}
	photoDrawnRough.g = mix( photoDrawnRough.g, 0.5, wallIron );
	photoDrawnRough.rb *= 1.0 - wallIron;
}
`;

/**
 * What weather and people have done to a wall. Rain runs off both ends of a sill and washes soot down with it, holes
 * are filled and painted over in nearly the same tone, and old render lets go.
 */
export const FRONT_WEAR = /* glsl */ `
#ifdef PHOTO_FINE
{
	float close = ( 1.0 - smoothstep( 60.0, 110.0, surfAway ) ) * photoWallWeight;
	if ( close > 0.01 ) {
		vec2 inBay = fract( photoAt / uPhotoBay ) * uPhotoBay;
		float aside = abs( inBay.x - 0.5 * uPhotoBay.x );
		if ( uFront.w > 0.0 ) {
			// Below the sill, down into the storey underneath
			float under = uFront.y - 0.08 - inBay.y;
			ivec2 whose = ivec2( floor( photoAt / uPhotoBay ) );
			if ( under < 0.0 ) { under += uPhotoBay.y; whose.y ++; }
			if ( under < 2.0 && aside < uFront.x + 0.3 ) {
				vec4 runs = texture2D( uNoise, vec2( photoAt.x * 0.11 + photoLuck, photoAt.y * 0.0045 + 0.37 * photoLuck ) );
				float ends = exp( - pow2( ( aside - uFront.x - 0.05 ) * 9.0 ) );
				float below = 1.0 - smoothstep( uFront.x - 0.1, uFront.x + 0.12, aside );
				float amount = luck( ivec3( whose, photoSeed + 41 ) );
				float dirt = ( 0.75 * ends + 0.45 * below ) * smoothstep( 0.28, 0.8, runs.g + 0.25 * ends ) * exp( - under * ( 2.9 - 2.0 * amount ) );
				diffuseColor.rgb *= 1.0 - close * min( dirt * surfGrime * ( 0.25 + 0.55 * amount ), 0.6 ) * vec3( 0.8, 0.86, 0.94 );
			}
		}
		// Filled, painted over, and never quite in the old tone
		vec2 lot = photoAt / vec2( 4.3, 3.7 ) + vec2( photoLuck * 7.0, photoLuck * 3.0 );
		ivec2 id = ivec2( floor( lot ) );
		float mended = luck( ivec3( id, photoSeed + 17 ) );
		if ( mended < 0.2 ) {
			vec2 size = vec2( 0.05 + 0.14 * luck( ivec3( id, 5 ) ), 0.05 + 0.16 * luck( ivec3( id, 9 ) ) );
			vec2 q = abs( fract( lot ) - vec2( 0.3 + 0.4 * luck( ivec3( id, 2 ) ), 0.3 + 0.4 * luck( ivec3( id, 3 ) ) ) ) - size;
			float outside = max( q.x * 4.3, q.y * 3.7 ) + ( surfMid.g - 0.5 ) * 0.16;
			float edge = max( 0.02, wallDot.x );
			diffuseColor.rgb *= 1.0 + close * ( 1.0 - smoothstep( - edge, edge, outside ) ) * ( mended < 0.1 ? 0.13 : - 0.1 );
		}
		if ( uFrontWear.x > 0.0 && photoLuck < 0.75 ) {
			// Render lets go where it is damp: low down first, and in broad patches
			float rot = surfWide.r * 0.5 + surfMid.r * 0.5 + 0.1 * ( surfMid.g - 0.5 ) + uPbrFlags.x * 0.1 * ( 1.0 - smoothstep( 0.3, 1.6, photoAt.y ) );
			float from = 1.02 - 0.24 * uFrontWear.x * ( 1.0 - photoLuck );
			float bare = close * smoothstep( from, from + 0.012, rot );
			float lip = close * smoothstep( from - 0.02, from, rot ) * ( 1.0 - bare );
			vec3 below = mix( vec3( 0.2, 0.145, 0.1 ), vec3( 0.34, 0.27, 0.2 ), surfFine.r ) * ( 0.75 + 0.5 * surfFine.g );
			diffuseColor.rgb = mix( diffuseColor.rgb * ( 1.0 - 0.18 * lip ), below, bare * 0.85 );
			photoCrackAo = max( photoCrackAo, bare * 0.5 );
		}
	}
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.012, 0.0135, 0.0145 ), wallIron );
}
#else
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.012, 0.0135, 0.0145 ), wallIron );
#endif
`;

/** The drawn tilts, whose third number is the height: it follows from the other two */
export const FRONT_NORMAL = /* glsl */ `
{
	vec3 mapN = vec3( wallTilt.xy * 2.0 - 1.0, 0.0 );
	mapN.z = sqrt( max( 1.0 - dot( mapN.xy, mapN.xy ), 0.04 ) );
	mapN.xy *= normalScale;
	normal = normalize( tbn * mapN );
}
`;

/**
 * No pane hangs quite like the next, and old glass is not flat: a reflection breaks at every frame and wobbles.
 * After the directions along the wall are known.
 */
export const FRONT_PANE = /* glsl */ `
wallPane = nonPerturbedNormal;
#ifdef PHOTO_ROOMS
	if ( photoGlass > 0.01 ) {
		vec2 leaf = floor( wallAt / uPhotoBay * vec2( 2.0, 1.0 ) + vec2( 0.0, 0.42 ) );
		uint hung = hash3( ivec3( ivec2( leaf ), photoSeed + 73 ) );
		vec2 tilt = ( vec2( hung & 1023u, ( hung >> 10u ) & 1023u ) / 1023.0 - 0.5 ) * 0.034;
		tilt += noiseSlope( texture2D( uNoise, wallAt * 0.021 + photoLuck ) ) * 0.009 * ( 1.0 - uFrontWear.y );
		wallPane = normalize( nonPerturbedNormal + ( photoT * tilt.x + photoB * tilt.y ) * ( 1.0 - smoothstep( 0.25, 0.7, wallDot.x ) ) );
		normal = normalize( mix( normal, wallPane, photoGlass ) );
	}
#endif
`;

/** Rooms behind the panes, worked out for each dot: walls, some furniture, a lamp, curtains; or a shop with its goods */
export const FRONT_ROOM_PARS = /* glsl */ `
#ifdef PHOTO_ROOMS
/** How far along a ray a box begins, and which of its sides is met */
float roomBox( vec3 from, vec3 ray, vec3 low, vec3 high, out vec3 side ) {
	vec3 a = ( low - from ) / ray, b = ( high - from ) / ray, n = min( a, b ), f = max( a, b );
	float into = max( n.x, max( n.y, n.z ) );
	side = step( vec3( into ), n );
	return into > 0.0 && into < min( f.x, min( f.y, f.z ) ) ? into : 1e3;
}
/** Something of many colours: books, tins, clothes */
vec3 roomGoods( ivec3 which ) {
	uint h = hash3( which );
	vec3 c = vec3( h & 255u, ( h >> 8u ) & 255u, ( h >> 16u ) & 255u ) / 255.0;
	return mix( vec3( 0.12, 0.09, 0.07 ), vec3( 0.62, 0.55, 0.45 ), c.x ) * mix( vec3( 1.0 ), 0.45 + 1.1 * c.yzx, 0.65 );
}
#endif
`;

export const FRONT_ROOM = /* glsl */ `
vec3 roomSun = vec3( 0.0 );
#ifdef PHOTO_ROOMS
if ( photoGlass > 0.01 ) {
	vec3 look = normalize( - vViewPosition );
	float facing = max( - dot( look, nonPerturbedNormal ), 0.0 );
	vec3 ray = vec3( dot( look, photoT ), dot( look, photoB ), max( facing, 0.05 ) );
	ray += step( abs( ray ), vec3( 1e-4 ) ) * 1e-3;
	bool shop = uFrontWear.y > 0.5;
	vec3 whose = wallHome( wallAt );
	vec2 cell = whose.xy;
	ivec3 home3 = ivec3( cell, photoSeed );
	uint fate1 = hash3( home3 ), fate2 = hash3( home3 + ivec3( 0, 0, 100 ) );
	float luckA = float( fate1 & 1023u ) / 1023.0, luckB = float( ( fate1 >> 10u ) & 1023u ) / 1023.0, luckC = float( ( fate1 >> 20u ) & 1023u ) / 1023.0;
	float other = float( fate2 & 1023u ) / 1023.0, veil = float( ( fate2 >> 10u ) & 1023u ) / 1023.0, taste = float( ( fate2 >> 20u ) & 1023u ) / 1023.0;
	vec3 room = vec3( uPhotoBay * vec2( whose.z, 1.0 ), shop ? 6.0 : 3.0 + 2.2 * taste );
	vec3 from = vec3( wallAt - cell * uPhotoBay, 0.0 );
	vec3 t = ( step( 0.0, ray ) * room - from ) / ray;
	float reach = min( t.x, min( t.y, t.z ) );
	/** Width of a dot at the far wall, m: what is finer gives way to its average */
	float grain = max( wallDot.x, wallDot.y ) * ( 1.0 + 2.0 * reach / max( surfAway, 1.0 ) );
	bool plainly = surfAway > 70.0;

	// --- Walls, floor and ceiling
	vec3 paint = other < 0.45 ? mix( vec3( 0.66, 0.6, 0.5 ), vec3( 0.72, 0.7, 0.66 ), taste ) : other < 0.62 ? vec3( 0.42, 0.47, 0.45 ) : other < 0.76 ? vec3( 0.4, 0.46, 0.55 ) : other < 0.88 ? vec3( 0.62, 0.45, 0.27 ) : vec3( 0.42, 0.2, 0.16 );
	if ( shop ) paint = mix( vec3( 0.7, 0.68, 0.63 ), vec3( 0.45, 0.42, 0.38 ), taste );
	vec3 inside = paint;
	vec3 hit = from + ray * reach;
	vec3 side = vec3( 1.0, 0.0, 0.0 );
	if ( reach == t.y ) {
		side = vec3( 0.0, 1.0, 0.0 );
		inside = ray.y < 0.0 ? mix( vec3( 0.26, 0.16, 0.09 ), vec3( 0.36, 0.33, 0.3 ), step( 0.7, taste ) ) * ( 0.9 + 0.1 * step( 0.5, fract( hit.x * 4.0 ) ) ) : vec3( 0.75, 0.73, 0.69 );
	} else if ( reach == t.z ) {
		side = vec3( 0.0, 0.0, 1.0 );
		if ( shop ) {
			// Shelves up to the ceiling
			vec2 on = hit.xy * vec2( 3.6, 2.3 );
			float board = smoothstep( 0.1, 0.16, fract( on.y ) );
			vec3 goods = roomGoods( ivec3( ivec2( floor( on ) ), photoSeed + 7 ) ) * step( fract( on.y ), 0.35 + 0.5 * luck( ivec3( ivec2( floor( on ) ), 3 ) ) );
			inside = hit.y < 2.5 ? mix( mix( paint * 0.4, goods + 0.05, board ), vec3( 0.3, 0.26, 0.22 ), smoothstep( 0.1, 0.3, grain ) ) : paint;
		} else {
			// A door, or pictures
			vec2 w = hit.xy - vec2( uPhotoBay.x * ( 0.2 + 0.6 * luckB ), 0.0 );
			if ( luckA < 0.45 ) { if ( abs( w.x ) < 0.42 && w.y < 2.05 ) inside = mix( vec3( 0.7, 0.68, 0.62 ), vec3( 0.2, 0.13, 0.08 ), step( 0.6, taste ) ) * ( abs( w.x ) > 0.36 ? 0.7 : 1.0 ); }
			else {
				vec2 q = abs( w - vec2( 0.0, 1.55 ) ) - vec2( 0.2 + 0.25 * luckC, 0.24 );
				if ( max( q.x, q.y ) < 0.0 ) inside = max( q.x, q.y ) > - 0.035 ? vec3( 0.12, 0.08, 0.05 ) : roomGoods( ivec3( floor( w * 6.0 ), 9 ) ) * 0.8;
			}
		}
	} else if ( ! shop && abs( hit.z - 1.0 - 1.2 * luckC ) < 0.35 && abs( hit.y - 1.6 ) < 0.28 ) inside *= 0.45;

	// --- What stands in it. From afar none of it can be told
	if ( ! plainly ) {
		vec3 face;
		float x = uPhotoBay.x * ( 0.15 + 0.5 * luckC );
		vec3 low = shop ? vec3( 0.3, 0.0, 2.6 ) : vec3( x, 0.0, 1.2 + 1.1 * luckB );
		vec3 high = shop ? vec3( room.x - 0.5 * luckB, 1.05, 3.2 ) : low + vec3( 1.0 + 0.8 * luckA, 0.45 + 0.33 * step( 0.5, luckA ), 0.8 );
		float at = roomBox( from, ray, low, high, face );
		if ( at < reach ) { reach = at; side = face; inside = shop ? mix( vec3( 0.3, 0.2, 0.12 ), vec3( 0.62, 0.6, 0.56 ), step( 0.5, luckC ) ) : luckA < 0.5 ? roomGoods( home3 + 5 ) * 0.9 : vec3( 0.32, 0.2, 0.11 ); }
		if ( shop ) {
			// The display right behind the window: a step, and on it two rows of goods, round ones and square ones, in the colours of one trade
			vec3 trade = roomGoods( ivec3( cell.x, photoSeed, 19 ) );
			for ( int k = 0; k < 2; k ++ ) {
				at = ( 0.3 + 0.3 * float( k ) - from.z ) / ray.z;
				if ( at >= reach ) break;
				vec3 p = from + ray * at;
				float step1 = 0.6 + 0.16 * float( k ), apart = 0.16 + 0.12 * luckB;
				int slot = int( floor( p.x / apart ) );
				uint kind = hash3( ivec3( slot, home3.x + 31 * k, photoSeed + home3.y ) );
				float tall = 0.1 + 0.3 * pow2( float( kind & 255u ) / 255.0 ) + 0.1 * float( k ), up = ( p.y - step1 ) / tall;
				float off = ( fract( p.x / apart ) - 0.5 ) * 2.0, wide = 0.45 + 0.4 * float( ( kind >> 8u ) & 255u ) / 255.0;
				uint form = ( kind >> 16u ) & 3u;
				if ( form == 0u ) wide *= up > 0.72 ? 0.38 : 1.0;
				else if ( form == 1u ) wide *= sqrt( max( 1.0 - pow2( 2.0 * up - 1.0 ), 0.0 ) );
				bool ledge = p.y < step1 && p.y > step1 - 0.16 - 0.3 * float( 1 - k );
				if ( ledge || ( up > 0.0 && up < 1.0 && abs( off ) < wide && ( ( kind >> 18u ) & 7u ) != 0u ) ) {
					reach = at; side = vec3( 0.0, 0.0, 1.0 );
					vec3 own = mix( trade, roomGoods( ivec3( slot, home3.xz + 11 ) ), 0.45 );
					inside = ledge ? paint * 0.55 : own * ( form == 3u ? 1.0 : 0.35 + 0.75 * sqrt( max( 1.0 - pow2( off / max( wide, 0.05 ) ), 0.0 ) ) ) * ( 0.75 + 0.25 * step( 0.12, abs( up - 0.42 ) ) );
					break;
				}
			}
		} else {
			// A cupboard or shelves of books against the far wall
			float wide = 0.8 + 0.9 * luckB, tall = luckC < 0.5 ? 2.1 : 1.0;
			float left = ( uPhotoBay.x - wide ) * step( 0.5, taste );
			at = roomBox( from, ray, vec3( left, 0.0, room.z - 0.42 ), vec3( left + wide, tall, room.z ), face );
			if ( at < reach ) {
				reach = at; side = face;
				inside = mix( vec3( 0.2, 0.12, 0.07 ), vec3( 0.6, 0.57, 0.52 ), step( 0.7, luckA ) );
				vec3 p = from + ray * at;
				if ( face.z > 0.5 && luckB < 0.55 ) {
					vec2 on = ( p.xy - vec2( left, 0.0 ) ) * vec2( 21.0, 3.1 );
					vec3 books = roomGoods( ivec3( ivec2( floor( on ) ), photoSeed + 3 ) ) * step( fract( on.y ), 0.62 + 0.25 * luck( ivec2( floor( on ) ) ) ) + 0.015;
					inside = mix( books, vec3( 0.17, 0.13, 0.1 ), smoothstep( 0.02, 0.07, grain ) );
				}
			}
		}
		hit = from + ray * reach;
	}

	// --- Its light: from the window by day, from a lamp once somebody has switched it on
	float home = smoothstep( 0.0, 0.012, ( shop ? uAwake.y : uAwake.x ) - luck( home3 + ivec3( 0, 0, 300 ) ) );
	bool telly = ! shop && home < 0.5 && luckB < 0.11;
	// Behind many a closed window the light stays on, until late
	float kept = shop ? ( 1.0 - home ) * step( luckB, 0.55 ) * uDusk * smoothstep( 0.04, 0.2, uAwake.y ) : 0.0;
	vec3 bulb = shop ? mix( vec3( 1.0, 0.86, 0.66 ), vec3( 0.86, 0.95, 1.0 ), step( 0.6, other ) ) : mix( vec3( 1.0, 0.6, 0.28 ), vec3( 1.0, 0.8, 0.56 ), taste );
	float day = 1.0 - 0.96 * uDusk;
	#ifdef BOUNCE_ON
		// By day a room is as bright as the lane before it
		bounceFind( ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz + cameraPosition, ( vec4( nonPerturbedNormal, 0.0 ) * viewMatrix ).xyz );
		day *= bounceDay();
	#endif
	// Shops have one over each bay
	float overhead = ( floor( clamp( hit.x / uPhotoBay.x, 0.0, whose.z - 0.5 ) ) + 0.5 ) * uPhotoBay.x;
	vec3 lampAt = shop ? vec3( overhead, uPhotoBay.y - 0.35, clamp( hit.z, 1.0, 5.0 ) ) : vec3( uPhotoBay.x * ( 0.35 + 0.3 * luckB ), luckA < 0.6 ? 2.15 : 1.2, 1.5 + 0.9 * luckC );
	vec3 toLamp = lampAt - hit;
	float lampFall = ( shop ? 2.2 : 1.9 ) / ( 0.55 + dot( toLamp, toLamp ) );
	float shaped = 0.72 + 0.28 * abs( dot( side, normalize( toLamp ) ) );
	vec3 lamplight = bulb * ( ( shop ? 0.9 : 0.75 + 0.9 * luckA ) * ( 0.22 + lampFall * shaped ) );
	float daylight = ( 0.45 + 0.75 * luckA ) * exp( - hit.z * 0.42 ) * day * dot( side, vec3( 0.75, 1.0, 1.15 ) );
	vec3 seen = inside * ( daylight + lamplight * ( home * mix( shop ? 0.5 : 0.16, 1.0, uDusk ) + 0.4 * kept ) );
	if ( telly && uDusk > 0.0 ) seen += inside * vec3( 0.25, 0.42, 0.75 ) * uDusk * ( 0.35 + 0.3 * luck( ivec2( int( uRoomClock * 1.7 + luckC * 31.0 ), photoSeed ) ) );
	// The lamp itself
	vec3 lampOff = lampAt - from;
	float along = dot( lampOff, ray ), miss = dot( lampOff, lampOff ) - along * along;
	if ( ! shop && along < reach ) seen = mix( seen, bulb * 3.2, home * uDusk * ( 1.0 - smoothstep( 0.012, 0.035 + grain * 0.1, miss ) ) );
	if ( shop && side.y > 0.5 && ray.y > 0.0 ) seen += bulb * home * 2.4 * mix( 0.6, 1.0, uDusk ) * step( abs( fract( hit.z * 0.5 ) - 0.5 ), 0.12 ) * step( abs( hit.x - overhead ), uPhotoBay.x * 0.3 );
	// The sun comes in by the same window
	if ( wallToSun.z > 0.05 ) {
		vec2 by = hit.xy + wallToSun.xy / wallToSun.z * hit.z;
		if ( abs( by.x - room.x * 0.5 ) < ( shop ? room.x * 0.5 : uFront.x ) - 0.06 && by.y > uFront.y && by.y < uFront.z ) roomSun = inside * 0.3 * ( dot( side, vec3( abs( wallToSun.x ), max( wallToSun.y, 0.0 ), wallToSun.z ) ) );
	}

	// --- Curtains to both sides, a blind let down some way, or a net across it all, a hand's breadth behind the glass
	if ( ! shop ) {
		vec2 hang = ( from.xy + ray.xy / ray.z * 0.09 ) / uPhotoBay;
		float finely = 1.0 - smoothstep( 0.008, 0.03, grain );
		float folds = 0.82 + 0.18 * sin( hang.x * 70.0 + other * 40.0 + 2.0 * sin( hang.x * 23.0 ) ) * finely;
		float open1 = 0.10 + 0.17 * other, cloth = 0.0;
		// At night many draw them
		float drawn1 = home * uDusk * step( luckC, 0.4 );
		if ( veil < 0.34 ) cloth = step( mix( open1, 0.0, drawn1 ), abs( hang.x - 0.5 + 0.06 * ( taste - 0.5 ) ) );
		else if ( veil < 0.5 ) { cloth = step( mix( 0.35 + 0.55 * other, 0.1, drawn1 ), hang.y ); folds = 0.92 + 0.08 * finely * ( step( 0.5, fract( hang.y * 36.0 ) ) * 2.0 - 1.0 ); }
		else if ( veil < 0.68 ) cloth = 0.55 + 0.12 * sin( hang.x * 95.0 ) * finely;
		if ( cloth > 0.0 ) {
			vec3 stuff = ( veil > 0.5 ? vec3( 0.74, 0.74, 0.7 ) : luckA < 0.2 ? vec3( 0.42, 0.18, 0.13 ) : luckA < 0.35 ? vec3( 0.25, 0.33, 0.38 ) : luckA < 0.5 ? vec3( 0.55, 0.45, 0.26 ) : vec3( 0.7, 0.68, 0.62 ) ) * folds;
			seen = mix( seen, stuff * ( vec3( 0.62 * day ) + bulb * home * uDusk * ( 0.45 + 0.6 * luckA ) ), cloth );
			roomSun = mix( roomSun, stuff * 0.3 * max( wallToSun.z, 0.0 ), cloth );
		}
	}
	float glass1 = photoGlass;
	if ( shop ) {
		// Closed for the night, or for good: a steel shutter is down
		float down = ( 1.0 - home ) * ( 1.0 - kept ) * step( luckC, 0.12 + 0.5 * uDusk );
		float slat = fract( wallAt.y * 11.0 );
		diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.3, 0.31, 0.32 ) * ( 0.8 + 0.4 * luckA ) * ( 1.0 - 0.5 * smoothstep( 0.72, 0.95, slat ) * ( 1.0 - smoothstep( 0.02, 0.07, wallDot.y ) ) ) * ( 0.7 + 0.5 * surfMid.r ), down * photoGlass );
		roughnessFactor = mix( roughnessFactor, 0.55, down );
		glass1 *= 1.0 - down;
	}
	diffuseColor.rgb *= 1.0 - 0.85 * glass1;
	// Broken panes: big ragged pieces are out, and nothing mirrors there any more
	float gone = 0.0, edge = 0.0;
	for ( int i = 0; i < 8; i ++ ) {
		vec4 hit = ${pick('uShattered', 'i', 8)};
		float wide = hit.w;
		if ( wide <= 0.0 ) continue;
		float away = distance( vPhotoAt, hit.xyz );
		if ( away > wide * 1.3 ) continue;
		vec2 at = photoAt * 5.0 + 0.6 * vec2( surfMid.g, surfMid.r );
		vec2 f = fract( at );
		ivec3 id = ivec3( floor( at ), f.x + f.y > 1.0 ? 1 : 0 );
		float left = away - wide * ( 0.55 + 0.7 * luck( id ) );
		gone = max( gone, 1.0 - step( 0.0, left ) );
		edge = max( edge, 1.0 - smoothstep( 0.0, 0.05, min( min( f.x, f.y ), abs( f.x + f.y - 1.0 ) ) ) );
	}
	gone *= glass1;
	roughnessFactor = mix( roughnessFactor, 1.0, gone );
	// Double glazing mirrors more of the street than one clean surface does, and the more so the flatter one looks at it
	#ifdef USE_ENVMAP
		float graze = 1.0 - facing, mirror = ( mix( 0.12 + 0.05 * other, 0.6, pow2( graze * graze ) * graze ) ) * ( 1.0 - gone );
		vec3 street = getIBLRadiance( - look, wallPane, 0.04 );
		seen = seen * 0.34 * ( 1.0 - mirror ) + street * mirror;
		roomSun *= 0.34 * ( 1.0 - mirror );
	#endif
	seen = mix( seen, vec3( 0.55, 0.62, 0.62 ), edge * ( 1.0 - gone ) * 0.5 );
	totalEmissiveRadiance += seen * glass1;
	roomSun *= glass1;
}
#endif
#if ( defined( PHOTO_BAYS ) || defined( PHOTO_ROOMS ) ) && defined( USE_ROUGHNESSMAP )
#ifdef PHOTO_ROOMS
	// There are rooms only once the photo is there
	float plain = 1.0 - uPhotoOn * ( 1.0 - smoothstep( 110.0, 160.0, surfAway ) );
#else
	const float plain = 1.0;
#endif
if ( plain > 0.0 ) {
	ivec3 home3 = ivec3( wallHome( wallAt ).xy, photoSeed );
	float pane = ( 1.0 - smoothstep( 0.14, 0.24, photoDrawnRough.g ) ) * plain;
	// Some rooms are darker than others, by day too
	diffuseColor.rgb *= 1.0 + pane * ( luck( home3 + ivec3( 0, 0, 100 ) ) - 0.5 ) * 0.9;
	if ( uDusk > 0.02 ) totalEmissiveRadiance += vec3( 0.62, 0.38, 0.18 ) * pane * uDusk * step( luck( home3 + ivec3( 0, 0, 300 ) ), uFrontWear.y > 0.5 ? uAwake.y : uAwake.x ) * ( 0.4 + 0.8 * luck( home3 ) );
}
#endif
`;

/** After all lights: what lies back gets less of the sky, and of the sun only what the edge of the opening lets past */
export const FRONT_SHADE = /* glsl */ `
{
	reflectedLight.directDiffuse *= mix( wallSun, 1.0, uDusk );
	reflectedLight.directSpecular *= mix( wallSun, 1.0, uDusk );
	reflectedLight.indirectDiffuse *= 1.0 - 0.45 * smoothstep( 0.02, ${BACK.toFixed(2)}, wallBack );
	#if NUM_DIR_LIGHTS > 0
		totalEmissiveRadiance += roomSun * directLight.color * wallSun;
	#endif
}
`;
