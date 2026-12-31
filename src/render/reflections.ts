import * as THREE from 'three';
import { BOUNCE_MIRROR } from './bounce';
import { asSheet, SHEET } from './grade';
import { consumeGpuBusyForReflection, effectiveCost, isHeavyShadowFrame } from './quality';
import { chainOnBeforeCompile } from './shaders';
import { pick } from './pick';

/**
 * The street as seen from the car, in the paint and the panes around it.
 * One of the six sides is drawn on a paced cadence (and skipped while parked), with mipmaps
 * generated only once per sweep so reflections cost a fraction of a millisecond.
 */
const none = new THREE.CubeTexture();
export const STREET_UNIFORMS = {
  uStreet: { value: none as THREE.Texture }, uStreetOn: { value: 0 },
  /** Where the car is now */
  uStreetAt: { value: new THREE.Vector3() },
  /** Where it was when each side was drawn: right, left, up, down, front, back */
  uStreetFrom: { value: Array.from({ length: 6 }, () => new THREE.Vector3()) },
  uStreetMips: { value: 1 },
};

export const STREET = /* glsl */ `
uniform samplerCube uStreet;
uniform float uStreetOn;
uniform vec3 uStreetAt;
uniform float uStreetMips;
${SHEET}`;

/** The street laid over the sky where the car is near */
export const STREET_LOOK = /* glsl */ `
uniform vec3 uStreetFrom[ 6 ];
/** Seen from beside the car the houses stand elsewhere: where the ray meets a drum of 70 m around them */
vec3 streetDrum( vec3 off, vec3 way ) {
	float b = dot( off, way );
	return off + way * ( sqrt( max( b * b - dot( off, off ) + 4900.0, 0.0 ) ) - b );
}
vec3 streetLook( vec3 spot, vec3 way, float rough, vec3 sky ) {
	if ( uStreetOn <= 0.0 || rough >= 0.6 ) return sky;
	float near = uStreetOn * ( 1.0 - smoothstep( 25.0, 70.0, distance( spot, uStreetAt ) ) ) * ( 1.0 - smoothstep( 0.35, 0.6, rough ) );
	if ( near <= 0.0 ) return sky;
	vec3 to = streetDrum( spot - uStreetAt, way ), far = abs( to );
	// Each side was drawn some metres before the next. Once it is known which one is met, again from where that one was seen.
	int side = far.x >= far.y && far.x >= far.z ? ( to.x > 0.0 ? 0 : 1 ) : far.y >= far.z ? ( to.y > 0.0 ? 2 : 3 ) : ( to.z > 0.0 ? 4 : 5 );
	to = streetDrum( spot - ${pick('uStreetFrom', 'side', 6)}, way );
	return mix( sky, min( fromSheet( textureLod( uStreet, to, rough * uStreetMips ).rgb ), vec3( 40.0 ) ) * 1.3, near );
}`;

const LINE = 'vec4 envMapColor = textureLod( envMap, envMapRotation * reflectVec, roughnessToMip( roughness ) );';
/** three.js's own lookup, with the light of the place and the street in front */
export const STREET_RADIANCE = `${STREET_LOOK}\n${THREE.ShaderChunk.envmap_physical_pars_fragment.replace(LINE, /* glsl */ `${LINE}${BOUNCE_MIRROR}
	if ( uStreetOn > 0.0 && roughness < 0.6 ) envMapColor.rgb = streetLook( ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz + cameraPosition, reflectVec, roughness, envMapColor.rgb );`)}`;

/** Let a material show the street */
export function mirrorStreet<T extends THREE.Material>(mat: T): T {
  return chainOnBeforeCompile<T>(mat, 'street', (shader) => {
    Object.assign(shader.uniforms, STREET_UNIFORMS);
    shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', `${STREET}\n${STREET_RADIANCE}`);
  });
}

/** Minimum squared travel distance (m²) before starting a new 6-face environment sweep. */
const RECAPTURE_DIST_SQ = 3.5 * 3.5;
/** Nobody drives that far during one sweep (m2): the car was set down somewhere else */
const JUMP_SQ = 40 * 40;
/** In which order the sides are drawn: what stands around first. The road below comes last, and only now and then */
const ORDER = [4, 0, 5, 1, 2, 3];
const BELOW = 3;
/** Sweeps for each new picture of the road below */
const BELOW_EVERY = 4;

export class StreetMirror {
  private readonly target: THREE.WebGLCubeRenderTarget;
  private readonly camera: THREE.CubeCamera;
  private readonly seen: boolean[] = [];
  private readonly lastSweepAt = new THREE.Vector3(NaN, NaN, NaN);
  private readonly interval: number;
  private side = 0;
  private initialized = false;
  private sweeping = true;
  private fadeFrames = 0;
  private cadence = 0;
  private deferred = false;
  private lastDrawn = 0;
  private sweeps = 0;
  private resting = 0;

