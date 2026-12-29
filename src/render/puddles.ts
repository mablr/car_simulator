import * as THREE from 'three';
import { smoothstep } from '../physics/util';
import type { Vehicle } from '../physics/vehicle';
import { createGroundSample, type Ground } from '../physics/ground';
import { CLIMATE } from './climate';
import { Pass } from './pass';

/** Side of the piece of ground whose dips are drawn; beyond it they repeat, m */
const TILE = 80;
/** Dots across that piece */
const DOTS = 512;
/** Share of level ground under standing water once it is soaked */
const SHARE = 0.3;
/** Side of the square around the car in which water moves, m */
const SQUARE = 15;
/** How fast ripples run in water a few centimetres deep, m/s */
const RUN = 1.5;
/** Half the width of the strip a tyre presses dry, m */
const TREAD = 0.13;

/** Safe 1x1 fallback texture so shaders binding PUDDLES.uDips before Puddles() is constructed stay WebGL-valid */
const emptyDip = (() => {
  const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
})();

/** What the ground needs to know about them */
export const PUDDLES = {
  uDips: { value: emptyDip as THREE.Texture | null },
  uRipple: { value: null as THREE.Texture | null },
  /** Middle of the square, and how much of its motion shows */
  uRippleAt: { value: new THREE.Vector3(0, 0, 0) },
};

/** The same as `brim` below */
const brim = (wet: number) => 1 - SHARE * smoothstep(0.3, 0.95, wet);

export const PUDDLE_PARS = /* glsl */ `
uniform sampler2D uDips, uRipple;
uniform vec3 uRippleAt;
/** How far the ground at a point lies below the water that stands there; below zero there is none.
 *  A zero-mean fine-scale edge warp breaks up puddle rims organically along aggregate and stone joints. */
float puddleDip( vec2 p, float wet ) {
	float macro = texture2D( uDips, p / ${TILE.toFixed(1)} ).r;
	float edge = ( texture2D( uDips, p / 13.7 + vec2( 0.37, 0.61 ) ).r - 0.5 ) * 0.036;
	return macro + edge - 1.0 + ${SHARE.toFixed(2)} * smoothstep( 0.3, 0.95, wet );
}
/** xy: slopes of the water, z: froth, w: how much of it a tyre has just pressed away */
vec4 puddleStir( vec2 p ) {
	vec2 at = ( p - uRippleAt.xy ) / ${SQUARE.toFixed(1)} + 0.5;
	if ( uRippleAt.z <= 0.0 || at.x <= 0.0 || at.y <= 0.0 || at.x >= 1.0 || at.y >= 1.0 ) return vec4( 0.0 );
	float o = 1.0 / float( textureSize( uRipple, 0 ).x );
	vec4 c = textureLod( uRipple, at, 0.0 );
	float x = textureLod( uRipple, at + vec2( o, 0.0 ), 0.0 ).r - textureLod( uRipple, at - vec2( o, 0.0 ), 0.0 ).r;
	float z = textureLod( uRipple, at + vec2( 0.0, o ), 0.0 ).r - textureLod( uRipple, at - vec2( 0.0, o ), 0.0 ).r;
	return vec4( vec2( x, z ) / ( 2.0 * o * ${SQUARE.toFixed(1)} ), c.b, c.a ) * uRippleAt.z;
}
`;

/**
 * Where the ground dips: a number from 0 to 1 for every spot, spread so evenly that the share of ground above a
 * number is one minus that number. The same field tells the picture where water stands and the car when it drives in.
 */
export function dips(dots = DOTS, seed = 5) {
  const lattice = (n: number, s: number) => Float32Array.from({ length: n * n }, (_, k) => {
    const v = Math.sin((k % n) * 127.1 + Math.floor(k / n) * 311.7 + s * 74.7) * 43758.5453;
    return v - Math.floor(v);
  });
  const field = new Float32Array(dots * dots);
  // Hollows of some metres, frayed by finer micro-depressions
  const octaves: readonly (readonly [number, number])[] = dots >= 256
    ? [[9, 0.335], [19, 0.355], [43, 0.2], [97, 0.072], [181, 0.026], [313, 0.012]]
    : [[9, 0.34], [19, 0.36], [43, 0.2], [97, 0.075], [181, 0.025]];
  for (const [n, much] of octaves) {
    const at = lattice(n, seed + n);
    for (let j = 0, k = 0; j < dots; j++) {
      const y = (j / dots) * n, j0 = Math.floor(y), fy = y - j0, wy = fy * fy * (3 - 2 * fy), a = j0 * n, b = ((j0 + 1) % n) * n;
      for (let i = 0; i < dots; i++, k++) {
        const x = (i / dots) * n, i0 = Math.floor(x), fx = x - i0, wx = fx * fx * (3 - 2 * fx), i1 = (i0 + 1) % n;
        const upper = at[a + i0] + (at[a + i1] - at[a + i0]) * wx, lower = at[b + i0] + (at[b + i1] - at[b + i0]) * wx;
        field[k] += (upper + (lower - upper) * wy) * much;
      }
    }
  }
  const BINS = 2048;
  const below = new Float32Array(BINS + 1);
  for (let k = 0; k < field.length; k++) below[1 + Math.min(BINS - 1, Math.floor(field[k] * BINS))]++;
  for (let i = 1; i <= BINS; i++) below[i] += below[i - 1];
  for (let k = 0; k < field.length; k++) {
    const v = Math.min(field[k], 0.9999) * BINS, i = Math.floor(v);
    field[k] = (below[i] + (below[i + 1] - below[i]) * (v - i)) / field.length;
  }
  return field;
}

