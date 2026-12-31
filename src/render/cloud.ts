import * as THREE from 'three';
import { AERIAL_UNIFORM } from './aerial';
import { rainLight } from './car/motion';
import { FLOATS, type Lasting, Trail, TRAIL_GLSL } from './aerosol';
import { isF1Car } from '../physics/carSpec';
import { smoothstep } from '../physics/util';
import type { Vehicle } from '../physics/vehicle';
import { CLIMATE, type Daylight } from './climate';
import { HEADLIGHT, HEADLIGHT_GLSL } from './headlight';
import { overwrite, Pass, type Sight, SIGHT, smallTarget } from './pass';
import { disc, plumeMaterial } from './plume';
import { CAR, SUN_LOOK, WIDE } from './softShadows';

/** Dots along a side of the map of the cloud, and how far from the eye they get twice as coarse, m. It has no end */
const MAP = 256;
const FINE_TO = 34;
/** Looks for where on a line of sight the cloud begins and ends, and steps between the two */
const PROBES = 10;
/** Dots along a side of the block of noise */
const BLOCK = 32;
/** After so many metres all sizes of eddies come round at once */
const EVERY = 200;

let block: THREE.Data3DTexture | undefined;

/** Eddies, without a seam: red, soft ones; green, round heads of cloud with creases between them */
function eddies() {
  if (block) return block;
  const n = BLOCK, data = new Uint8Array(n * n * n * 2);
  const hash = (x: number, y: number, z: number, s: number) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ Math.imul(s, 2147483647 / 7);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const ease = (t: number) => t * t * (3 - 2 * t);
  const lattice = (c: number, s: number) => Float32Array.from({ length: c ** 3 }, (_, k) => hash(k % c, Math.floor(k / c) % c, Math.floor(k / c / c), s));
  const soft = (c: number, s: number) => {
    const g = lattice(c, s);
    return (x: number, y: number, z: number) => {
      const X = x * c, Y = y * c, Z = z * c, i = Math.floor(X), j = Math.floor(Y), k = Math.floor(Z), u = ease(X - i), v = ease(Y - j), w = ease(Z - k);
      const at = (a: number, b: number, d: number) => g[((k + d) % c) * c * c + ((j + b) % c) * c + ((i + a) % c)];
      const row = (b: number, d: number) => at(0, b, d) * (1 - u) + at(1, b, d) * u;
      return (row(0, 0) * (1 - v) + row(1, 0) * v) * (1 - w) + (row(0, 1) * (1 - v) + row(1, 1) * v) * w;
    };
  };
  const heads = (c: number, s: number) => {
    const g = [lattice(c, s), lattice(c, s + 1), lattice(c, s + 2)];
    return (x: number, y: number, z: number) => {
      const X = x * c, Y = y * c, Z = z * c, i = Math.floor(X), j = Math.floor(Y), k = Math.floor(Z);
      let near = 9;
      for (let d = -1; d <= 1; d++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const o = ((k + d + c) % c) * c * c + ((j + b + c) % c) * c + ((i + a + c) % c);
        near = Math.min(near, (i + a + g[0][o] - X) ** 2 + (j + b + g[1][o] - Y) ** 2 + (k + d + g[2][o] - Z) ** 2);
      }
      return Math.max(0, 1 - Math.sqrt(near));
    };
  };
  const [s1, s2, s3, h1, h2] = [soft(4, 1), soft(8, 2), soft(16, 3), heads(5, 4), heads(10, 7)];
  for (let k = 0, o = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++, o += 2) {
    const x = (i + 0.5) / n, y = (j + 0.5) / n, z = (k + 0.5) / n;
    data[o] = 255 * Math.min(1, Math.max(0, 0.5 + 1.5 * (0.55 * s1(x, y, z) + 0.3 * s2(x, y, z) + 0.15 * s3(x, y, z) - 0.5)));
    data[o + 1] = 255 * Math.min(1, Math.max(0, 0.5 + 1.35 * (0.65 * h1(x, y, z) + 0.35 * h2(x, y, z) - 0.42)));
  }
  block = new THREE.Data3DTexture(data, n, n, n);
  block.format = THREE.RGFormat;
  block.wrapS = block.wrapT = block.wrapR = THREE.RepeatWrapping;
  block.magFilter = THREE.LinearFilter;
  block.minFilter = THREE.LinearMipmapLinearFilter;
  block.generateMipmaps = true;
  block.unpackAlignment = 2;
  block.needsUpdate = true;
  return block;
}

