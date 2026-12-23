import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createGroundSample, type Ground, type GroundSample } from '../physics/ground';

export interface StuntRampDef {
  readonly id: string;
  readonly name: string;
  /** World X center on road, m */
  readonly x: number;
  /** World Z center on road, m */
  readonly z: number;
  /** Launch direction heading, rad (0 = +Z, atan2(dx, dz)) */
  readonly heading: number;
  /** Usable deck width across road, m */
  readonly width: number;
  /** Launch slope length along road, m */
  readonly length: number;
  /** Peak launch lip height above road surface, m */
  readonly height: number;
}

export interface RampMarker {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  readonly name: string;
}

/** Precomputed runtime ramp volume for O(1) AABB reject & zero-alloc sampling */
interface CompiledRamp {
  readonly def: StuntRampDef;
  readonly cx: number;
  readonly cz: number;
  readonly sinH: number;
  readonly cosH: number;
  readonly halfW: number;
  readonly halfL: number;
  readonly invLen: number;
  readonly height: number;
  readonly backLen: number;
  readonly invBackLen: number;
  readonly sideBevel: number;
  readonly invSideBevel: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/** Curated, road-verified neon cyber stunt ramps per map */
export const MAP_STUNT_RAMPS: Readonly<Record<string, readonly StuntRampDef[]>> = {
  copacabana: [
    {
      id: 'copa-atlantica',
      name: 'Av. Atlântica Oceanfront',
      x: -376.5,
      z: -45.5,
      heading: -0.996,
      width: 5.0,
      length: 18,
      height: 1.85,
    },
    {
      id: 'copa-central',
      name: 'Av. N.S. Copacabana',
      x: -102.0,
      z: 37.6,
      heading: -0.962,
      width: 5.4,
      length: 18,
      height: 1.9,
    },
    {
      id: 'copa-leme',
      name: 'Leme Straight',
      x: -687.6,
      z: 170.6,
      heading: 2.068,
      width: 5.4,
      length: 18,
      height: 1.9,
    },
    {
      id: 'copa-tabajaras',
      name: 'Tabajaras Hillcrest',
      x: 583.0,
      z: 314.5,
      heading: 1.021,
      width: 4.6,
      length: 14,
      height: 1.55,
    },
  ],
  portugal: [
    {
      id: 'fafe-salto',
      name: 'SALTO DE FAFE',
      x: 614.2,
      z: 11.0,
      heading: 1.062,
      width: 5.6,
      length: 20,
      height: 2.15,
    },
    {
      id: 'fafe-malhadouro',
      name: 'Malhadouro Ridge Crest',
      x: 628.6,
      z: 419.7,
      heading: -1.944,
      width: 5.2,
      length: 18,
      height: 1.85,
    },
    {
      id: 'fafe-serra-norte',
      name: 'Serra de Fafe Ridge Jump',
      x: -259.6,
      z: 613.6,
      heading: -2.844,
      width: 5.2,
      length: 18,
      height: 1.85,
    },
  ],
  test: [
    {
      id: 'test-runway-1',
      name: 'Runway Mega Ramp',
      x: 0,
      z: 260,
      heading: 0,
      width: 8.0,
      length: 22,
      height: 2.55,
    },
    {
      id: 'test-runway-2',
      name: 'Hyper-Speed Kicker',
      x: 0,
      z: 720,
      heading: 0,
      width: 8.5,
      length: 24,
      height: 2.95,
    },
    {
      id: 'test-skidpad',
      name: 'Skidpad Orbit Jump',
      x: 170,
      z: 105,
      heading: -Math.PI / 2,
      width: 7.5,
      length: 20,
      height: 2.3,
    },
  ],
  cite: [
    {
      id: 'cite-megisserie',
      name: 'Quai de la Mégisserie',
      x: 216.6,
      z: 350.9,
      heading: -1.959,
      width: 5.2,
      length: 16,
      height: 1.75,
    },
    {
      id: 'cite-pont-neuf',
      name: 'Pont Neuf Launch',
      x: 358.0,
      z: 350.0,
      heading: 2.65,
      width: 4.4,
      length: 14,
      height: 1.5,
    },
  ],
};

const BACK_BEVEL_LENGTH = 2.4;
const SIDE_BEVEL_WIDTH = 0.35;

function compileRamp(def: StuntRampDef): CompiledRamp {
  const sinH = Math.sin(def.heading);
  const cosH = Math.cos(def.heading);
  const halfW = def.width * 0.5;
  const halfL = def.length * 0.5;
  const backLen = BACK_BEVEL_LENGTH;
  const sideBevel = SIDE_BEVEL_WIDTH;

  const extW = halfW + sideBevel;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const alongEnds = [-halfL, halfL + backLen];
  const acrossEnds = [-extW, extW];
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      const a = alongEnds[i];
      const w = acrossEnds[j];
      const wx = def.x + sinH * a + cosH * w;
      const wz = def.z + cosH * a - sinH * w;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }
  }

  return {
    def,
    cx: def.x,
    cz: def.z,
    sinH,
    cosH,
    halfW,
    halfL,
    invLen: 1 / def.length,
    height: def.height,
    backLen,
    invBackLen: 1 / backLen,
    sideBevel,
    invSideBevel: 1 / sideBevel,
    minX,
    maxX,
    minZ,
    maxZ,
  };
}

