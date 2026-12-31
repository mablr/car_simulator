import * as THREE from 'three';
import { isF1Car } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { CLIMATE } from './climate';
import { NOISE, NOISE_PARS } from './noise';
import { EVEN, overwrite, type Pass, type Sight, SIGHT, smallTarget } from './pass';
import { PUDDLE_PARS, PUDDLES } from './puddles';
import { STREET, STREET_LOOK, STREET_UNIFORMS } from './reflections';
import { RINGS } from './weathered';

/** Mirrored things are looked for this far, m */
const REACH = 140;
/** Looks along each ray, at most: over empty cells it takes one for a whole cell */
const LOOKS = 56;
/** Street lamps whose streaks are worked out one by one, and the two tail lamps */
const LAMPS = 12;
/** Lamps further than this from the middle of what is looked at leave no streak, m */
const LAMP_REACH = 85;
/** Light of a street lamp and of a tail lamp, in the measure of the scene */
const LAMP = 42, TAIL = 1.6;

/** Street lamps of a world: where they stand, how high their light hangs, how bright each still is, and whether nothing stands between two points */
export interface Lamps { at: readonly (readonly [x: number, z: number])[]; heightAt(x: number, z: number): number; tall: number; shine?: ArrayLike<number>; clear?(from: THREE.Vector3, to: THREE.Vector3): boolean }

/**
 * What stands on the street, mirrored in the wet road: lamps drawn out into long streaks, the tail lamps of the car,
 * lit windows.
 *
 * The picture has no room to note how wet each dot is (every material would have to write a second sheet, four times over
 * where edges are smoothed). It need not: where water stands hangs only on the place, so this works it out again, from
 * the very numbers the ground itself uses, for whatever is level. Then a ray is followed through the depth of the
 * picture. What the ground had mirrored instead, the sky or the street seen from the car, is known too, and is taken
 * away again: without a hit nothing changes.
 *
 * In standing water one sees the lamps themselves. In a merely wet road each is a streak many times as long as the lamp,
 * which few rays would hit, so those streaks are worked out from where the lamps stand, seen or not.
 *
 * The rays differ from dot to dot and from picture to picture as the bumps of the ground do, and are evened out
 * afterwards over neighbours and time. Costs nothing on a dry road. Else 1/4 of the dots, each about 5 + 6 looks for the
 * ground and 15 to 40 for the ray; one look a dot for the picture of what is nearest; and 9 to even it out.
 */
export class WetMirror {
  readonly soft = smallTarget();
  /** The nearest thing in each cell of the picture */
  private readonly near = smallTarget({ format: THREE.RedFormat });
  private readonly raw = smallTarget();
  private readonly gather: Pass;
  private readonly follow: Pass;
  private readonly even: Pass;
  private readonly cell = { value: 16 };
  private readonly lamps = Array.from({ length: LAMPS }, () => new THREE.Vector4());
  private readonly tail = [new THREE.Vector4(), new THREE.Vector4()];
  private readonly fromCar = Array.from({ length: LAMPS + 1 }, () => new THREE.Vector3());
  /** How far each of the chosen lamps is, m */
  private readonly far = new Float32Array(LAMPS);
  /** Which lamp of the street each of them is */
  private readonly which = new Int32Array(LAMPS);
  /** Whether each lamp of the street is free of houses, and how much of it shows: that follows in a fifth of a second. Below zero: nobody has looked yet */
  private free = new Uint8Array(0);
  private past = new Float32Array(0);
  private look = 0;
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Vector3();
  private readonly r = new THREE.Vector3();
  private readonly toCar = new THREE.Matrix4();
  private lit?: Lamps;

  get street() { return this.lit; }
  set street(street: Lamps | undefined) {
    this.lit = street;
    this.free = new Uint8Array(street?.at.length ?? 0).fill(1);
    this.past = new Float32Array(this.free.length).fill(-1);
  }

