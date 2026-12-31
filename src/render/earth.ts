import * as THREE from 'three';
import { createGroundSample, type Ground } from '../physics/ground';
import type { Obstacle } from '../physics/obstacles';
import { ARCH, BODY, type CarShape, Contact, FLOOR, GLASS, GROUND, NOTHING, TYRE } from './carShape';
import { CLIMATE } from './climate';
import { flownAt, flownTo, LANDED, landingOver, put } from './flight';
import { BLADE, CLOD, LOOSE_GLSL, looseGeometry, looseTexture, LUMP, shapeOf, SIDES, SOD, STONE, stretch } from './looseShapes';
import { type Movers, OWN_WAY, ownWay } from './movers';
import { MUD, MUD_CELLS } from './mud';
import { chainOnBeforeCompile } from './shaders';

/** Drawn in runs of this many, so that those left lying behind the car are not even looked at */
const RUN = 512;
const FLOATS = 24;
/** Half the thickness of a thing where it touches, as a share of its size */
const THICK = 0.85;
/** Faster than this it could turn any way between two pictures, rad/s */
const BLURRED = 80;
/** Rolls and slides this far at a time, m: the ground is looked at again after that */
const STRIDE = 0.9;
/** and as far as it gets in this time when it is fast, s */
const STRIDES = 0.1;
/** After this many bounces it stays where it is */
const TIRED = 9;
/** Further from the camera than this, m, or this far out of the picture, rad, nobody sees how a thing comes to rest */
const SEEN = 25;
/** What is smaller than this at a distance of 1 m is less than a dot, and not drawn once it lies: as in the shader */
const DOT = 0.0007;
const BESIDE = 0.15;
/** Nor a hop lower than 3 cm that is over within a stride: it leaves the ground at less than this, m/s */
const LOW = 0.77;
/** For so long at most it is known to be clear of the car, s: that may be put down elsewhere */
const CLEAR = 0.25;
/** Seconds after which all clocks are set back, before a float grows too coarse for them */
const BACK = 512;
/** A wall, a post or a kerb stone that stands about */
const WALL = 7;

const FREE = 0;
const FLIES = 1;
const ROLLS = 2;
const LIES = 3;

/** What is known of each: where and how fast it started, when, and when that ends (s) */
const enum At { x, y, z, vx, vy, vz, start, end, air, size, phase, part, nx, ny, nz, sx, sy, sz, qx, qy, qz, qw, wx, wy, wz, hits, gone, epoch, shape, id, fast, colour, ground, slopeX, slopeZ, ease, slots }

/** How ground takes a blow: share of the fall given back, friction, what slows a rolling stone (of g), and how deep things nestle in it, of their size */
const SOFT = {
  hard: { gives: 0.45, grip: 0.45, holds: 0.3, nestles: 0 },
  // Rockfall tables: 0.35 for a gravel road, 0.3 and less for soft soil
  track: { gives: 0.33, grip: 0.55, holds: 0.55, nestles: 0.06 },
  turf: { gives: 0.2, grip: 0.7, holds: 1, nestles: 0.12 },
  sand: { gives: 0.08, grip: 0.8, holds: 1.6, nestles: 0.18 },
};
type Soft = (typeof SOFT)['hard'];

/** How the car gives a stone back */
const GIVES = { [TYRE]: 0.45, [ARCH]: 0.2, [FLOOR]: 0.35, [BODY]: 0.4, [GLASS]: 0.5, [WALL]: 0.4 } as Record<number, number>;
/** Beside a stone, how much of a hop anything else has in it */
const LIVELY = { [STONE]: 1, [CLOD]: 0.35, [SOD]: 0.2, [LUMP]: 0.05, [BLADE]: 0 } as Record<number, number>;

/** Which of them it is, from its shape */
export const kindOf = (shape: number) => (shape < 8 ? STONE : shape < 11 ? CLOD : shape < 13 ? SOD : shape < 14 ? LUMP : BLADE);

/**
 * How fast the air slows it, 1/s. Drag grows with the square of the speed, but ways that can be worked out in one go need it in
 * proportion: this much makes them end where they really would, within a few per cent.
 * @param rise how steeply it goes up, sine of the angle
 */
export function airOf(kind: number, size: number, speed: number, rise = 0) {
  // A flat blade all but floats: it falls at 1.6 m/s
  if (kind === BLADE) return 6;
  // 3/8 Cd rho / rho_s / r, for angular stones and crumbly earth
  const k = ((kind === STONE ? 1.4e-4 : 2.4e-4) / size) * Math.max(speed, 2);
  const up = Math.max(rise, 0);
  return 0.01 + k * (1 - 0.4 * up * up) * (1 + (0.5 * k * speed) / 9.81) ** -0.32;
}

/**
 * Where a loose thing is by now. `aGo.w` less than 0 never happens on the ground: there it is the share of the way
 * made in the first second, and `aLand.y` how that eases off.
 */
export const EARTH_AT = /* glsl */ `
// Start and moment. In the air: speed, and how fast that takes it, 1/s; on the ground: the way it goes, and share of it per s
attribute vec4 aFrom, aGo;
// s until that ends, how its way on the ground eases off (in the air less than 0), slopes of the ground along x and z
attribute vec4 aLand;
// Size, which one and what shape, when it is gone, colour
attribute vec4 aLook;
// How it is turned at the start, and about which axis it turns: rad/s in the air, rad all in all on the ground. Then the ground, or how much that bulges on its way
attribute vec4 aTurn, aSpin;
uniform float uNow;
vec3 looseAt( out vec3 v, out vec3 turns, out float ground ) {
	float t = clamp( uNow - aFrom.w, 0.0, aLand.x );
	if ( aLand.y < 0.0 ) {
		float left = exp( - aGo.w * t );
		vec3 sinks = vec3( 0.0, - 9.81 / aGo.w, 0.0 );
		v = sinks + ( aGo.xyz - sinks ) * left;
		turns = aSpin.xyz * t;
		ground = 0.0;
		return aFrom.xyz + sinks * t + ( aGo.xyz - sinks ) * ( 1.0 - left ) / aGo.w;
	}
	float s = clamp( ( aGo.w - aLand.y * t ) * t, 0.0, 1.0 );
	v = uNow - aFrom.w > aLand.x ? vec3( 0.0 ) : aGo.xyz * ( aGo.w - 2.0 * aLand.y * t );
	turns = aSpin.xyz * s;
	ground = 1.0;
	return aFrom.xyz + aGo.xyz * s + vec3( 0.0, aSpin.w * 4.0 * s * ( 1.0 - s ), 0.0 );
}
vec3 looseTurned( vec3 p, vec3 turns ) {
	p += 2.0 * cross( aTurn.xyz, cross( aTurn.xyz, p ) + aTurn.w * p );
	float a = length( turns );
	if ( a < 1e-5 ) return p;
	vec3 n = turns / a;
	float c = cos( a );
	return p * c + cross( n, p ) * sin( a ) + n * dot( n, p ) * ( 1.0 - c );
}
`;

/** The ground is drawn flat, and its ruts only seem to be deep. What lies in one is drawn nearer and as much smaller: it looks the same as further down */
const RUTS = /* glsl */ `
${MUD_CELLS}
uniform sampler2D uMud;
float rutScale( vec3 at, float away ) {
	if ( uMudAt.z <= 0.0 || away > uMudAt.w ) return 1.0;
	float shown = mudShown( at.xz );
	if ( shown <= 0.0 ) return 1.0;
	float deep = max( - textureLod( uMud, at.xz / ( 2.0 * uMudAt.z ), 0.0 ).r, 0.0 ) * shown * ( 1.0 - smoothstep( 0.6, 1.0, away / uMudAt.w ) );
	float up = max( cameraPosition.y - at.y, 0.05 );
	return up / ( up + deep );
}
`;

