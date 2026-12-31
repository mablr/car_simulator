import * as THREE from 'three';
import { wake } from './awake';
import { airAhead, airView, skyLight, sunThrough, VIEW_H, VIEW_W } from './atmosphere';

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

/** The sky without its clouds, small: from the sun round to its opposite, and from the horizon up. Written by Climate. */
const VIEW = new Uint16Array(VIEW_W * VIEW_H * 4);
const viewMap = new THREE.DataTexture(VIEW, VIEW_W, VIEW_H, THREE.RGBAFormat, THREE.HalfFloatType);
viewMap.minFilter = viewMap.magFilter = THREE.LinearFilter;

/** Clouds stand on a field that repeats after this many metres, which nobody sees; and where their middle hangs, m up */
export const CLOUD_TILE = 24000, CLOUD_HIGH = 1350;
/** From the first thin edge of a cloud to its full depth, as a share of the field */
export const CLOUD_EDGE = 0.32;
/**
 * GLSL for how much of a low cloud stands over a spot, 0..1 each, from red and green of uCloudMap: first any of it, then what
 * is broad. The shadow is their product, as torn wisps are half clear and throw hardly any.
 */
export const cloudOver = (look: string, cover: string) => `smoothstep( vec2( 1.0, 0.97 ) - ${cover}, vec2( ${(1 + CLOUD_EDGE).toFixed(2)}, 1.22 ) - ${cover}, ${look} )`;
/** Shared by the sky, the water, the ground and the cars */
export const CLIMATE = {
  /** Straight up, and along the horizon: towards the sun, across, and away from it */
  uSkyZenith: { value: col(0.11, 0.33, 0.9) },
  uSkyHorizon: { value: col(0.96, 1.24, 1.56) },
  uSkySide: { value: col(0.9, 1.2, 1.53) },
  uSkyAway: { value: col(0.86, 1.15, 1.5) },
  /** Dust lit by the sun: right in front of it, and down at the horizon, where there is most of it */
  uSkyGlow: { value: col(2.1, 1.82, 1.35) },
  uSkyDust: { value: col(2.1, 1.82, 1.35) },
  uSkyView: { value: viewMap as THREE.Texture | null },
  /** How thick the weather hangs over the horizon */
  uSkyVeil: { value: 0 },
  /** The disc of the sun */
  uSunDisc: { value: col(80, 70, 60) },
  /** Where the sun is, even below the horizon; the lamp in the scene may be the moon */
  uSkySun: { value: new THREE.Vector3(0, 1, 0) },
  uSkyMoon: { value: new THREE.Vector3(0.45, 0.62, 0.64).normalize() },
  /** Colour times brightness of whichever of the two gives the light */
  uSunLight: { value: col(1, 0.93, 0.84) },
  /** Red: where low clouds stand; it is dark below where it exceeds 1 - uCloudCover. Green: how broad and tall. Blue, alpha: ice clouds */
  uCloudMap: { value: null as THREE.Texture | null },
  /** All clouds as seen from the ground, two pictures side by side: the older one goes as the newer comes */
  uCloudDome: { value: null as THREE.Texture | null },
  /** How far each of the two has drifted since it was taken, against its height */
  uCloudShift: { value: new THREE.Vector4() },
  /** Which side is newer, and how much of it shows; one over the dots of a side */
  uCloudMix: { value: new THREE.Vector3(0, 1, 1 / 1024) },
  /** What lights them, and how bright: straight, and from all around */
  uCloudLamp: { value: new THREE.Vector3(0, 1, 0) },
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
  /** Which way the last lightning struck */
  uFlashAt: { value: new THREE.Vector3(0.6, 0.35, 0.7).normalize() },
  /** The brightest electric arc: where, and how bright; w is 0 without any, and below 0 for sparks */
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

/** What a shader with SKY_PARS needs */
export const SKY_UNIFORMS = {
  uSkyHorizon: CLIMATE.uSkyHorizon, uSkySide: CLIMATE.uSkySide, uSkyAway: CLIMATE.uSkyAway, uSkyDust: CLIMATE.uSkyDust, uSkySun: CLIMATE.uSkySun, uSkyView: CLIMATE.uSkyView, uSkyVeil: CLIMATE.uSkyVeil,
  uCloudDome: CLIMATE.uCloudDome, uCloudShift: CLIMATE.uCloudShift, uCloudMix: CLIMATE.uCloudMix, uCloudLamp: CLIMATE.uCloudLamp, uCloudLit: CLIMATE.uCloudLit, uCloudShade: CLIMATE.uCloudShade,
  uFlash: CLIMATE.uFlash, uFlashAt: CLIMATE.uFlashAt,
};

/** The sky without its clouds, and with them. Used by the dome and by everything that mirrors it: one look for the air, one for all clouds. */
export const SKY_PARS = /* glsl */ `
uniform vec3 uSkyHorizon, uSkySide, uSkyAway, uSkyDust, uSkySun, uCloudLamp, uCloudLit, uCloudShade, uCloudMix, uFlashAt;
uniform vec4 uCloudShift;
uniform float uFlash, uSkyVeil;
uniform sampler2D uSkyView, uCloudDome;
/** Peak-normalized Henyey-Greenstein phase function (1.0 at cosT = 1.0) */
float skyHg( float cosT, float g ) {
	float o = 1.0 - g;
	float den = max( 1.0 + g * g - 2.0 * g * cosT, 1e-4 );
	return ( o * o * o ) / ( den * sqrt( den ) );
}
/** Dust throws light forwards: fine dust widely, coarse grains hardly aside. throughAir() has the same. */
float skyDust( float toSun ) { return 0.45 * skyHg( toSun, 0.72 ) + 0.55 * skyHg( toSun, 0.92 ); }
float skyRound( vec3 d ) { return dot( d.xz / max( length( d.xz ), 1e-4 ), uSkySun.xz / max( length( uSkySun.xz ), 1e-4 ) ); }
/** The horizon round about, which is also the colour of the air before far things */
vec3 skyRing( float c, float toSun ) {
	return uSkySide + 0.5 * c * ( uSkyHorizon - uSkyAway + c * ( uSkyHorizon + uSkyAway - 2.0 * uSkySide ) ) + uSkyDust * skyDust( toSun );
}
vec3 skyBare( vec3 d ) {
	float c = skyRound( d ), toSun = dot( d, uSkySun );
	vec2 at = vec2( sqrt( max( 0.5 - 0.5 * c, 0.0 ) ), sqrt( clamp( d.y, 0.0, 1.0 ) ) );
	vec4 seen = textureLod( uSkyView, at * vec2( ${((VIEW_W - 1) / VIEW_W).toFixed(6)}, ${((VIEW_H - 1) / VIEW_H).toFixed(6)} ) + vec2( ${(0.5 / VIEW_W).toFixed(6)}, ${(0.5 / VIEW_H).toFixed(6)} ), 0.0 );
	vec3 light = seen.rgb + uSkyDust * ( seen.a * skyDust( toSun ) );
	// Below the horizon only mirrors look: the ground there
	light *= mix( vec3( 1.0 ), vec3( 0.55, 0.51, 0.48 ), smoothstep( 0.0, -0.28, d.y ) );
	return light + uFlash * vec3( 0.3, 0.34, 0.46 );
}
vec4 skyCloudsOn( vec3 d, float side, vec2 shift ) {
	vec2 p = d.xz + shift * d.y;
	p /= abs( p.x ) + abs( p.y ) + d.y;
	vec2 at = clamp( vec2( p.x + p.y, p.x - p.y ) * 0.5 + 0.5, 0.5 * uCloudMix.z, 1.0 - 0.5 * uCloudMix.z );
	return textureLod( uCloudDome, vec2( ( at.x + side ) * 0.5, at.y ), 0.0 );
}
/** Clouds, lit; w = how much of the sky they hide. The picture only knows how much light finds its way; its colour comes from here. */
vec4 skyClouds( vec3 d ) {
	if ( d.y < 0.004 ) return vec4( 0.0 );
	vec4 k = skyCloudsOn( d, uCloudMix.x, uCloudShift.xy );
	if ( uCloudMix.y < 1.0 ) k = mix( skyCloudsOn( d, 1.0 - uCloudMix.x, uCloudShift.zw ), k, uCloudMix.y );
	// Written down as roots, for finer steps in the dark
	k *= k;
	if ( k.a < 0.002 ) return vec4( 0.0 );
	float toSun = dot( d, uCloudLamp );
	// Once scattered light keeps its way, and what goes round and round inside forgets it
	float phase = 0.5 + 3.2 * skyHg( toSun, 0.86 ) + 0.75 * skyHg( toSun, 0.45 ) + 0.12 * toSun * toSun;
	vec3 light = uCloudLit * ( k.r * phase + k.g ) + uCloudShade * k.b;
	// Lightning shines out of the thick of it, near where it struck
	light += vec3( 5.5, 6.2, 8.5 ) * uFlash * k.a * ( 0.04 + 0.9 * skyHg( dot( d, uFlashAt ), 0.8 ) * ( 0.3 + 0.7 * k.b ) );
	// The air in front of far ones
	float clear = exp( - 0.045 / d.y );
	return vec4( light / k.a, k.a * clear );
}
/** What rain and mist leave to see near the horizon */
vec3 skyVeiled( vec3 light, vec3 d ) {
	if ( uSkyVeil <= 0.0 ) return light;
	return mix( skyRing( skyRound( d ), dot( d, uSkySun ) ) + uFlash * vec3( 0.3, 0.34, 0.46 ), light, exp( - uSkyVeil / ( max( d.y, 0.0 ) + 0.02 ) ) );
}
vec3 skyFull( vec3 d ) {
	vec3 c = skyBare( d );
	vec4 k = skyClouds( d );
	return skyVeiled( mix( c, k.rgb, k.a ), d );
}
`;

/**
 * What the air does not say: how far the eye opens. The light of day and night differ a million times, those of the game
 * thirty times, so at each height of the sun, degrees, the same air is shown at another strength. Mixed in between.
 */
interface Key {
  at: number;
  /** The sun as the air has it: the last hour of light comes a little early */
  low: number;
  /** Brightness of the sky against the air under a sun of 1 */
  sky: number;
  power: number; hemi: number; exposure: number;
  /** Brightness of clouds in the sun, and in the shade */
  lit: number; shade: number;
}
const KEYS: Key[] = [
  { at: -14, low: -14, sky: 2500, power: 0.46, hemi: 0.13, exposure: 1.36, lit: 0.09, shade: 0.02 },
  { at: -6, low: -6, sky: 1500, power: 0.3, hemi: 0.38, exposure: 1.3, lit: 0.3, shade: 0.09 },
  { at: -2.5, low: -2.5, sky: 190, power: 0.45, hemi: 0.56, exposure: 1.22, lit: 1.1, shade: 0.16 },
  { at: 1.5, low: 1.5, sky: 46, power: 4.2, hemi: 0.68, exposure: 1.08, lit: 2, shade: 0.26 },
  { at: 11, low: 5, sky: 27, power: 11.4, hemi: 0.74, exposure: 0.98, lit: 2.9, shade: 0.5 },
  { at: 34, low: 34, sky: 22, power: 9.8, hemi: 0.84, exposure: 0.95, lit: 2.9, shade: 0.82 },
  { at: 48, low: 48, sky: 22, power: 9.8, hemi: 0.84, exposure: 0.95, lit: 2.9, shade: 0.82 },
];

/** Colour of night: eyes hardly see red in moonlight */
const MOONLIT = [0.62, 0.78, 1.12];
/** The lamps of the towns around, in the air above them */
const TOWN = [1, 0.6, 0.3];

const luma = (c: ArrayLike<number>) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** The same colour, as bright as asked, and nearer to grey by `pale` */
const tuned = (c: number[], bright: number, pale = 0) => { const l = luma(c) || 1; return c.map((v) => (v / l * (1 - pale) + pale) * bright); };

/** Heights of the sun, degrees, for which the air is worked out */
const AIRS = [-14, -9, -6, -4, -2.5, -1, 0, 1.5, 3.5, 6, 11, 20, 34, 48];

/** Direction to the sun. At half past ten it stands where it always stood in this game. */
export function sunAt(hour: number, out: THREE.Vector3) {
  const day = Math.sin((Math.PI * (hour - 6)) / 14);
  const elevation = hour > 6 && hour < 20 ? 47.2 * day : -14 * Math.min(1, Math.abs(hour < 13 ? 6 - hour : hour - 20) / 1.1);
  const azimuth = 125 - (hour - 10.5) * 7;
  return out.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth));
}

