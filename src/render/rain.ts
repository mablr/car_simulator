import * as THREE from 'three';
import { CLIMATE } from './climate';
import { CAR_SHADE } from './photo';
import { PUDDLES } from './puddles';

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
      name: 'Rain', transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: {
        uFallen: { value: new THREE.Vector3() },
        uWay: { value: new THREE.Vector3(0, -9, 0) },
        uCar: CAR_SHADE,
        uSkyHorizon: u.uSkyHorizon,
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
        uMistScale: { value: count <= 400 ? 0.72 : 1.0 },
      },
      vertexShader: /* glsl */ `
attribute vec4 aDrop;
uniform vec3 uFallen, uWay;
uniform vec4 uCar;
uniform vec3 uBeamAt, uBeam, uSkySun, uSkyMoon;
uniform mat3 uBeamTurn;
uniform float uRain, uClock, uNight, uMistScale;
varying float vShare, vLit, vTail, vAcross, vAlong, vMist, vSunRim, vMoonRim;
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
		vec3 streak = uWay * 0.044;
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
	float zClamped = max( own.z, 0.15 );
	// Dual-lobe headlight cones catch rain streaks cleanly even in daytime storms & dusk
	float sideL = ( own.x + 0.62 ) / zClamped;
	float sideR = ( own.x - 0.62 ) / zClamped;
	float high = ( own.y + 0.03 * zClamped ) / zClamped;
	float cone = max( exp( - sideL * sideL * 7.5 ), exp( - sideR * sideR * 7.5 ) ) * exp( - high * high * 24.0 );
	vLit = own.z > 0.25 ? uBeam.x * cone * 28.0 / ( 5.5 + own.z * own.z ) * smoothstep( 0.25, 1.1, own.z ) : 0.0;
	// Subtle red taillight scatter on rain streaks & mist directly behind the rear bumper
	vec3 tail = own - vec3( 0.0, 0.06, - uBeam.z );
	float tailNear2 = dot( tail, tail );
	vTail = tail.z < 0.2 && tail.z > - 7.5 ? uBeam.y * smoothstep( 0.2, - 0.5, tail.z ) * 1.1 / ( 0.75 + tailNear2 * 0.9 ) : 0.0;
	gl_Position = vShare > 0.0 ? projectionMatrix * viewMatrix * vec4( p, 1.0 ) : vec4( 2.0, 2.0, 2.0, 1.0 );
}`,
      fragmentShader: /* glsl */ `
uniform vec3 uSkyHorizon, uSkyGlow, uSunLight;
uniform float uFlash, uNight;
varying float vShare, vLit, vTail, vAcross, vAlong, vMist, vSunRim, vMoonRim;
void main() {
	vec3 beamCol = vLit * vec3( 1.0, 0.93, 0.80 ) * mix( 0.48, 1.35, uNight );
	vec3 tailCol = vTail * vec3( 1.15, 0.10, 0.04 ) * mix( 0.35, 1.1, uNight );
	vec3 sunRimCol = ( uSunLight * 0.85 + uSkyGlow * 0.45 ) * vSunRim * 1.25;
	vec3 moonRimCol = vec3( 0.65, 0.80, 1.05 ) * vMoonRim * 0.95;
	if ( vMist > 0.5 ) {
		vec2 q = vec2( vAcross, vAlong * 2.0 - 1.0 );
		float r2 = dot( q, q );
		if ( r2 > 1.0 ) discard;
		float soft = ( 1.0 - r2 ) * ( 1.0 - r2 );
		vec3 c = uSkyHorizon * 0.88 + uFlash * 1.0 + beamCol * 0.42 + tailCol * 0.55 + sunRimCol * 0.45 + moonRimCol * 0.35;
		gl_FragColor = vec4( c, vShare * soft * 0.13 );
	} else {
		// Smooth longitudinal droplet taper (crisp leading bead fading cleanly up the streak) + soft core across
		float across = 1.0 - vAcross * vAcross;
		float along = smoothstep( 0.0, 0.16, vAlong ) * smoothstep( 1.0, 0.25, vAlong );
		float bead = 0.72 + 0.55 * smoothstep( 0.35, 0.08, vAlong );
		vec3 c = uSkyHorizon * 1.65 + uFlash * 1.5 + beamCol + tailCol + sunRimCol + moonRimCol;
		gl_FragColor = vec4( c * bead, vShare * 0.48 * across * along );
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

/** Drops thrown up: by tyres on a wet road, by a car hitting the water. Thrown once, they fly by themselves on the graphics chip. */
export class Spray {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly from: THREE.BufferAttribute;
  private readonly go: THREE.BufferAttribute;
  private readonly fromArr: Float32Array;
  private readonly goArr: Float32Array;
  private next = 0;
  private fresh = 0;
  private clock = 0;
  /** When the last of them will have fallen */
  private until = 0;

  /** Drops there are to throw, next to the most any device has */
  readonly share: number;

  constructor(private readonly max: number) {
    this.share = Math.min(1, max / 1760);
    const geometry = new THREE.BufferGeometry();
    const attribute = (name: string) => {
      const a = new THREE.BufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(name, a);
      return a;
    };
    this.from = attribute('aFrom');
    this.go = attribute('aGo');
    this.fromArr = this.from.array as Float32Array;
    this.goArr = this.go.array as Float32Array;
    this.fromArr.fill(-100);
    // three.js counts the points by this one
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3));
    const u = CLIMATE;
    this.points = new THREE.Points(geometry, new THREE.ShaderMaterial({
      name: 'Spray', transparent: true, depthWrite: false,
      uniforms: {
        uNow: { value: 0 },
        uTall: { value: 500 },
        uMud: { value: 0 },
        uDips: PUDDLES.uDips,
        uSkySun: u.uSkySun,
        uSkyMoon: u.uSkyMoon,
        uSkyGlow: u.uSkyGlow,
        uSkyHorizon: u.uSkyHorizon,
        uSunLight: u.uSunLight,
        uFlash: u.uFlash,
        uNight: u.uNight,
        uBeamAt: u.uBeamAt,
        uBeamTurn: u.uBeamTurn,
        uBeam: u.uBeam,
      },
      vertexShader: /* glsl */ `