  // STREET_RADIANCE fades out completely by 70 m, and Sky renders at z = w regardless of `far`.
  // Culling beyond 110 m skips far terrain chunks & distant `trees:far` (> 168 m) from every reflection pass!
  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly scene: THREE.Scene, size: number, far = 110) {
    // Written as on the lens's sheet, so every material needs one shader and not two
    this.target = asSheet(new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }));
    // Generate full cubemap mipmaps ONLY on face 5 instead of regenerating all 6 faces every frame (6x savings).
    this.target.texture.mipmapsAutoUpdate = false;
    this.camera = new THREE.CubeCamera(0.4, far, this.target);
    this.camera.coordinateSystem = renderer.coordinateSystem;
    this.camera.updateCoordinateSystem();
    // Below there is nothing but the road close by
    const below = this.camera.children[BELOW] as THREE.PerspectiveCamera;
    below.far = 12;
    below.updateProjectionMatrix();
    this.interval = effectiveCost().reflectionInterval;
    STREET_UNIFORMS.uStreetMips.value = Math.log2(size);
  }

  /** The next few pictures have enough to do, and nobody looks at what a wet road reflects while the car breaks. Scraping along a wall must not keep it still for ever. */
  rest(pictures = 5) {
    if (performance.now() - this.lastDrawn < 300) this.resting = pictures;
  }

  /** `hide` is what must not see itself: the car */
  update(at: THREE.Vector3, hide: THREE.Object3D[], sky: THREE.Object3D & { material: THREE.ShaderMaterial }) {
    const u = STREET_UNIFORMS;
    // Put somewhere else, half of the sides would show the old place and half the new one, with an edge across the wet road
    if (this.initialized && at.distanceToSquared(this.lastSweepAt) > JUMP_SQ) this.forget();
    if (this.initialized) {
      u.uStreetAt.value.copy(at);
      if (this.fadeFrames < 20) {
        this.fadeFrames++;
        u.uStreetOn.value = Math.min(1, this.fadeFrames / 20);
      }

      const gpuBusy = consumeGpuBusyForReflection();
      if (!this.sweeping) {
        // Car is parked or barely moved: 0 draw calls, 0 GPU cost!
        if (at.distanceToSquared(this.lastSweepAt) < RECAPTURE_DIST_SQ) return;
        this.sweeping = true;
        this.side = 0;
        this.cadence = 0;
      }

      if (this.resting > 0) {
        this.resting--;
        return;
      }

      // Pace face updates to 1 face every `interval` frames while driving
      if (this.cadence > 0) {
        this.cadence--;
        return;
      }
      // A fast screen gains nothing from more sides a second
      if (performance.now() - this.lastDrawn < this.interval * 24) return;

      // Avoid stacking a cubemap render on the same frame as a wide shadow rebuild or texture upload
      if (gpuBusy && !this.deferred) {
        this.deferred = true;
        return;
      }
      this.deferred = false;
    } else if (this.side > 0) {
      // During initial 6-face warmup, avoid stacking face 1..5 on top of a heavy shadow rebuild
      if (isHeavyShadowFrame() && !this.deferred) {
        this.deferred = true;
        return;
      }
      this.deferred = false;
    }

    const { renderer, scene, camera, target, seen } = this;
    if (this.side === 0) this.lastSweepAt.copy(at);
    camera.position.set(at.x, at.y + 0.35, at.z);
    camera.updateMatrixWorld();

    const hideLen = hide.length;
    seen.length = hideLen;
    for (let i = 0; i < hideLen; i++) {
      seen[i] = hide[i].visible;
      hide[i].visible = false;
    }

    // A texture cannot be read while it is drawn on
    const prevOn = u.uStreetOn.value;
    u.uStreet.value = none;
    u.uStreetOn.value = 0;
    // The sun itself would sparkle; its light on the car comes from the lamp
    const sun = sky.material.uniforms.showSunDisc;
    if (sun) sun.value = 0;

    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevShadowNeeds = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = false;

    const side = ORDER[this.side];
    const isFinalFace = this.side === (this.initialized && this.sweeps % BELOW_EVERY ? 4 : 5);
    target.texture.mipmapsAutoUpdate = isFinalFace;
    renderer.setRenderTarget(target, side);
    renderer.clear();
    // Everything stands where the picture itself has just drawn it
    const prevMatrixAuto = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    // Light as it is; the eye opens or closes only once, in front of the finished picture
    const { toneMappingExposure } = renderer;
    renderer.toneMappingExposure = 1;
    renderer.render(scene, camera.children[side] as THREE.PerspectiveCamera);
    renderer.toneMappingExposure = toneMappingExposure;
    scene.matrixWorldAutoUpdate = prevMatrixAuto;
    this.lastDrawn = performance.now();
    renderer.setRenderTarget(null);
    target.texture.mipmapsAutoUpdate = false;

    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.shadowMap.needsUpdate = prevShadowNeeds;
    if (sun) sun.value = 1;
    for (let i = 0; i < hideLen; i++) hide[i].visible = seen[i];

    u.uStreetFrom.value[side].copy(camera.position);
    this.side++;
    if (isFinalFace) {
      this.side = 0;
      this.sweeps++;
      this.initialized = true;
      this.sweeping = false;
    }
    if (this.initialized) this.cadence = this.interval - 1;

    u.uStreet.value = target.texture;
    u.uStreetAt.value.copy(at);
    u.uStreetOn.value = this.initialized ? prevOn : 0;
  }

  /** The light around has changed: look again, even if the car stands still */
  renew() { this.lastSweepAt.setScalar(NaN); }

  /** What has been drawn is of no use any more, or lost with the graphics chip: without it until all sides are there again */
  forget() {
    this.initialized = false;
    this.sweeping = true;
    this.side = this.cadence = this.fadeFrames = STREET_UNIFORMS.uStreetOn.value = 0;
  }

  dispose() {
    this.target.dispose();
  }
}
