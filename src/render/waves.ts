import { stream } from '../random';
import type { WaterBody } from '../world/kit';

const TURN = 2 * Math.PI;
const G = 9.81;

/**
 * Sides of the three squares of water that are worked out, m. Each repeats, but no two of them after the same distance,
 * and they lie turned against each other: together they never show the same sea twice.
 */
export const TILES = { sea: [131.3, 37.9, 9.17], river: [38.3, 11.9, 3.37] } as const;
/** How far each square is turned, rad */
export const TURNED = [0, 0.63, 1.31] as const;
/** Longest and shortest wave in each square, m */
const BANDS = { sea: [[88, 5.2], [5.2, 1.5], [1.5, 0.4]], river: [[13, 1.9], [1.9, 0.56], [0.56, 0.14]] } as const;
/** Trains of waves in each square */
export const COUNTS = [34, 30, 26] as const;
/** Long swell from storms far away, that comes in whatever the wind does here. Whole waves across the first square, and height, m */
const SWELL = [[1, 1, 0.1], [0, 2, 0.055], [2, 1, 0.045]] as const;
/** Water that is not very deep slows the longest waves, m */
const DEPTH = { sea: 9, river: 5 } as const;
/** Where the wind blows to */
export const WIND = 0.6;
/** How far crests are pulled together: 0 a sine, 1 all the way water goes */
export const CHOP = 0.9;

export interface Train {
  /** Which square, and whole waves across it */
  tile: number; kx: number; kz: number;
  /** The way it runs in the world */
  dx: number; dz: number;
  /** 1/m */
  k: number;
  /** m, from the middle to the crest */
  height: number;
  phase: number;
  /** rad/s */
  speed: number;
  /** Share of all wave numbers it stands for, 1/m; 0 for swell */
  band: number;
}

/** m/s of wind over the water, and how far it has blown over it, m */
export function windOver(kind: WaterBody['kind'], wind: number) {
  return kind === 'sea' ? { speed: 2 + 5 * wind, fetch: 45000 } : { speed: 1.2 + 2.2 * wind, fetch: 500 };
}

/**
 * Energy of the waves of one length: the JONSWAP spectrum, measured in the North Sea, with the share that waves lose
 * where the water is not deep (TMA). In m² for each 1/m of wave number.
 */
export function energy(k: number, kind: WaterBody['kind'], wind: number) {
  const { speed, fetch } = windOver(kind, wind);
  const depth = DEPTH[kind];
  const far = (G * fetch) / speed ** 2;
  const alpha = 0.076 * far ** -0.22;
  const peak = TURN * 3.5 * (G / speed) * far ** -0.33;
  const still = Math.tanh(k * depth);
  const w = Math.sqrt(G * k * still);
  const wide = w <= peak ? 0.07 : 0.09;
  const sharp = 3.3 ** Math.exp(-((w - peak) ** 2) / (2 * wide ** 2 * peak ** 2));
  const deep = w * Math.sqrt(depth / G);
  const shallow = deep <= 1 ? 0.5 * deep * deep : deep < 2 ? 1 - 0.5 * (2 - deep) ** 2 : 1;
  const s = alpha * G * G * w ** -5 * Math.exp(-1.25 * (peak / w) ** 4) * sharp * shallow;
  // From the frequency to the wave number
  return (s * (G * still + G * k * depth * (1 - still * still))) / (2 * w);
}

/**
 * Wind waves as an oceanographer adds them up: many trains of different lengths, each running at the speed the water
 * gives its length (long ones overtake short ones). So the surface never repeats in time, and three small pictures of
 * it serve the whole sea.
 */
