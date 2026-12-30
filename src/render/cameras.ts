import * as THREE from 'three';
import { isF1Car } from '../physics/carSpec';
import { createGroundSample, type Ground } from '../physics/ground';
import type { Obstacle } from '../physics/obstacles';
import type { Vehicle } from '../physics/vehicle';
import { EYE } from './interior';
import { CAR_LAYER } from './nearShadow';

export const VIEWS = { chase: 'Behind', cockpit: 'Cockpit', hood: 'Bonnet', wheel: 'Front wheel' } as const;
export type View = keyof typeof VIEWS;
const VIEW_LIST = Object.keys(VIEWS) as View[];

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Seconds of driving after letting go before the view swings back */
const RETURN_DELAY = 1.2;

/**
 * The chase camera always belongs behind the car. Dragging only adds an offset to that,
 * which fades out again when you drive on.
 */
export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(58, 1, 0.1, 10000);
  view: View = 'chase';
  /** Number of the take: a new one begins whenever the camera is put somewhere else instead of moving there */
  take = 0;
  /** Mouse look, radians away from the normal view */
  readonly look = { yaw: 0, pitch: 0 };
  private held = false;
  /** Mouse or fingers on the picture, and where they were last */
  private readonly pointers = new Map<number, [x: number, y: number]>();
  /** True once a second pointer joins so multi-touch pinches or stray fingers never whip orbit */
  private multiTouch = false;
  private tapDown?: { id: number; x: number; y: number; at: number };
  private lastTap = { x: 0, y: 0, at: 0 };
  private released = 0;
  private returning = false;
  private zoom = 1;
  private heading = 0;
  private turnRate = 0;
  private height = 0;
  private lag = 0;
  private distance = 5.5;
  /** How hard a crash still shakes the picture, and the time in that shake */
  private jolt = 0;
  private joltTime = 0;
  /** The driver's head gives way to the forces, and looks into bends */
  private readonly head = { x: 0, z: 0, turn: 0 };
  /** Driver eye position in car axes with y = 0 on the road */
  private eye: readonly [number, number, number];

  // Reusable scratch objects (zero per-frame allocations)
  private readonly fwd = new THREE.Vector3();
  private readonly focus = new THREE.Vector3();
  private readonly awayVec = new THREE.Vector3();
  private readonly probePt = new THREE.Vector3();
  private readonly probeNormal = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpLook = new THREE.Vector3();
  private readonly groundSample = createGroundSample();
  private readonly nearBuf: Obstacle[] = [];
  private readonly wallsBuf: Obstacle[] = [];

  constructor(
    canvas: Pick<HTMLElement, 'addEventListener' | 'setPointerCapture'>,
    eye: readonly [number, number, number] = EYE,
  ) {
    this.eye = eye;
    this.camera.layers.enable(CAR_LAYER);
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic or already ended */ }
      this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (this.pointers.size > 1) {
        this.multiTouch = true;
        this.tapDown = undefined;
      } else if (e.pointerType === 'touch') {
        this.tapDown = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() };
      }
      this.hold(true);
    });
    canvas.addEventListener('pointermove', (e) => {
      const from = this.pointers.get(e.pointerId);
      if (!from || !this.held) return;
      const before = this.spread();
      const dx = e.clientX - from[0];
      const dy = e.clientY - from[1];
      from[0] = e.clientX;
      from[1] = e.clientY;
      if (this.tapDown && this.tapDown.id === e.pointerId && Math.hypot(e.clientX - this.tapDown.x, e.clientY - this.tapDown.y) > 18) {
        this.tapDown = undefined;
      }
      if (this.pointers.size > 1) {
        // Ignore multi-touch pointers for orbit; allow smooth 2-finger pinch zoom only
        if (before > 0) {
          const after = this.spread();
          if (after > 0) this.scale(THREE.MathUtils.clamp(before / after, 0.8, 1.25));
        }
        return;
      }
      if (this.multiTouch) return;
      this.drag(dx, dy);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      canvas.addEventListener(type, (e) => {
        if (!this.pointers.delete(e.pointerId)) return;
        if (type === 'pointerup' && this.tapDown && this.tapDown.id === e.pointerId && !this.multiTouch) {
          const now = performance.now();
          const moved = Math.hypot(e.clientX - this.tapDown.x, e.clientY - this.tapDown.y);
          if (moved <= 18 && now - this.tapDown.at < 260) {
            if (now - this.lastTap.at < 320 && Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) < 48) {
              this.lastTap.at = 0;
              this.tapDown = undefined;
              this.recentre();
              return;
            }
            this.lastTap = { x: e.clientX, y: e.clientY, at: now };
          }
        }
        if (this.tapDown?.id === e.pointerId) this.tapDown = undefined;
        if (this.pointers.size === 0) {
          this.multiTouch = false;
          this.hold(false);
        } else {
          this.hold(true);
        }
      });
    }
    canvas.addEventListener('dblclick', () => this.recentre());
    canvas.addEventListener('wheel', (e) => {
      this.scale(1 + e.deltaY * 0.001);
    }, { passive: true });
  }

  /** Distance between two fingers, 0 with any other number */
  private spread() {
    if (this.pointers.size !== 2) return 0;
    const it = this.pointers.values();
    const a = it.next().value!;
    const b = it.next().value!;
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  }

  private scale(by: number) {
    this.zoom = THREE.MathUtils.clamp(this.zoom * by, 0.65, 5);
  }

  /** True while the view is turned away from its normal place */
  get away() {
    return Math.abs(this.look.yaw) + Math.abs(this.look.pitch) > 0.05;
  }

  hold(on: boolean) {
    this.held = on;
    this.released = 0;
    if (on) this.returning = false;
  }

  drag(dx: number, dy: number) {
    if (this.view === 'wheel') {
      this.view = 'chase';
      this.take++;
    }
    this.look.yaw = wrap(this.look.yaw - dx * 0.006);
    this.look.pitch = THREE.MathUtils.clamp(this.look.pitch + dy * 0.004, -0.25, 1.15);
  }

  recentre() {
    this.held = false;
    this.returning = true;
  }

  /** Clear active touch/mouse drag state (e.g. when the tab goes into the background). */
  release() {
    this.pointers.clear();
    this.multiTouch = false;
    this.tapDown = undefined;
    this.hold(false);
  }

  next() {
    this.show(VIEW_LIST[(VIEW_LIST.indexOf(this.view) + 1) % VIEW_LIST.length]);
  }

  show(view: View) {
    this.view = view;
    this.take++;
    this.look.yaw = this.look.pitch = 0;
  }

  /** Set driver eye position (car axes, y = 0 on the road) for cockpit view */
  setEye(eye: readonly [number, number, number]) {
    this.eye = eye;
  }

  /** Jump straight to the normal view */
  snap(car: Vehicle) {
    const f = this.fwd.set(0, 0, 1).applyQuaternion(car.orientation);
    this.heading = Math.atan2(f.x, f.z);
    this.turnRate = this.lag = this.jolt = 0;
    this.height = car.position.y;
    this.distance = isF1Car(car.spec) ? 5.15 : 5.5;
    this.look.yaw = this.look.pitch = 0;
    this.take++;
  }

  private settleLook(car: Vehicle, dt: number) {
    if (this.held) return;
    if (car.speed > 2) this.released += dt;
    if (this.released > RETURN_DELAY) this.returning = true;
    if (!this.returning) return;
    const keep = Math.exp(-3.5 * dt);
    this.look.yaw *= keep;
    this.look.pitch *= keep;
    if (Math.abs(this.look.yaw) + Math.abs(this.look.pitch) < 0.002) {
      this.look.yaw = this.look.pitch = 0;
      this.returning = false;
    }
  }

  /** Swing round behind the car like a damped spring: prompt, but never abrupt */
  private follow(car: Vehicle, dt: number) {
    const f = this.fwd.set(0, 0, 1).applyQuaternion(car.orientation);
    let target = this.heading;
    if (Math.hypot(f.x, f.z) > 0.3) {
      target = Math.atan2(f.x, f.z);
      // Lean towards the direction of travel, so a slide shows as a slide
      const weight = 0.35 * THREE.MathUtils.smoothstep(car.forwardSpeed, 4, 12);
      if (weight) target += weight * wrap(Math.atan2(car.velocity.x, car.velocity.z) - target);
    }
    const stiffness = 8;
    const error = wrap(this.heading - target);
    const step = (this.turnRate + stiffness * error) * dt;
    const decay = Math.exp(-stiffness * dt);
    this.heading = target + (error + step) * decay;
    this.turnRate = (this.turnRate - stiffness * step) * decay;

    // Kerbs and bumps should shake the car, not the picture
    const rise = car.position.y - this.height;
    this.height = Math.abs(rise) > 1.5 ? car.position.y : this.height + rise * (1 - Math.exp(-9 * dt));
  }

  /** How far the camera can back away before it meets a wall */
  private clearance(car: Vehicle, from: THREE.Vector3, away: THREE.Vector3, wanted: number) {
    const near = car.obstacles.nearInto(from.x, from.z, wanted + 0.5, this.nearBuf);
    const walls = this.wallsBuf;
    let wallCount = 0;
    for (let i = 0; i < near.length; i++) {
      const o = near[i];
      if (!o.movable && o.shape.kind === 'box') walls[wallCount++] = o;
    }
    if (wallCount === 0) return wanted;
    const p = this.probePt;
    const normal = this.probeNormal;
    for (let d = 1.5; d < wanted + 0.3; d += 0.25) {
      p.copy(from).addScaledVector(away, d);
      for (let i = 0; i < wallCount; i++) {
        if (walls[i].probe(p, normal) > 0) return Math.max(1.5, d - 0.4);
      }
    }
    return wanted;
  }

  /** A crash jolts the camera, from a hard knock at 4 g to a wall at full speed */
  crash(g: number) {
    if (g > 4) this.jolt = Math.max(this.jolt, THREE.MathUtils.clamp(g / 30, 0.25, 1.2));
  }

  /** Dies away within half a second */
  private shake(dt: number) {
    if (!this.jolt || !(dt > 0)) return;
    this.joltTime += dt * 44;
    const t = this.joltTime;
    const amount = this.jolt ** 2 * (this.view === 'chase' ? 1 : 0.45);
    const cam = this.camera;
    cam.translateX((Math.sin(t * 1.13) * 0.65 + Math.sin(t * 2.71 + 1.1) * 0.35) * 0.13 * amount);
    cam.translateY((Math.sin(t * 1.47 + 2.3) * 0.6 + Math.cos(t * 3.17) * 0.4) * 0.1 * amount);
    cam.rotateZ(Math.sin(t * 1.83 + 0.7) * 0.014 * amount);
    this.jolt = Math.max(0, this.jolt - dt * 2.6);
  }

  private toWorld(car: Vehicle, x: number, y: number, z: number, out: THREE.Vector3) {
    return out.set(x, y, z).applyQuaternion(car.orientation).add(car.position);
  }

  update(car: Vehicle, dt: number) {
    const cam = this.camera;
    const { look } = this;
    const speed = car.speed;
    const isRb19 = isF1Car(car.spec);
    let fov = 58;
    cam.up.set(0, 1, 0);
    this.settleLook(car, dt);
    this.follow(car, dt);

    if (this.view === 'cockpit') {
      const { clamp, smoothstep } = THREE.MathUtils;
      const { head } = this;
      const settle = 1 - Math.exp(-7 * dt);
      head.x += (clamp(-car.acceleration.x * 0.0035, -0.045, 0.045) - head.x) * settle;
      head.z += (clamp(-car.acceleration.z * 0.003, -0.03, 0.04) - head.z) * settle;
      head.turn += (((car.wheels[0].steerAngle + car.wheels[1].steerAngle) / 2) * 0.35 * smoothstep(car.forwardSpeed, 1, 10) - head.turn) * settle;
      const [ex, ey, ez] = this.eye;
      const x = ex + head.x;
      const y = ey - car.spec.cgHeight;
      const z = ez + head.z;
      const yaw = clamp(look.yaw + head.turn, -2.2, 2.2);
      const pitch = clamp((isRb19 ? -0.09 : -0.1) - look.pitch, -0.9, 0.5);
      cam.position.copy(this.toWorld(car, x, y, z, this.tmpPos));
      cam.up.applyQuaternion(car.orientation);
      cam.lookAt(this.toWorld(car, x + Math.sin(yaw) * Math.cos(pitch), y + Math.sin(pitch), z + Math.cos(yaw) * Math.cos(pitch), this.tmpLook));
      fov = isRb19 ? 66 : 62;
    } else if (this.view === 'hood') {
      const hy = isRb19 ? 1.12 - car.spec.cgHeight : 0.66;
      const hz = isRb19 ? -0.22 : 0.9;
      cam.position.copy(this.toWorld(car, 0, hy, hz, this.tmpPos));
      cam.up.applyQuaternion(car.orientation);
      const tilt = (isRb19 ? -0.045 : -0.02) - look.pitch * 0.6;
      cam.lookAt(this.toWorld(car, Math.sin(look.yaw) * 12, hy + Math.tan(tilt) * 12, hz + Math.cos(look.yaw) * 12, this.tmpLook));
      fov = 66;
    } else if (this.view === 'wheel') {
      // Suspension watching: fixed to the body beside the front wheel
      cam.position.copy(this.toWorld(car, 2.5, 0.05, 2.9, this.tmpPos));
      cam.up.applyQuaternion(car.orientation);
      cam.lookAt(this.toWorld(car, 0.5, -0.12, 0.7, this.tmpLook));
      fov = 50;
    } else {
      this.lag += (THREE.MathUtils.clamp(car.acceleration.z * 0.045, -0.5, 0.5) - this.lag) * (1 - Math.exp(-4 * dt));
      const angle = this.heading + look.yaw;
      const lift = THREE.MathUtils.clamp((isRb19 ? 0.2 : 0.24) + look.pitch, 0.02, 1.4);
      const cosLift = Math.cos(lift);
      const focus = this.focus.set(car.position.x, this.height + (isRb19 ? 0.22 : 0.1), car.position.z);
      const away = this.awayVec.set(-Math.sin(angle) * cosLift, Math.sin(lift), -Math.cos(angle) * cosLift);
      const wanted = ((isRb19 ? 5.15 : 5.5) + this.lag + speed * 0.008) * this.zoom;
      const clear = this.clearance(car, focus, away, wanted);
      // Come in at once when a wall is in the way, ease back out
      this.distance = clear < wanted && clear < this.distance ? clear : this.distance + (clear - this.distance) * (1 - Math.exp(-5 * dt));
      cam.position.copy(focus).addScaledVector(away, this.distance);
      const ground = car.ground as Ground & { heightAt?: (x: number, z: number) => number };
      const groundH = ground.heightAt
        ? ground.heightAt(cam.position.x, cam.position.z)
        : car.ground.sample(cam.position.x, cam.position.z, this.groundSample).height;
      if (cam.position.y < groundH + 0.3) cam.position.y = groundH + 0.3;
      // Look past the nose from behind, but at the car itself from the side or above
      const ahead = 3 * Math.max(0, Math.cos(look.yaw)) * (1 - THREE.MathUtils.smoothstep(lift, 0.4, 1));
      cam.lookAt(focus.x + Math.sin(this.heading) * ahead, focus.y + (isRb19 ? 0.26 : 0.35), focus.z + Math.cos(this.heading) * ahead);
      fov = 58 + Math.min(speed * 0.2, 14);
    }
    this.shake(dt);
    // On an upright phone, see enough of the road to either side
    if (cam.aspect < 1) fov = Math.max(fov, (2 * Math.atan(0.4 / cam.aspect) * 180) / Math.PI);
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}
