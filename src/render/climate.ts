import * as THREE from 'three';

/**
 * The hour and the weather, and everything they change: the colours of the sky, the light, the haze,
 * and how wet the ground is. All of it lives in uniforms that every material shares, so a change costs
 * nothing: no shader is compiled again, and nothing is drawn twice.
 */
export const MOMENTS = { morning: 'Day', golden: 'Golden hour', dusk: 'Dusk', night: 'Night' } as const;
export type Moment = keyof typeof MOMENTS;
export const WEATHERS = { clear: 'Clear', mist: 'Mist', rain: 'Rain', storm: 'Storm' } as const;
export type Weather = keyof typeof WEATHERS;

/** Hour of the day for each moment */
export const HOURS: Record<Moment, number> = { morning: 10.5, golden: 18.95, dusk: 20.2, night: 23 };

const col = (r: number, g: number, b: number) => new THREE.Color(r, g, b);

/** Shared by the sky, the water, the ground and the cars */
export const CLIMATE = {
  uSkyZenith: { value: col(0.11, 0.33, 0.9) },
  uSkyHorizon: { value: col(0.96, 1.24, 1.56) },
  /** The horizon with the sun at one's back */
  uSkyAway: { value: col(0.86, 1.15, 1.5) },
  uSkyGlow: { value: col(2.1, 1.82, 1.35) },
  /** Where the sun is, even below the horizon; the lamp in the scene may be the moon */
  uSkySun: { value: new THREE.Vector3(0, 1, 0) },
  uSkyMoon: { value: new THREE.Vector3(0.45, 0.62, 0.64).normalize() },
  /** Colour times brightness of whichever of the two gives the light */
  uSunLight: { value: col(1, 0.93, 0.84) },
  uCloudMap: { value: null as THREE.Texture | null },
  uCloudLit: { value: col(2.85, 2.78, 2.65) },
  uCloudShade: { value: col(0.68, 0.82, 1.04) },
  /** Share of the sky, 0..1 */
  uCloudCover: { value: 0.38 },
  /** How far the clouds have drifted, and how dark their shadow is on the ground */
  uCloudAt: { value: new THREE.Vector3(0, 0, 0.5) },
  uNight: { value: 0 },
  uWet: { value: 0 },
  uRain: { value: 0 },
  /** Height of the sea, whose edge keeps the sand wet */
  uShore: { value: -1e4 },
  uFlash: { value: 0 },
  /** The brightest electric arc: where, and how bright; w is 0 without any */
  uArc: { value: new THREE.Vector4(0, 0, 0, 0) },
  uClock: { value: 0 },
  uLampMap: { value: null as THREE.Texture | null },
  /** x0, z0, and one over width and depth of the map of lamps */
  uLampBox: { value: new THREE.Vector4(0, 0, 0, 0) },
  /** The car's own lamps: where, which way, and how bright. x of `uBeam`: headlights, y: tail lamps */
  uBeamAt: { value: new THREE.Vector3(0, -1e4, 0) },
  uBeamTurn: { value: new THREE.Matrix3() },
  uBeam: { value: new THREE.Vector3() },
};

