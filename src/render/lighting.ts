import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { installGrade } from './grade';
import { installNearShadow, NearShadow } from './nearShadow';
import { beginGpuFrame, chosenQuality, COST, markHeavyShadowFrame } from './quality';
import {
  type AerialPerspectiveUniforms,
  DEFAULT_HAZE_COLOR,
  DEFAULT_HEIGHT_FALLOFF,
  DEFAULT_SUN_DIRECTION,
  DEFAULT_SUN_SCATTER_COLOR,
  installAerialPerspective,
  SHARED_FOG_UNIFORMS,
  SHARED_SUN_DIRECTION,
  SHARED_TIME_UNIFORM,
  updateFogUniforms,
} from './shaders';

/** Default coastal sky dome scale (m) — fits cleanly inside camera.far = 10000 with zero clipping at 5 km+. */
export const DEFAULT_SKY_SCALE = 9000;
/** Bright enough for a clear late morning, without washing out white facades or sand. */
export const DEFAULT_EXPOSURE = 0.95;
/** Coastal azure sky hemisphere fill color. */
export const DEFAULT_HEMI_SKY = 0xdcdfe2;
/** Warm sunlit coastal sand/stone ground bounce fill color. */
export const DEFAULT_HEMI_GROUND = 0xb59a78;
/** Warm sunlit directional key light color. */
export const DEFAULT_SUN_COLOR = 0xffeed6;

export interface LightingOptions {
  /** Half-extent of the shadow frustum in metres (from `world.shadowReach`, default 110). */
  shadowReach?: number;
  /** Haze [near, far] in metres (from `world.haze`, default [1500, 7500]). */
  haze?: readonly [number, number];
  /** True on mobile/touch devices (uses 1024² shadow map instead of 2048²). */
  handheld?: boolean;
  /** Dots across the fine shadow around the car; 0 for none. */
  nearShadow?: number;
  /** Override sun angles in degrees (default: polar 50°, azimuth 125°). */
  sunAngles?: { polarDeg: number; azimuthDeg: number };
  /** Reuse an existing DirectionalLight instead of creating a new one. */
  sun?: THREE.DirectionalLight;
  /** Sky box scale in metres (default 9000). */
  skyScale?: number;
  /** Horizon aerial haze color (default 0xa8cae6). */
  fogColor?: THREE.ColorRepresentation;
  /** Sun forward-scatter glow color in aerial perspective (default 0xf7dfc2). */
  sunScatterColor?: THREE.ColorRepresentation;
  /** Aerial altitude attenuation factor in 1/m (default 0.0028). */
  heightFalloff?: number;
  /** Exposure override (default 0.95). */
  exposure?: number;
}

export interface LightingRig {
  readonly sun: THREE.DirectionalLight;
  readonly sunDirection: THREE.Vector3;
  readonly hemi: THREE.HemisphereLight;
  readonly sky: Sky;
  readonly envTexture: THREE.Texture;
  readonly fog: THREE.Fog;
  readonly fogUniforms: AerialPerspectiveUniforms;
  readonly timeUniform: { value: number };
  /** Update haze distances and optional fog color on map load (zero allocations). */
  setHaze(haze: readonly [number, number], fogColor?: THREE.ColorRepresentation): void;
  /** Force a shadow map refresh on the next `update()` call (e.g. after restart/repair/teleport). */
  markShadowDirty(): void;
  /**
   * Zero-allocation per-frame update:
   * - Advances shared water/sky time
   * - Centers sky dome on camera (or car)
   * - Snaps directional shadow frustum to texel grid ahead of camera
   * - `dynamicCastersActive`: something but the car moves near it. `farCastersActive`: something moves that may
   *   throw its shadow beyond the fine map; the wide map is then renewed every third frame, and once more at the end
   * - Flags `renderer.shadowMap.needsUpdate = true` only when shadow casters/frustum moved
   */
  update(
    dt: number,
    carPos: THREE.Vector3,
    camera?: THREE.Camera,
    carRot?: THREE.Quaternion,
    dynamicCastersActive?: boolean,
    farCastersActive?: boolean,
  ): boolean;
  /** Release GPU resources owned by the rig (PMREM environment texture & Sky noise target). */
  dispose(): void;
}

/**
 * Builds a warm sunlit coastal ground-bounce disc for PMREM environment capture.
 * Disposed immediately after baking PMREM (0 runtime draw calls, 0 runtime VRAM).
 */
