import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { isF1Car, type CarSpec } from '../physics/carSpec';
import { CLIMATE } from './climate';

interface BeamLayout {
  readonly frontX: number;
  readonly frontY: number;
  readonly frontZ: number;
  readonly frontLength: number;
  readonly frontNearR: number;
  readonly frontFarR: number;
  readonly frontPitch: number;
  readonly frontToe: number;
  readonly frontColor: readonly [number, number, number];
  readonly frontGain: number;
  readonly rearX: number;
  readonly rearY: number;
  readonly rearZ: number;
  readonly rearLength: number;
  readonly rearNearR: number;
  readonly rearFarR: number;
  readonly rearGain: number;
}

function layoutFor(spec: CarSpec): BeamLayout {
  const cg = spec.cgHeight;
  if (spec.id === 'quattro') {
    // 1985 Audi Sport Quattro S1: warm halogen twin headlamps + 4-lamp Cibie rally pod
    return {
      frontX: 0.54,
      frontY: 0.58 - cg,
      frontZ: 2.04,
      frontLength: 30.0,
      frontNearR: 0.13,
      frontFarR: 3.6,
      frontPitch: -0.042,
      frontToe: 0.032,
      frontColor: [1.0, 0.90, 0.72],
      frontGain: 1.12,
      rearX: 0.595,
      rearY: 0.68 - cg,
      rearZ: -2.01,
      rearLength: 2.8,
      rearNearR: 0.11,
      rearFarR: 1.0,
      rearGain: 1.0,
    };
  }
  if (isF1Car(spec)) {
    // 2023 Formula 1 cars: sleek narrow nose track beams at night + prominent rear wing rain-light mist halos
    return {
      frontX: 0.34,
      frontY: 0.44 - cg,
      frontZ: 2.15,
      frontLength: 26.0,
      frontNearR: 0.09,
      frontFarR: 2.6,
      frontPitch: -0.032,
      frontToe: 0.02,
      frontColor: [0.90, 0.95, 1.0],
      frontGain: 0.72,
      rearX: 0.46,
      rearY: 0.52 - cg,
      rearZ: -2.54,
      rearLength: 3.4,
      rearNearR: 0.09,
      rearFarR: 1.15,
      rearGain: 1.35,
    };
  }
  // Alpine A110: crisp modern LED headlamps & sculptural tail lamps
  return {
    frontX: 0.62,
    frontY: 0.60 - cg,
    frontZ: 2.06,
    frontLength: 28.0,
    frontNearR: 0.11,
    frontFarR: 3.2,
    frontPitch: -0.045,
    frontToe: 0.026,
    frontColor: [0.93, 0.96, 1.0],
    frontGain: 1.0,
    rearX: 0.58,
    rearY: 0.69 - cg,
    rearZ: -1.94,
    rearLength: 2.6,
    rearNearR: 0.10,
    rearFarR: 0.95,
    rearGain: 1.0,
  };
}

/** Open-ended tapered volumetric cone oriented from z = 0 (near emitter, uv.y = 0) to z = +length (far fade, uv.y = 1). */
function createConeGeometry(nearR: number, farR: number, length: number, radialSegs: number, heightSegs: number): THREE.CylinderGeometry {
  const geo = new THREE.CylinderGeometry(farR, nearR, length, radialSegs, heightSegs, true);
  geo.translate(0, length * 0.5, 0);
  geo.rotateX(Math.PI * 0.5);
  return geo;
}

const VOLUMETRIC_VERT = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vBeamAxis;
varying float vAxial;
varying vec2 vUv;