/** The sky without its clouds, and with them. Used by the dome and by everything that mirrors it. */
export const SKY_PARS = /* glsl */ `
uniform vec3 uSkyZenith, uSkyHorizon, uSkyAway, uSkyGlow, uSkySun, uCloudLit, uCloudShade, uCloudAt;
uniform float uCloudCover, uFlash;
uniform sampler2D uCloudMap;
/** Peak-normalized Henyey-Greenstein phase function (1.0 at cosT = 1.0) */
float skyHg( float cosT, float g ) {
	float o = 1.0 - g;
	float den = max( 1.0 + g * g - 2.0 * g * cosT, 1e-4 );
	return ( o * o * o ) / ( den * sqrt( den ) );
}
vec3 skyBare( vec3 d ) {
	float up = max( d.y, 0.0 );
	float toSun = dot( d, uSkySun );
	vec2 flatWay = d.xz / max( length( d.xz ), 1e-4 );
	vec2 sunFlat = uSkySun.xz / max( length( uSkySun.xz ), 1e-4 );
	float az = 0.5 + 0.5 * dot( flatWay, sunFlat );
	float sunSide = mix( az * az, az * az * ( 3.0 - 2.0 * az ), 0.45 );
	vec3 rim = mix( uSkyAway, uSkyHorizon, sunSide );

	// Rayleigh + aerosol optical air-mass falloff from luminous horizon to crisp zenith
	float hVeil = exp( - up * 5.8 );
	float mVeil = exp( - up * 2.15 );
	vec3 c = mix( uSkyZenith, rim, hVeil * 0.78 + mVeil * 0.22 );

	// Golden hour & dusk Chappuis ozone / twilight scatter bands:
	// replaces flat orange-to-blue midpoint with luminous coral/apricot -> rose -> twilight violet -> cobalt
	float lowSun = ( 1.0 - smoothstep( 0.04, 0.42, uSkySun.y ) ) * smoothstep( -0.18, -0.04, uSkySun.y );
	float glowMag = length( uSkyGlow );
	float clearWarm = clamp( uSkyGlow.r / max( uSkyGlow.b + 0.35, 0.35 ) - 0.5, 0.0, 1.0 );
	float twilight = lowSun * smoothstep( 0.05, 0.45, glowMag ) * ( 0.35 + 0.65 * clearWarm );
	if ( twilight > 0.001 ) {
		float roseBand = exp( - pow( ( up - 0.115 ) / 0.135, 2.0 ) );
		float violetBand = exp( - pow( ( up - 0.28 ) / 0.19, 2.0 ) );
		float wrap = 0.32 + 0.68 * sunSide;
		float hLum = max( max( uSkyHorizon.r, uSkyHorizon.g ), uSkyHorizon.b );
		// Warm apricot-coral belt above the horizon
		vec3 coral = vec3( 1.0, 0.39, 0.31 ) * ( hLum * 0.42 );
		c += coral * roseBand * wrap * twilight * 0.52;
		// Chappuis ozone dip around 580 nm shifts mid-sky into lush twilight violet/lavender
		vec3 ozoneShift = mix( vec3( 1.0 ), vec3( 1.18, 0.84, 1.24 ), violetBand * twilight * ( 0.45 + 0.55 * wrap ) );
		c *= ozoneShift;
		// Anti-solar Belt of Venus pink arch above Earth's cool shadow wedge
		float anti = ( 1.0 - az ) * ( 1.0 - az );
		float venus = exp( - pow( ( up - 0.085 ) / 0.09, 2.0 ) ) * anti;
		float earthShade = exp( - up * 16.0 ) * anti * ( 1.0 - smoothstep( -0.02, 0.14, uSkySun.y ) );
		c += vec3( 0.92, 0.44, 0.56 ) * ( hLum * 0.16 ) * venus * twilight;
		c *= 1.0 - earthShade * twilight * 0.32;
	}

	// Physical Mie forward scattering: broad warm horizon wash + glowing aureole + HDR solar corona
	float mieWide = skyHg( toSun, 0.62 );
	float mieAureole = skyHg( toSun, 0.88 );
	float mieCorona = skyHg( toSun, 0.965 );
	float sunVisible = smoothstep( -0.05, 0.02, uSkySun.y );
	float aboveCut = smoothstep( -0.09, 0.02, d.y );
	c += uSkyGlow * (
		0.17 * mieWide * ( 0.34 + 0.66 * mVeil ) +
		0.56 * mieAureole * ( 0.50 + 0.50 * hVeil ) * aboveCut +
		2.35 * mieCorona * sunVisible * smoothstep( -0.03, 0.02, d.y )
	);

	// Soft ground-bounce darkening below horizon so PMREM & horizon seams stay smooth
	if ( d.y < 0.0 ) {
		float below = smoothstep( 0.0, 0.28, - d.y );
		vec3 groundBounce = mix( rim, rim * vec3( 0.42, 0.36, 0.34 ), 0.72 );
		c = mix( c, groundBounce, below );
	}
	return c * ( 1.0 + uFlash * 6.0 );
}
/** Dual-layer atmospheric clouds: sculptural sunlit cumulus with silver-lining + high wispy cirrus. w = opacity */
vec4 skyClouds( vec3 d ) {
	if ( d.y < 0.008 ) return vec4( 0.0 );
	vec2 at = d.xz / ( d.y + 0.145 ) * 0.165 + uCloudAt.xy;
	vec4 m = texture2D( uCloudMap, at );
	// Fine drifting cauliflower billows sculpt cloud towers and eroded rims
	vec4 det = texture2D( uCloudMap, at * 3.15 + uCloudAt.yx * 1.35 );
	float field = m.r + ( det.g - 0.5 ) * 0.25 + ( m.g - 0.5 ) * 0.10;
	float edge = 1.0 - uCloudCover;
	float body = smoothstep( edge, edge + 0.22, field );
	float thick = smoothstep( edge + 0.04, edge + 0.58, field );
	float crown = smoothstep( edge + 0.18, edge + 0.72, field );

	// 2-tap Beer-Lambert optical depth toward the sun (raking light at sunset carves 3D volume)
	vec2 sunFlat = uSkySun.xz / max( length( uSkySun.xz ), 1e-4 );
	float lowRake = mix( 1.42, 0.78, clamp( uSkySun.y * 1.8, 0.0, 1.0 ) );
	vec2 sunStep = sunFlat * lowRake;
	float sNear = texture2D( uCloudMap, at + sunStep * 0.017 ).r;
	float sFar = texture2D( uCloudMap, at + sunStep * 0.048 ).r;
	float nearOcc = smoothstep( edge - 0.06, edge + 0.44, sNear );
	float farOcc = smoothstep( edge - 0.08, edge + 0.52, sFar );
	float optDepth = thick * 0.90 + nearOcc * 1.12 + farOcc * 0.82;

	// Beer-Lambert transmittance + powder-sugar edge brightening + directional puff bevel
	float beer = exp( - optDepth * 1.25 );
	float powder = 1.0 - exp( - thick * 3.2 );
	float bevel = clamp( ( m.r - sNear ) * 3.6 + ( det.g - 0.5 ) * 0.42, -0.42, 0.62 );
	float lit = clamp( beer * ( 0.68 + 0.50 * powder ) + bevel * 0.46 + ( 1.0 - thick ) * 0.22, 0.0, 1.0 );

	// Warm-to-cool underside shading: cool twilight blue-violet shadow bellies + subtle ambient sky fill
	vec3 shadowBelly = mix( uCloudShade, uCloudShade * vec3( 0.78, 0.76, 0.98 ), crown * 0.55 );
	vec3 ambFill = mix( uSkyHorizon, uSkyZenith, 0.55 ) * 0.13 * ( 1.0 - crown * 0.45 );
	vec3 cumCol = mix( shadowBelly + ambFill, uCloudLit, lit );

	// Sunlit silver-lining & forward-scattered golden rim facing the sun
	float toSun = dot( d, uSkySun );
	float rimEdge = ( 1.0 - thick * 0.80 ) * smoothstep( 0.02, 0.40, body );
	float hgSilver = skyHg( toSun, 0.84 );
	float hgBroad = skyHg( toSun, 0.58 );
	float crestRim = rimEdge * ( 0.35 + 0.65 * det.g ) * ( 0.45 + 0.55 * beer );
	cumCol += uSkyGlow * ( hgSilver * crestRim * 1.55 + hgBroad * ( 1.0 - thick * 0.65 ) * 0.30 );

	// Sunset / dusk warm under-lighting catching cloud undersides from low sun
	float clearGlow = smoothstep( 0.08, 0.45, length( uSkyGlow ) );
	float sunsetUnder = ( 1.0 - smoothstep( -0.04, 0.30, uSkySun.y ) ) * smoothstep( -0.14, -0.01, uSkySun.y ) * clearGlow;
	float azSun = 0.5 + 0.5 * dot( d.xz / max( length( d.xz ), 1e-4 ), sunFlat );
	cumCol += uSkyHorizon * sunsetUnder * ( 0.10 + 0.28 * azSun * azSun ) * ( 0.35 + 0.65 * ( 1.0 - thick * 0.58 ) ) * ( 0.42 + 0.58 * det.g );

	// Delicate high-altitude wispy cirrus streaks (higher dome projection, slower drift, pink/gold sunset light)
	float clearSky = 1.0 - smoothstep( 0.64, 0.96, uCloudCover );
	vec2 cirAt = d.xz / ( d.y + 0.085 ) * 0.115 + uCloudAt.xy * 0.42;
	vec2 cirTex = texture2D( uCloudMap, cirAt ).ba;
	float cirrus = smoothstep( 0.40, 0.90, cirTex.x * 0.72 + cirTex.y * 0.42 ) * 0.42 * clearSky;
	vec3 cirCol = mix( uCloudLit, max( uCloudLit, uSkyHorizon * 1.18 ), sunsetUnder * 0.68 );
	cirCol += uSkyGlow * ( 0.46 * hgSilver + 0.16 * hgBroad );

	// Composite high cirrus softly behind low/mid cumulus
	float cumAlpha = body * 0.96;
	float cirBehind = cirrus * ( 1.0 - cumAlpha );
	float totalAlpha = clamp( cumAlpha + cirBehind, 0.0, 1.0 );
	vec3 c = mix( cirCol, cumCol, cumAlpha / max( totalAlpha, 1e-3 ) );

	// Distant clouds melt naturally into the atmospheric horizon belt
	vec3 farRim = mix( uSkyAway, uSkyHorizon, azSun * azSun );
	c = mix( farRim, c, smoothstep( 0.008, 0.20, d.y ) * 0.76 + 0.24 );
	c *= 1.0 + uFlash * 5.0;
	return vec4( c, totalAlpha * smoothstep( 0.008, 0.135, d.y ) );
}
vec3 skyFull( vec3 d ) {
	vec3 c = skyBare( d );
	vec4 k = skyClouds( d );
	return mix( c, k.rgb, k.a );
}
`;