export function createEnvironmentGround(radius = 6500): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
  const geo = new THREE.CircleGeometry(radius, 36).rotateX(-Math.PI / 2).translate(0, -8, 0);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const nadir = new THREE.Color(0x9e8869); // sunlit warm coastal sand & limestone bounce
  const horizon = new THREE.Color(0x7ca3c0); // coastal Atlantic sea-horizon reflection
  const tmp = new THREE.Color();
  const invR = 1 / radius;

  for (let i = 0; i < pos.count; i++) {
    const r = Math.min(1, Math.hypot(pos.getX(i), pos.getZ(i)) * invR);
    tmp.copy(nadir).lerp(horizon, Math.pow(r, 0.75));
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true });
  return new THREE.Mesh(geo, mat);
}

/** Configures a Three.js r188 `Sky` dome for crisp coastal azure clarity & subtle fair-weather cumulus. */
export function configureSky(sky: Sky, sunDirection: THREE.Vector3, skyScale = DEFAULT_SKY_SCALE): Sky {
  sky.scale.setScalar(skyScale);
  const u = sky.material.uniforms;
  // Note: Three.js r188 deprecated `turbidity`; tune `rayleigh` and `mieCoefficient` directly.
  if (u.rayleigh) u.rayleigh.value = 0.96;
  if (u.mieCoefficient) u.mieCoefficient.value = 0.0024;
  if (u.mieDirectionalG) u.mieDirectionalG.value = 0.85;
  if (u.absorptionScale) u.absorptionScale.value = 1.1;
  if (u.cloudCoverage) u.cloudCoverage.value = 0.28;
  if (u.cloudDensity) u.cloudDensity.value = 0.36;
  if (u.cloudElevation) u.cloudElevation.value = 0.58;
  if (u.sunPosition) (u.sunPosition.value as THREE.Vector3).copy(sunDirection);
  return sky;
}

/** Creates the zero-shadow coastal sky / warm earth bounce HemisphereLight (~0.01 ms GPU cost). */
export function createHemisphereLight(): THREE.HemisphereLight {
  const hemi = new THREE.HemisphereLight(DEFAULT_HEMI_SKY, DEFAULT_HEMI_GROUND, 0.85);
  hemi.position.set(0, 1, 0);
  return hemi;
}

/** Configures the single shadow-casting sun DirectionalLight with sharp acne-free bias settings. */
export function configureSunLight(
  sun: THREE.DirectionalLight,
  shadowReach: number,
  handheld: boolean,
  shadowResOverride?: number,
): { shadowRes: number; wide: boolean; sunDistance: number } {
  const wide = shadowReach > 50;
  // 2048² desktop / 1024² handheld keeps 4x lower fillrate than 4096² with sharp ~10 cm texels
  const shadowRes = shadowResOverride ?? (handheld ? 1024 : 2048);
  const sunDistance = wide ? 240 : 45;

  sun.color.setHex(DEFAULT_SUN_COLOR);
  sun.intensity = 9.2;
  sun.castShadow = true;
  // The sky and the ground light the shade; hardly any sun gets there
  sun.shadow.intensity = 0.9;
  sun.shadow.mapSize.setScalar(shadowRes);
  sun.shadow.camera.left = -shadowReach;
  sun.shadow.camera.right = shadowReach;
  sun.shadow.camera.top = shadowReach;
  sun.shadow.camera.bottom = -shadowReach;
  sun.shadow.camera.near = wide ? 15 : 1;
  sun.shadow.camera.far = wide ? 440 : 90;
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = wide ? 0.065 : 0.022;

  return { shadowRes, wide, sunDistance };
}

/**
 * Sets up the complete zero-regression lighting, sky, PMREM reflection environment,
 * HemisphereLight bounce, single shadow-casting sun, and altitude-/sun-aware aerial perspective.
 */
