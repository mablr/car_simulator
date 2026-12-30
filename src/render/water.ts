import * as THREE from 'three';
import type { WaterBody } from '../world/kit';
import { CLIMATE, SKY_PARS } from './climate';
import { Pass } from './pass';
import { PLANAR_UNIFORMS } from './planarReflection';
import { STREET, STREET_UNIFORMS } from './reflections';
import { chainOnBeforeCompile } from './shaders';
import { expose } from './weathered';

const FULL = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }';
/** Side of the square of sea that is worked out, m. Beyond it, it repeats. */
const TILE = 46;
const WAVES = 26;
/** Side of the square around the car in which it makes waves of its own, m */
const WAKE = 44;

/**
 * Wind waves as an oceanographer adds them up: many trains of different lengths, their heights from a wave spectrum,
 * each running at the speed deep water gives its length (long ones overtake short ones). So the surface never repeats
 * in time, and one small picture of it, 256 dots across, serves the whole sea.
 */
export function waveTrains(kind: WaterBody['kind'], random: () => number = Math.random) {
  const sea = kind === 'sea';
  const wind = 0.6;
  const trains: { kx: number; kz: number; height: number; phase: number; speed: number }[] = [];
  let sum = 0;
  for (let i = 0; i < WAVES; i++) {
    // Whole numbers of waves across the tile, longer and shorter ones alike
    const n = (sea ? 2 : 4) * (sea ? 15 : 9) ** ((i + 0.5 * random()) / WAVES);
    const spread = (random() + random() + random() - 1.5) * (sea ? 1.25 : 1.9);
    const a = Math.round(n * Math.cos(wind + spread)), b = Math.round(n * Math.sin(wind + spread));
    if (!a && !b) continue;
    const k = (2 * Math.PI * Math.hypot(a, b)) / TILE;
    const height = k ** -1.35 * (0.6 + 0.8 * random());
    sum += height * height;
    trains.push({ kx: a, kz: b, height, phase: random() * 6.283, speed: Math.sqrt(9.81 * k) });
  }
  // Heights as a whole: a calm summer sea, or a river between walls
  const scale = (sea ? 0.19 : 0.026) / Math.sqrt(sum / 2);
  for (const t of trains) t.height *= scale;
  return trains;
}

/**
 * Foam, as a pattern that repeats: threads around bubbles of all sizes. Red: the threads, from 0 inside a bubble
 * to 1 where bubbles meet. Green: where the foam lies thicker.
 */
export function foamPattern(size = 256) {
  const data = new Uint8Array(size * size * 2);
  const layer = (n: number, seed: number) => {
    const at = (i: number, j: number, k: number) => {
      const v = Math.sin((((i % n) + n) % n) * 127.1 + (((j % n) + n) % n) * 311.7 + k * 74.7 + seed) * 43758.5453;
      return v - Math.floor(v);
    };
    const spots = Float32Array.from({ length: n * n * 2 }, (_, k) => at((k >> 1) % n, Math.floor((k >> 1) / n), k & 1));
    return (u: number, v: number) => {
      const [x, y] = [u * n, v * n];
      const [i, j] = [Math.floor(x), Math.floor(y)];
      let [first, second] = [9, 9];
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const k = ((((j + b) % n) + n) % n) * n + ((((i + a) % n) + n) % n);
        const d = Math.hypot(i + a + spots[k * 2] - x, j + b + spots[k * 2 + 1] - y);
        if (d < first) { second = first; first = d; } else if (d < second) second = d;
      }
      // Holes are round where a bubble has burst, with some web left between them
      return Math.min(1, 0.55 * first * first * 2.2 + 0.45 * Math.max(0, 1 - 2.6 * (second - first)));
    };
  };
  const [large, middle, small] = [layer(7, 1), layer(17, 2), layer(38, 3)];
  for (let j = 0, k = 0; j < size; j++) for (let i = 0; i < size; i++, k += 2) {
    const [u, v] = [i / size, j / size];
    // Bubbles are pulled out of shape by the water below
    const [bu, bv] = [u + 0.022 * Math.sin(6.2832 * (2 * v + Math.sin(6.2832 * u) * 0.3)), v + 0.022 * Math.sin(6.2832 * (3 * u + Math.sin(6.2832 * v) * 0.25))];
    data[k] = 255 * Math.min(1, 0.4 * large(bu, bv) + 0.55 * middle(bu, bv) + 0.6 * small(bu, bv));
    data[k + 1] = 127 + 60 * Math.sin(6.2832 * (u * 2 + Math.sin(6.2832 * v * 2) * 0.22)) * Math.cos(6.2832 * (v * 3 + Math.sin(6.2832 * u) * 0.3)) + 60 * Math.sin(6.2832 * (u * 5 - v * 3) + 2 * Math.sin(6.2832 * v * 2));
  }
  const map = new THREE.DataTexture(data, size, size, THREE.RGFormat);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

