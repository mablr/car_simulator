import * as THREE from 'three';
import { HASH_GLSL } from '../random';
import { chainOnBeforeCompile } from './shaders';

/** What flies: a stone, a sod of turf, a lump of wet mud */
export const STONE = 0;
export const SOD = 1;
export const LUMP = 2;

/** Hops after the first landing, and how much of the speed along the ground each of them leaves */
const HOPS = 3;
const KEEPS = 0.62;
/** Drawn in runs of this many, so that those left lying behind the car are not even looked at */
const RUN = 512;
const FLOATS = 16;
/** Middle of a stone above the ground it lies on, as a share of its size */
const SITS = 0.42;

/**
 * Where a thing thrown at some moment is by now. Air slows it in proportion to its speed, which has an exact solution up
 * to the first landing; when that is was worked out at launch. Then it hops, rolls out and lies.
 */
const FLIGHT = /* glsl */ `
// Start and moment of launch. Speed, and how fast the air takes it, 1/s. s until it lands, how the ground slopes there along x and z,
// and how much of a fall each hop gives back. Size, a whole number that sets it apart (the last two bits: what it is), s until it is gone, colour
attribute vec4 aFrom, aGo, aLand, aLook;
uniform float uNow;
vec3 thrown( float age, out vec3 v, out float spun ) {
	float k = aGo.w, t = min( age, aLand.x ), left = exp( - k * t );
	vec3 sinks = vec3( 0.0, - 9.81 / k, 0.0 );
	vec3 at = aFrom.xyz + sinks * t + ( aGo.xyz - sinks ) * ( 1.0 - left ) / k;
	v = sinks + ( aGo.xyz - sinks ) * left;
	spun = t;
	if ( age <= aLand.x ) return at;
	vec3 n = normalize( vec3( - aLand.y, 1.0, - aLand.z ) );
	float s = age - aLand.x, up = max( - dot( v, n ), 0.0 );
	vec3 along = v - n * dot( v, n );
	for ( int i = 0; i < ${HOPS}; i ++ ) {
		up *= aLand.w;
		along *= ${KEEPS.toFixed(2)};
		float q = min( s, up * ${(2 / 9.81).toFixed(5)} );
		at += along * q + n * ( up * q - 4.905 * q * q );
		v = along + n * ( up - 9.81 * q );
		spun += q;
		s -= q;
		if ( s <= 0.0 ) return at;
	}
	float slid = ( 1.0 - exp( - 7.0 * s ) ) / 7.0;
	v = along * exp( - 7.0 * s );
	spun += slid;
	return at + along * slid;
}
`;

/** Twenty faces between twelve corners, which the shader pushes in and out */
function pebble() {
  const t = (1 + Math.sqrt(5)) / 2, r = 1 / Math.hypot(1, t);
  const at = [-1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, 0, 0, -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, t, 0, -1, t, 0, 1, -t, 0, -1, -t, 0, 1].map((v) => v * r);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(at, 3));
  g.setIndex([0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1]);
  return g;
}

