import * as THREE from 'three';
import { stream } from '../random';
import { CAR_SHAPE, CAR_SHAPE_GLSL } from './carShape';
import { HEADLIGHT, HEADLIGHT_GLSL } from './headlight';
import { CLIMATE } from './climate';

/** Side of the picture below, dots */
const DOTS = 256;
let picture: THREE.DataTexture | undefined;

/**
 * Three pictures of torn water, each spread so evenly that the share of dots brighter than a number is one minus that number:
 * whoever wants a third of an area under water takes the dots above two thirds.
 * Red: drops. Green: the net of threads that a sheet of water is on its way to becoming drops. Blue: clouds.
 */
export function waterPicture() {
  if (picture) return picture;
  const n = DOTS * DOTS, luck = stream('torn water');
  const round = (v: number) => ((v % DOTS) + DOTS) % DOTS;
  const drops = new Float32Array(n), net = new Float32Array(n), cloud = new Float32Array(n);
  for (let k = 0; k < n; k++) drops[k] = 0.02 * luck();
  for (let i = 0; i < 2600; i++) {
    // Many small and few large, a little longer the way they fly
    const x = luck() * DOTS, y = luck() * DOTS, r = 0.9 + 2.4 * luck() ** 3, bright = 0.45 + 0.55 * luck(), reach = Math.ceil(r * 2.4);
    for (let v = -reach; v <= reach; v++) for (let u = -reach; u <= reach; u++) {
      const px = Math.floor(x) + u, py = Math.floor(y) + v;
      const far = ((px - x) / r) ** 2 + ((py - y) / (r * 1.5)) ** 2;
      const k = round(py) * DOTS + round(px);
      drops[k] = Math.max(drops[k], bright * Math.exp(-far * 1.3));
    }
  }
  // Holes open around random points and grow until only the walls between them are left, thickest where three of them meet
  for (const [cells, much] of [[7, 0.62], [17, 0.38]] as const) {
    const at = Float32Array.from({ length: cells * cells * 2 }, luck), wide = DOTS / cells;
    for (let y = 0; y < DOTS; y++) for (let x = 0; x < DOTS; x++) {
      const u = x / wide, v = y / wide, i = Math.floor(u), j = Math.floor(v);
      let a = 9, b = 9;
      for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) {
        const c = (((j + q) % cells) + cells) % cells * cells + (((i + p) % cells) + cells) % cells;
        const d = Math.hypot(i + p + at[c * 2] - u, j + q + at[c * 2 + 1] - v);
        if (d < a) { b = a; a = d; } else if (d < b) b = d;
      }
      net[y * DOTS + x] += much * (a - 0.85 * (b - a));
    }
  }
  for (const [cells, much] of [[5, 0.5], [11, 0.3], [23, 0.2]] as const) {
    const at = Float32Array.from({ length: cells * cells }, luck);
    for (let y = 0; y < DOTS; y++) for (let x = 0; x < DOTS; x++) {
      const u = (x / DOTS) * cells, v = (y / DOTS) * cells, i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j;
      const s = f * f * (3 - 2 * f), t = g * g * (3 - 2 * g), i1 = (i + 1) % cells, j1 = (j + 1) % cells;
      const up = at[j * cells + i] * (1 - s) + at[j * cells + i1] * s, low = at[j1 * cells + i] * (1 - s) + at[j1 * cells + i1] * s;
      cloud[y * DOTS + x] += much * (up * (1 - t) + low * t);
    }
  }
  const data = new Uint8Array(n * 4).fill(255);
  [drops, net, cloud].forEach((field, c) => {
    const order = Uint32Array.from(field, (_, k) => k).sort((a, b) => field[a] - field[b]);
    for (let r = 0; r < n; r++) data[order[r] * 4 + c] = (r * 256) / n;
  });
  picture = new THREE.DataTexture(data, DOTS, DOTS);
  picture.wrapS = picture.wrapT = THREE.RepeatWrapping;
  picture.magFilter = THREE.LinearFilter;
  picture.minFilter = THREE.LinearMipmapLinearFilter;
  picture.generateMipmaps = true;
  picture.needsUpdate = true;
  return picture;
}

