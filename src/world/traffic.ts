import * as THREE from 'three';
import type { Ground } from '../physics/ground';
import { Obstacle, type ObstacleSet } from '../physics/obstacles';
import { CLIMATE } from '../render/climate';
import { chainOnBeforeCompile } from '../render/shaders';
import { halfSize, type Kind, movingCar } from './parkedCar';

/** Streets as places that are joined to one another */
export class Roads {
  readonly x: number[] = [];
  readonly z: number[] = [];
  readonly next: number[][] = [];

  constructor(streets: readonly { p: number[] }[]) {
    const cells = new Map<string, number>();
    const at = (x: number, z: number) => {
      const [i, j] = [Math.round(x / 2.5), Math.round(z / 2.5)];
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const k = cells.get(`${i + a}/${j + b}`);
        if (k !== undefined && Math.hypot(this.x[k] - x, this.z[k] - z) < 2.2) return k;
      }
      cells.set(`${i}/${j}`, this.x.length);
      this.x.push(x);
      this.z.push(z);
      this.next.push([]);
      return this.x.length - 1;
    };
    for (const { p } of streets) {
      let last = -1;
      for (let i = 0; i + 1 < p.length; i += 2) {
        const k = at(p[i], p[i + 1]);
        if (last >= 0 && k !== last) {
          if (!this.next[last].includes(k)) this.next[last].push(k);
          if (!this.next[k].includes(last)) this.next[k].push(last);
        }
        last = k;
      }
    }
  }
}

/** A car with somebody at the wheel. Once something hits it hard, it is just a tonne of metal like any other. */
export class Driven extends Obstacle {
  guided = true;
  /** Where to, and how fast; set once per frame */
  readonly go = new THREE.Vector3();

  override pushScalar(fx: number, fy: number, fz: number, px: number, py: number, pz: number, dt: number) {
    if (this.guided && Math.hypot(fx, fz) > 2500) {
      this.guided = false;
      this.velocity.copy(this.go);
    }
    if (!this.guided) super.pushScalar(fx, fy, fz, px, py, pz, dt);
  }

  override step(ground: Ground, others: Obstacle[], dt: number) {
    if (this.guided) this.position.addScaledVector(this.go, dt);
    else super.step(ground, others, dt);
  }
}

interface Driver {
  body: Driven;
  kind: Kind;
  mesh: THREE.InstancedMesh;
  slot: number;
  /** Drives from one place to the next, and knows where it will turn after that */
  from: number;
  to: number;
  then: number;
  lane: number;
  x: number;
  z: number;
  heading: number;
  pitch: number;
  speed: number;
  hurry: number;
  waited: number;
  /** Seconds for which it goes first, after a long wait at a crossing */
  bold: number;
  /** Seconds since it last got anywhere */
  stuck: number;
  brakes: number;
}

const KINDS: Kind[] = ['hatch', 'saloon', 'van'];
const MASS: Partial<Record<Kind, number>> = { hatch: 1180, saloon: 1380, van: 1350 };
/** As far as this from the player they come and go, m */
const [NEAR, FAR] = [75, 210];

export interface Town {
  streets: readonly { p: number[] }[];
  obstacles: ObstacleSet;
  heightAt(x: number, z: number): number;
  /** Whether cars drive there */
  road(x: number, z: number): boolean;
}

/** Other people out for a drive: they keep to their lane, slow down for corners, and stop for whoever is in the way */
export class Traffic {
  readonly group = new THREE.Group();
  /** Somebody has lost patience, for the ears; whoever hears it sets it back. m away, or 0 */
  honk = 0;
  private readonly roads: Roads;
  private readonly drivers: Driver[] = [];
  private readonly lamps: THREE.InstancedBufferAttribute;
  private readonly beams: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly near: Obstacle[] = [];
  private readonly checked = new Map<number, number>();
  private readonly m = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');
  private sinceHonk = 0;
  private most = Infinity;
  private readonly materials: THREE.Material[] = [];