interface Key {
  /** Height of the sun, degrees */
  at: number;
  zenith: number[]; horizon: number[]; away: number[]; glow: number[];
  sun: number[]; power: number;
  lit: number[]; shade: number[];
  hemiSky: number[]; hemiGround: number[]; hemi: number;
  exposure: number;
}

/** The sky at some heights of the sun, linear light. In between, it is mixed. */
const KEYS: Key[] = [
  {
    at: -14, zenith: [0.005, 0.011, 0.032], horizon: [0.028, 0.038, 0.068], away: [0.022, 0.03, 0.054], glow: [0, 0, 0],
    sun: [0.58, 0.74, 1], power: 0.46, lit: [0.058, 0.072, 0.108], shade: [0.011, 0.015, 0.028],
    hemiSky: [0.42, 0.58, 1], hemiGround: [0.28, 0.31, 0.42], hemi: 0.13, exposure: 1.36,
  },
  {
    at: -6, zenith: [0.024, 0.052, 0.185], horizon: [0.68, 0.3, 0.28], away: [0.085, 0.105, 0.24], glow: [1.35, 0.42, 0.18],
    sun: [0.58, 0.72, 1], power: 0.3, lit: [0.58, 0.24, 0.26], shade: [0.075, 0.075, 0.155],
    hemiSky: [0.48, 0.58, 1], hemiGround: [0.46, 0.38, 0.42], hemi: 0.38, exposure: 1.3,
  },
  {
    at: -2.5, zenith: [0.038, 0.088, 0.31], horizon: [1.55, 0.54, 0.3], away: [0.22, 0.2, 0.39], glow: [3.6, 1.12, 0.34],
    sun: [0.66, 0.74, 1], power: 0.45, lit: [2.15, 0.68, 0.42], shade: [0.15, 0.13, 0.26],
    hemiSky: [0.56, 0.64, 1], hemiGround: [0.62, 0.45, 0.42], hemi: 0.56, exposure: 1.22,
  },
  {
    at: 1.5, zenith: [0.055, 0.145, 0.48], horizon: [2.65, 0.88, 0.26], away: [0.46, 0.34, 0.56], glow: [6.8, 2.05, 0.42],
    sun: [1, 0.44, 0.16], power: 4.2, lit: [3.8, 1.28, 0.48], shade: [0.26, 0.2, 0.38],
    hemiSky: [0.64, 0.7, 1], hemiGround: [0.8, 0.54, 0.38], hemi: 0.68, exposure: 1.08,
  },
  {
    at: 11, zenith: [0.068, 0.215, 0.68], horizon: [2.75, 1.18, 0.42], away: [0.64, 0.58, 0.86], glow: [6.4, 2.85, 0.82],
    sun: [1, 0.58, 0.25], power: 11.4, lit: [4.2, 2.25, 1.02], shade: [0.46, 0.41, 0.66],
    hemiSky: [0.64, 0.74, 1], hemiGround: [0.82, 0.56, 0.36], hemi: 0.74, exposure: 0.98,
  },
  {
    at: 34, zenith: [0.11, 0.33, 0.9], horizon: [0.96, 1.24, 1.56], away: [0.86, 1.15, 1.5], glow: [2.1, 1.82, 1.35],
    sun: [1, 0.88, 0.72], power: 9.8, lit: [2.85, 2.78, 2.65], shade: [0.68, 0.82, 1.04],
    hemiSky: [0.68, 0.76, 0.88], hemiGround: [0.48, 0.35, 0.21], hemi: 0.84, exposure: 0.95,
  },
];