/** What water in the air gets its light from */
export const waterUniforms = () => ({
  uWater: { value: waterPicture() },
  uSkySun: CLIMATE.uSkySun, uSkyMoon: CLIMATE.uSkyMoon, uSkyGlow: CLIMATE.uSkyGlow, uSkyHorizon: CLIMATE.uSkyHorizon, uSunLight: CLIMATE.uSunLight,
  uFlash: CLIMATE.uFlash, uNight: CLIMATE.uNight, uBeamAt: CLIMATE.uBeamAt, uBeamTurn: CLIMATE.uBeamTurn, uBeam: CLIMATE.uBeam, ...HEADLIGHT,
});

/** Worked out at the corners only: how much light water sends to the eye from a point */
export const WATER_LIGHT = /* glsl */ `${HEADLIGHT_GLSL}
uniform vec3 uSkySun, uSkyMoon, uSkyGlow, uSkyHorizon, uSunLight, uBeamAt, uBeam;
uniform mat3 uBeamTurn;
uniform float uFlash, uNight;
/** Drops send most light on nearly the way it came: a broad lobe and a sharp one, 1 straight ahead and some 0.01 from the side */
float waterAhead( float along ) {
	float broad = 1.3364 - 1.16 * along, sharp = 1.6724 - 1.64 * along;
	return min( 0.0116 / ( broad * sqrt( broad ) ) + 0.0052 / ( sharp * sqrt( sharp ) ), 1.0 );
}
/** mud: 0 clear, 1 as brown as the ground */
vec3 waterLight( vec3 p, float mud ) {
	vec3 view = normalize( p - cameraPosition );
	// From all round, once or many times through other drops: white, as the sky is, and in the sun near as bright as white paint
	vec3 light = uSkyHorizon * 0.72 + uSunLight * 0.8 + uFlash + uNight * vec3( 0.012, 0.010, 0.009 );
	light = mix( light, vec3( dot( light, vec3( 0.3, 0.5, 0.2 ) ) ), 0.45 );
	light += ( uSunLight + 0.5 * uSkyGlow ) * waterAhead( dot( view, uSkySun ) ) * 2.4 * smoothstep( - 0.05, 0.12, uSkySun.y );
	light += vec3( 0.65, 0.80, 1.05 ) * waterAhead( dot( view, uSkyMoon ) ) * 0.8 * uNight;
	if ( uBeam.x + uBeam.y > 0.02 ) {
		vec3 own = ( p - uBeamAt ) * uBeamTurn, tail = own - vec3( 0.0, 0.06, - uBeam.z );
		float dim = mix( 0.35, 1.1, uNight );
		if ( tail.z < 0.3 && tail.z > - 9.0 ) {
			vec2 l = tail.xz + vec2( 0.62, 0.0 ), r = tail.xz - vec2( 0.62, 0.0 );
			// Seen from behind it stands between the eye and the lamps, and lights up all the more
			float ahead = 0.3 + 0.7 * waterAhead( dot( view, uBeamTurn[ 2 ] ) );
			light += vec3( 0.42, 0.03, 0.01 ) * uBeam.y * dim * ahead * smoothstep( 0.3, - 0.4, tail.z ) / ( 0.6 + min( dot( l, l ), dot( r, r ) ) + tail.y * tail.y );
		}
		if ( own.z > 0.35 ) {
			light += headLight( own ) * uBeam.x * dim * 0.014 * ( 0.8 + 3.0 * waterAhead( - dot( view, uBeamTurn[ 2 ] ) ) );
		}
	}
	return light * mix( vec3( 1.0 ), vec3( 0.79, 0.60, 0.41 ), mud );
}
`;

const FLOATS = 20;
/** More pieces of the buffer than this are sent as one */
const PIECES = 48;

/**
 * Water in the air. Each is a handful of drops that fly together: written down once, the graphics card works out where they
 * are, how far they have drifted apart and how much of what lies behind them they still hide. Rings on wet ground are among them.
 */
export class Spray {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly data: Float32Array;
  /** When the place of each is free again */
  private readonly gone: Float64Array;
  private next = 0;
  private until = 0;
  /** s since the start, or since the air was last clear */
  now = 0;
  /** Where the eye goes, m/s, and where it was */
  private readonly eyeGoes = new THREE.Vector3();
  private readonly eyeWas = new THREE.Vector3(NaN);

