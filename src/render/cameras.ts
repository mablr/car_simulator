import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';

export const VIEWS = { chase: 'Behind', hood: 'Bonnet', wheel: 'Front wheel' } as const;
export type View = keyof typeof VIEWS;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Seconds of driving after letting go before the view swings back */
const RETURN_DELAY = 1.2;

/**
 * The chase camera always belongs behind the car. Dragging only adds an offset to that,
 * which fades out again when you drive on.
 */
export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(58, 1, 0.1, 6000);
  view: View = 'chase';
  /** Mouse look, radians away from the normal view */
  readonly look = { yaw: 0, pitch: 0 };
  private held = false;
  /** Mouse or fingers on the picture, and where they were last */
  private readonly pointers = new Map<number, [x: number, y: number]>();
  private released = 0;
  private returning = false;
  private zoom = 1;
  private heading = 0;
  private turnRate = 0;
  private height = 0;
  private lag = 0;
  private distance = 5.5;

  constructor(canvas: Pick<HTMLElement, 'addEventListener' | 'setPointerCapture'>) {
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      this.hold(true);
    });
    canvas.addEventListener('pointermove', (e) => {
      const from = this.pointers.get(e.pointerId);
      if (!from || !this.held) return;
      const before = this.spread();
      const [dx, dy] = [e.clientX - from[0], e.clientY - from[1]];
      this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (before) this.scale(before / (this.spread() || before)); // two fingers pinch
      else this.drag(dx, dy);
    });
    for (const type of ['pointerup', 'pointercancel'] as const) {
      canvas.addEventListener(type, (e) => {
        this.pointers.delete(e.pointerId);
        this.hold(this.pointers.size > 0);
      });
    }
    canvas.addEventListener('dblclick', () => this.recentre());
    canvas.addEventListener('wheel', (e) => {
      this.scale(1 + e.deltaY * 0.001);
    }, { passive: true });
  }

  /** Distance between two fingers, 0 with any other number */
  private spread() {
    const [a, b] = this.pointers.values();
    return this.pointers.size === 2 ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0;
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
    if (this.view === 'wheel') this.view = 'chase';
    this.look.yaw = wrap(this.look.yaw - dx * 0.006);
    this.look.pitch = THREE.MathUtils.clamp(this.look.pitch + dy * 0.004, -0.25, 1.15);
  }

  recentre() {
    this.held = false;
    this.returning = true;
  }

  next() {
    const views = Object.keys(VIEWS) as View[];
    this.show(views[(views.indexOf(this.view) + 1) % views.length]);
  }

  show(view: View) {
    this.view = view;
    this.look.yaw = this.look.pitch = 0;
  }

  /** Jump straight to the normal view */
  snap(car: Vehicle) {
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(car.orientation);
    this.heading = Math.atan2(f.x, f.z);
    this.turnRate = this.lag = 0;
    this.height = car.position.y;
    this.distance = 5.5;
    this.look.yaw = this.look.pitch = 0;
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
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(car.orientation);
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
    const p = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const walls = car.obstacles.near(from, wanted + 0.5).filter((o) => !o.movable && o.shape.kind === 'box');
    for (let d = 1.5; d < wanted + 0.3; d += 0.25) {
      p.copy(from).addScaledVector(away, d);
      if (walls.some((o) => o.probe(p, normal) > 0)) return Math.max(1.5, d - 0.4);
    }
    return wanted;
  }

  update(car: Vehicle, dt: number) {
    const cam = this.camera;
    const { look } = this;
    const local = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(car.orientation).add(car.position);
    const speed = car.speed;
    let fov = 58;
    cam.up.set(0, 1, 0);
    this.settleLook(car, dt);
    this.follow(car, dt);

    if (this.view === 'hood') {
      cam.position.copy(local(0, 0.66, 0.9));
      cam.up.applyQuaternion(car.orientation);
      const tilt = -0.02 - look.pitch * 0.6;
      cam.lookAt(local(Math.sin(look.yaw) * 12, 0.66 + Math.tan(tilt) * 12, 0.9 + Math.cos(look.yaw) * 12));
      fov = 66;
    } else if (this.view === 'wheel') {
      // Suspension watching: fixed to the body beside the front wheel
      cam.position.copy(local(2.5, 0.05, 2.9));
      cam.up.applyQuaternion(car.orientation);
      cam.lookAt(local(0.5, -0.12, 0.7));
      fov = 50;
    } else {
      this.lag += (THREE.MathUtils.clamp(car.acceleration.z * 0.045, -0.5, 0.5) - this.lag) * (1 - Math.exp(-4 * dt));
      const angle = this.heading + look.yaw;
      const lift = THREE.MathUtils.clamp(0.24 + look.pitch, 0.02, 1.4);
      const focus = new THREE.Vector3(car.position.x, this.height + 0.1, car.position.z);
      const away = new THREE.Vector3(-Math.sin(angle) * Math.cos(lift), Math.sin(lift), -Math.cos(angle) * Math.cos(lift));
      const wanted = (5.5 + this.lag + speed * 0.008) * this.zoom;
      const clear = this.clearance(car, focus, away, wanted);
      // Come in at once when a wall is in the way, ease back out
      this.distance = clear < wanted && clear < this.distance ? clear : this.distance + (clear - this.distance) * (1 - Math.exp(-5 * dt));
      cam.position.copy(focus).addScaledVector(away, this.distance);
      cam.position.y = Math.max(cam.position.y, car.ground.sample(cam.position.x, cam.position.z).height + 0.3);
      // Look past the nose from behind, but at the car itself from the side or above
      const ahead = 3 * Math.max(0, Math.cos(look.yaw)) * (1 - THREE.MathUtils.smoothstep(lift, 0.4, 1));
      cam.lookAt(focus.x + Math.sin(this.heading) * ahead, focus.y + 0.35, focus.z + Math.cos(this.heading) * ahead);
      fov = 58 + Math.min(speed * 0.2, 14);
    }
    // On an upright phone, see enough of the road to either side
    if (cam.aspect < 1) fov = Math.max(fov, (2 * Math.atan(0.4 / cam.aspect) * 180) / Math.PI);
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}