const mixed = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);

/** Direction to the sun. At half past ten it stands where it always stood in this game. */
export function sunAt(hour: number, out: THREE.Vector3) {
  const day = Math.sin((Math.PI * (hour - 6)) / 14);
  const elevation = hour > 6 && hour < 20 ? 47.2 * day : -14 * Math.min(1, Math.abs(hour < 13 ? 6 - hour : hour - 20) / 1.1);
  const azimuth = 125 - (hour - 10.5) * 7;
  return out.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth));
}

/** What a weather asks for */
interface Air { cover: number; rain: number; /** How much of the sun gets through */ sun: number; /** Grey over everything, 0..1 */ grey: number; near: number; far: number; wind: number }
const AIR: Record<Weather, Air> = {
  clear: { cover: 0.38, rain: 0, sun: 1, grey: 0, near: 1, far: 1, wind: 1 },
  mist: { cover: 0.58, rain: 0, sun: 0.46, grey: 0.46, near: 0.0, far: 0.055, wind: 0.5 },
  rain: { cover: 0.97, rain: 0.62, sun: 0.1, grey: 0.86, near: 0.03, far: 0.2, wind: 1.6 },
  storm: { cover: 1.1, rain: 1, sun: 0.03, grey: 1, near: 0.015, far: 0.12, wind: 2.6 },
};