/** Water that stands on the road, and what the tyres do to it: it is pressed aside, runs off as ripples and flows back. */
export class Puddles {
  /** How deep each wheel stands in one, m */
  readonly depth = [0, 0, 0, 0];
  private readonly field = dips();
  private readonly map: THREE.DataTexture;
  private readonly sheets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly pass: Pass;
  private readonly at = new THREE.Vector2(NaN, NaN);
  /** Where each wheel was when the water last moved, m */
  private readonly before = [0, 1, 2, 3].map(() => new THREE.Vector2(NaN, NaN));
  private readonly sample = createGroundSample();
  private due = 0;
  /** Seconds until all lies still again */
  private stir = 0;

  /** @param size dots across the moving water */
  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly ground: Ground, size: number) {
    const half = new Uint16Array(this.field.length);
    for (let k = 0; k < half.length; k++) half[k] = THREE.DataUtils.toHalfFloat(this.field[k]);
    this.map = new THREE.DataTexture(half, DOTS, DOTS, THREE.RedFormat, THREE.HalfFloatType);
    this.map.wrapS = this.map.wrapT = THREE.RepeatWrapping;
    this.map.magFilter = THREE.LinearFilter;
    this.map.minFilter = THREE.LinearMipmapLinearFilter;
    this.map.generateMipmaps = true;
    this.map.anisotropy = 4;
    this.map.needsUpdate = true;
    PUDDLES.uDips.value = this.map;
    const sheet = () => new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter });
    this.sheets = [sheet(), sheet()];
    PUDDLES.uRipple.value = this.sheets[0].texture;
    PUDDLES.uRippleAt.value.z = 0;
    const stiff = Math.min(0.45, (RUN / (60 * (SQUARE / size))) ** 2);
    this.pass = new Pass(new THREE.ShaderMaterial({
      depthTest: false,
      uniforms: {
        uDips: PUDDLES.uDips, uWet: CLIMATE.uWet, uLast: { value: null }, uShift: { value: new THREE.Vector2() }, uMiddle: { value: new THREE.Vector2() },
        uPath: { value: this.before.map(() => new THREE.Vector4()) }, uPress: { value: new THREE.Vector4() },
      },
      vertexShader: 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }',
      // The wave equation, a step at a time. Red: height, m. Green: height a step ago. Blue: froth. Alpha: pressed dry
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uLast, uDips;
uniform vec2 uShift, uMiddle;
uniform vec4 uPath[ 4 ], uPress;
uniform float uWet;
void main() {
	vec2 at = vAt + uShift;
	const float o = ${(1 / size).toFixed(7)};
	vec4 c = texture2D( uLast, at ), l = texture2D( uLast, at - vec2( o, 0.0 ) ), r = texture2D( uLast, at + vec2( o, 0.0 ) );
	vec4 d = texture2D( uLast, at - vec2( 0.0, o ) ), u = texture2D( uLast, at + vec2( 0.0, o ) );
	vec4 round = l + r + d + u;
	float next = ( 2.0 * c.r - c.g + ${stiff.toFixed(5)} * ( round.r - 4.0 * c.r ) ) * 0.99;
	// A strip pressed dry closes from its edges
	float dry = mix( c.a, round.a * 0.25, 0.08 ) * 0.986;
	float froth = mix( c.b, round.b * 0.25, 0.05 ) * 0.955;
	vec2 p = ( vAt - 0.5 ) * ${SQUARE.toFixed(1)} + uMiddle;
	for ( int i = 0; i < 4; i ++ ) {
		float press = uPress[ i ];
		if ( press <= 0.0 ) continue;
		vec2 a = uPath[ i ].xy, way = uPath[ i ].zw - a, off = p - a;
		float far = length( off - way * clamp( dot( off, way ) / max( dot( way, way ), 1e-5 ), 0.0, 1.0 ) );
		float under = smoothstep( ${(TREAD * 1.35).toFixed(3)}, ${(TREAD * 0.75).toFixed(3)}, far );
		float wall = ( far - ${(TREAD * 1.9).toFixed(3)} ) / ${(TREAD * 0.65).toFixed(3)};
		wall = exp( - wall * wall );
		next = mix( next, - 0.024 * press, under * 0.8 ) + wall * 0.024 * press;
		froth += ( wall * 0.3 + under * 0.1 ) * press;
		dry = max( dry, under * ( 0.35 + 0.65 * press ) );
	}
	// Ripples end where the water does
	float held = smoothstep( - 0.004, 0.03, texture2D( uDips, p / ${TILE.toFixed(1)} ).r - 1.0 + ${SHARE.toFixed(2)} * smoothstep( 0.3, 0.95, uWet ) );
	next = clamp( next, - 0.05, 0.05 ) * held;
	vec2 rim = smoothstep( 0.0, 0.08, vAt ) * smoothstep( 1.0, 0.92, vAt );
	gl_FragColor = vec4( next, c.r * held, min( froth, 1.0 ) * ( 0.8 + 0.2 * held ), dry ) * rim.x * rim.y;
}`,
    }));
  }

  /** Depth of the water at a point of level ground, m */
  deepAt(x: number, z: number) {
    const wet = CLIMATE.uWet.value;
    if (wet < 0.3) return 0;
    const wrap = (v: number) => { const t = (v / TILE) * DOTS - 0.5; return t - Math.floor(t / DOTS) * DOTS; };
    const u = wrap(x), v = wrap(z), i = Math.floor(u), j = Math.floor(v), i1 = (i + 1) % DOTS, j1 = (j + 1) % DOTS, f = u - i, g = v - j;
    const { field } = this;
    const dip = (field[(j % DOTS) * DOTS + (i % DOTS)] * (1 - f) + field[(j % DOTS) * DOTS + i1] * f) * (1 - g) + (field[j1 * DOTS + (i % DOTS)] * (1 - f) + field[j1 * DOTS + i1] * f) * g;
    return Math.max(0, dip - brim(wet)) * 0.24;
  }

  /** Feel for water under each wheel */
  feel(car: Vehicle) {
    const wet = CLIMATE.uWet.value;
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      this.depth[i] = 0;
      if (wet < 0.3 || !w.onGround || car.damage.wheels[i].lost || w.surface === 'grass') continue;
      const d = this.deepAt(w.contact.x, w.contact.z);
      // On a slope it runs off
      if (d > 0) this.depth[i] = d * smoothstep(0.962, 0.988, this.ground.sample(w.contact.x, w.contact.z, this.sample).normal.y);
    }
  }

  /** Move the water. Costs nothing while the road is dry or the car stands still. */
  update(dt: number, car: Vehicle) {
    const shown = PUDDLES.uRippleAt.value;
    const wet = CLIMATE.uWet.value;
    if (wet > 0.3 && car.speed > 0.4) this.stir = 5;
    if (this.stir <= 0 || dt <= 0) {
      if (this.stir <= 0) { shown.z = 0; this.at.x = NaN; }
      return;
    }
    this.stir -= dt;
    this.due = Math.min(this.due + dt, 0.036);
    const { pass, sheets, at } = this;
    const u = pass.material.uniforms;
    const size = sheets[0].width, dot = SQUARE / size;
    // Most of what there is to see lies behind the car
    const lead = Math.min(3, car.speed * 0.25) / Math.max(car.speed, 1);
    const x = Math.round((car.position.x - car.velocity.x * lead) / dot) * dot, z = Math.round((car.position.z - car.velocity.z * lead) / dot) * dot;
    // From somewhere else altogether: start with still water
    if (Number.isNaN(at.x) || Math.hypot(x - at.x, z - at.y) > SQUARE) {
      at.set(x + 2 * SQUARE, z);
      for (const b of this.before) b.x = NaN;
    }
    let first = true;
    while (this.due >= 1 / 60) {
      this.due -= 1 / 60;
      const press = u.uPress.value as THREE.Vector4;
      press.set(0, 0, 0, 0);
      if (first) for (let i = 0; i < 4; i++) {
        const w = car.wheels[i], b = this.before[i];
        const { x: cx, z: cz } = w.contact;
        if (w.onGround && !car.damage.wheels[i].lost && !Number.isNaN(b.x)) {
          (u.uPath.value as THREE.Vector4[])[i].set(b.x, b.y, cx, cz);
          const moved = Math.hypot(cx - b.x, cz - b.y);
          if (moved > 0.004 && moved < 4) press.setComponent(i, 0.04 + 0.96 * smoothstep(0.002, 0.03, this.depth[i]) * smoothstep(0, 9, car.speed));
        }
        b.set(cx, cz);
      }
      first = false;
      u.uLast.value = sheets[0].texture;
      (u.uShift.value as THREE.Vector2).set((x - at.x) / SQUARE, (z - at.y) / SQUARE);
      (u.uMiddle.value as THREE.Vector2).set(x, z);
      at.set(x, z);
      pass.run(this.renderer, sheets[1]);
      sheets.reverse();
    }
    PUDDLES.uRipple.value = sheets[0].texture;
    shown.set(at.x, at.y, Math.min(1, this.stir));
  }

  dispose() {
    if (PUDDLES.uDips.value === this.map) PUDDLES.uDips.value = emptyDip;
    this.map.dispose();
    for (const s of this.sheets) s.dispose();
    this.pass.dispose();
  }
}