  /** @param who what moves by itself: the car holds no film of water either */
  constructor(sight: Sight, picture: THREE.Texture, who: THREE.IUniform<THREE.Texture | null> = { value: null }) {
    this.gather = overwrite('Nearest', { ...sight, uCell: this.cell }, /* glsl */ `
uniform int uCell;
${SIGHT}
void main() {
	ivec2 from = ivec2( gl_FragCoord.xy ) * uCell, rim = textureSize( uDepth, 0 ) - 1;
	float least = 1.0;
	for ( int y = 0; y < uCell; y ++ ) for ( int x = 0; x < uCell; x ++ ) least = min( least, texelFetch( uDepth, min( from + ivec2( x, y ), rim ), 0 ).r );
	// Rounding must not push it away
	gl_FragColor = vec4( away( least ) * 0.999 );
}`);
    this.follow = overwrite('WetMirror', {
      ...sight, ...NOISE, ...PUDDLES, ...STREET_UNIFORMS, uCell: this.cell, uPicture: { value: picture }, uNear: { value: this.near.texture }, uUnlook: { value: new THREE.Matrix4() }, uUp: { value: new THREE.Vector3() },
      uWho: who, uWater: { value: -1e4 }, uExposure: { value: 1 }, uSkyMirror: { value: null }, uSkyMips: { value: 5 },
      uWet: CLIMATE.uWet, uRain: CLIMATE.uRain, uClock: CLIMATE.uClock, uLamps: { value: this.lamps }, uMany: { value: 0 }, uTail: { value: this.tail }, uFromCar: { value: this.fromCar },
      uToCar: { value: this.toCar }, uCar: { value: new THREE.Vector2() }, uCarBounds: { value: new THREE.Vector2() },
    }, /* glsl */ `
varying vec2 vAt;
uniform sampler2D uPicture, uNear, uWho;
uniform samplerCube uSkyMirror;
uniform mat4 uUnlook;
uniform vec3 uUp;
// The car as a box: how far its floor and its roof are from the centre of gravity, half its width and length
uniform mat4 uToCar;
uniform vec2 uCar, uCarBounds;
uniform float uWet, uRain, uClock, uWater, uExposure, uSkyMips;
uniform int uCell, uMany;
uniform vec4 uLamps[ ${LAMPS} ], uTail[ 2 ];
/** The lamps as the car sees them, and last how far back its own ones are */
uniform vec3 uFromCar[ ${LAMPS + 1} ];
${SIGHT}
${STREET}
${STREET_LOOK}
${NOISE_PARS}
${PUDDLE_PARS}
${RINGS}
/** Half way between light and eye, for a surface as rough as this, as seen from \`v\` (Heitz 2018, the visible part only) */
vec3 bump( vec3 v, float alpha, vec2 luck ) {
	vec3 s = normalize( vec3( alpha * v.xy, v.z ) );
	float flat2 = dot( s.xy, s.xy );
	vec3 a = flat2 > 0.0 ? vec3( - s.y, s.x, 0.0 ) * inversesqrt( flat2 ) : vec3( 1.0, 0.0, 0.0 ), b = cross( s, a );
	float r = sqrt( luck.x ), phi = 6.2831853 * luck.y, x = r * cos( phi ), y = r * sin( phi ), up = 0.5 * ( 1.0 + s.z );
	y = mix( sqrt( 1.0 - x * x ), y, up );
	vec3 h = x * a + y * b + sqrt( max( 0.0, 1.0 - x * x - y * y ) ) * s;
	return normalize( vec3( alpha * h.xy, max( h.z, 0.0 ) ) );
}
/** What a ball of light of 20 cm leaves on a rough wet road (Karis 2013, GGX) */
float streak( vec4 lamp, vec3 p, vec3 n, vec3 v, float facing, float alpha ) {
	vec3 to = lamp.xyz - p;
	float far2 = dot( to, to ), nl = dot( n, to );
	if ( nl <= 0.0 ) return 0.0;
	vec3 l = to * inversesqrt( far2 ), h = normalize( l + v );
	nl = dot( n, l );
	float nh = dot( n, h ), wide = min( 1.0, alpha + 0.1 * inversesqrt( far2 ) ), a2 = alpha * alpha, w2 = wide * wide;
	float k = nh * nh * ( w2 - 1.0 ) + 1.0;
	float smith = 0.5 / ( nl * sqrt( facing * facing * ( 1.0 - a2 ) + a2 ) + facing * sqrt( nl * nl * ( 1.0 - a2 ) + a2 ) );
	return lamp.w * a2 / ( 3.14159 * k * k ) * smith * nl / far2 * ( 0.04 + 0.96 * exp2( - 9.28 * max( dot( v, h ), 0.0 ) ) );
}
/** How much of a lamp gets past the car, which stands between it and the road close by */
float beside( vec3 from, vec3 lamp ) {
	vec3 half1 = vec3( uCarBounds.x - 0.12, 0.5 * ( uCar.y - uCar.x ) - 0.12, uCarBounds.y - 0.25 ), way = lamp - from;
	from.y -= 0.5 * ( uCar.x + uCar.y );
	way += vec3( lessThan( abs( way ), vec3( 1e-4 ) ) ) * 2e-4;
	vec3 a = ( - half1 - from ) / way, b = ( half1 - from ) / way, low = min( a, b ), high = max( a, b );
	float through = min( min( high.x, high.y ), min( high.z, 1.0 ) ) - max( max( low.x, low.y ), max( low.z, 0.0 ) );
	return 1.0 - smoothstep( 0.0, 0.7, through * length( way ) );
}
vec2 dotOf( vec3 p, vec2 dots ) { return ( ( p.xy / - p.z - uLean ) / uWide * 0.5 + 0.5 ) * dots; }
void main() {
	ivec2 size = textureSize( uDepth, 0 );
	int turn = int( uTurn );
	ivec2 at = min( ivec2( gl_FragCoord.xy ) * 2 + ivec2( turn & 1, ( turn >> 1 ) & 1 ), size - 1 );
	vec3 p = spotOf( at, size );
	float deep = - p.z;
	gl_FragColor = vec4( 0.0, 0.0, 0.0, min( deep, 2000.0 ) );
	if ( deep > 160.0 || texelFetch( uWho, at, 0 ).r > 0.0 ) return;
	vec3 n = facingOf( at, size, p );
	float level = smoothstep( 0.962, 0.988, dot( n, uUp ) );
	if ( level <= 0.0 ) return;
	vec3 world = ( uUnlook * vec4( p, 1.0 ) ).xyz;
	// Open water has a mirror of its own
	if ( abs( world.y - uWater ) < 0.6 ) return;
	// Blades of grass hold no film, but stand in the water where that is deep
	vec3 seen = texelFetch( uPicture, at, 0 ).rgb;
	float growth = smoothstep( 0.06, 0.2, ( 2.0 * seen.g - seen.r - seen.b ) / ( seen.r + seen.g + seen.b + 1e-4 ) );
	// As in the ground's own shader
	float dip = puddleDip( world.xz, uWet );
	level *= puddleOver( dip, growth );
	vec4 stirred = puddleStir( world.xz );
	float pool = level * smoothstep( 0.0, 0.035, dip + stirred.x * 0.02 ) * ( 1.0 - 0.75 * stirred.w );
	float damp = level * uWet * smoothstep( - 0.085, 0.005, dip ) * ( 1.0 - 0.75 * stirred.w ) * ( 1.0 - pool );
	float film = level * uWet * ( 1.0 - 0.8 * stirred.w );
	if ( film < 0.05 ) return;
	float rough = mix( mix( mix( 0.5, 0.32, film ), 0.2, damp * 0.6 ), 0.035, pool );
	vec3 up = vec3( 0.0, 1.0, 0.0 );
	up.xz -= clamp( stirred.xy, - 0.7, 0.7 ) * pool;
	if ( pool > 0.0 && uRain > 0.0 && deep < 34.0 ) up.xz += rainRings( world.xz, uClock ) * uRain * 0.2 * pool * ( 1.0 - deep / 34.0 );
	n = normalize( n + ( vec4( up.x, 0.0, up.z, 0.0 ) * uUnlook ).xyz );
	vec3 v = - p / length( p );
	float facing = clamp( dot( n, v ), 0.02, 1.0 );
	// Karis 2014: how much of the light a rough surface sends on, all directions together
	vec4 k = rough * vec4( - 1.0, - 0.0275, - 0.572, 0.022 ) + vec4( 1.0, 0.0425, 1.04, - 0.04 );
	float a004 = min( k.x * k.x, exp2( - 9.28 * facing ) ) * k.x + k.y;
	float sends = 0.04 * ( - 1.04 * a004 + k.z ) + 1.04 * a004 + k.w;
	sends *= film;
	// The grain of the road breaks up what is mirrored in it
	vec3 light = vec3( 0.0 );
	float spread = rough * rough;
	if ( pool < 0.98 ) {
		vec2 stones = vec2( texture2D( uDips, world.xz * 0.61 ).r, texture2D( uDips, world.zx * 0.83 + 0.5 ).r ) - 0.5;
		vec3 rubbed = normalize( n + ( vec4( stones.x, 0.0, stones.y, 0.0 ) * uUnlook ).xyz * 0.05 / ( 1.0 + deep * 0.05 ) );
		float faced = clamp( dot( rubbed, v ), 0.02, 1.0 );
		vec4 own = uToCar * vec4( world, 1.0 );
		bool close = dot( own.xz, own.xz ) < 150.0;
		for ( int i = 0; i < uMany; i ++ ) light += vec3( 1.0, 0.68, 0.36 ) * streak( uLamps[ i ], p, rubbed, v, faced, spread ) * ( close ? beside( own.xyz, uFromCar[ i ] ) : 1.0 );
		if ( uTail[ 0 ].w > 0.0 ) light += vec3( 1.0, 0.04, 0.02 ) * ( 1.0 - smoothstep( - 0.3, 0.3, own.z - uFromCar[ ${LAMPS} ].z ) ) * ( streak( uTail[ 0 ], p, rubbed, v, faced, spread ) + streak( uTail[ 1 ], p, rubbed, v, faced, spread ) );
		light *= film * ( 1.0 - pool ) * uExposure * smoothstep( 160.0, 110.0, deep );
	}
	gl_FragColor.rgb = light / ( 1.0 + max( light.r, light.g ) );
	// A ray for one of the bumps
	vec2 luck = vec2( grain( gl_FragCoord.xy ), fract( grain( gl_FragCoord.yx + 17.0 ) + uTurn * 0.754878 ) );
	// Straight from above any side will do
	vec3 side = normalize( cross( v, n ) + vec3( 1e-5, 0.0, 0.0 ) ), ahead = cross( n, side );
	vec3 h = bump( vec3( dot( v, side ), dot( v, ahead ), facing ), rough * rough, vec2( luck.x * 0.92, luck.y ) );
	vec3 ray = reflect( - v, side * h.x + ahead * h.y + n * h.z );
	if ( dot( ray, n ) < 0.01 ) ray = normalize( ray + n * ( 0.02 - dot( ray, n ) ) );
	vec3 from = p + n * ( 0.01 + deep * 0.001 );
	float far1 = ray.z > 0.0 ? min( ${REACH.toFixed(1)}, ( deep - uRange.x * 1.5 ) / ray.z * 0.98 ) : ${REACH.toFixed(1)};
	vec3 to = from + ray * far1;
	// On the picture the ray is a straight line, and one over the distance grows evenly along it
	vec2 dots = vec2( size ), a = dotOf( from, dots ), line = dotOf( to, dots ) - a;
	float k0 = - 1.0 / from.z, k1 = - 1.0 / to.z;
	vec2 exits = mix( ( - a ) / line, ( dots - a ) / line, step( 0.0, line ) );
	float end = min( 1.0, min( exits.x, exits.y ) ), cell = float( uCell ), length1 = max( max( abs( line.x ), abs( line.y ) ), 1e-3 );
	float fine = max( cell / 6.0, 1.5 ) / length1, t = fine * ( 0.3 + luck.x ), before = 0.0, hit = - 1.0, z0 = - from.z, leave = - 1.0;
	for ( int i = 0; i < ${LOOKS} && t < end; i ++ ) {
		vec2 q = a + line * t;
		float z = 1.0 / mix( k0, k1, t );
		if ( t >= leave ) {
			// A new cell: up to where does the ray stay in it, and does it get behind anything there
			vec2 box = floor( q / cell );
			vec2 rims = ( ( box + step( 0.0, line ) ) * cell - a ) / line;
			leave = min( rims.x, rims.y ) + 0.02 / length1;
			float least = texelFetch( uNear, ivec2( box ), 0 ).r;
			if ( max( z, 1.0 / mix( k0, k1, min( leave, end ) ) ) < least ) {
				before = t;
				z0 = z;
				t = leave;
				continue;
			}
		}
		float thing = away( texelFetch( uDepth, ivec2( q ), 0 ).r );
		if ( z > thing * 1.0005 && z - thing < 0.35 + 0.015 * thing + 2.0 * abs( z - z0 ) ) {
			hit = t;
			break;
		}
		before = t;
		z0 = z;
		t += fine;
	}
	if ( hit < 0.0 ) return;
	// Where exactly, by halves
	for ( int i = 0; i < 4; i ++ ) {
		float mid = 0.5 * ( before + hit );
		if ( 1.0 / mix( k0, k1, mid ) > away( texelFetch( uDepth, ivec2( a + line * mid ), 0 ).r ) ) hit = mid;
		else before = mid;
	}
	vec2 uv = ( a + line * hit ) / dots;
	// The road does not mirror itself: that was a ray that hardly left it
	vec2 plane = ( uv * 2.0 - 1.0 ) * uWide + uLean;
	if ( dot( vec3( plane, - 1.0 ) / mix( k0, k1, hit ) - p, n ) < 0.03 + deep * 0.002 ) return;
	vec3 met = min( fromSheet( textureLod( uPicture, uv, 0.0 ).rgb ), vec3( 60.0 ) );
	// Lamps are drawn far less bright than they are, or they would be mere white holes. Water swallows most of their light and
	// shows them all the same. In the rest of the road they have been counted already.
	float glow = max( max( met.r, met.g ), met.b );
	met *= mix( 1.0 / max( glow, 1.0 ), 1.0 + 4.0 * smoothstep( 0.8, 3.0, glow ), pool );
	// Nothing is known beyond the edge of the picture, nor of the far side of things
	vec2 rim = min( uv, 1.0 - uv );
	float sure = smoothstep( 0.0, 0.05, rim.x ) * smoothstep( 0.0, 0.09, rim.y ) * smoothstep( 0.5, 0.1, ray.z ) * smoothstep( 160.0, 110.0, deep );
	// What the ground has mirrored there already
	vec3 way = ( uUnlook * vec4( reflect( - v, n ), 0.0 ) ).xyz;
	vec3 stock = streetLook( world, way, rough, textureLod( uSkyMirror, way, uSkyMips * rough * ( 2.0 - rough ) ).rgb ) * 0.5 * uExposure * mix( 0.45, 1.0, pool );
	vec3 more = ( met - stock ) * sends * sure;
	// Of the rays from a rough road few meet a lit window, and each that does would stand there as a blot: they count for less
	// the more they outshine the road
	seen = fromSheet( seen );
	light += more / ( 1.0 + 1.5 * ( 1.0 - pool ) * max( max( abs( more.r ), abs( more.g ) ), abs( more.b ) ) / ( max( max( seen.r, seen.g ), seen.b ) + 0.02 ) );
	// Written down like the picture, or the few dots that meet a lamp would flicker.
	float most = max( max( abs( light.r ), abs( light.g ) ), abs( light.b ) );
	// A single dot that is no number would spread through glare and light meter over everything, for good
	if ( most < 1e6 ) gl_FragColor.rgb = light / ( 1.0 + most );
}`);
    this.even = overwrite('WetMirrorEven', { uRaw: { value: this.raw.texture } }, EVEN.replaceAll('SLACK', '0.1'));
  }