export function setupLighting(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  options?: LightingOptions,
): LightingRig;
export function setupLighting(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  sun: THREE.DirectionalLight,
  options?: LightingOptions,
): LightingRig;
export function setupLighting(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  sunOrOptions?: THREE.DirectionalLight | LightingOptions,
  maybeOptions?: LightingOptions,
): LightingRig {
  const opts: LightingOptions =
    sunOrOptions instanceof THREE.DirectionalLight
      ? { ...maybeOptions, sun: sunOrOptions }
      : (sunOrOptions ?? {});

  const shadowReach = opts.shadowReach ?? 110;
  const haze = opts.haze ?? ([1500, 7500] as const);
  const handheld = opts.handheld ?? false;
  const skyScale = opts.skyScale ?? DEFAULT_SKY_SCALE;
  const fogColor = opts.fogColor ?? DEFAULT_HAZE_COLOR;
  const sunScatterColor = opts.sunScatterColor ?? DEFAULT_SUN_SCATTER_COLOR;
  const heightFalloff = opts.heightFalloff ?? DEFAULT_HEIGHT_FALLOFF;

  // --- Tone mapping & shadow renderer setup
  installGrade(renderer, opts.exposure ?? DEFAULT_EXPOSURE);
  renderer.shadowMap.enabled = true;

  // --- Sun direction (shared singleton updated in-place for zero-config shader alignment)
  const sunDirection = SHARED_SUN_DIRECTION;
  if (opts.sunAngles) {
    sunDirection.setFromSphericalCoords(
      1,
      THREE.MathUtils.degToRad(opts.sunAngles.polarDeg),
      THREE.MathUtils.degToRad(opts.sunAngles.azimuthDeg),
    );
  } else {
    sunDirection.copy(DEFAULT_SUN_DIRECTION);
  }

  // --- Altitude- & sun-aware aerial perspective (global ShaderChunk upgrade + synced Fog)
  const fog = new THREE.Fog(fogColor, haze[0], haze[1]);
  scene.fog = fog;
  const fogUniforms = installAerialPerspective(fogColor, sunDirection, {
    haze,
    hazeColor: fogColor,
    sunScatterColor,
    heightFalloff,
  });

  // --- Sky dome + one-shot PMREM environment map (sky dome + sunlit warm ground bounce)
  const sky = configureSky(new Sky(), sunDirection, skyScale);
  const envScene = new THREE.Scene();
  const envGround = createEnvironmentGround(Math.min(skyScale * 0.72, 6500));
  envScene.add(sky, envGround);

  // Hide the high-intensity solar disc during PMREM capture so mobile half-float cubemaps
  // never overflow to Infinity (the directional sun lamp provides the direct specular highlight).
  const showSunDisc = sky.material.uniforms.showSunDisc;
  if (showSunDisc) showSunDisc.value = 0;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTexture = pmrem.fromScene(envScene, 0, 0.1, Math.max(10000, skyScale * 1.2)).texture;
  pmrem.dispose();
  envGround.geometry.dispose();
  envGround.material.dispose();
  if (showSunDisc) showSunDisc.value = 1;

  scene.environment = envTexture;
  scene.environmentIntensity = 0.5;
  // Clouds cost a lot to work out: last of the solid things, so only where the sky really shows
  sky.renderOrder = 100;
  scene.add(sky);

  // --- Zero-shadow coastal HemisphereLight bounce
  const hemi = createHemisphereLight();
  scene.add(hemi);

  // --- Single shadow-casting directional sun key light
  const qualityCost = COST[chosenQuality()];
  const sunShadowRes = handheld ? Math.min(1024, qualityCost.farShadow) : qualityCost.farShadow;
  const sun = opts.sun ?? new THREE.DirectionalLight();
  const { shadowRes, wide, sunDistance } = configureSunLight(sun, shadowReach, handheld, sunShadowRes);
  sun.shadow.autoUpdate = false;
  scene.add(sun, sun.target);
  let near: NearShadow | undefined;
  if (opts.nearShadow) {
    installNearShadow();
    near = new NearShadow(sun, sunDirection, sunDistance, opts.nearShadow);
    near.light.shadow.autoUpdate = false;
    scene.add(near.light, near.light.target);
  }

  // --- Precomputed constant basis & scratch vectors (ZERO per-frame heap allocations!)
  const sunTurn = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().lookAt(sunDirection, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)),
  );
  const sunTurnInv = sunTurn.clone().invert();
  const sunTexel = (2 * shadowReach) / shadowRes;
  const camAhead = new THREE.Vector3();
  const desiredFar = new THREE.Vector3();
  const prevFarTarget = new THREE.Vector3(NaN, NaN, NaN);
  const prevShadowCarPos = new THREE.Vector3(NaN, NaN, NaN);
  const prevShadowCarRot = new THREE.Quaternion(NaN, NaN, NaN, NaN);
  // When NearShadow covers the car & immediate ±15 m at 60 FPS, the wide 220 m far shadow map
  // only contains static buildings/terrain/trees and only needs to re-center after moving ~10-14%
  // of shadowReach (cutting wide shadow-pass geometry/fillrate by ~20-30x while driving!).
  const farMoveThresh = near && wide ? Math.max(sunTexel * 2, shadowReach * Math.max(0.08, qualityCost.farShadowStep)) : 0;
  const farMoveThreshSq = farMoveThresh * farMoveThresh;
  let dynamicFarTick = 0;
  let farWasActive = false;
  let shadowDirty = true;

  const setHaze = (nextHaze: readonly [number, number], nextColor?: THREE.ColorRepresentation) => {
    fog.near = nextHaze[0];
    fog.far = nextHaze[1];
    if (nextColor !== undefined) fog.color.set(nextColor);
    updateFogUniforms(SHARED_FOG_UNIFORMS, nextHaze, nextColor, sunDirection, heightFalloff);
  };

  const markShadowDirty = () => {
    shadowDirty = true;
  };

  const update = (
    dt: number,
    carPos: THREE.Vector3,
    camera?: THREE.Camera,
    carRot?: THREE.Quaternion,
    dynamicCastersActive = false,
    farCastersActive = dynamicCastersActive,
  ): boolean => {
    beginGpuFrame();
    if (dt > 0) {
      SHARED_TIME_UNIFORM.value += dt;
      const skyTime = sky.material.uniforms.time;
      if (skyTime) skyTime.value = SHARED_TIME_UNIFORM.value;
    }

    let hasAhead = false;
    if (camera) {
      camera.getWorldDirection(camAhead).setY(0);
      if (camAhead.lengthSq() > 1e-8) {
        camAhead.normalize();
        hasAhead = true;
      }
    }

    // Compute desired snapped far-shadow center into scratch vector without moving `sun`
    // until we actually schedule a far-shadow render (keeps world shadows 100% pixel-locked!).
    desiredFar.copy(carPos);
    if (wide) {
      if (hasAhead) desiredFar.addScaledVector(camAhead, shadowReach * 0.55);
      desiredFar.applyQuaternion(sunTurnInv);
      desiredFar.set(
        Math.round(desiredFar.x / sunTexel) * sunTexel,
        Math.round(desiredFar.y / sunTexel) * sunTexel,
        desiredFar.z,
      ).applyQuaternion(sunTurn);
    }

    sky.position.copy(camera ? camera.position : carPos);

    const rotChanged = carRot ? Math.abs(carRot.dot(prevShadowCarRot)) < 0.99996 : false;
    let farUpdated = false;
    let nearUpdated = false;

    if (near) {
      const nearTargetMoved = near.update(carPos, hasAhead ? camAhead : undefined);
      const carMoved = carPos.distanceToSquared(prevShadowCarPos) > 4e-4; // 2 cm deadzone absorbs parked gravel suspension jitter
      nearUpdated =
        shadowDirty ||
        near.light.shadow.map === null ||
        nearTargetMoved ||
        carMoved ||
        rotChanged ||
        dynamicCastersActive;

      // Wide far shadow: rebuild on init/teleport, when desired frustum drifted >= farMoveThresh,
      // or staggered every 3rd frame while falling walls/trees are active.
      const farDistSq = desiredFar.distanceToSquared(prevFarTarget);
      let farDynamicDue = false;
      if (farCastersActive) {
        farDynamicDue = dynamicFarTick === 0;
        dynamicFarTick = (dynamicFarTick + 1) % 3;
      } else {
        farDynamicDue = farWasActive;
        dynamicFarTick = 0;
      }
      farWasActive = farCastersActive;
      farUpdated =
        shadowDirty ||
        sun.shadow.map === null ||
        !(farDistSq <= farMoveThreshSq) ||
        farDynamicDue;

      if (nearUpdated) {
        near.light.shadow.needsUpdate = true;
        prevShadowCarPos.copy(carPos);
        if (carRot) prevShadowCarRot.copy(carRot);
      }
    } else {
      // Single shadow map (Low quality): must track the car itself.
      const farDistSq = desiredFar.distanceToSquared(prevFarTarget);
      farUpdated =
        shadowDirty ||
        sun.shadow.map === null ||
        !(farDistSq <= 1e-6) ||
        carPos.distanceToSquared(prevShadowCarPos) > 4e-4 || // 2 cm deadzone on Low
        rotChanged ||
        dynamicCastersActive;
      if (farUpdated) {
        prevShadowCarPos.copy(carPos);
        if (carRot) prevShadowCarRot.copy(carRot);
      }
    }

    if (farUpdated) {
      sun.target.position.copy(desiredFar);
      sun.position.copy(desiredFar).addScaledVector(sunDirection, sunDistance);
      prevFarTarget.copy(desiredFar);
      sun.shadow.needsUpdate = true;
      if (wide) markHeavyShadowFrame();
    }

    const anyUpdated = farUpdated || nearUpdated;
    if (anyUpdated) {
      if (!renderer.shadowMap.autoUpdate) renderer.shadowMap.needsUpdate = true;
      shadowDirty = false;
    }
    return anyUpdated;
  };

  const dispose = () => {
    sun.shadow.map?.dispose();
    near?.light.shadow.map?.dispose();
    envTexture.dispose();
    sky.dispose();
  };

  return {
    sun,
    sunDirection,
    hemi,
    sky,
    envTexture,
    fog,
    fogUniforms,
    timeUniform: SHARED_TIME_UNIFORM,
    setHaze,
    markShadowDirty,
    update,
    dispose,
  };
}
