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
  uSkyZenith: { value: col(0.17, 0.4, 0.92) },
  uSkyHorizon: { value: col(0.95, 1.2, 1.45) },
  /** The horizon with the sun at one's back */
  uSkyAway: { value: col(0.95, 1.2, 1.45) },
  uSkyGlow: { value: col(1.6, 1.4, 1.1) },
  /** Where the sun is, even below the horizon; the lamp in the scene may be the moon */
  uSkySun: { value: new THREE.Vector3(0, 1, 0) },
  uSkyMoon: { value: new THREE.Vector3(0.45, 0.62, 0.64).normalize() },
  /** Colour times brightness of whichever of the two gives the light */
  uSunLight: { value: col(1, 0.93, 0.84) },
  uCloudMap: { value: null as THREE.Texture | null },
  uCloudLit: { value: col(2.2, 2.2, 2.2) },
  uCloudShade: { value: col(0.75, 0.85, 1) },
  /** Share of the sky, 0..1 */
  uCloudCover: { value: 0.3 },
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
vec3 skyBare( vec3 d ) {
	float up = max( d.y, 0.0 );
	float toSun = dot( d, uSkySun );
	vec2 flatWay = d.xz / max( length( d.xz ), 1e-4 );
	float side = 0.5 + 0.5 * dot( flatWay, normalize( uSkySun.xz + 1e-4 ) );
	vec3 rim = mix( uSkyAway, uSkyHorizon, side * side );
	// Most of the change is close to the horizon, where one looks through the most air
	float veil = exp( - up * 5.2 );
	vec3 c = mix( uSkyZenith, rim, veil * 0.86 + 0.14 * exp( - up * 1.6 ) );
	float near = max( toSun, 0.0 );
	float n4 = near * near; n4 *= n4;
	c += uSkyGlow * ( 0.13 * n4 * ( 0.35 + 0.65 * veil ) + 0.34 * pow( near, 36.0 ) + 1.6 * pow( near, 500.0 ) );
	return c * ( 1.0 + uFlash * 6.0 );
}
/** Colour of the clouds, and in w how much of the sky they hide */
vec4 skyClouds( vec3 d ) {
	if ( d.y < 0.012 ) return vec4( 0.0 );
	vec2 at = d.xz / ( d.y + 0.16 ) * 0.17 + uCloudAt.xy;
	vec4 m = texture2D( uCloudMap, at );
	// Finer billows wander over the large ones
	float fine = texture2D( uCloudMap, at * 3.7 + uCloudAt.yx * 1.7 ).g;
	float field = m.r + ( fine - 0.5 ) * 0.22;
	float edge = 1.0 - uCloudCover;
	float body = smoothstep( edge, edge + 0.2, field );
	float thick = smoothstep( edge, edge + 0.55, field );
	// The side towards the sun is bright: compare with the cloud one step that way
	float sunward = texture2D( uCloudMap, at + uSkySun.xz * 0.022 ).r;
	float lit = clamp( 0.72 + ( m.r - sunward ) * 3.4 - thick * 0.5, 0.0, 1.0 );
	float near = max( dot( d, uSkySun ), 0.0 );
	vec3 c = mix( uCloudShade, uCloudLit, lit );
	// A bright rim where the sun is behind
	c += uSkyGlow * pow( near, 9.0 ) * ( 1.0 - thick ) * 0.8;
	c *= 1.0 + uFlash * 5.0;
	// Wisps high up
	float wisp = smoothstep( 0.5, 0.95, m.b ) * 0.35 * ( 1.0 - body );
	c = mix( c, uCloudLit, wisp / max( wisp + body, 1e-3 ) );
	return vec4( c, clamp( body * 0.96 + wisp, 0.0, 1.0 ) * smoothstep( 0.012, 0.13, d.y ) );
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
    at: -14, zenith: [0.006, 0.01, 0.026], horizon: [0.03, 0.036, 0.058], away: [0.03, 0.036, 0.058], glow: [0, 0, 0],
    sun: [0.55, 0.7, 1], power: 0.42, lit: [0.05, 0.058, 0.082], shade: [0.012, 0.015, 0.026],
    hemiSky: [0.45, 0.6, 1], hemiGround: [0.35, 0.36, 0.45], hemi: 0.11, exposure: 1.35,
  },
  {
    at: -6, zenith: [0.035, 0.06, 0.17], horizon: [0.5, 0.29, 0.24], away: [0.11, 0.12, 0.23], glow: [0.9, 0.32, 0.12],
    sun: [0.6, 0.7, 1], power: 0.25, lit: [0.42, 0.2, 0.2], shade: [0.09, 0.085, 0.14],
    hemiSky: [0.55, 0.62, 1], hemiGround: [0.5, 0.42, 0.42], hemi: 0.42, exposure: 1.3,
  },
  {
    at: 0.5, zenith: [0.07, 0.15, 0.44], horizon: [2.2, 0.72, 0.2], away: [0.46, 0.36, 0.52], glow: [5.5, 1.6, 0.35],
    sun: [1, 0.42, 0.16], power: 2.4, lit: [3.2, 0.95, 0.4], shade: [0.3, 0.2, 0.32],
    hemiSky: [0.75, 0.75, 1], hemiGround: [0.75, 0.55, 0.42], hemi: 0.7, exposure: 1.12,
  },
  {
    at: 10, zenith: [0.1, 0.27, 0.72], horizon: [2.3, 1.25, 0.5], away: [0.72, 0.72, 0.9], glow: [5.2, 2.5, 0.8],
    sun: [1, 0.62, 0.28], power: 10.5, lit: [3.6, 2.1, 1.05], shade: [0.62, 0.55, 0.7],
    hemiSky: [0.8, 0.84, 0.95], hemiGround: [0.75, 0.58, 0.42], hemi: 0.8, exposure: 0.98,
  },
  {
    at: 34, zenith: [0.14, 0.36, 0.86], horizon: [0.92, 1.2, 1.5], away: [0.86, 1.14, 1.46], glow: [1.7, 1.5, 1.15],
    sun: [1, 0.855, 0.672], power: 9.2, lit: [2.5, 2.45, 2.35], shade: [0.8, 0.9, 1.06],
    hemiSky: [0.716, 0.737, 0.761], hemiGround: [0.462, 0.323, 0.188], hemi: 0.85, exposure: 0.95,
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
  clear: { cover: 0.36, rain: 0, sun: 1, grey: 0, near: 1, far: 1, wind: 1 },
  mist: { cover: 0.6, rain: 0, sun: 0.42, grey: 0.5, near: 0.0, far: 0.05, wind: 0.5 },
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
  const out = [1.6605 * u - 0.5876 * v - 0.0728 * w, -0.1246 * u + 1.1329 * v - 0.0083 * w, -0.0182 * u - 0.1006 * v + 1.1187 * w].map((c) => Math.min(1, Math.max(0, c)) ** 1.38 * 1.24);
  const grey = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
  return out.map((c) => Math.min(1, Math.max(0, grey + (c - grey) * 1.3))) as [number, number, number];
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
    light.bounce = Math.min(1.1, (num('power') * air.sun) / 9.2 * 0.8 + light.hemi * 0.24);
    u.uSunLight.value.copy(light.sun).multiplyScalar(light.power / 9.2);

    const h = u.uSkyHorizon.value, w = u.uSkyAway.value;
    // As dark as the clouds that hang down to the horizon
    const dim = 0.5 * (1 - 0.24 * air.grey);
    const haze = graded((h.r + w.r) * dim, (h.g + w.g) * dim, (h.b + w.b) * dim, light.exposure);
    light.haze.setRGB(...haze);
    const g = u.uSkyGlow.value;
    light.scatter.setRGB(...graded(h.r + g.r * 0.3, h.g + g.g * 0.3, h.b + g.b * 0.3, light.exposure));
  }
}