/** The sea, a lake or a river: one sheet around the camera, however far it reaches */
export class Water {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  private readonly trains: ReturnType<typeof waveTrains>;
  private readonly field: THREE.WebGLRenderTarget;
  private readonly fieldPass: Pass;
  private readonly wake: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly wakePass: Pass;
  private readonly bed?: THREE.DataTexture;
  private readonly foam = foamPattern();
  private readonly uniforms;
  private clock = 0;
  private due = 0;
  /** Seconds until the water around the car lies still again */
  private stir = 0;
  private wakeDue = 0;
  /** Middle of the stirred square, in whole dots of it */
  private readonly at = new THREE.Vector2(NaN, NaN);

  constructor(private readonly renderer: THREE.WebGLRenderer, readonly body: WaterBody, size: number, fine: boolean) {
    const type = THREE.HalfFloatType;
    this.trains = waveTrains(body.kind);
    // Five dots across the shortest of the waves
    this.field = new THREE.WebGLRenderTarget(160, 160, { type, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
    this.field.texture.anisotropy = 4;
    this.fieldPass = new Pass(new THREE.ShaderMaterial({
      depthTest: false,
      uniforms: { uTrain: { value: this.trains.map(() => new THREE.Vector4()) } },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform vec4 uTrain[ ${this.trains.length} ];
void main() {
	vec4 sum = vec4( 0.0 );
	vec2 p = vAt * 6.283185307;
	for ( int i = 0; i < ${this.trains.length}; i ++ ) {
		vec4 t = uTrain[ i ];
		float a = dot( t.xy, p ) - t.w, s = sin( a ), c = cos( a );
		// Height, its slopes, and how sharp the crest is
		sum += vec4( s, c * t.xy * ${((2 * Math.PI) / TILE).toFixed(6)}, s * dot( t.xy, t.xy ) * ${(((2 * Math.PI) / TILE) ** 2).toFixed(6)} ) * t.z;
	}
	gl_FragColor = sum;
}`,
    }));
    const stirred = () => new THREE.WebGLRenderTarget(size, size, { type, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter });
    this.wake = [stirred(), stirred()];
    this.wakePass = new Pass(new THREE.ShaderMaterial({
      depthTest: false,
      uniforms: { uLast: { value: null }, uShift: { value: new THREE.Vector2() }, uDot: { value: 1 / size }, uPush: { value: [new THREE.Vector4(), new THREE.Vector4()] } },
      vertexShader: FULL,
      // The wave equation, a step at a time. Red: height, green: height a step ago, blue: foam
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uLast;
uniform vec2 uShift;
uniform float uDot;
uniform vec4 uPush[ 2 ];
void main() {
	vec2 at = vAt + uShift;
	vec4 c = texture2D( uLast, at );
	float l = texture2D( uLast, at - vec2( uDot, 0.0 ) ).r, r = texture2D( uLast, at + vec2( uDot, 0.0 ) ).r;
	float d = texture2D( uLast, at - vec2( 0.0, uDot ) ).r, u = texture2D( uLast, at + vec2( 0.0, uDot ) ).r;
	float next = ( 2.0 * c.r - c.g + 0.42 * ( l + r + d + u - 4.0 * c.r ) ) * 0.988;
	float foam = c.b * 0.984;
	for ( int i = 0; i < 2; i ++ ) {
		vec4 p = uPush[ i ];
		float hit = exp( - dot( vAt - p.xy, vAt - p.xy ) * p.w );
		next += hit * p.z;
		foam += hit * abs( p.z ) * 1.5;
	}
	foam += max( abs( next - c.r ) - 0.03, 0.0 ) * 0.5;
	next = clamp( next, - 0.75, 0.75 );
	vec2 rim = smoothstep( 0.0, 0.06, vAt ) * smoothstep( 1.0, 0.94, vAt );
	gl_FragColor = vec4( next * rim.x * rim.y, c.r * rim.x * rim.y, min( foam, 0.95 ) * rim.x * rim.y, 1.0 );
}`,
    }));
    if (body.bed) {
      const { heights, columns } = body.bed;
      const rows = heights.length / columns;
      const half = new Uint16Array(heights.length);
      for (let i = 0; i < half.length; i++) half[i] = THREE.DataUtils.toHalfFloat(Math.max(-30, Math.min(30, heights[i] - body.level)));
      this.bed = new THREE.DataTexture(half, columns, rows, THREE.RedFormat, type);
      this.bed.magFilter = this.bed.minFilter = THREE.LinearFilter;
      this.bed.unpackAlignment = 1;
      this.bed.needsUpdate = true;
    }
    const b = body.bed;
    const u = CLIMATE;
    this.uniforms = {
      uField: { value: this.field.texture }, uWake: { value: this.wake[0].texture }, uWakeAt: { value: new THREE.Vector3(0, 0, 0) },
      uBed: { value: this.bed ?? null }, uFoam: { value: this.foam }, uBedBox: { value: b ? new THREE.Vector4(b.x0 - b.step / 2, b.z0 - b.step / 2, 1 / (b.step * b.columns), 1 / (b.step * (b.heights.length / b.columns))) : new THREE.Vector4() },
      uWaterClock: { value: 0 }, uRough: { value: 1 }, uSunLight: u.uSunLight, uSkyMoon: u.uSkyMoon, uLight: { value: new THREE.Vector3(0, 1, 0) },
      uSkyZenith: u.uSkyZenith, uSkyHorizon: u.uSkyHorizon, uSkyAway: u.uSkyAway, uSkyGlow: u.uSkyGlow, uSkySun: u.uSkySun, uCloudLit: u.uCloudLit, uCloudShade: u.uCloudShade, uCloudAt: u.uCloudAt,
      uCloudCover: u.uCloudCover, uFlash: u.uFlash, uCloudMap: u.uCloudMap, ...STREET_UNIFORMS, ...PLANAR_UNIFORMS,
    };
    this.mesh = new THREE.Mesh(sheet(fine ? 120 : 72, fine ? 112 : 72), this.material(body));
    this.mesh.position.y = body.level;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    // The sea: before all other see-through things, as smoke and windows are in front of it. A river: after everything
    // solid, so that what quays and houses hide costs nothing.
    this.mesh.renderOrder = body.kind === 'sea' ? -1 : 8;
  }

  private material(body: WaterBody) {
    const sea = body.kind === 'sea';
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: sea, side: THREE.DoubleSide });
    const defines = `${sea ? '#define SEA\n' : ''}${body.bed ? '#define BED\n' : ''}`;
    const shared = /* glsl */ `
uniform sampler2D uField, uWake, uFoam;
uniform vec3 uWakeAt;
uniform float uWaterClock, uRough;
#ifdef BED
	uniform sampler2D uBed;
	uniform vec4 uBedBox;
#endif
varying vec3 vWater;
varying vec2 vFlat;
varying vec4 vPlanarCoord;
/** How deep it is; the land rises out of it where this is below zero */
float waterDepth( vec2 p ) {
	#ifdef BED
		vec2 at = ( p - uBedBox.xy ) * uBedBox.zw;
		if ( at.x <= 0.0 || at.y <= 0.0 || at.x >= 1.0 || at.y >= 1.0 ) return 8.0;
		// Rounded off between the points of the grid (a cubic B-spline in four looks), or the shoreline would show its corners
		vec2 size = vec2( textureSize( uBed, 0 ) );
		vec2 q = at * size - 0.5, f = fract( q );
		q -= f;
		vec2 f2 = f * f, f3 = f2 * f;
		vec2 w0 = ( 1.0 - f ) * ( 1.0 - f ) * ( 1.0 - f ) / 6.0, w3 = f3 / 6.0, w1 = ( 3.0 * f3 - 6.0 * f2 + 4.0 ) / 6.0;
		vec2 g0 = w0 + w1, g1 = 1.0 - g0;
		vec2 h0 = ( q + w1 / g0 - 0.5 ) / size, h1 = ( q + w3 / g1 + 1.5 ) / size;
		return - ( g0.y * ( g0.x * texture2D( uBed, h0 ).r + g1.x * texture2D( uBed, vec2( h1.x, h0.y ) ).r )
			+ g1.y * ( g0.x * texture2D( uBed, vec2( h0.x, h1.y ) ).r + g1.x * texture2D( uBed, h1 ).r ) );
	#else
		return 5.0;
	#endif
}
/** Where along the beach a wave is ahead of or behind its neighbours */
float waveFront( vec2 p ) { return sin( p.x * 0.021 + p.y * 0.017 ) * 1.3 + sin( p.x * 0.053 - p.y * 0.047 + 2.0 ) * 0.7 + sin( p.x * 0.13 + p.y * 0.11 ) * 0.16; }
/** How far the last of a wave lifts the edge of the water, m: it runs up the sand and is sucked back */
float runUp( vec2 p ) {
	float t = uWaterClock * 0.85 + waveFront( p );
	return ( 0.07 + 0.085 * sin( t + 1.2 ) + 0.03 * sin( t * 0.41 + p.x * 0.03 ) ) * uRough;
}
/** Swell that feels the ground: it rises, steepens and rolls towards the beach. x: height, y: where it breaks, z: foam it leaves behind */
vec3 breakers( vec2 p, float depth ) {
	#ifdef SEA
		if ( depth > 4.2 || depth < 0.0 ) return vec3( 0.0 );
		// Shallow water holds waves back, so they come closer together
		float phase = sqrt( depth ) * 6.6 + uWaterClock * 0.85 + waveFront( p );
		float beat = floor( phase / 6.2832 ), way = fract( phase / 6.2832 );
		float set = 0.62 + 0.38 * sin( beat * 2.4 + p.x * 0.011 + p.y * 0.013 );
		// Steep in front, long behind
		float crest = way < 0.16 ? smoothstep( 0.0, 0.16, way ) : exp( - ( way - 0.16 ) * 6.5 ) * smoothstep( 1.0, 0.7, way );
		float shoal = smoothstep( 0.02, 0.5, depth ) * smoothstep( 4.2, 1.4, depth );
		float rolls = smoothstep( 1.7 * set, 0.9 * set, depth ) * smoothstep( 0.05, 0.2, depth );
		float lip = smoothstep( 0.015, 0.07, way ) * smoothstep( 0.3, 0.15, way );
		float trail = smoothstep( 0.1, 0.2, way ) * exp( - ( way - 0.16 ) * 3.4 );
		return vec3( crest * 0.62 * set * shoal, lip * rolls, trail * rolls ) * vec3( uRough, 1.0, 1.0 );
	#else
		return vec3( 0.0 );
	#endif
}
`;
    chainOnBeforeCompile(mat, `water-sheet-${sea}-${!!body.bed}`, (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = defines + shader.vertexShader
        .replace('#include <common>', `#include <common>\nuniform mat4 uPlanarMatrix;\n${shared}`)
        .replace('#include <begin_vertex>', /* glsl */ `
vec3 transformed = position;
{
	vec2 p = ( modelMatrix * vec4( position, 1.0 ) ).xz;
	vFlat = p;
	float away = length( position.xz );
	float depth = waterDepth( p );
	float calm = smoothstep( 0.0, 2.4, depth ) * uRough;
	// Further off a corner of the sheet is wider than a wave
	float shown = 1.0 - smoothstep( 45.0, 150.0, away );
	float h = 0.0;
	if ( shown > 0.0 ) {
		h += textureLod( uField, p / ${TILE.toFixed(1)}, clamp( away / 34.0 - 0.4, 0.0, 4.0 ) ).r * calm * shown;
		h += breakers( p, depth ).x * shown;
	}
	#ifdef SEA
		h += runUp( p ) * smoothstep( 1.2, 0.2, depth );
	#endif
	vec2 w = ( p - uWakeAt.xy ) / ${WAKE.toFixed(1)} + 0.5;
	if ( uWakeAt.z > 0.0 && w.x > 0.0 && w.y > 0.0 && w.x < 1.0 && w.y < 1.0 ) h += textureLod( uWake, w, 0.0 ).r * uWakeAt.z;
	transformed.y += h;
	vWater = vec3( p.x, h, p.y );
	vec4 worldPos = modelMatrix * vec4( transformed, 1.0 );
	vPlanarCoord = uPlanarMatrix * worldPos;
}`)
        // The sand is made of coarse triangles and the edge of the water is a smooth curve: let the water win where both are about as high
        .replace('#include <project_vertex>', /* glsl */ `#include <project_vertex>
#ifdef SEA
{
	float lift = smoothstep( 0.9, 0.25, waterDepth( vFlat ) );
	if ( lift > 0.0 ) {
		vec4 above = projectionMatrix * ( mvPosition + viewMatrix * vec4( 0.0, 0.55 * lift, 0.0, 0.0 ) );
		gl_Position.z = above.z / above.w * gl_Position.w;
	}
}
#endif`);
      shader.fragmentShader = `${defines}${shader.fragmentShader}`
        .replace('#include <common>', /* glsl */ `#include <common>
${shared}
${SKY_PARS}
${STREET}
uniform vec3 uSunLight, uLight;
uniform sampler2D uPlanarMap;
uniform float uPlanarOn;
float waterFoam;
float waterDeep;
vec3 waterN;`)
        .replace('#include <normal_fragment_maps>', /* glsl */ `
{
	vec2 p = vFlat;
	vec3 toEye = cameraPosition - vec3( p.x, ${body.level.toFixed(3)}, p.y );
	float away = length( toEye );
	waterDeep = waterDepth( p ) + vWater.y;
	float calm = smoothstep( 0.0, 2.4, waterDeep ) * uRough;
	vec4 a = texture2D( uField, p / ${TILE.toFixed(1)} );
	// The same sea, smaller and turned, for the ripples that ride on the waves; and larger, against the repeat
	vec4 b = texture2D( uField, mat2( 0.8, 0.6, -0.6, 0.8 ) * p / ${(TILE / 5.3).toFixed(3)} + uWaterClock * vec2( 0.021, 0.013 ) );
	vec4 c = texture2D( uField, mat2( 0.6, -0.8, 0.8, 0.6 ) * p / ${(TILE * 3.1).toFixed(3)} );
	float fine = 1.0 / ( 1.0 + away * 0.012 );
	vec2 slope = a.yz * ${sea ? '0.85' : '1.0'} + ( b.yz * mat2( 0.8, 0.6, -0.6, 0.8 ) ) * ${sea ? '0.42' : '0.75'} * fine + ( c.yz * mat2( 0.6, -0.8, 0.8, 0.6 ) ) * 0.7;
	slope *= ${sea ? '( 0.25 + 0.75 * calm )' : 'uRough'};
	waterFoam = 0.0;
	#ifdef SEA
		float edge = waterDepth( p );
		// The film on the sand has no waves of its own
		waterDeep = edge + mix( vWater.y, runUp( p ), smoothstep( 0.25, 0.0, edge ) );
		if ( edge < 4.2 && away < 500.0 ) {
			vec3 here = breakers( p, edge );
			float ex = breakers( p + vec2( 0.3, 0.0 ), waterDepth( p + vec2( 0.3, 0.0 ) ) ).x, ez = breakers( p + vec2( 0.0, 0.3 ), waterDepth( p + vec2( 0.0, 0.3 ) ) ).x;
			slope += clamp( ( vec2( ex, ez ) - here.x ) / 0.3, -0.9, 0.9 );
			waterFoam = here.y * 0.9 + here.z * 0.6;
			// The white seam at the edge of the water, and what it leaves floating
			waterFoam += smoothstep( 0.05, 0.012, waterDeep ) * 0.95 + smoothstep( 0.34, 0.03, waterDeep ) * 0.42;
		}
		// White caps, where the crests are sharpest
		waterFoam += smoothstep( 0.5, 1.05, a.w * uRough * uRough ) * 0.8;
	#endif
	vec2 w = ( p - uWakeAt.xy ) / ${WAKE.toFixed(1)} + 0.5;
	if ( uWakeAt.z > 0.0 && w.x > 0.0 && w.y > 0.0 && w.x < 1.0 && w.y < 1.0 ) {
		const float o = 1.5 / 256.0;
		vec4 mid = texture2D( uWake, w );
		slope += vec2( texture2D( uWake, w + vec2( o, 0.0 ) ).r - texture2D( uWake, w - vec2( o, 0.0 ) ).r, texture2D( uWake, w + vec2( 0.0, o ) ).r - texture2D( uWake, w - vec2( 0.0, o ) ).r ) / ( 2.0 * o * ${WAKE.toFixed(1)} ) * uWakeAt.z;
		waterFoam += mid.b * uWakeAt.z;
	}
	if ( uRain > 0.0 && away < 45.0 ) slope += rainRings( p * 0.8, uWaterClock ) * uRain * 0.22 * ( 1.0 - away / 45.0 );
	waterN = normalize( vec3( - slope.x, 1.0, - slope.y ) );
	normal = normalize( ( viewMatrix * vec4( waterN, 0.0 ) ).xyz );
	// Foam is lace, not paint
	float froth = 1.0;
	if ( waterFoam > 0.01 ) {
		vec2 drift = waterN.xz * 0.12;
		vec2 lace = texture2D( uFoam, p * 0.37 + drift ).rg, broad = texture2D( uFoam, p.yx * 0.061 + uWaterClock * 0.004 + drift * 0.2 ).rg;
		float grain = lace.r * 0.44 + texture2D( uFoam, p.yx * 0.93 - drift ).r * 0.22 + broad.r * 0.12 + broad.g * 0.22;
		// Too far off to see single threads, foam is a paler shade of water
		grain = mix( grain, 0.5, smoothstep( 40.0, 160.0, away ) );
		froth = 0.62 + 0.62 * grain;
		// Even the thickest has holes
		waterFoam = min( waterFoam, 0.72 );
		waterFoam = smoothstep( 0.92 - waterFoam, 1.36 - waterFoam * 0.72, grain + 0.06 ) * min( waterFoam * 1.6, 1.0 );
	}
	float nvLook = clamp( dot( waterN, toEye / max( away, 1e-4 ) ), 0.0, 1.0 );
	// Deep water absorption palette (#0a2838 to #143d4d linear), showing subtle clarity looking steeply down
	vec3 deepAbsorption = mix( vec3( 0.0030, 0.0212, 0.0395 ), vec3( 0.0072, 0.0467, 0.0742 ), pow( nvLook, 0.75 ) );
	#ifdef SEA
		vec3 water = mix( vec3( 0.07, 0.33, 0.31 ), deepAbsorption, smoothstep( 0.2, 5.0, waterDeep ) );
	#else
		vec3 water = deepAbsorption;
	#endif
	diffuseColor.rgb = mix( water, vec3( 0.7, 0.75, 0.77 ) * froth, waterFoam );
}`)
        .replace('#include <opaque_fragment>', /* glsl */ `
{
	vec3 toEye = cameraPosition - vec3( vFlat.x, ${body.level.toFixed(3)} + vWater.y, vFlat.y );
	float away = length( toEye );
	vec3 v = toEye / max( away, 1e-4 );
	// Waves too small to see at this distance still tilt the mirror
	float blur = clamp( away / 260.0, 0.0, 1.0 );
	float nv = clamp( dot( waterN, v ), 0.0, 1.0 );
	float om = 1.0 - nv;
	float om2 = om * om;
	// Physically accurate Schlick Fresnel (F0 = 0.02): strong mirror at grazing angles, depth clarity looking steeply down
	float schlick = 0.02 + 0.98 * ( om2 * om2 * om );
	float grazeDamp = uPlanarOn > 0.5
		? ( 1.0 + ${sea ? '1.15' : '0.45'} * blur * uRough )
		: ( 1.0 + ${sea ? '1.8' : '1.1'} * blur * uRough );
	float fresnel = clamp( 0.02 + ( schlick - 0.02 ) / grazeDamp, 0.02, 0.98 );
	vec3 r = reflect( - v, waterN );
	r.y = abs( r.y ) + 0.05 * blur;
	r = normalize( r );
	vec3 mirrored = vec3( 0.0 );
	float found = 0.0;
	if ( uPlanarOn > 0.5 && vPlanarCoord.w > 0.0001 && cameraPosition.y > ${(body.level + 0.02).toFixed(3)} ) {
		vec2 planarUv = vPlanarCoord.xy / max( vPlanarCoord.w, 0.0001 );
		// Multi-scale wave normal UV perturbation, gently damped with distance so distant ripples stay crisp without stretching
		float distort = ${sea ? '0.065' : '0.11'} / ( 1.0 + away * 0.022 );
		vec2 rawMargin = min( planarUv, 1.0 - planarUv );
		float edgeSafe = smoothstep( 0.0, 0.06, min( rawMargin.x, rawMargin.y ) );
		vec2 sampleUv = clamp( planarUv + vec2( waterN.x, waterN.z ) * distort * edgeSafe, vec2( 0.002 ), vec2( 0.998 ) );
		mirrored = min( fromSheet( textureLod( uPlanarMap, sampleUv, 0.0 ).rgb ), vec3( 30.0 ) );
		// Soft edge fade when projected coordinate approaches or leaves the reflection frustum
		found = smoothstep( 0.0, 0.025, min( rawMargin.x, rawMargin.y ) );
	} else if ( uStreetOn > 0.0 ) {
		vec3 off = vec3( vFlat.x, ${body.level.toFixed(3)}, vFlat.y ) - uStreetAt;
		float near = uStreetOn * ( 1.0 - smoothstep( 70.0, 170.0, length( off ) ) );
		if ( near > 0.0 ) {
			float along = dot( off, r );
			vec3 way = off + r * ( - along + sqrt( max( along * along - dot( off, off ) + 32400.0, 0.0 ) ) );
			mirrored = min( fromSheet( textureLod( uStreet, way, 0.6 + 1.4 * blur ).rgb ), vec3( 30.0 ) );
			found = near;
		}
	}
	// The sky with its clouds is the dearest part, and mostly the mirror already holds it
	if ( found < 0.999 ) mirrored = mix( skyFull( r ), mirrored, found );
	// Whether the sun reaches this spot, from what the lamp has just done here
	float direct = 1.0;
	#if NUM_DIR_LIGHTS > 0
		float would = max( dot( normal, directionalLights[ 0 ].direction ), 0.0 ) * directionalLights[ 0 ].color.g * diffuseColor.g * 0.3183;
		direct = clamp( reflectedLight.directDiffuse.g / max( would, 1e-4 ), 0.0, 1.0 );
	#endif
	// Light through the thin top of a wave towards the eye
	outgoingLight += uSunLight * direct * vec3( 0.02, 0.2, 0.17 ) * ${sea ? '1.0' : '0.18'} * max( vWater.y + 0.1, 0.0 ) * 2.4 * pow( max( dot( - v.xz, normalize( uLight.xz + 1e-4 ) ), 0.0 ), 2.0 );
	float cover = 1.0;
	#ifdef SEA
		cover = max( 1.0 - exp( - max( waterDeep, 0.0 ) * 1.15 ), waterFoam ) * smoothstep( 0.0, 0.03, waterDeep );
	#endif
	float shine = fresnel * ( 1.0 - 0.85 * waterFoam );
	outgoingLight = mix( outgoingLight, mirrored, shine );
	// Sparks of the sun: single ones close by, a glittering path far off
	vec3 h = normalize( uLight + v );
	float nh = max( dot( waterN, h ), 0.0 );
	float sharp = mix( 900.0, 170.0, sqrt( blur ) );
	float glint = pow( nh, sharp ) * sharp * 0.055 + pow( nh, 48.0 ) * 0.22;
	outgoingLight += uSunLight * glint * direct * ( 1.0 - waterFoam ) * ( 0.25 + 0.75 * ( 1.0 - blur ) ) * 0.75;
	diffuseColor.a = max( cover, min( shine * smoothstep( 0.0, 0.05, waterDeep ), 1.0 ) );
	#ifdef SEA
		if ( waterDeep < 0.0 ) discard;
	#endif
}
#include <opaque_fragment>`);
    });
    expose(mat);
    return mat;
  }