  constructor(private readonly town: Town, count: number) {
    this.roads = new Roads(town.streets);
    const night = CLIMATE.uNight;
    const paint = chainOnBeforeCompile(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.15 }), 'traffic', (shader) => {
      shader.uniforms.uTownNight = night;
      shader.uniforms.uTownRain = CLIMATE.uRain;
      shader.vertexShader = `attribute float aLamp, aBrake;\nvarying vec2 vLamp;\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLamp = vec2( aLamp, aBrake );');
      shader.fragmentShader = `uniform float uTownNight, uTownRain;\nvarying vec2 vLamp;\n${shader.fragmentShader}`.replace('#include <emissivemap_fragment>', /* glsl */ `
	if ( vLamp.x > 0.5 ) totalEmissiveRadiance += vec3( 1.0, 0.94, 0.82 ) * ( 0.12 + 3.4 * max( uTownNight, 0.4 * step( 0.05, uTownRain ) ) );
	if ( vLamp.x < - 0.5 ) totalEmissiveRadiance += vec3( 1.0, 0.03, 0.02 ) * ( 0.55 * max( uTownNight, 0.5 * step( 0.05, uTownRain ) ) + 1.5 * vLamp.y );`);
    });
    this.materials.push(paint);
    const colors = [0xe9e9e6, 0x141517, 0x8c9196, 0x4a4e53, 0x1f3560, 0x7a1717, 0xb9bcbe, 0x33473a].map((c) => new THREE.Color(c));
    const each = Math.ceil(count / KINDS.length);
    for (const kind of KINDS) {
      const many = Math.min(each, count - this.drivers.length);
      if (many <= 0) break;
      const geometry = movingCar(kind);
      geometry.setAttribute('aBrake', new THREE.InstancedBufferAttribute(new Float32Array(many), 1).setUsage(THREE.DynamicDrawUsage));
      const mesh = new THREE.InstancedMesh(geometry, paint, many);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
      for (let slot = 0; slot < many; slot++) {
        const color = kind === 'van' ? colors[0] : colors[Math.floor(Math.random() * colors.length)];
        mesh.setColorAt(slot, color);
        const body = new Driven({ kind: 'box', half: halfSize(kind) }, new THREE.Vector3(0, -500 - this.drivers.length * 10, 0), { mass: MASS[kind] });
        this.drivers.push({ body, kind, mesh, slot, from: -1, to: -1, then: -1, lane: 1.5, x: 0, z: 0, heading: 0, pitch: 0, speed: 0, hurry: 1, waited: 0, bold: 0, stuck: 0, brakes: 0 });
      }
    }

    // What their headlights show of the road, and the shine of all lamps as seen from outside
    const quad = new THREE.PlaneGeometry(2, 2);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.attributes.position);
    this.lamps = new THREE.InstancedBufferAttribute(new Float32Array(this.drivers.length * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aCar', this.lamps);
    geometry.instanceCount = this.drivers.length;
    this.beams = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'TrafficBeams', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -12,
      uniforms: { uNight: night },
      vertexShader: /* glsl */ `
attribute vec4 aCar;
varying vec2 vOn;
void main() {
	vOn = vec2( position.x * 3.6, ( position.y + 1.0 ) * 9.0 );
	vec2 way = vec2( sin( aCar.w ), cos( aCar.w ) );
	vec2 p = aCar.xz + way * ( 2.2 + vOn.y ) + vec2( way.y, - way.x ) * vOn.x;
	gl_Position = projectionMatrix * viewMatrix * vec4( p.x, aCar.y + 0.05, p.y, 1.0 );
}`,
      fragmentShader: /* glsl */ `
varying vec2 vOn;
uniform float uNight;
void main() {
	float wide = 0.8 + vOn.y * 0.16;
	float l = ( vOn.x - 0.6 ) / wide, r = ( vOn.x + 0.6 ) / wide;
	float light = ( exp( - l * l * 2.0 ) + exp( - r * r * 2.0 ) ) * smoothstep( 0.0, 2.5, vOn.y ) * smoothstep( 18.0, 6.0, vOn.y ) * smoothstep( 3.6, 2.4, abs( vOn.x ) );
	gl_FragColor = vec4( vec3( 1.0, 0.86, 0.62 ) * light * 0.16 * uNight, 1.0 );
}`,
    }));
    this.beams.frustumCulled = false;
    this.beams.matrixAutoUpdate = false;
    this.beams.renderOrder = 1;
    this.group.add(this.beams);
    this.reset();
  }

  /** After the map has been put back in order, which forgets whatever was added to it */
  reset() {
    for (const d of this.drivers) {
      if (d.body._owner) this.town.obstacles.remove(d.body);
      d.body.broken = null;
      this.town.obstacles.add(d.body);
      if (!d.body.guided) this.park(d);
    }
  }

  /** Send some of them home. @param share that stays */
  thin(share: number) {
    this.most = Math.ceil(this.drivers.length * share);
  }

  private park(d: Driver) {
    d.to = -1;
    d.body.guided = true;
    d.body.velocity.set(0, 0, 0);
    d.body.spin.set(0, 0, 0);
    d.body.go.set(0, 0, 0);
    d.body.position.set(0, -500 - d.slot * 10, 0);
  }

  /** How far to the right of the middle one can drive from one place to another; 0 if the way is blocked. Looked at once. */
  private laneOf(a: number, b: number) {
    const key = a * 65536 + b;
    const known = this.checked.get(key);
    if (known !== undefined) return known;
    const { x, z } = this.roads;
    const { town, near } = this;
    const [dx, dz] = [x[b] - x[a], z[b] - z[a]];
    const l = Math.hypot(dx, dz) || 1;
    const [ux, uz] = [dx / l, dz / l];
    let lane = 0;
    for (const off of [1.9, 1.3, 0.6]) {
      let clear = true;
      for (let s = Math.min(3, l / 2); s <= l && clear; s += 3) {
        const px = x[a] + ux * s - uz * off, pz = z[a] + uz * s + ux * off;
        if (!town.road(px - uz * 0.95, pz + ux * 0.95) || !town.road(px + uz * 0.95, pz - ux * 0.95)) { clear = false; break; }
        for (const o of town.obstacles.nearInto(px, pz, 1.7, near)) if (!(o instanceof Driven) && !o.broken && o.position.y > town.heightAt(px, pz) - 1) {
          const ox = o.position.x - px, oz = o.position.z - pz;
          if (Math.abs(ox * uz - oz * ux) < 1.05 + Math.min(o.hx, o.hz) && Math.abs(ox * ux + oz * uz) < 2.5 + Math.max(o.hx, o.hz)) { clear = false; break; }
        }
      }
      // Too narrow for two: one way, along the direction the street is drawn in
      if (clear) { lane = off < 1 && a > b ? 0 : off; break; }
    }
    this.checked.set(key, lane);
    return lane;
  }

  private choose(from: number, at: number) {
    const { x, z, next } = this.roads;
    const h = Math.atan2(x[at] - x[from], z[at] - z[from]);
    let best = -1, most = 0;
    for (const k of next[at]) {
      if (k === from || !this.laneOf(at, k)) continue;
      const turn = Math.abs(Math.atan2(Math.sin(Math.atan2(x[k] - x[at], z[k] - z[at]) - h), Math.cos(Math.atan2(x[k] - x[at], z[k] - z[at]) - h)));
      if (turn > 2.1) continue;
      // Rather not into a dead end
      const on = next[k].some((o) => o !== at && this.laneOf(k, o) > 0);
      const w = Math.random() * (1.3 - 0.4 * turn) * (on ? 1 : 0.02);
      if (w > most) { most = w; best = k; }
    }
    return best;
  }

  /** Let one join in, somewhere it will not be seen to appear */
  private enter(d: Driver, px: number, pz: number, ahead: number) {
    const { x, z, next } = this.roads;
    for (let t = 0; t < 12; t++) {
      const a = Math.floor(Math.random() * x.length);
      const away = Math.hypot(x[a] - px, z[a] - pz);
      if (away < NEAR || away > FAR - 20) continue;
      const side = Math.abs(Math.atan2(Math.sin(Math.atan2(x[a] - px, z[a] - pz) - ahead), Math.cos(Math.atan2(x[a] - px, z[a] - pz) - ahead)));
      if (side < 0.9 && away < 140) continue;
      const b = next[a][Math.floor(Math.random() * next[a].length)];
      const lane = b === undefined ? 0 : this.laneOf(a, b);
      if (!lane) continue;
      const h = Math.atan2(x[b] - x[a], z[b] - z[a]);
      const [sx, sz] = [x[a] - Math.cos(h) * lane, z[a] + Math.sin(h) * lane];
      if (this.drivers.some((o) => o !== d && o.to >= 0 && Math.hypot(o.x - sx, o.z - sz) < 14)) continue;
      Object.assign(d, { from: a, to: b, then: this.choose(a, b), lane, x: sx, z: sz, heading: h, pitch: 0, speed: 7, hurry: 0.8 + Math.random() * 0.45, waited: 0, bold: 0, stuck: 0 });
      d.body.position.set(sx, this.town.heightAt(sx, sz) + d.body.hy, sz);
      d.body.guided = true;
      d.body.jolt = 0;
      d.body.velocity.set(0, 0, 0);
      d.body.spin.set(0, 0, 0);
      return;
    }
  }

  private drive(d: Driver, dt: number, px: number, pz: number, vx: number, vz: number) {
    const { x, z } = this.roads;
    const [ax, az, bx, bz] = [x[d.from], z[d.from], x[d.to], z[d.to]];
    const l = Math.hypot(bx - ax, bz - az) || 1;
    const [ux, uz] = [(bx - ax) / l, (bz - az) / l];
    const along = (d.x - ax) * ux + (d.z - az) * uz;
    const left = l - along;
    // Steer for a spot some way on, around the corner if that is near
    const reach = 3.2 + d.speed * 0.45;
    let [tx, tz] = [ax + ux * (along + reach) - uz * d.lane, az + uz * (along + reach) + ux * d.lane];
    let bend = 0;
    if (d.then >= 0) {
      const [cx, cz] = [x[d.then], z[d.then]];
      const k = Math.hypot(cx - bx, cz - bz) || 1;
      const [wx, wz] = [(cx - bx) / k, (cz - bz) / k];
      bend = Math.acos(Math.max(-1, Math.min(1, ux * wx + uz * wz)));
      if (left < reach) {
        const lane = this.laneOf(d.to, d.then) || d.lane;
        tx = bx + wx * (reach - left) - wz * lane;
        tz = bz + wz * (reach - left) + wx * lane;
      }
      if (left < 1.2) {
        const passed = d.to;
        d.from = passed;
        d.to = d.then;
        d.lane = this.laneOf(d.from, d.to) || d.lane;
        d.then = this.choose(d.from, d.to);
      }
    }
    const want = Math.atan2(tx - d.x, tz - d.z);
    const off = Math.atan2(Math.sin(want - d.heading), Math.cos(want - d.heading));
    const curve = Math.max(-0.21, Math.min(0.21, (2 * Math.sin(off)) / reach));
    d.heading += curve * d.speed * dt;

    // Slower for corners, and at the end of the road
    let fast = 11.5 * d.hurry / (1 + 9 * Math.abs(curve));
    if (d.then < 0) fast = Math.min(fast, Math.sqrt(Math.max(0, left - 3) * 4));
    else fast = Math.min(fast, Math.sqrt((11.5 / (1 + 2.4 * bend)) ** 2 + Math.max(0, left - 4) * 4));
    const [s, c] = [Math.sin(d.heading), Math.cos(d.heading)];
    const stop = 1.5 + d.speed * d.speed * 0.13;
    let blocked = false;
    const look = (ox: number, oz: number, ov: number, wide: number) => {
      const [rx, rz] = [ox - d.x, oz - d.z];
      const front = rx * s + rz * c, side = Math.abs(rx * c - rz * s - curve * front * front * 0.5);
      if (front < 0.5 || front > stop + 6 || side > wide) return false;
      fast = Math.min(fast, Math.max(0, Math.max(0, ov) + (front - 5.6) * 0.9));
      return true;
    };
    if (look(px, pz, vx * s + vz * c, 1.95) && d.speed < 1.5) {
      blocked = true;
      if (d.waited > 2.2 && this.sinceHonk > 4) { this.honk = Math.hypot(px - d.x, pz - d.z); this.sinceHonk = -Math.random() * 3; }
    }
    d.bold = d.waited > 2.5 + d.slot ? 5 : d.bold - dt;
    if (d.bold > 0) d.waited = 0;
    for (const o of this.drivers) if (o !== d && o.to >= 0 && (d.bold <= 0 || Math.cos(o.heading - d.heading) > 0.8) && look(o.x, o.z, o.speed * Math.cos(o.heading - d.heading), 1.5)) blocked = true;
    d.waited = blocked && d.speed < 1 ? d.waited + dt : Math.max(0, d.waited - dt * 2);
    // Turning round takes the whole width of the road
    const room = Math.hypot(px - d.x, pz - d.z);
    if (Math.abs(off) > 0.8 && room > 6.5) fast = Math.max(fast, 2.6);
    d.stuck = d.speed < 0.5 ? d.stuck + dt : 0;
    if (d.stuck > 6 + d.slot && room > 9 && this.laneOf(d.to, d.from) && along > 4) {
      d.lane = this.laneOf(d.to, d.from);
      [d.from, d.to] = [d.to, d.from];
      d.then = this.choose(d.from, d.to);
      d.stuck = 0;
    }
    const change = Math.max(-7.5 * dt, Math.min(2.4 * dt, fast - d.speed));
    d.speed = Math.max(0, d.speed + change);
    d.brakes += ((change < -1.2 * dt || d.speed < 0.3 ? 1 : 0) - d.brakes) * Math.min(1, dt * 14);

    const { body } = d;
    d.x += s * d.speed * dt;
    d.z += c * d.speed * dt;
    const front = this.town.heightAt(d.x + s * 1.35, d.z + c * 1.35), rear = this.town.heightAt(d.x - s * 1.35, d.z - c * 1.35);
    const pitch = Math.atan2(rear - front, 2.7);
    d.pitch += (pitch + d.brakes * 0.012 * Math.min(1, d.speed) - d.pitch) * Math.min(1, dt * 9);
    body.rotation.setFromEuler(this.e.set(d.pitch, d.heading, curve * d.speed * 0.05));
    // Between two frames the physics carries it on at this speed
    body.position.set(d.x, (front + rear) / 2 + body.hy, d.z);
    body.go.set(s * d.speed, 0, c * d.speed);
    body.velocity.copy(body.go);
    body.syncTransform();
    if (!body.awake) body.awake = true;
  }

  update(dt: number, car: THREE.Vector3, v: THREE.Vector3) {
    if (dt <= 0) return;
    this.sinceHonk += dt;
    const ahead = Math.atan2(v.x, v.z);
    const lamps = this.lamps.array as Float32Array;
    let entered = false;
    for (let i = 0; i < this.drivers.length; i++) {
      const d = this.drivers[i];
      const { body } = d;
      const away = d.to < 0 ? Infinity : Math.hypot(body.position.x - car.x, body.position.z - car.z);
      if (away > FAR + (body.guided ? 0 : 40) || (body.guided && away > 40 && ((d.then < 0 && d.speed < 0.2) || d.stuck > 8))) {
        if (d.to >= 0) this.park(d);
        // One a frame is quick enough
        if (!entered && i < this.most) { this.enter(d, car.x, car.z, ahead); entered = true; }
      } else if (body.guided) this.drive(d, dt, car.x, car.z, v.x, v.z);
      else d.brakes = 0;
      const { mesh, slot } = d;
      this.m.makeRotationFromQuaternion(body.rotation).setPosition(this.v.set(0, -body.hy, 0).applyQuaternion(body.rotation).add(body.position));
      this.m.toArray(mesh.instanceMatrix.array, slot * 16);
      (mesh.geometry.attributes.aBrake as THREE.InstancedBufferAttribute).array[slot] = d.brakes;
      lamps[i * 4] = body.position.x;
      lamps[i * 4 + 1] = body.guided ? body.position.y - body.hy : -900;
      lamps[i * 4 + 2] = body.position.z;
      lamps[i * 4 + 3] = d.heading;
    }
    for (const o of this.group.children) if ((o as THREE.InstancedMesh).isInstancedMesh) {
      const mesh = o as THREE.InstancedMesh;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.geometry.attributes.aBrake.needsUpdate = true;
    }
    this.beams.visible = CLIMATE.uNight.value > 0.1;
    this.lamps.needsUpdate = true;
  }

  dispose() {
    for (const o of this.group.children) {
      (o as THREE.Mesh).geometry.dispose();
      (o as THREE.InstancedMesh).dispose?.();
    }
    this.beams.material.dispose();
    for (const m of this.materials) m.dispose();
  }
}