/** AgX as in three.js, then this game's print: what `installGrade` does to a colour, worked out here for the haze */
export function graded(r: number, g: number, b: number, exposure: number): [number, number, number] {
  r *= exposure; g *= exposure; b *= exposure;
  const [x, y, z] = [0.6274 * r + 0.3293 * g + 0.0433 * b, 0.0691 * r + 0.9195 * g + 0.0113 * b, 0.0164 * r + 0.088 * g + 0.8956 * b];
  const curve = (v: number) => {
    const t = Math.min(1, Math.max(0, (Math.log2(Math.max(v, 1e-10)) + 12.47393) / (4.026069 + 12.47393)));
    const t2 = t * t, t4 = t2 * t2;
    return 15.5 * t4 * t2 - 40.14 * t4 * t + 31.96 * t4 - 6.868 * t2 * t + 0.4298 * t2 + 0.1191 * t - 0.00232;
  };
  const p = curve(0.856627153315983 * x + 0.0951212405381588 * y + 0.0482516061458583 * z);
  const q = curve(0.137318972929847 * x + 0.761241990602591 * y + 0.101439036467562 * z);
  const s = curve(0.11189821299995 * x + 0.0767994186031903 * y + 0.811302368396859 * z);
  const lin = (v: number) => Math.max(0, v) ** 2.2;
  const [u, v, w] = [lin(1.1271005818144368 * p - 0.11060664309660323 * q - 0.016493938717834573 * s), lin(-0.1413297634984383 * p + 1.157823702216272 * q - 0.016493938717834257 * s), lin(-0.14132976349843826 * p - 0.11060664309660294 * q + 1.2519364065950405 * s)];
  const out = [1.6605 * u - 0.5876 * v - 0.0728 * w, -0.1246 * u + 1.1329 * v - 0.0083 * w, -0.0182 * u - 0.1006 * v + 1.1187 * w].map((c) => {
    const base = Math.max((Math.max(0, c) + 0.002) ** 1.32 * 1.22 - 0.0015, 0);
    const over = Math.max(base - 0.72, 0);
    return Math.min(base, 0.72) + over / (1 + over * 1.55);
  });
  const grey = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
  const maxC = Math.max(out[0], out[1], out[2]);
  const minC = Math.min(out[0], out[1], out[2]);
  const sat = (maxC - minC) / Math.max(maxC, 1e-4);
  const vib = (1.28 + (1.12 - 1.28) * sat) * (0.92 + 0.08 * (1 - THREE.MathUtils.smoothstep(grey, 0.68, 0.96)));
  const shadowW = THREE.MathUtils.smoothstep(grey, 0.005, 0.06) * (1 - THREE.MathUtils.smoothstep(grey, 0.08, 0.34));
  const highW = THREE.MathUtils.smoothstep(grey, 0.26, 0.72) * (1 - 0.55 * THREE.MathUtils.smoothstep(grey, 0.85, 1.0));
  const tint: [number, number, number] = [
    (1 - 0.045 * shadowW) * (1 + 0.045 * highW),
    (1 - 0.01 * shadowW) * (1 + 0.005 * highW),
    (1 + 0.055 * shadowW) * (1 - 0.055 * highW),
  ];
  return out.map((c, idx) => Math.min(1, Math.max(0, (grey + (c - grey) * vib) * tint[idx]))) as [number, number, number];
}