  setSize(w: number, h: number) {
    this.cell.value = h < 420 ? 8 : h < 900 ? 16 : 32;
    this.near.setSize(Math.ceil(w / this.cell.value), Math.ceil(h / this.cell.value));
    this.raw.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
    this.soft.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
  }

  /** @returns whether there is anything to be seen in the road at all */
  run(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, exposure: number, water: number | undefined, car: Vehicle) {
    const sky = scene.environment as THREE.CubeTexture | null;
    if (CLIMATE.uWet.value < 0.05 || !sky?.isCubeTexture) return false;
    const u = this.follow.material.uniforms;
    u.uSkyMirror.value = sky;
    u.uSkyMips.value = Math.max(0, sky.mipmaps.length - 1);
    u.uUnlook.value.copy(camera.matrixWorld);
    u.uUp.value.set(0, 1, 0).transformDirection(camera.matrixWorldInverse);
    u.uWater.value = water ?? -1e4;
    u.uExposure.value = exposure;
    const { spec } = car;
    this.toCar.compose(car.position, car.orientation, this.r.set(1, 1, 1)).invert();
    u.uCar.value.set(0.03 - spec.cgHeight, (spec.id === 'quattro' ? 1.44 : 1.35) - spec.cgHeight);
    u.uCarBounds.value.set(1.08, isF1Car(spec) ? 2.88 : 2.35);
    u.uMany.value = this.choose(camera, this.toCar);
    this.gather.run(renderer, this.near);
    this.follow.run(renderer, this.raw);
    this.even.run(renderer, this.soft);
    return true;
  }

