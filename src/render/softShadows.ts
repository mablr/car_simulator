import * as THREE from 'three';

/**
 * How the shaders ask whether the sun gets to a spot.
 *
 * All shadow maps lie side by side on one sheet, so a material spends a single texture on them. From finest to widest:
 * the car, its surroundings, the street, and the distance. Beside each lies a small copy of an eighth of the width that
 * keeps, for every dot, the nearest and the furthest thing anywhere around it. One look at that tells for nearly every
 * spot of the picture that nothing at all is in the way, and a second that everything is: only along the edges of
 * shadows is there anything left to work out.
 *
 * There the same small copy says how far away the thing is that throws the shadow. The sun is half a degree wide, so
 * the edge of a shadow widens by about a centimetre for every metre: sharp under a tyre, a hand wide under a roof.
 */

/** How many maps there are, and where each is told of in the plan */
export const CAR = 0, FINE = 1, WIDE = 2, FAR = 3;
/**
 * For each map four times four numbers, in metres as the sun sees them:
 * where it lies on the sheet (scale, shift) | where its small copy lies | the middle of the square it answers for, half its width, how fast it gives way to the next |
 * depth of the origin, depth of a metre, width of a dot, from the nearest to the furthest in the small copy.
 * Last: width of the sun, share of its light that shadows take away.
 */
export const PLAN = new Float32Array(17 * 4);
const PLAN_UNIFORM = { value: PLAN };
PLAN[2 * 4 + 2] = PLAN[6 * 4 + 2] = PLAN[10 * 4 + 2] = PLAN[14 * 4 + 2] = -1;

/** Dots of a map that share one in its small copy, a side */
export const COARSE = 8;
/** The most looks at a map that a spot at the edge of a shadow takes; the first number where the edge is narrow */
export const TAPS = { full: [8, 16], light: [4, 4] } as const;
/** Looks at the small copy: whether anything is in the way, whether all is, and how far off it is */
export const PROBES = { full: 6, light: 2 } as const;

const MARKER = 'SUN_PLAN';

/** For any shader with the plan, the sheet and a spot as the sun sees it: whether one single look finds light there */
export const SUN_LOOK = /* glsl */ `
/** @param c which map. @returns 1 in the light and outside of the map */
float sunLook( highp sampler2DShadow sheet, vec3 at, int c ) {
	vec4 place = uSunPlan[ c * 4 ], square = uSunPlan[ c * 4 + 2 ], deep = uSunPlan[ c * 4 + 3 ];
	vec2 off = abs( at.xy - square.xy );
	if ( max( off.x, off.y ) >= square.z ) return 1.0;
	return textureLod( sheet, vec3( at.xy * place.xy + place.zw, deep.x - at.z * deep.y ), 0.0 );
}`;

