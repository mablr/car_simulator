import * as THREE from 'three';
import { createEmptyNetState, type CarNetState } from './protocol';

export const INTERP_DELAY_MS = 85;
export const MAX_EXTRAP_MS = 220;
export const TELEPORT_DIST_SQ = 18 * 18;

const BUFFER_CAPACITY = 12;
const EXTRAP_DAMP_RATE = 3;
const TWO_PI = Math.PI * 2;

function copyState(src: CarNetState, dst: CarNetState, t: number): void {
  dst.t = t;
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z;
  dst.qx = src.qx;
  dst.qy = src.qy;
  dst.qz = src.qz;
  dst.qw = src.qw;
  dst.vx = src.vx;
  dst.vy = src.vy;
  dst.vz = src.vz;
  dst.steer = src.steer;
  dst.spin = src.spin;
  dst.speed = src.speed;
  dst.brake = src.brake;
  dst.rev = src.rev;
  dst.lamps = src.lamps;
  dst.onDirt = src.onDirt;
  dst.slip = src.slip;
}

function lerpAngle(a: number, b: number, u: number): number {
  let diff = (b - a) % TWO_PI;
  if (diff > Math.PI) diff -= TWO_PI;
  else if (diff < -Math.PI) diff += TWO_PI;
  return a + diff * u;
}

/**
 * Zero-allocation snapshot buffer with cubic Hermite position interpolation,
 * shortest-arc quaternion slerp, teleport snapping, and exponentially damped
 * dead-reckoning.
 */
export class CarInterpolator {
  static readonly INTERP_DELAY_MS = INTERP_DELAY_MS;
  static readonly MAX_EXTRAP_MS = MAX_EXTRAP_MS;
  static readonly TELEPORT_DIST_SQ = TELEPORT_DIST_SQ;

  private readonly slots: CarNetState[] = Array.from(
    { length: BUFFER_CAPACITY },
    () => createEmptyNetState(),
  );
  private head = 0;
  private count = 0;

  private readonly qA = new THREE.Quaternion();
  private readonly qB = new THREE.Quaternion();
  private readonly qOut = new THREE.Quaternion();

  private slotAt(index: number): CarNetState {
    return this.slots[(this.head + index) % BUFFER_CAPACITY];
  }

  push(state: CarNetState, arrivalMs: number): void {
    if (this.count > 0) {
      const prev = this.slotAt(this.count - 1);
      const dx = state.x - prev.x;
      const dy = state.y - prev.y;
      const dz = state.z - prev.z;

      if (dx * dx + dy * dy + dz * dz > TELEPORT_DIST_SQ) {
        this.head = 0;
        this.count = 1;
        copyState(state, this.slots[0], arrivalMs);
        return;
      }

      if (arrivalMs < prev.t) return;

      if (arrivalMs === prev.t) {
        copyState(state, prev, arrivalMs);
        return;
      }
    }

    if (this.count < BUFFER_CAPACITY) {
      const dst = this.slots[(this.head + this.count) % BUFFER_CAPACITY];
      copyState(state, dst, arrivalMs);
      this.count++;
    } else {
      const dst = this.slots[this.head];
      copyState(state, dst, arrivalMs);
      this.head = (this.head + 1) % BUFFER_CAPACITY;
    }
  }

  sample(nowMs: number, out: CarNetState): boolean {
    if (this.count === 0) return false;

    const renderT = nowMs - INTERP_DELAY_MS;
    const first = this.slotAt(0);

    if (renderT <= first.t) {
      copyState(first, out, first.t);
      return true;
    }

    const latest = this.slotAt(this.count - 1);
    if (renderT >= latest.t) {
      const extraMs = Math.min(renderT - latest.t, MAX_EXTRAP_MS);
      const extraSec = extraMs * 0.001;
      const damp = Math.exp(-EXTRAP_DAMP_RATE * extraSec);
      const dispScale = (1 - damp) / EXTRAP_DAMP_RATE;

      copyState(latest, out, latest.t + extraMs);
      out.x = latest.x + latest.vx * dispScale;
      out.y = latest.y + latest.vy * dispScale;
      out.z = latest.z + latest.vz * dispScale;
      out.vx = latest.vx * damp;
      out.vy = latest.vy * damp;
      out.vz = latest.vz * damp;
      out.speed = latest.speed * damp;
      return true;
    }

    // Find bracket [a, b] such that a.t <= renderT <= b.t
    let a = first;
    let b = latest;
    for (let i = 0; i < this.count - 1; i++) {
      const cur = this.slotAt(i);
      const next = this.slotAt(i + 1);
      if (cur.t <= renderT && renderT <= next.t) {
        a = cur;
        b = next;
        break;
      }
    }

    const spanMs = b.t - a.t;
    if (spanMs <= 1e-6) {
      copyState(b, out, renderT);
      return true;
    }

    const u = (renderT - a.t) / spanMs;
    const u2 = u * u;
    const u3 = u2 * u;
    const dtSec = spanMs * 0.001;

    // Cubic Hermite basis functions
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;

    out.t = renderT;
    out.x = h00 * a.x + h10 * (a.vx * dtSec) + h01 * b.x + h11 * (b.vx * dtSec);
    out.y = h00 * a.y + h10 * (a.vy * dtSec) + h01 * b.y + h11 * (b.vy * dtSec);
    out.z = h00 * a.z + h10 * (a.vz * dtSec) + h01 * b.z + h11 * (b.vz * dtSec);

    // Shortest-arc quaternion slerp using preallocated scratch quaternions
    this.qA.set(a.qx, a.qy, a.qz, a.qw);
    if (this.qA.lengthSq() > 1e-12) this.qA.normalize();
    else this.qA.identity();

    this.qB.set(b.qx, b.qy, b.qz, b.qw);
    if (this.qB.lengthSq() > 1e-12) this.qB.normalize();
    else this.qB.identity();

    this.qOut.slerpQuaternions(this.qA, this.qB, u);
    out.qx = this.qOut.x;
    out.qy = this.qOut.y;
    out.qz = this.qOut.z;
    out.qw = this.qOut.w;

    // Linear interpolation for velocities & continuous controls
    out.vx = a.vx + (b.vx - a.vx) * u;
    out.vy = a.vy + (b.vy - a.vy) * u;
    out.vz = a.vz + (b.vz - a.vz) * u;
    out.steer = a.steer + (b.steer - a.steer) * u;
    out.spin = lerpAngle(a.spin, b.spin, u);
    out.speed = a.speed + (b.speed - a.speed) * u;
    out.brake = a.brake + (b.brake - a.brake) * u;
    out.slip = a.slip + (b.slip - a.slip) * u;

    // Discrete flags from target snapshot b
    out.rev = b.rev;
    out.lamps = b.lamps;
    out.onDirt = b.onDirt;

    return true;
  }

  reset(): void {
    this.head = 0;
    this.count = 0;
  }
}
