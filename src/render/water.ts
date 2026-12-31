import * as THREE from 'three';
import { HASH_GLSL } from '../random';
import type { WaterBody } from '../world/kit';
import { CLIMATE, SKY_PARS, SKY_UNIFORMS } from './climate';
import { Pass } from './pass';
import { PLANAR_UNIFORMS } from './planarReflection';
import { STREET, STREET_UNIFORMS } from './reflections';
import { riverFlow } from './riverFlow';
import { chainOnBeforeCompile } from './shaders';
import { PATCH, Patches, Wetness } from './waterMesh';
import { CHOP, COUNTS, SHORE, TILES, TURNED, Waves, WIND } from './waves';
import { expose } from './weathered';

const FULL = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }';
/** Side of the square around the car in which it makes waves of its own, m */
const WAKE = 44;
/** Water is worked out this many times a second */
const RATE = 1 / 31;
/** Boats whose wakes are drawn at once */
export const SAILS = 4;
const f = (v: number, digits = 5) => v.toFixed(digits);
const vec = (v: readonly number[]) => `vec${v.length}( ${v.map((c) => f(c)).join(', ')} )`;

/** What water does to light, for each metre it goes through, and what it looks like where it is deep */
const LOOK = {
  sea: { drinks: [0.6, 0.15, 0.125], deep: [0.0035, 0.031, 0.043], crest: [0.05, 0.42, 0.36] },
  // Brown and green with what it carries
  river: { drinks: [1.5, 1.1, 1.3], deep: [0.0165, 0.0285, 0.0205], crest: [0.1, 0.16, 0.09] },
};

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
  map.anisotropy = 2;
  map.needsUpdate = true;
  return map;
}

/**
 * Two stacks of pictures that hold the waves, one layer for each square: where each piece of water has moved and how
 * much foam lies on it; and how steep it is, with the squares of that, whose means in the smaller pictures tell how
 * rough water is that is too far off to show single waves.
 */
function stack(size: number) {
  const target = new THREE.WebGLArrayRenderTarget(size, size, 3, { count: 2, type: THREE.HalfFloatType, depthBuffer: false });
  // Without a place of its own the second would be a flat picture
  target.textures[1] = new THREE.DataArrayTexture(null, size, size, 3);
  for (const map of target.textures) {
    (map as { isRenderTargetTexture: boolean }).isRenderTargetTexture = true;
    map.renderTarget = target;
    map.type = THREE.HalfFloatType;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.anisotropy = 2;
  }
  return target;
}

/** The sea, a lake or a river: one sheet, wherever there is water in the picture */
export class Water {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  /** Boats under way: where, and how fast along x and z, m/s. Whoever sails them adds to it. */
  readonly sails: THREE.Vector4[] = [];
  private readonly near = Array.from({ length: SAILS }, () => new THREE.Vector4(0, 0, 0, 0));
  /** The part of the picture water may lie in, as x0 y0 x1 y1 from -1 to 1 */
  readonly span: THREE.Vector4;
  /** Whether any of it can be in the picture */
  inView = true;
  private readonly waves: Waves;
  private readonly patches: Patches;
  private field: [THREE.WebGLArrayRenderTarget, THREE.WebGLArrayRenderTarget];
  private readonly fieldPass: Pass;
  private readonly wake: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly wakePass: Pass;
  private readonly bed?: THREE.DataTexture;
  private readonly foam = foamPattern();
  private readonly uniforms;
  private clock = 0;
  private due = 0;
  /** What the pictures of the waves show */
  private rolled = 0;
  /** Seconds until the water around the car lies still again */
  private stir = 0;
  private wakeDue = 0;
  /** Middle of the stirred square, in whole dots of it */
  private readonly at = new THREE.Vector2(NaN, NaN);

