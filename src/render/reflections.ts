import * as THREE from 'three';
import { asSheet, SHEET } from './grade';
import { consumeGpuBusyForReflection, effectiveCost, isHeavyShadowFrame } from './quality';
import { chainOnBeforeCompile } from './shaders';

/**
 * The street as seen from the car, in the paint and the panes around it.
 * One of the six sides is drawn on a paced cadence (and skipped while parked), with mipmaps
 * generated only once per 6-face cycle so reflections cost a fraction of a millisecond.
 */
const none = new THREE.CubeTexture();
export const STREET_UNIFORMS = { uStreet: { value: none as THREE.Texture }, uStreetOn: { value: 0 }, uStreetAt: { value: new THREE.Vector3() }, uStreetMips: { value: 1 } };

export const STREET = /* glsl */ `
uniform samplerCube uStreet;
uniform float uStreetOn;
uniform vec3 uStreetAt;
uniform float uStreetMips;
${SHEET}`;

const LINE = 'vec4 envMapColor = textureLod( envMap, envMapRotation * reflectVec, roughnessToMip( roughness ) );';
/** three.js's own lookup, with the street laid over the sky where the car is near */
export const STREET_RADIANCE = THREE.ShaderChunk.envmap_physical_pars_fragment.replace(LINE, /* glsl */ `${LINE}
	if ( uStreetOn > 0.0 && roughness < 0.6 ) {
		vec3 streetSpot = ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz + cameraPosition;
		float streetNear = uStreetOn * ( 1.0 - smoothstep( 25.0, 70.0, distance( streetSpot, uStreetAt ) ) ) * ( 1.0 - smoothstep( 0.35, 0.6, roughness ) );
		if ( streetNear > 0.0 ) {
			// Seen from beside the car the houses stand elsewhere: look where the ray meets a drum around them
			vec3 streetOff = streetSpot - uStreetAt;
			float streetB = dot( streetOff, reflectVec );
			float streetT = - streetB + sqrt( max( streetB * streetB - dot( streetOff, streetOff ) + 4900.0, 0.0 ) );
			vec3 streetWay = streetOff + reflectVec * streetT;
			envMapColor.rgb = mix( envMapColor.rgb, min( fromSheet( textureLod( uStreet, streetWay, roughness * uStreetMips ).rgb ), vec3( 40.0 ) ) * 1.3, streetNear );
		}
	}`);

/** Let a material show the street */
export function mirrorStreet<T extends THREE.Material>(mat: T): T {
  return chainOnBeforeCompile<T>(mat, 'street', (shader) => {
    Object.assign(shader.uniforms, STREET_UNIFORMS);
    shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', `${STREET}\n${STREET_RADIANCE}`);
  });
}

/** Minimum squared travel distance (m²) before starting a new 6-face environment sweep. */
const RECAPTURE_DIST_SQ = 3.5 * 3.5;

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
    this.interval = effectiveCost().reflectionInterval;
    STREET_UNIFORMS.uStreetMips.value = Math.log2(size);
  }

  /** `hide` is what must not see itself: the car */
  update(at: THREE.Vector3, hide: THREE.Object3D[], sky: THREE.Object3D & { material: THREE.ShaderMaterial }) {
    const u = STREET_UNIFORMS;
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

    const isFinalFace = this.side === 5;
    target.texture.mipmapsAutoUpdate = isFinalFace;
    renderer.setRenderTarget(target, this.side);
    renderer.clear();
    // Everything stands where the picture itself has just drawn it
    const prevMatrixAuto = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    // Light as it is; the eye opens or closes only once, in front of the finished picture
    const { toneMappingExposure } = renderer;
    renderer.toneMappingExposure = 1;
    renderer.render(scene, camera.children[this.side] as THREE.PerspectiveCamera);
    renderer.toneMappingExposure = toneMappingExposure;
    scene.matrixWorldAutoUpdate = prevMatrixAuto;
    this.lastDrawn = performance.now();
    renderer.setRenderTarget(null);
    target.texture.mipmapsAutoUpdate = false;

    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.shadowMap.needsUpdate = prevShadowNeeds;
    if (sun) sun.value = 1;
    for (let i = 0; i < hideLen; i++) hide[i].visible = seen[i];

    this.side++;
    if (this.side >= 6) {
      this.side = 0;
      this.initialized = true;
      this.sweeping = false;
    }
    if (this.initialized) this.cadence = this.interval - 1;

    u.uStreet.value = target.texture;
    u.uStreetAt.value.copy(at);
    u.uStreetOn.value = this.initialized ? prevOn : 0;
  }

  dispose() {
    this.target.dispose();
  }
}
