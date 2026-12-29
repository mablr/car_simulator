import * as THREE from 'three';
import { CLIMATE, Climate } from './climate';
import { installGrade } from './grade';
import { installNearShadow, NearShadow } from './nearShadow';
import { beginGpuFrame, chosenQuality, effectiveCost, isHandheld, markHeavyShadowFrame } from './quality';
import { drawClouds, SkyDome } from './sky';
import { installSoftShadows } from './softShadows';
import {
  type AerialPerspectiveUniforms,
  DEFAULT_HAZE_COLOR,
  DEFAULT_HEIGHT_FALLOFF,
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
  /** The hour and the weather; as last chosen if missing */
  climate?: Climate;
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
  readonly sky: SkyDome;
  readonly climate: Climate;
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
  sun.shadow.radius = wide ? (shadowRes <= 1024 ? 1.85 : 2.6) : (shadowRes <= 1024 ? 1.65 : 2.2);
  sun.shadow.bias = wide ? -0.00028 : -0.0002;
  sun.shadow.normalBias = wide ? (shadowRes <= 1024 ? 0.095 : 0.075) : 0.028;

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
  const handheld = opts.handheld ?? isHandheld();
  const skyScale = opts.skyScale ?? DEFAULT_SKY_SCALE;
  const fogColor = opts.fogColor ?? DEFAULT_HAZE_COLOR;
  const sunScatterColor = opts.sunScatterColor ?? DEFAULT_SUN_SCATTER_COLOR;
  const heightFalloff = opts.heightFalloff ?? DEFAULT_HEIGHT_FALLOFF;

  // --- Tone mapping & soft shadow renderer setup
  installGrade(renderer, opts.exposure ?? DEFAULT_EXPOSURE);
  installSoftShadows(handheld);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  // --- Sun direction (shared singleton updated in-place for zero-config shader alignment)
  const climate = opts.climate ?? new Climate();
  const { light } = climate;
  const sunDirection = SHARED_SUN_DIRECTION.copy(light.toLight);

  // --- Altitude- & sun-aware aerial perspective (global ShaderChunk upgrade + synced Fog)
  const fog = new THREE.Fog(fogColor, haze[0], haze[1]);
  scene.fog = fog;
  const fogUniforms = installAerialPerspective(fogColor, sunDirection, {
    haze,
    hazeColor: fogColor,
    sunScatterColor,
    heightFalloff,
  });

  // --- Sky dome, and what it lights things with: a small filtered picture of it, taken again when the hour changes
  const clouds = drawClouds(renderer);
  CLIMATE.uCloudMap.value = clouds.texture;
  const sky = new SkyDome(skyScale);
  const { showSunDisc } = sky.material.uniforms;
  const envScene = new THREE.Scene();
  const envGround = createEnvironmentGround(Math.min(skyScale * 0.72, 6500));
  const pmrem = new THREE.PMREMGenerator(renderer);
  let environment: THREE.WebGLRenderTarget | undefined;
  const mirrorSky = () => {
    // The sun itself is left out: its highlight comes from the lamp
    showSunDisc.value = 0;
    const { parent } = sky;
    const at = sky.position.clone();
    envScene.add(sky, envGround);
    sky.position.set(0, 0, 0);
    envGround.material.color.copy(light.hemiSky).lerp(new THREE.Color(1, 1, 1), 0.6).multiplyScalar(light.bounce);
    const next = pmrem.fromScene(envScene, 0, 0.1, Math.max(10000, skyScale * 1.2)) as THREE.WebGLRenderTarget;
    showSunDisc.value = 1;
    sky.position.copy(at);
    if (parent) parent.add(sky);
    scene.environment = next.texture;
    environment?.dispose();
    environment = next;
  };
  mirrorSky();
  scene.environmentIntensity = 0.5;
  // Last of the solid things, so only where the sky really shows
  sky.renderOrder = 100;
  scene.add(sky);

  // --- Zero-shadow coastal HemisphereLight bounce
  const hemi = createHemisphereLight();
  scene.add(hemi);

  // --- Single shadow-casting directional sun key light
  const qualityCost = effectiveCost(chosenQuality(), handheld);
  // Drawn anew only every few metres, so a phone can afford it as well
  const sunShadowRes = qualityCost.farShadow;
  const sun = opts.sun ?? new THREE.DirectionalLight();
  const { shadowRes, wide, sunDistance } = configureSunLight(sun, shadowReach, handheld, sunShadowRes);
  sun.shadow.autoUpdate = false;
  scene.add(sun, sun.target);
  /** Haze of the map, before the weather comes into it */
  let clearHaze = haze;
  const relight = () => {
    sunDirection.copy(light.toLight);
    sun.color.copy(light.sun);
    sun.intensity = light.power;
    hemi.color.copy(light.hemiSky);
    hemi.groundColor.copy(light.hemiGround);
    hemi.intensity = light.hemi;
    renderer.toneMappingExposure = light.exposure * ((opts.exposure ?? DEFAULT_EXPOSURE) / DEFAULT_EXPOSURE);
    fog.near = clearHaze[0] * light.near;
    fog.far = Math.min(clearHaze[1], 5200) * light.far + (clearHaze[1] - Math.min(clearHaze[1], 5200)) * light.far ** 2;
    fog.color.copy(light.haze);
    fogUniforms.uSunScatterColor.value.copy(light.scatter);
    updateFogUniforms(SHARED_FOG_UNIFORMS, [fog.near, fog.far], fog.color, CLIMATE.uSkySun.value, heightFalloff);
  };
  relight();
  const nearShadowRes = opts.nearShadow ?? 0;
  let near: NearShadow | undefined;
  if (nearShadowRes > 0) {
    // Houses and trees stand still, so on a phone, or with Low graphics, the wide map does for them
    const carOnly = handheld || !qualityCost.fineSurroundings;
    installNearShadow(carOnly);
    near = new NearShadow(sun, sunDirection, sunDistance, nearShadowRes, carOnly);
    near.light.shadow.autoUpdate = false;
    scene.add(near.light, near.light.target);
  }

  // --- Precomputed constant basis & scratch vectors (ZERO per-frame heap allocations!)
  const sunTurn = new THREE.Quaternion();
  const sunTurnInv = new THREE.Quaternion();
  const turnMatrix = new THREE.Matrix4();
  const [origin, upward] = [new THREE.Vector3(), new THREE.Vector3(0, 1, 0)];
  const aim = () => {
    sunTurn.setFromRotationMatrix(turnMatrix.lookAt(sunDirection, origin, upward));
    sunTurnInv.copy(sunTurn).invert();
    near?.aim();
  };
  aim();
  const sunTexel = (2 * shadowReach) / shadowRes;
  const camAhead = new THREE.Vector3();
  const desiredFar = new THREE.Vector3();
  const prevFarTarget = new THREE.Vector3(NaN, NaN, NaN);
  const prevShadowCarPos = new THREE.Vector3(NaN, NaN, NaN);
  const prevShadowCarRot = new THREE.Quaternion(NaN, NaN, NaN, NaN);
  // When NearShadow covers the car & immediate ±15 m at 60 FPS, the wide 220 m far shadow map
  // only contains static buildings/terrain/trees and only needs to re-center after moving ~10-16%
  // of shadowReach (cutting wide shadow-pass geometry/fillrate by ~20-30x while driving!).
  const farMoveThresh = wide ? Math.max(sunTexel * 2, shadowReach * Math.max(0.08, qualityCost.farShadowStep)) : 0;
  const farMoveThreshSq = farMoveThresh * farMoveThresh;
  const carMoveDeadzoneSq = handheld ? Math.max(4e-4, (sunTexel * 0.4) ** 2) : 4e-4;
  let dynamicFarTick = 0;
  let singleShadowTick = 0;
  let farWasActive = false;
  let shadowDirty = true;

  const setHaze = (nextHaze: readonly [number, number], nextColor?: THREE.ColorRepresentation) => {
    clearHaze = nextHaze;
    relight();
    if (nextColor !== undefined) {
      fog.color.set(nextColor);
      SHARED_FOG_UNIFORMS.uHazeColor.value.set(nextColor);
    }
  };

  const markShadowDirty = () => {
    shadowDirty = true;
  };

  /** Seconds since the last picture of the sky, and the flash of lightning last shown */
  let sinceSky = 0;
  let pictured = 0;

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
      const flash = CLIMATE.uFlash.value;
      sinceSky += dt;
      if (climate.update(dt)) {
        relight();
        aim();
        shadowDirty = true;
        if (sinceSky > (handheld ? 0.6 : 0.3) || !climate.changing) {
          mirrorSky();
          sinceSky = 0;
        }
      }
      if (flash > 0 || pictured > 0) {
        // Lightning lights everything from above, without a shadow
        pictured = CLIMATE.uFlash.value;
        hemi.intensity = light.hemi + pictured * 7;
      }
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
    let farRecenter = false;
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
      farRecenter = farUpdated;

      if (nearUpdated) {
        near.light.shadow.needsUpdate = true;
        prevShadowCarPos.copy(carPos);
        if (carRot) prevShadowCarRot.copy(carRot);
      }
    } else if (handheld) {
      // Single shadow map on handheld (nearShadow === 0): keep frustum texel-locked until
      // drifting >= farMoveThresh and pace dynamic car shadow refreshes to 30 Hz (2x savings).
      const farDistSq = desiredFar.distanceToSquared(prevFarTarget);
      const mustRefresh = shadowDirty || sun.shadow.map === null || !(farDistSq <= farMoveThreshSq);
      const carDirty =
        carPos.distanceToSquared(prevShadowCarPos) > carMoveDeadzoneSq ||
        rotChanged ||
        dynamicCastersActive;
      if (mustRefresh) {
        farUpdated = true;
        farRecenter = true;
        singleShadowTick = 0;
      } else if (carDirty) {
        singleShadowTick ^= 1;
        farUpdated = singleShadowTick === 1;
      }
      if (farUpdated) {
        prevShadowCarPos.copy(carPos);
        if (carRot) prevShadowCarRot.copy(carRot);
      }
    } else {
      // Single shadow map (desktop Low): must track the car itself.
      const farDistSq = desiredFar.distanceToSquared(prevFarTarget);
      farUpdated =
        shadowDirty ||
        sun.shadow.map === null ||
        !(farDistSq <= 1e-6) ||
        carPos.distanceToSquared(prevShadowCarPos) > 4e-4 || // 2 cm deadzone on Low
        rotChanged ||
        dynamicCastersActive;
      farRecenter = farUpdated;
      if (farUpdated) {
        prevShadowCarPos.copy(carPos);
        if (carRot) prevShadowCarRot.copy(carRot);
      }
    }

    if (farUpdated) {
      if (farRecenter) {
        sun.target.position.copy(desiredFar);
        sun.position.copy(desiredFar).addScaledVector(sunDirection, sunDistance);
        prevFarTarget.copy(desiredFar);
      }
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
    environment?.dispose();
    pmrem.dispose();
    envGround.geometry.dispose();
    envGround.material.dispose();
    clouds.dispose();
    sky.dispose();
  };

  return {
    sun,
    sunDirection,
    hemi,
    sky,
    climate,
    get envTexture() { return environment!.texture; },
    fog,
    fogUniforms,
    timeUniform: SHARED_TIME_UNIFORM,
    setHaze,
    markShadowDirty,
    update,
    dispose,
  };
}