const lightness = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

const WARP = /* glsl */ `
uniform vec3 uMapEye;
/** From metres beside the eye to -1..1 on the map, and back */
vec2 toMap( vec2 p ) { return p / ( ${FINE_TO.toFixed(1)} + abs( p ) ); }
vec2 offMap( vec2 q ) { return q * ${FINE_TO.toFixed(1)} / max( 1.0 - abs( q ), 1e-3 ); }
/** Dots of the map for a metre */
float dotsAt( vec2 p ) { vec2 r = ${FINE_TO.toFixed(1)} + abs( p ); float far = max( r.x, r.y ); return ${(FINE_TO * MAP / 2).toFixed(1)} / ( far * far ); }`;

/** For any pass that lays the cloud over the light of the picture */
export const CLOUD_OVER = /* glsl */ `
uniform sampler2D uCloud;
uniform bool uClouded;
/** Drawn coarser than the picture: of the four dots around, those count that look as far as this one */
vec3 throughCloud( vec3 light, float deep ) {
	// Most of the picture has none of it: one look at all four settles that
	if ( textureLod( uCloud, vAt, 0.0 ).a > 0.999 ) return light;
	ivec2 size = textureSize( uCloud, 0 ), full = textureSize( uDepth, 0 );
	vec2 q = vAt * vec2( size ) - 0.5, f = fract( q );
	ivec2 i0 = ivec2( floor( q ) );
	vec4 sum = vec4( 0.0 );
	float all = 0.0;
	for ( int k = 0; k < 4; k ++ ) {
		ivec2 o = ivec2( k & 1, k >> 1 ), i = clamp( i0 + o, ivec2( 0 ), size - 1 );
		vec2 g = mix( 1.0 - f, f, vec2( o ) );
		float other = away( texelFetch( uDepth, ivec2( ( vec2( i ) + 0.5 ) / vec2( size ) * vec2( full ) ), 0 ).r );
		float w = ( g.x * g.y + 1e-4 ) / ( 0.03 + abs( other - deep ) / max( min( other, deep ), 0.1 ) );
		sum += texelFetch( uCloud, i, 0 ) * w;
		all += w;
	}
	sum /= all;
	return light * sum.a + sum.rgb;
}`;

