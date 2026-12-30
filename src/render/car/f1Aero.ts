import * as THREE from 'three';
import type { Point } from '../surface';
import { ensureIndexed } from './atlas';

/**
 * Builds a sleek, wind-tunnel-profiled oval carbon suspension arm / wishbone leg / pushrod
 * bridging exact 3D points `from` and `to`.
 */
export function aeroRod(from: [number, number, number], to: [number, number, number], height = 0.015, chord = 0.036): THREE.BufferGeometry {
  const p0 = new THREE.Vector3(...from);
  const p1 = new THREE.Vector3(...to);
  const dir = p1.clone().sub(p0);
  const len = dir.length();
  if (len < 1e-4) return ensureIndexed(new THREE.BoxGeometry(0.01, 0.01, 0.01));
  const geo = ensureIndexed(new THREE.CylinderGeometry(0.5, 0.5, len, 10, 1));
  geo.scale(chord, 1, height);
  const mid = p0.clone().add(p1).multiplyScalar(0.5);
  const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.divideScalar(len));
  const m = new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, 1, 1));
  geo.applyMatrix4(m);
  return geo;
}

export interface AirfoilSpanSample {
  x: number;
  y: number;
  zLead: number;
  chord: number;
  pitchRad: number; // positive pitches trailing edge upward (downforce angle of attack)
  thickness: number;
  camber: number;
}

/**
 * Builds a true 3D swept, cambered, twisted F1 airfoil wing element across `spanSamples` (ordered from -X to +X)
 * with smooth outward normals, closed endcaps, and clean [uMin..uMax, vMin..vMax] UV coordinates.
 */