  /** The lamps nearest to a spot some way ahead, as the camera sees them. @returns how many */
  private choose(camera: THREE.Camera, toCar: THREE.Matrix4) {
    const { lit: street, lamps, far, which, free, past, p, q, r, tail, fromCar } = this;
    const { matrixWorld: { elements: e }, matrixWorldInverse: view } = camera;
    const night = CLIMATE.uNight.value;
    const back = CLIMATE.uBeam.value;
    for (let i = 0; i < 2; i++) {
      p.set(i ? 0.62 : -0.62, 0.1, -back.z + 0.05).applyMatrix3(CLIMATE.uBeamTurn.value).add(CLIMATE.uBeamAt.value);
      if (i) fromCar[LAMPS].copy(p).applyMatrix4(toCar);
      p.applyMatrix4(view);
      tail[i].set(p.x, p.y, p.z, back.y * TAIL * (0.25 + 0.75 * night));
    }
    if (!street || night < 0.05) return 0;
    const flat = Math.hypot(e[8], e[10]) || 1, x0 = e[12] - (e[8] / flat) * 30, z0 = e[14] - (e[10] / flat) * 30;
    let many = 0;
    for (let i = 0; i < street.at.length; i++) {
      const [x, z] = street.at[i], away = Math.hypot(x - x0, z - z0), shine = street.shine?.[i] ?? 1;
      if (away > LAMP_REACH || shine <= 0) continue;
      let k = Math.min(many, LAMPS - 1);
      if (many === LAMPS && far[k] <= away) continue;
      for (; k > 0 && far[k - 1] > away; k--) { far[k] = far[k - 1]; which[k] = which[k - 1]; lamps[k].copy(lamps[k - 1]); }
      far[k] = away;
      which[k] = i;
      lamps[k].set(x, 0, z, shine);
      many = Math.min(many + 1, LAMPS);
    }
    // The last to be let in come and go unseen
    const end = many === LAMPS ? far[LAMPS - 1] : LAMP_REACH;
    // Two of them are looked for again in each picture
    this.look = (this.look + 2) % LAMPS;
    for (let i = 0; i < many; i++) {
      const l = lamps[i], nr = which[i], foot = street.heightAt(l.x, l.z);
      p.set(l.x, foot + street.tall, l.z);
      if (street.clear && (past[nr] < 0 || i >> 1 === this.look >> 1)) {
        // From where the road shows it brightest: there it mirrors it
        const high = Math.max(e[13] - foot, 0.3), t = high / (high + street.tall);
        q.set(e[12] + (l.x - e[12]) * t, 0, e[14] + (l.z - e[14]) * t);
        q.y = street.heightAt(q.x, q.z) + 0.1;
        // Many hang so close to a front that it cuts the last metres of the way. Those are left out.
        r.subVectors(q, p);
        r.multiplyScalar(Math.min(3 / r.length(), 0.5)).add(p);
        free[nr] = street.clear(q, r) ? 1 : 0;
      }
      past[nr] = past[nr] < 0 ? free[nr] : past[nr] + (free[nr] - past[nr]) * 0.15;
      fromCar[i].copy(p).applyMatrix4(toCar);
      p.applyMatrix4(view);
      l.set(p.x, p.y, p.z, l.w * past[nr] * LAMP * night * (1 - THREE.MathUtils.smoothstep(far[i], end * 0.75, end)));
    }
    return many;
  }

  /** Rain may come at any time */
  warm(renderer: THREE.WebGLRenderer) {
    this.gather.warm(renderer, this.near);
    this.follow.warm(renderer, this.raw);
    this.even.warm(renderer, this.soft);
  }

  dispose() {
    for (const t of [this.near, this.raw, this.soft]) t.dispose();
    for (const p of [this.gather, this.follow, this.even]) p.dispose();
  }
}
