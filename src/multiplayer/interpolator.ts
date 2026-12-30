import * as THREE from 'three';
import { createEmptyNetState, type CarNetState } from './protocol';

export const INTERP_DELAY_MS = 85;
export const MAX_INTERP_DELAY_MS = 185;
export const MAX_EXTRAP_MS = 220;
export const TELEPORT_DIST_SQ = 18 * 18;

const BUFFER_CAPACITY = 20;
const EXTRAP_DAMP_RATE = 3;
const MAX_YAW_RATE = 2.5;
const DELAY_SLEW_MS_PER_MS = 0.04; // 40 ms/s smooth jitter-buffer adaptation
const TWO_PI = Math.PI * 2;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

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

function wrapAngle(a: number): number {
  let diff = a % TWO_PI;
  if (diff > Math.PI) diff -= TWO_PI;
  else if (diff < -Math.PI) diff += TWO_PI;
  return diff;
}

function lerpAngle(a: number, b: number, u: number): number {
  return a + wrapAngle(b - a) * u;
}

function headingFromState(s: CarNetState): number {
  return Math.atan2(
    2 * (s.qx * s.qz + s.qw * s.qy),
    1 - 2 * (s.qx * s.qx + s.qy * s.qy),
  );
}

function clampTangent(vDt: number, chord: number): number {
  const limit = Math.abs(chord) * 3.0 + 0.5;
  if (vDt > limit) return limit;
  if (vDt < -limit) return -limit;
  return vDt;
}