/** The light a moment and a weather give, ready for the lamps of the scene */
export interface Daylight {
  /** To the sun or, once it is down, the moon */
  toLight: THREE.Vector3;
  sun: THREE.Color;
  power: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemi: number;
  exposure: number;
  /** As the eye sees it, after grading */
  haze: THREE.Color;
  scatter: THREE.Color;
  near: number;
  far: number;
  /** Light the ground throws back, 1 on a clear day */
  bounce: number;
}

const readStore = <T extends string>(key: string, among: Record<T, unknown>, otherwise: T): T => {
  try {
    const asked = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get(key);
    const saved = asked ?? localStorage.getItem(`car-simulator-${key}`);
    if (saved && Object.hasOwn(among, saved)) return saved as T;
  } catch { /* private window */ }
  return otherwise;
};
const store = (key: string, value: string) => {
  try { localStorage.setItem(`car-simulator-${key}`, value); } catch { /* private window */ }
};

/** Keeps the hour and the weather, and glides from one to the next */
export class Climate {
  moment: Moment;
  weather: Weather;
  hour: number;
  readonly light: Daylight = {
    toLight: new THREE.Vector3(), sun: new THREE.Color(), power: 9.2, hemiSky: new THREE.Color(), hemiGround: new THREE.Color(), hemi: 0.85,
    exposure: 0.95, haze: new THREE.Color(), scatter: new THREE.Color(), near: 1, far: 1, bounce: 1,
  };
  private readonly air: Air;
  private from = 0;
  private to = 0;
  private glide = 1;
  /** Seconds to the next flash, and the strength of the one that fades */
  private nextFlash = 6;
  /** Strikes since the last look: seconds until each is heard */
  readonly thunder: number[] = [];

