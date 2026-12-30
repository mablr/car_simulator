import * as THREE from 'three';
import { baked, ensureIndexed, projectAtlasUVs, stampCarbonUV, stampSwatchUV } from './car/atlas';
import { cloneTiledTexture } from './car/canvas';
import { aeroRod, type AirfoilSpanSample, buildSidepodLoft, buildSweptAirfoil } from './car/f1Aero';
import { F1_ATLAS, SWATCH } from './car/f1Atlas';
import { buildPirelliTyreGeometry, createPirelliNormalMap, createPirelliRoughnessMap, createPirelliSoftTexture, createWheelCoverNormalMap } from './car/f1Tyre';
import { F1_REAR, F1_SCREEN, F1_SIDE, type F1ExteriorParams, type F1ExteriorResult, type F1WheelMaterials, NOSE_OFF, PANEL, wingPanelAt } from './car/f1Panels';
import type { F1CarId, TireSpec } from '../physics/carSpec';
import { smoothstep } from '../physics/util';
import type { Shell } from './interior';
import { mirrorStreet } from './reflections';
import {
  brakeRotorPbr,
  brushedMetalPbr,
  carbonTwillPbr,
  meshGrillePbr,
  microFlakeNormal,
} from './pbrTextures';
import { enhanceCarPaint } from './shaders';
import type { Arm } from './suspensionArms';
import { curve, loft, type Point, range } from './surface';
import { makeTeamAeroGeometry } from './car/f1Bodies';
import { createTeamHelmetTexture, createTeamLiveryAtlas, createTeamRoughnessMap, createTeamWheelCoverMap, createTeamWingDecalTexture, TEAM_VISUALS } from './car/f1Livery';
import { createHelmetTexture, createRb19LiveryAtlas, createRb19RoughnessMap, createWingDecalTexture } from './car/rb19Livery';

/**
 * Outside of the five Formula 1 cars of 2023. They are one design to the same rules, and differ by the shape of the
 * sidepods and airbox (car/f1Bodies.ts), by the livery (car/f1Livery.ts, car/rb19Livery.ts) and by the details below.
 */