  /** @param size dots across the stirred square. @param where which spots are water, and the edges of the map */
  constructor(private readonly renderer: THREE.WebGLRenderer, readonly body: WaterBody, size: number, private readonly fine: boolean, where?: { covers: (x: number, z: number) => boolean; bounds: readonly number[] }) {
    const type = THREE.HalfFloatType;
    this.waves = new Waves(body);
    const dots = fine ? 128 : size > 64 ? 96 : 64;
    this.field = [stack(dots), stack(dots)];
    this.fieldPass = new Pass(new THREE.ShaderMaterial({
      depthTest: false,
      glslVersion: THREE.GLSL3,
      uniforms: {
        uTrain: { value: Array.from({ length: Math.max(...COUNTS) }, () => new THREE.Vector4()) }, uMany: { value: 0 }, uTile: { value: 1 }, uTurn: { value: new THREE.Vector2() },
        uLast: { value: null }, uLayer: { value: 0 }, uPassed: { value: 0 },
      },
      vertexShader: FULL.replace('varying', 'out'),
      fragmentShader: /* glsl */ `
precision highp sampler2DArray;
in vec2 vAt;
layout( location = 0 ) out vec4 moved;
layout( location = 1 ) out vec4 steep;
uniform vec4 uTrain[ ${Math.max(...COUNTS)} ];
uniform int uMany, uLayer;
uniform float uTile, uPassed;
uniform vec2 uTurn;
uniform sampler2DArray uLast;
void main() {
	vec3 at = vec3( 0.0 ), way = vec3( 0.0 );
	vec2 slope = vec2( 0.0 );
	vec2 p = vAt * 6.283185307;
	for ( int i = 0; i < uMany; i ++ ) {
		vec4 t = uTrain[ i ];
		float a = dot( t.xy, p ) - t.w, s = sin( a ) * t.z, c = cos( a ) * t.z;
		vec2 k = mat2( uTurn.x, uTurn.y, - uTurn.y, uTurn.x ) * t.xy * ( 6.283185307 / uTile );
		vec2 d = k / max( length( k ), 1e-5 );
		at += vec3( d.x * c * ${f(CHOP)}, s, d.y * c * ${f(CHOP)} );
		slope += k * c;
		// How water is drawn together along x, along z, and askew
		way += vec3( k.x * d.x, k.y * d.y, k.x * d.y ) * s * ${f(CHOP)};
	}
	float a = 1.0 - way.x, b = 1.0 - way.y;
	float narrow = a * b - way.z * way.z;
	slope = vec2( b * slope.x + way.z * slope.y, way.z * slope.x + a * slope.y ) / max( narrow, 0.4 );
	// Where the surface folds over itself it breaks. What is torn up there floats on, spreads and goes out.
	float o = 1.0 / float( textureSize( uLast, 0 ).x ), z = float( uLayer );
	float foam = textureLod( uLast, vec3( vAt, z ), 0.0 ).a * 0.6
		+ 0.1 * ( textureLod( uLast, vec3( vAt + vec2( o, 0.0 ), z ), 0.0 ).a + textureLod( uLast, vec3( vAt - vec2( o, 0.0 ), z ), 0.0 ).a
		+ textureLod( uLast, vec3( vAt + vec2( 0.0, o ), z ), 0.0 ).a + textureLod( uLast, vec3( vAt - vec2( 0.0, o ), z ), 0.0 ).a );
	foam = max( foam * exp( - uPassed * 0.32 ) - uPassed * 0.012, smoothstep( 0.8, 0.62, narrow ) );
	moved = vec4( at, foam );
	steep = vec4( slope, slope * slope );
}`,
    }));
    const stirred = () => new THREE.WebGLRenderTarget(size, size, { type, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true });
    this.wake = [stirred(), stirred()];
    this.wakePass = new Pass(new THREE.ShaderMaterial({
      depthTest: false,
      uniforms: { uLast: { value: null }, uShift: { value: new THREE.Vector2() }, uPush: { value: [new THREE.Vector4(), new THREE.Vector4()] } },
      vertexShader: FULL,
      // Deep water, a step at a time. Red: height, green: height a step ago, blue: foam
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uLast;
uniform vec2 uShift;
uniform vec4 uPush[ 2 ];
float around( vec2 at, float lod ) {
	float o = 0.5 * exp2( lod ) / ${f(size, 1)};
	return 0.25 * ( textureLod( uLast, at + vec2( o, o ), lod ).r + textureLod( uLast, at + vec2( - o, o ), lod ).r + textureLod( uLast, at + vec2( o, - o ), lod ).r + textureLod( uLast, at - vec2( o, o ), lod ).r );
}
void main() {
	vec2 at = vAt + uShift;
	vec4 c = textureLod( uLast, at, 0.0 );
	/*
	 * Long waves run faster than short ones: the pull back is as strong as the wave number, not its square. That number
	 * is had as a sum of how far the surface stands out from what lies around it, near and ever further off; the four
	 * shares were fitted to it (within a tenth from 0.7 to 25 m). A thing that moves then drags the wedge behind it
	 * that ships do, 39 degrees wide at any speed.
	 */
	float pull = ${f(13.4615 * 44 / 256 * size / WAKE, 4)} * ( c.r - around( at, 0.0 ) ) + ${f(1.8172 * 44 / 256 * size / WAKE, 4)} * ( c.r - around( at, 2.0 ) )
		+ ${f(0.3992 * 44 / 256 * size / WAKE, 4)} * ( c.r - around( at, 3.0 ) ) + ${f(0.5051 * 44 / 256 * size / WAKE, 4)} * ( c.r - around( at, 5.0 ) );
	float next = c.r + ( c.r - c.g ) * 0.996 - ${f(9.81 / 3600, 6)} * pull;
	next *= 0.9985;
	float foam = c.b * 0.986, moved = 0.0;
	for ( int i = 0; i < 2; i ++ ) {
		vec4 p = uPush[ i ];
		float d = dot( vAt - p.xy, vAt - p.xy ) * p.w, hit = exp( - d );
		// What is pushed down here comes up around it
		moved += hit * ( 1.0 - d ) * p.z;
		foam += hit * abs( p.z ) * 1.1;
	}
	foam += max( abs( next - c.r ) - 0.02, 0.0 ) * 0.6;
	// Moved, not flung: with only the new height raised it would go on rising by as much with every step
	next = clamp( next + moved, - 0.75, 0.75 );
	vec2 rim = smoothstep( 0.0, 0.07, vAt ) * smoothstep( 1.0, 0.93, vAt );
	float held = mix( 0.88, 1.0, rim.x * rim.y );
	gl_FragColor = vec4( next * held, ( c.r + moved ) * held, min( foam, 0.95 ) * rim.x * rim.y, 1.0 );
}`,
    }));
    const b = body.bed;
    let wet: Wetness | undefined, river: ReturnType<typeof riverFlow> | undefined;
    if (b) {
      const { heights, columns } = b;
      const rows = heights.length / columns;
      const half = new Uint16Array(heights.length * 4);
      const at = (i: number, j: number) => Math.max(-30, Math.min(30, heights[Math.min(rows - 1, Math.max(0, j)) * columns + Math.min(columns - 1, Math.max(0, i))] - body.level));
      for (let j = 0, k = 0; j < rows; j++) for (let i = 0; i < columns; i++, k += 4) {
        half[k] = THREE.DataUtils.toHalfFloat(at(i, j));
        half[k + 1] = THREE.DataUtils.toHalfFloat((at(i + 1, j) - at(i - 1, j)) / (2 * b.step));
        half[k + 2] = THREE.DataUtils.toHalfFloat((at(i, j + 1) - at(i, j - 1)) / (2 * b.step));
      }
      this.bed = new THREE.DataTexture(half, columns, rows, THREE.RGBAFormat, type);
      this.bed.magFilter = this.bed.minFilter = THREE.LinearFilter;
      this.bed.needsUpdate = true;
      // As high as the last of a wave reaches
      wet = new Wetness(b.x0 - b.step / 2, b.z0 - b.step / 2, b.step, columns, rows, (i, j) => heights[j * columns + i] < body.level + 0.45);
    } else if (where) {
      river = riverFlow(where.covers, where.bounds);
      this.bed = river.map;
      wet = river.wetness;
    }
    this.patches = new Patches(body.level, wet, body.kind === 'sea' ? 1.6 : 0.4);
    this.span = this.patches.span;
    const u = CLIMATE;
    this.uniforms = {
      uMoved: { value: this.field[0].textures[0] }, uSteep: { value: this.field[0].textures[1] }, uWake: { value: this.wake[0].texture }, uWakeAt: { value: new THREE.Vector3(0, 0, 0) }, uSails: { value: this.near },
      uBed: { value: this.bed ?? null }, uFoam: { value: this.foam },
      uBedBox: { value: b ? new THREE.Vector4(b.x0 - b.step / 2, b.z0 - b.step / 2, 1 / (b.step * b.columns), 1 / (b.step * (b.heights.length / b.columns))) : river?.box ?? new THREE.Vector4() },
      uWaterClock: { value: 0 }, uRough: { value: 1 }, uFine: { value: 0.01 }, uLight: { value: new THREE.Vector3(0, 1, 0) },
      uCloudCover: u.uCloudCover, ...SKY_UNIFORMS, ...STREET_UNIFORMS, ...PLANAR_UNIFORMS,
    };
    this.mesh = new THREE.Mesh(this.patches.geometry, this.material(body, !!river));
    this.mesh.position.y = body.level;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    // The sea: before all other see-through things, as smoke and windows are in front of it. A river: after everything
    // solid, so that what quays and houses hide costs nothing.
    this.mesh.renderOrder = body.kind === 'sea' ? -1 : 8;
  }

  private material(body: WaterBody, flows: boolean) {
    const sea = body.kind === 'sea';
    const { fine } = this;
    const look = LOOK[body.kind], tiles = TILES[body.kind];
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: sea });
    const defines = `${sea ? '#define SEA\n' : ''}${body.bed ? '#define BED\n' : ''}${flows ? '#define FLOWS\n' : ''}${fine ? '#define FINE\n' : ''}`;
    const level = f(body.level, 3);
    // Which of the smaller pictures of the last square to look into, when it is drawn so many times smaller; and of the foam
    const inRipples = (times: number) => `waterDot + ${f(Math.log2((times * this.field[0].width) / tiles[2]), 3)}`;
    const inFoam = (times: number) => `waterDot + ${f(Math.log2(times * this.foam.image.width), 3)}`;
    const lie = (i: number) => `mat2( ${f(Math.cos(TURNED[i]))}, ${f(-Math.sin(TURNED[i]))}, ${f(Math.sin(TURNED[i]))}, ${f(Math.cos(TURNED[i]))} )`;
    const shared = /* glsl */ `
uniform highp sampler2DArray uMoved, uSteep;
uniform sampler2D uWake, uFoam;
uniform vec3 uWakeAt;
uniform float uWaterClock, uRough;
#if defined( BED ) || defined( FLOWS )
	uniform sampler2D uBed;
	uniform vec4 uBedBox;
#endif
/** Where in the world, above the level */
varying vec3 vWater;
/** Which piece of water it is, before the waves moved it */
varying vec2 vFlat;
vec3 inTile( vec2 p, int i ) {
	return i == 0 ? vec3( ${lie(0)} * p / ${f(tiles[0], 3)}, 0.0 ) : i == 1 ? vec3( ${lie(1)} * p / ${f(tiles[1], 3)}, 1.0 ) : vec3( ${lie(2)} * p / ${f(tiles[2], 3)}, 2.0 );
}
${SHORE}
/** Share of the waves around the car that stand where the water is so deep: in the shallows there is none to pile up, and on the sand nothing */
float wakeHolds( float depth ) { return smoothstep( 0.0, 0.7, depth ); }
`;
    chainOnBeforeCompile(mat, `water-sheet-${defines.length}-${sea}`, (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = defines + shader.vertexShader
        .replace('#include <common>', `#include <common>\n${shared}\n${PATCH}`)
        .replace('#include <begin_vertex>', /* glsl */ `
vec3 transformed;
{
	float cell;
	vec2 p = patchAt( position.xz, ${level}, cell );
	vFlat = p;
	float depth = waterBed( p ).x;
	float away = length( vec3( p.x, ${level}, p.y ) - cameraPosition );
	// Further off a cell is wider than a wave
	float shown = 1.0 - smoothstep( 110.0, 260.0, away );
	vec3 to = vec3( 0.0 );
	if ( shown > 0.0 ) {
		float size = float( textureSize( uMoved, 0 ).x );
		float calm = smoothstep( 0.0, 2.4, depth ) * shown;
		// Taken from smaller pictures as cells grow: what is between two corners must not jump in and out
		to = ( textureLod( uMoved, inTile( p, 0 ), max( log2( cell * size / ${f(tiles[0], 3)} ), 0.0 ) ).xyz
			+ textureLod( uMoved, inTile( p, 1 ), max( log2( cell * size / ${f(tiles[1], 3)} ), 0.0 ) ).xyz ) * calm;
		to.y += breakers( p, depth ).x * shown;
	}
	#ifdef SEA
		vec3 run = swash( p );
		// Where the water has just left the sand its film clings to the ground
		to.y += ( run.x + run.y * sin( run.z ) ) * smoothstep( 1.2, 0.2, depth );
		to.y = max( to.y, min( - depth, run.x + run.y ) );
	#endif
	vec2 w = ( p - uWakeAt.xy ) / ${f(WAKE, 1)} + 0.5;
	if ( uWakeAt.z > 0.0 && w.x > 0.0 && w.y > 0.0 && w.x < 1.0 && w.y < 1.0 ) to.y += textureLod( uWake, w, 0.0 ).r * uWakeAt.z * wakeHolds( depth );
	vWater = vec3( p.x + to.x, to.y, p.y + to.z );
	transformed = vWater;
}`)
        // The sand is made of coarse triangles and the edge of the water is a smooth curve: let the water win where both are about as high
        .replace('#include <project_vertex>', /* glsl */ `#include <project_vertex>
#ifdef SEA
{
	float lift = smoothstep( 0.9, 0.25, waterBed( vFlat ).x );
	if ( lift > 0.0 ) {
		vec4 above = projectionMatrix * ( mvPosition + viewMatrix * vec4( 0.0, 0.55 * lift, 0.0, 0.0 ) );
		gl_Position.z = above.z / above.w * gl_Position.w;
	}
}
#endif`);
      shader.fragmentShader = `${defines}${shader.fragmentShader}`
        .replace('#include <common>', /* glsl */ `#include <common>
${shared}
${HASH_GLSL}
${SKY_PARS}
${STREET}
uniform vec3 uLight;
uniform float uFine, uCloudCover;
uniform vec4 uSails[ ${SAILS} ];
uniform sampler2D uPlanarMap;
uniform mat4 uPlanarMatrix;
uniform float uPlanarOn;
/** Share of the dot that is foam, how deep the water is here with its waves, and how long ago it left the sand, 1 just now to 0 */
float waterFoam, waterDeep, waterFilm;
/** 1 while the last wave runs back, and leaves wet sand at its edge */
float waterEbbs = 0.0;
vec3 waterFroth;
vec3 waterN;
/** How much the slopes scatter around that, along x and along z */
vec2 waterVary;
/** Width of a dot of the picture on the water, m, as a power of two. Handing both its sides to textureGrad costs several times as much as this. */
float waterDot;

/** What a thing that sails leaves behind it: the waves of a ship as Kelvin found them, two trains within a wedge of 39 degrees. xy: slopes, z: foam */
vec3 sailed( vec2 p, vec4 sail ) {
	float pace = length( sail.zw );
	if ( pace < 0.4 ) return vec3( 0.0 );
	vec2 way = sail.zw / pace, off = p - sail.xy;
	float behind = 3.5 - dot( off, way ), aside = dot( off, vec2( - way.y, way.x ) );
	if ( behind < 0.0 || behind > 150.0 ) return vec3( 0.0 );
	float t = max( abs( aside ) / max( behind, 0.01 ), 1e-3 );
	float churn = smoothstep( 0.9 + behind * 0.012, 0.2, abs( aside ) ) * exp( - behind * 0.035 );
	if ( t > 0.42 ) return vec3( 0.0, 0.0, churn );
	float within = sqrt( max( 1.0 - 8.0 * t * t, 0.0 ) );
	// Waves of the length whose own speed is that of the boat
	float k0 = 9.81 / ( pace * pace );
	vec2 slope = vec2( 0.0 );
	for ( int i = 0; i < 2; i ++ ) {
		float turn = ( 1.0 + ( i == 0 ? - within : within ) ) / ( 4.0 * t );
		float longer = 1.0 + turn * turn, k = k0 * longer;
		// Forward and away from the track: a crest that is further out has been on its way for longer
		vec2 run = vec2( 1.0, - sign( aside ) * turn ) / sqrt( longer );
		float wave = cos( k * dot( run, vec2( behind, aside ) ) + ( i == 0 ? 0.785 : - 0.785 ) );
		slope += ( - way * run.x + vec2( - way.y, way.x ) * run.y ) * wave * min( k * 0.05, 0.22 ) * exp( - k * 0.22 );
	}
	return vec3( slope * smoothstep( 0.37, 0.33, t ) * smoothstep( 0.0, 4.0, behind ) * exp( - behind * 0.016 ) / sqrt( 1.0 + behind * k0 * 0.12 ), churn );
}
/** Where in the picture of the mirror something stands */
vec2 inMirror( vec3 at ) {
	vec4 q = uPlanarMatrix * vec4( at, 1.0 );
	return q.xy / max( q.w, 1e-3 );
}`)
        .replace('#include <normal_fragment_maps>', /* glsl */ `
{
	vec2 p = vFlat;
	vec3 toEye = cameraPosition - vec3( vWater.x, vWater.y + ${level}, vWater.z );
	float away = length( toEye );
	{
		vec2 dx = dFdx( p ), dy = dFdy( p );
		waterDot = 0.25 * log2( max( dot( dx, dx ) * dot( dy, dy ), 1e-12 ) ) + 0.3;
	}
	vec3 ground = waterBed( p );
	waterDeep = ground.x + vWater.y;
	waterFoam = waterFilm = 0.0;
	float calm = smoothstep( 0.0, 2.4, ground.x );

	// Breezes that pass over it: dark patches of ripples, and smooth ones between them. No two places are alike.
	float gust = texture2D( uFoam, p * 0.0041 + uWaterClock * vec2( 0.0011, 0.0007 ) ).g + texture2D( uFoam, p.yx * 0.0149 - uWaterClock * vec2( 0.0009, 0.0021 ) ).g;
	gust = mix( ${sea ? '0.7, 1.2' : '0.18, 1.05'}, smoothstep( 0.6, 1.4, gust ) );

	vec2 slope, spread;
	#ifdef FLOWS
		// The river carries its ripples along. Two sets of them take turns, one fading in while the other is set back.
		vec3 bank = texture2D( uBed, ( p - uBedBox.xy ) * uBedBox.zw ).rgb;
		vec2 run = ( bank.rg - 0.5 ) * 4.0;
		// Along the banks and behind the piers it turns on itself
		float near = 1.0 - smoothstep( 0.05, 0.4, bank.b );
		// Not carried by the flow itself: that differs from place to place, and would pull them to shreds within minutes
		vec2 eddy = vec2( texture2D( uFoam, p * 0.021 - uWaterClock * vec2( 0.0045, 0.0012 ) ).g, texture2D( uFoam, ( p.yx + 31.0 ) * 0.019 - uWaterClock * vec2( - 0.0014, 0.0041 ) ).g ) - 0.5;
		run += vec2( eddy.y, - eddy.x ) * ( 0.4 + 1.3 * near );
		float beat = uWaterClock / 5.0 + 0.4 * gust, one = fract( beat ), two = fract( beat + 0.5 );
		float share = abs( 1.0 - 2.0 * one );
		vec2 p1 = p - run * ( one - 0.5 ) * 5.0, p2 = p - run * ( two - 0.5 ) * 5.0 + 17.3;
		vec4 a = texture( uSteep, inTile( p, 0 ) );
		vec4 b1 = texture( uSteep, inTile( p1, 1 ) ), b2 = texture( uSteep, inTile( p2, 1 ) ), c1 = texture( uSteep, inTile( p1, 2 ) ), c2 = texture( uSteep, inTile( p2, 2 ) );
		// Two halves of different waves are less rough than one whole
		float whole = 1.0 / sqrt( share * share + ( 1.0 - share ) * ( 1.0 - share ) );
		vec4 b = mix( b1, b2, share ), c = mix( c1, c2, share );
		slope = a.xy + ( b.xy + c.xy ) * gust * whole;
		spread = max( a.zw - a.xy * a.xy, 0.0 ) + ( max( mix( b1.zw - b1.xy * b1.xy, b2.zw - b2.xy * b2.xy, share ), 0.0 ) + max( mix( c1.zw - c1.xy * c1.xy, c2.zw - c2.xy * c2.xy, share ), 0.0 ) ) * gust * gust;
	#else
		vec4 a = texture( uSteep, inTile( p, 0 ) ), b = texture( uSteep, inTile( p, 1 ) ), c = texture( uSteep, inTile( p, 2 ) );
		slope = a.xy + b.xy + c.xy * gust;
		spread = max( a.zw - a.xy * a.xy, 0.0 ) + max( b.zw - b.xy * b.xy, 0.0 ) + max( c.zw - c.xy * c.xy, 0.0 ) * gust * gust;
	#endif
	float small = uFine * gust;
	#ifdef FINE
		// Close by, the smallest waves once more as ripples on themselves
		if ( away < 28.0 ) {
			vec2 ripple = mat2( 0.6, 0.8, -0.8, 0.6 ) * p * 4.31 + uWaterClock * vec2( 0.19, 0.11 );
			float much = 0.55 * gust * ( 1.0 - away / 28.0 );
			vec4 d = textureLod( uSteep, inTile( ripple, 2 ), ${inRipples(4.31)} );
			slope += d.xy * mat2( 0.6, 0.8, -0.8, 0.6 ) * much;
			spread += max( d.zw - d.xy * d.xy, 0.0 ) * much * much;
		}
	#endif
	#ifdef SEA
		slope *= 0.2 + 0.8 * calm;
		spread *= 0.2 + 0.8 * calm;
		vec3 run = swash( p );
		float edge = run.x + run.y * sin( run.z );
		waterEbbs = smoothstep( 0.2, - 0.2, cos( run.z ) );
		// The film on the sand has no waves of its own
		waterDeep = ground.x + mix( vWater.y, edge, smoothstep( 0.25, 0.0, ground.x ) );
		if ( waterDeep < 0.0 ) {
			// Sand the water has just run off: a mirror until it has soaked in
			float up = ( - ground.x - run.x ) / run.y;
			if ( up > 1.0 ) discard;
			// The waves shift the edge a little against this reckoning: what they have only just left would count as dry for a whole turn, a dark line
			float since = up <= sin( run.z ) ? 0.0 : mod( run.z - 3.14159 + asin( clamp( up, - 1.0, 1.0 ) ), 6.2832 );
			waterFilm = exp( - since * 0.62 ) * smoothstep( 1.0, 0.9, up );
			// and a thin line of froth where it turned back
			waterFoam = smoothstep( 0.86, 0.93, up ) * smoothstep( 1.0, 0.96, up ) * 0.5 + 0.3 * waterFilm * smoothstep( 1.6, 0.0, since );
			slope *= 0.15;
			small = 0.0009;
		}
		if ( ground.x < 4.2 && away < 500.0 && waterDeep >= 0.0 ) {
			vec3 here = breakers( p, ground.x );
			float ex = breakers( p + vec2( 0.3, 0.0 ), ground.x + 0.3 * ground.y ).x, ez = breakers( p + vec2( 0.0, 0.3 ), ground.x + 0.3 * ground.z ).x;
			slope += clamp( ( vec2( ex, ez ) - here.x ) / 0.3, -0.9, 0.9 );
			waterFoam = here.y * 0.8 + here.z * 0.52;
			// The white seam at the edge of the water, and what it leaves floating
			// Narrower than a dot of the picture it would be a string of dark dashes in the bright mirror on both sides of it
			float seam = smoothstep( 0.5, 2.0, 0.035 / ( length( ground.yz ) + 0.01 ) / exp2( waterDot ) );
			waterFoam += ( smoothstep( 0.035, 0.008, waterDeep ) * 0.9 + smoothstep( 0.3, 0.02, waterDeep ) * 0.4 ) * seam;
		}
		// White caps, where the crests have folded over, thinner where the wind lets up
		float caps = texture( uMoved, inTile( p, 0 ) ).a + 0.6 * texture( uMoved, inTile( p, 1 ) ).a;
		waterFoam += caps * calm * ( 0.45 + 0.4 * gust );
		// In a gale the wind draws foam out into streaks
		if ( uRough > 1.1 ) {
			vec2 q = mat2( ${f(Math.cos(WIND))}, ${f(-Math.sin(WIND))}, ${f(Math.sin(WIND))}, ${f(Math.cos(WIND))} ) * p;
			waterFoam += smoothstep( 0.5, 0.85, texture2D( uFoam, q * vec2( 0.006, 0.071 ) + 0.02 * slope ).g ) * min( ( uRough - 1.1 ) * 0.7, 0.45 );
		}
	#endif
	vec2 w = ( p - uWakeAt.xy ) / ${f(WAKE, 1)} + 0.5;
	if ( uWakeAt.z > 0.0 && w.x > 0.0 && w.y > 0.0 && w.x < 1.0 && w.y < 1.0 ) {
		float o = 1.0 / float( textureSize( uWake, 0 ).x ), holds = uWakeAt.z * wakeHolds( ground.x );
		slope += vec2( textureLod( uWake, w + vec2( o, 0.0 ), 0.0 ).r - textureLod( uWake, w - vec2( o, 0.0 ), 0.0 ).r, textureLod( uWake, w + vec2( 0.0, o ), 0.0 ).r - textureLod( uWake, w - vec2( 0.0, o ), 0.0 ).r ) / ( 2.0 * o * ${f(WAKE, 1)} ) * holds;
		waterFoam += textureLod( uWake, w, 0.0 ).b * uWakeAt.z * smoothstep( 0.0, 0.12, ground.x );
	}
	#ifdef SEA
		for ( int i = 0; i < ${SAILS}; i ++ ) {
			vec3 behind = sailed( p, uSails[ i ] );
			float shown = 1.0 / ( 1.0 + away * 0.006 );
			slope += behind.xy * shown;
			waterFoam += behind.z * 0.55;
		}
	#endif
	if ( uRain > 0.0 ) {
		#ifdef FINE
			if ( away < 45.0 ) slope += rainRings( p * 0.8, uWaterClock ) * uRain * 0.3 * ( 1.0 - away / 45.0 );
		#endif
		// Rings too far off to see make it duller, and drops knock down the smallest ripples
		small += 0.007 * uRain * smoothstep( 5.0, 45.0, away );
	}
	waterVary = spread + small;
	waterN = normalize( vec3( - slope.x, 1.0, - slope.y ) );
	// Foam is lace, not paint
	float froth = 1.0;
	if ( waterFoam > 0.01 ) {
		vec2 drift = slope * 0.12;
		float lace = textureLod( uFoam, p * 0.37 + drift, ${inFoam(0.37)} ).r;
		float broad = textureLod( uFoam, p.yx * 0.061 + uWaterClock * 0.004 + drift * 0.2, ${inFoam(0.061)} ).g;
		float grain = lace * 0.46 + textureLod( uFoam, p.yx * 0.93 - drift, ${inFoam(0.93)} ).r * 0.24 + broad * 0.3;
		// Too far off to see single threads, foam is a paler shade of water
		grain = mix( grain, 0.5, smoothstep( 40.0, 160.0, away ) );
		froth = 0.62 + 0.62 * grain;
		// Even the thickest has holes
		waterFoam = min( waterFoam, 0.67 );
		waterFoam = smoothstep( 0.92 - waterFoam, 1.36 - waterFoam * 0.72, grain + 0.06 ) * min( waterFoam * 1.6, 1.0 );
	}
	// Light that comes back out of the water has gone every way in there; only foam takes it as a slope does
	normal = normalize( ( viewMatrix * vec4( normalize( mix( vec3( 0.0, 1.0, 0.0 ), waterN, 0.25 + 0.75 * waterFoam ) ), 0.0 ) ).xyz );
	waterFroth = vec3( 0.7, 0.75, 0.77 ) * froth;
	diffuseColor.rgb = mix( ${vec(look.deep)}, waterFroth, waterFoam );
}`)
        .replace('#include <opaque_fragment>', /* glsl */ `
{
	vec3 at = vec3( vWater.x, vWater.y + ${level}, vWater.z );
	vec3 toEye = cameraPosition - at;
	float away = length( toEye );
	vec3 v = toEye / max( away, 1e-4 );
	vec2 to = v.xz / max( length( v.xz ), 1e-4 );
	// How much the surface sways towards the eye and across
	float sway = dot( waterVary, to * to ), swayAcross = dot( waterVary, to.yx * to.yx );
	float rough = sqrt( sway );
	float nv = clamp( dot( waterN, v ), 0.0, 1.0 );
	/* Waves turn their steep sides to an eye close to the water, and the more so the rougher it is: a sea never becomes a mirror (after Bruneton, Neyret and Holzschuch 2010) */
	float fresnel = 0.02 + 0.98 * pow( 1.0 - nv, 5.0 * exp( - 2.69 * rough ) ) / ( 1.0 + 22.7 * pow( rough, 1.5 ) );
	vec3 r = reflect( - v, waterN );
	// Slopes that would mirror what lies below the horizon are hidden behind others. Those seen lean the other way.
	r.y = sqrt( r.y * r.y + 0.6 * sway + 1e-5 );
	r = normalize( r );
	vec3 mirrored = vec3( 0.0 );
	float found = 0.0;
	if ( uPlanarOn > 0.5 && cameraPosition.y > ${f(body.level + 0.02, 3)} ) {
		// As if all that is mirrored stood about this far off: then waves near its foot shake it little, and its top much, as they do
		float reach = ${sea ? '12.0 + 0.5 * away' : '9.0 + 0.45 * away'};
		vec3 from = vec3( at.x, max( at.y, ${level} - 0.3 ), at.z );
		vec2 mid = inMirror( from + r * reach );
		// Slopes along the line of sight throw it twice as far up and down; those across hardly move it seen this low
		vec2 tall = inMirror( from + normalize( r + vec3( 0.0, 2.0 * rough, 0.0 ) ) * reach ) - mid;
		vec2 dots = vec2( textureSize( uPlanarMap, 0 ) );
		float blur = max( length( tall * dots ) * 0.62, 2.0 * sqrt( swayAcross ) * v.y * reach / ( away + reach ) * dots.x );
		float lod = clamp( log2( max( blur, 1.0 ) ), 0.0, 5.0 );
		vec2 rim = min( mid, 1.0 - mid );
		found = smoothstep( 0.0, 0.03, min( rim.x, rim.y ) );
		if ( found > 0.0 ) {
			vec2 low = vec2( 0.002 ), high = vec2( 0.998 );
			#ifdef FINE
				mirrored = 0.28 * textureLod( uPlanarMap, clamp( mid - tall * 0.85, low, high ), lod ).rgb
					+ 0.44 * textureLod( uPlanarMap, clamp( mid, low, high ), lod ).rgb
					+ 0.28 * textureLod( uPlanarMap, clamp( mid + tall * 0.85, low, high ), lod ).rgb;
			#else
				mirrored = textureLod( uPlanarMap, clamp( mid, low, high ), lod + 0.7 ).rgb;
			#endif
			mirrored = min( mirrored, vec3( 80.0 ) );
		}
	} else if ( uStreetOn > 0.0 ) {
		vec3 off = vec3( at.x, ${level}, at.z ) - uStreetAt;
		float near = uStreetOn * ( 1.0 - smoothstep( 70.0, 170.0, length( off ) ) );
		if ( near > 0.0 ) {
			float along = dot( off, r );
			vec3 way = off + r * ( - along + sqrt( max( along * along - dot( off, off ) + 32400.0, 0.0 ) ) );
			mirrored = min( fromSheet( textureLod( uStreet, way, 0.6 + 8.0 * rough ).rgb ), vec3( 30.0 ) );
			found = near;
		}
	}
	// The sky with its clouds is the dearest part, and mostly the mirror already holds it
	if ( found < 0.999 ) {
		vec3 sky = skyBare( r );
		// Rough water shows no single clouds, only how much of them there is
		#ifdef FINE
			// Seen from further away they would be a swarm of hard white flakes
			float clear = smoothstep( 0.17, 0.05, rough ) * smoothstep( 45.0, 12.0, away );
		#else
			const float clear = 0.0;
		#endif
		sky = mix( sky, mix( uCloudShade, uCloudLit, 0.6 ), min( uCloudCover, 1.0 ) * 0.4 * ( 1.0 - clear ) * smoothstep( 0.0, 0.3, r.y ) );
		#ifdef FINE
			if ( clear > 0.0 ) {
				vec4 clouds = skyClouds( r );
				sky = mix( sky, clouds.rgb, clouds.a * clear );
			}
		#endif
		mirrored = mix( skyVeiled( sky, r ), mirrored, found );
	}

	// What comes from below. Light reaches this spot with as much as the lamps have just left here.
	vec3 lit = outgoingLight / max( diffuseColor.rgb, vec3( 1e-3 ) ), body = lit * ${vec(look.deep)};
	float cover = 1.0;
	#ifdef SEA
		float under = max( waterDeep, 0.0 );
		// There at the angle water bends it to, and back again
		float path = 1.0 / sqrt( 1.0 - ( 1.0 - v.y * v.y ) * 0.5653 ) + 1.0 / sqrt( 1.0 - ( 1.0 - uLight.y * uLight.y ) * 0.5653 );
		vec3 through = exp( - ${vec(look.drinks)} * under * path );
		if ( waterFilm > 0.0 ) through = vec3( 1.0 - 0.3 * waterFilm );
		const vec3 sand = vec3( 0.27, 0.215, 0.145 );
		float net = 0.0;
		#ifdef FINE
			// Waves are lenses that gather the sun into a net of light on the sand: where they bend rays together it is brighter
			if ( under > 0.02 && under < 3.6 && away < 90.0 ) {
				vec2 seen = vFlat - v.xz / max( v.y, 0.25 ) * 0.6 * under - waterN.xz * under * 0.4;
				float size = ${inRipples(1.7)};
				const float o = 0.09;
				vec2 mid = textureLod( uSteep, inTile( seen * 1.7, 2 ), size ).xy;
				vec2 bx = ( textureLod( uSteep, inTile( seen * 1.7 + vec2( o, 0.0 ), 2 ), size ).xy - mid ) / o, by = ( textureLod( uSteep, inTile( seen * 1.7 + vec2( 0.0, o ), 2 ), size ).xy - mid ) / o;
				float far = min( under, 1.3 ) * 0.8;
				float gathered = ( 1.0 + far * bx.x ) * ( 1.0 + far * by.y ) - far * far * bx.y * by.x;
				net = ( 1.0 / ( abs( gathered ) + 0.3 ) - 0.85 ) * 0.62 * smoothstep( 0.02, 0.25, under ) * smoothstep( 3.6, 1.6, under ) * smoothstep( 90.0, 40.0, away );
			}
		#endif
	#endif
	float direct = 1.0;
	vec3 sun = vec3( 0.0 );
	#if NUM_DIR_LIGHTS > 0
		// Whether the sun reaches this spot, from what the lamp has just done here
		sun = directionalLights[ 0 ].color;
		float would = max( dot( normal, directionalLights[ 0 ].direction ), 0.0 ) * sun.g * diffuseColor.g * 0.3183;
		direct = clamp( reflectedLight.directDiffuse.g / max( would, 1e-5 ), 0.0, 1.0 );
		sun *= direct;
	#endif
	// Light through the thin top of a wave: towards the eye where the sun stands behind it, and a little every way
	float crest = max( vWater.y + 0.04, 0.0 );
	float against = pow( max( dot( - v.xz, normalize( uLight.xz + 1e-4 ) ), 0.0 ), 4.0 ) * ( 1.0 - 0.6 * uLight.y );
	body += sun * ${vec(look.crest)} * ( 0.16 * against * crest * ( 1.0 - 0.6 * waterN.y ) + 0.009 * nv * nv * min( crest, 0.6 ) ) * ${sea ? '1.0' : '0.4'};
	#ifdef SEA
		// The ground itself stands behind this sheet, so only what its colours lose on the way is made good here
		float lets = through.r;
		body = max( body * ( 1.0 - through ) + sand * ( lit * ( through - lets ) + through * net * sun * uLight.y * 0.3183 ), vec3( 0.0 ) );
		cover = 1.0 - ( 1.0 - fresnel ) * lets * ( 1.0 - waterFoam );
	#endif
	body = mix( body, lit * waterFroth, waterFoam );
	// Sparks of the sun: how many of the slopes in this dot are such that they throw it at the eye. Single ones close by, a glittering road far off.
	vec3 h = normalize( uLight + v );
	vec2 lean = - h.xz / max( h.y, 0.05 ) + waterN.xz / waterN.y;
	vec2 wide = 2.0 * waterVary + 0.0006;
	float hit = 1.0 + dot( lean * lean, 1.0 / wide );
	float facets = 1.0 / ( 3.14159 * sqrt( wide.x * wide.y ) * hit * hit * pow( max( h.y, 0.2 ), 4.0 ) );
	float vh = 1.0 - max( dot( v, h ), 0.0 );
	float hide = 1.0 / ( 1.0 + sqrt( 1.0 + 2.0 * rough * rough * ( 1.0 - v.y * v.y ) / max( v.y * v.y, 1e-4 ) ) ) * 2.0;
	vec3 glint = sun * ( 0.02 + 0.98 * vh * vh * vh * vh * vh ) * facets * hide / ( 4.0 * max( v.y, 0.08 ) );
	#ifdef FINE
		// Up close and far off alike the road of light is made of single sparks that come and go
		vec2 sx = dFdx( vFlat ), sy = dFdy( vFlat );
		float cell = exp2( ceil( log2( max( sqrt( min( dot( sx, sx ), dot( sy, sy ) ) ), 0.01 ) ) ) );
		float luckNow = luck( ivec3( floor( vFlat / cell ), int( uWaterClock * 9.0 + 7.0 * luck( ivec2( floor( vFlat / cell ) ) ) ) ) );
		glint *= mix( 1.0, luckNow * luckNow * luckNow * 4.0, 0.7 * smoothstep( 6.0, 60.0, away ) );
	#endif
	glint = min( glint, vec3( 60.0 ) ) * ( 1.0 - waterFoam );
	float shine = fresnel * ( 1.0 - 0.9 * waterFoam );
	#ifdef SEA
		// On dry sand it begins softly; next to sand that is still wet the mirror goes on
		float thin = max( smoothstep( 0.0, 0.03, waterDeep ), waterEbbs );
		if ( waterFilm > 0.0 || waterDeep < 0.0 ) { thin = 0.0; cover = max( max( shine, 0.42 * waterFilm ) * waterFilm, waterFoam ); }
		// Written down as it is, and laid over the ground as much as it hides of it
		outgoingLight = ( ( thin > 0.0 ? body * ( 1.0 - shine ) * max( thin, waterFoam ) : lit * waterFroth * waterFoam ) + mirrored * shine * max( thin, waterFilm ) + glint * max( thin, waterFilm ) );
		cover = mix( cover, max( cover * thin, waterFoam ), waterFilm > 0.0 || waterDeep < 0.0 ? 0.0 : 1.0 );
		if ( cover < 0.004 ) discard;
		outgoingLight /= max( cover, 0.004 );
	#else
		outgoingLight = body * ( 1.0 - shine ) + mirrored * shine + glint;
	#endif
	diffuseColor.a = cover;
}
#include <opaque_fragment>`);
    });
    expose(mat);
    return mat;
  }

  /** Height of the waves at a point, as it is drawn, m above the level */
  heightAt(x: number, z: number) {
    return this.waves.heightAt(x, z);
  }

  /** Lays the surface out for a camera, before anything is drawn. Where none can be seen nothing is. */
  view(camera: THREE.PerspectiveCamera) {
    this.inView = this.mesh.visible = this.patches.select(camera, this.under(camera.position));
    if (this.inView && this.rolled !== this.waves.clock) this.roll();
  }

  /** Whether an eye is below the surface. The waves there are only asked for where they could reach it. */
  private under({ x, y, z }: THREE.Vector3) {
    const above = y - this.body.level;
    return above < 1.6 && above < this.heightAt(x, z);
  }

  /** Something hits or stirs the water. @param push m the surface is moved by, @param wide m */
  push(slot: 0 | 1, x: number, z: number, push: number, wide: number) {
    // A car that starts out in the water
    if (Number.isNaN(this.at.x)) this.settle(x, z);
    const p = (this.wakePass.material.uniforms.uPush.value as THREE.Vector4[])[slot];
    p.set((x - this.at.x) / WAKE + 0.5, (z - this.at.y) / WAKE + 0.5, push, (WAKE / wide) ** 2);
    if (push) this.stir = 12;
  }

  update(dt: number, camera: THREE.Vector3, light: THREE.Vector3, wind: number, car: THREE.Vector3) {
    const { uniforms, waves } = this;
    this.clock += dt;
    uniforms.uLight.value.copy(light);
    waves.blow(wind, dt);
    uniforms.uRough.value = waves.rough;
    // Ripples too small for the pictures, from what the sun's glitter tells of them (Cox and Munk)
    uniforms.uFine.value = this.body.kind === 'sea' ? 0.0022 + 0.0042 * wind : 0.0008 + 0.0012 * wind;
    // Thirty times a second is enough for the eye
    this.due -= dt;
    if (this.due <= 0) {
      this.due = Math.max(this.due + RATE, 0);
      waves.clock = uniforms.uWaterClock.value = this.clock;
      // Boats ride on them all the time; the pictures wait until somebody looks
      if (this.inView) this.roll();
    }
    this.follow(dt, car);
    this.closest(camera);
  }

  /** The few wakes that are drawn are those of the nearest boats */
  private closest(eye: THREE.Vector3) {
    const { sails, near } = this;
    let beyond = -1;
    for (let i = 0; i < near.length && i < sails.length; i++) {
      let best = Infinity, which = -1;
      for (let k = 0; k < sails.length; k++) {
        const d = (sails[k].x - eye.x) ** 2 + (sails[k].y - eye.z) ** 2;
        if (d > beyond && d < best) { best = d; which = k; }
      }
      if (which < 0) return;
      near[i].copy(sails[which]);
      beyond = best;
    }
  }

  /** The pictures of the waves as they stand now. What floats on them rides on these very ones, not on newer ones nobody sees yet. */
  private roll() {
    const { field, fieldPass, waves, uniforms, renderer, body } = this;
    const { clock } = waves, passed = clock - this.rolled;
    this.rolled = clock;
    const u = fieldPass.material.uniforms;
    u.uLast.value = field[0].textures[0];
    u.uPassed.value = Math.min(passed, 0.2);
    for (let layer = 0, i = 0; layer < 3; layer++) {
      let many = 0;
      for (; i < waves.trains.length && waves.trains[i].tile === layer; i++) {
        const t = waves.trains[i];
        (u.uTrain.value as THREE.Vector4[])[many++].set(t.kx, t.kz, t.height, (t.phase + t.speed * clock) % (2 * Math.PI));
      }
      u.uMany.value = many;
      u.uLayer.value = layer;
      u.uTile.value = TILES[body.kind][layer];
      (u.uTurn.value as THREE.Vector2).set(Math.cos(TURNED[layer]), Math.sin(TURNED[layer]));
      // The smaller pictures are made of all layers at once, after the last of them
      for (const map of field[1].textures) map.mipmapsAutoUpdate = layer === 2;
      fieldPass.run(renderer, field[1], layer);
    }
    field.reverse();
    uniforms.uMoved.value = field[0].textures[0];
    uniforms.uSteep.value = field[0].textures[1];
  }

  /** Puts the stirred square around a spot, in whole dots */
  private settle(x: number, z: number) {
    const dot = WAKE / this.wake[0].width;
    this.at.set(Math.round(x / dot) * dot, Math.round(z / dot) * dot);
  }

  private follow(dt: number, car: THREE.Vector3) {
    const { wakePass, wake } = this;
    if (this.stir <= 0 || Number.isNaN(this.at.x)) this.settle(car.x, car.z);
    if (this.stir <= 0) {
      this.uniforms.uWakeAt.value.z = 0;
      return;
    }
    const dot = WAKE / wake[0].width;
    const x = Math.round(car.x / dot) * dot, z = Math.round(car.z / dot) * dot;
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

  /** Before a car plunges into it */
  warm() {
    this.wakePass.warm(this.renderer, this.wake[1]);
  }

  dispose() {
    for (const t of [...this.field, ...this.wake]) t.dispose();
    this.fieldPass.dispose();
    this.wakePass.dispose();
    this.bed?.dispose();
    this.foam.dispose();
    this.patches.dispose();
    this.mesh.material.dispose();
  }
}