  constructor(moment?: Moment, weather?: Weather) {
    this.moment = moment ?? readStore('time', MOMENTS, 'morning');
    this.weather = weather ?? readStore('weather', WEATHERS, 'clear');
    this.hour = this.to = HOURS[this.moment];
    this.air = { ...AIR[this.weather] };
    CLIMATE.uWet.value = this.air.rain > 0 ? 1 : 0;
    this.work();
  }

  get wind() { return this.air.wind; }
  get rain() { return this.air.rain; }
  /** Whether it is dark enough for lamps */
  get dark() { return CLIMATE.uNight.value > 0.3 || this.air.grey > 0.4; }
  /** While the light changes */
  get changing() { return this.glide < 1; }

  setMoment(moment: Moment) {
    if (moment === this.moment) return;
    this.moment = moment;
    store('time', moment);
    this.from = this.hour;
    this.to = HOURS[moment];
    // Time only runs forwards: from night to day by way of the dawn
    if (this.to < this.from) this.to += 24;
    this.glide = 0;
  }

  setWeather(weather: Weather) {
    if (weather === this.weather) return;
    this.weather = weather;
    store('weather', weather);
    this.from = this.hour;
    this.glide = 0;
  }

  /** @returns whether the light has changed */
  update(dt: number) {
    const u = CLIMATE;
    u.uClock.value = (u.uClock.value + dt) % 3600;
    const drift = 0.0011 * this.air.wind * dt;
    u.uCloudAt.value.x = (u.uCloudAt.value.x + drift) % 1;
    u.uCloudAt.value.y = (u.uCloudAt.value.y + drift * 0.45) % 1;
    // The ground is soaked within seconds, and dries slowly
    const wet = u.uWet.value;
    const soak = this.air.rain > 0.05 ? 1 : 0;
    u.uWet.value = soak > wet ? Math.min(1, wet + dt / 7) : Math.max(soak, wet - dt / 90);
    this.lightning(dt);
    if (this.glide >= 1) return false;
    this.glide = Math.min(1, this.glide + dt / 3);
    const t = this.glide * this.glide * (3 - 2 * this.glide);
    this.hour = this.from + (this.to - this.from) * t;
    const want = AIR[this.weather];
    const k = 1 - Math.exp(-3.2 * dt);
    for (const name of Object.keys(want) as (keyof Air)[]) this.air[name] += (want[name] - this.air[name]) * (this.glide >= 1 ? 1 : k);
    if (this.glide >= 1) this.from = this.to = this.hour = this.hour % 24;
    this.work();
    return true;
  }

  private lightning(dt: number) {
    const flash = CLIMATE.uFlash;
    flash.value *= Math.exp(-dt * (Math.random() < 0.12 ? 2 : 11));
    if (flash.value < 0.004) flash.value = 0;
    if (this.weather !== 'storm') return;
    this.nextFlash -= dt;
    if (this.nextFlash > 0) return;
    this.nextFlash = Math.random() < 0.3 ? 0.14 : 5 + Math.random() * 13;
    flash.value = 0.45 + Math.random() * 0.55;
    if (this.nextFlash > 1) this.thunder.push(0.6 + Math.random() * 3.5);
  }