export function buildF12023Exterior(carId: F1CarId, params: F1ExteriorParams): F1ExteriorResult {
  const { car, shell, windows, brakeLights } = params;
  const { spec } = car;
  /** The RB19 is the car of the solo game: it has details the rivals do without */
  const rb19 = carId === 'rb19';
  const vis = TEAM_VISUALS[carId];
  const aero = makeTeamAeroGeometry(carId);

  const frontZ = spec.front.z;
  const rearZ = spec.rear.z;
  const frontAxleY = spec.front.tire.radius;
  const rearAxleY = spec.rear.tire.radius;
  const frontInX = Math.max(0.50, spec.front.halfTrack - spec.front.tire.width * 0.5 - 0.012);
  const rearInX = Math.max(0.46, spec.rear.halfTrack - spec.rear.tire.width * 0.5 - 0.012);

  // --- Shared PBR Material Suite (`pbrTextures.ts` + `enhanceCarPaint` + `mirrorStreet`) ---
  const liveryMap = rb19 ? createRb19LiveryAtlas() : createTeamLiveryAtlas(carId);
  const liveryRoughnessMap = rb19 ? createRb19RoughnessMap() : createTeamRoughnessMap(carId);
  const paintFlakeNormal = cloneTiledTexture(microFlakeNormal(), 22, 22);
  const carbonPbr = carbonTwillPbr(2, 2);
  const tiPbr = brushedMetalPbr('titanium');
  const grilleBase = meshGrillePbr();
  const radiatorMap = cloneTiledTexture(grilleBase.map, 3, 2);
  const radiatorNormal = cloneTiledTexture(grilleBase.normalMap, 3, 2);
  const radiatorRough = cloneTiledTexture(grilleBase.roughnessMap, 3, 2);
  const wingDecalMap = rb19 ? createWingDecalTexture() : createTeamWingDecalTexture(carId);
  const helmetMap = rb19 ? createHelmetTexture() : createTeamHelmetTexture(carId);

  const paint = mirrorStreet(
    enhanceCarPaint(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: liveryMap,
        roughnessMap: liveryRoughnessMap,
        side: THREE.DoubleSide,
      }),
      {
        metalness: vis.paintMetalness,
        roughness: 1.0,
        clearcoatRoughness: vis.paintClearcoatRoughness,
        envMapIntensity: rb19 ? 1.48 : carId === 'amr23' ? 1.85 : 1.50,
        flopStrength: vis.paintFlopStrength,
      },
    ),
  );
  paint.clearcoat = vis.paintClearcoat;
  paint.clearcoatNormalMap = paintFlakeNormal;
  paint.clearcoatNormalScale = new THREE.Vector2(carId === 'amr23' ? 0.06 : 0.04, carId === 'amr23' ? 0.06 : 0.04);

  const carbon = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: carbonPbr.map,
      normalMap: carbonPbr.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: carbonPbr.roughnessMap,
      metalness: 0.20,
      roughness: 1.0,
      clearcoat: 0.44,
      clearcoatRoughness: 0.18,
      sheen: 0.28,
      sheenRoughness: 0.40,
      sheenColor: new THREE.Color(0x3b465c),
      envMapIntensity: 1.56,
      side: THREE.DoubleSide,
    }),
  );

  const wingDecalMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: wingDecalMap,
      metalness: vis.paintMetalness * 0.75,
      roughness: 0.34,
      clearcoat: rb19 ? 0.26 : Math.min(0.65, vis.paintClearcoat + 0.04),
      clearcoatRoughness: rb19 ? 0.24 : 0.22,
      clearcoatNormalMap: paintFlakeNormal,
      clearcoatNormalScale: new THREE.Vector2(0.03, 0.03),
      envMapIntensity: rb19 ? 1.42 : 1.46,
      side: THREE.DoubleSide,
    }),
  );

  const darkCarbon = new THREE.MeshStandardMaterial({
    color: 0x0f1115,
    roughness: 0.88,
    metalness: 0.04,
    envMapIntensity: 0.36,
    side: THREE.DoubleSide,
  });

  const titanium = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0xd8d5ce,
      map: tiPbr.map,
      normalMap: tiPbr.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: tiPbr.roughnessMap,
      metalness: 0.94,
      roughness: 1.0,
      envMapIntensity: 1.72,
    }),
  );

  const radiatorCoreMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0xd6dce6,
      map: radiatorMap,
      normalMap: radiatorNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: radiatorRough,
      metalness: 0.72,
      roughness: 1.0,
      envMapIntensity: 1.25,
      side: THREE.DoubleSide,
    }),
  );

  const tCamBarMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: vis.tCamHex,
      emissive: vis.tCamEmissiveHex,
      emissiveIntensity: vis.tCamEmissiveHex ? 0.45 : 0,
      metalness: rb19 ? 0.08 : 0.12,
      roughness: 0.24,
      clearcoat: 0.65,
      clearcoatRoughness: 0.14,
      envMapIntensity: 1.38,
    }),
  );

  const exhaustMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0x645b68,
      normalMap: tiPbr.normalMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
      roughnessMap: tiPbr.roughnessMap,
      metalness: 0.94,
      roughness: 0.92,
      iridescence: 0.45,
      iridescenceIOR: 1.6,
      iridescenceThicknessMinimum: 240,
      iridescenceThicknessMaximum: 480,
      envMapIntensity: 1.65,
    }),
  );

  const helmetMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: helmetMap,
      metalness: 0.16,
      roughness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.82,
    }),
  );

  const visorMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: vis.visorHex,
      metalness: 0.95,
      roughness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      iridescence: 1.0,
      iridescenceIOR: 1.52,
      iridescenceThicknessMinimum: 200,
      iridescenceThicknessMaximum: 460,
      envMapIntensity: 2.35,
    }),
  );

  const rainLensCover = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0x5c0508,
      roughness: 0.05,
      metalness: 0.04,
      ior: 1.52,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.95,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    }),
  );

  const rainLightMain = brakeLights[0] ?? new THREE.MeshStandardMaterial({
    color: 0x900808,
    emissive: 0xff1208,
    emissiveIntensity: 0.8,
    roughness: 0.2,
  });
  const rainLightSide = brakeLights[1] ?? rainLightMain;
  const deflectorMat = windows[0] ?? visorMat;

  const add = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
    opts?: { panel?: number | 'skin' | ((x: number) => number); cabin?: boolean; castShadow?: boolean },
  ): THREE.Mesh | null => {
    ensureIndexed(geo);
    if (!geo.attributes.position || geo.attributes.position.count === 0 || !geo.index || geo.index.count === 0) {
      return null;
    }
    const stdMat = mat as THREE.MeshStandardMaterial;
    if ((stdMat.map || stdMat.normalMap || stdMat.roughnessMap) && !geo.attributes.uv) {
      if (mat === paint) stampSwatchUV(geo, SWATCH.primary);
      else if (mat === carbon) stampCarbonUV(geo);
      else if (mat === titanium || mat === radiatorCoreMat || mat === exhaustMat) stampCarbonUV(geo, 3.0);
      else stampSwatchUV(geo, [0.1, 0.1, 0.2, 0.2]);
    }
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = opts?.castShadow ?? true;
    if (opts?.panel !== undefined) m.userData.panel = opts.panel;
    if (opts?.cabin !== undefined) m.userData.cabin = opts.cabin;
    shell.add(m);
    return m;
  };

  // =========================================================================
  // 1. MONOCOQUE SURVIVAL CELL, PER-TEAM NOSECONE & ENGINE COVER CANNONS
  // =========================================================================
  const zTail = -2.26;
  const zNose = 2.74;

  const spineTop = curve([
    [zTail, 0.425],
    [-2.02, 0.485],
    [-1.72, 0.625],
    [-1.30, 0.775],
    [-0.86, rb19 ? 0.890 : 0.892],
    [-0.48, aero.airboxPeakY - 0.008],
    [-0.35, aero.airboxPeakY],
    [-0.24, 0.650],
    [0.44, 0.628],
    [0.72, 0.618],
    [1.22, 0.578],
    [1.68, 0.518],
    [1.96, 0.468],
    [2.32, 0.355],
    [2.58, rb19 ? 0.268 : 0.266],
    [zNose, aero.noseTipY],
  ]);

  const keelBot = curve([
    [zTail, 0.255],
    [-1.96, 0.165],
    [-1.60, 0.088],
    [0.95, 0.088],
    [1.36, 0.168],
    [1.76, 0.252],
    [1.96, 0.272],
    [2.35, rb19 ? 0.220 : 0.218],
    [2.60, rb19 ? 0.185 : 0.184],
    [zNose, rb19 ? 0.165 : 0.164],
  ]);

  const monoHalfW = curve([
    [zTail, 0.115],
    [-1.92, 0.155],
    [-1.50, 0.245],
    [-1.02, 0.315],
    [-0.55, 0.335],
    [-0.10, 0.330],
    [0.45, 0.312],
    [0.92, 0.265],
    [1.42, 0.215],
    [1.96, 0.162],
    [2.34, 0.120],
    [2.60, rb19 ? 0.086 : 0.088],
    [zNose, rb19 ? 0.056 : carId === 'w14' ? 0.064 : 0.054],
  ]);

  const swell = rb19 ? 0 : aero.engineCannonBulge;
  const upperHalfW = curve([
    [zTail, 0.075],
    [-1.90, rb19 ? 0.105 : 0.108],
    [-1.45, 0.175 + swell * 0.4],
    [-0.96, 0.215 + swell * 0.6],
    [-0.52, 0.185 + swell * 0.3],
    [-0.35, aero.airboxHalfW],
    [-0.22, 0.265],
    [0.44, 0.255],
    [0.85, 0.225],
    [1.45, 0.180],
    [1.96, 0.138],
    [2.40, 0.098],
    [zNose, rb19 ? 0.044 : carId === 'w14' ? 0.052 : 0.042],
  ]);

  const fuseZs = [
    ...range(zTail, -0.44, 34),
    ...range(-0.43, -0.22, 12),
    ...range(-0.20, 0.48, 16),
    ...range(0.50, 2.52, 36),
    ...range(2.55, zNose, 8),
  ].filter((z, i, arr) => i === 0 || z - arr[i - 1] > 0.004);

  const fuselageSection = (z: number): Point[] => {
    const bot = keelBot(z);
    const top = spineTop(z);
    const hw = monoHalfW(z);
    const uw = Math.min(hw * 0.96, upperHalfW(z));
    const h = Math.max(0.035, top - bot);

    const cockpitOpen = smoothstep(-0.26, -0.14, z) * (1 - smoothstep(0.36, 0.48, z));
    const cannon = smoothstep(-1.72, -1.25, z) * (1 - smoothstep(-0.55, -0.35, z));
    const tipRound = smoothstep(2.60, zNose, z);
    const wScale = 1 - 0.18 * tipRound;

    const y1 = bot + h * 0.15;
    const y2 = bot + h * 0.36;
    const y3 = bot + h * 0.58;
    const y4 = bot + h * 0.78;
    const y5 = bot + h * 0.92;

    const x0 = hw * 0.72 * wScale;
    const x1 = hw * 0.95 * wScale;
    const x2 = hw * 1.00 * wScale;
    const x3 = (hw * 0.94 + cannon * aero.engineCannonBulge) * wScale;
    const x4 = (uw * 0.96 + cannon * (rb19 ? 0.025 : aero.engineCannonBulge * 0.85)) * wScale;
    const x5 = uw * 0.74 * wScale;

    if (cockpitOpen > 0.02) {
      const dipY = top - cockpitOpen * 0.29;
      const rimX = Math.max(0.08, x5);
      const innerX = Math.max(0.04, rimX - 0.055 * cockpitOpen);
      return [
        [x0, bot],
        [x1, y1],
        [x2, y2],
        [x3, y3],
        [x4, y4],
        [rimX, top],
        [innerX, top - cockpitOpen * 0.04],
        [innerX * 0.78, dipY + 0.03],
        [innerX * 0.35, dipY + 0.006],
        [0, dipY],
      ];
    }

    return [
      [x0, bot],
      [x1, y1],
      [x2, y2],
      [x3, y3],
      [x4, y4],
      [x5, y5],
      [uw * 0.48 * wScale, top - h * 0.025],
      [uw * 0.24 * wScale, top - h * 0.006],
      [uw * 0.10 * wScale, top - h * 0.001],
      [0, top],
    ];
  };

  const noseBow = (x: number, z: number) => {
    const k = Math.min(1, Math.abs(x) / 0.10);
    return -0.045 * k * k * smoothstep(2.45, zNose, z);
  };

  const rawFuselage = loft(fuseZs, fuselageSection, noseBow);
  const fuselageGeo = projectAtlasUVs(rawFuselage, F1_ATLAS);
  add(fuselageGeo, paint, 0, 0, 0, { panel: 'skin', cabin: false });

  // --- What only a crash lays bare: bulkhead at the end of the survival cell, radiators, engine and gearbox
  const ahead = fuselageSection(NOSE_OFF - 0.035).map(([x, y]) => new THREE.Vector2(x * 0.985, y));
  const face = new THREE.Shape([...ahead, ...[...ahead].reverse().slice(1).map((p) => new THREE.Vector2(-p.x, p.y))]);
  add(new THREE.ExtrudeGeometry(face, { depth: 0.02, bevelEnabled: false }), darkCarbon, 0, 0, NOSE_OFF - 0.045, { panel: -1, cabin: false });
  const plate = NOSE_OFF - 0.02;
  for (const s of [-1, 1] as const) {
    for (const y of [0.3, 0.41]) add(new THREE.CylinderGeometry(0.011, 0.011, 0.045, 8).rotateX(Math.PI / 2), titanium, s * 0.115, y, plate, { panel: -1, cabin: false });
    add(new THREE.CylinderGeometry(0.02, 0.02, 0.05, 12).rotateX(Math.PI / 2), titanium, s * 0.045, 0.36, plate, { panel: -1, cabin: false });
    // Dampers and brake cylinders
    if (rb19) add(new THREE.CylinderGeometry(0.014, 0.014, 0.13, 10).rotateZ(Math.PI / 2 + s * 0.25), titanium, s * 0.05, 0.305, plate, { panel: -1, cabin: false });
    // Radiator at a slant in each sidepod, the tubes that take a hit from the side, and a coolant pipe
    add(new THREE.BoxGeometry(0.035, 0.25, 0.66).rotateZ(-s * 0.4), radiatorCoreMat, s * 0.4, 0.37, 0.02, { panel: -1, cabin: false });
    if (rb19) {
      for (let k = 0; k < 9; k++) add(new THREE.BoxGeometry(0.012, 0.235, 0.01).rotateZ(-s * 0.4), darkCarbon, s * 0.42, 0.367, -0.28 + k * 0.075, { panel: -1, cabin: false, castShadow: false });
    }
    for (const y of [0.2, 0.47]) add(new THREE.CylinderGeometry(0.035, 0.045, 0.26, 10).rotateZ(-s * Math.PI / 2), darkCarbon, s * 0.4, y, 0.43, { panel: -1, cabin: false });
    if (rb19) add(new THREE.CylinderGeometry(0.018, 0.018, 0.62, 8).rotateX(Math.PI / 2 - 0.12), titanium, s * 0.37, 0.4, -0.62, { panel: -1, cabin: false });
    // Cylinder bank, and exhaust pipes that come together towards the turbocharger
    add(new THREE.BoxGeometry(0.1, 0.13, 0.42).rotateZ(-s * 0.7), titanium, s * 0.135, 0.5, -0.92, { panel: -1, cabin: false });
    for (let k = 0; rb19 && k < 3; k++) {
      const pipe = new THREE.CatmullRomCurve3([new THREE.Vector3(s * 0.19, 0.47, -0.79 - k * 0.13), new THREE.Vector3(s * 0.225, 0.42, -0.86 - k * 0.12), new THREE.Vector3(s * 0.16, 0.46, -1.2), new THREE.Vector3(s * 0.05, 0.55, -1.27)]);
      add(new THREE.TubeGeometry(pipe, 10, 0.017, 6), titanium, 0, 0, 0, { panel: -1, cabin: false });
    }
  }
  add(new THREE.BoxGeometry(0.42, 0.4, 0.05), darkCarbon, 0, 0.45, -0.6, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.24, 0.26, 0.5), darkCarbon, 0, 0.32, -0.92, { panel: -1, cabin: false });
  if (rb19) {
    add(new THREE.CylinderGeometry(0.07, 0.085, 0.4, 14).rotateX(Math.PI / 2), darkCarbon, 0, 0.625, -0.9, { panel: -1, cabin: false });
    add(new THREE.TorusGeometry(0.06, 0.032, 8, 16), titanium, 0, 0.56, -1.3, { panel: -1, cabin: false });
  }
  add(new THREE.CylinderGeometry(0.1, 0.13, 0.72, 10).rotateX(Math.PI / 2), darkCarbon, 0, 0.33, -1.55, { panel: -1, cabin: false });

  // Cockpit tub floor & FIA headrest surround
  add(new THREE.BoxGeometry(0.36, 0.14, 0.72), darkCarbon, 0, 0.34, 0.08, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.42, 0.13, 0.18), darkCarbon, 0, 0.625, -0.24, { panel: -1, cabin: true });
  for (const s of [-1, 1]) {
    add(new THREE.BoxGeometry(0.055, 0.11, 0.34), darkCarbon, s * 0.215, 0.615, -0.04, { panel: -1, cabin: true });
  }

  // --- Team-Shaped F1 Airbox Intake Opening & Roll-Hoop Collar ---
  const airboxFaceZ = -0.352;
  const aw = aero.airboxHalfW;
  /** Top of the collar around the airbox: what sits on it follows */
  const ayPeak = rb19 ? 0.958 : aero.airboxPeakY;
  /** Rounded triangle: its top, the control point of each shoulder, each lower corner, and how low the bottom edge dips */
  const mouthOf = <T extends THREE.Path>(shape: T, top: number, shoulder: Point, corner: Point, dip: number) => {
    shape.moveTo(0, top);
    shape.quadraticCurveTo(shoulder[0], shoulder[1], corner[0], corner[1]);
    shape.quadraticCurveTo(0, dip, -corner[0], corner[1]);
    shape.quadraticCurveTo(-shoulder[0], shoulder[1], 0, top);
    return shape;
  };
  const intakeShape = rb19
    ? mouthOf(new THREE.Shape(), 0.935, [0.118, 0.918], [0.098, 0.805], 0.778)
    : mouthOf(new THREE.Shape(), ayPeak - 0.025, [aw * 0.86, ayPeak - 0.042], [aw * 0.72, 0.805], 0.778);
  add(ensureIndexed(new THREE.ExtrudeGeometry(intakeShape, { depth: 0.08, bevelEnabled: false })), darkCarbon, 0, 0, airboxFaceZ - 0.072, { panel: -1, cabin: false });

  const collarShape = rb19
    ? mouthOf(new THREE.Shape(), 0.958, [0.145, 0.935], [0.122, 0.785], 0.758)
    : mouthOf(new THREE.Shape(), ayPeak, [aw * 1.05, ayPeak - 0.024], [aw * 0.89, 0.785], 0.758);
  const collarHole = rb19
    ? mouthOf(new THREE.Path(), 0.934, [0.115, 0.916], [0.096, 0.804], 0.780)
    : mouthOf(new THREE.Path(), ayPeak - 0.026, [aw * 0.84, ayPeak - 0.044], [aw * 0.70, 0.804], 0.780);
  collarShape.holes.push(collarHole);
  const collarGeo = ensureIndexed(
    new THREE.ExtrudeGeometry(collarShape, { depth: 0.045, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2 }),
  );
  stampSwatchUV(collarGeo, SWATCH[vis.airboxSwatch]);
  add(collarGeo, paint, 0, 0, airboxFaceZ - 0.025, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.016, 0.135, 0.09), darkCarbon, 0, 0.865, airboxFaceZ - 0.025, { panel: -1, cabin: false });

  // Ferrari SF-23 signature twin "viking horn" airbox mini-winglets!
  if (carId === 'sf23') {
    for (const s of [-1, 1] as const) {
      const horn = baked(new THREE.BoxGeometry(0.010, 0.072, 0.056), s * 0.125, 0.878, -0.39, -0.20, 0, -s * 0.16);
      stampSwatchUV(horn, SWATCH.primary);
      add(horn, paint, 0, 0, 0, { panel: -1, cabin: false });
    }
  }

  // --- Dorsal Shark Fin ---
  const finShape = new THREE.Shape();
  finShape.moveTo(-0.46, ayPeak - 0.016);
  finShape.lineTo(-1.82, 0.785);
  finShape.lineTo(-1.90, 0.560);
  finShape.lineTo(-1.55, 0.620);
  finShape.lineTo(-0.46, 0.855);
  finShape.closePath();
  const finGeo = ensureIndexed(
    new THREE.ExtrudeGeometry(finShape, { depth: 0.018, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.003, bevelSegments: 1 }),
  );
  finGeo.rotateY(-Math.PI / 2).translate(0.009, 0, 0);
  add(projectAtlasUVs(finGeo, F1_ATLAS), paint, 0, 0, 0, { panel: PANEL['engine lid'], cabin: false });

  // --- FIA Onboard T-Cam Pod (Team Driver-Accurate Color + Dual Wide-Angle Lenses) ---
  const tCamStalk = baked(new THREE.BoxGeometry(0.022, 0.068, 0.072), 0, ayPeak + 0.018, -0.345, -0.16, 0, 0);
  stampCarbonUV(tCamStalk, 2.4);
  add(tCamStalk, carbon, 0, 0, 0, { panel: -1, cabin: true });
  const tCamBase = baked(new THREE.BoxGeometry(0.044, 0.018, 0.088), 0, ayPeak - 0.006, -0.348);
  stampCarbonUV(tCamBase, 2.6);
  add(tCamBase, carbon, 0, 0, 0, { panel: -1, cabin: true });
  const tCamBar = baked(new THREE.BoxGeometry(0.242, 0.026, 0.056), 0, ayPeak + 0.046, -0.338);
  add(tCamBar, tCamBarMat, 0, 0, 0, { panel: -1, cabin: true });
  // Subtle red/papaya accent stripe on black T-cams (Leclerc #16 / Norris #4)
  if (carId === 'sf23' || carId === 'mcl60') {
    const tStripe = baked(new THREE.BoxGeometry(0.18, 0.008, 0.058), 0, ayPeak + 0.056, -0.338);
    stampSwatchUV(tStripe, SWATCH.primary);
    add(tStripe, paint, 0, 0, 0, { panel: -1, cabin: true });
  }
  const tCamCenter = baked(new THREE.BoxGeometry(0.068, 0.031, 0.062), 0, ayPeak + 0.046, -0.338);
  stampCarbonUV(tCamCenter, 2.8);
  add(tCamCenter, carbon, 0, 0, 0, { panel: -1, cabin: true });
  for (const s of [-1, 1] as const) {
    const podTip = baked(new THREE.BoxGeometry(0.032, 0.029, 0.060), s * 0.106, ayPeak + 0.046, -0.338);
    stampCarbonUV(podTip, 3.0);
    add(podTip, carbon, 0, 0, 0, { panel: -1, cabin: true });
    for (const dir of [-1, 1] as const) {
      const lz = -0.338 + dir * 0.031;
      add(new THREE.TorusGeometry(0.0085, 0.0018, 8, 16), titanium, s * 0.104, ayPeak + 0.046, lz, { panel: -1, cabin: true, castShadow: false });
      add(new THREE.SphereGeometry(0.0078, 12, 8).scale(1, 1, 0.55), visorMat, s * 0.104, ayPeak + 0.046, lz + dir * 0.0015, { panel: -1, cabin: true, castShadow: false });
    }
  }

  // --- Nosecone L-Shaped Pitot-Tube & Kiel-Probe Rake Sensor ---
  const pitotZ = 1.66;
  const pitotBaseY = spineTop(pitotZ);
  const pitotMast = baked(new THREE.BoxGeometry(0.006, 0.072, 0.018), 0, pitotBaseY + 0.034, pitotZ, 0.14, 0, 0);
  stampCarbonUV(pitotMast, 3.5);
  add(pitotMast, carbon, 0, 0, 0, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.009, 0.011, 0.008, 10), titanium, 0, pitotBaseY + 0.002, pitotZ, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.0028, 0.0034, 0.115, 8).rotateX(Math.PI / 2), titanium, 0, pitotBaseY + 0.068, pitotZ + 0.048, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.0018, 0.0018, 0.048, 6).rotateX(Math.PI / 2), titanium, 0, pitotBaseY + 0.052, pitotZ + 0.022, { panel: -1, cabin: false });
  for (const s of [-1, 1] as const) {
    add(new THREE.CylinderGeometry(0.0016, 0.0016, 0.042, 6).rotateX(Math.PI / 2), titanium, s * 0.014, pitotBaseY + 0.064, pitotZ + 0.024, { panel: -1, cabin: false });
    add(new THREE.BoxGeometry(0.028, 0.003, 0.006), titanium, 0, pitotBaseY + 0.064, pitotZ + 0.006, { panel: -1, cabin: false });
  }

  // --- Nosecone Dzus Cam-Locks & Under-Nose Strakes ---
  for (const s of [-1, 1] as const) {
    for (const [dx, dz] of [[0.105, 2.06], [0.052, 2.09], [0.082, 2.24]] as const) {
      const dy = spineTop(dz) - (dx * dx) * 0.85;
      add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.004, 10), titanium, s * dx, dy + 0.001, dz, { panel: PANEL.bonnet, cabin: false, castShadow: false });
      if (rb19) add(new THREE.BoxGeometry(0.008, 0.003, 0.0018), darkCarbon, s * dx, dy + 0.003, dz, { panel: PANEL.bonnet, cabin: false, castShadow: false });
    }
    const noseStrake = baked(new THREE.BoxGeometry(0.009, 0.044, 0.30), s * 0.092, 0.172, 2.30, 0.16, -s * 0.06, 0);
    stampCarbonUV(noseStrake, 3.0);
    add(noseStrake, carbon, 0, 0, 0, { panel: PANEL.bonnet, cabin: false });
  }

  // =========================================================================
  // 2. AUTHENTIC PER-TEAM 3D AERODYNAMIC SIDEPODS, INLETS & COOLING LOUVERS
  // =========================================================================
  const spZs = [
    ...range(-1.58, -0.85, 16),
    ...range(-0.82, 0.42, 22),
    ...range(0.45, 0.58, 6),
  ];

  // Beneath the sidepods the survival cell is bare carbon, cut along a clean line a little below their top
  if (rb19) {
    const names = ['position', 'normal', 'uv'] as const;
    const data = names.map((n) => Array.from(fuselageGeo.attributes[n].array as Float32Array));
    const above = (v: number) => {
      const [, y, z] = data[0].slice(v * 3, v * 3 + 3);
      return Math.max(y - aero.spTopY(z) + 0.05, z - 0.55, -1.5 - z);
    };
    const cuts = new Map<string, number>();
    const cut = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      let v = cuts.get(key);
      if (v === undefined) {
        v = data[0].length / 3;
        cuts.set(key, v);
        const t = above(a) / (above(a) - above(b));
        for (const list of data) {
          const size = list === data[2] ? 2 : 3;
          for (let c = 0; c < size; c++) list.push(list[a * size + c] + (list[b * size + c] - list[a * size + c]) * t);
        }
      }
      return v;
    };
    const painted: number[] = [];
    const bare: number[] = [];
    const { array } = fuselageGeo.index!;
    for (let t = 0; t < array.length; t += 3) {
      for (const [side, list] of [[1, painted], [-1, bare]] as const) {
        const shape: number[] = [];
        for (let k = 0; k < 3; k++) {
          const [a, b] = [array[t + k], array[t + ((k + 1) % 3)]];
          const [inA, inB] = [above(a) >= 0, above(b) >= 0].map((up) => up === side > 0);
          if (inA) shape.push(a);
          if (inA !== inB) shape.push(cut(a, b));
        }
        for (let k = 2; k < shape.length; k++) list.push(shape[0], shape[k - 1], shape[k]);
      }
    }
    names.forEach((n, k) => fuselageGeo.setAttribute(n, new THREE.Float32BufferAttribute(data[k], k === 2 ? 2 : 3)));
    const flank = fuselageGeo.clone();
    flank.setIndex(bare);
    fuselageGeo.setIndex(painted);
    add(flank, darkCarbon, 0, 0, 0, { panel: 'skin', cabin: false });
  }

  for (const s of [-1, 1] as const) {
    const spPanel = PANEL[s > 0 ? 'left door' : 'right door'];
    const rawPod = buildSidepodLoft(spZs, (z) => aero.sidepodSection(z, monoHalfW), s);
    const podGeo = projectAtlasUVs(rawPod, F1_ATLAS);
    add(podGeo, paint, 0, 0, 0, { panel: spPanel, cabin: false });

    // Per-team radiator mouth geometry & bespoke sidepod aero appendages!
    if (rb19) {
      // Signature RB19 extended lower carbon/navy inlet tray lip ("shark-mouth overbite" at z = +0.58..+0.67)
      const trayGeo = baked(new THREE.BoxGeometry(0.41, 0.022, 0.145), s * 0.545, 0.452, 0.598, 0.04, -s * 0.08, s * 0.04);
      stampCarbonUV(trayGeo);
      add(trayGeo, carbon, 0, 0, 0, { panel: spPanel, cabin: false });

      // High recessed horizontal letterbox radiator mouth (dark intake tunnel + angled PBR mesh radiator matrix core!)
      const mouth = add(new THREE.BoxGeometry(0.38, 0.115, 0.045), darkCarbon, s * 0.545, 0.520, 0.562, { panel: spPanel, cabin: false });
      if (mouth) mouth.rotation.y = -s * 0.08;
      // Recessed angled metallic radiator matrix core (`meshGrillePbr`) clearly catching directional light inside the mail-slot
      const radCore = baked(new THREE.PlaneGeometry(0.355, 0.102), s * 0.545, 0.520, 0.574, -0.26, -s * 0.08, 0);
      add(radCore, radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
      // Horizontal carbon splitter vane + twin vertical radiator intake guide fences inside sidepod mouth
      const vane = add(new THREE.BoxGeometry(0.36, 0.010, 0.068), carbon, s * 0.545, 0.520, 0.586, { panel: spPanel, cabin: false });
      if (vane) {
        vane.rotation.y = -s * 0.08;
        stampCarbonUV(vane.geometry);
      }
      for (const fx of [0.44, 0.65]) {
        const intakeFence = baked(new THREE.BoxGeometry(0.008, 0.108, 0.056), s * fx, 0.520, 0.580, 0, -s * 0.08, 0);
        stampCarbonUV(intakeFence, 3.0);
        add(intakeFence, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      }
    } else if (carId === 'w14') {
      // W14 B-spec: tall narrow oval-rectangular inlet + distinctive projecting horizontal SIS winglet ahead of mouth!
      const mouth = add(new THREE.BoxGeometry(0.28, 0.155, 0.045), darkCarbon, s * 0.525, 0.505, 0.564, { panel: spPanel, cabin: false });
      if (mouth) mouth.rotation.y = -s * 0.08;
      add(baked(new THREE.PlaneGeometry(0.26, 0.14), s * 0.525, 0.505, 0.576, -0.22, -s * 0.08, 0), radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
      // Signature W14 horizontal SIS sidepod mid-winglet + Petronas teal trim lip
      const sisWing = baked(new THREE.BoxGeometry(0.32, 0.022, 0.13), s * 0.515, 0.565, 0.635, 0.06, -s * 0.10, -s * 0.04);
      stampCarbonUV(sisWing, 2.4);
      add(sisWing, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      const sisTrim = baked(new THREE.BoxGeometry(0.30, 0.008, 0.024), s * 0.515, 0.574, 0.695, 0.06, -s * 0.10, -s * 0.04);
      stampSwatchUV(sisTrim, SWATCH.accent);
      add(sisTrim, paint, 0, 0, 0, { panel: spPanel, cabin: false });
    } else if (carId === 'sf23') {
      // Ferrari SF-23: wide sculpted horizontal mouth + twin S-duct bypass outlet slots + recessed bathtub top-deck louver trays!
      const mouth = add(new THREE.BoxGeometry(0.38, 0.118, 0.045), darkCarbon, s * 0.555, 0.522, 0.564, { panel: spPanel, cabin: false });
      if (mouth) mouth.rotation.y = -s * 0.08;
      add(baked(new THREE.PlaneGeometry(0.35, 0.104), s * 0.555, 0.522, 0.576, -0.24, -s * 0.08, 0), radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
      // Recessed bathtub top-deck cooling gill louver tray sitting directly inside the SF-23 bathtub bowl!
      const tubTray = baked(new THREE.BoxGeometry(0.145, 0.012, 0.88), s * 0.51, 0.498, -0.32, -0.18, -s * 0.06, s * 0.08);
      add(tubTray, darkCarbon, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
      for (let k = 0; k < 12; k++) {
        const t = k / 11;
        const gz = 0.08 - t * 0.82;
        const gy = 0.542 - t * 0.135;
        const gx = s * (0.535 - t * 0.065);
        const gill = baked(new THREE.BoxGeometry(0.132, 0.008, 0.028), gx, gy, gz, -0.28, -s * 0.06, s * 0.06);
        stampCarbonUV(gill, 3.2);
        add(gill, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      }
      // S-duct bypass outlet fairing beside cockpit shoulder
      const sDuct = baked(new THREE.BoxGeometry(0.055, 0.026, 0.16), s * 0.34, 0.618, 0.24, -0.12, 0, 0);
      add(sDuct, darkCarbon, 0, 0, 0, { panel: spPanel, cabin: false });
    } else if (carId === 'mcl60') {
      // McLaren MCL60 Austria-spec: sharp overhanging upper eyebrow lip + wide letterbox radiator mouth + cerulean accent!
      const upperBrow = baked(new THREE.BoxGeometry(0.42, 0.020, 0.145), s * 0.548, 0.588, 0.605, -0.04, -s * 0.08, -s * 0.03);
      stampCarbonUV(upperBrow);
      add(upperBrow, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      const lowerTray = baked(new THREE.BoxGeometry(0.40, 0.018, 0.115), s * 0.545, 0.464, 0.585, 0.04, -s * 0.08, s * 0.04);
      stampCarbonUV(lowerTray);
      add(lowerTray, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      const mouth = add(new THREE.BoxGeometry(0.38, 0.106, 0.045), darkCarbon, s * 0.545, 0.526, 0.562, { panel: spPanel, cabin: false });
      if (mouth) mouth.rotation.y = -s * 0.08;
      add(baked(new THREE.PlaneGeometry(0.355, 0.094), s * 0.545, 0.526, 0.574, -0.26, -s * 0.08, 0), radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
    } else {
      // Aston Martin AMR23: wide high radiator mouth + neon lime-yellow canyon rim accent + raised central cooling gill spine!
      const trayGeo = baked(new THREE.BoxGeometry(0.41, 0.020, 0.135), s * 0.550, 0.462, 0.592, 0.04, -s * 0.08, s * 0.04);
      stampCarbonUV(trayGeo);
      add(trayGeo, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      const mouth = add(new THREE.BoxGeometry(0.38, 0.118, 0.045), darkCarbon, s * 0.550, 0.528, 0.564, { panel: spPanel, cabin: false });
      if (mouth) mouth.rotation.y = -s * 0.08;
      add(baked(new THREE.PlaneGeometry(0.355, 0.102), s * 0.550, 0.528, 0.576, -0.26, -s * 0.08, 0), radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
      // Crisp neon lime-yellow waterslide canyon outer lip pinstripe
      const rimStripe = baked(new THREE.BoxGeometry(0.012, 0.014, 1.38), s * 0.72, 0.515, -0.22, -0.18, -s * 0.22, 0);
      stampSwatchUV(rimStripe, SWATCH.accent);
      add(rimStripe, paint, 0, 0, 0, { panel: spPanel, cabin: false });
    }

    // Engine cover shoulder cooling louvers (prominent wide spine gills on AMR23 / W14 / MCL60)
    const louverCount = carId === 'amr23' ? 12 : 10;
    const louverW = carId === 'amr23' ? 0.088 : 0.062;
    const louverBed = rb19
      ? baked(new THREE.BoxGeometry(0.062, 0.012, 0.96), s * 0.258, 0.592, -0.90, -0.22, -s * 0.11, s * 0.42)
      : baked(new THREE.BoxGeometry(louverW, 0.012, 0.98), s * 0.268, 0.596, -0.90, -0.22, -s * 0.11, s * 0.40);
    add(louverBed, darkCarbon, 0, 0, 0, { panel: PANEL['engine lid'], cabin: false, castShadow: false });
    for (let k = 0; k < louverCount; k++) {
      const t = k / (louverCount - 1);
      const gill = rb19
        ? baked(new THREE.BoxGeometry(0.058, 0.009, 0.034), s * (0.292 - t * 0.072), 0.688 - t * 0.195, -0.45 - t * 0.88, -0.34, -s * 0.10, s * 0.44)
        : baked(new THREE.BoxGeometry(louverW * 0.94, 0.009, 0.032), s * (0.296 - t * 0.072), 0.692 - t * 0.198, -0.44 - t * 0.90, -0.34, -s * 0.10, s * 0.42);
      stampCarbonUV(gill, 3.2);
      add(gill, carbon, 0, 0, 0, { panel: PANEL['engine lid'], cabin: false });
    }
  }

  // =========================================================================
  // 3. GROUND-EFFECT VENTURI CARBON FLOOR, EDGE WINGS & 6-CHANNEL DIFFUSER
  // =========================================================================
  const floorShape = new THREE.Shape();
  floorShape.moveTo(0, 1.24);
  floorShape.lineTo(0.165, 1.22);
  floorShape.lineTo(0.22, 0.96);
  floorShape.lineTo(0.79, 0.88);
  floorShape.lineTo(0.825, 0.62);
  floorShape.lineTo(0.815, -1.06);
  floorShape.lineTo(0.74, -1.20);
  floorShape.lineTo(0.51, -1.28);
  floorShape.lineTo(0.495, -2.18);
  floorShape.lineTo(-0.495, -2.18);
  floorShape.lineTo(-0.51, -1.28);
  floorShape.lineTo(-0.74, -1.20);
  floorShape.lineTo(-0.815, -1.06);
  floorShape.lineTo(-0.825, 0.62);
  floorShape.lineTo(-0.79, 0.88);
  floorShape.lineTo(-0.22, 0.96);
  floorShape.lineTo(-0.165, 1.22);
  floorShape.closePath();

  const floorGeo = ensureIndexed(
    new THREE.ExtrudeGeometry(floorShape, { depth: 0.024, bevelEnabled: true, bevelSize: 0.005, bevelThickness: 0.004, bevelSegments: 1 }),
  );
  floorGeo.rotateX(Math.PI / 2).translate(0, 0.094, 0);
  stampCarbonUV(floorGeo, 1.2);
  add(floorGeo, carbon, 0, 0, 0, { panel: 'skin', cabin: false });

  add(new THREE.BoxGeometry(0.30, 0.012, 3.05), darkCarbon, 0, 0.062, -0.35, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.26, 0.010, 0.44), titanium, 0, 0.059, -1.78, { panel: -1, cabin: false });

  for (const s of rb19 ? [-1, 1] : []) {
    for (const sz of [-1.64, -1.92]) {
      add(new THREE.CylinderGeometry(0.008, 0.008, 0.004, 8), darkCarbon, s * 0.092, 0.054, sz, { panel: -1, cabin: false, castShadow: false });
    }
  }

  const edgeZs = range(-1.06, 0.52, 18);
  for (const s of [-1, 1] as const) {
    const edgePanel = PANEL[s > 0 ? 'left wing' : 'right wing'];
    const fenceXs = [0.32, 0.48, 0.64, 0.785];
    for (let k = 0; k < fenceXs.length; k++) {
      const fx = fenceXs[k];
      const fHeight = k === 3 ? 0.165 : 0.115 + k * 0.012;
      const fZ = 0.78 + (3 - k) * 0.035;
      const fence = baked(new THREE.BoxGeometry(0.014, fHeight, 0.34), s * fx, 0.075 + fHeight * 0.5, fZ, 0, -s * (0.14 + k * 0.05), 0);
      stampCarbonUV(fence);
      add(fence, carbon, 0, 0, 0, { panel: edgePanel, cabin: false });
    }

    const edgeScrollGeo = buildSidepodLoft(
      edgeZs,
      (z) => {
        const fwdScroll = smoothstep(-0.15, 0.46, z);
        const rearKick = smoothstep(-0.72, -1.06, z);
        const innerX = 0.812 - rearKick * 0.032;
        const outerX = 0.878 - rearKick * 0.038;
        const baseY = 0.086 + rearKick * 0.014;
        const curlH = 0.036 + fwdScroll * 0.024 + rearKick * 0.016;
        return [
          [innerX, baseY + 0.010],
          [innerX + 0.032, baseY + 0.016 + fwdScroll * 0.008],
          [outerX - 0.008, baseY + curlH],
          [outerX, baseY + curlH - 0.006],
          [outerX - 0.005, baseY + 0.006],
          [innerX + 0.025, baseY],
          [innerX, baseY - 0.002],
        ];
      },
      s,
    );
    stampCarbonUV(edgeScrollGeo, 2.2);
    add(edgeScrollGeo, carbon, 0, 0, 0, { panel: edgePanel, cabin: false });

    // Signature team accent pinstripe along the Venturi floor edge wing!
    const edgeTrim = baked(new THREE.BoxGeometry(0.010, rb19 ? 0.009 : 0.010, 1.50), s * 0.872, 0.128, -0.27, 0, 0, s * 0.18);
    stampSwatchUV(edgeTrim, SWATCH[vis.edgeTrimSwatch]);
    add(edgeTrim, paint, 0, 0, 0, { panel: edgePanel, cabin: false });

    for (const bz of [0.42, 0.08, -0.26, -0.60, -0.92]) {
      const stay = aeroRod([s * 0.775, 0.098, bz], [s * 0.848, 0.118, bz - 0.02], 0.006, 0.009);
      stampCarbonUV(stay, 4.0);
      add(stay, titanium, 0, 0, 0, { panel: edgePanel, cabin: false });
    }
    const kickVane = baked(new THREE.BoxGeometry(0.014, 0.092, 0.25), s * 0.72, 0.128, -1.14, 0, s * 0.28, 0);
    stampCarbonUV(kickVane);
    add(kickVane, carbon, 0, 0, 0, { panel: edgePanel, cabin: false });
  }

  // Rear Venturi Diffuser Ramp, Trailing Gurney Lip & 6 Sculpted Carbon Diffuser Strakes
  const diffPanel = PANEL['rear bumper'];
  const diffRoof = baked(new THREE.BoxGeometry(0.98, 0.022, 0.55), 0, 0.195, -2.02, 0.42, 0, 0);
  stampCarbonUV(diffRoof);
  add(diffRoof, carbon, 0, 0, 0, { panel: diffPanel, cabin: false });
  const diffGurney = baked(new THREE.BoxGeometry(0.98, 0.016, 0.022), 0, 0.288, -2.255, 0.15, 0, 0);
  stampCarbonUV(diffGurney, 2.4);
  add(diffGurney, carbon, 0, 0, 0, { panel: diffPanel, cabin: false });
  for (const dx of [-0.485, -0.34, -0.185, 0.185, 0.34, 0.485]) {
    const isOuter = Math.abs(dx) > 0.45;
    const strakeShape = new THREE.Shape();
    strakeShape.moveTo(-1.74, 0.068);
    strakeShape.lineTo(-2.25, 0.068);
    strakeShape.lineTo(-2.26, isOuter ? 0.305 : 0.288);
    strakeShape.lineTo(-2.12, isOuter ? 0.255 : 0.238);
    strakeShape.lineTo(-1.74, 0.118);
    strakeShape.closePath();
    const sGeo = ensureIndexed(
      new THREE.ExtrudeGeometry(strakeShape, { depth: 0.012, bevelEnabled: true, bevelSize: 0.002, bevelThickness: 0.002, bevelSegments: 1 }),
    );
    sGeo.rotateY(-Math.PI / 2).translate(dx + 0.006, 0, 0);
    stampCarbonUV(sGeo, 2.2);
    add(sGeo, carbon, 0, 0, 0, { panel: diffPanel, cabin: false });
  }

  // =========================================================================
  // 4. SWEEPING 4-ELEMENT 2023 GROUND-EFFECT FRONT WING
  // =========================================================================
  const fwSpan = 0.975;
  const fwXs = range(-fwSpan, fwSpan, 24);

  const buildFrontElement = (
    zCenter: number,
    sweepBack: number,
    yCenter: number,
    yOutboard: number,
    chordCenter: number,
    chordOutboard: number,
    pitchDeg: number,
    thick: number,
    camber: number,
    mat: THREE.Material,
    uvRect: readonly [number, number, number, number] = [0, 0, 1, 1],
  ) => {
    const samples: AirfoilSpanSample[] = fwXs.map((x) => {
      const t = Math.abs(x) / fwSpan;
      const t2 = t * t;
      const spoonDip = -0.014 * (1 - smoothstep(0.0, 0.32, t));
      return {
        x,
        y: yCenter + (yOutboard - yCenter) * Math.pow(t, 1.35) + spoonDip,
        zLead: zCenter - sweepBack * Math.pow(t, 1.25),
        chord: chordCenter + (chordOutboard - chordCenter) * t2,
        pitchRad: THREE.MathUtils.degToRad(pitchDeg * (0.62 + 0.45 * smoothstep(0.15, 0.72, t) * (1 - 0.35 * smoothstep(0.75, 1, t)))),
        thickness: thick,
        camber,
      };
    });
    const geo = buildSweptAirfoil(samples, uvRect);
    if (mat === carbon) stampCarbonUV(geo, 2.0);
    add(geo, mat, 0, 0, 0, { panel: wingPanelAt, cabin: false });
  };

  buildFrontElement(2.825, 0.21, 0.102, 0.128, 0.165, 0.135, 7, 0.018, 0.008, carbon);
  buildFrontElement(2.695, 0.20, 0.134, 0.168, 0.128, 0.108, 14, 0.015, 0.007, carbon);
  const el3Samples: AirfoilSpanSample[] = fwXs.map((x) => {
    const t = Math.abs(x) / fwSpan;
    return {
      x,
      y: 0.168 + 0.042 * Math.pow(t, 1.3),
      zLead: 2.585 - 0.18 * Math.pow(t, 1.2),
      chord: 0.112 - 0.022 * t * t,
      pitchRad: THREE.MathUtils.degToRad(21 * (0.65 + 0.4 * Math.sin(t * Math.PI))),
      thickness: 0.014,
      camber: 0.006,
    };
  });
  const el3Geo = buildSweptAirfoil(el3Samples);
  stampSwatchUV(el3Geo, SWATCH.primary);
  add(el3Geo, paint, 0, 0, 0, { panel: wingPanelAt, cabin: false });
  buildFrontElement(2.495, 0.15, 0.206, 0.258, 0.105, 0.088, 28, 0.013, 0.006, wingDecalMat, [0.06, 0.52, 0.94, 0.98]);

  for (const s of [-1, 1] as const) {
    const pylon = baked(new THREE.BoxGeometry(0.016, 0.095, 0.22), s * 0.072, 0.145, 2.61, 0.08, 0, 0);
    stampCarbonUV(pylon);
    add(pylon, carbon, 0, 0, 0, { panel: wingPanelAt, cabin: false });

    for (const sx of [0.28, 0.54, 0.78]) {
      add(new THREE.BoxGeometry(0.007, 0.085, 0.018), titanium, s * sx, 0.195, 2.53 - sx * 0.17, { panel: wingPanelAt, cabin: false });
    }
    for (const ax of [0.34, 0.64]) {
      const tz = 2.475 - ax * 0.165;
      const ty = 0.215 + ax * 0.052;
      const turnbuckle = aeroRod([s * ax, ty - 0.018, tz + 0.048], [s * ax, ty + 0.032, tz - 0.022], 0.007, 0.009);
      stampCarbonUV(turnbuckle, 4.0);
      add(turnbuckle, titanium, 0, 0, 0, { panel: wingPanelAt, cabin: false });
      if (rb19) {
        // Hexagonal sleeve of the adjuster, and its ears
        add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.022, 6).rotateX(0.92), titanium, s * ax, ty + 0.007, tz + 0.013, { panel: wingPanelAt, cabin: false });
        add(new THREE.BoxGeometry(0.012, 0.014, 0.014), titanium, s * ax, ty + 0.032, tz - 0.022, { panel: wingPanelAt, cabin: false });
      }
    }

    const epShape = new THREE.Shape();
    epShape.moveTo(2.65, 0.102);
    epShape.lineTo(2.26, 0.108);
    epShape.lineTo(2.22, 0.345);
    epShape.quadraticCurveTo(2.38, 0.355, 2.58, 0.265);
    epShape.quadraticCurveTo(2.68, 0.195, 2.65, 0.102);
    epShape.closePath();
    const epGeo = ensureIndexed(
      new THREE.ExtrudeGeometry(epShape, { depth: 0.018, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 2 }),
    );
    epGeo.rotateY(-Math.PI / 2).translate(s > 0 ? fwSpan + 0.012 : -fwSpan + 0.006, 0, 0);
    epGeo.translate(-s * fwSpan, -0.10, 0);
    epGeo.rotateZ(s * 0.09);
    epGeo.translate(s * fwSpan, 0.10, 0);
    stampCarbonUV(epGeo);
    add(epGeo, carbon, 0, 0, 0, { panel: wingPanelAt, cabin: false });

    const diveplane = baked(new THREE.BoxGeometry(0.048, 0.012, 0.22), s * (fwSpan + 0.022), 0.185, 2.40, 0.22, 0, s * 0.12);
    stampCarbonUV(diveplane);
    add(diveplane, carbon, 0, 0, 0, { panel: wingPanelAt, cabin: false });
    const fwFlash = baked(rb19 ? new THREE.BoxGeometry(0.008, 0.042, 0.16) : new THREE.BoxGeometry(0.009, 0.044, 0.18), s * (fwSpan + 0.016), 0.268, 2.38, -0.12, 0, s * 0.09);
    stampSwatchUV(fwFlash, SWATCH[vis.fwFlashSwatch]);
    add(fwFlash, paint, 0, 0, 0, { panel: wingPanelAt, cabin: false });
  }

  // =========================================================================
  // 5. REAR WING, TEAM PYLON(S), DRS ACTUATOR, BEAM WING & FIA RAIN LIGHT
  // =========================================================================
  const rwPanel = PANEL['rear bumper'];
  const rwSpan = 0.51;
  const rwXs = range(-rwSpan, rwSpan, 18);

  const rwMainSamples: AirfoilSpanSample[] = rwXs.map((x) => {
    const t = Math.abs(x) / rwSpan;
    const spoon = (rb19 ? -0.028 : carId === 'sf23' ? -0.036 : -0.026) * (1 - smoothstep(0.0, 0.65, t));
    const tipCurve = 0.032 * smoothstep(0.75, 1.0, t);
    return {
      x,
      y: 0.775 + spoon + tipCurve,
      zLead: -2.185 - 0.025 * t * t,
      chord: 0.295 - 0.035 * t * t,
      pitchRad: THREE.MathUtils.degToRad(14 - 4 * t),
      thickness: 0.024,
      camber: 0.016,
    };
  });
  const rwMainGeo = buildSweptAirfoil(rwMainSamples);
  stampCarbonUV(rwMainGeo, 1.8);
  add(rwMainGeo, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });

  const rwDrsSamples: AirfoilSpanSample[] = rwXs.map((x) => {
    const t = Math.abs(x) / rwSpan;
    const tipCurve = 0.018 * smoothstep(0.78, 1.0, t);
    return {
      x,
      y: 0.875 + tipCurve,
      zLead: -2.355 - 0.018 * t * t,
      chord: 0.225 - 0.018 * t * t,
      pitchRad: THREE.MathUtils.degToRad(34),
      thickness: 0.016,
      camber: 0.010,
    };
  });
  const rwDrsGeo = buildSweptAirfoil(rwDrsSamples, [0.04, 0.52, 0.96, 0.98]);
  add(rwDrsGeo, wingDecalMat, 0, 0, 0, { panel: rwPanel, cabin: false });

  // Single central swan-neck pylon (W14 / MCL60 / AMR23) or Twin sculpted swan-neck pylons (SF-23)!
  const pylonXs = aero.twinRearPylon ? [-0.072, 0.072] : [0];
  for (const px of pylonXs) {
    const swanShape = new THREE.Shape();
    swanShape.moveTo(-1.86, 0.445);
    swanShape.lineTo(-2.14, 0.445);
    swanShape.quadraticCurveTo(-2.16, 0.72, -2.23, 0.815);
    swanShape.lineTo(-2.39, 0.845);
    swanShape.lineTo(-2.39, 0.885);
    swanShape.quadraticCurveTo(-2.14, 0.885, -2.06, 0.765);
    swanShape.quadraticCurveTo(-2.01, 0.62, -1.86, 0.495);
    swanShape.closePath();
    const thickness = aero.twinRearPylon ? 0.014 : 0.022;
    const swanGeo = ensureIndexed(new THREE.ExtrudeGeometry(swanShape, { depth: thickness, bevelEnabled: false }));
    swanGeo.rotateY(-Math.PI / 2).translate(px + thickness * 0.5, 0, 0);
    stampCarbonUV(swanGeo);
    add(swanGeo, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });
  }

  // DRS Actuator Pod & Brushed-Titanium Hydraulic Linkage
  const drsPod = baked(new THREE.BoxGeometry(0.056, 0.072, 0.24), 0, 0.862, -2.30, 0.14, 0, 0);
  stampCarbonUV(drsPod);
  add(drsPod, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });
  add(new THREE.CylinderGeometry(0.0075, 0.0075, 0.102, 10).rotateX(Math.PI / 2 - 0.22), titanium, 0, 0.905, -2.412, { panel: rwPanel, cabin: false });
  if (rb19) add(new THREE.CylinderGeometry(0.0055, 0.0055, 0.036, 8).rotateZ(Math.PI / 2), titanium, 0, 0.922, -2.456, { panel: rwPanel, cabin: false });
  for (const s of [-1, 1] as const) {
    const clevisArm = aeroRod([s * 0.014, 0.888, -2.375], [s * 0.016, 0.924, -2.456], 0.006, 0.010);
    stampCarbonUV(clevisArm, 4.0);
    add(clevisArm, titanium, 0, 0, 0, { panel: rwPanel, cabin: false });
    if (rb19) add(new THREE.BoxGeometry(0.008, 0.024, 0.024), titanium, s * 0.016, 0.932, -2.458, { panel: rwPanel, cabin: false });
  }

  // Dual-Element Lower Beam Wing
  const beamXs = range(-0.485, 0.485, 14);
  for (const [bz, by, pitch] of [[-2.08, 0.345, 16], [-2.22, 0.415, 22]] as const) {
    const beamSamples: AirfoilSpanSample[] = beamXs.map((x) => {
      const t = Math.abs(x) / 0.485;
      return {
        x,
        y: by + 0.018 * t * t,
        zLead: bz - 0.02 * t * t,
        chord: 0.155,
        pitchRad: THREE.MathUtils.degToRad(pitch),
        thickness: 0.014,
        camber: 0.008,
      };
    });
    const beamGeo = buildSweptAirfoil(beamSamples);
    stampCarbonUV(beamGeo, 2.0);
    add(beamGeo, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });
  }

  // Curved 2023 Rear Wing Endplates + Team Outer Graphics + FIA LED Rain Strips
  for (const s of [-1, 1] as const) {
    const rwEpShape = new THREE.Shape();
    rwEpShape.moveTo(-2.06, 0.325);
    rwEpShape.lineTo(-2.45, 0.325);
    rwEpShape.lineTo(-2.55, 0.56);
    rwEpShape.lineTo(-2.58, 0.945);
    rwEpShape.quadraticCurveTo(-2.40, 0.975, -2.18, 0.925);
    rwEpShape.quadraticCurveTo(-2.12, 0.72, -2.06, 0.325);
    rwEpShape.closePath();
    const rwEpGeo = ensureIndexed(
      new THREE.ExtrudeGeometry(rwEpShape, { depth: 0.018, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 2 }),
    );
    rwEpGeo.rotateY(-Math.PI / 2).translate(s > 0 ? rwSpan + 0.014 : -rwSpan + 0.004, 0, 0);
    stampCarbonUV(rwEpGeo);
    add(rwEpGeo, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });

    const decalPlane = ensureIndexed(new THREE.PlaneGeometry(0.42, 0.25));
    const uvAttr = decalPlane.attributes.uv;
    for (let i = 0; i < uvAttr.count; i++) {
      uvAttr.setXY(i, uvAttr.getX(i), 0.04 + uvAttr.getY(i) * 0.42);
    }
    decalPlane.rotateY(s > 0 ? Math.PI / 2 : -Math.PI / 2);
    add(decalPlane, wingDecalMat, s * (rwSpan + 0.022), 0.745, -2.355, { panel: rwPanel, cabin: false, castShadow: false });

    add(new THREE.BoxGeometry(0.014, 0.145, 0.016), s > 0 ? rainLightSide : rainLightMain, s * (rwSpan + 0.005), 0.585, -2.555, { panel: rwPanel, cabin: false, castShadow: false });
    add(new THREE.BoxGeometry(0.016, 0.150, 0.008), rainLensCover, s * (rwSpan + 0.005), 0.585, -2.564, { panel: rwPanel, cabin: false, castShadow: false });
  }

  // Central Heat-Blued Inconel V6 Exhaust + Twin Brushed-Titanium Wastegate Micro-Pipes
  add(new THREE.CylinderGeometry(0.044, 0.048, 0.22, 24, 1, true).rotateX(Math.PI / 2), exhaustMat, 0, 0.435, -2.26, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.039, 0.039, 0.02, 20).rotateX(Math.PI / 2), darkCarbon, 0, 0.435, -2.345, { panel: -1, cabin: false });
  for (const s of [-1, 1] as const) {
    add(new THREE.CylinderGeometry(0.0155, 0.0165, 0.19, 14, 1, true).rotateX(Math.PI / 2), titanium, s * 0.068, 0.422, -2.255, { panel: -1, cabin: false });
    add(new THREE.CylinderGeometry(0.013, 0.013, 0.016, 12).rotateX(Math.PI / 2), darkCarbon, s * 0.068, 0.422, -2.338, { panel: -1, cabin: false });
  }

  // Rear Carbon Impact Structure Box + Backlit FIA Rear Rain Light
  const crashBox = baked(new THREE.BoxGeometry(0.115, 0.125, 0.24), 0, 0.295, -2.31);
  stampCarbonUV(crashBox);
  add(crashBox, carbon, 0, 0, 0, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.068, 0.096, 0.014), darkCarbon, 0, 0.295, -2.432, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.056, 0.084, 0.018), rainLightMain, 0, 0.295, -2.436, { panel: -1, cabin: false, castShadow: false });
  add(new THREE.BoxGeometry(0.060, 0.088, 0.008), rainLensCover, 0, 0.295, -2.446, { panel: -1, cabin: false, castShadow: false });

  // =========================================================================
  // 6. EXPOSED CARBON DOUBLE-WISHBONE SUSPENSION (24 ARMS — 6 PER WHEEL!)
  // =========================================================================
  const arms: Arm[] = [];
  const addCarbonRod = (a: [number, number, number], b: [number, number, number], h = 0.015, c = 0.036) => {
    const [inner, outer] = Math.abs(a[0]) < Math.abs(b[0]) ? [a, b] : [b, a];
    const front = outer[2] > 0;
    const left = outer[0] > 0;
    const hub = new THREE.Vector3((left ? 1 : -1) * (front ? spec.front : spec.rear).halfTrack, front ? frontAxleY : rearAxleY, front ? frontZ : rearZ);
    arms.push({ wheel: (front ? 0 : 2) + (left ? 0 : 1), inner: new THREE.Vector3(...inner), outer: new THREE.Vector3(...outer).sub(hub), height: h, chord: c });
  };

  for (const s of [-1, 1] as const) {
    const fUpOut: [number, number, number] = [s * frontInX, frontAxleY + 0.105, frontZ];
    const fLoOut: [number, number, number] = [s * frontInX, frontAxleY - 0.115, frontZ];
    const fStrOut: [number, number, number] = [s * frontInX, frontAxleY - 0.02, frontZ - 0.075];

    addCarbonRod([s * 0.155, 0.455, frontZ + 0.12], fUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.195, 0.412, frontZ - 0.30], fUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.140, 0.255, frontZ + 0.08], fLoOut, 0.015, 0.048);
    addCarbonRod([s * 0.185, 0.242, frontZ - 0.34], fLoOut, 0.015, 0.048);
    // MCL60 ran front pullrod (like RB19); W14/SF-23/AMR23 ran front pushrod!
    if (rb19 || carId === 'mcl60') {
      addCarbonRod([s * (frontInX - 0.015), frontAxleY + 0.085, frontZ - 0.02], [s * 0.165, 0.235, frontZ - 0.24], 0.013, 0.026);
    } else {
      addCarbonRod([s * (frontInX - 0.015), frontAxleY - 0.095, frontZ - 0.02], [s * 0.162, 0.470, frontZ - 0.14], 0.013, 0.026);
    }
    addCarbonRod([s * 0.155, 0.335, frontZ - 0.08], fStrOut, 0.012, 0.028);

    const rUpOut: [number, number, number] = [s * rearInX, rearAxleY + 0.105, rearZ];
    const rLoOut: [number, number, number] = [s * rearInX, rearAxleY - 0.115, rearZ];

    addCarbonRod([s * 0.195, 0.455, rearZ + 0.24], rUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.145, 0.442, rearZ - 0.24], rUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.180, 0.235, rearZ + 0.26], rLoOut, 0.015, 0.048);
    addCarbonRod([s * 0.140, 0.232, rearZ - 0.24], rLoOut, 0.015, 0.048);
    addCarbonRod([s * 0.165, 0.352, rearZ], [s * rearInX, rearAxleY, rearZ], 0.018, 0.042);
    // W14/SF-23/AMR23 ran rear pullrod; RB19 and MCL60 ran rear pushrod!
    if (rb19 || carId === 'mcl60') {
      addCarbonRod([s * (rearInX - 0.015), rearAxleY - 0.095, rearZ + 0.02], [s * 0.185, 0.492, rearZ + 0.22], 0.013, 0.026);
    } else {
      addCarbonRod([s * (rearInX - 0.015), rearAxleY + 0.085, rearZ + 0.02], [s * 0.165, 0.235, rearZ + 0.18], 0.013, 0.026);
    }
  }

  // =========================================================================
  // 7. TITANIUM/CARBON HALO (TEAM ACCENTS), DRIVER HELMET & AERO SIDE MIRRORS
  // =========================================================================
  const haloHoopCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.285, 0.722, -0.34),
    new THREE.Vector3(0.292, 0.835, -0.02),
    new THREE.Vector3(0.215, 0.880, 0.33),
    new THREE.Vector3(0.0, 0.878, 0.525),
    new THREE.Vector3(-0.215, 0.880, 0.33),
    new THREE.Vector3(-0.292, 0.835, -0.02),
    new THREE.Vector3(-0.285, 0.722, -0.34),
  ]);
  const haloHoopGeo = ensureIndexed(new THREE.TubeGeometry(haloHoopCurve, 44, 0.026, 10, false));
  if (carId === 'sf23' || carId === 'amr23') {
    stampSwatchUV(haloHoopGeo, SWATCH.primary);
    add(haloHoopGeo, paint, 0, 0, 0, { panel: -1, cabin: true });
  } else {
    stampCarbonUV(haloHoopGeo, 2.5);
    add(haloHoopGeo, carbon, 0, 0, 0, { panel: -1, cabin: true });
  }

  // Team accent stripe along upper Halo shoulders (Cerulean Blue on MCL60, Neon Lime on AMR23, Petronas Teal on W14!)
  for (const s of rb19 ? [] : [-1, 1]) {
    const haloAccentCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * 0.295, 0.848, -0.02),
      new THREE.Vector3(s * 0.222, 0.892, 0.32),
      new THREE.Vector3(s * 0.08, 0.892, 0.48),
    ]);
    const accentGeo = ensureIndexed(new THREE.TubeGeometry(haloAccentCurve, 16, 0.0085, 8, false));
    stampSwatchUV(accentGeo, SWATCH.accent);
    add(accentGeo, paint, 0, 0, 0, { panel: -1, cabin: true });
  }

  const haloPylonCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.878, 0.525),
    new THREE.Vector3(0, 0.755, 0.585),
    new THREE.Vector3(0, 0.618, 0.625),
  ]);
  const haloPylonGeo = ensureIndexed(new THREE.TubeGeometry(haloPylonCurve, 12, 0.020, 8, false));
  haloPylonGeo.translate(0, 0, -0.575).scale(0.82, 1, 1.25).translate(0, 0, 0.575);
  stampCarbonUV(haloPylonGeo, 3.0);
  add(haloPylonGeo, carbon, 0, 0, 0, { panel: -1, cabin: true });

  const windDeflector = baked(new THREE.BoxGeometry(0.26, 0.032, 0.012), 0, 0.638, 0.635, -0.52, 0, 0);
  add(windDeflector, deflectorMat, 0, 0, 0, { panel: -1, cabin: true, castShadow: false });

  // Sculpted Driver + Team-Specific 2023 Helmet
  const shoulders = baked(new THREE.CylinderGeometry(0.165, 0.21, 0.20, 16), 0, 0.515, -0.04);
  shoulders.scale(1.15, 1, 0.72);
  stampSwatchUV(shoulders, SWATCH.primary);
  add(shoulders, paint, 0, 0, 0, { panel: -1, cabin: true });

  const hans = baked(new THREE.TorusGeometry(0.105, 0.018, 8, 20, Math.PI * 1.25), 0, 0.605, -0.055, Math.PI / 2, 0, -Math.PI * 0.125);
  stampCarbonUV(hans);
  add(hans, carbon, 0, 0, 0, { panel: -1, cabin: true });

  const helmetShell = ensureIndexed(new THREE.SphereGeometry(0.124, 24, 18));
  helmetShell.scale(0.95, 1.02, 1.14);
  add(helmetShell, helmetMat, 0, 0.718, -0.052, { panel: -1, cabin: true });

  const visorGeo = ensureIndexed(
    new THREE.SphereGeometry(0.128, 20, 10, Math.PI * 0.14, Math.PI * 0.72, Math.PI * 0.34, Math.PI * 0.22),
  );
  visorGeo.scale(0.95, 1.02, 1.14);
  add(visorGeo, visorMat, 0, 0.718, -0.052, { panel: -1, cabin: true, castShadow: false });

  const helmetSpoiler = baked(new THREE.BoxGeometry(0.145, 0.032, 0.055), 0, 0.755, -0.175, -0.22, 0, 0);
  stampCarbonUV(helmetSpoiler);
  add(helmetSpoiler, carbon, 0, 0, 0, { panel: -1, cabin: true });

  if (rb19) {
    // Bell HP77 top transparent/carbon helmet intake scoop vents + crown exhaust ducts
    for (const vx of [-0.036, 0, 0.036]) {
      const scoop = baked(new THREE.BoxGeometry(0.022, 0.014, 0.038), vx, 0.836 - Math.abs(vx) * 0.22, 0.008 - Math.abs(vx) * 0.15, 0.28, 0, 0);
      add(scoop, deflectorMat, 0, 0, 0, { panel: -1, cabin: true, castShadow: false });
      const ventMouth = baked(new THREE.BoxGeometry(0.016, 0.007, 0.010), vx, 0.834 - Math.abs(vx) * 0.22, 0.026 - Math.abs(vx) * 0.15, 0.28, 0, 0);
      add(ventMouth, darkCarbon, 0, 0, 0, { panel: -1, cabin: true, castShadow: false });
    }
    for (const s of [-1, 1] as const) {
      // Rear crown carbon exhaust vent pods
      const crownVent = baked(new THREE.BoxGeometry(0.024, 0.011, 0.044), s * 0.042, 0.822, -0.098, -0.32, 0, -s * 0.18);
      stampCarbonUV(crownVent, 3.2);
      add(crownVent, carbon, 0, 0, 0, { panel: -1, cabin: true });
      // Tiny titanium visor tear-off posts + visor pivot hinge discs
      add(new THREE.CylinderGeometry(0.0032, 0.0032, 0.009, 8).rotateX(Math.PI / 2), titanium, s * 0.082, 0.728, 0.064, { panel: -1, cabin: true, castShadow: false });
      add(new THREE.CylinderGeometry(0.0085, 0.0085, 0.006, 10).rotateZ(Math.PI / 2), titanium, s * 0.118, 0.724, -0.022, { panel: -1, cabin: true, castShadow: false });
    }
    // Sculpted carbon Bell HP77 chin aero lip spoiler (gurney strip under chin bar)
    const chinLip = baked(new THREE.TorusGeometry(0.104, 0.0095, 6, 18, Math.PI * 0.72), 0, 0.654, -0.012, Math.PI / 2, 0, Math.PI * 0.14);
    stampCarbonUV(chinLip, 3.2);
    add(chinLip, carbon, 0, 0, 0, { panel: -1, cabin: true });
  }

  // Sculpted F1 Aero Side Mirrors
  for (const s of [-1, 1] as const) {
    const mPanel = PANEL[s > 0 ? 'left mirror' : 'right mirror'];
    const mirrorPod = baked(new THREE.BoxGeometry(0.145, 0.044, 0.072), s * 0.46, 0.672, 0.42, 0, -s * 0.16, 0);
    stampSwatchUV(mirrorPod, SWATCH.primary);
    add(mirrorPod, paint, 0, 0, 0, { panel: mPanel, cabin: true });
    const mGlass = baked(new THREE.PlaneGeometry(0.122, 0.032).rotateY(Math.PI), s * 0.46, 0.672, 0.382, 0, -s * 0.16, 0);
    add(mGlass, visorMat, 0, 0, 0, { panel: mPanel, cabin: true, castShadow: false });
    const inStalk = aeroRod([s * 0.29, 0.625, 0.43], [s * 0.41, 0.665, 0.42], 0.010, 0.026);
    stampCarbonUV(inStalk);
    add(inStalk, carbon, 0, 0, 0, { panel: mPanel, cabin: true });
    const outStalk = aeroRod([s * 0.49, 0.592, 0.41], [s * 0.49, 0.658, 0.42], 0.010, 0.024);
    stampCarbonUV(outStalk);
    add(outStalk, carbon, 0, 0, 0, { panel: mPanel, cabin: true });
  }

  // =========================================================================
  // 8. INTERIOR SHELL FACTORY (Deformer-Compatible Indexed BufferGeometry)
  // =========================================================================
  const makeInteriorShell = (): Shell => {
    const coamingZs = range(-0.46, 0.64, 28);
    const coamingGeo = loft(
      coamingZs,
      (z) => {
        const w = 0.28 + 0.03 * smoothstep(0.64, -0.35, z);
        const y0 = 0.48;
        const y1 = 0.63 + 0.03 * smoothstep(0.50, -0.35, z);
        return [
          [w, y0],
          [w * 0.98, y0 + (y1 - y0) * 0.5],
          [w * 0.90, y1],
          [w * 0.62, y1 + 0.01],
          [0, y1 + 0.012],
        ];
      },
      () => 0,
    );
    return {
      glasshouse: projectAtlasUVs(coamingGeo, F1_ATLAS),
      paint,
      screen: F1_SCREEN,
      rear: F1_REAR,
      side: F1_SIDE,
    };
  };

  // =========================================================================
  // 9. 18-INCH PIRELLI P ZERO WHEELS, TEAM WHEEL COVERS & BREMBO BRAKES
  // =========================================================================
  const pirelliMap = createPirelliSoftTexture();
  const pirelliRoughnessMap = createPirelliRoughnessMap();
  const pirelliNormalMap = createPirelliNormalMap(rb19);
  const wheelCoverMap = rb19 ? carbonPbr.map : createTeamWheelCoverMap(carId);
  const wheelCoverNormalMap = createWheelCoverNormalMap();
  const carbonRotorPbr = brakeRotorPbr('carbon');

  const wheelMaterials: F1WheelMaterials = {
    rubber: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: pirelliMap,
      normalMap: pirelliNormalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: pirelliRoughnessMap,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.34,
      side: THREE.DoubleSide,
    }),
    alloy: mirrorStreet(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: carbonPbr.map,
        normalMap: carbonPbr.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: carbonPbr.roughnessMap,
        metalness: 0.24,
        roughness: 1.0,
        clearcoat: 0.38,
        clearcoatRoughness: 0.20,
        sheen: 0.24,
        sheenRoughness: 0.42,
        sheenColor: new THREE.Color(0x3a4254),
        envMapIntensity: 1.50,
        side: THREE.DoubleSide,
      }),
    ),
    steel: mirrorStreet(
      new THREE.MeshStandardMaterial({
        color: 0xc8ccd6,
        map: carbonRotorPbr.map,
        normalMap: carbonRotorPbr.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: carbonRotorPbr.roughnessMap,
        metalness: 0.56,
        roughness: 1.0,
        envMapIntensity: 1.35,
      }),
    ),
    caliper: mirrorStreet(
      new THREE.MeshPhysicalMaterial({
        color: vis.caliperHex,
        metalness: 0.48,
        roughness: 0.24,
        clearcoat: 0.78,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.45,
      }),
    ),
  };

  const wheelCoverMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: wheelCoverMap,
      normalMap: wheelCoverNormalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: carbonPbr.roughnessMap,
      metalness: rb19 ? 0.26 : carId === 'mcl60' ? 0.16 : 0.24,
      roughness: rb19 ? 1.0 : 0.92,
      clearcoat: carId === 'mcl60' ? 0.58 : 0.42,
      clearcoatRoughness: 0.18,
      ...(rb19 ? { sheen: 0.22, sheenRoughness: 0.42, sheenColor: new THREE.Color(0x3a4254) } : {}),
      envMapIntensity: 1.52,
      side: THREE.DoubleSide,
    }),
  );

  /** Bead of the rim: bare metal on the RB19, team colour on the others */
  const rimAccentMat = mirrorStreet<THREE.MeshStandardMaterial>(
    rb19
      ? new THREE.MeshStandardMaterial({
          color: 0xbec4ce, // Machined alloy 18" rim bead lip catching sunset glints beside ultra-matte rubber
          normalMap: tiPbr.normalMap,
          normalScale: new THREE.Vector2(0.28, 0.28),
          roughnessMap: tiPbr.roughnessMap,
          metalness: 0.94,
          roughness: 0.82,
          envMapIntensity: 1.72,
        })
      : new THREE.MeshPhysicalMaterial({
          color: vis.rimRingHex,
          metalness: 0.42,
          roughness: 0.24,
          clearcoat: 0.72,
          clearcoatRoughness: 0.12,
          envMapIntensity: 1.65,
        }),
  );

  const wheelNutMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: vis.wheelNutHex,
      normalMap: tiPbr.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: tiPbr.roughnessMap,
      metalness: rb19 ? 0.93 : 0.92,
      roughness: 0.78,
      envMapIntensity: 1.80,
    }),
  );

  const buildWheel = (
    spin: THREE.Group,
    hub: THREE.Group,
    { radius: r, rimRadius: rim, width }: TireSpec,
    side: 1 | -1,
    discR: number,
  ): THREE.MeshStandardMaterial => {
    const { rubber, alloy, steel, caliper: caliperMat } = wheelMaterials;
    const h = width * 0.5;

    const addPart = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D) => {
      ensureIndexed(geo);
      const stdMat = mat as THREE.MeshStandardMaterial;
      if ((stdMat.map || stdMat.normalMap || stdMat.roughnessMap) && !geo.attributes.uv) stampCarbonUV(geo, 2.6);
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    // 1. 18" Pirelli P Zero Soft slick tyre with baked normal map + red sidewall ring
    addPart(buildPirelliTyreGeometry(r, rim, width), rubber, spin);

    // 2. 18" Rim Barrel + Team-Customized Aero Wheel Cover Dish (incl. McLaren 4-color Google Chrome!)
    const lathe = (pts: Point[]) =>
      ensureIndexed(new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 48).rotateZ(-Math.PI / 2));

    const barrelGeo = lathe([
      [rim, -h * 0.88],
      [rim * 0.935, -h * 0.78],
      [rim * 0.935, h * 0.72],
      [rim * 0.965, h * 0.84],
      [rim, h * 0.90],
    ]);
    stampCarbonUV(barrelGeo, 2.4);
    addPart(barrelGeo, alloy, spin);

    // Team-signature outer rim lip ring (Petronas Teal / Rosso Corsa / Cerulean / Neon Lime)
    const outerRimLip = addPart(new THREE.TorusGeometry(rim * 0.985, rb19 ? 0.006 : 0.0068, 8, 42).rotateY(Math.PI / 2), rimAccentMat, spin);
    outerRimLip.position.x = side * h * 0.88;

    const dishProfile: Point[] = [
      [0.052, side * h * 0.64],
      [0.088, side * h * 0.73],
      [rim * 0.58, side * h * 0.79],
      [rim * 0.88, side * h * 0.81],
      [rim * 0.96, side * h * 0.84],
    ];
    const dishGeo = lathe(side > 0 ? dishProfile : [...dishProfile].reverse());
    const dishPos = dishGeo.attributes.position;
    const dishUvs = new Float32Array(dishPos.count * 2);
    const coverScale = 236 / 512;
    for (let i = 0; i < dishPos.count; i++) {
      const py = dishPos.getY(i);
      const pz = dishPos.getZ(i);
      dishUvs[i * 2] = 0.5 + (pz / rim) * coverScale * side;
      dishUvs[i * 2 + 1] = 0.5 + (py / rim) * coverScale;
    }
    dishGeo.setAttribute('uv', new THREE.BufferAttribute(dishUvs, 2));
    addPart(dishGeo, wheelCoverMat, spin);

    // Radial aero ribs (omitted on smooth Google Chrome cover face so 4-color Chrome ring stays razor-clean!)
    if (carId !== 'mcl60') {
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        const midR = rim * 0.56;
        const ribLen = rim * (rb19 ? 0.60 : 0.56);
        const rib = baked(new THREE.BoxGeometry(rb19 ? 0.011 : 0.010, ribLen, rb19 ? 0.015 : 0.014), side * h * 0.806, Math.cos(a) * midR, Math.sin(a) * midR, a, 0, 0);
        stampCarbonUV(rib, 3.0);
        addPart(rib, alloy, spin);
      }
    }

    // 3. Center-Lock Hex Wheel Nut + Team Retaining Collar
    const nut = addPart(new THREE.CylinderGeometry(0.032, 0.038, 0.048, 6).rotateZ(-side * Math.PI / 2), wheelNutMat, spin);
    nut.position.x = side * h * 0.74;
    const nutBore = addPart(new THREE.CylinderGeometry(0.016, 0.016, 0.014, 14).rotateZ(-side * Math.PI / 2), darkCarbon, spin);
    nutBore.position.x = side * (h * 0.74 + 0.022);
    const nutCollar = addPart(new THREE.TorusGeometry(0.048, 0.0085, 8, 22).rotateY(Math.PI / 2), rb19 ? caliperMat : rimAccentMat, spin);
    nutCollar.position.x = side * h * 0.75;

    for (let p = 0; rb19 && p < 6; p++) {
      const pa = (p / 6) * Math.PI * 2 + Math.PI / 6;
      const pin = addPart(new THREE.CylinderGeometry(0.0038, 0.0038, 0.012, 8).rotateZ(-side * Math.PI / 2), titanium, spin);
      pin.position.set(side * h * 0.755, Math.cos(pa) * 0.048, Math.sin(pa) * 0.048);
    }

    // 4. Vented Sintered Carbon-Carbon Brake Disc Rotor
    const rotorR = Math.max(0.155, Math.min(discR, rim * 0.82));
    const rotor = addPart(new THREE.CylinderGeometry(rotorR, rotorR, 0.030, 36).rotateZ(Math.PI / 2), steel, spin);
    rotor.position.x = -side * 0.018;

    // 5. Low-CG 6-Piston Monobloc Brembo Caliper (non-spinning `hub`)
    const calX = -side * 0.020;
    const calY = -rotorR * 0.74;
    addPart(baked(new THREE.BoxGeometry(0.080, 0.078, 0.172), calX, calY, -0.012), caliperMat, hub);
    addPart(baked(new THREE.BoxGeometry(0.072, 0.056, 0.068), calX, calY + 0.028, 0.078, 0.42, 0, 0), caliperMat, hub);
    addPart(baked(new THREE.BoxGeometry(0.072, 0.056, 0.068), calX, calY + 0.028, -0.102, -0.42, 0, 0), caliperMat, hub);

    if (rb19) {
      // Cooling ribs, bolts and bleed nipple
      for (const cz of [-0.064, -0.012, 0.040]) {
        addPart(baked(new THREE.BoxGeometry(0.086, 0.022, 0.016), calX, calY - 0.034, cz), caliperMat, hub);
        addPart(baked(new THREE.CylinderGeometry(0.005, 0.005, 0.088, 8).rotateZ(Math.PI / 2), calX, calY - 0.018, cz), titanium, hub);
      }
      addPart(baked(new THREE.CylinderGeometry(0.0045, 0.0045, 0.018, 8), calX + side * 0.028, calY - 0.044, -0.048), titanium, hub);
    }

    // 6. Titanium Upright, Carbon Cake-Tin Brake Duct & Over-Wheel Wake Deflectors (non-spinning `hub`)
    addPart(baked(new THREE.BoxGeometry(0.052, 0.27, 0.086), -side * (h * 0.94), -0.005, 0), titanium, hub);
    const cakeTin = baked(new THREE.CylinderGeometry(rotorR * 0.96, rotorR * 0.96, 0.026, 28).rotateZ(Math.PI / 2), -side * (h * 0.80), 0, 0);
    stampCarbonUV(cakeTin, 2.8);
    addPart(cakeTin, alloy, hub);

    if (width < 0.35) {
      const scoopX = -side * (h * 0.96);
      const scoopHousing = baked(new THREE.BoxGeometry(0.058, 0.168, 0.195), scoopX, 0.018, 0.068, 0, side * 0.08, 0);
      stampCarbonUV(scoopHousing, 2.8);
      addPart(scoopHousing, alloy, hub);
      addPart(baked(new THREE.BoxGeometry(0.046, 0.142, 0.022), scoopX - side * 0.004, 0.018, 0.160, 0, side * 0.08, 0), darkCarbon, hub);

      if (rb19) {
        const scoopVane = baked(new THREE.BoxGeometry(0.048, 0.009, 0.065), scoopX - side * 0.004, 0.020, 0.145, 0, side * 0.08, 0);
        stampCarbonUV(scoopVane, 3.2);
        addPart(scoopVane, alloy, hub);
      }

      // 2023 F1 Carbon Over-Wheel Wake Deflector Winglet (Wheel Brow)
      const bx = side * (frontInX - spec.front.halfTrack);
      const browCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(bx + side * 0.014, 0.065, 0.345),
        new THREE.Vector3(bx + side * 0.026, 0.255, 0.275),
        new THREE.Vector3(bx + side * 0.032, 0.372, 0.105),
        new THREE.Vector3(bx + side * 0.024, 0.388, -0.055),
        new THREE.Vector3(bx + side * 0.010, 0.352, -0.175),
      ]);
      const browPts = browCurve.getPoints(20);
      const browPos: number[] = [];
      const browUv: number[] = [];
      const browIdx: number[] = [];
      const bladeW = 0.064;
      const bladeT = 0.010;
      const radVec = new THREE.Vector3();
      for (let i = 0; i < browPts.length; i++) {
        const t = i / (browPts.length - 1);
        const p = browPts[i];
        radVec.set(0, p.y, p.z).normalize();
        const wSpan = bladeW * (0.68 + 0.38 * Math.sin(t * Math.PI));
        const ringVerts: [number, number, number][] = [
          [p.x - side * wSpan * 0.35, p.y + radVec.y * bladeT * 0.5, p.z + radVec.z * bladeT * 0.5],
          [p.x + side * wSpan * 0.65, p.y + radVec.y * bladeT * 0.35, p.z + radVec.z * bladeT * 0.35],
          [p.x + side * wSpan * 0.65, p.y - radVec.y * bladeT * 0.35, p.z - radVec.z * bladeT * 0.35],
          [p.x - side * wSpan * 0.35, p.y - radVec.y * bladeT * 0.5, p.z - radVec.z * bladeT * 0.5],
        ];
        for (let j = 0; j < 4; j++) {
          browPos.push(...ringVerts[j]);
          browUv.push(t * 2.4, j / 4);
        }
      }
      for (let i = 0; i < browPts.length - 1; i++) {
        const a0 = i * 4;
        const b0 = (i + 1) * 4;
        for (let j = 0; j < 4; j++) {
          const jn = (j + 1) % 4;
          browIdx.push(a0 + j, b0 + j, a0 + jn, a0 + jn, b0 + j, b0 + jn);
        }
      }
      const browGeo = new THREE.BufferGeometry();
      browGeo.setAttribute('position', new THREE.Float32BufferAttribute(browPos, 3));
      browGeo.setAttribute('uv', new THREE.Float32BufferAttribute(browUv, 2));
      browGeo.setIndex(browIdx);
      browGeo.computeVertexNormals();
      addPart(browGeo, alloy, hub);

      for (const [sy, sz] of [[0.145, 0.295], [0.245, 0.165]] as const) {
        const stay = aeroRod([-side * (h * 0.94), 0.085, 0.02], [bx + side * 0.012, sy, sz], 0.008, 0.018);
        stampCarbonUV(stay, 3.0);
        addPart(stay, alloy, hub);
      }
    } else {
      const rearDuct = baked(new THREE.BoxGeometry(0.044, 0.148, 0.165), -side * (h * 0.92), 0.010, 0.045);
      stampCarbonUV(rearDuct, 2.8);
      addPart(rearDuct, alloy, hub);
      addPart(baked(new THREE.BoxGeometry(0.034, 0.116, 0.018), -side * (h * 0.93), 0.010, 0.124), darkCarbon, hub);
      for (const wy of [-0.075, -0.025, 0.025]) {
        const rWing = baked(new THREE.BoxGeometry(0.068, 0.009, 0.155), -side * (h * 0.96), wy, -0.125, 0.20, 0, 0);
        stampCarbonUV(rWing, 3.0);
        addPart(rWing, alloy, hub);
      }
    }

    return rubber;
  };

  return { makeInteriorShell, wheelMaterials, buildWheel, arms, armMaterial: carbon };
}
