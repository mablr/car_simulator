import * as THREE from 'three';
import { chainOnBeforeCompile } from './shaders';

/**
 * The street as seen from the car, in the paint and the panes around it.
 * One of the six sides is drawn again each frame, so it costs little and lags unnoticeably.
 */
const none = new THREE.CubeTexture();
export const STREET_UNIFORMS = { uStreet: { value: none as THREE.Texture }, uStreetOn: { value: 0 }, uStreetAt: { value: new THREE.Vector3() }, uStreetMips: { value: 1 } };

export const STREET = /* glsl */ `
uniform samplerCube uStreet;
uniform float uStreetOn;
uniform vec3 uStreetAt;
uniform float uStreetMips;
`;

const LINE = 'vec4 envMapColor = textureLod( envMap, envMapRotation * reflectVec, roughnessToMip( roughness ) );';
/** three.js's own lookup, with the street laid over the sky where the car is near */
export const STREET_RADIANCE = THREE.ShaderChunk.envmap_physical_pars_fragment.replace(LINE, /* glsl */ `${LINE}
	if ( uStreetOn > 0.0 && roughness < 0.6 ) {
		vec3 streetSpot = ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz + cameraPosition;
		float streetNear = uStreetOn * ( 1.0 - smoothstep( 25.0, 70.0, distance( streetSpot, uStreetAt ) ) ) * ( 1.0 - smoothstep( 0.35, 0.6, roughness ) );
		if ( streetNear > 0.0 ) envMapColor.rgb = mix( envMapColor.rgb, min( textureLod( uStreet, reflectVec, roughness * uStreetMips ).rgb, vec3( 40.0 ) ) * 1.3, streetNear );
	}`);

/** Let a material show the street */
export function mirrorStreet<T extends THREE.Material>(mat: T): T {
  return chainOnBeforeCompile<T>(mat, 'street', (shader) => {
    Object.assign(shader.uniforms, STREET_UNIFORMS);
    shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', `${STREET}\n${STREET_RADIANCE}`);
  });
}

export class StreetMirror {
  private readonly target: THREE.WebGLCubeRenderTarget;
  private readonly camera: THREE.CubeCamera;
  private side = 0;
  private drawn = 0;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly scene: THREE.Scene, size: number, far = 400) {
    this.target = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this.camera = new THREE.CubeCamera(0.4, far, this.target);
    this.camera.coordinateSystem = renderer.coordinateSystem;
    this.camera.updateCoordinateSystem();
    STREET_UNIFORMS.uStreetMips.value = Math.log2(size);
  }

  /** `hide` is what must not see itself: the car */
  update(at: THREE.Vector3, hide: THREE.Object3D[], sky: THREE.Object3D & { material: THREE.ShaderMaterial }) {
    const { renderer, scene, camera, target } = this;
    camera.position.copy(at);
    camera.position.y += 0.35;
    camera.updateMatrixWorld();
    const seen = hide.map((o) => o.visible);
    for (const o of hide) o.visible = false;
    // A texture cannot be read while it is drawn on
    const u = STREET_UNIFORMS;
    u.uStreet.value = none;
    u.uStreetOn.value = 0;
    // The sun itself would sparkle; its light on the car comes from the lamp
    const sun = sky.material.uniforms.showSunDisc;
    if (sun) sun.value = 0;
    const update = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(target, this.side);
    renderer.clear();
    renderer.render(scene, camera.children[this.side] as THREE.PerspectiveCamera);
    renderer.setRenderTarget(null);
    renderer.shadowMap.autoUpdate = update;
    if (sun) sun.value = 1;
    hide.forEach((o, i) => { o.visible = seen[i]; });
    this.side = (this.side + 1) % 6;
    this.drawn++;
    u.uStreet.value = target.texture;
    u.uStreetAt.value.copy(at);
    u.uStreetOn.value = Math.min(1, Math.max(0, (this.drawn - 6) / 20));
  }
}