export function waveTrains(kind: WaterBody['kind'], random: () => number = stream(`waves ${kind}`)) {
  const trains: Train[] = [];
  const add = (tile: number, kx: number, kz: number, height: number, band: number) => {
    const c = Math.cos(TURNED[tile]), s = Math.sin(TURNED[tile]);
    const n = Math.hypot(kx, kz);
    const k = (TURN * n) / TILES[kind][tile];
    trains.push({ tile, kx, kz, dx: (kx * c - kz * s) / n, dz: (kx * s + kz * c) / n, k, height, phase: random() * TURN, speed: Math.sqrt(G * k * Math.tanh(k * DEPTH[kind])), band });
  };
  if (kind === 'sea') for (const [kx, kz, height] of SWELL) add(0, kx, kz, height, 0);
  BANDS[kind].forEach(([long, short], tile) => {
    const many = COUNTS[tile] - (tile || kind !== 'sea' ? 0 : SWELL.length);
    for (let i = 0; i < many; i++) {
      const from = (TURN / long) * (long / short) ** (i / many), to = (TURN / long) * (long / short) ** ((i + 1) / many);
      const k = from + (to - from) * random();
      // Long waves run with the wind; the short ones go almost every way. Steps of the golden section leave no way out.
      const u = ((i * 0.61803 + 0.31) % 1) * 2 - 1;
      const spread = Math.sign(u) * Math.abs(u) ** 1.5 * (kind === 'river' ? 2.6 : 0.95 + 0.65 * (tile + i / many));
      const n = (k * TILES[kind][tile]) / TURN;
      const way = WIND + spread - TURNED[tile];
      const [kx, kz] = [Math.round(n * Math.cos(way)), Math.round(n * Math.sin(way))];
      if (kx || kz) add(tile, kx, kz, 0, to - from);
    }
  });
  return raise(trains, kind, 1);
}

/** Gives the trains the heights a wind raises. @param wind 1 is a breeze */
export function raise(trains: Train[], kind: WaterBody['kind'], wind: number) {
  for (const t of trains) if (t.band) t.height = Math.sqrt(2 * energy(t.k, kind, wind) * t.band);
  return trains;
}

/**
 * The surface as both sides know it: the graphics chip draws it, and boats and a car afloat ride on it. What is in the
 * shader is here once more, line by line; keep the two alike.
 */
export class Waves {
  readonly trains: Train[];
  /** Those that lift anything, the highest first; ripples only bend the light */
  private readonly lifting: Train[];
  /** The same in a row, for speed: wave numbers along x and z, how far to and fro along x and z, height, and where it stands now */
  private readonly row: Float64Array;
  /** Which moment the row is for */
  private now = NaN;
  /** So many of them do all but a hundredth of the moving to and fro */
  private strong = 0;
  clock = 0;
  /** How rough it is; 1 in a breeze */
  rough = 1;
  private raised = 1;

  constructor(readonly body: WaterBody) {
    this.trains = waveTrains(body.kind);
    this.lifting = this.trains.filter((t) => t.tile < 2);
    this.row = new Float64Array(this.lifting.length * 6);
    this.sort();
  }

  /** The wind freshens or drops, and the sea follows. @returns whether the heights changed */
  blow(wind: number, dt: number) {
    const { kind } = this.body;
    this.rough += ((kind === 'sea' ? 0.55 + 0.45 * wind : 0.7 + 0.3 * wind) - this.rough) * Math.min(1, dt);
    const now = kind === 'sea' ? (this.rough - 0.55) / 0.45 : (this.rough - 0.7) / 0.3;
    if (Math.abs(now - this.raised) < 0.01) return false;
    raise(this.trains, kind, (this.raised = now));
    this.sort();
    return true;
  }

  private sort() {
    const { lifting, row } = this;
    lifting.sort((a, b) => b.height - a.height);
    let all = 0, sum = 0;
    for (const t of lifting) all += t.height ** 2;
    this.strong = 0;
    for (let i = 0; i < lifting.length; i++) {
      const t = lifting[i];
      row[i * 6] = t.k * t.dx;
      row[i * 6 + 1] = t.k * t.dz;
      row[i * 6 + 2] = t.dx * t.height * CHOP;
      row[i * 6 + 3] = t.dz * t.height * CHOP;
      row[i * 6 + 4] = t.height;
      if (sum < 0.99 * all) this.strong = i + 1;
      sum += t.height ** 2;
    }
    this.now = NaN;
  }

  /** How deep it is when it lies still, m; below zero on land */
  depthAt(x: number, z: number) {
    const { bed, level } = this.body;
    if (!bed) return 5;
    const { heights, columns, step } = bed;
    const rows = heights.length / columns;
    const u = (x - bed.x0) / step, v = (z - bed.z0) / step;
    if (u <= -0.5 || v <= -0.5 || u >= columns - 0.5 || v >= rows - 0.5) return 8;
    const i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j;
    let sum = 0;
    for (let b = -1; b <= 2; b++) {
      const q = Math.min(rows - 1, Math.max(0, j + b)) * columns, w = spline(b, g);
      for (let a = -1; a <= 2; a++) sum += w * spline(a, f) * Math.max(-30, Math.min(30, heights[q + Math.min(columns - 1, Math.max(0, i + a))] - level));
    }
    return -sum;
  }