  /** Height of the waves at a point, worked out as the graphics chip does, m above the level */
  heightAt(x: number, z: number) {
    let h = 0;
    for (const t of this.trains) h += Math.sin(((t.kx * x + t.kz * z) * 2 * Math.PI) / TILE - t.phase - t.speed * this.clock) * t.height;
    return h * this.uniforms.uRough.value;
  }

  /** Something hits or stirs the water. @param push m the surface is moved by, @param wide m */
  push(slot: 0 | 1, x: number, z: number, push: number, wide: number) {
    const p = (this.wakePass.material.uniforms.uPush.value as THREE.Vector4[])[slot];
    p.set((x - this.at.x) / WAKE + 0.5, (z - this.at.y) / WAKE + 0.5, push, (WAKE / wide) ** 2);
    if (push) this.stir = 9;
  }

  update(dt: number, camera: THREE.Vector3, light: THREE.Vector3, wind: number, car: THREE.Vector3) {
    this.mesh.position.x = camera.x;
    this.mesh.position.z = camera.z;
    this.mesh.updateMatrixWorld();
    this.clock += dt;
    this.uniforms.uWaterClock.value = this.clock;
    this.uniforms.uLight.value.copy(light);
    const rough = this.uniforms.uRough;
    rough.value += ((this.body.kind === 'sea' ? 0.55 + 0.45 * wind : 0.7 + 0.3 * wind) - rough.value) * Math.min(1, dt);
    // Thirty times a second is enough for the eye
    this.due -= dt;
    if (this.due <= 0) {
      this.due = Math.max(this.due + 1 / 31, 0);
      const uniform = this.fieldPass.material.uniforms.uTrain.value as THREE.Vector4[];
      for (let i = 0; i < this.trains.length; i++) {
        const t = this.trains[i];
        uniform[i].set(t.kx, t.kz, t.height, (t.phase + t.speed * this.clock) % (2 * Math.PI));
      }
      this.fieldPass.run(this.renderer, this.field);
    }
    this.follow(dt, car);
  }

