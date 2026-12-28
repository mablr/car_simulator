import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { clamp, smoothstep } from '../physics/util';
import { CAR_SHADE } from './photo';
import { chainOnBeforeCompile } from './shaders';

const SIZE = 128;

let sharedPuffTexture: THREE.DataTexture | undefined;

/** Four puffs side by side: thickness, and the way the surface faces */
function puffs() {
  if (sharedPuffTexture) return sharedPuffTexture;
  const data = new Uint8Array(SIZE * 4 * SIZE * 4);
  const hash = (x: number, y: number, s: number) => Math.abs((Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453) % 1);
  const noise = (x: number, y: number, s: number) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const u = smoothstep(0, 1, x - i);
    const v = smoothstep(0, 1, y - j);
    return (hash(i, j, s) * (1 - u) + hash(i + 1, j, s) * u) * (1 - v) + (hash(i, j + 1, s) * (1 - u) + hash(i + 1, j + 1, s) * u) * v;
  };
  const thick = new Float32Array(SIZE * SIZE);
  const at = (x: number, y: number) => thick[clamp(y, 0, SIZE - 1) * SIZE + clamp(x, 0, SIZE - 1)];
  const invSize = 2 / SIZE;
  for (let t = 0; t < 4; t++) {
    for (let y = 0; y < SIZE; y++) {
      const py = (y + 0.5) * invSize - 1;
      for (let x = 0; x < SIZE; x++) {
        const px = (x + 0.5) * invSize - 1;
        let n = 0;
        for (let o = 0, a = 0.5, f = 2.2; o < 5; o++, a /= 2, f *= 2.1) {
          n += a * (1 - Math.abs(2 * noise(px * f + 9, py * f + 9, t * 5 + o) - 1));
        }
        const edge = 1 - Math.hypot(px, py);
        thick[y * SIZE + x] = clamp(edge * 1.7, 0, 1) * clamp(n * 1.5 - 0.25 + 0.4 * edge, 0, 1);
      }
    }
    for (let y = 0; y < SIZE; y++) {
      const py = (y + 0.5) * invSize - 1;
      for (let x = 0; x < SIZE; x++) {
        const px = (x + 0.5) * invSize - 1;
        const k = (y * SIZE * 4 + t * SIZE + x) * 4;
        // Round as a whole, and billowing in the small
        data[k] = clamp(px * 0.6 - (at(x + 2, y) - at(x - 2, y)) * 1.6, -1, 1) * 127 + 128;
        data[k + 1] = clamp(py * 0.6 - (at(x, y + 2) - at(x, y - 2)) * 1.6, -1, 1) * 127 + 128;
        data[k + 3] = at(x, y) * 255;
      }
    }
  }
  const texture = new THREE.DataTexture(data, SIZE * 4, SIZE);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  sharedPuffTexture = texture;
  return texture;
}

interface Puff {
  p: THREE.Vector3;
  v: THREE.Vector3;
  age: number;
  life: number;
  from: number;
  to: number;
  size: number;
  alpha: number;
  heat: number;
  seed: number;
  spinBase: number;
  spinRate: number;
  quad: number;
  floor: number;
  /** Made by this car just now: it is behind the body, not in its way, s */
  own: number;
  r: number;
  g: number;
  b: number;
  /** Squared distance from the camera */
  far: number;
}
const byFar = (a: Puff, b: Puff) => b.far - a.far;
type Tint = readonly [number, number, number];
const RUBBER_SMOKE: Tint = [0.62, 0.63, 0.65];
const STEAM: Tint = [0.95, 0.95, 0.95];
const BURNT: Tint = [0.13, 0.13, 0.14];
export const DUST: Tint = [0.52, 0.47, 0.4];
/** Fine bits of straw */
export const CHAFF: Tint = [0.72, 0.6, 0.36];
/** Warm sunlit Portuguese golden-ochre gravel dust (#c9a675 / #b48d59 sunlit linear range) */
export const GRAVEL_DUST: Tint = [0.66, 0.49, 0.28];
const GRAVEL_DUST_DEEP: Tint = [0.50, 0.34, 0.17];
/** Fine water that tyres whirl up from a wet road */
const MIST: Tint = [0.74, 0.77, 0.8];
const MUDDY_MIST: Tint = [0.6, 0.52, 0.43];
const about = (spread: number) => (Math.random() - 0.5) * spread;

