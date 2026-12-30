import type { F1CarId } from '../../physics/carSpec';
import { smoothstep } from '../../physics/util';
import { curve, type Point } from '../surface';

/** Shape of the bodywork that tells the teams apart */
export interface TeamAeroGeometry {
  readonly spOuterW: (z: number) => number;
  readonly spTopY: (z: number) => number;
  readonly spUndercutX: (z: number) => number;
  readonly sidepodSection: (z: number, monoHalfW: (z: number) => number) => Point[];
  readonly airboxHalfW: number;
  readonly airboxPeakY: number;
  readonly engineCannonBulge: number;
  readonly noseTipY: number;
  readonly twinRearPylon: boolean;
}

export function makeTeamAeroGeometry(carId: F1CarId): TeamAeroGeometry {
  if (carId === 'rb19') {
    // Red Bull RB19: deeply undercut downwash sidepods with a high crisp shoulder
    const spOuterW = curve([
      [-1.58, 0.25],
      [-1.30, 0.36],
      [-0.95, 0.55],
      [-0.50, 0.72],
      [0.05, 0.795],
      [0.36, 0.785],
      [0.52, 0.735],
      [0.58, 0.680],
    ]);
    const spTopY = curve([
      [-1.58, 0.235],
      [-1.25, 0.305],
      [-0.85, 0.405],
      [-0.40, 0.505],
      [0.10, 0.585],
      [0.42, 0.602],
      [0.54, 0.595],
      [0.58, 0.578],
    ]);
    const spUndercutX = curve([
      [-1.58, 0.20],
      [-1.15, 0.30],
      [-0.65, 0.39],
      [-0.10, 0.41],
      [0.32, 0.39],
      [0.58, 0.42],
    ]);
    return {
      spOuterW,
      spTopY,
      spUndercutX,
      airboxHalfW: 0.138,
      airboxPeakY: 0.960,
      engineCannonBulge: 0.032,
      noseTipY: 0.215,
      twinRearPylon: false,
      sidepodSection: (z, monoHalfW) => {
        const ow = spOuterW(z);
        const ty = spTopY(z);
        const uc = Math.min(ow * 0.88, spUndercutX(z));
        const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
        const botY = 0.095 + 0.03 * smoothstep(-1.1, -1.58, z);
        const spanY = Math.max(0.08, ty - botY);
        // Dramatic RB19 forward undercut overhang rises as we approach the front radiator mouth (z = +0.15..+0.58)
        const frontLift = smoothstep(-0.25, 0.46, z);
        const lipY = botY + spanY * (0.58 + 0.17 * frontLift);
        const gulleyDip = 0.022 * smoothstep(-1.2, 0.15, z) * (1 - smoothstep(0.35, 0.56, z));

        // Clockwise in (x, y) viewed from +Z for outward normals in buildSidepodLoft!
        return [
          [rootX, ty - 0.02], // Inner top root
          [rootX + (ow - rootX) * 0.45, ty - gulleyDip], // Water-slide top channel
          [rootX + (ow - rootX) * 0.86, ty + 0.012], // High crisp outer shoulder crest
          [ow, ty - 0.028], // Outer sidepod flank upper
          [ow * 0.985, lipY], // Crisp RB19 sidepod undercut crease
          [uc + (ow - uc) * 0.58, lipY - spanY * 0.16], // Dramatic concave undercut upper sweep
          [uc + (ow - uc) * 0.18, botY + spanY * 0.30], // Deep undercut hollow
          [uc, botY + spanY * 0.10], // Tight lower waist
          [rootX + (uc - rootX) * 0.45, botY], // Floor junction
          [rootX, botY + 0.015], // Inner floor root
        ];
      },
    };
  }

  if (carId === 'w14') {
    // Mercedes-AMG W14 Monaco/Spa B-spec: stepped shoulder-channel sidepods + broad oval airbox + parallel cannons
    const spOuterW = curve([
      [-1.58, 0.25], [-1.28, 0.40], [-0.90, 0.60], [-0.45, 0.74],
      [0.08, 0.785], [0.38, 0.775], [0.54, 0.720], [0.58, 0.665],
    ]);
    const spTopY = curve([
      [-1.58, 0.245], [-1.22, 0.335], [-0.82, 0.445], [-0.36, 0.540],
      [0.12, 0.608], [0.42, 0.618], [0.54, 0.602], [0.58, 0.582],
    ]);
    const spUndercutX = curve([
      [-1.58, 0.22], [-1.12, 0.34], [-0.62, 0.45], [-0.08, 0.48], [0.34, 0.46], [0.58, 0.47],
    ]);
    return {
      spOuterW,
      spTopY,
      spUndercutX,
      airboxHalfW: 0.156,
      airboxPeakY: 0.954,
      engineCannonBulge: 0.056,
      noseTipY: 0.218,
      twinRearPylon: false,
      sidepodSection: (z, monoHalfW) => {
        const ow = spOuterW(z);
        const ty = spTopY(z);
        const uc = Math.min(ow * 0.88, spUndercutX(z));
        const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
        const botY = 0.095 + 0.03 * smoothstep(-1.1, -1.58, z);
        const spanY = Math.max(0.08, ty - botY);
        const channel = 0.052 * smoothstep(-1.35, -0.35, z) * (1 - smoothstep(0.22, 0.54, z));
        const lipY = botY + spanY * (0.52 + 0.14 * smoothstep(-0.2, 0.45, z));
        // Stepped inboard gully channel -> tall flat W14 B-spec outer shoulder ridge!
        return [
          [rootX, ty - 0.015],
          [rootX + (ow - rootX) * 0.34, ty - channel],
          [rootX + (ow - rootX) * 0.62, ty - channel * 0.68],
          [rootX + (ow - rootX) * 0.86, ty + 0.024], // High stepped outer shoulder wall
          [ow, ty - 0.012],
          [ow * 0.985, lipY],
          [uc + (ow - uc) * 0.48, lipY - spanY * 0.15],
          [uc, botY + spanY * 0.14],
          [rootX + (uc - rootX) * 0.45, botY],
          [rootX, botY + 0.015],
        ];
      },
    };
  }

  if (carId === 'sf23') {
    // Scuderia Ferrari SF-23: voluptuous wide sculpted recessed "bathtub" top-deck sidepods + narrow triangular V airbox!
    const spOuterW = curve([
      [-1.58, 0.27], [-1.25, 0.42], [-0.88, 0.64], [-0.42, 0.77],
      [0.08, 0.812], [0.40, 0.798], [0.54, 0.752], [0.58, 0.700],
    ]);
    const spTopY = curve([
      [-1.58, 0.255], [-1.20, 0.365], [-0.80, 0.485], [-0.32, 0.568],
      [0.14, 0.614], [0.44, 0.618], [0.54, 0.602], [0.58, 0.585],
    ]);
    const spUndercutX = curve([
      [-1.58, 0.22], [-1.10, 0.36], [-0.58, 0.49], [-0.04, 0.52], [0.36, 0.50], [0.58, 0.50],
    ]);
    return {
      spOuterW,
      spTopY,
      spUndercutX,
      airboxHalfW: 0.118,
      airboxPeakY: 0.972,
      engineCannonBulge: 0.018,
      noseTipY: 0.205,
      twinRearPylon: true,
      sidepodSection: (z, monoHalfW) => {
        const ow = spOuterW(z);
        const ty = spTopY(z);
        const uc = Math.min(ow * 0.90, spUndercutX(z));
        const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
        const botY = 0.095 + 0.028 * smoothstep(-1.1, -1.58, z);
        const spanY = Math.max(0.08, ty - botY);
        // Deep sculpted Ferrari "bathtub" concave bowl on top deck!
        const bathtub = 0.072 * smoothstep(-1.12, -0.35, z) * (1 - smoothstep(0.18, 0.52, z));
        const lipY = botY + spanY * (0.48 + 0.12 * smoothstep(-0.2, 0.45, z));
        return [
          [rootX, ty - 0.008],
          [rootX + (ow - rootX) * 0.30, ty - bathtub * 0.88],
          [rootX + (ow - rootX) * 0.56, ty - bathtub], // Deepest recessed bathtub basin floor
          [rootX + (ow - rootX) * 0.84, ty + 0.022], // High sculpted Rosso Corsa outer rim lip
          [ow, ty - 0.018],
          [ow * 0.992, lipY],
          [uc + (ow - uc) * 0.55, botY + spanY * 0.30],
          [uc, botY + spanY * 0.12],
          [rootX + (uc - rootX) * 0.45, botY],
          [rootX, botY + 0.015],
        ];
      },
    };
  }

  if (carId === 'mcl60') {
    // McLaren MCL60 Austria/Spa Upgrade Spec: aggressive high-lip downwash undercut sidepods!
    const spOuterW = curve([
      [-1.58, 0.23], [-1.30, 0.34], [-0.95, 0.53], [-0.48, 0.71],
      [0.08, 0.790], [0.38, 0.785], [0.54, 0.742], [0.58, 0.695],
    ]);
    const spTopY = curve([
      [-1.58, 0.222], [-1.24, 0.292], [-0.84, 0.392], [-0.38, 0.498],
      [0.10, 0.588], [0.44, 0.614], [0.54, 0.608], [0.58, 0.592],
    ]);
    const spUndercutX = curve([
      [-1.58, 0.19], [-1.14, 0.27], [-0.62, 0.35], [-0.08, 0.355], [0.34, 0.350], [0.58, 0.385],
    ]);
    return {
      spOuterW,
      spTopY,
      spUndercutX,
      airboxHalfW: 0.136,
      airboxPeakY: 0.958,
      engineCannonBulge: 0.036,
      noseTipY: 0.210,
      twinRearPylon: false,
      sidepodSection: (z, monoHalfW) => {
        const ow = spOuterW(z);
        const ty = spTopY(z);
        const uc = Math.min(ow * 0.84, spUndercutX(z));
        const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
        const botY = 0.095 + 0.03 * smoothstep(-1.1, -1.58, z);
        const spanY = Math.max(0.08, ty - botY);
        const frontLift = smoothstep(-0.22, 0.48, z);
        const lipY = botY + spanY * (0.64 + 0.17 * frontLift);
        const rampDip = 0.034 * smoothstep(-1.25, 0.10, z) * (1 - smoothstep(0.32, 0.56, z));
        return [
          [rootX, ty - 0.018],
          [rootX + (ow - rootX) * 0.46, ty - rampDip],
          [rootX + (ow - rootX) * 0.88, ty + 0.016], // Crisp square-cut papaya upper shoulder
          [ow, ty - 0.022],
          [ow * 0.985, lipY], // High Austria-spec undercut crease
          [uc + (ow - uc) * 0.42, lipY - spanY * 0.18], // Cavernous concave lower undercut
          [uc + (ow - uc) * 0.12, botY + spanY * 0.28],
          [uc, botY + spanY * 0.09],
          [rootX + (uc - rootX) * 0.45, botY],
          [rootX, botY + 0.015],
        ];
      },
    };
  }

  // Aston Martin AMR23: dramatic deep double-walled "waterslide" gully canyon sidepods + tall outer canyon rim!
  const spOuterW = curve([
    [-1.58, 0.26], [-1.26, 0.40], [-0.90, 0.59], [-0.45, 0.75],
    [0.08, 0.802], [0.40, 0.794], [0.54, 0.745], [0.58, 0.692],
  ]);
  const spTopY = curve([
    [-1.58, 0.240], [-1.22, 0.320], [-0.82, 0.435], [-0.36, 0.535],
    [0.10, 0.602], [0.44, 0.620], [0.54, 0.610], [0.58, 0.590],
  ]);
  const spUndercutX = curve([
    [-1.58, 0.20], [-1.14, 0.30], [-0.64, 0.39], [-0.10, 0.40], [0.34, 0.39], [0.58, 0.42],
  ]);
  return {
    spOuterW,
    spTopY,
    spUndercutX,
    airboxHalfW: 0.144,
    airboxPeakY: 0.962,
    engineCannonBulge: 0.052,
    noseTipY: 0.214,
    twinRearPylon: false,
    sidepodSection: (z, monoHalfW) => {
      const ow = spOuterW(z);
      const ty = spTopY(z);
      const uc = Math.min(ow * 0.86, spUndercutX(z));
      const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
      const botY = 0.095 + 0.03 * smoothstep(-1.1, -1.58, z);
      const spanY = Math.max(0.08, ty - botY);
      // Iconic Dan Fallows deep double-walled "waterslide" canyon plunging cleanly toward the diffuser!
      const canyon = 0.092 * smoothstep(-1.42, -0.30, z) * (1 - smoothstep(0.20, 0.54, z));
      const rimWall = 0.044 * smoothstep(-1.25, -0.25, z) * (1 - smoothstep(0.32, 0.56, z));
      const lipY = botY + spanY * (0.56 + 0.16 * smoothstep(-0.22, 0.46, z));
      return [
        [rootX, ty - 0.012],
        [rootX + (ow - rootX) * 0.36, ty - canyon], // Deep waterslide canyon floor!
        [rootX + (ow - rootX) * 0.64, ty - canyon * 0.82],
        [rootX + (ow - rootX) * 0.86, ty + rimWall], // Dramatic tall double-walled outer canyon rim!
        [ow, ty + rimWall * 0.48],
        [ow * 0.985, lipY],
        [uc + (ow - uc) * 0.48, lipY - spanY * 0.17],
        [uc, botY + spanY * 0.12],
        [rootX + (uc - rootX) * 0.45, botY],
        [rootX, botY + 0.015],
      ];
    },
  };
}