/** Smooth zero-entry-slope parabolic kicker with gentle rear transition */
function rampProfile(r: CompiledRamp, along: number): number {
  if (along <= -r.halfL || along >= r.halfL + r.backLen) return 0;
  if (along <= r.halfL) {
    const u = (along + r.halfL) * r.invLen;
    return r.height * u * u;
  }
  const v = (along - r.halfL) * r.invBackLen;
  const w = 1 - v;
  return r.height * w * w * (3 - 2 * w);
}

/** Push a colored quad (a,b,c,d CCW) into dynamic builder arrays */
interface MeshBuilder {
  pos: number[];
  norm: number[];
  col: number[];
  idx: number[];
}

function addQuad(
  b: MeshBuilder,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
  r: number, g: number, bl: number,
): void {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = dx - ax, e2y = dy - ay, e2z = dz - az;
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;

  const base = b.pos.length / 3;
  b.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
  b.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz);
  b.col.push(r, g, bl, r, g, bl, r, g, bl, r, g, bl);
  b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function finishGeometry(b: MeshBuilder, withColor: boolean): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
  if (withColor) geo.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
  geo.setIndex(b.idx);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Drivable 3D Neon Cyber Stunt Ramps.
 * All ramps are merged into 2 draw calls total (obsidian cyber-steel body + glowing neon chevrons/rails),
 * with 0 shadow casters, terrain-conformed vertices, and zero-alloc ground wrapping.
 */
export class StuntRamps {
  readonly group = new THREE.Group();
  readonly defs: readonly StuntRampDef[];
  private readonly compiled: readonly CompiledRamp[];
  private readonly markers: readonly RampMarker[];
  private readonly bodyGeo: THREE.BufferGeometry | null = null;
  private readonly neonGeo: THREE.BufferGeometry | null = null;
  private readonly bodyMat: THREE.MeshStandardMaterial | null = null;
  private readonly neonMat: THREE.MeshBasicMaterial | null = null;
  private _pulseTime = 0;

