import * as THREE from 'three';
import { createGroundSample } from '../physics/ground';
import type { Obstacle } from '../physics/obstacles';
import type { Vehicle } from '../physics/vehicle';

export const VIEWS = { chase: 'Behind', hood: 'Bonnet', wheel: 'Front wheel' } as const;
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

  // Dynamic action camera state (zero per-frame allocations)
  private fovSmooth = 58;
  private boostSmooth = 0;
  private driftSmooth = 0;
  private shakeTrauma = 0;
  private shakeTime = 0;
  private landingShakeCooldown = 0;
  private prevBoosting = false;
  private prevBackfire = 0;

  // Reusable scratch objects (zero per-frame allocations)
  private readonly fwd = new THREE.Vector3();
  private readonly focus = new THREE.Vector3();
  private readonly awayVec = new THREE.Vector3();
  private readonly probePt = new THREE.Vector3();
  private readonly probeNormal = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpLook = new THREE.Vector3();
  private readonly shakeRight = new THREE.Vector3();
  private readonly shakeUp = new THREE.Vector3();
  private readonly groundSample = createGroundSample();
  private readonly nearBuf: Obstacle[] = [];
  private readonly wallsBuf: Obstacle[] = [];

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
      const dx = e.clientX - from[0];
      const dy = e.clientY - from[1];
      from[0] = e.clientX;
      from[1] = e.clientY;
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
    if (this.view === 'wheel') this.view = 'chase';
    this.look.yaw = wrap(this.look.yaw - dx * 0.006);
    this.look.pitch = THREE.MathUtils.clamp(this.look.pitch + dy * 0.004, -0.25, 1.15);
  }

  recentre() {
    this.held = false;
    this.returning = true;
  }

  next() {
    this.show(VIEW_LIST[(VIEW_LIST.indexOf(this.view) + 1) % VIEW_LIST.length]);
  }

  show(view: View) {
    this.view = view;
    this.look.yaw = this.look.pitch = 0;
  }

  /** Trigger damped zero-alloc procedural camera punch (crashes, landings, backfires, nitro ignition). */
  addShake(intensity: number): void {
    if (!(intensity > 0)) return;
    const clamped = THREE.MathUtils.clamp(intensity, 0, 1.5);
    this.shakeTrauma = Math.min(1.5, Math.max(this.shakeTrauma, clamped) + Math.min(clamped, 0.35) * 0.25);
  }

  /** Jump straight to the normal view */
  snap(car: Vehicle) {
    const f = this.fwd.set(0, 0, 1).applyQuaternion(car.orientation);
    this.heading = Math.atan2(f.x, f.z);
    this.turnRate = this.lag = 0;
    this.height = car.position.y;
    this.distance = car.spec.mass > 1600 ? 7.2 : 5.85;
    this.look.yaw = this.look.pitch = 0;
    this.boostSmooth = 0;
    this.driftSmooth = 0;
    this.shakeTrauma = 0;
    this.landingShakeCooldown = 0;
    this.prevBoosting = false;
    this.prevBackfire = 0;
    this.fovSmooth = this.view === 'hood' ? 66 : this.view === 'wheel' ? 50 : 58;
    if (Math.abs(this.camera.fov - this.fovSmooth) > 0.02) {
      this.camera.fov = this.fovSmooth;
      this.camera.updateProjectionMatrix();
    }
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
    const driftRaw = THREE.MathUtils.clamp(car.driftIntensity, 0, 1);
    if (dt > 0) {
      this.driftSmooth += (driftRaw - this.driftSmooth) * (1 - Math.exp(-5.5 * dt));
      if (this.driftSmooth < 0.001 && driftRaw === 0) this.driftSmooth = 0;
    } else {
      this.driftSmooth = driftRaw;
    }

    const f = this.fwd.set(0, 0, 1).applyQuaternion(car.orientation);
    let target = this.heading;
    if (Math.hypot(f.x, f.z) > 0.3) {
      target = Math.atan2(f.x, f.z);
      // Lean towards the direction of travel, blending extra yaw during drifts so the car's
      // gleaming flank, cyan rims, and Akira tail-light ribbons frame cinematically while sliding
      const driftBlend = 0.35 + 0.26 * this.driftSmooth;
      const weight = driftBlend * THREE.MathUtils.smoothstep(car.forwardSpeed, 4, 12);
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

  private toWorld(car: Vehicle, x: number, y: number, z: number, out: THREE.Vector3) {
    return out.set(x, y, z).applyQuaternion(car.orientation).add(car.position);
  }

  update(car: Vehicle, dt: number) {
    const cam = this.camera;
    const { look } = this;
    const speed = car.speed;
    const boosting = car.boosting;
    const backfire = car.backfire;
    const landingImpact = car.lastLandingImpact;

    // Smooth nitro surge factor (snappy attack, graceful release)
    const boostTarget = boosting ? 1 : 0;
    if (dt > 0) {
      const boostRate = boosting ? 6.2 : 3.4;
      this.boostSmooth += (boostTarget - this.boostSmooth) * (1 - Math.exp(-boostRate * dt));
      if (this.boostSmooth < 0.001 && !boosting) this.boostSmooth = 0;
    } else {
      this.boostSmooth = boostTarget;
    }

    // Automatic tactile micro-shake triggers (zero cost when idle)
    if (dt > 0) {
      if (this.landingShakeCooldown > 0) this.landingShakeCooldown = Math.max(0, this.landingShakeCooldown - dt);
      if (boosting && !this.prevBoosting) this.addShake(0.32);
      if (backfire > 0.32 && this.prevBackfire <= 0.32) this.addShake(0.16 * Math.min(backfire, 1));
      if (landingImpact > 3.5 && this.landingShakeCooldown <= 0) {
        this.addShake(THREE.MathUtils.clamp((landingImpact - 3.0) / 9.5, 0.28, 0.95));
        this.landingShakeCooldown = 0.35;
      }
      if (car.crash.frameG > 3.5) {
        this.addShake(THREE.MathUtils.clamp(car.crash.frameG / 30, 0.22, 1.1));
      }
    }
    this.prevBoosting = boosting;
    this.prevBackfire = backfire;

    let targetFov = 58;
    cam.up.set(0, 1, 0);
    this.settleLook(car, dt);
    this.follow(car, dt);

    if (this.view === 'hood') {
      cam.position.copy(this.toWorld(car, 0, 0.66, 0.9, this.tmpPos));
      cam.up.applyQuaternion(car.orientation);
      const tilt = -0.02 - look.pitch * 0.6;
      cam.lookAt(this.toWorld(car, Math.sin(look.yaw) * 12, 0.66 + Math.tan(tilt) * 12, 0.9 + Math.cos(look.yaw) * 12, this.tmpLook));
      targetFov = 66 + Math.min(speed * 0.08, 5) + this.boostSmooth * 5;
    } else if (this.view === 'wheel') {
      // Suspension watching: fixed to the body beside the front wheel
      cam.position.copy(this.toWorld(car, 2.5, 0.05, 2.9, this.tmpPos));
      cam.up.applyQuaternion(car.orientation);
      cam.lookAt(this.toWorld(car, 0.5, -0.12, 0.7, this.tmpLook));
      targetFov = 50;
    } else {
      const isSuv = car.spec.mass > 1600;
      const baseDist = isSuv ? 7.2 : 5.85;
      const baseLift = isSuv ? 0.27 : 0.24;
      this.lag += (THREE.MathUtils.clamp(car.acceleration.z * 0.045, -0.5, 0.5) - this.lag) * (1 - Math.exp(-4 * dt));
      const angle = this.heading + look.yaw;
      const lift = THREE.MathUtils.clamp(baseLift + look.pitch, 0.02, 1.4);
      const cosLift = Math.cos(lift);
      const focus = this.focus.set(car.position.x, this.height + (isSuv ? 0.34 : 0.14), car.position.z);
      const away = this.awayVec.set(-Math.sin(angle) * cosLift, Math.sin(lift), -Math.cos(angle) * cosLift);
      const wanted = (baseDist + this.lag + speed * 0.008 + this.boostSmooth * 0.42 + this.driftSmooth * 0.35) * this.zoom;
      const clear = this.clearance(car, focus, away, wanted);
      // Come in at once when a wall is in the way, ease back out
      this.distance = clear < wanted && clear < this.distance ? clear : this.distance + (clear - this.distance) * (1 - Math.exp(-5 * dt));
      cam.position.copy(focus).addScaledVector(away, this.distance);
      const groundH = car.ground.sample(cam.position.x, cam.position.z, this.groundSample).height;
      if (cam.position.y < groundH + 0.3) cam.position.y = groundH + 0.3;
      // Look past the nose from behind, but at the car itself from the side or above
      const ahead = 3 * Math.max(0, Math.cos(look.yaw)) * (1 - THREE.MathUtils.smoothstep(lift, 0.4, 1));
      cam.lookAt(focus.x + Math.sin(this.heading) * ahead, focus.y + (isSuv ? 0.08 : 0.20), focus.z + Math.cos(this.heading) * ahead);

      // Speed & Nitro FOV Surge: 58 deg at rest -> ~68 deg at 220 km/h -> 76 deg during Nitro Boost
      const speedFov = 58 + Math.min(speed * 0.164, 13.0);
      const nitroFov = Math.max(speedFov + 5.5, 76.0);
      targetFov = THREE.MathUtils.lerp(speedFov, nitroFov, this.boostSmooth);
    }

    // Damped zero-alloc procedural micro-shake (active only on impact/landing/backfire/nitro)
    const boostRumble = this.boostSmooth > 0.02 && speed > 12 ? 0.13 * this.boostSmooth * THREE.MathUtils.clamp(speed / 45, 0.25, 1) : 0;
    const trauma = this.shakeTrauma > boostRumble ? this.shakeTrauma : boostRumble;
    if (trauma > 0.001) {
      if (dt > 0) this.shakeTime += dt * 44;
      const t = this.shakeTime;
      const amp = trauma * trauma;
      this.shakeRight.set(1, 0, 0).applyQuaternion(cam.quaternion);
      this.shakeUp.set(0, 1, 0).applyQuaternion(cam.quaternion);
      const sx = (Math.sin(t * 1.13) * 0.65 + Math.sin(t * 2.71 + 1.1) * 0.35) * 0.13 * amp;
      const sy = (Math.sin(t * 1.47 + 2.3) * 0.6 + Math.cos(t * 3.17) * 0.4) * 0.1 * amp;
      cam.position.addScaledVector(this.shakeRight, sx).addScaledVector(this.shakeUp, sy);
      cam.rotateZ(Math.sin(t * 1.83 + 0.7) * 0.014 * amp);
    }
    if (dt > 0 && this.shakeTrauma > 0) {
      this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.6);
      if (this.shakeTrauma < 0.001) this.shakeTrauma = 0;
    }

    // Smooth FOV tracking (immediate on dt===0; zero projection matrix rebuilds when settled)
    if (dt > 0) {
      this.fovSmooth += (targetFov - this.fovSmooth) * (1 - Math.exp(-7.5 * dt));
      if (Math.abs(targetFov - this.fovSmooth) < 0.005) this.fovSmooth = targetFov;
    } else {
      this.fovSmooth = targetFov;
    }
    let fov = this.fovSmooth;

    // On an upright phone, see enough of the road to either side
    if (cam.aspect < 1) fov = Math.max(fov, (2 * Math.atan(0.4 / cam.aspect) * 180) / Math.PI);
    if (Math.abs(cam.fov - fov) > 0.02) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}
