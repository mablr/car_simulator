import * as THREE from 'three';
import type { Ground } from '../physics/ground';
import type { ObstacleSet } from '../physics/obstacles';
import type { Vehicle } from '../physics/vehicle';
import { CLIMATE } from './climate';
import { Contact, type CarShape } from './carShape';
import { BALE, Pieces } from './debris';
import { rebound } from './flight';
import { sheet } from './fracture';
import { Rigid } from './rigid';
import { chainOnBeforeCompile } from './shaders';
import { drawn, paintStraw } from './texture';
import { expose } from './weathered';

const about = (spread: number) => (Math.random() - 0.5) * spread;
const STRAW = [0xcfb05f, 0xe0c67a, 0xb08c40, 0xd8ba68, 0xeedb9a].map((c) => new THREE.Color(c));
/** The bale's own texture is straw-coloured already */
const WAD = [1.05, 0.95, 0.82].map((c) => new THREE.Color(c, c * 1.02, c * 1.12));

/** A few stalks that lie side by side, more or less: thin blades, each with a slight bend, 1 long together */
function tuft() {
  const at: number[] = [], normal: number[] = [];
  for (const [yaw, tilt, long, along, off] of [[0.05, 0.03, 0.75, 0.1, 0], [0.32, 0.16, 0.6, -0.22, 0.09], [-0.24, -0.1, 0.55, 0.2, -0.13], [0.85, 0.25, 0.35, -0.3, -0.06]]) {
    const [cx, sx] = [Math.cos(yaw), Math.sin(yaw)];
    const point = (t: number, side: number) => {
      const l = (t - 0.5) * long + along;
      at.push(l * cx, (t - 0.5) * tilt - 0.1 * long * (2 * t - 1) ** 2, l * sx + off);
      // The thin way across, which the shader widens
      normal.push(-sx * side, 0, cx * side);
    };
    for (const t of [0, 0.5]) for (const [s, side] of [[0, -1], [0.5, -1], [0.5, 1], [0, -1], [0.5, 1], [0, 1]]) point(t + s, side);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  return g;
}

/** A slab of the bale: they are pressed one after the other, and come apart that way. Frayed all round. */
function wad() {
  const box = new THREE.BoxGeometry(0.5, 0.13, 0.4, 5, 2, 4).toNonIndexed();
  const at: number[] = [], normal: number[] = [], uv: number[] = [];
  const noise = (n: number) => Math.abs((Math.sin(n * 127.1) * 43758.5) % 1) - 0.5;
  const v = new THREE.Vector3(), w = new THREE.Vector3(), u = new THREE.Vector3();
  const p = box.attributes.position, q = box.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = Math.round(v.x * 10) * 3 + Math.round(v.z * 10) * 7 + Math.round(v.y * 15) * 5;
    // Corners rounded off, every point somewhere else than it should be, and lit as softly as something without a hard edge
    const k = 1 - 0.13 * Math.max(0, (v.x / 0.25) ** 2 + (v.z / 0.2) ** 2 + (v.y / 0.065) ** 2 - 1);
    v.set(v.x * k + 0.06 * noise(n), v.y * k + 0.045 * noise(n + 3), v.z * k + 0.06 * noise(n + 9));
    at.push(v.x, v.y, v.z);
    w.set(v.x * 1.5, v.y * 9 + 0.25, v.z * 2).normalize();
    normal.push(w.x, w.y, w.z);
    uv.push(q.getX(i) * 0.5, q.getY(i) * 0.5);
  }
  // Stalks that stick out all round
  for (let i = 0; i < 84; i++) {
    const a = (i / 84) * Math.PI * 2 + noise(i);
    u.set(Math.cos(a) * 0.21, 0.11 * noise(i + 50), Math.sin(a) * 0.17);
    v.set(Math.cos(a + noise(i + 90) * 2), noise(i + 130) * 1.1, Math.sin(a + noise(i + 90) * 2)).multiplyScalar(0.12 + 0.3 * Math.abs(noise(i + 170)));
    w.set(-v.z, 0.4 * v.y, v.x).normalize().multiplyScalar(0.008);
    const x = noise(i + 210) + 0.5;
    for (const back of [1, -1]) {
      at.push(u.x - w.x * back, u.y - w.y * back, u.z - w.z * back, u.x + w.x * back, u.y + w.y * back, u.z + w.z * back, u.x + v.x, u.y + v.y, u.z + v.z);
      for (let k = 0; k < 3; k++) normal.push(0, 1, 0), uv.push(x, x * 0.7);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

/**
 * What a bale of straw turns into when a car goes through it. Slabs tumble as small rigid bodies. The loose straw is worked
 * out by the graphics card: air stops a stalk within a few metres and lets it sink at a walking pace, which has an exact
 * solution, so nothing but its start and its landing is ever computed here. It stays where it falls, until a car sweeps it up.
 */
export class Straw {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshLambertMaterial>;
  private readonly wads: Pieces;
  private readonly texture?: THREE.Texture;
  private readonly uNow = { value: 0 };
  private readonly from: THREE.InstancedBufferAttribute;
  private readonly way: THREE.InstancedBufferAttribute;
  private readonly look: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute;
  /** Where each lies in the end */
  private readonly rest: Float32Array;
  private next = 0;
  private count = 0;
  private sinceStir = 0;
  private sinceSearch = 0;
  private readonly at = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private low = Infinity;
  private high = -1;
  private readonly rigid: Rigid;
  private solid?: CarShape;
  private readonly meets = new Contact();
  private readonly was = new THREE.Vector3();
  /** When the last of it has come down */
  private down = 0;

  /** The car, which it flies round and slides off. Whoever hands it over keeps it up to date. */
  set shape(shape: CarShape) { this.solid = this.rigid.shape = shape; }

  /** @param most tufts in the air and on the ground at once */
  constructor(private readonly most: number, ground: Ground, private readonly heightAt: (x: number, z: number) => number, obstacles: ObstacleSet, shadows: boolean) {
    const g = tuft();
    const attribute = (name: string, size = 4) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(most * size), size).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name, a);
      return a;
    };
    this.from = attribute('aFrom');
    this.way = attribute('aWay');
    this.look = attribute('aLook');
    this.tint = attribute('aTint', 3);
    this.rest = new Float32Array(most * 3);
    g.instanceCount = 0;
    const material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
    expose(material);
    const u = CLIMATE;
    chainOnBeforeCompile(material, 'straw', (shader) => {
      shader.uniforms.uNow = this.uNow;
      shader.uniforms.uStrawSun = u.uSkySun;
      shader.uniforms.uStrawGlow = u.uSkyGlow;
      shader.uniforms.uStrawSunLight = u.uSunLight;
      shader.vertexShader = /* glsl */ `
// Start and moment of launch; speed and s until it lands; how it slows down, its turn, its length and the height it lands at
attribute vec4 aFrom, aWay, aLook;
attribute vec3 aTint;
uniform float uNow;
varying vec3 vStraw;
varying vec3 vStrawPos;
varying float vStrawAir;
mat3 strawTurn( vec3 a ) {
	vec3 c = cos( a ), s = sin( a );
	return mat3( c.y, 0.0, - s.y, 0.0, 1.0, 0.0, s.y, 0.0, c.y ) * mat3( 1.0, 0.0, 0.0, 0.0, c.x, s.x, 0.0, - s.x, c.x ) * mat3( c.z, s.z, 0.0, - s.z, c.z, 0.0, 0.0, 0.0, 1.0 );
}
${shader.vertexShader}`
        .replace('#include <beginnormal_vertex>', /* glsl */ `
	float strawAge = clamp( uNow - aFrom.w, 0.0, aWay.w );
	float strawSoon = smoothstep( 0.35, 0.0, aWay.w - strawAge );
	float strawAir = 1.0 - strawSoon;
	float strawSeed = fract( aLook.y * 7.31 ) * 6.283;
	// Rapid launch spin transitioning into natural aerodynamic leaf-like flutter as it sinks
	float strawSpun = ( 1.0 - exp( - strawAge * 1.6 ) ) * 14.0;
	float strawFlutter = smoothstep( 0.05, 0.55, strawAge ) * strawAir;
	float strawWobbleX = sin( strawAge * 8.4 + strawSeed ) * 0.52 + cos( strawAge * 14.2 + strawSeed * 1.9 ) * 0.22;
	float strawWobbleZ = cos( strawAge * 7.1 + strawSeed * 2.3 ) * 0.48 + sin( strawAge * 12.6 + strawSeed * 0.7 ) * 0.20;
	mat3 strawPose = strawTurn( vec3(
		( strawSpun * ( 0.6 + fract( aLook.y * 3.7 ) ) + strawSeed ) * strawAir + strawWobbleX * strawFlutter,
		aLook.y * 6.283 + strawSpun * 0.34 + sin( strawAge * 3.9 + strawSeed ) * 0.65 * strawFlutter,
		( strawSpun * 0.7 + strawSeed * 2.0 ) * strawAir + strawWobbleZ * strawFlutter
	) );
	vec3 objectNormal = normalize( mix( strawPose * vec3( 0.0, 1.0, 0.0 ), vec3( 0.0, 1.0, 0.0 ), 0.45 ) );`)
        .replace('#include <begin_vertex>', /* glsl */ `
	// Linear drag, solved: what is left of the throw, and the steady sinking that takes its place
	float strawSide = aLook.x * 2.2;
	float strawOut = strawSide * ( 1.0 - exp( - strawAge / strawSide ) );
	float strawUp = aLook.x * ( 1.0 - exp( - strawAge / aLook.x ) );
	vec3 transformed = aFrom.xyz + vec3( aWay.x * strawOut, aWay.y * strawUp - 9.81 * aLook.x * ( strawAge - strawUp ), aWay.z * strawOut );
	float strawSway = smoothstep( 0.0, 0.7, strawAge ) * strawAir * 0.16;
	transformed.xz += strawSway * vec2(
		sin( strawAge * 5.3 + strawSeed ) + 0.42 * cos( strawAge * 9.7 + strawSeed * 2.4 ),
		cos( strawAge * 4.1 + strawSeed * 2.0 ) + 0.38 * sin( strawAge * 8.9 + strawSeed * 1.1 )
	);
	transformed.y += strawSway * 0.28 * sin( strawAge * 6.4 + strawSeed * 1.5 );
	transformed.y = mix( transformed.y, aLook.w, strawSoon * strawSoon );
	// Never thinner than a dot, or it would twinkle
	float strawThin = max( 0.0035, distance( cameraPosition, transformed ) * 0.0008 );
	transformed += strawPose * ( position * aLook.z + normal * strawThin );
	vStraw = aTint;
	vStrawPos = transformed;
	vStrawAir = strawAir;`);
      shader.fragmentShader = /* glsl */ `uniform vec3 uStrawSun;
uniform vec3 uStrawGlow;
uniform vec3 uStrawSunLight;
varying vec3 vStraw;
varying vec3 vStrawPos;
varying float vStrawAir;
${shader.fragmentShader}`
        .replace('#include <color_fragment>', '#include <color_fragment>\n	diffuseColor.rgb *= vStraw;')
        // Light shines through a stalk: it has no dark side
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n	normal = normalize( vNormal );')
        .replace('#include <lights_fragment_end>', /* glsl */ `
	#include <lights_fragment_end>
	{
		// Warm sunlit honey-gold translucency when dry straw stalks catch low/backlit sun
		vec3 stView = normalize( vStrawPos - cameraPosition );
		float stSunUp = smoothstep( - 0.06, 0.15, uStrawSun.y );
		float stBack = pow( max( dot( stView, uStrawSun ), 0.0 ), 4.0 );
		float stWrap = 0.28 + 0.72 * max( dot( stView, uStrawSun ) * 0.5 + 0.5, 0.0 );
		vec3 stGold = vec3( 1.38, 0.96, 0.34 ) * ( uStrawSunLight * 0.58 + uStrawGlow * 0.26 );
		reflectedLight.directDiffuse += stGold * ( stBack * ( 0.65 + 0.45 * vStrawAir ) + stWrap * 0.18 * vStrawAir ) * stSunUp * diffuseColor.rgb;
	}`);
    });
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.receiveShadow = shadows;
    this.mesh.visible = false;
    this.texture = typeof document === 'undefined' ? undefined : drawn(512, 512, (ctx) => paintStraw(ctx, false));
    const pressed = new THREE.MeshStandardMaterial({ map: this.texture ?? null, roughness: 1 });
    expose(pressed, { soaks: true });
    this.rigid = new Rigid(ground, obstacles);
    // It lies on the slab itself, not on the stalks that stick out of it
    this.wads = new Pieces({ geometry: wad(), hull: sheet(new THREE.BoxGeometry(0.46, 0.12, 0.36)) }, pressed, Math.max(10, Math.round(most / 24)), shadows, BALE, this.rigid);
    this.group.add(this.mesh, this.wads.mesh);
  }

  /** Tufts in the air or on the ground */
  get lying() {
    return this.count;
  }

  clear() {
    this.count = this.next = this.down = 0;
    this.uNow.value = 0;
    this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
    this.wads.clear();
  }

  private launch(at: THREE.Vector3, v: THREE.Vector3, drag: number) {
    const i = this.next;
    this.next = (i + 1) % this.most;
    this.count = Math.max(this.count, i + 1);
    this.fly(i, at, v, drag);
    const c = STRAW[Math.floor(Math.random() * STRAW.length)];
    const shade = 0.75 + 0.45 * Math.random();
    this.tint.setXYZ(i, c.r * shade, c.g * shade, c.b * shade);
  }

  /** Sends one on its way. @param drag s in which the air takes most of its speed */
  private fly(i: number, at: THREE.Vector3, v: THREE.Vector3, drag: number, again = false) {
    const side = drag * 2.2;
    const drop = (t: number) => { const u = drag * (1 - Math.exp(-t / drag)); return at.y + v.y * u - 9.81 * drag * (t - u); };
    // Where it comes down depends on how high the ground is there: twice around is near enough
    let floor = this.heightAt(at.x, at.z);
    let [t, x, z] = [0, at.x, at.z];
    for (let round = 0; round < 2; round++) {
      let [soon, late] = [0, 1];
      while (drop(late) > floor && late < 14) late *= 1.6;
      for (let k = 0; k < 12; k++) { t = (soon + late) / 2; if (drop(t) > floor) soon = t; else late = t; }
      const out = side * (1 - Math.exp(-t / side));
      x = at.x + v.x * out;
      z = at.z + v.z * out;
      floor = this.heightAt(x, z);
    }
    const y = floor + 0.008 + 0.03 * Math.random();
    this.from.setXYZW(i, at.x, at.y, at.z, this.uNow.value);
    this.way.setXYZW(i, v.x, v.y, v.z, Math.max(t, 0.05));
    // Going on from where it has bumped into something, it stays the way it is
    this.look.setXYZW(i, drag, again ? this.look.getY(i) : Math.random(), again ? this.look.getZ(i) : 0.1 + 0.2 * Math.random(), y);
    this.down = Math.max(this.down, this.uNow.value + t);
    this.rest[i * 3] = x;
    this.rest[i * 3 + 1] = y;
    this.rest[i * 3 + 2] = z;
    this.low = Math.min(this.low, i);
    this.high = Math.max(this.high, i);
  }

  /** A bale is hit. @param size below 0.5 it only loses some straw, above it is gone */
  burst(middle: THREE.Vector3, v: THREE.Vector3, size: number) {
    const whole = size >= 0.5;
    const n = Math.round(this.most * (whole ? 0.16 + 0.12 * size : 0.05 * size));
    const speed = Math.hypot(v.x, v.z);
    for (let i = 0; i < n; i++) {
      this.at.set(middle.x + about(1.2), middle.y + about(0.7), middle.z + about(1.2));
      this.at.y = Math.max(this.at.y, this.heightAt(this.at.x, this.at.z) + 0.05);
      // Most goes with the car, some every way, a little of it high up
      const hard = 0.2 + 0.8 * Math.random();
      this.v.set(v.x * hard + about(3 + speed * 0.5), 1 + Math.random() * (1.5 + speed * 0.32), v.z * hard + about(3 + speed * 0.5));
      this.solid?.free(this.at, 0.02);
      this.launch(this.at, this.v, 0.12 + 0.42 * Math.random() ** 1.7);
    }
    if (!whole) return;
    const slabs = Math.max(3, Math.round(this.wads.bits.length * 0.16));
    for (let i = 0; i < slabs; i++) {
      this.at.set(middle.x + about(0.9), middle.y + 0.1 + about(0.4), middle.z + about(0.9));
      const hard = 0.35 + 0.6 * Math.random();
      this.v.set(v.x * hard + about(4), 1 + Math.random() * (1.5 + speed * 0.1), v.z * hard + about(4));
      this.wads.launch(this.at, this.v, 9, 0.35 + 0.75 * Math.random(), WAD[i % WAD.length]);
    }
  }

  update(dt: number, car: Vehicle) {
    if (!this.count || dt <= 0) return;
    this.uNow.value += dt;
    this.sinceStir += dt;
    if (this.sinceStir > 0.07 && car.speed > 6) this.stir(car);
    if (this.solid && this.uNow.value < this.down) this.bump(this.solid, dt);
    if (this.wads.count) {
      this.wads.update(dt, this.sinceSearch-- <= 0);
      if (this.sinceSearch < 0) this.sinceSearch = 6;
    }
    this.mesh.visible = true;
    this.mesh.geometry.instanceCount = this.count;
    if (this.high < 0) return;
    const span = this.high - this.low + 1;
    const lo = this.low;
    this.from.clearUpdateRanges();
    this.from.addUpdateRange(lo * 4, span * 4);
    this.from.needsUpdate = true;
    this.way.clearUpdateRanges();
    this.way.addUpdateRange(lo * 4, span * 4);
    this.way.needsUpdate = true;
    this.look.clearUpdateRanges();
    this.look.addUpdateRange(lo * 4, span * 4);
    this.look.needsUpdate = true;
    this.tint.clearUpdateRanges();
    this.tint.addUpdateRange(lo * 3, span * 3);
    this.tint.needsUpdate = true;
    this.low = Infinity;
    this.high = -1;
  }

  /** Where a tuft is `t` s after it set off, for as long as it flies: what the shader works out as well */
  private place(i: number, t: number, out: THREE.Vector3) {
    const { from, way, look } = this, drag = look.getX(i), side = drag * 2.2;
    const u = drag * (1 - Math.exp(-t / drag)), s = side * (1 - Math.exp(-t / side));
    return out.set(from.getX(i) + way.getX(i) * s, from.getY(i) + way.getY(i) * u - 9.81 * drag * (t - u), from.getZ(i) + way.getZ(i) * s);
  }

  /** Whatever flies into the car slides along it and goes on from there */
  private bump(shape: CarShape, dt: number) {
    const { from, way, look, at, was, v, meets } = this, now = this.uNow.value, { position: c } = shape.car;
    const reach = (shape.reach + 0.3 + shape.car.speed * dt) ** 2;
    for (let i = 0; i < this.count; i++) {
      const age = now - from.getW(i);
      if (age < 0 || age > way.getW(i)) continue;
      const drag = look.getX(i), side = drag * 2.2, vx = way.getX(i), vy = way.getY(i), vz = way.getZ(i);
      if (this.place(i, age, at).distanceToSquared(c) > reach) continue;
      const hits = age > 0 && shape.hit(this.place(i, Math.max(0, age - dt), was), at, -dt, 0, meets, 0.015);
      if (!hits && shape.near(at, meets) >= 0) continue;
      const slow = Math.exp(-age / side), left = Math.exp(-age / drag);
      v.set(vx * slow, vy * left - 9.81 * drag * (1 - left), vz * slow);
      rebound(v, meets, 0.05, 0.9);
      if (hits) at.copy(meets.point);
      let deep = 1;
      for (let k = 0; k < 4 && deep > 0; k++) deep = shape.free(at, 0.01);
      // Shut in somewhere in the car, it is not seen again
      if (deep > 0) at.y -= 100;
      this.fly(i, at, v, drag, true);
    }
  }

  /** The car drags air along behind it, swirling lying straw into fluttering slipstream eddies */
  private stir(car: Vehicle) {
    this.sinceStir = 0;
    const { rest, from, way, ahead, right } = this;
    const now = this.uNow.value;
    const { x, z } = car.position;
    const floor = car.position.y - car.spec.cgHeight;
    ahead.set(0, 0, 1).applyQuaternion(car.orientation);
    right.set(1, 0, 0).applyQuaternion(car.orientation);
    const speed = car.speed;
    let left = Math.min(18, Math.max(8, Math.round(this.most / 90)));
    for (let i = 0; i < this.count && left; i++) {
      const k = i * 3;
      const dx = rest[k] - x;
      const dz = rest[k + 2] - z;
      if (dx * dx + dz * dz > 16) continue;
      // Slipstream wake footprint: beside the fenders and trailing behind the rear diffuser
      const along = dx * ahead.x + dz * ahead.z;
      const across = dx * right.x + dz * right.z;
      if (along > 2.3 || along < -4.2 || Math.abs(across) > 2.5) continue;
      if (Math.abs(rest[k + 1] - floor) > 0.6 || now - from.getW(i) < way.getW(i) || Math.random() < 0.45) continue;
      left--;
      this.at.set(rest[k], rest[k + 1] + 0.04, rest[k + 2]);
      // Wake vortex pulls outer stalks inward and lifts them in turbulent spirals behind the tail
      const inward = -Math.sign(across || 1) * (0.6 + 0.10 * Math.min(speed, 28));
      const wakeCarry = 0.24 + 0.34 * Math.random();
      this.v.copy(car.velocity).multiplyScalar(wakeCarry);
      this.v.addScaledVector(right, inward + about(3.2));
      this.v.addScaledVector(ahead, about(2.2));
      this.v.y = 1.05 + Math.random() * (1.2 + speed * 0.14);
      this.fly(i, this.at, this.v, 0.14 + 0.28 * Math.random());
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture?.dispose();
  }
}
