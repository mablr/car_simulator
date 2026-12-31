import type { Vector3 } from 'three';

/**
 * The way of a small thing through the air, which slows it in proportion to its speed. That has an exact solution, the same
 * one the graphics card uses for whatever is launched once and then left alone (ballistic.ts).
 */

export const G = 9.81;

/** Into a row of numbers and out of it. As three.js does it, but its own ways are used with every kind of row, which makes each of them slow. */
export function put(v: { x: number; y: number; z: number }, row: Float64Array, at: number) {
  row[at] = v.x; row[at + 1] = v.y; row[at + 2] = v.z;
}
export const taken = (out: Vector3, row: Float64Array, at: number) => out.set(row[at], row[at + 1], row[at + 2]);

type HeightAt = (x: number, z: number) => number;

/** Air that stands still */
const CALM = { x: 0, y: 0, z: 0 };
type Way = Readonly<typeof CALM>;

/** Where it is after `t` s. @param air how fast the air slows it, 1/s, more than 0 @param wind where that air goes itself, m/s */
export function flownTo(at: Vector3, v: Vector3, air: number, t: number, out: Vector3, wind: Way = CALM) {
  const share = (1 - Math.exp(-air * t)) / air, fall = wind.y - G / air, { x, z } = wind;
  return out.set(at.x + x * t + (v.x - x) * share, at.y + fall * t + (v.y - fall) * share, at.z + z * t + (v.z - z) * share);
}

/** And how fast it is by then */
export function flownAt(v: Vector3, air: number, t: number, out: Vector3, wind: Way = CALM) {
  const left = Math.exp(-air * t), fall = wind.y - G / air, { x, z } = wind;
  return out.set(x + (v.x - x) * left, fall + (v.y - fall) * left, z + (v.z - z) * left);
}

/** Time of the last `landing`, s, and the ground there */
export const LANDED = { t: 0, x: 0, z: 0, ground: 0, slopeX: 0, slopeZ: 0 };

/**
 * When and where it comes down. How high the ground is there depends on where that is.
 * @param lift height of its middle as it lies there, m
 * @returns the s it takes, and `LANDED`; `Infinity` if rising air carries it off
 */
export function landing(at: Vector3, v: Vector3, air: number, lift: number, heightAt: HeightAt, wind: Way = CALM) {
  const fall = wind.y - G / air;
  let floor = heightAt(at.x, at.z) + lift;
  const y = Math.max(at.y, floor);
  let t = 0, x = at.x, z = at.z;
  if (fall > -0.05) {
    // Rising air bears it: it only comes down if it is flung there before that has caught it
    const turns = v.y < 0 ? Math.log((v.y - fall) / Math.min(-fall, -1e-3)) / air : 0;
    if (!(y + fall * turns + ((v.y - fall) * (1 - Math.exp(-air * turns))) / air < floor)) return (LANDED.t = Infinity);
  }
  // From one try to the next the ground is taken to go on rising or falling as it did so far: on an even slope the second try is right already
  let tried = 0, rises = 0, best = Infinity, lands = 0, ground = floor;
  const reach = () => {
    const out = (1 - Math.exp(-air * t)) / air;
    x = at.x + wind.x * t + (v.x - wind.x) * out;
    z = at.z + wind.z * t + (v.z - wind.z) * out;
  };
  for (let round = 0; round < 5; round++) {
    // Ground under it at the start, were it even all the way
    const from = floor - rises * tried, off = v.y - rises;
    t = Math.max(0, (off + Math.sqrt(Math.max(off * off + 2 * G * (y - from), 0))) / G);
    for (let k = 0; k < 4; k++) {
      const left = Math.exp(-air * t), speed = fall + (v.y - fall) * left - rises;
      if (speed > -0.05) break;
      t = Math.max(0, t - (y + fall * t + ((v.y - fall) * (1 - left)) / air - from - rises * t) / speed);
    }
    reach();
    const there = heightAt(x, z) + lift, missed = Math.abs(there - from - rises * t);
    rises = Math.abs(t - tried) > 1e-3 ? (there - floor) / (t - tried) : 0;
    floor = there;
    tried = t;
    if (missed < best) { best = missed; lands = t; ground = there; }
    if (missed < 0.004) break;
  }
  // Rough ground may have led it astray in the end
  if (lands !== t) { t = lands; reach(); }
  LANDED.t = t;
  LANDED.x = x;
  LANDED.z = z;
  LANDED.ground = ground - lift;
  const steep = (h: number) => Math.min(1.5, Math.max(-1.5, (h - LANDED.ground) * 5));
  LANDED.slopeX = steep(heightAt(x + 0.2, z));
  LANDED.slopeZ = steep(heightAt(x, z + 0.2));
  return t;
}