/**
 * Zero-allocation snapshot buffer with sender-clock de-jittering, adaptive jitter
 * buffering, monotone-safe cubic Hermite position interpolation, shortest-arc
 * quaternion slerp, speed-aware teleport snapping, and curve-following damped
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

  private hasClockSync = false;
  private clockOffsetMs = 0;
  private lastSourceMs = -Infinity;
  private jitterMs = 0;
  private currentDelayMs = INTERP_DELAY_MS;
  private lastSampleNowMs = -Infinity;

  private readonly qA = new THREE.Quaternion();
  private readonly qB = new THREE.Quaternion();
  private readonly qOut = new THREE.Quaternion();
  private readonly qYaw = new THREE.Quaternion();

  private slotAt(index: number): CarNetState {
    return this.slots[(this.head + index) % BUFFER_CAPACITY];
  }

  get delayMs(): number {
    return this.currentDelayMs;
  }

  push(state: CarNetState, arrivalMs: number, sourceTimeMs?: number): void {
    let sampleT = arrivalMs;
    const useClockSync =
      typeof sourceTimeMs === 'number' && Number.isFinite(sourceTimeMs);

    if (useClockSync) {
      if (this.hasClockSync && sourceTimeMs < this.lastSourceMs) {
        return;
      }

      const rawOffset = arrivalMs - sourceTimeMs;
      if (!this.hasClockSync || Math.abs(rawOffset - this.clockOffsetMs) > 2000) {
        this.clockOffsetMs = rawOffset;
        this.hasClockSync = true;
        this.jitterMs = 0;
      } else {
        const dev = Math.abs(rawOffset - this.clockOffsetMs);
        this.jitterMs += (dev - this.jitterMs) * (dev > this.jitterMs ? 0.25 : 0.05);
        // Track minimum one-way latency quickly while resisting delayed-packet spikes
        const alpha = rawOffset < this.clockOffsetMs ? 0.25 : 0.025;
        this.clockOffsetMs += (rawOffset - this.clockOffsetMs) * alpha;
      }

      if (this.count > 0 && sourceTimeMs === this.lastSourceMs) {
        const prev = this.slotAt(this.count - 1);
        copyState(state, prev, prev.t);
        return;
      }

      this.lastSourceMs = sourceTimeMs;
      sampleT = sourceTimeMs + this.clockOffsetMs;
    }

    if (this.count > 0) {
      const prev = this.slotAt(this.count - 1);

      if (useClockSync) {
        if (sampleT <= prev.t) {
          sampleT = prev.t + 1;
        }
      } else {
        if (sampleT < prev.t) return;
        if (sampleT === prev.t) {
          copyState(state, prev, sampleT);
          return;
        }
      }

      const dx = state.x - prev.x;
      const dy = state.y - prev.y;
      const dz = state.z - prev.z;
      const dtSec = Math.max(0.04, Math.min(1.0, (sampleT - prev.t) * 0.001));
      const maxSpeed = Math.max(
        Math.hypot(prev.vx, prev.vy, prev.vz),
        Math.hypot(state.vx, state.vy, state.vz),
      );
      const maxReasonable = Math.max(18, maxSpeed * dtSec * 1.8 + 8);

      if (dx * dx + dy * dy + dz * dz > maxReasonable * maxReasonable) {
        this.head = 0;
        this.count = 1;
        if (useClockSync) {
          this.clockOffsetMs = arrivalMs - sourceTimeMs;
          this.jitterMs = 0;
          sampleT = arrivalMs;
        }
        copyState(state, this.slots[0], sampleT);
        return;
      }
    }

    if (this.count < BUFFER_CAPACITY) {
      const dst = this.slots[(this.head + this.count) % BUFFER_CAPACITY];
      copyState(state, dst, sampleT);
      this.count++;
    } else {
      const dst = this.slots[this.head];
      copyState(state, dst, sampleT);
      this.head = (this.head + 1) % BUFFER_CAPACITY;
    }
  }

  sample(nowMs: number, out: CarNetState): boolean {
    if (this.count === 0) return false;

    if (this.hasClockSync) {
      const targetDelay = Math.min(
        MAX_INTERP_DELAY_MS,
        Math.max(INTERP_DELAY_MS, INTERP_DELAY_MS + this.jitterMs * 1.8),
      );
      const dtMs =
        this.lastSampleNowMs > -Infinity
          ? Math.max(0, Math.min(100, nowMs - this.lastSampleNowMs))
          : 0;
      const maxStep = DELAY_SLEW_MS_PER_MS * dtMs;
      const diff = targetDelay - this.currentDelayMs;
      if (Math.abs(diff) <= maxStep) {
        this.currentDelayMs = targetDelay;
      } else {
        this.currentDelayMs += Math.sign(diff) * maxStep;
      }
    } else {
      this.currentDelayMs = INTERP_DELAY_MS;
    }
    this.lastSampleNowMs = nowMs;

    const renderT = nowMs - this.currentDelayMs;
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

      let yawRate = 0;
      if (this.count >= 2 && extraSec > 0) {
        const prev = this.slotAt(this.count - 2);
        const spanSec = (latest.t - prev.t) * 0.001;
        if (spanSec > 0.005 && spanSec < 0.5) {
          const dh = wrapAngle(headingFromState(latest) - headingFromState(prev));
          yawRate = Math.max(-MAX_YAW_RATE, Math.min(MAX_YAW_RATE, dh / spanSec));
        }
      }

      if (Math.abs(yawRate) > 1e-4) {
        const dYaw = yawRate * dispScale;
        const halfCos = Math.cos(dYaw * 0.5);
        const halfSin = Math.sin(dYaw * 0.5);
        const avgVx = latest.vx * halfCos + latest.vz * halfSin;
        const avgVz = -latest.vx * halfSin + latest.vz * halfCos;

        out.x = latest.x + avgVx * dispScale;
        out.y = latest.y + latest.vy * dispScale;
        out.z = latest.z + avgVz * dispScale;

        const fullCos = Math.cos(dYaw);
        const fullSin = Math.sin(dYaw);
        out.vx = (latest.vx * fullCos + latest.vz * fullSin) * damp;
        out.vy = latest.vy * damp;
        out.vz = (-latest.vx * fullSin + latest.vz * fullCos) * damp;

        this.qA.set(latest.qx, latest.qy, latest.qz, latest.qw);
        if (this.qA.lengthSq() > 1e-12) this.qA.normalize();
        else this.qA.identity();
        this.qYaw.setFromAxisAngle(UP_AXIS, dYaw);
        this.qOut.multiplyQuaternions(this.qYaw, this.qA).normalize();
        out.qx = this.qOut.x;
        out.qy = this.qOut.y;
        out.qz = this.qOut.z;
        out.qw = this.qOut.w;
      } else {
        out.x = latest.x + latest.vx * dispScale;
        out.y = latest.y + latest.vy * dispScale;
        out.z = latest.z + latest.vz * dispScale;
        out.vx = latest.vx * damp;
        out.vy = latest.vy * damp;
        out.vz = latest.vz * damp;
      }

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

    // Cubic Hermite basis functions with overshoot-clamped tangents
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;

    const m0x = clampTangent(a.vx * dtSec, b.x - a.x);
    const m1x = clampTangent(b.vx * dtSec, b.x - a.x);
    const m0y = clampTangent(a.vy * dtSec, b.y - a.y);
    const m1y = clampTangent(b.vy * dtSec, b.y - a.y);
    const m0z = clampTangent(a.vz * dtSec, b.z - a.z);
    const m1z = clampTangent(b.vz * dtSec, b.z - a.z);

    out.t = renderT;
    out.x = h00 * a.x + h10 * m0x + h01 * b.x + h11 * m1x;
    out.y = h00 * a.y + h10 * m0y + h01 * b.y + h11 * m1y;
    out.z = h00 * a.z + h10 * m0z + h01 * b.z + h11 * m1z;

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
    this.hasClockSync = false;
    this.clockOffsetMs = 0;
    this.lastSourceMs = -Infinity;
    this.jitterMs = 0;
    this.currentDelayMs = INTERP_DELAY_MS;
    this.lastSampleNowMs = -Infinity;
  }
}