  private work() {
    const u = CLIMATE;
    const { air, light } = this;
    const hour = this.hour % 24;
    const sun = sunAt(hour, u.uSkySun.value);
    const height = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(sun.y, -1, 1)));
    let i = 0;
    while (i < KEYS.length - 2 && height > KEYS[i + 1].at) i++;
    const [a, b] = [KEYS[i], KEYS[i + 1]];
    const t = THREE.MathUtils.clamp((height - a.at) / (b.at - a.at), 0, 1);
    const pick = (name: 'zenith' | 'horizon' | 'away' | 'glow' | 'sun' | 'lit' | 'shade' | 'hemiSky' | 'hemiGround') => mixed(a[name], b[name], t);
    const num = (name: 'power' | 'hemi' | 'exposure') => a[name] + (b[name] - a[name]) * t;

    // Under a closed sky everything takes the grey of the clouds
    const shade = pick('shade');
    const heavy = 1 - 0.38 * air.grey * Math.min(1, air.rain * 1.4);
    const dull = (c: number[], much: number) => {
      const cloud = shade.map((v) => v * 0.95 * heavy);
      const mean = (cloud[0] + cloud[1] + cloud[2]) / 3;
      return mixed(c, cloud.map((v) => v * 0.55 + mean * 0.45), much * air.grey);
    };
    u.uSkyZenith.value.fromArray(dull(pick('zenith'), 0.92));
    u.uSkyHorizon.value.fromArray(dull(pick('horizon'), 0.9));
    u.uSkyAway.value.fromArray(dull(pick('away'), 0.9));
    u.uSkyGlow.value.fromArray(pick('glow')).multiplyScalar(1 - 0.93 * air.grey);
    u.uCloudLit.value.fromArray(dull(pick('lit'), 0.94));
    u.uCloudShade.value.fromArray(shade).multiplyScalar(heavy * (1 - 0.3 * air.grey));
    u.uCloudCover.value = air.cover;
    u.uRain.value = air.rain;
    u.uNight.value = 1 - THREE.MathUtils.smoothstep(height, -7, 2.5);
    // Shadows of single clouds show under a clear sky only
    u.uCloudAt.value.z = 0.62 * (1 - air.grey) * THREE.MathUtils.smoothstep(height, 1, 12);

    const down = height < -1.5;
    light.toLight.copy(down ? u.uSkyMoon.value : sun);
    // A sun on the horizon would throw shadows a kilometre long
    if (!down) { light.toLight.y = Math.max(light.toLight.y, 0.085); light.toLight.normalize(); }
    light.sun.fromArray(pick('sun'));
    // One light goes out as the other comes on
    const handover = THREE.MathUtils.smoothstep(Math.abs(height + 1.5), 0.2, 2.5);
    light.power = num('power') * air.sun * handover;
    light.hemiSky.fromArray(pick('hemiSky'));
    light.hemiGround.fromArray(pick('hemiGround')).lerp(light.hemiSky, 0.4 * air.grey);
    light.hemi = num('hemi') * (1 + 0.75 * air.grey * heavy);
    light.exposure = num('exposure') * (1 + 0.12 * air.grey);
    light.near = air.near;
    light.far = air.far;
    light.bounce = Math.min(1.15, (num('power') * air.sun) / 9.2 * 0.82 + light.hemi * 0.26);
    u.uSunLight.value.copy(light.sun).multiplyScalar(light.power / 9.2);

    const h = u.uSkyHorizon.value, w = u.uSkyAway.value;
    // Blend slightly toward the anti-solar horizon for ambient haze (aerial shader lifts it at horizon and mixes scatter toward the sun)
    const dim = 0.94 * (1 - 0.24 * air.grey);
    const haze = graded((h.r * 0.42 + w.r * 0.58) * dim, (h.g * 0.42 + w.g * 0.58) * dim, (h.b * 0.42 + w.b * 0.58) * dim, light.exposure);
    light.haze.setRGB(...haze);
    const g = u.uSkyGlow.value;
    light.scatter.setRGB(...graded(h.r + g.r * 0.34, h.g + g.g * 0.34, h.b + g.b * 0.34, light.exposure));
  }
}
