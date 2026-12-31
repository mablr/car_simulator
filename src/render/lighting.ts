import * as THREE from 'three';
import { CLIMATE, Climate } from './climate';
import { installGrade } from './grade';
import { beginGpuFrame, chosenQuality, type Cost, effectiveCost, isHandheld, markHeavyShadowFrame } from './quality';
import { Clouds } from './clouds';
import { SkyDome } from './sky';
import { installBounce } from './bounce';
import { installSoftShadows } from './softShadows';
import { type ShadowSizes, SunShadows } from './sunShadows';
import { AERIAL, DEFAULT_HEIGHT_FALLOFF, installAerialPerspective, setAir } from './aerial';
import { SHARED_SUN_DIRECTION, SHARED_TIME_UNIFORM } from './shaders';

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
  /** Half the width of the wide shadow map, m (from `world.shadowReach`); never less than 110 */
  shadowReach?: number;
  /** Haze [near, far] in metres (from `world.haze`, default [1500, 7500]). */
  haze?: readonly [number, number];
  /** Phones and tablets */
  handheld?: boolean;
  /** The hour and the weather; as last chosen if missing */
  climate?: Climate;
  /** Of this climate, if they have been painted already */
  clouds?: Clouds;
  /** Whether the map has street lamps, which light the sky from below */
  town?: boolean;
  /** Reuse an existing DirectionalLight instead of creating a new one. */
  sun?: THREE.DirectionalLight;
  /** Sky box scale in metres (default 9000). */
  skyScale?: number;
  /** Aerial altitude attenuation factor in 1/m (default 0.0028). */
  heightFalloff?: number;
  /** Exposure override (default 0.95). */
  exposure?: number;
  /** Whether the picture is first drawn onto the lens's sheet, as light, and only then graded */
  sheet?: boolean;
}

export interface LightingRig {
  readonly sun: THREE.DirectionalLight;
  readonly sunDirection: THREE.Vector3;
  readonly hemi: THREE.HemisphereLight;
  readonly sky: SkyDome;
  readonly climate: Climate;
  readonly clouds: Clouds;
  readonly envTexture: THREE.Texture;
  readonly fog: THREE.Fog;
  readonly timeUniform: { value: number };
  readonly shadows: SunShadows;
  /** Update haze distances on map load (zero allocations). */
  setHaze(haze: readonly [number, number]): void;
  /** Force a shadow map refresh on the next `update()` call (e.g. after restart/repair/teleport). */
  markShadowDirty(): void;
  /**
   * Zero-allocation per-frame update:
   * - Advances shared water/sky time
   * - Centers sky dome on camera (or car)
   * - Decides which shadows are to be drawn again in this frame
   * - `dynamicCastersActive`: something but the car moves near it. `farCastersActive`: something large moves
   * @returns whether that is a lot of work
   */
  update(
    dt: number,
    carPos: THREE.Vector3,
    camera?: THREE.Camera,
    carRot?: THREE.Quaternion,
    dynamicCastersActive?: boolean,
    farCastersActive?: boolean,
  ): boolean;
  /** Draws every cloud at once instead of a little each frame, for photographs */
  settle(eye: THREE.Vector3): void;
  /** Draws again what is only drawn once, after the graphics card has lost it */
  restore(eye: THREE.Vector3): void;
  /** Release GPU resources owned by the rig (PMREM environment texture & Sky noise target). */
  dispose(): void;
}

