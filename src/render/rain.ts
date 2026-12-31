import * as THREE from 'three';
import { HEADLIGHT, HEADLIGHT_GLSL } from './headlight';
import { CLIMATE } from './climate';
import { CAR_SHADE } from './photo';

/** Size of the block of rain that goes along with the camera, m */
const BOX = [26, 15, 26] as const;

/**
 * Falling rain plus subtle road-level splash mist sharing one instanced draw call.
 * Drops repeat in a camera-centred block on the GPU and stretch with camera velocity,
 * catching headlight cones, taillight glow, and golden/moonlit rim glints.
 */
export class Rain {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly fall = new THREE.Vector3();
  private readonly before = new THREE.Vector3(NaN);
  private readonly count: number;

  constructor(count: number) {
    this.count = count;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    // Keep strictly within `count` (mobile cost cap): reserve a small share of instances for low road-level rain splash mist
    const mistShare = count <= 400 ? 0.06 : 0.12;
    const mistCount = Math.round(count * mistShare);
    const dropData = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const k = i * 4;
      dropData[k] = Math.random();
      dropData[k + 1] = Math.random();
      dropData[k + 2] = Math.random();
      // Interleave mist puffs evenly across the instance range so partial `rain` instance counts still include proportional mist
      dropData[k + 3] = mistCount > 0 && ((i * mistCount) % count) < mistCount ? 1 : 0;
    }
    geometry.setAttribute('aDrop', new THREE.InstancedBufferAttribute(dropData, 4));
    geometry.instanceCount = 0;
    const u = CLIMATE;
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'Rain', transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      uniforms: {
        uFallen: { value: new THREE.Vector3() },
        uWay: { value: new THREE.Vector3(0, -9, 0) },
        uCar: CAR_SHADE,
        uSkyHorizon: u.uSkyHorizon, uSkySide: u.uSkySide, uSkyAway: u.uSkyAway,
        uSkySun: u.uSkySun,
        uSkyMoon: u.uSkyMoon,
        uSkyGlow: u.uSkyGlow,
        uSunLight: u.uSunLight,
        uFlash: u.uFlash,
        uNight: u.uNight,
        uRain: u.uRain,
        uClock: u.uClock,
        uBeamAt: u.uBeamAt,
        uBeamTurn: u.uBeamTurn,
        uBeam: u.uBeam,
        ...HEADLIGHT,
        uMistScale: { value: count <= 400 ? 0.72 : 1.0 },
      },
      vertexShader: /* glsl */ `
attribute vec4 aDrop;
uniform vec3 uFallen, uWay;
uniform vec4 uCar;
uniform vec3 uBeamAt, uBeam, uSkySun, uSkyMoon;
uniform mat3 uBeamTurn;
${HEADLIGHT_GLSL}
uniform float uRain, uClock, uNight, uMistScale;
varying vec3 vLit;
varying float vShare, vTail, vAcross, vAlong, vMist, vSunRim, vMoonRim;
void main() {
	const vec3 box = vec3( ${BOX.map((v) => v.toFixed(1)).join(', ')} );
	vMist = aDrop.w;
	vAcross = position.x;
	vAlong = position.y;
	vec3 at;
	vec3 p;
	float away;
	vec3 off;
	if ( vMist > 0.5 ) {
		// Subtle road-level rain splash mist blooming softly off the wet surface around the car
		float mistOn = smoothstep( 0.22, 0.85, uRain );
		float cycle = fract( uClock * ( 0.45 + 0.35 * aDrop.y ) + aDrop.y * 7.3 );
		vec2 mistBox = vec2( 22.0, 22.0 );
		vec2 mXZ = mod( aDrop.xz * mistBox + uFallen.xz * 0.22 - cameraPosition.xz, mistBox ) - mistBox * 0.5 + cameraPosition.xz;
		float mY = uCar.y + 0.06 + cycle * 0.42 * uMistScale;
		at = vec3( mXZ.x, mY, mXZ.y );
		off = at - cameraPosition;
		away = length( off );
		vec3 camRight = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] );
		vec3 camUp = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
		float halfW = ( 0.45 + 0.55 * aDrop.y ) * ( 0.65 + 0.65 * cycle ) * uMistScale;
		float halfH = ( 0.16 + 0.18 * aDrop.y ) * ( 0.6 + 0.7 * cycle ) * uMistScale;
		p = at + camRight * position.x * halfW + camUp * ( position.y - 0.35 ) * halfH;
		vec2 fromCar = at.xz - uCar.xz;
		vec2 way = vec2( sin( uCar.w ), cos( uCar.w ) );
		bool sheltered = abs( dot( fromCar, way ) ) < 2.2 && abs( dot( fromCar, vec2( way.y, - way.x ) ) ) < 1.05;
		float lifeFade = sin( cycle * 3.14159 );
		vShare = mistOn * lifeFade * smoothstep( 1.8, 4.5, away ) * smoothstep( 12.5, 6.5, away ) * ( sheltered ? 0.0 : 1.0 );
	} else {
		at = mod( aDrop.xyz * box + uFallen - cameraPosition, box ) - box * 0.5 + cameraPosition;
		off = at - cameraPosition;
		away = length( off );
		// What the shutter catches: a moment of its way past the camera
		vec3 streak = uWay * 0.032;
		p = at - streak * position.y;
		vec3 side = normalize( cross( off, uWay ) + 1e-5 );
		p += side * position.x * ( 0.0042 + 0.00115 * away );
		// None in the cabin
		vec2 fromCar = at.xz - uCar.xz;
		vec2 way = vec2( sin( uCar.w ), cos( uCar.w ) );
		bool sheltered = abs( dot( fromCar, way ) ) < 2.1 && abs( dot( fromCar, vec2( way.y, - way.x ) ) ) < 0.95 && at.y < uCar.y + 1.25;
		vShare = smoothstep( 0.7, 2.2, away ) * smoothstep( 13.0, 7.0, away ) * ( sheltered ? 0.0 : 1.0 );
	}
	vec3 viewDir = off / max( away, 0.001 );
	float sunForward = max( dot( viewDir, uSkySun ), 0.0 );
	vSunRim = pow( sunForward, 5.0 ) * smoothstep( - 0.08, 0.14, uSkySun.y );
	float moonForward = max( dot( viewDir, uSkyMoon ), 0.0 );
	vMoonRim = pow( moonForward, 7.0 ) * uNight;
	vec3 own = ( at - uBeamAt ) * uBeamTurn;
	vLit = own.z > 0.35 ? headLight( own ) * uBeam.x * 0.02 : vec3( 0.0 );
	// Subtle red taillight scatter on rain streaks & mist directly behind the rear bumper
	vec3 tail = own - vec3( 0.0, 0.06, - uBeam.z );
	float tailNear2 = dot( tail, tail );
	vTail = tail.z < 0.2 && tail.z > - 7.5 ? uBeam.y * smoothstep( 0.2, - 0.5, tail.z ) * smoothstep( 1.3, 0.3, tail.y ) * smoothstep( 2.4, 0.9, abs( tail.x ) ) * 1.1 / ( 0.75 + tailNear2 * 1.6 ) : 0.0;
	gl_Position = vShare > 0.0 ? projectionMatrix * viewMatrix * vec4( p, 1.0 ) : vec4( 2.0, 2.0, 2.0, 1.0 );
}`,
      fragmentShader: /* glsl */ `
uniform vec3 uSkyHorizon, uSkySide, uSkyAway, uSkyGlow, uSunLight;
uniform float uFlash, uNight;
varying vec3 vLit;
varying float vShare, vTail, vAcross, vAlong, vMist, vSunRim, vMoonRim;
void main() {
	vec3 beamCol = vLit * mix( 0.48, 1.35, uNight );
	vec3 tailCol = vTail * vec3( 1.15, 0.10, 0.04 ) * mix( 0.35, 1.1, uNight );
	// A drop gathers the light of the whole sky round it, not that of the strip where the sun has just gone down
	vec3 sky = 0.25 * ( uSkyHorizon + uSkyAway ) + 0.5 * uSkySide;
	vec3 sunRimCol = ( uSunLight * 0.85 + uSkyGlow * 0.45 ) * vSunRim * 1.25;
	vec3 moonRimCol = vec3( 0.65, 0.80, 1.05 ) * vMoonRim * 0.95;
	if ( vMist > 0.5 ) {
		vec2 q = vec2( vAcross, vAlong * 2.0 - 1.0 );
		float r2 = dot( q, q );
		if ( r2 > 1.0 ) discard;
		float soft = ( 1.0 - r2 ) * ( 1.0 - r2 );
		vec3 c = sky * 0.88 + uFlash * 1.0 + beamCol * 0.3 + tailCol * 0.12 + sunRimCol * 0.45 + moonRimCol * 0.35;
		gl_FragColor = vec4( c, vShare * soft * 0.13 );
	} else {
		// Smooth longitudinal droplet taper (crisp leading bead fading cleanly up the streak) + soft core across
		float across = 1.0 - vAcross * vAcross;
		float along = smoothstep( 0.0, 0.16, vAlong ) * smoothstep( 1.0, 0.25, vAlong );
		float bead = 0.72 + 0.55 * smoothstep( 0.35, 0.08, vAlong );
		vec3 c = sky * 1.35 + uFlash * 1.5 + beamCol + tailCol + sunRimCol + moonRimCol;
		gl_FragColor = vec4( c * bead, vShare * 0.4 * across * along );
	}
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 7;
    this.mesh.visible = false;
  }

  update(dt: number, rain: number, wind: number, camera: THREE.Vector3) {
    const { mesh, fall, before } = this;
    mesh.visible = rain > 0.03;
    if (!mesh.visible || dt <= 0) { before.copy(camera); return; }
    mesh.geometry.instanceCount = Math.round(this.count * Math.min(1, rain));
    fall.set(0.9 * wind, -8.6, 0.55 * wind);
    const u = mesh.material.uniforms;
    const at = u.uFallen.value as THREE.Vector3;
    at.addScaledVector(fall, dt);
    at.x = ((at.x % BOX[0]) + BOX[0]) % BOX[0];
    at.y = ((at.y % BOX[1]) + BOX[1]) % BOX[1];
    at.z = ((at.z % BOX[2]) + BOX[2]) % BOX[2];
    const way = u.uWay.value as THREE.Vector3;
    // As seen from the camera, unless it has just jumped
    const jumped = Number.isNaN(before.x) || before.distanceToSquared(camera) > 16;
    if (!jumped) way.lerp(fall.addScaledVector(before.sub(camera), 0.75 / dt), 0.25);
    before.copy(camera);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