const LOOSE = /* glsl */ `
	vec3 transformed = aFrom.xyz, looseV = vec3( 0.0 ), looseN = vec3( 0.0, 1.0, 0.0 );
	float looseAge = uNow - aFrom.w;
	int looseId = int( aLook.y ), looseShape = looseId & 15;
	looseId >>= 4;
	vLoose = vec4( 0.0, 0.0, 0.0, 1.0 );
	vGrain = vec4( 0.0 );
	if ( looseAge >= 0.0 && uNow < aLook.z ) {
		vec3 looseTurns;
		float looseOn, looseSharp, looseSize = aLook.x;
		transformed = looseAt( looseV, looseTurns, looseOn );
		float looseFar = distance( cameraPosition, transformed );
		// In the air never smaller than a dot; lying about, what is smaller than one is left out
		if ( looseOn < 0.5 ) looseSize = max( looseSize, looseFar * 0.0006 );
		else if ( looseSize < looseFar * ${DOT} ) looseSize = 0.0;
		// None may hide the picture as it flies past the lens. In the end the ground takes it back
		looseSize *= smoothstep( 0.3, 1.6, looseFar ) * smoothstep( 0.0, 1.5, aLook.z - uNow );
		vec3 looseP = looseCorner( looseId, looseShape, looseN, looseSharp );
		vGrain = vec4( looseP, looseShape >= 11 && looseShape < 13 ? 1.0 : 0.0 );
		// A blade flutters
		if ( looseShape > 13 && looseOn < 0.5 ) looseTurns += vec3( 0.9, 0.0, 0.7 ) * sin( looseAge * 23.0 + float( looseId ) );
		looseP = looseTurned( looseP, looseTurns );
		looseN = looseTurned( looseN, looseTurns );
		if ( looseShape == 13 && looseOn < 0.5 ) {
			// Wet earth is drawn out as it goes: a blob ahead, and a tail behind it
			float looseFast = length( looseV ), looseLong = min( looseFast * 0.09, 1.5 ) * ( 0.3 + 1.7 * luck( ivec2( looseId, 104 ) ) );
			vec3 looseWay = looseV / max( looseFast, 0.01 );
			float looseTo = dot( looseP, looseWay ), looseTail = smoothstep( 0.3, - 1.1, looseTo ) * min( looseLong, 1.0 );
			looseP = mix( looseP, looseWay * looseTo, looseTail * 0.62 ) + looseWay * looseTo * looseLong * ( looseTo < 0.0 ? 1.0 : 0.25 );
		}
		vec3 up = normalize( vec3( - aLand.z, 1.0, - aLand.w ) );
		if ( looseShape == 13 && looseOn > 0.5 ) {
			// A splat of mud
			float high = dot( looseP, up ), flat1 = smoothstep( 0.0, 0.09, looseAge );
			looseP += ( looseP - up * high ) * 0.42 * flat1 - up * ( high * 0.6 + 0.5 ) * flat1;
			looseN = normalize( looseN + up * flat1 );
		}
		transformed -= up * looseOn * ( aLook.x - looseSize ) * 0.8;
		float looseLow = looseOn * smoothstep( 0.7, - 0.75, dot( looseP, up ) );
		transformed += looseP * looseSize;
		transformed = cameraPosition + ( transformed - cameraPosition ) * mix( 1.0, rutScale( aFrom.xyz + aGo.xyz * looseOn, looseFar ), looseOn );
		vLoose = vec4( looseSharp, looseShape == 13 ? 1.0 : 0.0, 1.0 - 0.62 * looseLow, 1.0 / ( 1.0 + looseFar * looseFar * 0.03 ) );
	}
`;

/** The same once more, to write down how each moved. What lies still is scenery. */
const looseWay = (uniforms: Record<string, THREE.IUniform>) => ownWay('EarthWay', uniforms, /* glsl */ `${OWN_WAY}
${LOOSE_GLSL}${EARTH_AT}${RUTS}
vec4 vLoose, vGrain;
void main() {
	// Nearly all of them lie: nothing to work out
	gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
	if ( aLand.y >= 0.0 && uNow - aFrom.w > aLand.x ) return;
${LOOSE}
	vIs = uIs * vec4( transformed, 1.0 );
	vWas = uWas * vec4( transformed - looseV * uStep, 1.0 );
	vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	if ( dot( looseV, looseV ) < 0.01 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
}`);

function looseMaterial(uniforms: Record<string, THREE.IUniform>) {
  const material = new THREE.MeshStandardMaterial({ roughness: 1 });
  return chainOnBeforeCompile(material, 'earth-loose', (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `${LOOSE_GLSL}${EARTH_AT}${RUTS}
// How sharp its edges are, how wet, how much light gets to it, how near it is; its own axes, and whether grass grows on it; colour
varying vec4 vLoose, vGrain;
varying vec3 vEarth;
${shader.vertexShader}`
      .replace('#include <beginnormal_vertex>', `${LOOSE}	vec3 objectNormal = looseN;
	vEarth = vec3( floor( aLook.w / 65536.0 ), mod( floor( aLook.w / 256.0 ), 256.0 ), mod( aLook.w, 256.0 ) ) / 255.0;
	// Packed by its square root, for the dark ones
	vEarth *= vEarth;`)
      .replace('#include <begin_vertex>', '');
    shader.fragmentShader = `uniform float uSoaked;
varying vec4 vLoose, vGrain;
varying vec3 vEarth;
float grit( vec3 p ) {
	// Small enough whole numbers for any float
	p = fract( floor( p ) * 0.1031 );
	p += dot( p, p.yzx + 33.33 );
	return fract( ( p.x + p.y ) * p.z );
}
${shader.fragmentShader}`
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
	diffuseColor.rgb *= vEarth;
	if ( vLoose.w > 0.15 && vLoose.x > 0.0 ) {
		// Grains of the rock, and patches where it has weathered or earth clings to it
		float fine = grit( vGrain.xyz * 6.0 + 40.0 ), broad = grit( vGrain.xyz * 1.9 + 60.0 );
		diffuseColor.rgb *= mix( 1.0, 0.72 + 0.36 * fine + 0.24 * broad, smoothstep( 0.15, 0.5, vLoose.w ) );
	}
	// The grass is still on it
	if ( vGrain.w > 0.5 ) diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.075, 0.13, 0.028 ) * ( 0.6 + 0.9 * grit( vGrain.xyz * vec3( 9.0, 2.0, 9.0 ) + 20.0 ) ), smoothstep( 0.18, 0.3, vGrain.y ) );
	diffuseColor.rgb *= vLoose.z;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n	roughnessFactor = mix( mix( roughnessFactor, 0.45, uSoaked * 0.8 ), 0.3, vLoose.y );')
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n	normal = normalize( mix( normal, normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) ), clamp( vLoose.x, 0.0, 1.0 ) ) );')
      // What faces the ground sees no sky
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n	reflectedLight.indirectDiffuse *= vLoose.z;\n	reflectedLight.indirectSpecular *= vLoose.z * vLoose.z;');
  });
}

/** The dark spot below each: where it keeps the sky off the ground, drawn out to the side away from the sun */
function footMaterial(uniforms: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    name: 'EarthFoot', transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    uniforms: { ...uniforms, uSkySun: CLIMATE.uSkySun, uNight: CLIMATE.uNight },
    vertexShader: /* glsl */ `${EARTH_AT}${RUTS}
uniform vec3 uSkySun;
uniform float uNight;
varying vec3 vFoot;
void main() {
	gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
	vFoot = vec3( 0.0 );
	int shape = int( aLook.y ) & 15;
	if ( uNow < aFrom.w || uNow > aLook.z || shape > 13 ) return;
	vec3 v, turns;
	float on;
	vec3 at = looseAt( v, turns, on );
	float far = distance( at, cameraPosition ), size = aLook.x * smoothstep( 0.0, 1.5, aLook.z - uNow );
	if ( size < far * 0.0011 ) return;
	vec3 up = normalize( vec3( - aLand.z, 1.0, - aLand.w ) );
	// Height over the ground it lies on, or comes down on
	float high = on > 0.5 ? size * 0.7 : at.y - aSpin.w - dot( vec2( aLand.z, aLand.w ), at.xz - aFrom.xz );
	if ( high > size * 5.0 || high < - size ) return;
	float dim = smoothstep( 5.0, 1.0, high / size ) * smoothstep( 0.0011, 0.003, size / far );
	vec3 foot = at - up * ( high - 0.001 - far * 0.0004 );
	// By day the sun draws it out
	float sun = smoothstep( 0.04, 0.2, uSkySun.y ) * ( 1.0 - uNight );
	vec2 away = - uSkySun.xz / max( uSkySun.y, 0.3 ) * sun;
	float reach = length( away );
	vec2 way = reach > 0.01 ? away / reach : vec2( 1.0, 0.0 );
	float wide = size * ( shape == 13 ? 1.6 : 1.45 ), more = size * reach * 0.8;
	vec2 p = way * ( position.x * ( wide + more * 0.5 ) + more * 0.5 ) + vec2( way.y, - way.x ) * position.y * wide;
	foot.xz += p;
	foot.y += dot( vec2( aLand.z, aLand.w ), p );
	foot = cameraPosition + ( foot - cameraPosition ) * mix( 1.0, rutScale( at, far ), on );
	vFoot = vec3( position.xy, 0.72 * dim );
	gl_Position = projectionMatrix * viewMatrix * vec4( foot, 1.0 );
}`,
    fragmentShader: /* glsl */ `
varying vec3 vFoot;
void main() {
	float r = dot( vFoot.xy, vFoot.xy );
	float dark = vFoot.z * ( 1.0 - smoothstep( 0.12, 1.0, r ) );
	if ( dark < 0.01 ) discard;
	gl_FragColor = vec4( 0.0, 0.0, 0.0, dark );
}`,
  });
}