function stoneMaterial(uNow: { value: number }) {
  const material = new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true });
  return chainOnBeforeCompile(material, 'ballistic-stone', (shader) => {
    shader.uniforms.uNow = uNow;
    shader.vertexShader = `${HASH_GLSL}${FLIGHT}varying vec4 vStone;\n${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
	vec3 transformed = aFrom.xyz;
	float stoneAge = uNow - aFrom.w;
	int stoneId = int( aLook.y ), stoneKind = stoneId & 3;
	stoneId >>= 2;
	if ( stoneAge >= 0.0 && stoneAge < aLook.z ) {
		vec3 stoneV;
		float stoneSpun;
		transformed = thrown( stoneAge, stoneV, stoneSpun );
		float stoneFar = distance( cameraPosition, transformed ), stoneSize = aLook.x;
		// In the air never smaller than a dot; lying about, what is smaller than one is left out
		if ( stoneAge < aLand.x ) stoneSize = max( stoneSize, stoneFar * 0.0006 );
		else if ( stoneSize < stoneFar * 0.0007 ) stoneSize = 0.0;
		// In the end the ground takes it back
		stoneSize *= smoothstep( 0.0, 1.5, aLook.z - stoneAge );
		// No two alike: each corner further in or out, and flatter or longer as a whole
		vec3 stoneShape = vec3( 0.8 + 0.5 * luck( ivec2( stoneId, 101 ) ), 0.5 + 0.45 * luck( ivec2( stoneId, 102 ) ), 0.75 + 0.4 * luck( ivec2( stoneId, 103 ) ) );
		if ( stoneKind == ${SOD} ) stoneShape *= vec3( 1.15, 0.7, 1.1 );
		vec3 stoneAt = position * stoneShape * ( ( stoneKind == ${STONE} ? 0.8 : 0.62 ) + ( stoneKind == ${STONE} ? 0.4 : 0.76 ) * luck( ivec2( stoneId, gl_VertexID ) ) );
		vec3 stoneAxis = normalize( vec3( luck( ivec2( stoneId, 104 ) ), luck( ivec2( stoneId, 105 ) ), luck( ivec2( stoneId, 106 ) ) ) - 0.4999 );
		float stoneTurn = 6.283 * luck( ivec2( stoneId, 107 ) ) + stoneSpun * ( 6.0 + 26.0 * luck( ivec2( stoneId, 108 ) ) ) * ( stoneKind == ${STONE} ? 1.0 : 0.55 );
		float stoneC = cos( stoneTurn );
		stoneAt = stoneAt * stoneC + cross( stoneAxis, stoneAt ) * sin( stoneTurn ) + stoneAxis * dot( stoneAxis, stoneAt ) * ( 1.0 - stoneC );
		transformed += stoneAt * stoneSize;
	}
	vStone = vec4( floor( aLook.w / 65536.0 ), mod( floor( aLook.w / 256.0 ), 256.0 ), mod( aLook.w, 256.0 ), 0.0 ) / 255.0;
	// Packed by its square root, for the dark ones
	vStone.rgb *= vStone.rgb;
	vStone.w = stoneKind == ${LUMP} ? 1.0 : 0.0;`);
    shader.fragmentShader = `varying vec4 vStone;\n${shader.fragmentShader}`
      .replace('#include <color_fragment>', '#include <color_fragment>\n	diffuseColor.rgb *= vStone.rgb;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n	roughnessFactor = mix( roughnessFactor, 0.34, vStone.w );');
  });
}