  constructor(mapId: string, baseGround: Ground, customDefs?: readonly StuntRampDef[]) {
    this.defs = customDefs ?? MAP_STUNT_RAMPS[mapId] ?? [];
    this.compiled = this.defs.map(compileRamp);
    this.markers = this.defs.map((d) => ({ x: d.x, z: d.z, heading: d.heading, name: d.name }));
    this.group.name = 'StuntRamps';
    this.group.matrixAutoUpdate = false;
    this.group.updateMatrix();

    if (this.compiled.length === 0) return;

    const sample = createGroundSample();
    const groundY = (wx: number, wz: number) => baseGround.sample(wx, wz, sample).height;

    const bodyGeos: THREE.BufferGeometry[] = [];
    const neonGeos: THREE.BufferGeometry[] = [];

    for (let ri = 0; ri < this.compiled.length; ri++) {
      const { body, neon } = this.buildRampGeometries(this.compiled[ri], groundY);
      bodyGeos.push(body);
      neonGeos.push(neon);
    }

    const mergedBody = mergeGeometries(bodyGeos, false);
    const mergedNeon = mergeGeometries(neonGeos, false);
    for (let i = 0; i < bodyGeos.length; i++) {
      bodyGeos[i].dispose();
      neonGeos[i].dispose();
    }

    if (mergedBody) {
      mergedBody.computeBoundingBox();
      mergedBody.computeBoundingSphere();
      this.bodyGeo = mergedBody;
      this.bodyMat = new THREE.MeshStandardMaterial({
        color: 0x141c2c,
        emissive: 0x040b18,
        emissiveIntensity: 0.45,
        metalness: 0.72,
        roughness: 0.34,
        vertexColors: true,
      });
      const bodyMesh = new THREE.Mesh(mergedBody, this.bodyMat);
      bodyMesh.name = 'StuntRampsBody';
      bodyMesh.castShadow = false;
      bodyMesh.receiveShadow = true;
      bodyMesh.frustumCulled = true;
      bodyMesh.matrixAutoUpdate = false;
      bodyMesh.updateMatrix();
      this.group.add(bodyMesh);
    }

    if (mergedNeon) {
      mergedNeon.computeBoundingBox();
      mergedNeon.computeBoundingSphere();
      this.neonGeo = mergedNeon;
      this.neonMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        vertexColors: true,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      });
      const neonMesh = new THREE.Mesh(mergedNeon, this.neonMat);
      neonMesh.name = 'StuntRampsNeon';
      neonMesh.castShadow = false;
      neonMesh.receiveShadow = false;
      neonMesh.frustumCulled = true;
      neonMesh.matrixAutoUpdate = false;
      neonMesh.updateMatrix();
      this.group.add(neonMesh);
    }
  }

  /** Optional subtle pulse on the emissive neon chevrons & rails (zero alloc, 0 matrix updates). */
  update(dt: number): void {
    if (!this.neonMat || dt <= 0) return;
    this._pulseTime += dt;
    const pulse = 0.92 + 0.08 * Math.sin(this._pulseTime * 5.2);
    this.neonMat.color.setRGB(pulse, pulse, pulse);
  }

  /** Read-only ramp markers for tactical minimap rendering. */
  rampMarkers(): readonly RampMarker[] {
    return this.markers;
  }

  /**
   * Apply ramp height/normal/grip overrides directly onto an existing `GroundSample` (zero allocations).
   * Returns true if `(x, z)` fell inside any ramp volume.
   */
  applySample(x: number, z: number, out: GroundSample): boolean {
    const list = this.compiled;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ) continue;

      const dx = x - r.cx;
      const dz = z - r.cz;
      const along = dx * r.sinH + dz * r.cosH;
      if (along <= -r.halfL || along >= r.halfL + r.backLen) continue;

      const across = dx * r.cosH - dz * r.sinH;
      const absAcross = across < 0 ? -across : across;
      if (absAcross >= r.halfW + r.sideBevel) continue;

      // Longitudinal height & slope
      let f: number;
      let df: number;
      if (along <= r.halfL) {
        const u = (along + r.halfL) * r.invLen;
        f = r.height * u * u;
        df = 2 * r.height * u * r.invLen;
      } else {
        const v = (along - r.halfL) * r.invBackLen;
        const w = 1 - v;
        f = r.height * w * w * (3 - 2 * w);
        df = -6 * r.height * v * w * r.invBackLen;
      }

      // Lateral flatness across full usable deck + smooth edge bevel
      let lat: number;
      let dlat: number;
      if (absAcross <= r.halfW) {
        lat = 1;
        dlat = 0;
      } else {
        const t = (absAcross - r.halfW) * r.invSideBevel;
        const w = 1 - t;
        lat = w * w * (3 - 2 * w);
        dlat = (across < 0 ? 1 : -1) * 6 * t * w * r.invSideBevel;
      }

      const dh = f * lat;
      const dAlong = df * lat;
      const dAcross = f * dlat;
      const dhDx = dAlong * r.sinH + dAcross * r.cosH;
      const dhDz = dAlong * r.cosH - dAcross * r.sinH;

      // Combine existing road gradient with ramp gradient
      const baseNy = out.normal.y > 1e-4 ? out.normal.y : 1;
      const invBaseNy = 1 / baseNy;
      const totGx = -out.normal.x * invBaseNy + dhDx;
      const totGz = -out.normal.z * invBaseNy + dhDz;
      const nx = -totGx;
      const nz = -totGz;
      const invLen = 1 / Math.hypot(nx, 1, nz);

      out.height += dh;
      out.normal.set(nx * invLen, invLen, nz * invLen);
      out.grip = 1.12;
      out.drag = 0.95;
      out.kind = 'asphalt';
      // Mark smooth kerb slope=0 so Vehicle kerb-pinch never punctures tyres on steep stunt ramps!
      if (out.kerb) {
        out.kerb.height = 0;
        out.kerb.slope = 0;
      } else {
        out.kerb = { height: 0, slope: 0 };
      }
      return true;
    }
    return false;
  }

  /** Build obsidian cyber-steel body & HDR neon chevron/rail geometry for one ramp. */
  private buildRampGeometries(
    r: CompiledRamp,
    groundY: (wx: number, wz: number) => number,
  ): { body: THREE.BufferGeometry; neon: THREE.BufferGeometry } {
    const body: MeshBuilder = { pos: [], norm: [], col: [], idx: [] };
    const neon: MeshBuilder = { pos: [], norm: [], col: [], idx: [] };

    const toX = (along: number, across: number) => r.cx + r.sinH * along + r.cosH * across;
    const toZ = (along: number, across: number) => r.cz + r.cosH * along - r.sinH * across;
    const deckY = (along: number, across: number) => groundY(toX(along, across), toZ(along, across)) + rampProfile(r, along);

    const hw = r.halfW;
    const outerW = hw + 0.24;
    const mainSegs = 14;
    const backSegs = 4;

    // Collect longitudinal stations from entry (-halfL) -> lip (+halfL) -> rear (+halfL + backLen)
    const stations: number[] = [];
    for (let i = 0; i <= mainSegs; i++) {
      stations.push(-r.halfL + (r.def.length * i) / mainSegs);
    }
    for (let i = 1; i <= backSegs; i++) {
      stations.push(r.halfL + (r.backLen * i) / backSegs);
    }

    // 1. Main curved deck, side curb rails, and solid side skirts (obsidian steel)
    for (let i = 0; i < stations.length - 1; i++) {
      const a0 = stations[i];
      const a1 = stations[i + 1];
      const isBack = i >= mainSegs;
      const shade = isBack ? 0.55 : 0.85 + 0.15 * (i / mainSegs);

      // Top usable deck surface
      const x0L = toX(a0, -hw), z0L = toZ(a0, -hw), y0L = deckY(a0, -hw);
      const x0R = toX(a0, hw), z0R = toZ(a0, hw), y0R = deckY(a0, hw);
      const x1R = toX(a1, hw), z1R = toZ(a1, hw), y1R = deckY(a1, hw);
      const x1L = toX(a1, -hw), z1L = toZ(a1, -hw), y1L = deckY(a1, -hw);

      addQuad(body, x0L, y0L, z0L, x1L, y1L, z1L, x1R, y1R, z1R, x0R, y0R, z0R, shade, shade * 1.05, shade * 1.18);

      // Raised metallic edge shoulder lips (taper smoothly to 0 at entry/exit) + outer vertical side skirts down to road
      const curbH0 = i === 0 ? 0 : 0.14;
      const curbH1 = i === stations.length - 2 ? 0 : 0.14;
      for (const side of [-1, 1] as const) {
        const wi = side * hw;
        const wo = side * outerW;
        const ix0 = toX(a0, wi), iz0 = toZ(a0, wi), iy0 = deckY(a0, wi);
        const ix1 = toX(a1, wi), iz1 = toZ(a1, wi), iy1 = deckY(a1, wi);
        const ox0 = toX(a0, wo), oz0 = toZ(a0, wo);
        const ox1 = toX(a1, wo), oz1 = toZ(a1, wo);
        const gy0 = groundY(ox0, oz0) - 0.08;
        const gy1 = groundY(ox1, oz1) - 0.08;
        const oy0 = groundY(ox0, oz0) + rampProfile(r, a0) + curbH0;
        const oy1 = groundY(ox1, oz1) + rampProfile(r, a1) + curbH1;

        if (side > 0) {
          // Top of right shoulder
          addQuad(body, ix0, iy0, iz0, ix1, iy1, iz1, ox1, oy1, oz1, ox0, oy0, oz0, 0.55, 0.62, 0.78);
          // Outer right skirt down to ground
          addQuad(body, ox0, oy0, oz0, ox1, oy1, oz1, ox1, gy1, oz1, ox0, gy0, oz0, 0.32, 0.38, 0.5);
        } else {
          // Top of left shoulder
          addQuad(body, ox0, oy0, oz0, ox1, oy1, oz1, ix1, iy1, iz1, ix0, iy0, iz0, 0.55, 0.62, 0.78);
          // Outer left skirt down to ground
          addQuad(body, ox0, gy0, oz0, ox1, gy1, oz1, ox1, oy1, oz1, ox0, oy0, oz0, 0.32, 0.38, 0.5);
        }
      }
    }

    // 2. Neon electric-cyan edge rails along full ramp length + glowing side under-strips
    const cyanR = 0.0, cyanG = 0.94, cyanB = 1.0;
    const yellowR = 0.99, yellowG = 0.93, yellowB = 0.04;
    const magentaR = 1.0, magentaG = 0.14, magentaB = 0.56;

    for (let i = 0; i < mainSegs; i++) {
      const a0 = stations[i];
      const a1 = stations[i + 1];
      for (const side of [-1, 1] as const) {
        const wA = side * (hw + 0.03);
        const wB = side * (hw + 0.21);
        const yOff = 0.155;
        const x0A = toX(a0, wA), z0A = toZ(a0, wA), y0A = deckY(a0, wA) + yOff;
        const x0B = toX(a0, wB), z0B = toZ(a0, wB), y0B = deckY(a0, wB) + yOff;
        const x1B = toX(a1, wB), z1B = toZ(a1, wB), y1B = deckY(a1, wB) + yOff;
        const x1A = toX(a1, wA), z1A = toZ(a1, wA), y1A = deckY(a1, wA) + yOff;
        if (side > 0) {
          addQuad(neon, x0A, y0A, z0A, x1A, y1A, z1A, x1B, y1B, z1B, x0B, y0B, z0B, cyanR, cyanG, cyanB);
        } else {
          addQuad(neon, x0B, y0B, z0B, x1B, y1B, z1B, x1A, y1A, z1A, x0A, y0A, z0A, cyanR, cyanG, cyanB);
        }

        // Side glowing accent stripe running along outer skirt
        const wo = side * (outerW + 0.015);
        const sx0 = toX(a0, wo), sz0 = toZ(a0, wo);
        const sx1 = toX(a1, wo), sz1 = toZ(a1, wo);
        const sy0Hi = groundY(sx0, sz0) + rampProfile(r, a0) + 0.13;
        const sy1Hi = groundY(sx1, sz1) + rampProfile(r, a1) + 0.13;
        const sy0Lo = sy0Hi - 0.14;
        const sy1Lo = sy1Hi - 0.14;
        if (side > 0) {
          addQuad(neon, sx0, sy0Hi, sz0, sx1, sy1Hi, sz1, sx1, sy1Lo, sz1, sx0, sy0Lo, sz0, cyanR, cyanG, cyanB);
        } else {
          addQuad(neon, sx0, sy0Lo, sz0, sx1, sy1Lo, sz1, sx1, sy1Hi, sz1, sx0, sy0Hi, sz0, cyanR, cyanG, cyanB);
        }
      }
    }

    // 3. Bold glowing forward chevron arrows (>>>) marching up the deck!
    const chevronCount = Math.max(4, Math.round(r.def.length / 3.4));
    const chevHalfW = hw * 0.68;
    const chevBand = 0.68;
    const chevTipForward = 1.15;
    const yLift = 0.032;

    for (let c = 0; c < chevronCount; c++) {
      const frac = (c + 0.55) / (chevronCount + 0.25);
      const baseAlong = -r.halfL + frac * (r.def.length - 1.2);
      const isCyan = c % 2 === 1;
      const cr = isCyan ? cyanR : yellowR;
      const cg = isCyan ? cyanG : yellowG;
      const cb = isCyan ? cyanB : yellowB;

      // Left wing of chevron: (-chevHalfW, baseAlong) -> (0, baseAlong + chevTipForward)
      const aBack = baseAlong;
      const aFront = baseAlong + chevBand;
      const tBack = Math.min(r.halfL - 0.15, baseAlong + chevTipForward);
      const tFront = Math.min(r.halfL - 0.05, tBack + chevBand);

      const lx0 = toX(aBack, -chevHalfW), lz0 = toZ(aBack, -chevHalfW), ly0 = deckY(aBack, -chevHalfW) + yLift;
      const lx1 = toX(aFront, -chevHalfW), lz1 = toZ(aFront, -chevHalfW), ly1 = deckY(aFront, -chevHalfW) + yLift;
      const mx0 = toX(tBack, 0), mz0 = toZ(tBack, 0), my0 = deckY(tBack, 0) + yLift;
      const mx1 = toX(tFront, 0), mz1 = toZ(tFront, 0), my1 = deckY(tFront, 0) + yLift;
      const rx0 = toX(aBack, chevHalfW), rz0 = toZ(aBack, chevHalfW), ry0 = deckY(aBack, chevHalfW) + yLift;
      const rx1 = toX(aFront, chevHalfW), rz1 = toZ(aFront, chevHalfW), ry1 = deckY(aFront, chevHalfW) + yLift;

      // Left arm
      addQuad(neon, lx0, ly0, lz0, lx1, ly1, lz1, mx1, my1, mz1, mx0, my0, mz0, cr, cg, cb);
      // Right arm
      addQuad(neon, mx0, my0, mz0, mx1, my1, mz1, rx1, ry1, rz1, rx0, ry0, rz0, cr, cg, cb);
    }

    // 4. Blazing hot-magenta launch lip bar + twin glowing vertical edge beacons at top lip
    const lipA0 = r.halfL - 0.45;
    const lipA1 = r.halfL + 0.05;
    addQuad(
      neon,
      toX(lipA0, -hw), deckY(lipA0, -hw) + yLift, toZ(lipA0, -hw),
      toX(lipA1, -hw), deckY(lipA1, -hw) + yLift, toZ(lipA1, -hw),
      toX(lipA1, hw), deckY(lipA1, hw) + yLift, toZ(lipA1, hw),
      toX(lipA0, hw), deckY(lipA0, hw) + yLift, toZ(lipA0, hw),
      magentaR, magentaG, magentaB,
    );

    // Twin short glowing launch-lip beacon fins at left/right top corners
    const finH = 1.15;
    const finL = 0.22;
    const finW = 0.14;
    for (const side of [-1, 1] as const) {
      const w0 = side * (hw + 0.05);
      const w1 = side * (hw + 0.05 + finW);
      const a0 = r.halfL - finL;
      const a1 = r.halfL;
      const baseY = deckY(r.halfL, w0) + 0.14;
      const topY = baseY + finH;

      // 4 outward-facing vertical faces + top cap of glowing launch-lip beacon fin
      const fx0 = toX(a0, w0), fz0 = toZ(a0, w0);
      const fx1 = toX(a0, w1), fz1 = toZ(a0, w1);
      const bx0 = toX(a1, w0), bz0 = toZ(a1, w0);
      const bx1 = toX(a1, w1), bz1 = toZ(a1, w1);
      if (side > 0) {
        // Front face (normal toward -along, facing approaching driver)
        addQuad(neon, fx1, baseY, fz1, fx0, baseY, fz0, fx0, topY, fz0, fx1, topY, fz1, yellowR, yellowG, yellowB);
        // Back face (normal toward +along)
        addQuad(neon, bx0, baseY, bz0, bx1, baseY, bz1, bx1, topY, bz1, bx0, topY, bz0, magentaR, magentaG, magentaB);
        // Outer face (normal toward +across)
        addQuad(neon, bx1, baseY, bz1, fx1, baseY, fz1, fx1, topY, fz1, bx1, topY, bz1, magentaR, magentaG, magentaB);
        // Inner face (normal toward -across)
        addQuad(neon, fx0, baseY, fz0, bx0, baseY, bz0, bx0, topY, bz0, fx0, topY, fz0, cyanR, cyanG, cyanB);
        // Top cap (normal +Y)
        addQuad(neon, fx0, topY, fz0, bx0, topY, bz0, bx1, topY, bz1, fx1, topY, fz1, yellowR, yellowG, yellowB);
      } else {
        // Front face (normal toward -along)
        addQuad(neon, fx0, baseY, fz0, fx1, baseY, fz1, fx1, topY, fz1, fx0, topY, fz0, yellowR, yellowG, yellowB);
        // Back face (normal toward +along)
        addQuad(neon, bx1, baseY, bz1, bx0, baseY, bz0, bx0, topY, bz0, bx1, topY, bz1, magentaR, magentaG, magentaB);
        // Outer face (normal toward -across)
        addQuad(neon, fx1, baseY, fz1, bx1, baseY, bz1, bx1, topY, bz1, fx1, topY, fz1, magentaR, magentaG, magentaB);
        // Inner face (normal toward +across)
        addQuad(neon, bx0, baseY, bz0, fx0, baseY, fz0, fx0, topY, fz0, bx0, topY, bz0, cyanR, cyanG, cyanB);
        // Top cap (normal +Y)
        addQuad(neon, fx1, topY, fz1, bx1, topY, bz1, bx0, topY, bz0, fx0, topY, fz0, yellowR, yellowG, yellowB);
      }
    }

    return {
      body: finishGeometry(body, true),
      neon: finishGeometry(neon, true),
    };
  }

  dispose(): void {
    this.bodyGeo?.dispose();
    this.neonGeo?.dispose();
    this.bodyMat?.dispose();
    this.neonMat?.dispose();
  }
}

type GroundWithSampleAt = Ground & {
  sampleAt?(x: number, y: number, z: number, out?: GroundSample): GroundSample;
};

/**
 * Wrap any `Ground` with drivable `StuntRamps`.
 * 100% zero allocations per frame when called with a reusable `out` buffer;
 * outside ramp AABBs it is a single branch passthrough to `baseGround.sample()` / `sampleAt()`.
 */
export function wrapGroundWithRamps(baseGround: Ground, ramps: StuntRamps): Ground {
  if (ramps.defs.length === 0) return baseGround;
  const base = baseGround as GroundWithSampleAt;
  const wrapped: GroundWithSampleAt = {
    sample(x: number, z: number, out?: GroundSample): GroundSample {
      const res = base.sample(x, z, out);
      ramps.applySample(x, z, res);
      return res;
    },
  };
  if (typeof base.sampleAt === 'function') {
    wrapped.sampleAt = (x: number, y: number, z: number, out?: GroundSample): GroundSample => {
      const res = base.sampleAt!(x, y, z, out);
      ramps.applySample(x, z, res);
      return res;
    };
  }
  return wrapped;
}