interface Run {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry>;
  foot?: THREE.Mesh<THREE.InstancedBufferGeometry>;
  buffer: THREE.InstancedInterleavedBuffer;
  /** Around everything in it, and around what was thrown since it was last begun: the rest is about to be replaced */
  all: THREE.Box3;
  fresh: THREE.Box3;
  /** When the last of it will be gone */
  until: number;
  /** What has to be sent to the graphics card */
  from: number;
  to: number;
}

const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _s = new THREE.Vector3();
const _w = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _k = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _r = new THREE.Quaternion();
const _g = new THREE.Vector3();
/** Of an event being worked on: things are launched in the middle of it */
const _at = new THREE.Vector3();
const _go = new THREE.Vector3();
const about = (spread: number) => (Math.random() - 0.5) * spread;

/** What somebody throws: filled in anew each time */
export class Thrown {
  readonly at = new THREE.Vector3();
  readonly v = new THREE.Vector3();
  readonly spin = new THREE.Vector3();
  kind = STONE;
  /** Worn by water rather than broken */
  round = false;
  /** Radius of a ball as heavy, m */
  size = 0.005;
  r = 1;
  g = 1;
  b = 1;
  /** s until the ground takes it back */
  lies = 30;
}

/**
 * Loose earth: stones, clods, turf, mud and blades of grass that the tyres throw up, thousands at a time. Each flies in one
 * piece from one thing it meets to the next, against the car as it moves, against walls and the ground, and in the end lies on one of its sides. How
 * it goes on is worked out only at those moments; in between the graphics card knows where it is.
 */
export class Earth {
  readonly group = new THREE.Group();
  private readonly uniforms: Record<string, THREE.IUniform>;
  readonly max: number;
  /** The car things bounce off */
  shape?: CarShape;
  /** What stands near the car */
  readonly walls: Obstacle[] = [];
  /** Told of whatever strikes the car. @param hard speed into the surface, m/s */
  struck?: (meets: Contact, kind: number, size: number, hard: number) => void;
  /** Told of whatever comes down on the ground */
  landed?: (at: THREE.Vector3, v: THREE.Vector3, kind: number, size: number, hard: number, dry: boolean) => void;
  /** How wet it is, 0..1 */
  wet = 0;
  private readonly runs: Run[] = [];
  private readonly data: Float64Array;
  /** Slots of those that move */
  private readonly busy: Int32Array;
  /** Where in that list each is: a slot that is taken again at once leaves its old place there behind */
  private readonly listed: Int32Array;
  private moving = 0;
  private flying = 0;
  /** How many of the busy ones are known to be clear of the car */
  private parted = 0;
  /** Until when there is nothing to be done about each: it gets nowhere, and not near the car */
  private readonly wake: Float64Array;
  /** How the car went in the last step, and the forecast there was of it */
  private readonly went = new THREE.Vector3();
  private epoch = -1;
  private camera?: THREE.PerspectiveCamera;
  /** Where that looks: a cone round the picture, by the cosine of half its angle */
  private readonly ahead = new THREE.Vector3();
  private cone = -1;
  /** Where each lies, for the wheels that roll over it: NaN if it does not */
  private readonly lieX: Float32Array;
  private readonly lieZ: Float32Array;
  private lying = 0;
  /** Those lying near the car */
  private readonly near: Int32Array;
  private close = 0;
  private readonly uNow = { value: 0 };
  private readonly uSoaked = { value: 0 };
  private next = 0;
  private filling = -1;
  private until = 0;
  private serial = 0;
  private readonly meets = new Contact();
  private readonly ground1 = createGroundSample();
  private readonly crumb = new Thrown();
  private readonly shapes = looseTexture();