attribute vec4 aFrom, aGo;
uniform float uNow, uTall, uNight;
uniform vec3 uSkySun, uSkyMoon, uBeamAt, uBeam;
uniform mat3 uBeamTurn;
varying float vShare, vVeil, vClod, vGlint, vMoonGlint, vTail, vBeam;
varying vec3 vWay;
void main() {
	// Fourth numbers: when it was thrown, and how large it is (whole mm) and for how long it flies
	float about = abs( aGo.w ), age = uNow - aFrom.w, life = fract( about ) * 4.0, size = floor( about ) * 0.001;
	if ( age < 0.0 || age > life ) { gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 ); gl_PointSize = 0.0; return; }
	// The largest are no drops but torn sheets of water; below zero they are lumps of mud
	vVeil = step( 0.1, size );
	vClod = step( aGo.w, 0.0 );
	// Air stops small drops within a metre, while large ones and mud fly on
	float held = mix( 0.3 + 0.009 / max( size, 0.004 ), 1.9, vVeil );
	held = mix( held, 0.3, vClod );
	float left = exp( - held * age );
	vec3 sinks = vec3( 0.0, - 9.8 / held, 0.0 );
	vec3 p = aFrom.xyz + sinks * age + ( aGo.xyz - sinks ) * ( 1.0 - left ) / held;
	vec4 mv = viewMatrix * vec4( p, 1.0 );
	gl_Position = projectionMatrix * mv;
	// Round things drawn flat would be cut off along a line where they touch the road
	float grown = size * ( 1.0 + age * mix( 0.0, 2.4, vVeil ) );
	vec4 nearer = projectionMatrix * vec4( mv.xy, min( mv.z + grown + 0.05, - 0.15 ), 1.0 );
	gl_Position.z = nearer.z / nearer.w * gl_Position.w;
	gl_PointSize = clamp( grown * uTall / max( - mv.z, 0.1 ), 1.4, vVeil > 0.5 ? 130.0 : 42.0 );
	vShare = smoothstep( 1.0, 0.55, age / life ) * smoothstep( 0.3, 1.4, - mv.z );
	vShare *= mix( 1.0, exp( - 2.6 * age ), vVeil );
	// Water lights up between the eye and the sun or moon
	vec3 toDrop = normalize( p - cameraPosition );
	float facing = max( dot( toDrop, uSkySun ), 0.0 );
	vGlint = facing * facing * facing * facing * smoothstep( - 0.05, 0.12, uSkySun.y );
	float moonFace = max( dot( toDrop, uSkyMoon ), 0.0 );
	vMoonGlint = moonFace * moonFace * moonFace * moonFace * uNight;
	// Catch rear taillight glow and forward headlight beams on wet tire spray
	vec3 own = ( p - uBeamAt ) * uBeamTurn;
	vec3 tail = own - vec3( 0.0, 0.06, - uBeam.z );
	vTail = tail.z < 0.3 && tail.z > - 8.5 ? uBeam.y * smoothstep( 0.3, - 0.4, tail.z ) / ( 0.65 + dot( tail, tail ) * 0.75 ) : 0.0;
	float zc = max( own.z, 0.2 );
	float side = own.x / zc, high = own.y / zc;
	vBeam = own.z > 0.25 ? uBeam.x * exp( - side * side * 4.5 - high * high * 24.0 ) * 16.0 / ( 4.0 + own.z * own.z ) : 0.0;
	// Which way it flies across the picture, and how much that draws it out
	vec3 go = mat3( viewMatrix ) * ( sinks + ( aGo.xyz - sinks ) * left );
	vec2 over = go.xy - mv.xy / mv.z * go.z;
	float fast = length( over );
	vWay = vec3( fast > 0.01 ? over / fast : vec2( 0.0, 1.0 ), 1.0 + min( fast * 0.42, 3.0 ) );
}`,
      fragmentShader: /* glsl */ `