  private follow(dt: number, car: THREE.Vector3) {
    const { wakePass, wake } = this;
    const size = wake[0].width;
    const dot = WAKE / size;
    const [x, z] = [Math.round(car.x / dot) * dot, Math.round(car.z / dot) * dot];
    if (Number.isNaN(this.at.x)) this.at.set(x, z);
    if (this.stir <= 0) {
      this.uniforms.uWakeAt.value.z = 0;
      this.at.set(x, z);
      return;
    }
    this.stir -= dt;
    this.wakeDue = Math.min(this.wakeDue + dt, 0.05);
    const u = wakePass.material.uniforms;
    while (this.wakeDue >= 1 / 60) {
      this.wakeDue -= 1 / 60;
      u.uLast.value = wake[0].texture;
      (u.uShift.value as THREE.Vector2).set((x - this.at.x) / WAKE, (z - this.at.y) / WAKE);
      this.at.set(x, z);
      wakePass.run(this.renderer, wake[1]);
      wake.reverse();
      // Each push counts once
      for (const p of u.uPush.value as THREE.Vector4[]) p.z = 0;
    }
    this.uniforms.uWake.value = wake[0].texture;
    this.uniforms.uWakeAt.value.set(this.at.x, this.at.y, Math.min(1, this.stir / 2));
  }