void main() {
	vUv = uv;
	vAxial = uv.y;
	vec4 worldPos = modelMatrix * vec4( position, 1.0 );
	vWorldPos = worldPos.xyz;
	vWorldNormal = normalize( mat3( modelMatrix ) * normal );
	// Ahead of the car. The rear cones do not use it.
	vBeamAxis = normalize( ( modelMatrix * vec4( 0.0, 0.0, 1.0, 0.0 ) ).xyz );
	gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const HEADLIGHT_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uCoreColor, uBeamAt;
uniform mat3 uBeamTurn;
uniform float uIntensity;
uniform float uMist;
uniform float uClock;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vBeamAxis;
varying float vAxial;
varying vec2 vUv;

// Lightweight animated 3D mist / dust-mote shimmer in world space (zero texture fetches)
float mistShimmer( vec3 p, float t ) {
	vec3 q = p * 0.42 + vec3( t * 0.11, - t * 0.18, t * 0.08 );
	float w1 = sin( q.x * 1.7 + sin( q.z * 1.3 + t * 0.35 ) ) * cos( q.y * 2.1 + q.x * 0.9 );
	float w2 = sin( q.z * 3.1 - q.x * 2.3 + t * 0.6 ) * cos( q.y * 3.4 - t * 0.45 );
	return 0.5 + 0.32 * w1 + 0.18 * w2;
}

void main() {
	if ( uIntensity <= 0.001 ) discard;

	vec3 toCam = cameraPosition - vWorldPos;
	float camDist = length( toCam );
	vec3 viewDir = toCam / max( camDist, 1e-4 );

	// Soft Fresnel view-angle edge attenuation so cone silhouettes NEVER look like hard geometry
	float ndv = abs( dot( normalize( vWorldNormal ), viewDir ) );
	float edgeSoft = pow( ndv, 1.65 );
	float innerCore = pow( ndv, 4.2 );

	// Smooth longitudinal falloff: luminous core near headlamp glass fading cleanly out to tip
	float nearFade = smoothstep( 0.0, 0.022, vAxial );
	float farFade = pow( max( 1.0 - vAxial, 0.0 ), 1.85 );
	float invDist = 1.0 / ( 1.0 + vAxial * vAxial * 5.2 );
	float emitterHot = exp( - vAxial * 16.0 ) * smoothstep( 0.0, 0.012, vAxial ) * 0.95;

	// Fade cleanly near camera (< 1.2 m) so bonnet/bumper/cockpit views are never blinded
	float camFade = smoothstep( 0.85, 2.35, camDist );

	// Gentle head-on forward-scatter boost when camera looks back into oncoming beams
	float headOn = pow( max( dot( viewDir, normalize( vBeamAxis ) ), 0.0 ), 2.6 );
	float scatterBoost = 1.0 + 0.48 * headOn;

	// Subtle drifting atmospheric dust / mist wisps inside the beam
	float shimmer = mix( 0.92, 0.72 + 0.56 * mistShimmer( vWorldPos, uClock ), 0.35 + 0.65 * uMist );

	// Combine wide atmospheric scatter cone + hotter central shaft
	// Dipped: the air above the edge of the light stays dark, as on the road, see headlight.ts
	vec3 own = ( vWorldPos - uBeamAt ) * uBeamTurn;
	float line = - 0.011 + clamp( - own.x / max( own.z, 0.5 ) * 0.268, 0.0, 0.05 );
	nearFade *= smoothstep( 0.07, - 0.24, own.y - line * own.z );
	// Its skin dips into the road and would be cut off there along a straight edge, so it thins out above it. The lamps hang some 0.6 m high
	nearFade *= smoothstep( - 0.56, - 0.1, own.y );
	float shape = nearFade * farFade * ( edgeSoft * 0.56 * invDist + innerCore * ( 0.48 * invDist + emitterHot ) );
	float alpha = shape * camFade * scatterBoost * shimmer * uIntensity;

	// Crisp bright lens core transitioning to warm/cool atmospheric cone scatter
	vec3 col = mix( uColor, uCoreColor, clamp( innerCore * 0.65 + emitterHot * 0.5, 0.0, 1.0 ) );
	gl_FragColor = vec4( col * alpha, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

const TAILLIGHT_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
uniform float uMist;
uniform float uClock;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vBeamAxis;
varying float vAxial;
varying vec2 vUv;

void main() {
	if ( uIntensity <= 0.001 ) discard;

	vec3 toCam = cameraPosition - vWorldPos;
	float camDist = length( toCam );
	vec3 viewDir = toCam / max( camDist, 1e-4 );

	float ndv = abs( dot( normalize( vWorldNormal ), viewDir ) );
	float edgeSoft = pow( ndv, 1.75 );
	float coreGlow = pow( ndv, 3.6 );

	float nearFade = smoothstep( 0.0, 0.04, vAxial );
	float farFade = pow( max( 1.0 - vAxial, 0.0 ), 2.2 );
	float invDist = 1.0 / ( 1.0 + vAxial * vAxial * 4.5 );
	float camFade = smoothstep( 0.7, 1.85, camDist );

	// Subtle swirling mist wake behind rear lamps
	vec3 q = vWorldPos * 0.85 + vec3( 0.0, - uClock * 0.25, uClock * 0.4 );
	float wisp = 0.82 + 0.36 * ( 0.5 + 0.5 * sin( q.x * 2.1 + q.z * 1.9 ) * cos( q.y * 2.5 - uClock * 0.5 ) );
	float shimmer = mix( 1.0, wisp, 0.3 + 0.7 * uMist );

	float shape = nearFade * farFade * invDist * ( edgeSoft * 0.55 + coreGlow * 0.45 );
	float alpha = shape * camFade * shimmer * uIntensity;
	vec3 col = mix( uColor, vec3( 1.0, 0.38, 0.18 ), coreGlow * ( 1.0 - vAxial ) * 0.45 );
	gl_FragColor = vec4( col * alpha, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/**
 * 3D volumetric headlight cones and taillight mist halos attached in car-local space (`model.root`).
 * Uses Fresnel view-angle edge falloff and smooth distance attenuation so beams look truly volumetric
 * from every camera angle, and hides completely (`group.visible = false`, 0 draw calls) in clear daylight.
 */
export class VolumetricBeams {
  readonly group = new THREE.Group();
  private readonly headGeo: THREE.BufferGeometry;
  private readonly tailGeo: THREE.BufferGeometry;
  private readonly headMat: THREE.ShaderMaterial;
  private readonly tailMat: THREE.ShaderMaterial;
  private readonly frontGain: number;
  private readonly rearGain: number;

  constructor(spec: CarSpec) {
    const layout = layoutFor(spec);
    this.frontGain = layout.frontGain;
    this.rearGain = layout.rearGain;
    this.group.name = 'VolumetricBeams';

    /** Left and right in one shape */
    const both = (cone: THREE.BufferGeometry, x: number, y: number, z: number, pitch: number, yaw: (side: number) => number) => {
      const twins = [-1, 1].map((side) => cone.clone().applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch, yaw(side), 0, 'YXZ')).setPosition(side * x, y, z)));
      cone.dispose();
      return mergeGeometries(twins);
    };
    this.headGeo = both(createConeGeometry(layout.frontNearR, layout.frontFarR, layout.frontLength, 28, 12), layout.frontX, layout.frontY, layout.frontZ, layout.frontPitch, (side) => side * layout.frontToe);
    this.tailGeo = both(createConeGeometry(layout.rearNearR, layout.rearFarR, layout.rearLength, 20, 6), layout.rearX, layout.rearY, layout.rearZ, 0.03, (side) => Math.PI + side * 0.06);

    const [r, g, b] = layout.frontColor;
    this.headMat = new THREE.ShaderMaterial({
      name: 'VolumetricHeadlightBeam',
      transparent: true,
      depthWrite: false,
      depthTest: true,
      // Up to four layers lie over each other, on a picture that is finished already: just added they run into plain white
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      uniforms: {
        uColor: { value: new THREE.Color(r, g, b) },
        uBeamAt: CLIMATE.uBeamAt,
        uBeamTurn: CLIMATE.uBeamTurn,
        uCoreColor: { value: new THREE.Color(Math.min(1, r + 0.08), Math.min(1, g + 0.06), Math.min(1, b + 0.04)) },
        uIntensity: { value: 0 },
        uMist: { value: 0 },
        uClock: CLIMATE.uClock,
      },
      vertexShader: VOLUMETRIC_VERT,
      fragmentShader: HEADLIGHT_FRAG,
    });

    this.tailMat = new THREE.ShaderMaterial({
      name: 'VolumetricTaillightHalo',
      transparent: true,
      depthWrite: false,
      depthTest: true,
      // Up to four layers lie over each other, on a picture that is finished already: just added they run into plain white
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      uniforms: {
        uColor: { value: new THREE.Color(1.0, 0.09, 0.03) },
        uIntensity: { value: 0 },
        uMist: { value: 0 },
        uClock: CLIMATE.uClock,
      },
      vertexShader: VOLUMETRIC_VERT,
      fragmentShader: TAILLIGHT_FRAG,
    });

    const pair = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const beams = new THREE.Mesh(geo, mat);
      beams.renderOrder = 15;
      beams.frustumCulled = false;
      this.group.add(beams);
    };
    pair(this.headGeo, this.headMat);
    pair(this.tailGeo, this.tailMat);

    this.group.visible = false;
  }

  /**
   * Updates volumetric beam visibility and atmospheric scatter density.
   * Accepts either raw `airThickness(light.far)` (~0.0011..0.009) or normalized `0..1` mist thickness.
   * Completely hides `group` (0 draw calls) in bright clear midday when headlights are off.
   */
  update(night: number, rain: number, hazeThickness: number, brake: number, headlightsOn?: boolean): void {
    const n = THREE.MathUtils.clamp(night, 0, 1);
    const r = THREE.MathUtils.clamp(rain, 0, 1);
    const b = THREE.MathUtils.clamp(brake, 0, 1);
    // Support both raw airThickness (~0.0011 clear .. ~0.0066 mist) and normalized [0..1] mist thickness
    const mist = hazeThickness <= 0.05
      ? THREE.MathUtils.clamp((hazeThickness - 0.0014) / 0.0052, 0, 1)
      : THREE.MathUtils.clamp(hazeThickness, 0, 1);

    const atmo = THREE.MathUtils.clamp(n * 0.4 + r * 0.62 + mist * 0.78, 0, 1.35);
    const autoOn = n > 0.08 || r > 0.1 || mist > 0.14;
    const lampsOn = headlightsOn ?? autoOn;

    let headIntensity = 0;
    if (lampsOn) {
      // Clearly visible in Dusk, Night, Mist, Rain, Storm; gentle atmospheric beam in Golden Hour mist
      const baseBeam = Math.max(atmo, headlightsOn === true && (n > 0.02 || r > 0.05 || mist > 0.08) ? 0.24 : 0);
      headIntensity = baseBeam * 0.24 * this.frontGain;
    }

    // Warm crimson taillight volumetric halo intensifies strongly under braking and in wet/misty/night air
    const rearAtmo = THREE.MathUtils.clamp(n * 0.4 + r * 0.75 + mist * 0.82, 0, 1.35);
    const tailActive = lampsOn ? 0.26 + 0.74 * b : b > 0.08 ? 0.55 * b : 0;
    let tailIntensity = rearAtmo > 0.04 ? rearAtmo * tailActive * 0.22 * this.rearGain : 0;

    // By day the lamps hardly outshine the air they stand in
    const dark = 0.2 + 0.8 * n;
    headIntensity *= dark;
    tailIntensity *= dark;
    const visible = headIntensity > 0.003 || tailIntensity > 0.003;
    this.group.visible = visible;
    if (!visible) return;

    const mistFactor = THREE.MathUtils.clamp(mist + r * 0.75, 0, 1);
    this.headMat.uniforms.uIntensity.value = headIntensity;
    this.headMat.uniforms.uMist.value = mistFactor;
    this.tailMat.uniforms.uIntensity.value = tailIntensity;
    this.tailMat.uniforms.uMist.value = mistFactor;
  }

  dispose(): void {
    this.headGeo.dispose();
    this.tailGeo.dispose();
    this.headMat.dispose();
    this.tailMat.dispose();
  }
}
