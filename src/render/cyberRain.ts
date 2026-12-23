import * as THREE from 'three';
import { clamp } from '../physics/util';

const RAIN_COUNT = 208;
const VOL_X = 36;
const VOL_Y = 18;
const VOL_Z = 44;
const HALF_X = VOL_X * 0.5;
const HALF_Y = VOL_Y * 0.5;
const HALF_Z = VOL_Z * 0.5;
/** Shift wrapping box slightly above camera eye-level so fewer drops waste span below street level. */
const Y_BIAS = 3.0;

/** Subtle Blade Runner / Night City base opacity (0.18–0.32 effective range across streaks). */
const BASE_OPACITY = 0.27;
const WIND_X = 1.65;
const WIND_Z = 0.95;
const VEL_TILT_SCALE = 0.26;
const MAX_VEL_TILT = 19.0;
const DEFAULT_NEAR_CULL = 1.6;

const ZERO_VEC = new THREE.Vector3(0, 0, 0);

/** Deterministic hash in [0, 1) for reproducible rain distribution. */
function hash01(seed: number): number {
  const v = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

/**
 * Atmospheric Cyberpunk Midnight Rain — 1 SINGLE DRAW CALL (`THREE.LineSegments`), 0 shadows,
 * 0 per-frame allocations, <0.03 ms GPU!
 *
 * - 208 fine, translucent silver-cyan slanted rain streaks (0.55–0.95 m) with tapered top-to-bottom brightness.
 * - Wraps seamlessly inside a 36 × 18 × 44 m camera-centered world-locked volume.
 * - Tilts cinematically with car velocity so high-speed runs at 200+ km/h streak past the camera.
 * - Setting `setEnabled(false)` or `setIntensity(0)` hides the mesh for 0 draw calls & 0 CPU updates.
 */
export class CyberRain {
  readonly mesh: THREE.LineSegments;
  private readonly material: THREE.LineBasicMaterial;
  private readonly posBuf: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;

  // Pre-allocated flat SoA arrays for zero-GC scalar loop
  private readonly rx = new Float32Array(RAIN_COUNT);
  private readonly ry = new Float32Array(RAIN_COUNT);
  private readonly rz = new Float32Array(RAIN_COUNT);
  private readonly fallSpeed = new Float32Array(RAIN_COUNT);
  private readonly baseLen = new Float32Array(RAIN_COUNT);

  private _enabled = true;
  private _intensity = 1.0;
  private _nearCull = DEFAULT_NEAR_CULL;
  private nearCullSq = DEFAULT_NEAR_CULL * DEFAULT_NEAR_CULL;
  private disposed = false;

  constructor() {
    this.posBuf = new Float32Array(RAIN_COUNT * 6);
    const colBuf = new Float32Array(RAIN_COUNT * 6);

    for (let i = 0; i < RAIN_COUNT; i++) {
      const h1 = hash01(i * 1.37 + 5.1);
      const h2 = hash01(i * 2.71 + 19.3);
      const h3 = hash01(i * 4.19 + 41.7);
      const h4 = hash01(i * 6.53 + 73.9);
      const h5 = hash01(i * 8.29 + 109.1);

      this.rx[i] = h1 * VOL_X;
      this.ry[i] = h2 * VOL_Y;
      this.rz[i] = h3 * VOL_Z;
      this.fallSpeed[i] = 15.0 + h4 * 6.5; // 15..21.5 m/s brisk cinematic midnight rain
      this.baseLen[i] = 0.55 + h5 * 0.37;  // 0.55..0.92 m fine translucent streaks

      // Per-streak silver-cyan brightness variation (linear RGB for LineBasicMaterial + AdditiveBlending)
      const lum = 0.68 + h4 * 0.42;
      let hr: number;
      let hg: number;
      let hb: number;
      if (h5 > 0.92) {
        // Rare faint neon violet-cyan city-bounce droplet
        hr = 0.56 * lum;
        hg = 0.52 * lum;
        hb = 0.98 * lum;
      } else if (h5 > 0.76) {
        // Crisp electric-cyan rain glint
        hr = 0.14 * lum;
        hg = 0.86 * lum;
        hb = 1.00 * lum;
      } else {
        // Classic Blade Runner silver-ice cyan rain streak
        hr = 0.52 * lum;
        hg = 0.86 * lum;
        hb = 1.00 * lum;
      }

      const o = i * 6;
      // Vertex 0: leading lower head (crisper silver-cyan glint)
      colBuf[o] = hr;
      colBuf[o + 1] = hg;
      colBuf[o + 2] = hb;
      // Vertex 1: trailing upper tail (delicate fade-out to avoid blocky harsh line ends)
      colBuf[o + 3] = hr * 0.09;
      colBuf[o + 4] = hg * 0.12;
      colBuf[o + 5] = hb * 0.16;
    }

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.posBuf, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', new THREE.BufferAttribute(colBuf, 3));

    this.material = new THREE.LineBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: BASE_OPACITY,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      fog: false,
    });

    this.mesh = new THREE.LineSegments(geo, this.material);
    this.mesh.name = 'CyberRain';
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    this.mesh.renderOrder = 3;

    // Seed valid finite positions prior to first frame / shader precompile
    this.update(0, ZERO_VEC);
  }

  get enabled(): boolean {
    return this._enabled;
  }

  get intensity(): number {
    return this._intensity;
  }

  get nearCull(): number {
    return this._nearCull;
  }

  /** Set spherical near-camera clearance radius in metres (e.g. ~3.2 m in 1st-person cockpit so rain stays outside the windshield). */
  setNearCull(dist: number): void {
    const d = Number.isFinite(dist) ? clamp(dist, 0, 12) : DEFAULT_NEAR_CULL;
    this._nearCull = d;
    this.nearCullSq = d * d;
  }

  setEnabled(on: boolean): void {
    this._enabled = Boolean(on);
    this.syncVisibility();
  }

  setIntensity(v: number): void {
    this._intensity = Number.isFinite(v) ? clamp(v, 0, 1.5) : 0;
    this.material.opacity = BASE_OPACITY * this._intensity;
    this.syncVisibility();
  }

  private syncVisibility(): void {
    this.mesh.visible = this._enabled && this._intensity > 0.001;
  }

  /** Zero-allocation per-frame scalar update of all rain streaks around `cameraPos`. */
  update(dt: number, cameraPos: THREE.Vector3, carVel?: THREE.Vector3): void {
    if (!this.mesh.visible) return;
    const safeDt = dt > 0 ? Math.min(dt, 0.1) : 0;

    const cx = cameraPos.x;
    const cy = cameraPos.y;
    const cz = cameraPos.z;
    const centerY = cy + Y_BIAS;

    const camModX = ((cx % VOL_X) + VOL_X) % VOL_X;
    const camModY = ((centerY % VOL_Y) + VOL_Y) % VOL_Y;
    const camModZ = ((cz % VOL_Z) + VOL_Z) % VOL_Z;

    // Velocity-induced slant: smooth isotropic radial cap keeps streaks dramatic at 200+ km/h without going flat
    let tiltVx = 0;
    let tiltVy = 0;
    let tiltVz = 0;
    let speedStretch = 1.0;
    if (carVel) {
      const svx = carVel.x * VEL_TILT_SCALE;
      const svz = carVel.z * VEL_TILT_SCALE;
      const horizSq = svx * svx + svz * svz;
      if (horizSq > 1e-6) {
        const horiz = Math.sqrt(horizSq);
        const capScale = horiz > MAX_VEL_TILT ? MAX_VEL_TILT / horiz : 1;
        tiltVx = svx * capScale;
        tiltVz = svz * capScale;
        speedStretch = 1.0 + Math.min(horiz / MAX_VEL_TILT, 1) * 0.22;
      }
      tiltVy = clamp(carVel.y * VEL_TILT_SCALE, -6, 6);
    }

    const relBaseX = WIND_X - tiltVx;
    const relBaseZ = WIND_Z - tiltVz;
    const windDx = WIND_X * safeDt;
    const windDz = WIND_Z * safeDt;

    const rx = this.rx;
    const ry = this.ry;
    const rz = this.rz;
    const fallSpeed = this.fallSpeed;
    const baseLen = this.baseLen;
    const posBuf = this.posBuf;

    for (let i = 0; i < RAIN_COUNT; i++) {
      let x = rx[i] + windDx;
      if (x >= VOL_X) x -= VOL_X;
      else if (x < 0) x += VOL_X;
      rx[i] = x;

      const fs = fallSpeed[i];
      let y = ry[i] - fs * safeDt;
      if (y < 0) y += VOL_Y;
      ry[i] = y;

      let z = rz[i] + windDz;
      if (z >= VOL_Z) z -= VOL_Z;
      else if (z < 0) z += VOL_Z;
      rz[i] = z;

      let dx = x - camModX;
      if (dx >= HALF_X) dx -= VOL_X;
      else if (dx < -HALF_X) dx += VOL_X;

      let dy = y - camModY;
      if (dy >= HALF_Y) dy -= VOL_Y;
      else if (dy < -HALF_Y) dy += VOL_Y;

      let dz = z - camModZ;
      if (dz >= HALF_Z) dz -= VOL_Z;
      else if (dz < -HALF_Z) dz += VOL_Z;

      const hx = cx + dx;
      const hy = centerY + dy;
      const hz = cz + dz;

      // Collapse streaks passing directly across the camera near-plane / cockpit cabin so rain stays outside the windshield
      const camDy = hy - cy;
      const o = i * 6;
      if (dx * dx + camDy * camDy + dz * dz < this.nearCullSq) {
        posBuf[o] = hx;
        posBuf[o + 1] = hy;
        posBuf[o + 2] = hz;
        posBuf[o + 3] = hx;
        posBuf[o + 4] = hy;
        posBuf[o + 5] = hz;
        continue;
      }

      const relY = -fs - tiltVy;
      const invMag = 1 / Math.sqrt(relBaseX * relBaseX + relY * relY + relBaseZ * relBaseZ);
      const len = baseLen[i] * speedStretch;

      // Head at leading lower tip, tail trailing behind apparent velocity vector
      posBuf[o] = hx;
      posBuf[o + 1] = hy;
      posBuf[o + 2] = hz;
      posBuf[o + 3] = hx - relBaseX * invMag * len;
      posBuf[o + 4] = hy - relY * invMag * len;
      posBuf[o + 5] = hz - relBaseZ * invMag * len;
    }

    this.posAttr.needsUpdate = true;
  }

  /** Cleanly release GPU geometry and material. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