  /** Swell that rolls onto the beach. @returns m */
  private breaker(x: number, z: number, depth: number) {
    if (this.body.kind !== 'sea' || depth > 4.2 || depth < 0) return 0;
    const phase = (Math.sqrt(depth) * 6.6 + this.clock * 0.85 + front(x, z)) / 6.2832;
    const beat = Math.floor(phase), way = phase - beat;
    const set = 0.6 + 0.25 * Math.sin(beat * 2.4 + x * 0.011 + z * 0.013) + 0.18 * Math.sin(beat * 1.7 + x * 0.047 - z * 0.039);
    const crest = way < 0.16 ? smooth(0, 0.16, way) : Math.exp(-(way - 0.16) * 6.5) * smooth(1, 0.7, way);
    return crest * 0.62 * set * smooth(0.02, 0.5, depth) * smooth(4.2, 1.4, depth) * this.rough;
  }

  /** How far the last of a wave lifts the edge of the water, m */
  private runUp(x: number, z: number) {
    const high = 0.1 * (1 + 0.35 * Math.sin(this.clock * 0.17 + x * 0.031 + z * 0.023));
    return (0.06 + high * Math.sin(this.clock * 0.85 + front(x, z) + 1.2)) * this.rough;
  }

  /** Height of the surface over a spot of the world, m above the level */
  heightAt(x: number, z: number) {
    const { clock, lifting, row, strong } = this;
    if (this.now !== clock) {
      this.now = clock;
      for (let i = 0; i < lifting.length; i++) row[i * 6 + 5] = (lifting[i].phase + lifting[i].speed * clock) % TURN;
    }
    const depth = this.depthAt(x, z);
    const calm = smooth(0, 2.4, depth);
    // Waves move the water to and fro as well: find the piece of it that is over this spot just now
    let a = x, b = z, h = 0;
    if (calm > 0) {
      for (let n = 0; n < 3; n++) {
        let sx = 0, sz = 0;
        for (let i = 0; i < strong * 6; i += 6) {
          const c = sine(row[i] * a + row[i + 1] * b - row[i + 5] + QUARTER);
          sx += row[i + 2] * c;
          sz += row[i + 3] * c;
        }
        a = x - sx * calm;
        b = z - sz * calm;
      }
      for (let i = 0; i < row.length; i += 6) h += sine(row[i] * a + row[i + 1] * b - row[i + 5]) * row[i + 4];
    }
    h = h * calm + this.breaker(a, b, depth);
    if (this.body.kind === 'sea') h += this.runUp(a, b) * smooth(1.2, 0.2, depth);
    return h;
  }
}

