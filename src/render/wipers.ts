import * as THREE from 'three';
import { CLIMATE } from './climate';
import type { Glazing } from './glazing';

/** Seconds for a wiper to go up and come back */
const SWEEP = 1.5;

/**
 * Rain on the windscreen, and the wipers against it. How many drops there are at a spot follows from how long ago
 * a blade last passed over it, so nothing has to be kept from one frame to the next.
 */
export class WetScreen {
  readonly mesh?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private going = 0;

  /** @param wipers without them, as on a racing car with open wheels, the drops stay where they are */
  constructor(private readonly pane: Glazing['panes'][number], wipers = true) {
    if (!pane.mesh) return;
    const u = CLIMATE;
    this.mesh = new THREE.Mesh(pane.mesh.geometry, new THREE.ShaderMaterial({
      name: 'WetScreen', defines: wipers ? { WIPERS: '' } : {}, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      uniforms: { uBox: pane.uniforms.uBox, uSwing: { value: 0 }, uDrops: { value: 0 }, uFast: { value: 0 }, uTime: { value: 0 }, uSkyHorizon: u.uSkyHorizon, uSkyZenith: u.uSkyZenith, uNight: u.uNight },
      vertexShader: /* glsl */ `
attribute vec2 aPane;
varying vec2 vPane;
void main() {
	vPane = aPane;
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}`,
      fragmentShader: /* glsl */ `
varying vec2 vPane;
uniform vec4 uBox;
uniform float uSwing, uDrops, uFast, uTime, uNight;
uniform vec3 uSkyHorizon, uSkyZenith;
const float LOW = 0.1, HIGH = 1.95;
vec3 luck( vec2 c ) { vec3 q = fract( vec3( c.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) ); q += dot( q, q.yxz + 33.33 ); return fract( ( q.xxy + q.yzz ) * q.zyx ); }
// x: seconds since the blade that turns about this point was here, y: distance to the blade, m
vec2 wiped( vec2 p, vec2 pivot, float len ) {
	vec2 off = p - pivot;
	float r = length( off ), a = atan( off.y, off.x );
	if ( r > len + 0.02 ) return vec2( 9.0, 9.0 );
	float blade = mix( LOW, HIGH, 0.5 - 0.5 * cos( uSwing ) );
	float line = r < len && r > 0.05 ? abs( a - blade ) * r : 9.0;
	if ( a < LOW || a > HIGH || r > len || r < len * 0.2 ) return vec2( 9.0, line );
	float way = acos( clamp( 1.0 - 2.0 * ( a - LOW ) / ( HIGH - LOW ), -1.0, 1.0 ) );
	float up = mod( uSwing - way, 6.283185 ), down = mod( uSwing + way, 6.283185 );
	return vec2( min( up, down ) / 6.283185 * ${SWEEP.toFixed(2)}, line );
}
void main() {
	vec2 p = vec2( vPane.x - uBox.x - uBox.z * 0.5, uBox.y + uBox.w - vPane.y );
	vec2 one = vec2( 9.0 ), two = one;
#ifdef WIPERS
	float len = uBox.w * 0.8;
	one = wiped( p, vec2( 0.62, 0.0 ) * vec2( 0.55, 1.0 ) * uBox.z * 0.8, len );
	two = wiped( p, vec2( - 0.34, 0.0 ) * uBox.z * 0.75, len );
#endif
	float since = min( one.x, two.x );
	float much = uDrops * smoothstep( 0.0, 1.3, since );
	vec4 c = vec4( 0.0 );
	// Two sizes of drops. Air presses them up the glass once the car is fast.
	for ( int k = 0; k < 2; k ++ ) {
		vec2 g = p * ( k == 0 ? 34.0 : 78.0 );
		g.x += 0.35 * sin( g.y * 0.6 + float( k ) );
		vec2 cell = floor( g );
		float slide = uFast * uTime * ( 1.5 + 2.0 * luck( vec2( cell.x, 7.0 ) ).x );
		g.y -= slide;
		cell = floor( g );
		vec3 l = luck( cell + float( k ) * 31.0 );
		if ( l.z > much * ( k == 0 ? 0.4 : 0.62 ) ) continue;
		vec2 off = fract( g ) - 0.3 - 0.4 * l.xy;
		off.y /= 1.0 + 1.6 * uFast;
		float size = 0.12 + 0.17 * l.x, r = length( off ) / size;
		if ( r > 1.0 ) continue;
		// A drop is a lens: the sky at its lower edge, the dark road above
		float turn = 0.5 - 0.5 * off.y / size;
		vec3 seen = mix( vec3( 0.02 ) + uSkyHorizon * 0.09, mix( uSkyHorizon, uSkyZenith, 0.3 ) * 0.85, smoothstep( 0.35, 0.85, turn ) );
		seen += uSkyHorizon * 1.2 * smoothstep( 0.28, 0.05, length( off / size - vec2( - 0.3, 0.42 ) ) );
		c = vec4( seen, smoothstep( 1.0, 0.72, r ) * ( 0.36 + 0.4 * r * r ) );
	}
	float blade = min( one.y, two.y );
	c = mix( c, vec4( 0.004, 0.004, 0.005, 1.0 ), smoothstep( 0.0085, 0.006, blade ) );
	if ( c.a < 0.01 ) discard;
	gl_FragColor = c;
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    }));
    this.mesh.renderOrder = 3;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    pane.mesh.parent!.add(this.mesh);
    this.mesh.matrix.copy(pane.mesh.matrix);
  }

  /** @param speed m/s */
  update(dt: number, rain: number, speed: number) {
    const { mesh, pane } = this;
    if (!mesh) return;
    const u = mesh.material.uniforms;
    // The last sweep is finished before they rest
    const resting = rain < 0.03;
    if (!resting) this.going = 1;
    if (this.going) {
      const before = u.uSwing.value as number;
      u.uSwing.value = (before + (dt / SWEEP) * 2 * Math.PI) % (2 * Math.PI);
      if (resting && (u.uSwing.value as number) < before) { this.going = 0; u.uSwing.value = 0; }
    }
    u.uDrops.value += (Math.min(1, rain * 1.3) - u.uDrops.value) * Math.min(1, dt * 1.2);
    u.uFast.value = Math.min(1, speed / 30);
    u.uTime.value = (u.uTime.value + dt) % 600;
    mesh.visible = (this.going > 0 || u.uDrops.value > 0.02) && pane.uniforms.uBroken.value === 0;
  }
}
