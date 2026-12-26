import * as THREE from 'three';
import { CLIMATE } from './climate';
import { chainOnBeforeCompile } from './shaders';

interface Bird {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  heading: number;
  /** 0 on the ground, 1 in the air */
  air: number;
  /** Until it does something else, s */
  due: number;
  beat: number;
  gliding: number;
  flock: number;
}
interface Flock {
  x: number; z: number; floor: number;
  /** Circling height above the floor, m; 0 for those that sit on the ground */
  high: number;
  wide: number;
  turn: number;
  first: number; count: number;
  fled: number;
}

/** Wings, tail and body of a bird that flies along +z, wings spread along x, 1 across */
function shape() {
  const p: number[] = [], wing: number[] = [], shade: number[] = [];
  const tri = (a: number[], b: number[], c: number[], w: [number, number, number], s: [number, number, number]) => { p.push(...a, ...b, ...c); wing.push(...w); shade.push(...s); };
  const nose = [0, 0.02, 0.36], tail = [0, 0.01, -0.3], back = [0, 0.085, 0.05], belly = [0, -0.085, 0.03];
  for (const s of [-1, 1]) {
    const side = [0.075 * s, 0, 0.05];
    const flip = (a: number[], b: number[], c: number[], v: number) => (s > 0 ? tri(a, b, c, [0, 0, 0], [v, v, v]) : tri(a, c, b, [0, 0, 0], [v, v, v]));
    flip(nose, side, back, 0.85); flip(back, side, tail, 0.8); flip(nose, belly, side, 0.65); flip(tail, side, belly, 0.65);
    // Arm, then hand: two joints
    tri([0.05 * s, 0.03, 0.17], [0.05 * s, 0.03, -0.08], [0.27 * s, 0.03, 0.19], [0, 0, 0.5], [0.9, 0.9, 1]);
    tri([0.27 * s, 0.03, 0.19], [0.05 * s, 0.03, -0.08], [0.27 * s, 0.03, -0.05], [0.5, 0, 0.5], [1, 0.9, 0.95]);
    tri([0.27 * s, 0.03, 0.19], [0.27 * s, 0.03, -0.05], [0.52 * s, 0.03, 0.0], [0.5, 0.5, 1], [1, 0.95, 0.35]);
  }
  tri([-0.07, 0.01, -0.42], [0.07, 0.01, -0.42], [0, 0.02, -0.12], [0, 0, 0], [0.55, 0.55, 0.8]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  g.setAttribute('aShade', new THREE.Float32BufferAttribute(shade, 1));
  g.computeVertexNormals();
  return g;
}

export interface Perches {
  heightAt(x: number, z: number): number;
  /** Whether pigeons would sit down there */
  square(x: number, z: number): boolean;
  /** Gulls rather than pigeons and swallows */
  sea: boolean;
  country: boolean;
}

/** Birds: some peck about on squares and pavements until a car comes too near, others circle overhead */
export class Birds {
  readonly mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  /** How many have just taken off, for the ears; whoever hears it sets it back */
  startled = 0;
  private readonly birds: Bird[] = [];
  private readonly flocks: Flock[] = [];
  private readonly beat: THREE.InstancedBufferAttribute;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private clock = 0;

  constructor(count: number, private readonly where: Perches) {
    const geometry = shape();
    this.beat = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aBeat', this.beat);
    const material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
    chainOnBeforeCompile(material, 'birds', (shader) => {
      shader.vertexShader = `attribute float aWing, aShade;\nattribute vec2 aBeat;\nvarying float vShade;\n${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
vec3 transformed = position;
vShade = aShade;
if ( aWing > 0.0 || abs( position.x ) > 0.04 ) {
	// The hand follows the arm. Folded away on the ground.
	float arm = sin( aBeat.x ) * 0.75 * aBeat.y + 0.12, hand = sin( aBeat.x - 0.9 ) * 0.9 * aBeat.y;
	float s = sign( position.x ), x = abs( position.x ), inner = min( x, 0.27 ), outer = max( x - 0.27, 0.0 );
	float open = clamp( aBeat.y * 20.0, 0.0, 1.0 );
	if ( x > 0.08 ) transformed = mix( vec3( s * 0.085, 0.05, position.z * 0.5 - x * 0.75 + 0.06 ), vec3( s * ( inner * cos( arm ) + outer * cos( arm + hand ) ), position.y + inner * sin( arm ) + outer * sin( arm + hand ), position.z ), open );
}`);
      shader.fragmentShader = `varying float vShade;\n${shader.fragmentShader}`.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vShade;');
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    const sky = where.sea ? 0.65 : where.country ? 0.6 : 0.35;
    const color = new THREE.Color();
    for (let i = 0; i < count;) {
      const high = i < count * sky;
      const size = Math.min(count - i, high ? (where.country ? 4 : 5 + Math.floor(Math.random() * 3)) : 7 + Math.floor(Math.random() * 6));
      const flock: Flock = { x: NaN, z: 0, floor: 0, high: high ? (where.sea ? 13 : 24) + Math.random() * 26 : 0, wide: 12 + Math.random() * 26, turn: Math.random() < 0.5 ? 1 : -1, first: i, count: size, fled: 0 };
      this.flocks.push(flock);
      for (let k = 0; k < size; k++, i++) {
        this.birds.push({ x: 0, y: -1000, z: 0, vx: 0, vy: 0, vz: 0, heading: 0, air: high ? 1 : 0, due: Math.random() * 3, beat: Math.random() * 6, gliding: 0, flock: this.flocks.length - 1 });
        const v = Math.random();
        if (where.sea) color.setRGB(0.74, 0.75, 0.76).multiplyScalar(0.85 + 0.3 * v);
        else if (high || where.country) color.setRGB(0.035, 0.033, 0.036);
        else color.setRGB(0.16 + 0.1 * v, 0.18 + 0.1 * v, 0.22 + 0.11 * v);
        this.mesh.setColorAt(i, color);
      }
    }
  }

  /** Bring a flock to a place near the car, ahead of it if it moves */
  private settle(f: Flock, car: THREE.Vector3, v: THREE.Vector3) {
    const speed = Math.hypot(v.x, v.z);
    for (let t = 0; t < 7; t++) {
      const a = speed > 4 ? Math.atan2(v.x, v.z) + (Math.random() - 0.5) * 1.5 : Math.random() * 6.283;
      const d = f.high ? 30 + Math.random() * 130 : 45 + Math.random() * 65;
      const [x, z] = [car.x + Math.sin(a) * d, car.z + Math.cos(a) * d];
      if (!f.high && !this.where.square(x, z)) continue;
      f.x = x;
      f.z = z;
      f.floor = this.where.heightAt(x, z);
      f.fled = 0;
      for (let k = f.first; k < f.first + f.count; k++) {
        const b = this.birds[k];
        const [bx, bz] = [x + (Math.random() - 0.5) * (f.high ? 24 : 7), z + (Math.random() - 0.5) * (f.high ? 24 : 7)];
        Object.assign(b, { x: bx, z: bz, y: f.high ? f.floor + f.high + Math.random() * 6 : this.where.heightAt(bx, bz) + 0.12, vx: 0, vy: 0, vz: 0, air: f.high ? 1 : 0, heading: Math.random() * 6.283 });
        if (!f.high && !this.where.square(bx, bz)) { b.x = x; b.z = z; b.y = f.floor + 0.12; }
      }
      return;
    }
  }

  update(dt: number, car: THREE.Vector3, v: THREE.Vector3) {
    const { birds, flocks, mesh, beat } = this;
    // They sleep at night and keep under cover in the rain
    mesh.visible = CLIMATE.uNight.value < 0.75 && CLIMATE.uRain.value < 0.35;
    if (!mesh.visible || dt <= 0) return;
    this.clock += dt;
    const beats = beat.array as Float32Array;
    for (const f of flocks) {
      const away = Math.hypot(f.x - car.x, f.z - car.z);
      if (!(away < 230) || (f.fled > 9 && !f.high)) this.settle(f, car, v);
      if (f.fled) f.fled += dt;
      const middle = this.clock * 0.16 * f.turn;
      for (let k = f.first; k < f.first + f.count; k++) {
        const b = birds[k];
        const dx = b.x - car.x, dz = b.z - car.z, d = Math.hypot(dx, dz);
        if (!f.high && !b.air) {
          const near = 5 + Math.min(14, Math.hypot(v.x, v.z) * 0.8);
          if (d < near || (f.fled && Math.random() < dt * 5)) {
            b.air = 1;
            if (!f.fled) f.fled = dt;
            this.startled++;
            const a = Math.atan2(dx, dz) + (Math.random() - 0.5) * 1.3;
            b.vx = Math.sin(a) * 3.5; b.vz = Math.cos(a) * 3.5; b.vy = 3.4 + Math.random() * 2;
            b.heading = a;
          } else {
            // A few steps, a peck, a look around
            b.due -= dt;
            if (b.due < 0) { b.due = 0.4 + Math.random() * 2.4; b.gliding = Math.random() < 0.55 ? 1 : 0; b.heading += (Math.random() - 0.5) * 2.2; }
            if (b.gliding) {
              const [nx, nz] = [b.x + Math.sin(b.heading) * 0.35 * dt, b.z + Math.cos(b.heading) * 0.35 * dt];
              if (Math.hypot(nx - f.x, nz - f.z) < 5) { b.x = nx; b.z = nz; }
            }
          }
        } else if (b.air) {
          let ax: number, ay: number, az: number;
          if (f.high || f.fled) {
            const a = middle + (k - f.first) * 0.5;
            const h = f.high || 11;
            const wide = f.wide + (k % 5) * 2.2;
            const out = !f.high && f.fled < 2 ? 0 : 1;
            ax = (f.x + Math.sin(a) * wide - b.x) * 0.5 * out + Math.cos(a) * f.turn * 5;
            az = (f.z + Math.cos(a) * wide - b.z) * 0.5 * out - Math.sin(a) * f.turn * 5;
            ay = (f.floor + h + Math.sin(this.clock * 0.7 + k) * 2.5 - b.y) * 0.6;
          } else ax = ay = az = 0;
          const pull = Math.min(1, 9 / (Math.hypot(ax, ay, az) + 1e-6));
          b.vx += ax * pull * dt; b.vy += (ay * pull - b.vy * 0.5) * dt; b.vz += az * pull * dt;
          const speed = Math.hypot(b.vx, b.vz), most = this.where.sea ? 9.5 : 11.5;
          if (speed > most) { b.vx *= most / speed; b.vz *= most / speed; }
          b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
          b.heading = Math.atan2(b.vx, b.vz);
          // Gulls and hawks mostly glide
          b.due -= dt;
          if (b.due < 0) { b.gliding = b.gliding ? 0 : 1; b.due = b.gliding ? (this.where.sea || this.where.country ? 2 + Math.random() * 4 : 0.5 + Math.random()) : 0.8 + Math.random() * 1.6; }
        }
        const flaps = b.air ? (b.gliding && b.vy < 1.2 ? 0.1 : 1) : 0;
        beats[k * 2] = b.beat = (b.beat + dt * (this.where.sea ? 13 : 24) * (0.85 + 0.03 * (k % 9))) % 6.2832;
        beats[k * 2 + 1] += (flaps - beats[k * 2 + 1]) * Math.min(1, dt * 7);
        const peck = !b.air && !b.gliding ? 0.5 + 0.35 * Math.sin(this.clock * 9 + k * 1.7) : 0;
        const turned = b.air ? Math.max(-0.7, Math.min(0.7, 0.35 * f.turn)) : 0;
        this.e.set(b.air ? -Math.max(-0.6, Math.min(0.8, b.vy * 0.08)) : peck, b.heading, -turned);
        const size = this.where.sea ? 1.15 : this.where.country && f.high ? 1 : f.high ? 0.5 : 0.62;
        this.m.compose(this.p.set(b.x, b.y, b.z), this.q.setFromEuler(this.e), this.s.setScalar(size)).toArray(mesh.instanceMatrix.array, k * 16);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    beat.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