/** What a weather asks for */
interface Air { cover: number; rain: number; /** How much of the sun gets through */ sun: number; /** Grey over everything, 0..1 */ grey: number; near: number; far: number; wind: number; /** How thick it hangs over the horizon of the sky */ veil: number }
const AIR: Record<Weather, Air> = {
  clear: { cover: 0.42, rain: 0, sun: 1, grey: 0, near: 1, far: 1, wind: 1, veil: 0 },
  mist: { cover: 0.58, rain: 0, sun: 0.46, grey: 0.46, near: 0.0, far: 0.055, wind: 0.5, veil: 1.15 },
  rain: { cover: 1.04, rain: 0.62, sun: 0.1, grey: 0.86, near: 0.03, far: 0.2, wind: 1.6, veil: 0.1 },
  storm: { cover: 1.12, rain: 1, sun: 0.03, grey: 1, near: 0.015, far: 0.12, wind: 2.6, veil: 0.12 },
};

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
    exposure: 0.95, near: 1, far: 1, bounce: 1,
  };
  private readonly air: Air;
  private from = 0;
  private to = 0;
  private glide = 1;
  /** Seconds to the next flash, and the strength of the one that fades */
  private nextFlash = 6;
  /** Strikes since the last look: seconds until each is heard */
  readonly thunder: number[] = [];
  /** How many heights of the sun are worked out by now, and whether lamps of a town light the night */
  private aired = 0;
  private town = 0.35;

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

  /** The map has street lamps, which light the air. Unless it is told before the sky is first drawn, all of that is painted over twice while the first pictures are shown. */
  lampsAhead() {
    if (this.town === 1) return;
    this.town = 1;
    this.work();
  }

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
    const drift = (8 / CLOUD_TILE) * this.air.wind * dt;
    // Both the clouds and the ice far above, which goes two and a half fields for each of theirs, are back where they were after two
    u.uCloudAt.value.x = (u.uCloudAt.value.x + drift) % 2;
    u.uCloudAt.value.y = (u.uCloudAt.value.y + drift * 0.45) % 2;
    // The ground is soaked within seconds, and dries slowly
    const wet = u.uWet.value;
    const soak = this.air.rain > 0.05 ? 1 : 0;
    u.uWet.value = soak > wet ? Math.min(1, wet + dt / 7) : Math.max(soak, wet - dt / 90);
    this.lightning(dt);
    // The air at other hours, a little of it each frame, so that none has to be waited for once the hour changes
    if (this.aired < AIRS.length && airAhead(AIRS[this.aired], 4)) this.aired++;
    const town = u.uLampBox.value.z > 0 ? 1 : 0.35;
    if (this.glide >= 1) {
      if (town === this.town) return false;
      this.town = town;
      this.work();
      return true;
    }
    this.town = town;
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
    const way = Math.random() * 2 * Math.PI;
    CLIMATE.uFlashAt.value.set(Math.cos(way), 0.12 + Math.random() * 0.5, Math.sin(way)).normalize();
    if (this.nextFlash > 1) this.thunder.push(0.6 + Math.random() * 3.5);
  }

  private work() {
    const u = CLIMATE;
    const { air, light } = this;
    const sun = sunAt(this.hour % 24, u.uSkySun.value);
    wake(this.hour);
    const { smoothstep, clamp } = THREE.MathUtils;
    const height = THREE.MathUtils.radToDeg(Math.asin(clamp(sun.y, -1, 1)));
    let i = 0;
    while (i < KEYS.length - 2 && height > KEYS[i + 1].at) i++;
    const t = clamp((height - KEYS[i].at) / (KEYS[i + 1].at - KEYS[i].at), 0, 1);
    const num = (name: keyof Key) => KEYS[i][name] + (KEYS[i + 1][name] - KEYS[i][name]) * t;
    const low = num('low'), strong = Math.exp(Math.log(KEYS[i].sky) * (1 - t) + Math.log(KEYS[i + 1].sky) * t);
    let k = 0;
    while (k < AIRS.length - 2 && low > AIRS[k + 1]) k++;
    const between = clamp((low - AIRS[k]) / (AIRS[k + 1] - AIRS[k]), 0, 1);
    const a = airView(AIRS[k]), b = airView(AIRS[k + 1]), ga = strong * (1 - between), gb = strong * between;
    const both = (name: 'dust' | 'around' | 'mean') => a[name].map((v, c) => v * ga + b[name][c] * gb);
    const rad = Math.PI / 180;

    // Under a closed sky everything takes the grey of the clouds
    const { grey } = air, heavy = 1 - 0.5 * grey * air.rain;
    const night = 1 - smoothstep(height, -13, -4);
    const mean = both('mean'), moon = moonlitSky();
    for (let c = 0; c < 3; c++) mean[c] += moon[Math.floor(VIEW_H * 0.7) * 3 + c] * night;
    const shade = tuned(mean, num('shade') * heavy, 0.42 + 0.34 * grey);
    // From below, the lamps of the town light the clouds
    for (let c = 0; c < 3; c++) shade[c] += TOWN[c] * 0.012 * night * this.town;
    const dull = tuned(shade, luma(shade), 0.35);

    // The picture of the sky, and the horizon in three directions, from which skyRing() and the haze draw all of it
    const clear = 1 - 0.92 * grey, at = (row: number, column: number, c: number) => {
      const n = (row * VIEW_W + column) * 4 + c;
      return a.dots[n] * ga + b.dots[n] * gb;
    };
    const lamps = (row: number, c: number) => night * (moon[row * 3 + c] + TOWN[c] * 0.05 * this.town * Math.exp(-7 * (row / (VIEW_H - 1)) ** 2));
    const rim = (u1: number) => {
      const x = u1 * (VIEW_W - 1), n = Math.min(Math.floor(x), VIEW_W - 2), f = x - n;
      return [0, 1, 2].map((c) => (at(0, n, c) * (1 - f) + at(0, n + 1, c) * f + lamps(0, c)) * clear + dull[c] * (1 - clear));
    };
    const ahead = rim(0), side = rim(Math.SQRT1_2), away = rim(1);
    for (let j = 0, n = 0; j < VIEW_H; j++) {
      const up = (j / (VIEW_H - 1)) ** 2, edge = 1 - smoothstep(up, 0.0005, 0.03);
      for (let q = 0; q < VIEW_W; q++, n += 4) {
        const along = 1 - 2 * (q / (VIEW_W - 1)) ** 2;
        for (let c = 0; c < 3; c++) {
          const ring = side[c] + 0.5 * along * (ahead[c] - away[c] + along * (ahead[c] + away[c] - 2 * side[c]));
          const sky = (a.dots[n + c] * ga + b.dots[n + c] * gb + lamps(j, c)) * clear + dull[c] * (1 - clear);
          VIEW[n + c] = THREE.DataUtils.toHalfFloat(sky + (Math.max(ring, 0) - sky) * edge);
        }
        const dust = (a.dots[n + 3] * ga * luma(a.dust) + b.dots[n + 3] * gb * luma(b.dust)) / Math.max(1e-9, ga * luma(a.dust) + gb * luma(b.dust));
        VIEW[n + 3] = THREE.DataUtils.toHalfFloat(dust + (1 - dust) * edge);
      }
    }
    viewMap.needsUpdate = true;
    u.uSkyHorizon.value.fromArray(ahead);
    u.uSkySide.value.fromArray(side);
    u.uSkyAway.value.fromArray(away);
    u.uSkyZenith.value.fromArray([0, 1, 2].map((c) => (at(VIEW_H - 1, 0, c) + lamps(VIEW_H - 1, c)) * clear + dull[c] * (1 - clear)));
    const open = Math.max(0.03, 1 - 1.08 * grey);
    // How much more light dust throws straight on than all round; the glare in the eye comes on top, from the lens
    u.uSkyDust.value.fromArray(both('dust')).multiplyScalar(2.8 * open);
    const around = both('around');
    u.uSkyGlow.value.fromArray(tuned(around, Math.min(luma(around) * 8, 3.6) * open));
    u.uSkyVeil.value = air.veil;

    const down = height < -1.5;
    light.toLight.copy(down ? u.uSkyMoon.value : sun);
    // A sun on the horizon would throw shadows a kilometre long
    if (!down) { light.toLight.y = Math.max(light.toLight.y, 0.085); light.toLight.normalize(); }
    const through = sunThrough(0, Math.sin((Math.max(low, 0) + 0.8) * rad));
    const shown = down ? sunThrough(0, u.uSkyMoon.value.y).map((v, c) => v * MOONLIT[c]) : tuned(through, luma(through), 0.06);
    light.sun.fromArray(shown).multiplyScalar(1 / Math.max(...shown));
    // One light goes out as the other comes on
    const handover = smoothstep(Math.abs(height + 1.5), 0.2, 2.5);
    // The little that a closed sky lets through of the moon is spread all over; what is left of it would gleam blue on wet roads
    light.power = num('power') * (down ? air.sun ** 3 : air.sun) * handover;
    u.uSunDisc.value.fromArray(tuned(through, 110 * smoothstep(height, -1.2, 1.5) * open * open));

    // Clouds stand higher, and still see the sun a while after it has set for us. Later the moon lights them.
    const byMoon = height < -8;
    u.uCloudLamp.value.copy(byMoon ? u.uSkyMoon.value : sun);
    const onClouds = byMoon ? shown : sunThrough(2 + Math.max(0, 1 - low) * 3.2, Math.sin(low * rad));
    // The last red ray leaves them gently, however bright the eye would have it
    const reached = smoothstep(luma(onClouds), 0, 0.08);
    u.uCloudLit.value.fromArray(tuned(onClouds, num('lit') * clear * reached * smoothstep(Math.abs(height + 8), 0, 2), 0.05));
    u.uCloudShade.value.fromArray(shade);
    u.uCloudCover.value = air.cover;
    u.uRain.value = air.rain;
    u.uNight.value = 1 - smoothstep(height, -7, 2.5);
    // Shadows of single clouds show under a clear sky only; a low sun shines in below them
    u.uCloudAt.value.z = 0.72 * (1 - grey) * smoothstep(height, 4, 30);

    const from = tuned(mean, 1, 0.42 + 0.34 * grey), top = Math.max(...from);
    light.hemiSky.fromArray(from.map((v) => (v / top) * 0.55 + 0.45));
    // Sand and stone, lit by both
    const lit = [0.5, 0.42, 0.32].map((v, c) => v * (light.sun.toArray()[c] * light.power * Math.max(light.toLight.y, 0.25) + mean[c] * 3));
    light.hemiGround.fromArray(tuned(lit, 0.42)).lerp(light.hemiSky, 0.4 * grey);
    // Clouds hang low over the lamps of the land and give their light back, so that a wet night is not blacker than a clear one, moon and all
    light.hemi = num('hemi') * (1 + 0.75 * grey * heavy) + 0.22 * night * grey;
    light.exposure = num('exposure') * (1 + 0.12 * grey);
    light.near = air.near;
    light.far = air.far;
    light.bounce = Math.min(1.15, (num('power') * air.sun) / 9.2 * 0.82 + light.hemi * 0.26);
    u.uSunLight.value.copy(light.sun).multiplyScalar(light.power / 9.2);
  }
}

let moonRows: Float32Array | undefined;
/** The sky under the moon, by height over the horizon: the same air again, with a little of its own glow */
function moonlitSky() {
  if (moonRows) return moonRows;
  moonRows = new Float32Array(VIEW_H * 3);
  const o = [0, 0, 0, 0, 0, 0], sun = CLIMATE.uSkyMoon.value.y;
  for (let j = 0; j < VIEW_H; j++) {
    const up = (j / (VIEW_H - 1)) ** 2;
    skyLight(sun, up, 0, o);
    // Blue light from far down the air has long been lost on its way
    for (let c = 0; c < 3; c++) moonRows[j * 3 + c] = (o[c] + o[3 + c] * 0.08) * MOONLIT[c] * 0.5 + [0.0012, 0.0018, 0.0024][c];
  }
  return moonRows;
}