/** Needs nothing but the hour and the weather, so it can be asked for while the map is still being built: it keeps the graphics chip busy for a while */
export function paintClouds(renderer: THREE.WebGLRenderer, handheld = isHandheld()): Clouds {
  const fineSky = !handheld && effectiveCost(chosenQuality(), handheld).air > 0;
  const clouds = new Clouds(renderer, fineSky ? 1024 : 512, fineSky ? 64 : 32);
  clouds.finish(new THREE.Vector3());
  return clouds;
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

/** The one lamp that throws shadows */
export function configureSunLight(sun: THREE.DirectionalLight) {
  sun.color.setHex(DEFAULT_SUN_COLOR);
  sun.intensity = 9.2;
  sun.castShadow = true;
  // The sky and the ground light the shade; hardly any sun gets there
  sun.shadow.intensity = 0.9;
}

/**
 * How many dots the shadow maps get. Phones and Low go without the fine map of the surroundings and without the one of
 * the distance; the car has a map of its own everywhere, as that costs less than drawing a wide one again for it.
 */
export function shadowSizes(cost: Pick<Cost, 'nearShadow' | 'fineSurroundings' | 'farShadow'>, handheld: boolean, reach = 110): ShadowSizes {
  const all = cost.fineSurroundings && !handheld;
  return { car: all ? 640 : cost.nearShadow || 256, fine: all ? cost.nearShadow : 0, wide: cost.farShadow, far: all ? cost.nearShadow : 0, reach: Math.max(110, reach) };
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

  const haze = opts.haze ?? ([1500, 7500] as const);
  const handheld = opts.handheld ?? isHandheld();
  const skyScale = opts.skyScale ?? DEFAULT_SKY_SCALE;
  const heightFalloff = opts.heightFalloff ?? DEFAULT_HEIGHT_FALLOFF;

  // --- Tone mapping & soft shadow renderer setup
  installGrade(renderer, opts.exposure ?? DEFAULT_EXPOSURE, opts.sheet);
  installSoftShadows(handheld);
  installBounce(!effectiveCost(chosenQuality(), handheld).fineSurroundings);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  // --- Sun direction (shared singleton updated in-place for zero-config shader alignment)
  const climate = opts.climate ?? new Climate();
  if (opts.town) climate.lampsAhead();
  const { light } = climate;
  const sunDirection = SHARED_SUN_DIRECTION.copy(light.toLight);

  // --- Air in front of far things. The fog of the scene only tells three.js which materials want it.
  const fog = new THREE.Fog(0xffffff, haze[0], haze[1]);
  scene.fog = fog;
  installAerialPerspective();

  // --- Sky dome, and what it lights things with: a small filtered picture of it, taken again when the hour changes
  const clouds = opts.clouds ?? paintClouds(renderer, handheld);
  const sky = new SkyDome(skyScale);
  const { showSunDisc } = sky.material.uniforms;
  const envScene = new THREE.Scene();
  const envGround = createEnvironmentGround(Math.min(skyScale * 0.72, 6500));
  const pmrem = new THREE.PMREMGenerator(renderer);
  let environment: THREE.WebGLRenderTarget | undefined;
  const mirrorSky = () => {
    sky.prepare(renderer);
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

  // --- The sun, and its shadows
  const sun = opts.sun ?? new THREE.DirectionalLight();
  configureSunLight(sun);
  scene.add(sun, sun.target);
  const shadows = new SunShadows(renderer, sun, shadowSizes(effectiveCost(chosenQuality(), handheld), handheld, opts.shadowReach), sunDirection);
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
    // Haze throws the light of the sun about: the edges of shadows get softer
    shadows.haze(1 + 1.6 * (1 - Math.min(1, light.far)));
    setAir({ sun: CLIMATE.uSkySun.value, away: CLIMATE.uSkyAway.value, horizon: CLIMATE.uSkyHorizon.value, side: CLIMATE.uSkySide.value, glow: CLIMATE.uSkyDust.value, flash: CLIMATE.uFlash.value }, fog.near, fog.far, heightFalloff);
  };
  relight();
  const camAhead = new THREE.Vector3();
  const prevCarPos = new THREE.Vector3(NaN, NaN, NaN);
  const prevCarRot = new THREE.Quaternion(NaN, NaN, NaN, NaN);
  // It hangs there for the light and the gleam of it only
  const aim = () => { sun.position.copy(sunDirection).multiplyScalar(240); };
  const aimed = sunDirection.clone();
  aim();

  const setHaze = (nextHaze: readonly [number, number]) => {
    clearHaze = nextHaze;
    relight();
  };

  const markShadowDirty = () => shadows.renew();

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
        // Another weather alone moves no shadow
        if (!aimed.equals(sunDirection)) {
          aimed.copy(sunDirection);
          aim();
          shadows.aim();
        }
        clouds.touch();
        if (sinceSky > (handheld ? 0.6 : 0.3) || !climate.changing) {
          mirrorSky();
          sinceSky = 0;
        }
      }
      if (clouds.update(dt, camera ? camera.position : carPos)) {
        mirrorSky();
        sinceSky = 0;
      }
      if (flash > 0 || pictured > 0) {
        // Lightning lights everything from above, without a shadow
        pictured = CLIMATE.uFlash.value;
        hemi.intensity = light.hemi + pictured * 7;
        AERIAL[15] = pictured;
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

    sky.position.copy(camera ? camera.position : carPos);

    // Two centimetres: a car parked on gravel never quite lies still
    const carMoved = !(carPos.distanceToSquared(prevCarPos) <= 4e-4) || (!!carRot && !(Math.abs(carRot.dot(prevCarRot)) >= 0.99996));
    if (carMoved) {
      prevCarPos.copy(carPos);
      if (carRot) prevCarRot.copy(carRot);
    }
    const much = shadows.update(carPos, hasAhead ? camAhead : undefined, carMoved, dynamicCastersActive, farCastersActive);
    if (much) markHeavyShadowFrame();
    // Even if nothing has to be drawn: the shaders are told where the car is now
    renderer.shadowMap.needsUpdate = true;
    return much;
  };

  const settle = (eye: THREE.Vector3) => { clouds.finish(eye); mirrorSky(); };

  const dispose = () => {
    shadows.dispose();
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
    timeUniform: SHARED_TIME_UNIFORM,
    shadows,
    setHaze,
    markShadowDirty,
    update,
    clouds,
    settle,
    restore: (eye) => { clouds.paint(); sky.forget(); settle(eye); },
    dispose,
  };
}