  /** @param nearly how high the ground is give or take some mm, for what flies: where something lies is asked of `heightAt` */
  constructor(max: number, private readonly ground: Ground, private readonly heightAt: (x: number, z: number) => number, fine: boolean, private readonly nearly = heightAt) {
    const run = Math.min(RUN, max);
    this.max = Math.ceil(max / run) * run;
    this.data = new Float64Array(this.max * At.slots);
    // With room for the places left behind
    this.busy = new Int32Array(this.max * 2);
    this.listed = new Int32Array(this.max);
    this.wake = new Float64Array(this.max);
    this.near = new Int32Array(this.max);
    this.lieX = new Float32Array(this.max).fill(NaN);
    this.lieZ = new Float32Array(this.max).fill(NaN);
    const uniforms = this.uniforms = { uNow: this.uNow, uShapes: { value: this.shapes }, uSoaked: this.uSoaked, ...MUD };
    const loose = looseGeometry(), disc = new THREE.CircleGeometry(1, 7);
    const material = looseMaterial(uniforms), dark = fine ? footMaterial(uniforms) : undefined;
    for (let from = 0; from < this.max; from += run) {
      const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(run * FLOATS), FLOATS);
      buffer.setUsage(THREE.DynamicDrawUsage);
      const sphere = new THREE.Sphere();
      const drawn = (shape: THREE.BufferGeometry, mat: THREE.Material) => {
        const geometry = new THREE.InstancedBufferGeometry();
        geometry.index = shape.index;
        for (const [name, a] of Object.entries(shape.attributes)) if (name !== 'uv') geometry.setAttribute(name, a);
        ['aFrom', 'aGo', 'aLand', 'aLook', 'aTurn', 'aSpin'].forEach((name, i) => geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, 4, i * 4)));
        geometry.instanceCount = 0;
        geometry.boundingSphere = sphere;
        const mesh = new THREE.Mesh(geometry, mat);
        mesh.matrixAutoUpdate = mesh.visible = false;
        this.group.add(mesh);
        return mesh;
      };
      const mesh = drawn(loose, material);
      mesh.receiveShadow = fine;
      const foot = dark && drawn(disc, dark);
      if (foot) foot.renderOrder = 1;
      this.runs.push({ mesh, foot, buffer, all: new THREE.Box3(), fresh: new THREE.Box3(), until: 0, from: Infinity, to: -1 });
    }
    this.group.matrixAutoUpdate = false;
  }

  /** Tell how each of them moves */
  tell(movers: Pick<Movers, 'own'>) {
    const way = looseWay(this.uniforms);
    for (const { mesh } of this.runs) movers.own(mesh, way);
  }

  /** Through which one they are seen. Without it all of them are worked out as if they were */
  watch(camera: THREE.PerspectiveCamera) { this.camera = camera; }

  /** Once in each step */
  private aim() {
    const { camera, ahead } = this;
    if (!camera) return;
    ahead.set(0, 0, -1).applyQuaternion(camera.quaternion);
    this.cone = Math.cos(Math.min(Math.atan(Math.tan((camera.fov * Math.PI) / 360) * Math.sqrt(1 + camera.aspect ** 2)) + BESIDE, Math.PI));
  }

  /** Whether nobody sees what becomes of it here */
  private unseen(at: THREE.Vector3, size: number) {
    const { camera, ahead } = this;
    if (!camera) return false;
    const x = at.x - camera.position.x, y = at.y - camera.position.y, z = at.z - camera.position.z, far = Math.sqrt(x * x + y * y + z * z);
    return far > SEEN || size < far * DOT || (far > 1 && x * ahead.x + y * ahead.y + z * ahead.z < far * this.cone);
  }

  /** How many are in the air */
  get airborne() { return this.flying; }

  /** and how many there are to be seen */
  get count() { return this.moving + this.lying; }

  clear() {
    this.data.fill(0);
    this.lieX.fill(NaN);
    this.lieZ.fill(NaN);
    this.moving = this.parted = this.flying = this.lying = this.next = 0;
    this.uNow.value = this.until = 0;
    this.filling = -1;
    this.walls.length = 0;
    for (const r of this.runs) {
      this.show(r, false);
      r.mesh.geometry.instanceCount = 0;
      if (r.foot) r.foot.geometry.instanceCount = 0;
      r.buffer.clearUpdateRanges();
      r.all.makeEmpty();
      r.fresh.makeEmpty();
      r.until = 0;
      r.from = Infinity;
      r.to = -1;
    }
  }

  private show(r: Run, seen: boolean) {
    r.mesh.visible = seen;
    if (r.foot) r.foot.visible = seen;
  }

  /**
   * @param after s from now that it left: less than 0, since the last picture
   * @returns its slot, or -1: a thing in the air is never replaced, what does not fit is not thrown
   */
  throw(it: Thrown, after = 0) {
    const { at, v, kind, size } = it, d = this.data;
    if (!Number.isFinite(at.x + at.y + at.z + v.x + v.y + v.z)) return -1;
    let i = this.next;
    for (let tries = 0; d[i * At.slots + At.phase] === FLIES || d[i * At.slots + At.phase] === ROLLS; tries++) {
      if (tries === 8) return -1;
      this.begin(i);
      const { fresh } = this.runs[this.filling];
      fresh.expandByPoint(this.place(i, this.uNow.value, _s)).expandByPoint(this.place(i, d[i * At.slots + At.end], _s));
      i = this.next = (i + 1) % this.max;
    }
    this.begin(i);
    const o = i * At.slots;
    if (d[o + At.phase] === LIES) this.lift(i);
    this.next = (i + 1) % this.max;
    this.serial = (this.serial + 1) % 1048576;
    d[o + At.shape] = shapeOf(kind, it.round, Math.random());
    d[o + At.id] = this.serial;
    d[o + At.size] = size;
    d[o + At.hits] = 0;
    d[o + At.gone] = this.uNow.value + it.lies;
    const pack = (c: number) => Math.round(Math.sqrt(Math.min(1, Math.max(0, c))) * 255);
    d[o + At.colour] = pack(it.r) * 65536 + pack(it.g) * 256 + pack(it.b);
    putTurn(_q.set(about(2), about(2), about(2), about(2) + 0.01).normalize(), d, o + At.qx);
    put(it.spin, d, o + At.wx);
    this.listed[i] = this.moving;
    this.busy[this.moving++] = i;
    d[o + At.phase] = FLIES;
    this.flying++;
    const under = this.heightAt(at.x, at.z);
    at.y = Math.max(at.y, under + size * THICK);
    this.send(i, at, v, after, under);
    return i;
  }

  /** From one run on to the next: of the last one nothing old is left, and this one is being replaced */
  private begin(i: number) {
    const { runs, filling } = this, n = Math.floor(i / runs[0].buffer.count);
    if (n === filling) return;
    if (filling >= 0) runs[filling].all.copy(runs[filling].fresh);
    runs[n].fresh.makeEmpty();
    this.filling = n;
  }

  /** Off it goes from here: find out what it meets. @param under the ground there, if somebody has looked already */
  private send(i: number, at: THREE.Vector3, v: THREE.Vector3, after: number, under = this.heightAt(at.x, at.z), heightAt = this.nearly) {
    const { data: d, meets, shape, walls } = this, o = i * At.slots, now = this.uNow.value;
    const size = d[o + At.size] * THICK, speed = v.length(), air = airOf(kindOf(d[o + At.shape]), d[o + At.size], speed, v.y / (speed + 1e-6));
    let slopeX = 0, slopeZ = 0, ground = under;
    // Getting it out of the car may have pushed it into a slope
    if (at.y < ground + size * 0.4) { at.y = ground + size; v.y = Math.max(v.y, 0.1); }
    const lands = landingOver(at, v, air, size, heightAt, Infinity, false, ground);
    if (shape) shape.fly(at, v, air, size, meets, after, 0, undefined, lands);
    else {
      meets.part = NOTHING;
      meets.t = after + lands;
      meets.close = false;
    }
    if (meets.part === NOTHING) {
      meets.part = GROUND;
      meets.velocity.set(0, 0, 0);
      ({ slopeX, slopeZ } = LANDED);
      // The plane it comes down on, below where it starts
      ground = LANDED.ground - slopeX * (LANDED.x - at.x) - slopeZ * (LANDED.z - at.z);
    }
    if (walls.length) this.barred(at, v, air, size, after);
    // What touches the car already is met a hair before it sets out: it would be drawn that much back, inside
    meets.t = Math.max(meets.t, after);
    this.write(o, at, v, now + after, now + meets.t);
    d[o + At.air] = air;
    d[o + At.part] = meets.part;
    put(meets.normal, d, o + At.nx);
    put(meets.velocity, d, o + At.sx);
    d[o + At.epoch] = shape && meets.close ? shape.epoch : -1;
    d[o + At.ground] = ground;
    d[o + At.slopeX] = slopeX;
    d[o + At.slopeZ] = slopeZ;
    this.draw(i, meets.t - after);
  }

  private write(o: number, at: THREE.Vector3, v: THREE.Vector3, start: number, end: number) {
    const d = this.data;
    d[o] = at.x; d[o + At.y] = at.y; d[o + At.z] = at.z;
    d[o + At.vx] = v.x; d[o + At.vy] = v.y; d[o + At.vz] = v.z;
    d[o + At.start] = start;
    d[o + At.end] = end;
    this.wake[o / At.slots] = 0;
  }

  /** Whether something that stands about is in its way before `meets` */
  private barred(at: THREE.Vector3, v: THREE.Vector3, air: number, size: number, after: number) {
    const { meets, walls } = this, t = blocked(walls, at, v, air, size, meets.t - after);
    if (!BLOCKED.by) return;
    meets.part = WALL;
    meets.t = after + t;
    meets.normal.copy(BLOCKED.normal);
    meets.velocity.copy(BLOCKED.by.velocity);
  }

  /** Hand one over to the graphics card */
  private draw(i: number, lasts: number) {
    const { data: d, runs } = this, o = i * At.slots, each = runs[0].buffer.count, n = Math.floor(i / each), k = i - n * each, run = runs[n];
    const a = run.buffer.array as Float32Array, f = k * FLOATS, flies = d[o + At.phase] === FLIES;
    for (let c = 0; c < 3; c++) { a[f + c] = d[o + c]; a[f + 4 + c] = d[o + At.vx + c]; }
    a[f + 3] = d[o + At.start];
    a[f + 7] = flies ? d[o + At.air] : d[o + At.fast];
    a[f + 8] = lasts;
    a[f + 9] = flies ? -1 : d[o + At.ease];
    a[f + 10] = d[o + At.slopeX];
    a[f + 11] = d[o + At.slopeZ];
    a[f + 12] = d[o + At.size];
    a[f + 13] = d[o + At.id] * 16 + d[o + At.shape];
    a[f + 14] = d[o + At.gone];
    a[f + 15] = d[o + At.colour];
    for (let c = 0; c < 4; c++) a[f + 16 + c] = d[o + At.qx + c];
    const slower = flies ? this.seen(o) : 1;
    for (let c = 0; c < 3; c++) a[f + 20 + c] = d[o + At.wx + c] * slower;
    a[f + 23] = d[o + At.ground];
    run.from = Math.min(run.from, k);
    run.to = Math.max(run.to, k);
    run.until = Math.max(run.until, d[o + At.gone]);
    this.until = Math.max(this.until, run.until);
    // Its way lies within the box of start, top and end
    const { fresh, all } = run;
    _p.set(d[o], d[o + At.y], d[o + At.z]);
    fresh.expandByPoint(_p); all.expandByPoint(_p);
    if (flies) {
      if (d[o + At.vy] > 0) { _p.y += (d[o + At.vy] * d[o + At.vy]) / 19.62; }
      this.place(i, d[o + At.end], _s);
      _s.y = Math.max(_s.y, _p.y);
      fresh.expandByPoint(_s); all.expandByPoint(_s);
      this.place(i, d[o + At.end], _s);
    } else _s.set(d[o] + d[o + At.vx], d[o + At.y] + d[o + At.vy], d[o + At.z] + d[o + At.vz]);
    fresh.expandByPoint(_s); all.expandByPoint(_s);
    if (all.isEmpty()) return;
    all.getBoundingSphere(run.mesh.geometry.boundingSphere!);
    if (run.mesh.geometry.instanceCount <= k) {
      run.mesh.geometry.instanceCount = k + 1;
      if (run.foot) run.foot.geometry.instanceCount = k + 1;
    }
  }

  /** What share of its turning is drawn */
  private seen(o: number) {
    const d = this.data;
    return Math.min(1, BLURRED / Math.max(Math.sqrt(d[o + At.wx] ** 2 + d[o + At.wy] ** 2 + d[o + At.wz] ** 2), 1e-6));
  }

  /** Where one of them is at a moment, as it is drawn. @param now of its own clock */
  place(i: number, now: number, out: THREE.Vector3) {
    const d = this.data, o = i * At.slots, t = Math.min(Math.max(now - d[o + At.start], 0), d[o + At.end] - d[o + At.start]);
    _k.set(d[o + At.vx], d[o + At.vy], d[o + At.vz]);
    out.set(d[o], d[o + At.y], d[o + At.z]);
    if (d[o + At.phase] === FLIES) return flownTo(_g.copy(out), _k, d[o + At.air], t, out);
    const s = Math.min(1, Math.max(0, (d[o + At.fast] - d[o + At.ease] * t) * t));
    out.addScaledVector(_k, s);
    out.y += d[o + At.ground] * 4 * s * (1 - s);
    return out;
  }

  /** How it is turned at a moment */
  turned(i: number, now: number, out: THREE.Quaternion) {
    const d = this.data, o = i * At.slots, t = Math.min(Math.max(now - d[o + At.start], 0), d[o + At.end] - d[o + At.start]);
    const much = d[o + At.phase] === FLIES ? t * this.seen(o) : Math.min(1, Math.max(0, (d[o + At.fast] - d[o + At.ease] * t) * t));
    _w.set(d[o + At.wx], d[o + At.wy], d[o + At.wz]);
    const a = _w.length();
    out.set(d[o + At.qx], d[o + At.qy], d[o + At.qz], d[o + At.qw]);
    return a * much < 1e-6 ? out : out.premultiply(_r.setFromAxisAngle(_w.divideScalar(a), a * much));
  }

  /** Read one of them. @returns nothing if there is none in this slot */
  look(i: number, out: { at: THREE.Vector3; turn: THREE.Quaternion; size: number; shape: number; id: number; flies: boolean; lies: boolean }) {
    const d = this.data, o = i * At.slots;
    if (d[o + At.phase] === FREE) return undefined;
    this.place(i, this.uNow.value, out.at);
    this.turned(i, this.uNow.value, out.turn);
    out.size = d[o + At.size];
    out.shape = d[o + At.shape];
    out.id = d[o + At.id];
    out.flies = d[o + At.phase] === FLIES;
    out.lies = d[o + At.phase] === LIES;
    return out;
  }

  /** It is gone, at once */
  private drop(i: number) {
    const d = this.data, o = i * At.slots;
    if (d[o + At.phase] === FLIES) this.flying--;
    if (d[o + At.phase] === LIES) this.lift(i);
    d[o + At.phase] = FREE;
    d[o + At.gone] = 0;
    const each = this.runs[0].buffer.count, n = Math.floor(i / each), run = this.runs[n], k = i - n * each;
    (run.buffer.array as Float32Array)[k * FLOATS + 14] = -1;
    run.from = Math.min(run.from, k);
    run.to = Math.max(run.to, k);
  }

  private lift(i: number) {
    this.lieX[i] = this.lieZ[i] = NaN;
    this.lying--;
  }

  /** What a blow does: part of the way back, dragged along by friction, which also sets it turning */
  private bounce(v: THREE.Vector3, w: THREE.Vector3, n: THREE.Vector3, s: THREE.Vector3, size: number, gives: number, grip: number) {
    _b.subVectors(v, s);
    const into = -_b.dot(n);
    if (into <= 0) return 0;
    // Where it touches it also moves by its own turning
    _a.copy(_b).addScaledVector(n, into).addScaledVector(_k.crossVectors(w, n), -size);
    const slides = _a.length();
    if (slides > 1e-6) {
      const kick = Math.min(grip * (1 + gives) * into, (2 / 7) * slides) / slides;
      v.addScaledVector(_a, -kick);
      w.addScaledVector(_k.crossVectors(n, _a), (2.5 / size) * kick);
    }
    v.addScaledVector(n, (1 + gives) * into);
    return into;
  }

  /** It has met what it was going to meet */
  private event(i: number) {
    const { data: d } = this, o = i * At.slots;
    const end = d[o + At.end], t = end - d[o + At.start], after = end - this.uNow.value, shape = d[o + At.shape], kind = kindOf(shape);
    let size = d[o + At.size];
    const at = this.place(i, end, _at);
    this.turned(i, end, _q);
    if (d[o + At.phase] === ROLLS) {
      // As far as it was looked ahead: it lies, or goes on rolling
      const left = d[o + At.fast] - 2 * d[o + At.ease] * t;
      if (left * Math.hypot(d[o + At.vx], d[o + At.vz]) < 0.05) { this.rest(i, at); return; }
      putTurn(_q, d, o + At.qx);
      _go.set(d[o + At.vx], d[o + At.vy], d[o + At.vz]).multiplyScalar(left);
      this.roll(i, at, _go, after, this.unseen(at, size));
      return;
    }
    flownAt(_k.set(d[o + At.vx], d[o + At.vy], d[o + At.vz]), d[o + At.air], t, _go);
    putTurn(_q, d, o + At.qx);
    const part = d[o + At.part];
    if (part === NOTHING || !Number.isFinite(at.x + at.y + at.z)) { this.drop(i); return; }
    const hits = ++d[o + At.hits];
    _w.set(d[o + At.wx], d[o + At.wy], d[o + At.wz]);
    _n.set(d[o + At.nx], d[o + At.ny], d[o + At.nz]);
    _s.set(d[o + At.sx], d[o + At.sy], d[o + At.sz]);
    if (part === GROUND) {
      const g = this.ground.sample(at.x, at.z, this.ground1);
      // Into the water
      if (g.drag >= 20) { this.drop(i); return; }
      const soft = softness(g.kind, g.soil), dry = this.wet < 0.3 && g.kind !== 'asphalt' && g.kind !== 'cobbles';
      _n.copy(g.normal);
      _s.set(0, 0, 0);
      const hard = -_go.dot(_n);
      const under = this.heightAt(at.x, at.z), high = at.y - under - size * THICK;
      if (high > 0.02 && hits < TIRED) {
        // Not there yet: the ground falls away, or is not known well enough here
        this.send(i, _p.copy(at), _go, after, under, this.heightAt);
        return;
      }
      at.y -= Math.min(high, 0);
      this.landed?.(at, _go, kind, size, hard, dry);
      if (kind === CLOD && hard > 2.5 && size > 0.0035) {
        this.crumble(i, at, _go, _n, after);
        size = d[o + At.size];
        at.y = under + size * THICK;
      }
      // No two spots of it face quite the same way
      const uneven = soft === SOFT.hard ? 0.12 : 0.4;
      _g.set(_n.x + about(uneven), _n.y, _n.z + about(uneven)).normalize();
      this.bounce(_go, _w, _g, _s, size * THICK, (soft.gives * LIVELY[kind]) / (1 + Math.max(hard, 0) * 0.04), soft.grip);
      let up = _go.dot(_n);
      if (up < 0) { _go.addScaledVector(_n, -up); up = 0; }
      put(_w, d, o + At.wx);
      const gone = this.unseen(at, size);
      if (gone || up < 0.55 || hits >= TIRED || (up < LOW && up * Math.hypot(_go.x, _go.z) * 0.204 < STRIDE)) {
        this.roll(i, at, _go.addScaledVector(_n, -up), after, gone);
        return;
      }
      this.send(i, _p.copy(at), _go, after, under);
      return;
    }
    const { meets } = this;
    meets.part = part;
    meets.point.copy(at);
    meets.normal.copy(_n);
    meets.velocity.copy(_s);
    const hard = -_b.subVectors(_go, _s).dot(_n);
    if (part !== WALL) this.struck?.(meets, kind, size, hard);
    // Mud stays where it strikes
    if ((kind === LUMP && Math.random() < 0.75) || hits >= TIRED || (kind !== STONE && size < 0.003)) { this.drop(i); return; }
    if ((kind === CLOD || kind === LUMP) && hard > 3 && size > 0.0035) {
      this.crumble(i, at, _go, _n, after);
      size = d[o + At.size];
    }
    _a.set(_n.x + about(0.24), _n.y + about(0.24), _n.z + about(0.24)).normalize();
    _g.copy(_a);
    this.bounce(_go, _w, _g, _s, size * THICK, GIVES[part] * LIVELY[kind], part === TYRE ? 0.8 : 0.35);
    // Never into it
    const in1 = _b.subVectors(_go, _s).dot(_n);
    if (in1 < 0.05) _go.addScaledVector(_n, 0.05 - in1);
    put(_w, d, o + At.wx);
    if (part !== WALL) this.shape?.free(at, size * THICK, after);
    this.send(i, _p.copy(at), _go, after);
  }

  /** A clod goes to pieces: it is smaller from now on, and others fly off */
  private crumble(i: number, at: THREE.Vector3, v: THREE.Vector3, n: THREE.Vector3, after: number) {
    const { data: d, crumb } = this, o = i * At.slots, size = d[o + At.size];
    const c = d[o + At.colour], un = (b: number) => (b / 255) ** 2;
    crumb.kind = CLOD;
    crumb.r = un(Math.floor(c / 65536)); crumb.g = un(Math.floor(c / 256) % 256); crumb.b = un(c % 256);
    crumb.lies = d[o + At.gone] - this.uNow.value;
    const fast = Math.min(v.length(), 9), into = v.dot(n), x = n.x, y = n.y, z = n.z, { x: ax, y: ay, z: az } = at, { x: vx, y: vy, z: vz } = v;
    // Those thrown in the middle of this use the same scratch
    _w.toArray(KEPT);
    _s.toArray(KEPT, 3);
    for (let k = size > 0.008 ? 3 : 2; k > 0; k--) {
      crumb.size = size * (0.32 + 0.3 * Math.random());
      crumb.at.set(ax + about(size), ay, az + about(size));
      const e = 0.15 + 0.3 * Math.random();
      crumb.v.set((vx - x * into) * e + about(0.35 * fast) + x * 0.15 * fast * Math.random(), (vy - y * into) * e + y * (0.4 + 0.22 * fast * Math.random()), (vz - z * into) * e + about(0.35 * fast) + z * 0.15 * fast * Math.random());
      crumb.spin.set(about(60), about(60), about(60));
      this.throw(crumb, after);
    }
    _w.fromArray(KEPT);
    _s.fromArray(KEPT, 3);
    n.set(x, y, z); at.set(ax, ay, az); v.set(vx, vy, vz);
    d[o + At.size] = size * 0.62;
  }

  /** Whether the ground goes on for `way` m as `roll` has it, bulging no more than in the middle: give or take 5 mm */
  private even({ x, z }: THREE.Vector3, here: number, dx: number, dz: number, way: number) {
    const { heightAt } = this, high = (s: number) => heightAt(x + dx * way * s, z + dz * way * s) - here;
    const there = high(1), bulge = high(0.5) - there / 2;
    return Math.abs(high(0.25) - there * 0.25 - bulge * 0.75) < 0.005 && Math.abs(high(0.75) - there * 0.75 - bulge * 0.75) < 0.005;
  }

  /**
   * It no longer hops: on it rolls, slower and slower, until it lies on one of its sides
   * @param gone nobody sees it: it gets there in one go, and lies as it happens to
   */
  private roll(i: number, at: THREE.Vector3, v: THREE.Vector3, after: number, gone: boolean) {
    const { data: d, heightAt } = this, o = i * At.slots, size = d[o + At.size], shape = d[o + At.shape], kind = kindOf(shape);
    const g = this.ground.sample(at.x, at.z, this.ground1), soft = softness(g.kind, g.soil), n = _n.copy(g.normal);
    if (d[o + At.phase] === FLIES) this.flying--;
    d[o + At.phase] = ROLLS;
    const pace = Math.hypot(v.x, v.z);
    const dx = pace > 1e-4 ? v.x / pace : 1, dz = pace > 1e-4 ? v.z / pace : 0;
    // Down a slope it goes on for longer
    const here = heightAt(at.x, at.z), down = -(heightAt(at.x + dx * 0.2, at.z + dz * 0.2) - here) * 5;
    const holds = Math.max(9.81 * ((kind === STONE ? soft.holds : 1.4) - down), 1.2);
    let way = (pace * pace) / (2 * holds);
    const tired = d[o + At.hits] > TIRED + 6;
    const stride = gone ? 4 : pace * STRIDES > STRIDE && this.even(at, here, dx, dz, Math.min(way, pace * STRIDES)) ? pace * STRIDES : STRIDE;
    let stops = way <= stride || tired || gone;
    way = Math.min(way, stride);
    // Not on through a wall either
    for (let w = 0; w < this.walls.length && way > 0.01; w++) {
      const s = through(this.walls[w], _a.set(at.x, at.y, at.z), _b.set(at.x + dx * way, at.y, at.z + dz * way), size * THICK, _g);
      if (s <= 1) { way *= s; stops = true; }
    }
    const lasts = stops ? Math.max((2 * way) / Math.max(pace, 1e-3), 0.09) : (pace - Math.sqrt(pace * pace - 2 * holds * way)) / holds;
    if (stops) { d[o + At.fast] = 2 / lasts; d[o + At.ease] = 1 / (lasts * lasts); }
    else { d[o + At.fast] = pace / way; d[o + At.ease] = holds / (2 * way); }
    d[o + At.hits]++;
    const x = at.x + dx * way, z = at.z + dz * way, there = heightAt(x, z);
    const mid = heightAt((x + at.x) / 2, (z + at.z) / 2) - (here + there) / 2;
    let high = size * THICK;
    // Rolling over, axis across its way
    _w.set(n.y * dz, 0, -n.y * dx).multiplyScalar(kind === STONE || kind === CLOD ? way / (size * THICK) : Math.min(way / size, 1.2));
    _q.set(d[o + At.qx], d[o + At.qy], d[o + At.qz], d[o + At.qw]);
    if (gone) {
      high = size * 0.55;
      d[o + At.slopeX] = -n.x / n.y;
      d[o + At.slopeZ] = -n.z / n.y;
    } else if (stops) {
      const flat = this.ground.sample(x, z, this.ground1);
      high = this.settle(d[o + At.id], shape, _q, _w, flat.normal, size) - (kind === LUMP || kind === BLADE ? -0.001 : size * soft.nestles);
      d[o + At.slopeX] = -flat.normal.x / flat.normal.y;
      d[o + At.slopeZ] = -flat.normal.z / flat.normal.y;
      high /= flat.normal.y;
    } else {
      d[o + At.slopeX] = -n.x / n.y;
      d[o + At.slopeZ] = -n.z / n.y;
    }
    put(_w, d, o + At.wx);
    d[o + At.ground] = mid;
    _p.copy(at);
    _s.set(x - at.x, there + high - at.y, z - at.z);
    const start = this.uNow.value + after;
    this.write(o, _p, _s, start, start + lasts);
    // It lies there for a while at least
    d[o + At.gone] = Math.max(d[o + At.gone], start + lasts + 1.6);
    this.draw(i, lasts);
  }

  /**
   * Which side it comes to lie on: the nearest it can turn to, rather a broad one than one it would stand high on.
   * @param q how it is turned as it begins to roll
   * @param roll how far it would roll, changed to how it really turns until it lies: rad about an axis
   * @returns how high its middle is then, m
   */
  private settle(id: number, shape: number, q: THREE.Quaternion, roll: THREE.Vector3, up: THREE.Vector3, size: number) {
    const angle = roll.length();
    stretch(id, shape, _k);
    _r.set(0, 0, 0, 1);
    if (angle > 1e-6) _r.setFromAxisAngle(_a.copy(roll).divideScalar(angle), angle);
    const end = _r.multiply(q);
    let best = Infinity, high = size;
    // Rather than turn each side into the world, turn what is up there into the stone
    _u.copy(up).applyQuaternion(TIP.copy(end).conjugate());
    let nx = -_u.x, ny = -_u.y, nz = -_u.z;
    for (const { n, d } of SIDES[shape]) {
      const x = n.x / _k.x, y = n.y / _k.y, z = n.z / _k.z, l = Math.sqrt(x * x + y * y + z * z), far = d / l;
      if (1.6 * far >= best) continue;
      const cost = Math.acos(Math.min(1, Math.max(-1, -(x * _u.x + y * _u.y + z * _u.z) / l))) + 1.6 * far;
      if (cost >= best) continue;
      best = cost;
      high = far * size;
      nx = x / l; ny = y / l; nz = z / l;
    }
    // The last bit over onto that side, put together with the rolling into one turn
    end.premultiply(TIP.setFromUnitVectors(_b.set(nx, ny, nz).applyQuaternion(end), _a.copy(up).negate()));
    const whole = end.multiply(TIP.copy(q).conjugate());
    if (whole.w < 0) whole.set(-whole.x, -whole.y, -whole.z, -whole.w);
    const half = Math.sqrt(whole.x ** 2 + whole.y ** 2 + whole.z ** 2);
    if (half < 1e-6) { roll.set(0, 0, 0); return high; }
    let much = 2 * Math.atan2(half, whole.w);
    _a.set(whole.x, whole.y, whole.z).divideScalar(half);
    // The same attitude is reached by more turns, or by going the other way about
    if (angle > Math.PI) {
      if (_a.dot(roll) < 0) { _a.negate(); much = 2 * Math.PI - much; }
      much += 2 * Math.PI * Math.max(0, Math.round((angle - much) / (2 * Math.PI)));
    }
    roll.copy(_a).multiplyScalar(much);
    return high;
  }

  private rest(i: number, at: THREE.Vector3) {
    this.data[i * At.slots + At.phase] = LIES;
    this.lieX[i] = at.x;
    this.lieZ[i] = at.z;
    this.lying++;
  }

  /** The car no longer goes where it was thought to go: from where this one is, does it still meet the same? */
  private again(i: number) {
    const { data: d } = this, o = i * At.slots, now = this.uNow.value;
    if (d[o + At.start] > now) return;
    this.place(i, now, _at);
    flownAt(_k.set(d[o + At.vx], d[o + At.vy], d[o + At.vz]), d[o + At.air], now - d[o + At.start], _go);
    const size = d[o + At.size] * THICK;
    const moved = this.shape!.free(_at, size);
    if (!moved) {
      const { meets } = this;
      const part = this.shape!.fly(_at, _go, d[o + At.air], size, meets, 0, 0, undefined, d[o + At.part] === GROUND ? d[o + At.end] - now : landingOver(_at, _go, d[o + At.air], size, this.nearly));
      if ((part || GROUND) === d[o + At.part] && Math.abs(now + meets.t - d[o + At.end]) < 0.004) {
        // As before, give or take a few milliseconds. What the car has left behind is not looked at again
        d[o + At.epoch] = meets.close ? this.shape!.epoch : -1;
        return;
      }
    }
    putTurn(this.turned(i, now, _q), d, o + At.qx);
    this.send(i, _p.copy(_at), _go, 0);
  }

  /**
   * The car is seldom exactly where it was going to be, and its wheels go up and down: whatever has got into it by now is
   * taken out and strikes it there. What is caught between a tyre and the road is squeezed out to the side.
   */
  private part(i: number) {
    const { data: d, shape, meets } = this, o = i * At.slots, now = this.uNow.value, phase = d[o + At.phase];
    if ((phase !== FLIES && phase !== ROLLS) || d[o + At.start] > now) return;
    // Most are nowhere near the car: it takes them that long at least to get there
    this.place(i, now, _at);
    const { position: car, velocity: goes } = this.shape!.car, x = _at.x - car.x, y = _at.y - car.y, z = _at.z - car.z, away = Math.sqrt(x * x + y * y + z * z), gap = away - shape!.reach - 0.2;
    if (gap > 0) {
      const t = now - d[o + At.start], air = phase === FLIES ? d[o + At.air] : 0;
      _go.set(d[o + At.vx], d[o + At.vy], d[o + At.vz]);
      if (phase === FLIES) flownAt(_go, air, t, _go); else _go.multiplyScalar(Math.max(d[o + At.fast] - 2 * d[o + At.ease] * t, 0));
      // Neither of them changes its speed by more than that meanwhile, whatever they do: weight, air and tyres
      const change = (30 + air * _go.length()) * CLEAR;
      const nears = Math.max(((goes.x - _go.x) * x + (goes.y - _go.y) * y + (goes.z - _go.z) * z) / away, 0) + change;
      this.wake[i] = Math.min(d[o + At.end], now + Math.min(gap / nears, CLEAR));
      return;
    }
    const size = d[o + At.size] * THICK, deep = shape!.free(_at, size);
    if (deep < 0.003) return;
    shape!.near(_at, meets);
    putTurn(this.turned(i, now, _q), d, o + At.qx);
    const t = now - d[o + At.start];
    _go.set(d[o + At.vx], d[o + At.vy], d[o + At.vz]);
    if (phase === FLIES) flownAt(_go, d[o + At.air], t, _go);
    else {
      _go.multiplyScalar(d[o + At.fast] - 2 * d[o + At.ease] * t);
      d[o + At.wx] *= d[o + At.fast]; d[o + At.wy] *= d[o + At.fast]; d[o + At.wz] *= d[o + At.fast];
    }
    const { part, wheel, normal, velocity } = meets;
    if (_at.y < this.heightAt(_at.x, _at.z) + size * 0.6) {
      // No room between the two
      if (part !== TYRE || !this.pinch(wheel, size, d[o + At.size])) { this.drop(i); return; }
    } else {
      _w.set(d[o + At.wx], d[o + At.wy], d[o + At.wz]);
      _n.copy(normal); _s.copy(velocity);
      const kind = kindOf(d[o + At.shape]), hard = this.bounce(_go, _w, _n, _s, size, GIVES[part] * LIVELY[kind], part === TYRE ? 0.8 : 0.35);
      if (hard > 0.5) this.struck?.(meets, kind, d[o + At.size], hard);
      const off = _b.subVectors(_go, _s).dot(_n);
      if (off < 0.1) _go.addScaledVector(_n, 0.1 - off);
      put(_w, d, o + At.wx);
      if (++d[o + At.hits] > TIRED * 2) { this.drop(i); return; }
    }
    // The front wing and the tyres of a Formula 1 car all but touch
    if (shape!.near(_at, meets) < -0.003) { this.drop(i); return; }
    if (phase === ROLLS) { d[o + At.phase] = FLIES; this.flying++; }
    this.send(i, _p.copy(_at), _go, 0);
  }

  /** Out from under a tyre, at its nearer shoulder: `_at` and `_go`. @returns whether there is room for it */
  private pinch(wheel: number, thick: number, size: number) {
    const { shape, heightAt } = this;
    shape!.tread(wheel, 0, 1, _a, _b);
    shape!.tread(wheel, 0, -1, _g, _k);
    const left = _a.distanceToSquared(_at) < _g.distanceToSquared(_at);
    _n.subVectors(_a, _g).multiplyScalar(left ? 1 : -1);
    const wide = _n.length();
    _n.y = 0;
    _n.normalize();
    // As far along the tyre as it was
    const along = _b.subVectors(_at, left ? _a : _g).dot(_n);
    _at.addScaledVector(_n, size + 0.02 - along);
    _at.y = heightAt(_at.x, _at.z) + thick * 1.05;
    if (along < -wide || shape!.free(_at, thick) > 0.03 || _at.y < heightAt(_at.x, _at.z) + thick * 0.9) return false;
    const fast = (0.5 + 1.6 * Math.random()) * (1 + 0.02 * _go.length());
    _go.multiplyScalar(0.15).addScaledVector(_n, fast);
    _go.y = fast * (0.15 + 0.3 * Math.random());
    return true;
  }

  /** Find what lies within this many m, so that `tread` need not look at all of them */
  around(x: number, z: number, far: number) {
    this.close = 0;
    if (!this.lying) return;
    for (let i = 0; i < this.max; i++) {
      const u = this.lieX[i] - x, w = this.lieZ[i] - z;
      if (u * u + w * w < far * far) this.near[this.close++] = i;
    }
  }

  /**
   * Whatever lies under a wheel at x, z, that goes along ax, az, is pinched out from under it or pressed into soft ground.
   * @param kick told how far to the side of its middle each lies, m; says how it is thrown, or that it is not
   */
  tread(x: number, z: number, ax: number, az: number, wide: number, soft: boolean, kick: (i: number, at: THREE.Vector3, across: number, it: Thrown) => boolean) {
    const { lieX, lieZ, near, data: d } = this;
    for (let k = 0; k < this.close; k++) {
      const i = near[k];
      const u = lieX[i] - x, w = lieZ[i] - z;
      if (!(u * u + w * w < 0.12)) continue;
      const along = u * ax + w * az, across = u * az - w * ax;
      if (Math.abs(along) > 0.13 || Math.abs(across) > wide) continue;
      const o = i * At.slots;
      if (d[o + At.gone] <= this.uNow.value) { this.drop(i); continue; }
      this.place(i, this.uNow.value, _at);
      const it = this.crumb, c = d[o + At.colour];
      it.kind = kindOf(d[o + At.shape]);
      it.round = d[o + At.shape] < 4;
      it.size = d[o + At.size];
      it.r = (Math.floor(c / 65536) / 255) ** 2; it.g = ((Math.floor(c / 256) % 256) / 255) ** 2; it.b = ((c % 256) / 255) ** 2;
      it.lies = Math.max(d[o + At.gone] - this.uNow.value, 6);
      const kicks = kick(i, _at, across, it);
      if (kicks || soft) this.drop(i);
      if (kicks) this.throw(it);
    }
  }

  /** @param camera only what is near it gets a dark spot below; without it all do */
  update(dt: number, camera?: THREE.Vector3) {
    if (!this.until) return;
    this.uNow.value += dt;
    this.uSoaked.value = this.wet;
    if (this.uNow.value > BACK * 2) this.setBack();
    this.aim();
    const now = this.uNow.value, { data: d, busy, shape, runs, wake } = this;
    // In a crash it no longer holds how long they are clear of the car, and what may meet it is looked at again whenever that is going to go another way
    if (shape) {
      if (this.epoch !== shape.epoch || this.went.distanceTo(shape.car.velocity) > 0.5 + 30 * dt) wake.fill(0);
      this.epoch = shape.epoch;
      this.went.copy(shape.car.velocity);
    }
    // Those thrown meanwhile are at the end of the list
    let left = 1200;
    const many = this.moving;
    for (let k = 0; k < many; k++) {
      const i = busy[k], o = i * At.slots;
      if (now < wake[i]) continue;
      if (shape && d[o + At.phase] === FLIES && d[o + At.epoch] >= 0 && d[o + At.epoch] !== shape.epoch && d[o + At.end] > now) this.again(i);
      while (left > 0 && d[o + At.phase] !== FREE && d[o + At.phase] !== LIES && d[o + At.end] <= now) { this.event(i); left--; }
      if (shape) this.part(i);
    }
    this.tidy(many);
    if (now >= this.until) { this.clear(); return; }
    for (const r of runs) {
      const seen = r.until > now;
      r.mesh.visible = seen;
      const { boundingSphere: ball } = r.mesh.geometry;
      if (r.foot) r.foot.visible = seen && (!camera || ball!.distanceToPoint(camera) < 28);
    }
  }

  /** Strike off the list what no longer moves. @param parted how many at its beginning are known to be clear of the car */
  private tidy(parted: number) {
    const { data: d, busy, listed, moving } = this;
    let kept = 0;
    this.parted = moving;
    for (let k = 0; k < moving; k++) {
      if (k === parted) this.parted = kept;
      const i = busy[k], phase = d[i * At.slots + At.phase];
      if ((phase !== FLIES && phase !== ROLLS) || listed[i] !== k) continue;
      listed[i] = kept;
      busy[kept++] = i;
    }
    this.parted = Math.min(this.parted, kept);
    this.moving = kept;
  }

  /** After everything has been thrown: send what is new to the graphics card */
  flush() {
    // What has just been thrown may be in the way of another wheel already
    if (this.shape) for (let k = this.parted; k < this.moving; k++) this.part(this.busy[k]);
    this.parted = this.moving;
    for (const r of this.runs) {
      if (r.to < r.from) continue;
      // What is out of the picture is not sent before it is seen again, and must not pile up until then
      const [waits] = r.buffer.updateRanges;
      if (waits) {
        const end = Math.max(waits.start + waits.count, (r.to + 1) * FLOATS);
        waits.start = Math.min(waits.start, r.from * FLOATS);
        waits.count = end - waits.start;
      } else r.buffer.addUpdateRange(r.from * FLOATS, (r.to - r.from + 1) * FLOATS);
      r.buffer.needsUpdate = true;
      this.show(r, r.until > this.uNow.value);
      r.from = Infinity;
      r.to = -1;
    }
  }

  private setBack() {
    const { data: d, runs } = this;
    this.uNow.value -= BACK;
    this.until -= BACK;
    for (let i = 0; i < this.max; i++) for (const s of [At.start, At.end, At.gone]) d[i * At.slots + s] -= BACK;
    this.wake.fill(0);
    for (const r of runs) {
      const a = r.buffer.array as Float32Array;
      for (let f = 0; f < a.length; f += FLOATS) { a[f + 3] -= BACK; a[f + 14] -= BACK; }
      r.until -= BACK;
      r.from = 0;
      r.to = r.buffer.count - 1;
    }
  }

  dispose() {
    for (const r of this.runs) { r.mesh.geometry.dispose(); r.foot?.geometry.dispose(); }
    (this.runs[0].mesh.material as THREE.Material).dispose();
    (this.runs[0].foot?.material as THREE.Material | undefined)?.dispose();
    this.shapes.dispose();
  }
}
const putTurn = (q: THREE.Quaternion, row: Float64Array, at: number) => { put(q, row, at); row[at + 3] = q.w; };
const KEPT = [0, 0, 0, 0, 0, 0];
const TIP = new THREE.Quaternion();