uniform vec3 uSkyHorizon, uSunLight, uSkyGlow;
uniform float uFlash, uMud, uNight;
varying float vShare, vVeil, vClod, vGlint, vMoonGlint, vTail, vBeam;
varying vec3 vWay;
uniform sampler2D uDips;
void main() {
	vec2 q = gl_PointCoord * 2.0 - 1.0;
	q.y = - q.y;
	float up = q.y;
	q = vec2( dot( q, vWay.xy ), dot( q, vec2( - vWay.y, vWay.x ) ) * mix( mix( vWay.z, 1.0 + ( vWay.z - 1.0 ) * 0.62, vVeil ), 1.0 + ( vWay.z - 1.0 ) * 0.25, vClod ) );
	float r = dot( q, q );
	if ( r > 1.0 ) discard;
	vec3 light = uSkyHorizon * 0.62 + uSunLight * 0.55 + uFlash + uNight * vec3( 0.2, 0.15, 0.1 );
	light = mix( light, vec3( dot( light, vec3( 0.3, 0.5, 0.2 ) ) ), 0.58 );
	vec3 lampBounce = vTail * vec3( 1.2, 0.08, 0.03 ) * mix( 0.35, 1.05, uNight ) + vBeam * vec3( 1.0, 0.92, 0.78 ) * mix( 0.35, 1.15, uNight );
	vec3 glintCol = ( uSunLight * 0.65 + uSkyGlow * 0.35 ) * vGlint + vec3( 0.65, 0.80, 1.05 ) * vMoonGlint * 0.7;
	vec3 colour = mix( vec3( 1.0 ), vec3( 1.0, 0.84, 0.66 ), uMud );
	float body;
	if ( vClod > 0.5 ) {
		// Ragged, thick and dark, with a wet edge towards the sky
		body = smoothstep( 1.0, 0.75, r + 0.7 * texture2D( uDips, q * 0.05 + vWay.xy * 0.37 ).r );
		colour = vec3( 0.23, 0.15, 0.085 ) * ( 0.75 + 0.55 * up ) + 0.12 * smoothstep( 0.35, 0.8, up );
		gl_FragColor = vec4( ( light + lampBounce * 0.45 ) * colour, vShare * body );
	} else if ( vVeil > 0.5 ) {
		// A sheet tears into strings and holes as it flies
		float torn = texture2D( uDips, q * vec2( 0.035, 0.075 ) + vWay.xy * 0.37 ).r * 0.65 + texture2D( uDips, q * vec2( 0.09, 0.26 ) + vWay.yx * 0.71 ).r * 0.35;
		body = ( 1.0 - r ) * smoothstep( 0.66 - 0.5 * vShare, 1.0 - 0.35 * vShare, torn );
		vec3 lit = light * colour * ( 0.92 + 0.3 * torn ) + glintCol * 1.4 + lampBounce * 0.85;
		gl_FragColor = vec4( lit, vShare * body * mix( 0.8, 0.95, uMud ) );
	} else {
		// A drop shows the world upside down: bright below, dark above, and a rim that mirrors the sky
		body = ( 1.0 - smoothstep( 0.8, 1.0, r ) ) * ( 0.55 + 0.45 * r );
		vec3 lit = light * colour * ( mix( 1.25, 0.62, smoothstep( - 0.6, 0.5, up ) ) + 0.7 * smoothstep( 0.45, 0.9, r ) * step( 0.0, up ) ) + glintCol * 2.1 + lampBounce;
		gl_FragColor = vec4( lit, vShare * body * mix( 0.8, 0.95, uMud ) );
	}
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    }));
    this.points.frustumCulled = false;
    this.points.matrixAutoUpdate = false;
    this.points.renderOrder = 6;
    this.points.visible = false;
  }

  /** How brown the water is, 0..1 */
  set mud(share: number) { this.points.material.uniforms.uMud.value = share; }

  /** @param size mm; from 100 on a torn sheet of water; below zero a lump of mud @param life s, under 4 */
  throw(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number) {
    const k = this.next * 4;
    const a = this.fromArr;
    const b = this.goArr;
    a[k] = x; a[k + 1] = y; a[k + 2] = z; a[k + 3] = this.clock;
    b[k] = vx; b[k + 1] = vy; b[k + 2] = vz; b[k + 3] = (size < 0 ? -1 : 1) * (Math.round(Math.abs(size)) + Math.min(life / 4, 0.99));
    this.next = (this.next + 1) % this.max;
    this.fresh++;
    this.until = Math.max(this.until, this.clock + life);
  }

  /** A crown of water around something that falls in. @param speed m/s */
  splash(at: THREE.Vector3, level: number, speed: number, wide: number) {
    const count = Math.min(this.max * 0.6, 60 + speed * 45);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * 6.283, out = Math.random();
      const up = speed * (0.35 + 0.75 * Math.random()) * (1 - 0.45 * out);
      const side = speed * (0.12 + 0.5 * out);
      this.throw(at.x + Math.sin(a) * wide * (0.6 + 0.5 * out), level + 0.05, at.z + Math.cos(a) * wide * (0.6 + 0.5 * out), Math.sin(a) * side, up, Math.cos(a) * side, 14 + 60 * Math.random() ** 2, 0.7 + Math.min(2.2, up * 0.22));
    }
  }

  /** @param tall height of the picture in px, over twice the tangent of half the angle of view */
  update(dt: number, tall: number) {
    this.clock += dt;
    const { points, from, go, fresh } = this;
    points.visible = this.clock < this.until;
    points.material.uniforms.uNow.value = this.clock;
    points.material.uniforms.uTall.value = tall;
    if (!fresh) return;
    this.fresh = 0;
    const first = this.next - fresh;
    if (first >= 0) {
      from.addUpdateRange(first * 4, fresh * 4);
      go.addUpdateRange(first * 4, fresh * 4);
    } else if (fresh < this.max) {
      from.addUpdateRange(0, this.next * 4);
      from.addUpdateRange((this.max + first) * 4, -first * 4);
      go.addUpdateRange(0, this.next * 4);
      go.addUpdateRange((this.max + first) * 4, -first * 4);
    }
    from.needsUpdate = true;
    go.needsUpdate = true;
  }

  dispose() {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