/**
 * As `landing`, but over crests that stand in the way: whatever flies flat would go through the top of them.
 * @param within s, if it is known to end before
 */
export function landingOver(at: Vector3, v: Vector3, air: number, lift: number, heightAt: HeightAt, within = Infinity) {
  const t = landing(at, v, air, lift, heightAt), end = Math.min(t, within);
  const looks = Math.min(14, Math.ceil(((Math.abs(v.x) + Math.abs(v.z)) * end) / 0.5));
  const fall = -G / air;
  const over = (s: number) => {
    const out = (1 - Math.exp(-air * s)) / air;
    LANDED.x = at.x + v.x * out;
    LANDED.z = at.z + v.z * out;
    return at.y + fall * s + (v.y - fall) * out - lift - (LANDED.ground = heightAt(LANDED.x, LANDED.z));
  };
  const { x, z, ground } = LANDED;
  // It may start a little too low, but not go on down
  let was = 0, above = false;
  for (let k = 1; k <= looks; k++) {
    const s = (end * k) / looks, high = over(s);
    if (high >= -0.004) { was = s; above = true; continue; }
    if (!above && was === 0 && over(0) < 0) return hillside(was, heightAt);
    let into = s;
    for (let n = 0; n < 7; n++) {
      const mid = (was + into) / 2;
      if (over(mid) < 0) into = mid; else was = mid;
    }
    over(was);
    return hillside(was, heightAt);
  }
  LANDED.x = x; LANDED.z = z; LANDED.ground = ground;
  return t;
}
function hillside(t: number, heightAt: HeightAt) {
  const { x, z, ground } = LANDED, steep = (h: number) => Math.min(1.5, Math.max(-1.5, (h - ground) * 5));
  LANDED.slopeX = steep(heightAt(x + 0.2, z));
  LANDED.slopeZ = steep(heightAt(x, z + 0.2));
  return (LANDED.t = t);
}

/** What `rebound` needs to know: which way the surface faces and how fast it moves itself */
export interface Struck {
  readonly normal: Vector3;
  readonly velocity: Vector3;
}

/**
 * How something goes on after hitting a surface that moves: it gives back part of the speed it came in with, and is dragged
 * along by it as far as friction can, but never faster than the surface goes.
 * @param v its velocity in the world, replaced by the new one
 * @param bounce share of the speed into the surface that it leaves with
 * @param grip friction: 0.3 for a stone on paint, near 1 on rubber
 * @returns how hard it struck, m/s
 */
export function rebound(v: Vector3, { normal: n, velocity: s }: Struck, bounce: number, grip: number) {
  const x = v.x - s.x, y = v.y - s.y, z = v.z - s.z;
  const into = -(x * n.x + y * n.y + z * n.z);
  if (into <= 0) return 0;
  const ax = x + n.x * into, ay = y + n.y * into, az = z + n.z * into;
  const along = Math.sqrt(ax * ax + ay * ay + az * az);
  // Two sevenths of its slip is what it takes until a ball rolls
  const left = along > 1e-6 ? 1 - Math.min((grip * (1 + bounce) * into) / along, 2 / 7) : 1;
  const out = bounce * into;
  v.set(s.x + ax * left + n.x * out, s.y + ay * left + n.y * out, s.z + az * left + n.z * out);
  return into;
}