/**
 * Smoke from sliding tyres, steam from a holed radiator, and dust. The air it hangs in moves with the car:
 * pushed aside by the nose, dragged along and stirred up behind the tail.
 */
export class Smoke {
  readonly mesh: THREE.Mesh;
  private readonly puffs: Puff[];
  private readonly live: Puff[] = [];
  private readonly at: THREE.InstancedBufferAttribute;
  private readonly look: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly atArr: Float32Array;
  private readonly lookArr: Float32Array;
  private readonly tintArr: Float32Array;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly due = [0, 0, 0, 0];
  private steamDue = 0;
  /** How wet the ground is, 0..1: no dust, hardly any smoke, but spray */
  wet = 0;
  private next = 0;
  private readonly pos = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly nose = new THREE.Vector3();
  private readonly probe = new THREE.Vector3(0, 0.3, 1.9);
  private readonly dustTint: [number, number, number] = [GRAVEL_DUST[0], GRAVEL_DUST[1], GRAVEL_DUST[2]];

  /** @param shadows whether the smoke lies in the shade of things */
  constructor(private readonly heightAt: (x: number, z: number) => number, private readonly max: number, shadows: boolean) {
    this.puffs = Array.from({ length: max }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), age: 1, life: 0, from: 0, to: 0, size: 0, alpha: 0, heat: 0, seed: 0, spinBase: 0, spinRate: 0, quad: 0, floor: 0, own: 0, r: 1, g: 1, b: 1, far: 0 }));
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2);
    geo.index = quad.index;
    geo.setAttribute('position', quad.attributes.position);
    geo.setAttribute('normal', quad.attributes.normal);
    const attribute = (name: string) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    this.at = attribute('puffAt');
    this.look = attribute('puffLook');
    this.tint = attribute('puffTint');
    this.atArr = this.at.array as Float32Array;
    this.lookArr = this.look.array as Float32Array;
    this.tintArr = this.tint.array as Float32Array;
    this.geo = geo;
    geo.instanceCount = 0;
    const material = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false });
    const map = { value: puffs() };
    chainOnBeforeCompile(material, 'smoke', (shader) => {
      shader.uniforms.uPuffs = map;
      shader.uniforms.uCarShade = CAR_SHADE;
      shader.vertexShader = /* glsl */ `attribute vec4 puffAt;
attribute vec4 puffLook;
attribute vec4 puffTint;
varying vec3 vPuffAt;
varying vec2 vPuffUv;
varying vec4 vPuffLook;
varying vec4 vPuffTint;
${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
	float turnCos = cos( puffLook.x ), turnSin = sin( puffLook.x );
	vec2 turned = mat2( turnCos, turnSin, -turnSin, turnCos ) * position.xy * puffAt.w;
	vec3 transformed = puffAt.xyz
		+ vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] ) * turned.x
		+ vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] ) * turned.y;
	vPuffAt = transformed;
	vPuffUv = vec2( ( puffLook.w + 0.01 + 0.98 * ( position.x * 0.5 + 0.5 ) ) * 0.25, position.y * 0.5 + 0.5 );
	// Its turn goes along as cosine and sine
	vPuffLook = vec4( turnCos, puffLook.yz, turnSin );
	vPuffTint = puffTint;`);
      shader.fragmentShader = /* glsl */ `uniform sampler2D uPuffs;
uniform vec4 uCarShade;
varying vec3 vPuffAt;
varying vec2 vPuffUv;
varying vec4 vPuffLook;
varying vec4 vPuffTint;
${shader.fragmentShader}`
        .replace('#include <map_fragment>', /* glsl */ `
	vec4 puff = texture2D( uPuffs, vPuffUv );
	// It thins from the edges inwards, and melts into the road, the car and the lens instead of being cut off
	float cover = smoothstep( vPuffLook.y, vPuffLook.y + 0.55, puff.a );
	cover *= smoothstep( 0.0, 0.35, vPuffAt.y - vPuffTint.w );
	vec2 fromCar = vPuffAt.xz - uCarShade.xz;
	vec2 carWay = vec2( sin( uCarShade.w ), cos( uCarShade.w ) );
	vec3 outside = max( vec3( abs( dot( fromCar, vec2( carWay.y, -carWay.x ) ) ) - 0.8, abs( vPuffAt.y - uCarShade.y - 0.55 ) - 0.5, abs( dot( fromCar, carWay ) ) - 2.0 ), 0.0 );
	cover *= smoothstep( 0.0, 0.3, length( outside ) );
	cover *= smoothstep( 0.3, 1.8, distance( vPuffAt, cameraPosition ) );
	diffuseColor = vec4( vPuffTint.rgb, cover * vPuffLook.z );
	if ( diffuseColor.a < 0.004 ) discard;`)
        .replace('#include <normal_fragment_maps>', /* glsl */ `
	vec2 bulge = puff.rg * 2.0 - 1.0;
	normal = normalize( vec3( mat2( vPuffLook.x, vPuffLook.w, -vPuffLook.w, vPuffLook.x ) * bulge * 1.5, 0.6 ) );
	#if NUM_DIR_LIGHTS > 0
		// Light scatters through, so the far side is never black
		normal = normalize( normal + directionalLights[ 0 ].direction * 0.3 );
	#endif`);
    });
    this.mesh = new THREE.Mesh(geo, material);
    // Keep crisp PCF shadows on smoke on High; Low skips their overdraw
    this.mesh.receiveShadow = shadows;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
  }

  get count() {
    return this.live.length;
  }

  clear() {
    for (let i = 0; i < this.puffs.length; i++) {
      const p = this.puffs[i];
      p.age = p.life = 0;
    }
    this.live.length = 0;
    this.due[0] = this.due[1] = this.due[2] = this.due[3] = 0;
    this.steamDue = 0;
    this.geo.instanceCount = 0;
    this.at.clearUpdateRanges();
    this.look.clearUpdateRanges();
    this.tint.clearUpdateRanges();
    this.mesh.visible = false;
  }

  private emit(at: THREE.Vector3, v: THREE.Vector3, [r, g, b]: Tint, from: number, to: number, life: number, alpha: number, heat: number, own = 0) {
    const p = this.puffs[this.next];
    this.next = (this.next + 1) % this.max;
    if (p.age >= p.life) this.live.push(p);
    p.p.copy(at);
    p.v.copy(v);
    p.floor = this.heightAt(at.x, at.z);
    const seed = Math.random();
    p.age = 0;
    p.life = life;
    p.from = from;
    p.to = to;
    p.size = from;
    p.alpha = alpha;
    p.heat = heat;
    p.seed = seed;
    p.spinBase = seed * 6.28;
    p.spinRate = (seed - 0.5) * 0.9;
    p.quad = Math.floor(seed * 3.999);
    p.own = own;
    p.r = r;
    p.g = g;
    p.b = b;
  }

  /** A cloud thrown up at once: a tyre letting go, or a wall being hit */
  burst(at: THREE.Vector3, carVelocity: THREE.Vector3, tint: Tint, strength: number) {
    const count = Math.round(Math.min(5 + 12 * strength, this.max / 8));
    for (let i = 0; i < count; i++) {
      this.vel.set(about(5), Math.random() * 2, about(5)).multiplyScalar(0.4 + strength).addScaledVector(carVelocity, 0.2);
      this.pos.set(at.x + about(0.5), at.y + 0.15 + Math.random() * 0.3, at.z + about(0.5));
      this.emit(this.pos, this.vel, tint, 0.2, 0.8 + Math.random() * 0.9 * strength, 1.2 + Math.random() * 1.4, 0.18 + 0.22 * strength, 0);
    }
  }

  private tyres(car: Vehicle, dt: number) {
    const { ahead, right, pos, vel } = this;
    const plenty = this.max / 420;
    // At a standstill the smoke billows out from under the arches. On the move it is left where it was made.
    const calm = 1 / (1 + (car.speed / 7) ** 2);
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      const { tire } = w;
      const harm = car.damage.wheels[i];
      if (!w.onGround || harm.lost || (harm.punctured && harm.carcass === 0)) continue;
      if (this.wet > 0.3 && this.mist(car, i, dt)) continue;
      const dirt = w.groundKind === 'dirt';
      if (dirt) {
        const roll = 0.42 * smoothstep(5.5, 28, car.speed);
        const slide = 0.72 * smoothstep(1.2, 8.5, tire.slideSpeed) * clamp(w.load / 2600, 0.35, 1.25) + 0.25 * car.gravelSpray;
        const thick = clamp(Math.max(roll, slide) + 0.2 * Math.min(roll, slide), 0, 1);
        if (thick < 0.02) continue;
        ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
        right.set(w.side, 0, 0).applyQuaternion(car.orientation);
        const spin = car.wheelSpeed(i) * tire.radius - car.velocity.dot(ahead);
        const frontDrive = i < 2 && car.spec.drive === 'awd'
          ? smoothstep(1.2, 6.0, Math.abs(spin)) * 0.42 + smoothstep(2.0, 7.0, tire.slideSpeed) * 0.25
          : 0;
        const axleBias = i >= 2 ? 1.1 : car.spec.drive === 'awd' ? 0.38 + frontDrive : 0.35;
        this.due[i] = Math.min(this.due[i] + (6 + 22 * thick + 0.42 * car.speed * Math.min(1, thick * 2.5)) * axleBias * plenty * dt, 5);
        for (; this.due[i] >= 1; this.due[i]--) {
          const thrown = -clamp(spin, -14, 14) * (0.12 + 0.2 * Math.random());
          pos.copy(w.contact).addScaledVector(ahead, -0.32 + about(0.18)).addScaledVector(right, about(0.2) + 0.04);
          pos.addScaledVector(car.velocity, -Math.random() * dt);
          pos.y += 0.20 + Math.random() * 0.18;
          vel.copy(car.velocity).multiplyScalar(0.04 + 0.2 * calm).addScaledVector(ahead, thrown * (0.35 + 0.65 * calm));
          vel.addScaledVector(right, (0.3 + Math.random() * 0.9) * calm + about(0.45) * (1 - calm));
          vel.y += 0.45 + 0.50 * thick + Math.random() * 0.60;
          const depth = Math.random() * 0.65 + 0.35 * thick;
          this.dustTint[0] = GRAVEL_DUST[0] + (GRAVEL_DUST_DEEP[0] - GRAVEL_DUST[0]) * depth;
          this.dustTint[1] = GRAVEL_DUST[1] + (GRAVEL_DUST_DEEP[1] - GRAVEL_DUST[1]) * depth;
          this.dustTint[2] = GRAVEL_DUST[2] + (GRAVEL_DUST_DEEP[2] - GRAVEL_DUST[2]) * depth;
          this.emit(
            pos,
            vel,
            this.dustTint,
            0.26 + 0.14 * thick,
            0.95 + (0.95 + 0.85 * Math.random()) * thick,
            1.6 + (1.7 + 1.3 * Math.random()) * (0.35 + 0.65 * thick),
            0.18 + 0.24 * thick,
            0.15 + 0.22 * thick,
            0.8 * (1 - calm),
          );
        }
        continue;
      }
      const soft = w.surface === 'grass';
      // What the slide turns into heat, W; a hot tyre smokes far more, and goes on for a moment
      const power = Math.hypot(tire.fx, tire.fy) * tire.slideSpeed;
      const hot = smoothstep(45, 120, tire.surface);
      const thick = soft ? 0.35 * smoothstep(2, 9, tire.slideSpeed) : smoothstep(2500, 17000, power) * (0.3 + 0.7 * hot) + 0.12 * smoothstep(130, 190, tire.surface);
      if (thick < 0.02) continue;
      this.due[i] = Math.min(this.due[i] + (10 + 80 * thick + 1.6 * car.speed * Math.min(1, thick * 3)) * plenty * dt, 6);
      ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
      right.set(w.side, 0, 0).applyQuaternion(car.orientation);
      const spin = car.wheelSpeed(i) * tire.radius - car.velocity.dot(ahead);
      for (; this.due[i] >= 1; this.due[i]--) {
        // The tread throws it out behind a spinning wheel, and ahead of a locked one
        const thrown = -clamp(spin, -14, 14) * (0.12 + 0.2 * Math.random());
        pos.copy(w.contact).addScaledVector(ahead, Math.sign(-spin) * 0.18 + about(0.2)).addScaledVector(right, about(0.22) + 0.06);
        pos.addScaledVector(car.velocity, -Math.random() * dt);
        pos.y += 0.12 + Math.random() * 0.14;
        vel.copy(car.velocity).multiplyScalar(0.03 + 0.25 * calm).addScaledVector(ahead, thrown * (0.35 + 0.65 * calm));
        vel.addScaledVector(right, (0.3 + Math.random() * 1.1) * calm + about(0.5) * (1 - calm));
        vel.y += 0.35 + Math.random() * 0.9;
        this.emit(pos, vel, soft ? DUST : RUBBER_SMOKE, 0.2 + 0.12 * thick, 0.8 + (1 + Math.random()) * 0.95 * thick, 1.7 + 3.8 * thick * (0.6 + 0.6 * Math.random()), 0.2 + 0.5 * thick, soft ? 0 : 0.5 + thick, 0.8 * (1 - calm));
      }
    }
  }

  /** Water torn into a haze by a wheel that goes through a puddle. @param side which way is out, 1 m long */
  vapour({ x, y, z }: THREE.Vector3, going: THREE.Vector3, side: THREE.Vector3, pace: number, muddy: boolean) {
    if (Math.random() > this.max / 420) return;
    const { pos, vel } = this;
    const out = 0.5 + 2.6 * pace * Math.random();
    pos.set(x, y + 0.15 + 0.3 * Math.random(), z).addScaledVector(side, 0.15 + 0.35 * Math.random());
    vel.copy(going).multiplyScalar(0.3 + 0.3 * Math.random()).addScaledVector(side, out);
    vel.y += 0.6 + 2.4 * pace * Math.random();
    this.emit(pos, vel, muddy ? MUDDY_MIST : MIST, 0.16, 0.6 + 1.3 * pace * Math.random(), 0.6 + 0.9 * Math.random(), 0.08 + 0.13 * pace, 0, 0.3);
  }

  /** @returns whether there is nothing else to see of this wheel */
  private mist(car: Vehicle, i: number, dt: number) {
    const w = car.wheels[i];
    const thick = this.wet * smoothstep(7, 34, car.speed) * (i >= 2 ? 1 : 0.55) * (w.surface === 'grass' ? 0.5 : 1);
    if (thick < 0.02) return w.tire.surface < 90;
    const { pos, vel, right } = this;
    right.set(w.side, 0, 0).applyQuaternion(car.orientation);
    this.due[i] = Math.min(this.due[i] + (9 + 0.9 * car.speed) * thick * (this.max / 420) * dt, 4);
    for (; this.due[i] >= 1; this.due[i]--) {
      pos.copy(w.contact).addScaledVector(car.velocity, -Math.random() * dt);
      pos.y += 0.25 + Math.random() * 0.2;
      vel.copy(car.velocity).multiplyScalar(0.34 + 0.12 * Math.random()).addScaledVector(right, about(1.6));
      vel.y += 0.7 + 0.03 * car.speed * Math.random();
      this.emit(pos, vel, MIST, 0.22, 0.9 + 1.1 * thick * Math.random(), 0.7 + 0.8 * Math.random(), 0.1 + 0.2 * thick, 0, 0.35);
    }
    return true;
  }

  private radiator(car: Vehicle, dt: number) {
    const d = car.damage;
    const steaming = d.leak > 0.05 && d.coolant > 0 ? 0.3 + d.leak : 0;
    const burning = d.temperature > 118 || (d.engine <= 0 && d.temperature > 60) ? 0.7 : 0;
    this.steamDue += Math.max(steaming, burning) * 18 * Math.min(1, this.max / 250) * dt;
    for (; this.steamDue >= 1; this.steamDue--) {
      const back = car.bodywork.offsetNear(this.probe, 0.5, this.nose).z;
      this.pos.set(about(0.8), 0.34, 1.75 + back).applyQuaternion(car.orientation).add(car.position);
      this.vel.set(about(0.8), 1 + Math.random() * 0.6, about(0.8)).addScaledVector(car.velocity, 0.3);
      this.emit(this.pos, this.vel, burning ? BURNT : STEAM, 0.18, 1 + Math.random() * 0.6, 2 + Math.random(), burning ? 0.42 : 0.26, 1.6);
    }
  }

  update(car: Vehicle, camera: THREE.Vector3, dt: number) {
    this.tyres(car, dt);
    this.radiator(car, dt);
    const { live, ahead, right } = this;
    if (!live.length) {
      this.mesh.visible = false;
      return;
    }
    ahead.set(0, 0, 1).applyQuaternion(car.orientation);
    right.set(1, 0, 0).applyQuaternion(car.orientation);
    const road = car.position.y - car.spec.cgHeight;
    const speed = car.velocity.dot(ahead);
    const fast = Math.abs(speed);
    let kept = 0;
    const liveLen = live.length;
    for (let i = 0; i < liveLen; i++) {
      const p = live[i];
      p.age += dt;
      if (p.age >= p.life) continue;
      let size = p.from + (p.to - p.from) * (1 - Math.exp(-p.age * 1.4));
      // Where the air around this puff is going: a light breeze, hot smoke rising...
      let ax = 0.45;
      let ay = p.heat > 0 ? p.heat * 0.75 * Math.exp(-p.age * 0.7) : 0;
      let az = 0.25;
      let grip = 2.6;
      const dx = p.p.x - car.position.x;
      const dz = p.p.z - car.position.z;
      if (dx * dx + dz * dz < 64) {
        // ...and what the car does to it
        const x = dx * right.x + dz * right.z;
        const z = (dx * ahead.x + dz * ahead.z) * (speed < 0 ? -1 : 1);
        const y = p.p.y - road;
        const out = x < 0 ? -1 : 1;
        const beside = Math.abs(x);
        let along = 0;
        let across = 0;
        if (p.age < p.own && z > -2.4) {
          // Fresh from under a moving tyre: it stands still and the car leaves it behind
        } else if (y < 1.5 && z < 2.7 && z > -2 && beside < 1 + size * 0.25) {
          // In the way of the body: swept up, over and round it
          along = 0.5;
          across = out * (0.8 + 0.4 * fast);
          ay += 0.16 * fast;
          grip = 4 + fast * 0.8;
        } else if (z <= -2 && z > -8 && beside < 1.9 && y < 2.4) {
          // The wake drags it along and rolls it over
          const w = (1 + (z + 2) / 6) * (1 - beside / 1.9);
          along = 0.35 * w;
          across = (Math.sin(p.age * 7 + p.seed * 40) * 0.28 - out * 0.12) * Math.min(fast, 7) * w;
          ay += (0.05 + 0.16 * Math.cos(p.age * 6 + p.seed * 40)) * Math.min(fast, 12) * w;
          grip = 2.6 + fast * 0.35 * w;
          p.age += dt * fast * 0.03 * w; // torn apart sooner
          size = p.from + (p.to - p.from) * (1 - Math.exp(-p.age * 1.4));
        } else if (z > -2.2 && z < 2.6 && beside < 2.6 && y < 1.8) {
          const w = (2.6 - beside) / 1.6;
          along = 0.12 * w;
          across = out * 0.13 * Math.min(fast, 7) * w;
          grip = 2.6 + fast * 0.15 * w;
        }
        ax += car.velocity.x * along + right.x * across;
        az += car.velocity.z * along + right.z * across;
      }
      const k = 1 - Math.exp(-grip * dt);
      p.v.x += (ax - p.v.x) * k;
      p.v.y += (ay - p.v.y) * k;
      p.v.z += (az - p.v.z) * k;
      p.p.addScaledVector(p.v, dt);
      p.p.y = Math.max(p.p.y, p.floor + size * 0.3);
      p.size = size;
      p.far = p.p.distanceToSquared(camera);
      live[kept++] = p;
    }
    live.length = kept;
    if (kept === 0) {
      this.geo.instanceCount = 0;
      this.mesh.visible = false;
      return;
    }
    live.sort(byFar);
    const { atArr: at, lookArr: look, tintArr: tint } = this;
    for (let i = 0; i < kept; i++) {
      const p = live[i];
      const t = p.age / p.life;
      const j = i * 4;
      at[j] = p.p.x;
      at[j + 1] = p.p.y;
      at[j + 2] = p.p.z;
      at[j + 3] = p.size;
      look[j] = p.spinBase + p.age * p.spinRate;
      look[j + 1] = 0.02 + 0.4 * t * t;
      look[j + 2] = p.alpha * Math.min(1, p.age * 9) * (1 - t) ** 1.2;
      look[j + 3] = p.quad;
      tint[j] = p.r;
      tint[j + 1] = p.g;
      tint[j + 2] = p.b;
      tint[j + 3] = p.floor;
    }
    const floats = kept * 4;
    this.at.clearUpdateRanges();
    this.at.addUpdateRange(0, floats);
    this.at.needsUpdate = true;
    this.look.clearUpdateRanges();
    this.look.addUpdateRange(0, floats);
    this.look.needsUpdate = true;
    this.tint.clearUpdateRanges();
    this.tint.addUpdateRange(0, floats);
    this.tint.needsUpdate = true;
    this.geo.instanceCount = kept;
    this.mesh.visible = true;
  }
}
