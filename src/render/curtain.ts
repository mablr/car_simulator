import * as THREE from 'three';
import type { Obstacle } from '../physics/obstacles';
import { CAR_SHAPE, CAR_SHAPE_GLSL, type CarShape, Contact } from './carShape';
import { CLIMATE } from './climate';
import { flownAt, flownTo, LANDED, landingOver } from './flight';
import { blocked } from './earth';
import { chainOnBeforeCompile } from './shaders';

const FLOATS = 16;
/** Where and how fast it started, when, how long it flies, air, size, how dense, forecast it was good for */
const NOTES = 12;
/** Its middle comes that near to things, m: they start right on the tread */
const THIN = 0.012;

/**
 * Sand, crumbs and grit too fine to be thrown one by one. They leave the tyre in bunches that fly like any other thing, spread
 * on their way, and fall as a curtain: from near each is a crowd of grains, from afar a veil.
 */
function curtainMaterial(uNow: { value: number }) {
  const material = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false });
  return chainOnBeforeCompile(material, 'earth-curtain', (shader) => {
    Object.assign(shader.uniforms, CAR_SHAPE, { uNow, uSkySun: CLIMATE.uSkySun });
    shader.vertexShader = `${CAR_SHAPE_GLSL}
// Start and moment; speed, and how fast the air takes it, 1/s; s until it lands, size, how dense, how high the ground is where it lands; colour, height of the ground where it starts, chance
attribute vec4 aFrom, aGo, aLook, aTint;
uniform float uNow;
uniform vec3 uSkySun;
varying vec4 vGrit;
varying vec3 vTint;
${shader.vertexShader}`
      .replace('#include <beginnormal_vertex>', /* glsl */ `
	vec3 transformed = vec3( 0.0, - 1e4, 0.0 ), gritEye = vec3( 0.0, 0.0, 1.0 );
	float gritAge = uNow - aFrom.w;
	vGrit = vec4( position.xy, 0.0, aTint.z );
	vTint = vec3( floor( aTint.x / 65536.0 ), mod( floor( aTint.x / 256.0 ), 256.0 ), mod( aTint.x, 256.0 ) ) / 255.0;
	vTint *= vTint;
	if ( gritAge >= 0.0 && gritAge < aLook.x ) {
		float left = exp( - aGo.w * gritAge );
		vec3 sinks = vec3( 0.0, - 9.81 / aGo.w, 0.0 ), v = sinks + ( aGo.xyz - sinks ) * left;
		transformed = aFrom.xyz + sinks * gritAge + ( aGo.xyz - sinks ) * ( 1.0 - left ) / aGo.w;
		// Grains that left together had not quite the same speed
		float size = aLook.y + ( 0.16 + 0.05 * length( aGo.xyz ) ) * gritAge;
		float dense = aLook.z * pow( aLook.y / size, 0.85 ) * smoothstep( aLook.x, aLook.x * 0.8, gritAge );
		vec3 away;
		float room = max( carDistance( transformed, away ), 0.0 ) + 0.04;
		dense *= smoothstep( 0.0, 1.0, room / size + 0.25 );
		size = min( size, room );
		gritEye = cameraPosition - transformed;
		float far = length( gritEye );
		gritEye /= far;
		dense *= smoothstep( 0.5, 2.0, far );
		vec3 way = v - gritEye * dot( v, gritEye );
		float pace = length( way );
		vec3 up = pace > 0.2 ? way / pace : normalize( vec3( 0.0, 1.0, 0.0 ) - gritEye * gritEye.y + vec3( 1e-3 ) );
		float drawn = min( pace * 0.13, 1.6 );
		transformed += ( cross( up, gritEye ) * position.x * ( 1.0 - 0.2 * drawn ) + up * position.y * ( 1.0 + drawn ) ) * size;
		vGrit.xy *= size * vec2( 1.0 - 0.2 * drawn, 1.0 + drawn );
		vGrit.z = dense * smoothstep( - 0.02, 0.1, transformed.y - mix( aTint.y, aLook.w, gritAge / aLook.x ) );
	}
	// Lit like a loose heap: from above, and a low sun shines right into it
	vec3 objectNormal = normalize( vec3( 0.0, 0.75, 0.0 ) + gritEye * 0.15 + 0.5 * vec3( uSkySun.x, max( uSkySun.y, 0.0 ), uSkySun.z ) );
	vSpot = position.xy;`)
      .replace('#include <begin_vertex>', '')
      .replace('varying vec4 vGrit;', 'varying vec4 vGrit;\nvarying vec2 vSpot;');
    shader.fragmentShader = `varying vec4 vGrit;
varying vec3 vTint;
varying vec2 vSpot;
float gritHash( vec2 p ) {
	vec3 q = fract( vec3( p.xyx ) * 0.1031 );
	q += dot( q, q.yzx + 33.33 );
	return fract( ( q.x + q.y ) * q.z );
}
float gritNoise( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	f *= f * ( 3.0 - 2.0 * f );
	return mix( mix( gritHash( i ), gritHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( gritHash( i + vec2( 0.0, 1.0 ) ), gritHash( i + 1.0 ), f.x ), f.y );
}
${shader.fragmentShader}`.replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
	diffuseColor.rgb = vTint;
	{
		float r = dot( vSpot, vSpot );
		if ( r > 1.0 || vGrit.z < 0.004 ) discard;
		vec2 off = vec2( vGrit.w * 61.0, vGrit.w * 17.0 + 7.0 );
		// Lumps in it, a little drawn out along its way
		float lumps = 0.62 * gritNoise( vSpot * vec2( 2.6, 1.7 ) + off ) + 0.38 * gritNoise( vSpot * vec2( 6.3, 4.1 ) + off );
		float dense = vGrit.z * ( 1.0 - r ) * smoothstep( 0.3, 0.92, lumps + 0.34 * ( 1.0 - r ) ) * 1.9;
		// Made of grains: as fine as they are, or as can be told apart from here
		vec2 at = vGrit.xy * 300.0;
		float wide = max( length( dFdx( at ) ), length( dFdy( at ) ) ) * 1.9;
		at *= exp2( - ceil( max( log2( wide ), 0.0 ) ) );
		vec2 cell = floor( at );
		float luck = gritHash( cell + off );
		// Not in rows
		vec2 in1 = fract( at ) - 0.5 + 0.58 * vec2( fract( luck * 57.0 ) - 0.5, fract( luck * 193.0 ) - 0.5 );
		diffuseColor.rgb *= 0.8 + 0.4 * gritHash( cell.yx + off );
		dense = mix( dense, step( luck, dense * 1.15 ) * smoothstep( 0.52, 0.24, length( in1 ) ), mix( 0.6, 0.22, smoothstep( 0.0, 3.5, log2( wide ) ) ) );
		diffuseColor.a = min( dense, 0.94 );
		if ( diffuseColor.a < 0.004 ) discard;
	}`);
  });
}

const _at = new THREE.Vector3();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();

export class Curtain {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
  shape?: CarShape;
  /** What stands near the car: it ends there */
  walls: readonly Obstacle[] = [];
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly notes: Float64Array;
  private readonly uNow = { value: 0 };
  private next = 0;
  private until = 0;
  private fresh = false;
  private readonly meets = new Contact();

  constructor(readonly max: number, private readonly heightAt: (x: number, z: number) => number, shadows: boolean) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    // Without one three.js would take the plane itself, flat as it is, for what the light falls on
    g.setAttribute('normal', g.attributes.position);
    g.setIndex([0, 1, 2, 1, 3, 2]);
    this.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(max * FLOATS), FLOATS);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    ['aFrom', 'aGo', 'aLook', 'aTint'].forEach((name, i) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    g.instanceCount = 0;
    this.notes = new Float64Array(max * NOTES);
    this.mesh = new THREE.Mesh(g, curtainMaterial(this.uNow));
    this.mesh.frustumCulled = this.mesh.matrixAutoUpdate = this.mesh.visible = false;
    this.mesh.receiveShadow = shadows;
    this.mesh.renderOrder = 4;
  }

  /** How many are in the air */
  get count() {
    let n = 0;
    for (let i = 0; i < this.max; i++) if (this.notes[i * NOTES + 7] > this.uNow.value) n++;
    return n;
  }

  clear() {
    this.notes.fill(0);
    this.next = this.until = this.uNow.value = 0;
    this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
    this.buffer.clearUpdateRanges();
  }

  /** @param size its radius at first, m. @param dense how much of what is behind it hides then, 0..1. @param after s from now, less than 0 since the last picture */
  throw(at: THREE.Vector3, v: THREE.Vector3, size: number, dense: number, r: number, g: number, b: number, after = 0) {
    const now = this.uNow.value;
    for (let tries = 0; tries < 8 && this.notes[this.next * NOTES + 7] > now; tries++) this.next = (this.next + 1) % this.max;
    const i = this.next;
    if (this.notes[i * NOTES + 7] > now || !Number.isFinite(at.x + at.y + at.z + v.x + v.y + v.z)) return false;
    this.next = (i + 1) % this.max;
    // Grains by themselves would come to a halt within half a metre, but they fly in each other's lee: a fast bunch gets some 5 m far
    this.send(i, at, v, size, dense, 1.2 + 0.16 * v.length(), after);
    const a = this.buffer.array as Float32Array, f = i * FLOATS;
    const pack = (c: number) => Math.round(Math.sqrt(Math.min(1, Math.max(0, c))) * 255);
    a[f + 12] = pack(r) * 65536 + pack(g) * 256 + pack(b);
    a[f + 14] = Math.random();
    this.mesh.geometry.instanceCount = Math.max(this.mesh.geometry.instanceCount, i + 1);
    // The car may already be where it is by now
    if (this.shape && this.look(i, _n) && this.shape.free(_n, 0.02) > 0.01) this.drop(i);
    return true;
  }

  private send(i: number, at: THREE.Vector3, v: THREE.Vector3, size: number, dense: number, air: number, after: number) {
    const { notes: n, meets, shape, heightAt } = this, o = i * NOTES, now = this.uNow.value;
    let lasts = landingOver(at, v, air, THIN, heightAt);
    const low = LANDED.ground;
    meets.close = false;
    if (shape) {
      shape.fly(at, v, air, THIN, meets, after, 0, undefined, lasts);
      lasts = meets.t - after;
    }
    lasts = blocked(this.walls, at, v, air, THIN, lasts);
    at.toArray(n as unknown as number[], o);
    v.toArray(n as unknown as number[], o + 3);
    n[o + 6] = now + after; n[o + 7] = now + after + lasts; n[o + 8] = air; n[o + 9] = size; n[o + 10] = dense;
    n[o + 11] = shape && meets.close ? shape.epoch : -1;
    this.until = Math.max(this.until, n[o + 7]);
    const a = this.buffer.array as Float32Array, f = i * FLOATS;
    for (let c = 0; c < 3; c++) { a[f + c] = n[o + c]; a[f + 4 + c] = n[o + 3 + c]; }
    a[f + 3] = n[o + 6]; a[f + 7] = air; a[f + 8] = lasts; a[f + 9] = size; a[f + 10] = dense; a[f + 11] = low;
    a[f + 13] = heightAt(at.x, at.z);
    this.fresh = true;
  }

  /** Middle of one of them now. @returns nothing if it is not in the air */
  look(i: number, out: THREE.Vector3) {
    const n = this.notes, o = i * NOTES, t = this.uNow.value - n[o + 6];
    if (t < 0 || this.uNow.value >= n[o + 7]) return undefined;
    return flownTo(_at.fromArray(n as unknown as number[], o), _v.fromArray(n as unknown as number[], o + 3), n[o + 8], t, out);
  }

  update(dt: number) {
    if (!this.until) return;
    const was = this.uNow.value, now = (this.uNow.value += dt), { notes: n, shape, max } = this;
    if (now >= this.until) { this.clear(); return; }
    if (!shape) return;
    for (let i = 0; i < max; i++) {
      const o = i * NOTES;
      if (n[o + 11] < 0 || n[o + 7] <= was) continue;
      const lands = n[o + 7] <= now;
      const t = Math.min(now, n[o + 7]) - n[o + 6], air = n[o + 8];
      if (t < 0) continue;
      flownTo(_at.fromArray(n as unknown as number[], o), _v.fromArray(n as unknown as number[], o + 3), air, t, _n);
      const deep = shape.free(_n, 0.02, lands ? n[o + 7] - now : 0);
      const ends = lands || deep > 0.01;
      if (!ends && n[o + 11] === shape.epoch) continue;
      flownAt(_v, air, t, _v);
      if (ends) {
        n[o + 11] = -1;
        // Against the car it bursts, and what is left runs down in front of it
        if (shape.near(_n, this.meets, lands ? n[o + 7] - now : 0) > 0.06 || n[o + 10] < 0.12 || _n.y < this.heightAt(_n.x, _n.z)) { this.drop(i); continue; }
        const { normal, velocity } = this.meets, into = _v.sub(velocity).dot(normal);
        _v.addScaledVector(normal, -into * 1.12).multiplyScalar(0.4).add(velocity);
        _n.addScaledVector(normal, 0.05);
        shape.free(_n, 0.02);
      }
      const age = t * (0.16 + 0.05 * Math.hypot(n[o + 3], n[o + 4], n[o + 5])), size = n[o + 9] + age;
      this.send(i, _at.copy(_n), _v, size, n[o + 10] * (n[o + 9] / size) ** 0.85 * (ends ? 0.45 : 1), air, 0);
    }
  }

  private drop(i: number) {
    this.notes[i * NOTES + 7] = 0;
    (this.buffer.array as Float32Array)[i * FLOATS + 8] = 0;
    this.fresh = true;
  }

  flush() {
    this.mesh.visible = this.until > this.uNow.value;
    if (!this.fresh) return;
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, this.mesh.geometry.instanceCount * FLOATS);
    this.buffer.needsUpdate = true;
    this.fresh = false;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