/** Whatever `aerial.ts` made of the fog, for a pass that knows the way itself */
function air() {
  const chunk = THREE.ShaderChunk.fog_pars_fragment;
  if (!chunk.includes('throughAir')) return 'vec3 vAerialOffset; vec3 throughAir( vec3 light ) { return light; }';
  return chunk.replace('#ifdef USE_FOG', '').replace(/#endif\s*$/, '').replace('varying vec3 vAerialOffset', 'vec3 vAerialOffset').replaceAll('cameraPosition', 'uMapEye');
}

/** One, two, one over nine dots that look as far: exactly what makes neighbours even that took turns */
const EVEN_CLOUD = /* glsl */ `
varying vec2 vAt;
uniform sampler2D uRaw;
${SIGHT}
void main() {
	ivec2 at = ivec2( gl_FragCoord.xy ), size = textureSize( uRaw, 0 );
	vec2 dots = vec2( textureSize( uDepth, 0 ) ) / vec2( size );
	float deep = away( texelFetch( uDepth, ivec2( ( vec2( at ) + 0.5 ) * dots ), 0 ).r );
	vec4 sum = vec4( 0.0 );
	float all = 0.0;
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		ivec2 i = clamp( at + ivec2( x, y ), ivec2( 0 ), size - 1 );
		float other = away( texelFetch( uDepth, ivec2( ( vec2( i ) + 0.5 ) * dots ), 0 ).r );
		float w = float( ( 2 - abs( x ) ) * ( 2 - abs( y ) ) ) / ( 0.06 + abs( other - deep ) / max( min( other, deep ), 0.1 ) );
		sum += texelFetch( uRaw, i, 0 ) * w;
		all += w;
	}
	gl_FragColor = sum / all;
}`;

const march = (steps: number) => /* glsl */ `
varying vec2 vAt;
uniform sampler2D uMap;
uniform highp sampler3D uEddies;
uniform highp sampler2DShadow uShade;
uniform sampler2D uLampMap;
uniform mat4 uToShade, uUnlook;
uniform mat3 uBeamTurn, uStretch, uStretchWide;
uniform vec4 uLampBox, uSunPlan[ 17 ], uOwn, uTail;
uniform vec3 uToLight, uLight, uSky, uSoil, uBeamAt, uBeam, uPast, uPastWide;
uniform vec2 uSlab;
uniform float uExposure, uNight, uFlash, uTime, uRear;
uniform bool uShadows;
${SIGHT}
${WARP}
${SUN_LOOK}
${HEADLIGHT_GLSL}
${air()}
vec4 mapAt( vec2 p, float wide ) {
	return textureLod( uMap, toMap( p ) * 0.5 + 0.5, max( log2( wide * dotsAt( p ) ), 0.0 ) );
}
/** Share of a bell that lies below, close to its integral; its slope is the bell */
float below( float y ) { return 0.5 + 0.5 * tanh( clamp( 0.8 * y, - 9.0, 9.0 ) ); }
float lobe( float g, float along ) { float d = 1.0 + g * g - 2.0 * g * along; return ( 1.0 - g * g ) / ( 12.566 * d * sqrt( d ) ); }
void main() {
	ivec2 full = textureSize( uDepth, 0 );
	float deep = away( texelFetch( uDepth, ivec2( vAt * vec2( full ) ), 0 ).r );
	vec3 ray = vec3( ( vAt * 2.0 - 1.0 ) * uWide + uLean, - 1.0 );
	float reach = min( deep * length( ray ), 420.0 );
	ray = normalize( mat3( uUnlook ) * ray );
	gl_FragColor = vec4( 0.0, 0.0, 0.0, 1.0 );
	// Between the lowest and the highest of it
	float slope = abs( ray.y ) < 1e-4 ? 1e-4 : ray.y;
	vec2 cut = ( uSlab - uMapEye.y ) / slope;
	float from = max( min( cut.x, cut.y ), 0.0 ), to = min( max( cut.x, cut.y ), reach );
	if ( to <= from ) return;
	float first = - 1.0, last = - 1.0, flat1 = length( ray.xz );
	for ( int i = 0; i < ${PROBES}; i ++ ) {
		vec2 u = ( vec2( i, i + 1 ) ) / ${PROBES.toFixed(1)};
		vec2 t = from + ( to - from ) * u * u;
		vec4 m = mapAt( ray.xz * 0.5 * ( t.x + t.y ), max( t.y - t.x, 0.5 ) * flat1 );
		if ( m.r < 0.004 ) continue;
		if ( first < 0.0 ) first = t.x;
		last = t.y;
	}
	if ( first < 0.0 ) return;
	float along = dot( ray, uToLight ), sunUp = smoothstep( - 0.03, 0.08, uToLight.y ), steep = max( uToLight.y, 0.14 );
	vec3 phase = vec3( mix( lobe( 0.72, along ), lobe( - 0.2, along ), 0.35 ), 0.6 * lobe( 0.42, along ), 0.42 * lobe( 0.12, along ) );
	vec4 a = uToShade * vec4( uMapEye, 1.0 ), b = uToShade * vec4( ray, 0.0 );
	vec3 toOwn = uOwn.xyz - uMapEye;
	float own2 = dot( toOwn, toOwn );
	vec3 relief = normalize( mix( vec3( 0.0, 1.0, 0.0 ), uToLight, 0.7 * sunUp ) ) * 0.55;
	float left = 1.0, raw = 0.0, middle = 0.0, all = 0.0;
	vec3 light = vec3( 0.0 );
	// Neighbours take turns, which is evened out as it is laid over the picture
	ivec2 turn = ivec2( gl_FragCoord.xy ) & 1;
	float shift = ( float( ( turn.x ^ turn.y ) * 2 + turn.y ) + 0.5 ) * 0.25 - 0.5;
	float tight = clamp( from > 0.0 ? 1.0 : ( last - first ) / 12.0, 0.0, 1.0 );
	for ( int i = 0; i < ${steps}; i ++ ) {
		vec2 u = clamp( ( vec2( i, i + 1 ) + shift ) / ${steps.toFixed(1)}, 0.0, 1.0 );
		if ( i == 0 ) u.x = 0.0;
		if ( i == ${steps - 1} ) u.y = 1.0;
		// Closer together near an eye that stands in it
		u = mix( u, u * u, 0.6 * tight );
		vec2 t = first + ( last - first ) * u;
		float wide = t.y - t.x, mid = 0.5 * ( t.x + t.y );
		vec3 off = ray * mid;
		// Billows as high as a car push it aside, up and down: without them it would be a tube with straight sides
		vec2 swell = textureLod( uEddies, ( uPastWide + uStretchWide * off ) * 0.045, log2( max( wide * 0.72, 1.0 ) ) ).rg - 0.5;
		vec4 m = mapAt( off.xz + vec2( 2.2, - 2.2 ) * swell.r, wide * flat1 * 0.7 );
		if ( m.r < 0.001 ) continue;
		float high = max( m.b / m.r, 0.05 ), core = m.g / m.r;
		core += high * 3.4 * smoothstep( 0.4, 1.2, high ) * swell.g;
		vec2 y = ( ray.y * t - core ) / high;
		float across = abs( y.y - y.x ) < 0.05 ? 0.4 * ( 1.0 - pow( tanh( 0.4 * ( y.x + y.y ) ), 2.0 ) ) : ( below( y.y ) - below( y.x ) ) / ( y.y - y.x );
		float thick = m.r / high * across;
		// Eddies, drawn out where they rush past, and none finer than a step or a dot
		vec3 q = uPast + uStretch * off;
		float fine = max( wide * 0.5, mid * 0.012 );
		float n1 = textureLod( uEddies, q * 0.115, log2( max( fine * 3.7, 1.0 ) ) ).g;
		vec2 n2 = textureLod( uEddies, q * 0.37 + vec3( 0.0, - 0.11 * uTime, 0.03 * uTime ), log2( max( fine * 11.8, 1.0 ) ) ).rg;
		float n = 0.55 * n1 + 0.25 * n2.g + 0.2 * n2.r;
		float rim = 1.0 - smoothstep( 0.05, 0.9, thick );
		float torn = clamp( 1.0 + ( n - 0.5 ) * mix( 1.7, 5.5, rim ), 0.0, 2.6 );
		thick *= torn;
		if ( thick < 1e-4 ) continue;
		// The eye does not see what lies right on it, and between it and the car it follows a driver has to see something
		thick *= smoothstep( 0.2, 1.8, mid );
		vec3 body = ( uMapEye + off - uBeamAt ) * uBeamTurn;
		// None in the car itself, wherever its own trail begins
		thick *= smoothstep( 0.0, 0.45, length( max( abs( body - vec3( 0.0, 0.05, - 0.5 * uBeam.z ) ) - vec3( 0.75, 0.6, 0.5 * uBeam.z - 0.2 ), 0.0 ) ) );
		float some = thick * wide;
		if ( uOwn.w > 0.0 && mid * mid < own2 * 1.4 ) {
			// However much there is, never more than so much of it
			float part = clamp( dot( off, toOwn ) / own2, 0.0, 1.0 ), beside = length( off - toOwn * part );
			float most = mix( 0.4, 2.6, smoothstep( 0.8, 3.6, beside ) );
			some = mix( some, max( most - raw, 0.0 ) * ( 1.0 - exp( - some / most ) ), uOwn.w );
		}
		raw += some;
		float goes = exp( - some );
		// How much of it lies on the way to the sun, and to the sky above
		float over = m.r * ( 1.0 - below( ( off.y - core ) / high ) );
		vec4 toSun = mapAt( off.xz + uToLight.xz / steep * high, 2.0 );
		float deepSun = 0.5 * ( over + toSun.r * ( 1.0 - below( ( off.y + high - toSun.g / max( toSun.r, 1e-3 ) ) / high ) ) ) / steep;
		float lit = sunUp;
		if ( uShadows && sunUp > 0.0 ) {
			vec3 at = a.xyz + b.xyz * mid;
			lit *= min( sunLook( uShade, at, ${WIDE} ), sunLook( uShade, at, ${CAR} ) );
		}
		// Which side of an eddy this is
		float more = 0.6 * textureLod( uEddies, ( q + relief ) * 0.115, 1.0 ).g + 0.4 * textureLod( uEddies, ( q + relief ) * 0.37, 1.0 ).g;
		float open = clamp( 1.0 + ( 0.6 * n1 + 0.4 * n2.g - more ) * 1.9 + 0.7 * swell.g, 0.45, 1.6 );
		vec3 tone = mix( vec3( 0.97, 0.98, 1.0 ), vec3( 0.62, 0.5, 0.37 ), clamp( m.a / m.r, 0.0, 1.0 ) );
		vec3 sun = uLight * lit * 2.2 * dot( phase, exp( - deepSun * vec3( 1.0, 0.42, 0.14 ) ) );
		float up = exp( - 0.55 * over );
		vec3 sky = 0.318 * ( uSky * mix( 0.74, 1.0, up ) + uSoil * 0.35 );
		vec3 glow = ( sun * mix( 1.0, open, 0.7 ) + sky * open ) * tone + uFlash * 0.8;
		vec3 p = uMapEye + off;
		if ( uNight > 0.02 ) {
			vec2 on = ( p.xz - uLampBox.xy ) * uLampBox.zw;
			if ( on.x > 0.0 && on.y > 0.0 && on.x < 1.0 && on.y < 1.0 ) {
				vec2 lamp = textureLod( uLampMap, on, 0.0 ).rg;
				if ( lamp.r > 0.002 ) {
					float under = lamp.g / lamp.r - p.y;
					glow += vec3( 1.0, 0.66, 0.34 ) * lamp.r * ( under > 0.0 ? 1.0 / ( 1.0 + under * under * 0.012 ) : exp( under * 0.9 ) ) * 1.5 * uNight * exp( - 0.4 * over );
				}
			}
		}
		if ( uBeam.x + uRear > 0.02 ) {
			vec3 tail = body + vec3( 0.0, 0.1, uBeam.z + 0.25 );
			// Red light goes round in it: a halo that dies away with what lies between
			if ( tail.z < 1.0 ) glow += vec3( 0.85, 0.035, 0.015 ) * uRear * exp( - 0.35 * m.r / high * length( tail ) ) * 0.55 / ( 0.35 + dot( tail, tail ) );
			if ( uNight > 0.04 && body.z > 0.35 ) glow += headLight( body ) * uBeam.x * uNight * 0.012;
		}
		if ( uTail.w > 0.02 ) {
			vec3 tail = p - uTail.xyz;
			glow += vec3( 0.85, 0.035, 0.015 ) * uTail.w * exp( - 0.35 * m.r / high * length( tail ) ) * 0.55 / ( 0.35 + dot( tail, tail ) );
		}
		light += glow * left * ( 1.0 - goes );
		middle += mid * left * ( 1.0 - goes );
		all += left * ( 1.0 - goes );
		left *= goes;
		if ( left < 0.01 ) break;
	}
	if ( all < 0.002 ) return;
	vAerialOffset = ray * ( middle / all );
	light = throughAir( light / all ) * all;
	gl_FragColor = vec4( min( light * uExposure, vec3( 60.0 ) ), left );
}`;

/**
 * The cloud of fine water behind every car as one body. Its history (see `Trail`) is drawn from above onto a small map
 * around the eye: for each spot, how much hangs over it, how high and how spread out. That map is fine near the eye, coarse
 * far away and has no end, so a line of sight can be followed through the whole cloud with a dozen looks at it, however many
 * cars there are. Without a sheet to lay it over it is drawn as soft veils instead, one for each stretch of the same history.
 */
export class Cloud {
  readonly trail: Trail;
  /** Veils: only for those who have no `Lens` */
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  /** Whether the lens draws it */
  marched = false;
  /** The car the camera follows, and how much of the cloud on the way to it is to be seen through, 0..1 */
  readonly own = new THREE.Vector4();
  /** The red light at the back of the nearest other car, and how strong */
  readonly tail = { value: new THREE.Vector4(0, 0, 0, 0) };
  /** s between two veils: they are far wider than what the lens needs, so there are fewer of them */
  private readonly apart: number;
  private readonly ring = new THREE.Color();
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly now = { value: new THREE.Vector2() };
  private readonly wind = { value: new THREE.Vector2() };
  private map?: THREE.WebGLRenderTarget;
  private stamp?: { scene: THREE.Scene; camera: THREE.Camera; material: THREE.ShaderMaterial };
  private walk?: Pass;
  private raw?: THREE.WebGLRenderTarget;
  private picture?: THREE.WebGLRenderTarget;
  private even?: Pass;
  private readonly eye = { value: new THREE.Vector3() };
  private readonly before = new THREE.Vector3();
  private readonly went = new THREE.Vector3();
  private readonly along = new THREE.Vector3();
  private readonly pastEye = new THREE.Vector3();
  /** The coarse ones are drawn out less: they do not get past the eye within a few pictures */
  private readonly small = { past: new THREE.Vector3(), stretch: new THREE.Matrix3(), out: 1, by: 0.055 };
  private readonly large = { past: new THREE.Vector3(), stretch: new THREE.Matrix3(), out: 1, by: 0.02 };

  constructor(private readonly lasting: Lasting, puffs: { value: THREE.Texture }, shade: boolean, heightAt: (x: number, z: number) => number) {
    this.trail = new Trail(lasting, heightAt);
    this.apart = Math.max(lasting.step, 0.06);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.trail.data, FLOATS);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    this.mesh = new THREE.Mesh(this.dress(disc()), plumeMaterial(puffs, shade, { uTrailNow: this.now, uTrailWind: this.wind, uTail: this.tail }, 'cloud'));
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    // Over the handfuls of water, as the lens lays it: they fly inside it, and drawn on top they would be dark spots on it
    this.mesh.renderOrder = 7;
    this.mesh.visible = false;
  }

  private dress(g: THREE.InstancedBufferGeometry) {
    ['trailFrom', 'trailWay', 'trailBody', 'trailWind'].forEach((name, i) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    return g;
  }

  clear() {
    this.trail.clear();
    this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  /** After everything has been added for this step */
  update(dt: number, wind: THREE.Vector2) {
    const { trail, buffer } = this, { fresh } = trail;
    trail.update(dt, wind);
    trail.step = this.marched ? this.lasting.step : this.apart;
    this.tail.value.w = 0;
    if (fresh[1] >= 0) {
      buffer.addUpdateRange(fresh[0] * FLOATS, (fresh[1] - fresh[0] + 1) * FLOATS);
      buffer.needsUpdate = true;
      fresh[0] = Infinity;
      fresh[1] = -1;
    }
    this.now.value.set(trail.now, trail.life);
    this.wind.value.set(trail.windX, trail.windZ);
    this.mesh.geometry.instanceCount = trail.used;
    this.mesh.visible = trail.lively && !this.marched;
  }

  /** What the lens needs of the graphics chip: a map of half precision that adds up */
  static able(renderer: THREE.WebGLRenderer) {
    return renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  }

  /** @param shared uniforms of the light in the air. @param steps along each line of sight */
  private make(sight: Sight, shared: Record<string, THREE.IUniform>, steps: number) {
    this.map = smallTarget({ minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true });
    this.map.setSize(MAP, MAP);
    this.raw = smallTarget();
    this.picture = smallTarget({ minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.even = overwrite('CloudEven', { ...sight, uRaw: { value: this.raw.texture } }, EVEN_CLOUD);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const material = new THREE.ShaderMaterial({
      name: 'CloudMap', depthTest: false, depthWrite: false, toneMapped: false, transparent: true, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation,
      uniforms: { uTrailNow: this.now, uTrailWind: this.wind, uMapEye: this.eye },
      vertexShader: /* glsl */ `
${TRAIL_GLSL}
${WARP}
flat varying vec4 vMuch, vAxes;
flat varying vec2 vFrom, vHigh;
varying vec2 vMap;
void main() {
	vec3 size;
	vec4 at = trailAt( size );
	vec2 off = at.xz - uMapEye.xz;
	// Never narrower than the map can show
	float least = 0.8 / dotsAt( off );
	vec2 half1 = max( size.xy, vec2( least ) );
	vFrom = off;
	vAxes = vec4( trailWay.xy / half1.x, vec2( trailWay.y, - trailWay.x ) / half1.y );
	// Heights from the eye: half as many digits as a height above the sea needs
	vMuch = vec4( at.w / ( 6.2832 * half1.x * half1.y ), trailFrom.y - uMapEye.y, at.y - trailFrom.y, trailWind.w );
	vHigh = vec2( size.z, 0.0 );
	vec2 corner = off + trailWay.xy * ( position.x * 3.1 * half1.x ) + vec2( trailWay.y, - trailWay.x ) * ( position.y * 3.1 * half1.y );
	vMap = toMap( corner );
	gl_Position = at.w > 1e-3 ? vec4( vMap, 0.0, 1.0 ) : vec4( 2.0, 2.0, 2.0, 1.0 );
}`,
      fragmentShader: /* glsl */ `
flat varying vec4 vMuch, vAxes;
flat varying vec2 vFrom, vHigh;
varying vec2 vMap;
${WARP}
void main() {
	vec2 p = offMap( vMap ) - vFrom, q = vec2( dot( p, vAxes.xy ), dot( p, vAxes.zw ) );
	float bell = max( exp( - 0.5 * dot( q, q ) ) - 0.0111, 0.0 ) * 1.0112, much = bell * vMuch.x;
	// What the whirls lift in the middle rolls over and comes down at the sides
	float high = vMuch.y + vMuch.z * ( 0.5 + 0.5 * exp( - 0.4 * q.y * q.y ) );
	gl_FragColor = much * vec4( 1.0, high, vHigh.x, vMuch.w );
}`,
    });
    const mesh = new THREE.Mesh(this.dress(g), material), scene = new THREE.Scene();
    mesh.frustumCulled = false;
    scene.add(mesh);
    this.stamp = { scene, camera: new THREE.Camera(), material };
    const u = CLIMATE, uniforms = {
      ...sight, ...HEADLIGHT, uMap: { value: this.map.texture }, uEddies: { value: eddies() }, uMapEye: this.eye, uAerial: AERIAL_UNIFORM,
      uShade: shared.uShade, uSunPlan: shared.uSunPlan, uToShade: shared.uToShade, uUnlook: shared.uUnlook, uToLight: shared.uToLight, uLight: shared.uLight, uExposure: shared.uExposure,
      uShadows: { value: false }, uSky: { value: new THREE.Color() }, uSoil: { value: new THREE.Color() }, uSlab: { value: new THREE.Vector2() }, uTime: { value: 0 }, uRear: { value: 0 },
      uPast: { value: this.small.past }, uStretch: { value: this.small.stretch }, uPastWide: { value: this.large.past }, uStretchWide: { value: this.large.stretch }, uOwn: { value: this.own }, uTail: this.tail, uFlash: u.uFlash,
      uNight: u.uNight, uLampMap: u.uLampMap, uLampBox: u.uLampBox, uBeamAt: u.uBeamAt, uBeam: u.uBeam, uBeamTurn: u.uBeamTurn,
    };
    this.walk = overwrite('Cloud', uniforms, march(steps));
  }

  /** Has its programs made before anybody drives */
  warm(renderer: THREE.WebGLRenderer, sight: Sight, shared: Record<string, THREE.IUniform>, steps: number) {
    if (!Cloud.able(renderer)) return;
    if (!this.walk) this.make(sight, shared, steps);
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(this.map!);
    renderer.compile(this.stamp!.scene, this.stamp!.camera);
    renderer.setRenderTarget(before);
    this.walk!.warm(renderer, this.raw!);
    this.even!.warm(renderer, this.picture!);
  }

  /** @returns the finished light of the cloud, with what still comes through it in alpha; nothing if there is none */
  draw(renderer: THREE.WebGLRenderer, sight: Sight, shared: Record<string, THREE.IUniform>, light: Daylight, width: number, height: number, steps: number, dt: number, car: Vehicle) {
    const { trail, eye, own } = this;
    if (!trail.lively) return undefined;
    if (!this.walk) this.make(sight, shared, steps);
    const { map, stamp, walk, picture } = this, u = walk!.material.uniforms;
    if (picture!.width !== width || picture!.height !== height) { picture!.setSize(width, height); this.raw!.setSize(width, height); }
    eye.value.setFromMatrixPosition(shared.uUnlook.value);
    this.rush(dt);
    // From behind the wheel nothing of it lies ahead, and from far away nobody drives
    const { x, y, z } = car.position, gap = Math.hypot(x - eye.value.x, y - eye.value.y, z - eye.value.z);
    own.set(x, y + 0.15, z, smoothstep(1.6, 2.8, gap) * (1 - smoothstep(11, 15, gap)));
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < trail.used; i++) {
      const o = i * FLOATS;
      if (trail.data[o + 8] <= 0 || trail.now - trail.data[o + 3] > trail.life) continue;
      const s = trail.at(i), floor = trail.data[o + 1];
      low = Math.min(low, floor);
      high = Math.max(high, floor + s.y + 3 * s.high);
    }
    if (low > high) return undefined;
    u.uSlab.value.set(low - 0.1, high);
    u.uTime.value = trail.now;
    u.uRear.value = Math.max(CLIMATE.uBeam.value.y, isF1Car(car.spec) ? 0.8 * rainLight(car) : 0);
    u.uShadows.value = !!shared.uShade.value;
    // What stands upright is lit by the ring of sky around it as much as from above: at dusk that is where the colour is
    const { uSkyHorizon, uSkySide, uSkyAway } = CLIMATE, sky: THREE.Color = u.uSky.value;
    const ring = this.ring.copy(uSkySide.value).multiplyScalar(2).add(uSkyHorizon.value).add(uSkyAway.value).multiplyScalar(Math.PI / 4);
    sky.copy(light.hemiSky).multiplyScalar(light.hemi);
    const above = lightness(sky), around = lightness(ring);
    sky.lerp(ring.multiplyScalar(Math.min(1, (1.2 * above) / Math.max(around, 1e-6))), 0.6);
    u.uSoil.value.copy(light.hemiGround).multiplyScalar(light.hemi);
    const before = renderer.getRenderTarget(), { autoUpdate, needsUpdate } = renderer.shadowMap, colour = renderer.getClearColor(this.clearTo), alpha = renderer.getClearAlpha();
    renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false;
    (stamp!.scene.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry.instanceCount = trail.used;
    renderer.setClearColor(0, 0);
    renderer.setRenderTarget(map!);
    renderer.render(stamp!.scene, stamp!.camera);
    renderer.setClearColor(colour, alpha);
    renderer.setRenderTarget(before);
    renderer.shadowMap.autoUpdate = autoUpdate;
    renderer.shadowMap.needsUpdate = needsUpdate;
    walk!.run(renderer, this.raw!);
    this.even!.run(renderer, picture!);
    return picture!.texture;
  }
  private readonly clearTo = new THREE.Color();

  /**
   * Eddies hang in the air, and an eye that rushes past them sees them drawn out into streaks, as an open shutter does:
   * left as they are they would stand somewhere else in every picture. The block of noise is kept so that it neither jumps
   * nor slides when the speed changes.
   */
  private rush(dt: number) {
    const { eye: { value: eye }, before, went, along, small, large, trail } = this;
    went.copy(eye).sub(before);
    before.copy(eye);
    went.x -= trail.windX - this.pastEye.x;
    went.z -= trail.windZ - this.pastEye.z;
    this.pastEye.set(trail.windX, 0, trail.windZ);
    const far = went.length();
    // A picture of the same moment, as while paused
    if (dt <= 0 && far < 12) return;
    for (const a of [small, large]) {
      const { past, stretch } = a;
      if (!(far < 12)) { stretch.identity(); a.out = 1; past.set(eye.x % EVERY, eye.y, eye.z % EVERY); continue; }
      a.out += (1 + (far / dt) * a.by - a.out) * Math.min(1, dt * 5);
      if (far < 1e-5) continue;
      const x = went.x / far, y = went.y / far, z = went.z / far, k = 1 / a.out - 1;
      stretch.set(1 + k * x * x, k * x * y, k * x * z, k * x * y, 1 + k * y * y, k * y * z, k * x * z, k * y * z, 1 + k * z * z);
      past.add(along.copy(went).applyMatrix3(stretch));
      past.set(past.x % EVERY, past.y % EVERY, past.z % EVERY);
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.map?.dispose();
    this.raw?.dispose();
    this.picture?.dispose();
    this.even?.dispose();
    this.stamp?.material.dispose();
    (this.stamp?.scene.children[0] as THREE.Mesh | undefined)?.geometry.dispose();
    this.walk?.dispose();
  }
}