  constructor(readonly max: number) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.instanceCount = 0;
    this.data = new Float32Array(max * FLOATS);
    this.gone = new Float64Array(max);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, FLOATS).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedInterleavedBuffer;
    ['aFrom', 'aGo', 'aWind', 'aLook', 'aKind'].forEach((name, i) => geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'Spray', transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      uniforms: { uNow: { value: 0 }, uTall: { value: 500 }, uEyeGoes: { value: this.eyeGoes }, ...waterUniforms(), ...CAR_SHAPE },
      vertexShader: /* glsl */ `
// Where and when it left; how fast, and how fast the air slows it, 1/s; where that air goes itself, and s it lasts;
// how wide it is, how fast it spreads, how much light it takes, m², and a number of its own; the ground where it comes down, size of its drops, mm, how brown, and what it is
attribute vec4 aFrom, aGo, aWind, aLook, aKind;
uniform float uNow, uTall;
uniform vec3 uEyeGoes;
${CAR_SHAPE_GLSL}
${WATER_LIGHT}
varying vec4 vAt, vHow;
varying vec3 vLight;
void main() {
	float age = uNow - aFrom.w, life = aWind.w;
	gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
	if ( age < 0.0 || age >= life ) return;
	float through = age / life;
	vAt.xy = position.xy;
	if ( aKind.w > 0.5 ) {
		// A ring runs outwards on the water, lower and lower
		float wide = aLook.x + aLook.y * sqrt( age );
		vec3 n = normalize( aGo.xyz ), east = normalize( vec3( n.y, - n.x, 0.0 ) );
		vec3 p = aFrom.xyz + ( east * position.x + cross( east, n ) * position.y ) * wide;
		vec3 off = cameraPosition - p;
		// Nothing but a slope that mirrors the sky: seen best at a low angle
		float flat1 = 1.0 - abs( normalize( off ).y );
		vHow = vec4( aLook.z * ( 1.0 - through ) * ( 0.35 + 0.65 * flat1 ) * smoothstep( 14.0, 7.0, length( off ) ), 0.0, 1.0, 1.0 );
		vLight = waterLight( p, aKind.z );
		vAt.zw = vec2( 0.0 );
		gl_Position = vHow.x > 0.004 ? projectionMatrix * viewMatrix * vec4( p, 1.0 ) : gl_Position;
		return;
	}
	float held = aGo.w, left = exp( - held * age ), come = ( 1.0 - left ) / held;
	vec3 sinks = aWind.xyz - vec3( 0.0, 9.81 / held, 0.0 );
	vec3 p = aFrom.xyz + sinks * age + ( aGo.xyz - sinks ) * come;
	float far = distance( p, cameraPosition );
	// They drift apart by what sets their speeds apart, and by the eddies
	float wide = aLook.x + aLook.y * come + 0.22 * sqrt( age ) * smoothstep( 1.6, 0.3, aKind.y );
	float cover = 1.0 - exp( - aLook.z / ( 3.1416 * wide * wide ) );
	cover *= smoothstep( 0.35, 1.5, far ) * smoothstep( 1.0, 0.6, through );
	if ( cover < 0.006 ) return;
	// No wider than the room there is next to the car, so that it never shows on the other side
	vec3 away;
	float room = carDistance( p, away );
	if ( room < - 0.03 ) return;
	wide = min( wide, max( room, 0.0 ) + 0.014 );
	wide = min( wide, 0.18 * far );
	vec4 mv = viewMatrix * vec4( p, 1.0 );
	// As it passes the eye, which mostly goes along with the car
	vec3 slips = sinks + ( aGo.xyz - sinks ) * left - uEyeGoes, go = mat3( viewMatrix ) * slips;
	vec2 over = go.xy - mv.xy / min( mv.z, - 0.3 ) * go.z;
	float fast = length( over );
	vec2 way = fast > 0.01 ? over / fast : vec2( 0.0, 1.0 );
	// What the shutter sees of them in a sixtieth of a second, but no streak into the car either: along it there is room
	float rush = max( length( slips ), 0.01 ), into = abs( dot( slips, away ) ) / rush;
	float drawn = 1.0 + min( min( min( 0.0083 * fast, 0.4 * far ), 6.0 * wide ), ( max( room, 0.0 ) + 0.03 ) / max( into, 0.12 ) ) / wide;
	// The longer the thinner, and the same water over more of an area lets more through
	float tall = wide * drawn, slim = pow( drawn, - 0.35 );
	tall *= slim;
	wide *= slim;
	cover /= drawn * slim * slim;
	vec2 off = way * position.y * tall + vec2( way.y, - way.x ) * position.x * wide;
	mv.xy += off;
	gl_Position = projectionMatrix * mv;
	// Dots of the picture as large as the drops, but never smaller than a dot of the screen
	float dot1 = max( aKind.y * 0.0009, 1.1 * far / uTall );
	// Large handfuls are more than their drops: the finest of them is a haze between those
	float coarse = smoothstep( 0.22, 0.9, aKind.y ), lump = smoothstep( 0.12, 0.45, wide );
	float window = clamp( wide / dot1 * 4.2 / ${DOTS.toFixed(1)}, 0.02, 1.7 );
	// Too fine to see one by one they are a veil, torn by the eddies: about as many of those however wide it is
	window = mix( 0.2 + 0.1 * aLook.w, window, coarse );
	vAt.zw = position.xy * window + vec2( aLook.w * 7.13, aLook.w * 13.7 );
	float foot = p.y + viewMatrix[ 1 ][ 0 ] * off.x + viewMatrix[ 1 ][ 1 ] * off.y - aKind.x;
	// Nor does it see single drops of what rushes past, least of all where they fly along the line of sight
	float races = smoothstep( 4.0, 24.0, rush ), blurs = races * mix( 1.0, 0.8, min( fast / rush, 1.0 ) );
	// The torn water in it is drawn out the same way: fine strands side by side, not a cloud and no petals
	// Small ones have as many of them: with none they would be white eggs on the road
	vAt.zw += position.xy * ( max( window, 0.3 ) * vec2( 4.2, 0.45 ) - window ) * races;
	cover *= 1.0 - 0.3 * races;
	vHow = vec4( cover, coarse * ( 1.0 - 0.42 * lump ) * ( 1.0 - blurs ), foot / ( 0.03 + 0.35 * wide ), 0.45 * races );
	vLight = waterLight( p, aKind.z );
}`,
      fragmentShader: /* glsl */ `
uniform sampler2D uWater;
varying vec4 vAt, vHow;
varying vec3 vLight;
void main() {
	vec3 light = vLight;
	float r = dot( vAt.xy, vAt.xy );
	if ( r > 1.0 ) discard;
	float a;
	if ( vHow.w > 0.5 ) {
		float l = sqrt( r ), one = ( l - 0.84 ) * 11.0, two = ( l - 0.52 ) * 9.0;
		a = vHow.x * ( exp( - one * one ) + 0.5 * exp( - two * two ) );
	} else {
		vec3 torn = texture2D( uWater, vAt.zw ).rgb;
		// Thickest in the middle, ragged outside, on average as thick as it should be; single drops with a haze of finer ones between them
		float fringe = vHow.w * 2.2;
		// What races past ends in fringes, long where there is much of it
		float soft = clamp( 1.0 - r * mix( 0.6 + 1.2 * torn.b, 3.4 - 2.9 * torn.b, fringe ), 0.0, 1.0 ) * smoothstep( 1.0, 0.75, r ), much = min( vHow.x * soft * soft * 2.6, 0.6 );
		float seen = smoothstep( 1.0 - much, 1.16 - much * 0.7, torn.r + 0.06 );
		// Thinner and thinner towards the rim, never a disc with an edge
		float mist = 1.0 - exp( - vHow.x * soft * soft * mix( 0.75 + 3.3 * torn.b, 0.3 + 4.2 * torn.b * torn.b, fringe ) * ( 1.0 - 0.6 * torn.g * r ) );
		// Water is clear: even where it lies thick something shows through
		a = mix( mist, 1.0 - ( 1.0 - 0.8 * seen ) * ( 1.0 - 0.7 * mist ), vHow.y ) * smoothstep( 0.0, 1.0, vHow.z ) * 0.85;
		// Each drop is a lens that shows the sky or the road, whichever lies the other way
		light *= mix( 1.0, 0.55 + 0.85 * torn.g, vHow.y );
	}
	if ( a < 0.004 ) discard;
	gl_FragColor = vec4( light, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
  }

  /** Find a place for the next one: some fly for long, and one that still flies does not vanish for another */
  get room() {
    for (let k = 0; k < 24; k++) {
      if (this.gone[this.next] <= this.now) return true;
      this.next = (this.next + 1) % this.max;
    }
    return false;
  }

  /**
   * @param air how fast it slows down, 1/s @param after s from now until it leaves; less than 0 since the last picture
   * @param life s it lasts @param wide m from its middle to its rim @param spreads m/s @param cover area it hides, m²
   * @param floor height of the ground where it lands @param size of its drops, m
   * @returns the number to know it by, or -1 without a place for it
   */
  launch(at: THREE.Vector3, v: THREE.Vector3, air: number, wind: THREE.Vector3, after: number, life: number, wide: number, spreads: number, cover: number, floor: number, size: number, mud: number, kind = 0) {
    if (!this.room || !(life > 0) || !Number.isFinite(at.x + at.y + at.z + v.x + v.y + v.z)) return -1;
    const i = this.next;
    this.next = (i + 1) % this.max;
    this.write(i, at, v, air, wind, after, life, wide, spreads, cover);
    const d = this.data, o = i * FLOATS;
    d[o + 15] = Math.random();
    d[o + 16] = floor; d[o + 17] = size * 1000; d[o + 18] = mud; d[o + 19] = kind;
    const { geometry } = this.mesh;
    geometry.instanceCount = Math.max(geometry.instanceCount, i + 1);
    return i;
  }

  /** It goes on differently from here. Its drops, colour and number stay. */
  write(i: number, at: THREE.Vector3, v: THREE.Vector3, air: number, wind: THREE.Vector3, after: number, life: number, wide: number, spreads: number, cover: number) {
    const d = this.data, o = i * FLOATS;
    d[o] = at.x; d[o + 1] = at.y; d[o + 2] = at.z; d[o + 3] = this.now + after;
    d[o + 4] = v.x; d[o + 5] = v.y; d[o + 6] = v.z; d[o + 7] = air;
    d[o + 8] = wind.x; d[o + 9] = wind.y; d[o + 10] = wind.z; d[o + 11] = life;
    d[o + 12] = wide; d[o + 13] = spreads; d[o + 14] = cover;
    this.gone[i] = this.now + after + life;
    this.until = Math.max(this.until, this.gone[i]);
    this.send(o, FLOATS);
  }

  /** It ends sooner. @param life s since it left */
  end(i: number, life: number) {
    this.data[i * FLOATS + 11] = life;
    this.gone[i] = this.data[i * FLOATS + 3] + life;
    this.send(i * FLOATS + 11, 1);
  }

  private send(from: number, many: number) {
    const { buffer } = this;
    buffer.needsUpdate = true;
    const ranges = buffer.updateRanges, last = ranges[ranges.length - 1];
    if (last && last.start + last.count === from) last.count += many;
    else if (ranges.length < PIECES) buffer.addUpdateRange(from, many);
    else {
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, this.data.length);
    }
  }

  /** Everything written down about one: see `aFrom` and the others */
  read(i: number) { return this.data.subarray(i * FLOATS, (i + 1) * FLOATS); }

  /** From where it is looked at. @param tall dots of the picture for one metre a metre away */
  watch(eye: THREE.Vector3, tall: number, dt: number) {
    const { eyeGoes, eyeWas } = this;
    this.mesh.material.uniforms.uTall.value = tall;
    if (dt <= 0) return;
    eyeWas.subVectors(eye, eyeWas).divideScalar(dt);
    // From one camera to another it does not fly
    if (eyeWas.lengthSq() < 130 ** 2) eyeGoes.copy(eyeWas);
    eyeWas.copy(eye);
  }

  /** @returns whether the clock has started again, as it does before it grows too coarse for a float */
  update(dt: number) {
    this.now += dt;
    this.mesh.visible = this.now < this.until;
    const again = !this.mesh.visible && this.now > 60;
    if (again) this.clear();
    this.mesh.material.uniforms.uNow.value = this.now;
    return again;
  }

  clear() {
    this.now = this.until = this.next = 0;
    this.gone.fill(0);
    this.mesh.geometry.instanceCount = 0;
    this.buffer.clearUpdateRanges();
    this.mesh.visible = false;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
