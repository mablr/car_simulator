import * as THREE from 'three';

/**
 * Air between the eye and things. It is mixed in as light, before any tone mapping, and takes the very colours the
 * sky has at the horizon in that direction, so that hills melt into the sky behind them at every hour.
 *
 * Every material that heeds fog reads the same few numbers. three.js copies the uniforms of its own shaders for each
 * material, but hands on a plain array as it is: one array, written once a frame, reaches them all.
 */
/** Sun x y z, falloff with height | horizon away from the sun, near | horizon at the sun, far | light on dust at the sun, flash | horizon across, 0 */
export const AERIAL = new Float32Array(20);
/** For shaders of our own that heed fog */
export const AERIAL_UNIFORM = { value: AERIAL };

/** Thinner air higher up, 1/m: peaks of some hundred metres stand out above the haze of the valley */
export const DEFAULT_HEIGHT_FALLOFF = 0.0028;
/** Distance at which the air has closed in, m, for shaders that only want to know that */
export const SHARED_FOG_UNIFORMS = { uFogFar: { value: 7500 } };

export interface AirLight {
  sun: THREE.Vector3;
  /** Linear light of the horizon opposite the sun, below it, and of the glow around it */
  away: THREE.Color;
  horizon: THREE.Color;
  glow: THREE.Color;
  /** Linear light of the horizon across; half way between the two if missing */
  side?: THREE.Color;
  flash?: number;
}

export function setAir(light: AirLight, near: number, far: number, falloff = DEFAULT_HEIGHT_FALLOFF) {
  const { sun, away, horizon, glow } = light;
  AERIAL[0] = sun.x; AERIAL[1] = sun.y; AERIAL[2] = sun.z; AERIAL[3] = falloff;
  AERIAL[4] = away.r; AERIAL[5] = away.g; AERIAL[6] = away.b; AERIAL[7] = near;
  AERIAL[8] = horizon.r; AERIAL[9] = horizon.g; AERIAL[10] = horizon.b; AERIAL[11] = far;
  AERIAL[12] = glow.r; AERIAL[13] = glow.g; AERIAL[14] = glow.b; AERIAL[15] = light.flash ?? 0;
  const { side } = light;
  AERIAL[16] = side?.r ?? (away.r + horizon.r) / 2; AERIAL[17] = side?.g ?? (away.g + horizon.g) / 2; AERIAL[18] = side?.b ?? (away.b + horizon.b) / 2;
  SHARED_FOG_UNIFORMS.uFogFar.value = far;
}

const NAMES = ['fog_pars_vertex', 'fog_vertex', 'fog_pars_fragment', 'fog_fragment', 'tonemapping_fragment'] as const;
const STOCK = Object.fromEntries(NAMES.map((n) => [n, THREE.ShaderChunk[n]])) as Record<(typeof NAMES)[number], string>;

const CHUNKS: typeof STOCK = {
  fog_pars_vertex: /* glsl */ `
#ifdef USE_FOG
	varying vec3 vAerialOffset;
#endif
`,
  // mvPosition and viewMatrix exist in every vertex shader, sprites and points included; the turn undone gives the way from the eye
  fog_vertex: /* glsl */ `
#ifdef USE_FOG
	vAerialOffset = ( vec4( mvPosition.xyz, 0.0 ) * viewMatrix ).xyz;
#endif
`,
  fog_pars_fragment: /* glsl */ `
#ifdef USE_FOG
	varying vec3 vAerialOffset;
	uniform vec4 uAerial[ 5 ];
	vec3 throughAir( vec3 light ) {
		float apDist = length( vAerialOffset );
		float apNear = uAerial[ 1 ].w;
		// No veil at all before that, which is most of the picture
		if ( apDist <= apNear ) return light;
		vec3 apWay = vAerialOffset / apDist;
		float apNorm = min( ( apDist - apNear ) / max( uAerial[ 2 ].w - apNear, 1.0 ), 1.35 );
		// Light adds up where paint would cover: thin air already shows, so it sets in late
		float apMuch = 1.0 - exp( - 2.6 * apNorm * apNorm );
		apMuch *= mix( apMuch, 1.0, 0.35 * apMuch );
		// Half way between the eye and the thing, and how thin the air is there
		float apHigh = 0.5 * ( max( 0.0, cameraPosition.y ) + max( 0.0, cameraPosition.y + vAerialOffset.y ) );
		float apHeightFactor = mix( 0.34, 1.0, exp( - apHigh * uAerial[ 0 ].w ) );
		apMuch = min( apMuch * apHeightFactor, 0.99 );
		// Exactly skyRing(), so that a far hill ends in the very colour of the sky behind it
		vec3 apSun = uAerial[ 0 ].xyz, apHorizon = uAerial[ 2 ].rgb, apAway = uAerial[ 1 ].rgb, apSide = uAerial[ 4 ].rgb;
		float apC = dot( apWay.xz / max( length( apWay.xz ), 1e-4 ), apSun.xz / max( length( apSun.xz ), 1e-4 ) );
		vec3 apColor = apSide + 0.5 * apC * ( apHorizon - apAway + apC * ( apHorizon + apAway - 2.0 * apSide ) );
		float apCos = dot( apWay, apSun );
		float apWide = 1.5184 - 1.44 * apCos, apTight = 1.8464 - 1.84 * apCos;
		float apSunScatter = 0.45 * 0.021952 / ( apWide * sqrt( apWide ) ) + 0.55 * 0.000512 / ( apTight * sqrt( apTight ) );
		apColor += uAerial[ 3 ].rgb * apSunScatter;
		// Thin air first turns things blue: it scatters blue most. Thick air is the same for all colours.
		vec3 apVeil = 1.0 - pow( vec3( 1.0 - apMuch ), vec3( 0.86, 1.0, 1.22 ) );
		return mix( light, apColor + uAerial[ 3 ].w * vec3( 0.3, 0.34, 0.46 ), apVeil );
	}
#endif
`,
  // Done below: light first passes through the air, then falls onto the film
  fog_fragment: '',
  tonemapping_fragment: /* glsl */ `
#ifdef USE_FOG
	gl_FragColor.rgb = throughAir( gl_FragColor.rgb );
#endif
${STOCK.tonemapping_fragment}`,
};

/** For every material at once. Call before the first shader is made. */
export function installAerialPerspective() {
  Object.assign(THREE.ShaderChunk, CHUNKS);
  for (const { uniforms } of [...Object.values(THREE.ShaderLib), { uniforms: THREE.UniformsLib.fog }] as { uniforms: Record<string, THREE.IUniform> }[]) {
    if (uniforms.fogColor) uniforms.uAerial = AERIAL_UNIFORM;
  }
}

/** Back to three.js's own fog, for tests */
export function resetAerialPerspective() {
  Object.assign(THREE.ShaderChunk, STOCK);
}
