import * as THREE from 'three';
import { CLIMATE } from './climate';
import { CAR_SHADE } from './photo';
import { PUDDLES } from './puddles';

/** Size of the block of rain that goes along with the camera, m */
const BOX = [26, 15, 26] as const;

/**
 * Falling rain. The drops stand in a block that repeats in every direction, so the graphics chip alone works out
 * where each is; they are drawn as the streaks an eye or a camera sees, longer the faster one drives into them.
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
    geometry.setAttribute('aDrop', new THREE.InstancedBufferAttribute(Float32Array.from({ length: count * 3 }, () => Math.random()), 3));
    geometry.instanceCount = 0;
    const u = CLIMATE;
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'Rain', transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uFallen: { value: new THREE.Vector3() }, uWay: { value: new THREE.Vector3(0, -9, 0) }, uCar: CAR_SHADE, uSkyHorizon: u.uSkyHorizon, uFlash: u.uFlash, uNight: u.uNight, uBeamAt: u.uBeamAt, uBeamTurn: u.uBeamTurn, uBeam: u.uBeam },
      vertexShader: /* glsl */ `
attribute vec3 aDrop;
uniform vec3 uFallen, uWay;
uniform vec4 uCar;
uniform vec3 uBeamAt, uBeam;
uniform mat3 uBeamTurn;
varying float vShare, vLit, vAcross;
void main() {
	const vec3 box = vec3( ${BOX.map((v) => v.toFixed(1)).join(', ')} );
	vec3 at = mod( aDrop * box + uFallen - cameraPosition, box ) - box * 0.5 + cameraPosition;
	vec3 off = at - cameraPosition;
	float away = length( off );
	// What the shutter catches: a moment of its way past the camera
	vec3 streak = uWay * 0.042;
	vec3 p = at - streak * position.y;
	vec3 side = normalize( cross( off, uWay ) + 1e-5 );
	p += side * position.x * ( 0.004 + 0.0011 * away );
	// None in the cabin
	vec2 fromCar = at.xz - uCar.xz;
	vec2 way = vec2( sin( uCar.w ), cos( uCar.w ) );
	bool sheltered = abs( dot( fromCar, way ) ) < 2.1 && abs( dot( fromCar, vec2( way.y, - way.x ) ) ) < 0.95 && at.y < uCar.y + 1.25;
	vShare = smoothstep( 0.7, 2.2, away ) * smoothstep( 13.0, 7.0, away ) * ( sheltered ? 0.0 : 1.0 );
	vec3 own = ( at - uBeamAt ) * uBeamTurn;
	float side2 = own.x / max( own.z, 0.1 ), high = own.y / max( own.z, 0.1 );
	vLit = own.z > 0.2 ? uBeam.x * exp( - side2 * side2 * 5.0 - high * high * 26.0 ) * 26.0 / ( 6.0 + own.z * own.z ) : 0.0;
	vAcross = position.x;
	gl_Position = vShare > 0.0 ? projectionMatrix * viewMatrix * vec4( p, 1.0 ) : vec4( 2.0, 2.0, 2.0, 1.0 );
}`,
      fragmentShader: /* glsl */ `
uniform vec3 uSkyHorizon;
uniform float uFlash, uNight;
varying float vShare, vLit, vAcross;
void main() {
	vec3 c = uSkyHorizon * 1.7 + uFlash * 1.5 + vLit * vec3( 1.0, 0.92, 0.78 ) * uNight;
	gl_FragColor = vec4( c, vShare * 0.46 * ( 1.0 - vAcross * vAcross ) );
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
    for (const [axis, side] of [['x', BOX[0]], ['y', BOX[1]], ['z', BOX[2]]] as const) at[axis] = ((at[axis] % side) + side) % side;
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
    (this.from.array as Float32Array).fill(-100);
    // three.js counts the points by this one
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3));
    const u = CLIMATE;
    this.points = new THREE.Points(geometry, new THREE.ShaderMaterial({
      name: 'Spray', transparent: true, depthWrite: false,
      uniforms: { uNow: { value: 0 }, uTall: { value: 500 }, uMud: { value: 0 }, uDips: PUDDLES.uDips, uSkyHorizon: u.uSkyHorizon, uSunLight: u.uSunLight, uFlash: u.uFlash, uNight: u.uNight },
      vertexShader: /* glsl */ `