/** Glowing drops of metal: a streak as long as the shutter sees it, white-hot at first and red in the end */
function sparkMaterial(uNow: { value: number }) {
  const material = new THREE.MeshBasicMaterial();
  return chainOnBeforeCompile(material, 'ballistic-spark', (shader) => {
    shader.uniforms.uNow = uNow;
    shader.vertexShader = `${FLIGHT}varying float vHeat;\n${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
	vec3 transformed = aFrom.xyz;
	float sparkAge = uNow - aFrom.w;
	vHeat = 1.0 - clamp( sparkAge / aLook.z, 0.0, 1.0 );
	if ( sparkAge >= 0.0 && sparkAge < aLook.z ) {
		vec3 sparkV;
		float sparkSpun;
		transformed = thrown( sparkAge, sparkV, sparkSpun );
		float sparkFast = length( sparkV ), sparkFar = distance( cameraPosition, transformed );
		vec3 sparkWay = sparkFast > 0.01 ? sparkV / sparkFast : vec3( 0.0, 1.0, 0.0 );
		vec3 sparkSide = normalize( cross( sparkWay, transformed - cameraPosition ) + 1e-5 );
		float sparkWide = max( aLook.x * ( 0.3 + 0.7 * vHeat ), sparkFar * 0.0006 );
		transformed += ( sparkSide * position.x + cross( sparkSide, sparkWay ) * position.y ) * sparkWide + sparkWay * position.z * ( sparkWide + 0.009 * sparkFast * vHeat );
	}`);
    shader.fragmentShader = `varying float vHeat;\n${shader.fragmentShader}`.replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
	diffuseColor.rgb = mix( vec3( 2.2, 0.28, 0.03 ), vec3( 15.0, 7.2, 2.1 ), vHeat * vHeat );`);
  });
}

interface Run {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry>;
  buffer: THREE.InstancedInterleavedBuffer;
  /** Around everything in it, and around what was thrown since it was last begun: the rest is about to be replaced */
  all: THREE.Box3;
  fresh: THREE.Box3;
  /** When the last of it will be gone */
  until: number;
}

/**
 * Small things thrown up by the car: thousands of them, each written down once as it leaves and never touched again.
 * The graphics card works out where each one is. A thing in the air is never replaced: what does not fit is not thrown.
 */
export class Ballistic {
  readonly group = new THREE.Group();
  readonly max: number;
  private readonly runs: Run[] = [];
  /** When each lands */
  private readonly landing: Float32Array;
  private readonly uNow = { value: 0 };
  private next = 0;
  private first = 0;
  private fresh = 0;
  private until = 0;
  private serial = 0;
  private readonly spot = new THREE.Vector3();

  constructor(max: number, private readonly heightAt: (x: number, z: number) => number, what: 'stones' | 'sparks', shadows = false) {
    const run = Math.min(RUN, max);
    this.max = Math.ceil(max / run) * run;
    this.landing = new Float32Array(this.max).fill(-1);
    const shape = what === 'stones' ? pebble() : new THREE.BoxGeometry(2, 2, 2);
    const material = what === 'stones' ? stoneMaterial(this.uNow) : sparkMaterial(this.uNow);
    for (let from = 0; from < this.max; from += run) {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.index = shape.index;
      for (const [name, a] of Object.entries(shape.attributes)) geometry.setAttribute(name, a);
      const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(run * FLOATS), FLOATS);
      buffer.setUsage(THREE.DynamicDrawUsage);
      ['aFrom', 'aGo', 'aLand', 'aLook'].forEach((name, i) => geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, 4, i * 4)));
      geometry.instanceCount = 0;
      geometry.boundingSphere = new THREE.Sphere();
      const mesh = new THREE.Mesh(geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.receiveShadow = shadows;
      mesh.visible = false;
      this.group.add(mesh);
      this.runs.push({ mesh, buffer, all: new THREE.Box3(), fresh: new THREE.Box3(), until: 0 });
    }
    this.group.matrixAutoUpdate = false;
  }

  /** How many have not come down yet */
  get airborne() {
    let n = 0;
    for (let i = 0; i < this.max; i++) if (this.landing[i] > this.uNow.value) n++;
    return n;
  }

  /** Whether there is anything to see */
  get lively() { return this.uNow.value < this.until; }

  clear() {
    this.landing.fill(-1);
    this.next = this.first = this.fresh = 0;
    this.uNow.value = this.until = 0;
    for (const r of this.runs) {
      r.mesh.visible = false;
      r.mesh.geometry.instanceCount = 0;
      r.buffer.clearUpdateRanges();
      r.all.makeEmpty();
      r.fresh.makeEmpty();
      r.until = 0;
    }
  }

  /**
   * @param air how fast the air slows it, 1/s
   * @param bounce share of its fall it hops back up with
   * @param lies s until it is gone; at least until shortly after it has landed if `stays`
   * @returns whether there was room for it
   */
  launch(at: THREE.Vector3, v: THREE.Vector3, size: number, air: number, bounce: number, lies: number, r = 1, g = 1, b = 1, kind = STONE, stays = true) {
    const now = this.uNow.value, i = this.next;
    if (this.landing[i] > now || !Number.isFinite(at.x + at.y + at.z + v.x + v.y + v.z)) return false;
    const { heightAt } = this;
    const lift = size * SITS, fall = -9.81 / air;
    let floor = heightAt(at.x, at.z) + lift;
    const y = Math.max(at.y, floor);
    // Where it comes down depends on how high the ground is there: three times around is near enough
    let t = 0, x = at.x, z = at.z;
    for (let round = 0; round < 3; round++) {
      t = (v.y + Math.sqrt(Math.max(v.y * v.y + 19.62 * (y - floor), 0))) / 9.81;
      for (let k = 0; k < 4; k++) {
        const left = Math.exp(-air * t), speed = fall + (v.y - fall) * left;
        if (speed > -0.05) break;
        t = Math.max(0, t - (y + fall * t + ((v.y - fall) * (1 - left)) / air - floor) / speed);
      }
      const out = (1 - Math.exp(-air * t)) / air;
      x = at.x + v.x * out;
      z = at.z + v.z * out;
      const there = heightAt(x, z) + lift;
      if (Math.abs(there - floor) < 0.004) break;
      floor = there;
    }
    const ground = floor - lift;
    const slopeX = THREE.MathUtils.clamp((heightAt(x + 0.2, z) - ground) * 5, -1.5, 1.5);
    const slopeZ = THREE.MathUtils.clamp((heightAt(x, z + 0.2) - ground) * 5, -1.5, 1.5);
    const size1 = this.runs[0].buffer.count, n = Math.floor(i / size1), run = this.runs[n], k = i - n * size1;
    const life = stays ? Math.max(lies, t + 0.8) : lies;
    const d = run.buffer.array as Float32Array;
    const o = k * FLOATS;
    d[o] = at.x; d[o + 1] = y; d[o + 2] = at.z; d[o + 3] = now;
    d[o + 4] = v.x; d[o + 5] = v.y; d[o + 6] = v.z; d[o + 7] = air;
    d[o + 8] = t; d[o + 9] = slopeX; d[o + 10] = slopeZ; d[o + 11] = bounce;
    const pack = (c: number) => Math.round(Math.sqrt(Math.min(1, Math.max(0, c))) * 255);
    // The number goes round long before a float runs out of whole numbers
    this.serial = (this.serial + 1) % 1048576;
    d[o + 12] = size; d[o + 13] = this.serial * 4 + kind; d[o + 14] = life; d[o + 15] = pack(r) * 65536 + pack(g) * 256 + pack(b);
    this.landing[i] = now + Math.min(t, life);
    run.until = Math.max(run.until, now + life);
    this.until = Math.max(this.until, run.until);
    const { fresh, all } = run;
    if (k === 0) fresh.makeEmpty();
    const top = y + (v.y > 0 ? (v.y * v.y) / 19.62 : 0);
    fresh.expandByPoint(this.spot.set(at.x, top, at.z));
    // It hops on for a while from where it lands
    const more = 0.3 + 0.25 * Math.hypot(v.x, v.z);
    fresh.expandByPoint(this.spot.set(x + Math.sign(v.x) * more, ground - 0.2, z + Math.sign(v.z) * more));
    if (k === size1 - 1) all.copy(fresh);
    else all.union(fresh);
    all.getBoundingSphere(run.mesh.geometry.boundingSphere!);
    run.mesh.geometry.instanceCount = Math.max(run.mesh.geometry.instanceCount, k + 1);
    run.mesh.visible = true;
    this.next = (i + 1) % this.max;
    this.fresh++;
    return true;
  }

  update(dt: number) {
    if (this.fresh) {
      const each = this.runs[0].buffer.count;
      for (let left = Math.min(this.fresh, this.max), i = this.first; left > 0;) {
        const n = Math.floor(i / each), k = i - n * each, many = Math.min(left, each - k);
        const { buffer } = this.runs[n];
        buffer.addUpdateRange(k * FLOATS, many * FLOATS);
        buffer.needsUpdate = true;
        left -= many;
        i = (i + many) % this.max;
      }
      this.first = this.next;
      this.fresh = 0;
    }
    if (!this.until) return;
    this.uNow.value += dt;
    // With nothing left the clock starts again, before it grows too coarse for a float
    if (!this.lively) { this.clear(); return; }
    for (const r of this.runs) if (r.mesh.visible && r.until <= this.uNow.value) r.mesh.visible = false;
  }

  dispose() {
    for (const r of this.runs) r.mesh.geometry.dispose();
    (this.runs[0].mesh.material as THREE.Material).dispose();
  }
}