function softness(kind: string, soil?: string): Soft {
  if (soil === 'sand') return SOFT.sand;
  return kind === 'grass' ? SOFT.turf : kind === 'dirt' ? SOFT.track : SOFT.hard;
}

const _u = new THREE.Vector3();
const _c = new THREE.Vector3();
const _i = new THREE.Quaternion();
/** Where a straight way goes into a thing that stands about: share of the way, or 2 if it misses it. @param n which way that side faces */
export function through(o: Obstacle, a: THREE.Vector3, b: THREE.Vector3, grow: number, n: THREE.Vector3) {
  const far = o.reach + grow;
  if (Math.min(a.x, b.x) > o.position.x + far || Math.max(a.x, b.x) < o.position.x - far || Math.min(a.z, b.z) > o.position.z + far || Math.max(a.z, b.z) < o.position.z - far) return 2;
  _i.copy(o.rotation).conjugate();
  _u.subVectors(a, o.position).applyQuaternion(_i);
  _c.subVectors(b, a).applyQuaternion(_i);
  const { shape } = o, tall = (shape.kind === 'box' ? shape.half.y : shape.half) + grow;
  let from = -Infinity, to = 1;
  n.set(0, 0, 0);
  const slab = (p: number, v: number, half: number, axis: 'x' | 'y' | 'z') => {
    if (Math.abs(v) < 1e-9) { if (Math.abs(p) > half) to = -1; return; }
    const s = -Math.sign(v), in1 = (s * half - p) / v, out1 = (-s * half - p) / v;
    if (in1 > from) { from = in1; n.set(0, 0, 0); n[axis] = s; }
    to = Math.min(to, out1);
  };
  slab(_u.y, _c.y, tall, 'y');
  if (shape.kind === 'box') {
    slab(_u.x, _c.x, shape.half.x + grow, 'x');
    slab(_u.z, _c.z, shape.half.z + grow, 'z');
  } else {
    const r = shape.radius + grow, A = _c.x * _c.x + _c.z * _c.z, B = _u.x * _c.x + _u.z * _c.z, C = _u.x * _u.x + _u.z * _u.z - r * r;
    if (A < 1e-12) { if (C > 0) return 2; } else {
      const D = B * B - A * C;
      if (D <= 0) return 2;
      const root = Math.sqrt(D), in1 = (-B - root) / A;
      if (in1 > from) { from = in1; n.set(_u.x + _c.x * in1, 0, _u.z + _c.z * in1).normalize(); }
      to = Math.min(to, (-B + root) / A);
    }
  }
  // What starts inside is let out. What leans on it, give or take a millimetre, does not go in
  if (!(from * _c.length() >= -0.001) || from >= to) return 2;
  n.applyQuaternion(o.rotation);
  return Math.max(from, 0);
}