  dispose() {
    this.field.dispose();
    for (const w of this.wake) w.dispose();
    this.fieldPass.dispose();
    this.wakePass.dispose();
    this.bed?.dispose();
    this.foam.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** Rings around the camera, close together near it and far apart at the horizon */
function sheet(around: number, rings: number) {
  const near = 1.2, far = 9500;
  const position = new Float32Array((around * rings + 1) * 3);
  const normal = new Float32Array(position.length);
  for (let i = 1; i < normal.length; i += 3) normal[i] = 1;
  for (let j = 0; j < rings; j++) {
    // Evenly at first, then ever wider
    const t = j / (rings - 1);
    const r = near + 60 * t + (far - near - 60) * t ** 9;
    for (let i = 0; i < around; i++) {
      const a = ((i + (j % 2) * 0.5) / around) * 2 * Math.PI;
      position.set([Math.sin(a) * r, 0, Math.cos(a) * r], (j * around + i + 1) * 3);
    }
  }
  const index: number[] = [];
  for (let i = 0; i < around; i++) index.push(0, 1 + i, 1 + ((i + 1) % around));
  for (let j = 0; j + 1 < rings; j++) for (let i = 0; i < around; i++) {
    const [a, b] = [1 + j * around + i, 1 + j * around + ((i + 1) % around)];
    index.push(a, a + around, b, b, a + around, b + around);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setIndex(index);
  return g;
}