function shade(light: boolean) {
  const [few, many] = TAPS[light ? 'light' : 'full'];
  return /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0 && defined( SHADOWMAP_TYPE_PCF )
	// ${MARKER}_${light ? 'LIGHT' : 'FULL'}
	uniform vec4 uSunPlan[ 17 ];
	/** @param lean how much nearer to the sun the surface gets for a metre to the side. @returns 1 in the light */
	float sunThrough( int c, vec3 at, vec2 lean ) {
		vec4 place = uSunPlan[ c * 4 ], small = uSunPlan[ c * 4 + 1 ], deep = uSunPlan[ c * 4 + 3 ];
		float dotWide = deep.z;
		// How much nearer to the sun the surface may be a dot further on. What could get into its own shadow by that was
		// pushed back when the map was drawn, so next to nothing is left to do here and shadows begin where things stand.
		float slant = ( abs( lean.x ) + abs( lean.y ) ) * dotWide;
		float z = deep.x - ( at.z + 0.12 * slant + 0.1 * dotWide + 0.002 ) * deep.y;
		float around = slant * ${(COARSE + COARSE / 2).toFixed(1)} * deep.y;
		vec2 on = at.xy * small.xy + small.zw;
		if ( textureLod( directionalShadowMap[ 0 ], vec3( on, z + around ), 0.0 ) > 0.999 ) return 1.0;
		if ( textureLod( directionalShadowMap[ 0 ], vec3( on + vec2( deep.w, 0.0 ), z - around ), 0.0 ) < 0.001 ) return 0.0;
${light ? `
		float wide = 1.5;` : `
		// Twice as far away, twice as soft: from where the edge gets as wide as a dot
		float off = dotWide / uSunPlan[ 16 ].x * deep.y;
		float far = 4.0
			- textureLod( directionalShadowMap[ 0 ], vec3( on, z - off ), 0.0 )
			- textureLod( directionalShadowMap[ 0 ], vec3( on, z - off * 2.0 ), 0.0 )
			- textureLod( directionalShadowMap[ 0 ], vec3( on, z - off * 4.0 ), 0.0 )
			- textureLod( directionalShadowMap[ 0 ], vec3( on, z - off * 8.0 ), 0.0 );
		float wide = max( 1.6, 0.55 * exp2( far ) );`}
		float spin = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
		vec2 way = vec2( cos( spin ), sin( spin ) );
		int taps = ${few === many ? `${many}` : `wide > 2.6 ? ${many} : ${few}`};
		float sum = 0.0;
		for ( int i = 0; i < taps; i ++ ) {
			// Turned by the golden angle each time, which spreads any number of looks evenly over the disc of the sun
			way = mat2( -0.7373688, 0.6754903, -0.6754903, -0.7373688 ) * way;
			vec2 off1 = way * ( sqrt( ( float( i ) + 0.5 ) / float( taps ) ) * wide * dotWide );
			sum += textureLod( directionalShadowMap[ 0 ], vec3( ( at.xy + off1 ) * place.xy + place.zw, z - dot( lean, off1 ) * deep.y ), 0.0 );
		}
		return sum / float( taps );
	}
	/** @param at the spot as the sun sees it, m. @param face across the surface there. @returns share of the sun's light */
	float sunLight( vec3 at, vec3 face ) {
		// Which way the surface leans; hardly any light falls on one that the sun only grazes
		vec2 lean = - face.xy * sign( face.z ) / max( abs( face.z ), 0.05 * length( face ) + 1e-20 );
		float lit = 1.0, left = 1.0;
		for ( int c = ${FINE}; c <= ${FAR}; c ++ ) {
			vec4 square = uSunPlan[ c * 4 + 2 ];
			vec2 off = abs( at.xy - square.xy );
			float share = left * clamp( ( square.z - max( off.x, off.y ) ) * square.w, 0.0, 1.0 );
			if ( share <= 0.0 ) continue;
			lit -= share * ( 1.0 - sunThrough( c, at, lean ) );
			left -= share;
			if ( left <= 0.0 ) break;
		}
		// The car lies on a map of its own, over whatever the others say
		vec2 off = abs( at.xy - uSunPlan[ 2 ].xy );
		if ( lit > 0.0 && max( off.x, off.y ) < uSunPlan[ 2 ].z ) lit = min( lit, sunThrough( ${CAR}, at, lean ) );
		return 1.0 - uSunPlan[ 16 ].y * ( 1.0 - lit );
	}
#endif
`;
}

const STOCK = { pars: THREE.ShaderChunk.shadowmap_pars_fragment, begin: THREE.ShaderChunk.lights_fragment_begin };
const CALL = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';

/**
 * For every material at once. Call before the first shader is made.
 * @param light four looks and no widening edges, for phones
 */
export function installSoftShadows(light = false): void {
  if (!STOCK.begin.includes(CALL)) throw new Error('three.js changed how it reads shadows');
  THREE.ShaderChunk.shadowmap_pars_fragment = STOCK.pars + shade(light);
  THREE.ShaderChunk.lights_fragment_begin = STOCK.begin.replace(CALL, /* glsl */ `
		// The way a flat triangle faces is the same all over it, and must be asked for before anything is skipped
		vec3 sunAt = vDirectionalShadowCoord[ 0 ].xyz, sunFace = cross( dFdx( sunAt ), dFdy( sunAt ) );
		// What faces away from the sun is dark anyway
		if ( receiveShadow && dot( geometryNormal, directLight.direction ) > 0.0 ) directLight.color *= sunLight( sunAt, sunFace );`);
  for (const { uniforms } of [...Object.values(THREE.ShaderLib), { uniforms: THREE.UniformsLib.lights }] as { uniforms: Record<string, THREE.IUniform> }[]) {
    // three.js copies its uniforms for each material, but hands on a plain array as it is: written once, it reaches all of them
    if (uniforms.directionalLightShadows) uniforms.uSunPlan = PLAN_UNIFORM;
  }
}

/** Back to three.js's own shadows, for tests */
export function resetSoftShadows(): void {
  THREE.ShaderChunk.shadowmap_pars_fragment = STOCK.pars;
  THREE.ShaderChunk.lights_fragment_begin = STOCK.begin;
}