/** What the last `blocked` found, or nothing, and which way that faces */
export const BLOCKED = { by: undefined as Obstacle | undefined, normal: new THREE.Vector3() };
const INWAY: Obstacle[] = [];
/** What stands about in the way of something that flies. @param end s it would last. @returns s until it is there, or `end` */
export function blocked(walls: readonly Obstacle[], at: THREE.Vector3, v: THREE.Vector3, air: number, size: number, end: number) {
  const PARTS = 5;
  BLOCKED.by = undefined;
  // Seen from above its way is straight: one box holds all of it, and hardly ever anything else
  const out = walls.length ? (1 - Math.exp(-air * end)) / air : 0, x = at.x + v.x * out, z = at.z + v.z * out;
  let some = 0;
  for (let w = 0; w < walls.length; w++) {
    const { position: p, reach } = walls[w], far = reach + size + 1e-6;
    if (Math.min(at.x, x) <= p.x + far && Math.max(at.x, x) >= p.x - far && Math.min(at.z, z) <= p.z + far && Math.max(at.z, z) >= p.z - far) INWAY[some++] = walls[w];
  }
  if (!some) return end;
  _a.copy(at);
  for (let k = 0; k < PARTS; k++) {
    flownTo(at, v, air, (end * (k + 1)) / PARTS, _b);
    let first = 1;
    for (let w = 0; w < some; w++) {
      const s = through(INWAY[w], _a, _b, size, _n);
      if (s < first) { first = s; BLOCKED.by = INWAY[w]; BLOCKED.normal.copy(_n); }
    }
    if (BLOCKED.by) return (end * (k + first)) / PARTS;
    _a.copy(_b);
  }
  return end;
}