attribute vec4 aFrom, aGo;
uniform float uNow, uTall;
varying float vShare, vVeil;
varying vec3 vWay;
void main() {
	// Fourth numbers: when it was thrown, and how large it is (whole mm) and for how long it flies
	float age = uNow - aFrom.w, life = fract( aGo.w ) * 4.0, size = floor( aGo.w ) * 0.001;
	if ( age < 0.0 || age > life ) { gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 ); gl_PointSize = 0.0; return; }
	float slowed = ( 1.0 - exp( - 1.1 * age ) ) / 1.1;
	vec3 p = aFrom.xyz + aGo.xyz * slowed - vec3( 0.0, 4.4 * age * age, 0.0 );
	vec4 mv = viewMatrix * vec4( p, 1.0 );
	gl_Position = projectionMatrix * mv;
	// Round things drawn flat would be cut off along a line where they touch the road
	vec4 nearer = projectionMatrix * vec4( mv.xy, min( mv.z + size * ( 1.0 + age * 1.6 ) + 0.05, - 0.15 ), 1.0 );
	gl_Position.z = nearer.z / nearer.w * gl_Position.w;
	gl_PointSize = clamp( size * ( 1.0 + age * 1.6 ) * uTall / max( - mv.z, 0.1 ), 1.0, size > 0.1 ? 110.0 : 42.0 );
	// The largest are no drops but torn sheets of water
	vVeil = step( 0.1, size );
	vShare = smoothstep( 1.0, 0.55, age / life ) * smoothstep( 0.3, 1.4, - mv.z );
	vShare *= mix( 1.0, exp( - 2.4 * age ), vVeil );
	// Which way it flies across the picture, and how much that draws it out
	vec3 go = mat3( viewMatrix ) * ( aGo.xyz * exp( - 1.1 * age ) - vec3( 0.0, 8.8 * age, 0.0 ) );
	vec2 over = go.xy - mv.xy / mv.z * go.z;
	float fast = length( over );
	vWay = vec3( fast > 0.01 ? over / fast : vec2( 0.0, 1.0 ), 1.0 + min( fast * 0.42, 3.0 ) );
}`,
      fragmentShader: /* glsl */ `
uniform vec3 uSkyHorizon, uSunLight;
uniform float uFlash, uMud, uNight;
varying float vShare, vVeil;
varying vec3 vWay;
uniform sampler2D uDips;
void main() {
	vec2 q = gl_PointCoord * 2.0 - 1.0;
	q.y = - q.y;
	q = vec2( dot( q, vWay.xy ), dot( q, vec2( - vWay.y, vWay.x ) ) * mix( vWay.z, 1.0 + ( vWay.z - 1.0 ) * 0.62, vVeil ) );
	float r = dot( q, q );
	if ( r > 1.0 ) discard;
	vec3 light = uSkyHorizon * 0.62 + uSunLight * 0.55 + uFlash + uNight * vec3( 0.2, 0.15, 0.1 );
	light = mix( light, vec3( dot( light, vec3( 0.3, 0.5, 0.2 ) ) ), 0.6 );
	float body = 1.0 - r;
	if ( vVeil > 0.5 ) body *= 1.15 * smoothstep( 0.28, 0.98, texture2D( uDips, q * vec2( 0.035, 0.075 ) + vShare * 0.13 + vWay.xy * 0.37 ).r );
	gl_FragColor = vec4( light * mix( vec3( 1.0 ), vec3( 1.0, 0.84, 0.66 ), uMud ), vShare * body * mix( 0.68, 0.9, uMud ) );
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

  /** @param size mm; from 100 on a torn sheet of water @param life s, under 4 */
  throw(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number) {
    const k = this.next * 4;
    const [a, b] = [this.from.array as Float32Array, this.go.array as Float32Array];
    a[k] = x; a[k + 1] = y; a[k + 2] = z; a[k + 3] = this.clock;
    b[k] = vx; b[k + 1] = vy; b[k + 2] = vz; b[k + 3] = Math.round(size) + Math.min(life / 4, 0.99);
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
    for (const a of [from, go]) {
      // The newest lie in one piece, or in two around the end of the list
      if (first >= 0) a.addUpdateRange(first * 4, fresh * 4);
      else if (fresh < this.max) { a.addUpdateRange(0, this.next * 4); a.addUpdateRange((this.max + first) * 4, -first * 4); }
      a.needsUpdate = true;
    }
  }

  dispose() {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