/** Sines looked up: a height over a spot takes hundreds of them, and boats ask for dozens in every frame. Off by less than a millionth. */
const SINES = Float64Array.from({ length: 4098 }, (_, i) => Math.sin((i * TURN) / 4096));
const QUARTER = TURN / 4;
function sine(a: number) {
  const at = a * (4096 / TURN), low = Math.floor(at), i = low & 4095;
  return SINES[i] + (SINES[i + 1] - SINES[i]) * (at - low);
}
const smooth = (from: number, to: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const front = (x: number, z: number) => Math.sin(x * 0.021 + z * 0.017) * 1.3 + Math.sin(x * 0.053 - z * 0.047 + 2) * 0.7 + Math.sin(x * 0.13 + z * 0.11) * 0.16;
/** Weight of the neighbour `a` steps away in a cubic B-spline */
function spline(a: number, f: number) {
  const d = Math.abs(a - f);
  return d < 1 ? 2 / 3 - d * d + (d * d * d) / 2 : d < 2 ? (2 - d) ** 3 / 6 : 0;
}

/** The same shapes for the shader. Needs `uWaterClock`, `uRough` and, with BED, `uBed` (height above the level, its slopes) and `uBedBox` */
export const SHORE = /* glsl */ `
/** x: how deep it is; the land rises out of it where this is below zero. yz: how the depth changes along x and z */
vec3 waterBed( vec2 p ) {
	#ifdef BED
		vec2 at = ( p - uBedBox.xy ) * uBedBox.zw;
		if ( at.x <= 0.0 || at.y <= 0.0 || at.x >= 1.0 || at.y >= 1.0 ) return vec3( 8.0, 0.0, 0.0 );
		// Rounded off between the points of the grid (a cubic B-spline in four looks), or the shoreline would show its corners
		vec2 size = vec2( textureSize( uBed, 0 ) );
		vec2 q = at * size - 0.5, f = fract( q );
		q -= f;
		vec2 f2 = f * f, f3 = f2 * f;
		vec2 w0 = ( 1.0 - f ) * ( 1.0 - f ) * ( 1.0 - f ) / 6.0, w3 = f3 / 6.0, w1 = ( 3.0 * f3 - 6.0 * f2 + 4.0 ) / 6.0;
		vec2 g0 = w0 + w1, g1 = 1.0 - g0;
		vec2 h0 = ( q + w1 / g0 - 0.5 ) / size, h1 = ( q + w3 / g1 + 1.5 ) / size;
		return - ( g0.y * ( g0.x * textureLod( uBed, h0, 0.0 ).rgb + g1.x * textureLod( uBed, vec2( h1.x, h0.y ), 0.0 ).rgb )
			+ g1.y * ( g0.x * textureLod( uBed, vec2( h0.x, h1.y ), 0.0 ).rgb + g1.x * textureLod( uBed, h1, 0.0 ).rgb ) );
	#else
		return vec3( 5.0, 0.0, 0.0 );
	#endif
}
/** Where along the beach a wave is ahead of or behind its neighbours */
float waveFront( vec2 p ) { return sin( p.x * 0.021 + p.y * 0.017 ) * 1.3 + sin( p.x * 0.053 - p.y * 0.047 + 2.0 ) * 0.7 + sin( p.x * 0.13 + p.y * 0.11 ) * 0.16; }
/** How the last of a wave runs up the sand and is sucked back. x: middle, y: how far up and down from it, m, z: when, rad */
vec3 swash( vec2 p ) {
	float high = 0.1 * ( 1.0 + 0.35 * sin( uWaterClock * 0.17 + p.x * 0.031 + p.y * 0.023 ) );
	return vec3( vec2( 0.06, high ) * uRough, uWaterClock * 0.85 + waveFront( p ) + 1.2 );
}
/** Swell that feels the ground: it rises, steepens and rolls towards the beach. x: height, y: where it breaks, z: foam it leaves behind */
vec3 breakers( vec2 p, float depth ) {
	#ifdef SEA
		if ( depth > 4.2 || depth < 0.0 ) return vec3( 0.0 );
		// Shallow water holds waves back, so they come closer together
		float phase = ( sqrt( depth ) * 6.6 + uWaterClock * 0.85 + waveFront( p ) ) / 6.2832;
		float beat = floor( phase ), way = phase - beat;
		float set = 0.6 + 0.25 * sin( beat * 2.4 + p.x * 0.011 + p.y * 0.013 ) + 0.18 * sin( beat * 1.7 + p.x * 0.047 - p.y * 0.039 );
		// Steep in front, long behind
		float crest = way < 0.16 ? smoothstep( 0.0, 0.16, way ) : exp( - ( way - 0.16 ) * 6.5 ) * ( 1.0 - smoothstep( 0.7, 1.0, way ) );
		float shoal = smoothstep( 0.02, 0.5, depth ) * ( 1.0 - smoothstep( 1.4, 4.2, depth ) );
		float rolls = ( 1.0 - smoothstep( 0.9 * set, 1.7 * set, depth ) ) * smoothstep( 0.05, 0.2, depth );
		float lip = smoothstep( 0.015, 0.07, way ) * ( 1.0 - smoothstep( 0.15, 0.3, way ) );
		float trail = smoothstep( 0.1, 0.2, way ) * exp( - ( way - 0.16 ) * 3.4 );
		return vec3( crest * 0.62 * set * shoal, lip * rolls, trail * rolls ) * vec3( uRough, 1.0, 1.0 );
	#else
		return vec3( 0.0 );
	#endif
}
`;