export function buildSweptAirfoil(
  samples: AirfoilSpanSample[],
  uvRect: readonly [number, number, number, number] = [0, 0, 1, 1],
): THREE.BufferGeometry {
  // Split upper surface (t: 0 -> 1) and lower surface (t: 0 -> 1) cleanly so BOTH front-facing upper
  // and rear-facing lower surfaces get upright, non-mirrored UVs for ORACLE wing branding!
  const halfSteps = 8;
  const upperPts: [number, number][] = [];
  const lowerPts: [number, number][] = [];
  for (let k = 0; k <= halfSteps; k++) {
    const t = k / halfSteps;
    const thick = Math.sin(Math.pow(t, 0.65) * Math.PI) * (1 - 0.35 * t);
    const camb = Math.sin(t * Math.PI);
    upperPts.push([t, thick * 0.55 + camb]);
    lowerPts.push([t, -thick * 0.45 + camb * 0.85]);
  }
  // Ring order: upper LE->TE (0..halfSteps), then lower TE->LE (halfSteps+1..2*halfSteps+1)
  const profPts: { t: number; yNorm: number; isUpper: boolean }[] = [
    ...upperPts.map(([t, yNorm]) => ({ t, yNorm, isUpper: true })),
    ...[...lowerPts].reverse().map(([t, yNorm]) => ({ t, yNorm, isUpper: false })),
  ];

  const ringCount = profPts.length;
  const spanCount = samples.length;
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];

  const [u0, v0, u1, v1] = uvRect;

  for (let i = 0; i < spanCount; i++) {
    const s = samples[i];
    const uFrac = spanCount > 1 ? i / (spanCount - 1) : 0.5;
    const cosP = Math.cos(s.pitchRad);
    const sinP = Math.sin(s.pitchRad);

    for (let j = 0; j < ringCount; j++) {
      const { t, yNorm, isUpper } = profPts[j];
      const dzLocal = -t * s.chord;
      const dyLocal = yNorm * s.thickness + Math.sin(t * Math.PI) * s.camber;
      const z = s.zLead + dzLocal * cosP - dyLocal * sinP;
      const y = s.y - dzLocal * sinP + dyLocal * cosP;
      pos.push(s.x, y, z);

      // Upper/front surface: viewed from +Z (-X is left, +X is right -> uFrac);
      // Lower/rear surface: viewed from -Z (+X is left, -X is right -> 1 - uFrac).
      // On both surfaces, t=1 is higher trailing edge -> v1 (top of text)!
      const u = u0 + (u1 - u0) * (isUpper ? uFrac : 1 - uFrac);
      const v = v0 + (v1 - v0) * t;
      uvs.push(u, v);
    }
  }

  for (let i = 0; i < spanCount - 1; i++) {
    // Upper surface quads
    for (let j = 0; j < halfSteps; j++) {
      const a = i * ringCount + j;
      const b = (i + 1) * ringCount + j;
      const c = i * ringCount + j + 1;
      const d = (i + 1) * ringCount + j + 1;
      idx.push(a, b, c, b, d, c);
    }
    // Lower surface quads
    const loStart = halfSteps + 1;
    for (let j = loStart; j < ringCount - 1; j++) {
      const a = i * ringCount + j;
      const b = (i + 1) * ringCount + j;
      const c = i * ringCount + j + 1;
      const d = (i + 1) * ringCount + j + 1;
      idx.push(a, b, c, b, d, c);
    }
  }

  // Cap both wingtips cleanly
  for (const [spanIdx, flip] of [[0, true], [spanCount - 1, false]] as const) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    const base = spanIdx * ringCount;
    for (let j = 0; j < ringCount; j++) {
      cx += pos[(base + j) * 3];
      cy += pos[(base + j) * 3 + 1];
      cz += pos[(base + j) * 3 + 2];
    }
    const centerId = pos.length / 3;
    pos.push(cx / ringCount, cy / ringCount, cz / ringCount);
    uvs.push((u0 + u1) * 0.5, (v0 + v1) * 0.5);
    for (let j = 0; j < ringCount; j++) {
      const a = base + j;
      const b = base + ((j + 1) % ringCount);
      if (flip) idx.push(centerId, b, a);
      else idx.push(centerId, a, b);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Lofts a closed cross-section loop `(x, y)` along `zs` (ascending Z) for asymmetric side volumes
 * (like the deeply undercut left/right Adrian Newey downwash sidepods), automatically mirroring cleanly for `side = -1`.
 */
export function buildSidepodLoft(
  zs: number[],
  sectionAt: (z: number) => Point[],
  side: 1 | -1,
): THREE.BufferGeometry {
  const ringPts = sectionAt(zs[0]).length;
  const pos: number[] = [];
  const idx: number[] = [];

  for (const z of zs) {
    const ring = sectionAt(z);
    for (let j = 0; j < ringPts; j++) {
      pos.push(ring[j][0] * side, ring[j][1], z);
    }
  }

  for (let i = 0; i < zs.length - 1; i++) {
    for (let j = 0; j < ringPts; j++) {
      const jn = (j + 1) % ringPts;
      const a = i * ringPts + j;
      const b = (i + 1) * ringPts + j;
      const c = i * ringPts + jn;
      const d = (i + 1) * ringPts + jn;
      if (side > 0) idx.push(a, b, c, b, d, c);
      else idx.push(a, c, b, b, c, d);
    }
  }

  // Watertight front & rear endcaps
  for (const [ringIdx, isFront] of [[0, false], [zs.length - 1, true]] as const) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    const base = ringIdx * ringPts;
    for (let j = 0; j < ringPts; j++) {
      cx += pos[(base + j) * 3];
      cy += pos[(base + j) * 3 + 1];
      cz += pos[(base + j) * 3 + 2];
    }
    const centerId = pos.length / 3;
    pos.push(cx / ringPts, cy / ringPts, cz / ringPts);
    const flip = (side > 0) !== isFront;
    for (let j = 0; j < ringPts; j++) {
      const a = base + j;
      const b = base + ((j + 1) % ringPts);
      if (flip) idx.push(centerId, a, b);
      else idx.push(centerId, b, a);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}
