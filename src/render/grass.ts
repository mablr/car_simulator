import * as THREE from 'three';
import { HASH_GLSL } from '../random';
import type { Vehicle } from '../physics/vehicle';
import { CLIMATE } from './climate';
import { CAR_SHADE } from './photo';
import { chainOnBeforeCompile } from './shaders';

/** What grows at a point: how high the ground is there, the colour of the blades and how tall they stand, 0..1 */
export interface Turf { y: number; r: number; g: number; b: number; tall: number }
export type TurfAt = (x: number, z: number, out: Turf) => boolean;

const BLADES = 5;
/** Tufts of the ring further out: how many along a side and how far apart, m */
const RING = { n: 72, cell: 1.5 };
/** Neighbours lie next to each other in memory in squares of this many: a row that is sown again, across or along, is then in a few pieces */
const TILE = 12;

/** Always the same number for the same place */
const luck = (i: number, j: number, k: number) => {
  const v = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453;
  return v - Math.floor(v);
};

/**
 * What kind of tuft grows here, in patches a few metres wide with strays between them: meadow grass, fine fescue,
 * stalks with seed heads, broad-leaved clumps, last year's straw. A mown lawn has only the first two.
 */
const KINDS = /* glsl */ `
/** @return how wide, how tall, how much it hangs over, how dry */
vec4 tuftKind( vec2 at, float tall ) {
	float own = luck( ivec3( floor( at * 16.0 ), 8 ) );
	vec2 bent = at + 1.7 * sin( at.yx * vec2( 0.51, 0.43 ) );
	float sort = own < 0.72 ? luck( ivec3( floor( bent / 3.4 ), 7 ) ) : fract( own * 57.0 );
	float wild = smoothstep( 0.1, 0.22, tall );
	vec4 k = vec4( 1.0, 1.0, 1.0, 0.0 );
	if ( sort > 0.93 ) k = mix( k, vec4( 0.85, 0.9, 1.5, 1.0 ), wild );
	else if ( sort > 0.86 ) k = mix( k, vec4( 1.7, 0.75, 1.35, -0.2 ), wild );
	else if ( sort > 0.72 ) k = mix( k, vec4( 0.7, 1.45, 0.75, 0.45 ), wild );
	else if ( sort > 0.42 ) k = vec4( 0.6, 0.8, 1.2, -0.1 );
	return k;
}
`;

/**
 * Blades of grass around the camera. The square they stand in goes along: whenever it moves by a row, the row
 * that has dropped out behind is sown again in front, so only a few places are looked up in each frame.
 * Wind runs through them, and the car presses them down and leaves its tracks.
 */
export class Grass {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshLambertMaterial>;
  /** Cells along a side, one tuft each */
  private readonly n: number;
  private readonly at: THREE.InstancedBufferAttribute;
  private readonly look: THREE.InstancedBufferAttribute;
  /** Cell in the middle of the square */
  private ci = NaN;
  private cj = NaN;
  private readonly turf: Turf = { y: 0, r: 0, g: 0, b: 0, tall: 0 };
  private readonly radius: number;
  /** Where the tuft of a cell is, where each tile begins, and which tiles the graphics chip has not seen yet */
  private readonly slots: Uint32Array;
  private readonly begins: Uint32Array;
  private readonly newAt: Uint8Array;
  private readonly newLook: Uint8Array;
  private grown = 0;
  /** Larger tufts, further apart, so that the meadow does not end where the fine ones do */
  private readonly outer?: Grass;

  /** @param hole the ring is empty up to here, m */
  constructor(count: number, private readonly turfAt: TurfAt, shadows: boolean, private readonly cell = 0.46, hole = 0) {
    this.n = Math.max(0, Math.floor(Math.sqrt(count)));
    this.radius = (this.n * cell) / 2;
    const { n } = this, along = Math.ceil(n / TILE);
    this.slots = new Uint32Array(n * n);
    this.begins = new Uint32Array(along * along + 1);
    this.newAt = new Uint8Array(along * along);
    this.newLook = new Uint8Array(along * along);
    for (let t = 0, k = 0; t < along * along; t++) {
      const a0 = (t % along) * TILE, b0 = Math.floor(t / along) * TILE;
      for (let b = b0; b < Math.min(n, b0 + TILE); b++) for (let a = a0; a < Math.min(n, a0 + TILE); a++, k += 4) this.slots[b * n + a] = k;
      this.begins[t + 1] = k;
    }
    const blades = count <= 900 ? 3 : BLADES;
    const geometry = new THREE.InstancedBufferGeometry();
    const corners = new Float32Array(blades * 9), edges = new Float32Array(blades * 6);
    const [apart, thick, high] = hole ? [2.6, 2.2, 1.1] : [1, 1, 1];
    for (let b = 0; b < blades; b++) {
      const a = (b / blades) * 6.283 + luck(b, 1, 0), out = (0.05 + 0.16 * luck(b, 2, 0)) * apart, wide = (0.007 + 0.007 * luck(b, 3, 0)) * thick;
      const [x, z] = [Math.sin(a) * out, Math.cos(a) * out];
      const [sx, sz] = [Math.cos(a * 2.3) * wide, Math.sin(a * 2.3) * wide];
      const lean = 0.05 + 0.13 * luck(b, 4, 0), tall = (0.62 + 0.38 * luck(b, 5, 0)) * high;
      // The middle of the blade, and apart from it how far its edges stand out
      corners.set([x, 0, z, x, 0, z, x + Math.sin(a) * lean, tall, z + Math.cos(a) * lean], b * 9);
      edges.set([-sx, -sz, sx, sz, 0, 0], b * 6);
    }
    const normals = new Float32Array(corners.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    geometry.setAttribute('position', new THREE.BufferAttribute(corners, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('aEdge', new THREE.BufferAttribute(edges, 2));
    const attribute = (name: string) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(this.n * this.n * 4), 4).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(name, a);
      return a;
    };
    this.at = attribute('aTuft');
    this.look = attribute('aBlade');
    geometry.instanceCount = this.n * this.n;
    const material = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
    const radius = this.radius.toFixed(2);
    chainOnBeforeCompile(material, `grass-${radius}-${hole.toFixed(1)}`, (shader) => {
      shader.uniforms.uGrassClock = CLIMATE.uClock;
      shader.uniforms.uGrassCar = CAR_SHADE;
      shader.uniforms.uGust = this.gust;
      shader.uniforms.uGrassSun = CLIMATE.uSkySun;
      shader.uniforms.uGrassSunLight = CLIMATE.uSunLight;
      shader.uniforms.uGrassNight = CLIMATE.uNight;
      shader.vertexShader = `attribute vec4 aTuft, aBlade;
attribute vec2 aEdge;
${HASH_GLSL}${KINDS}
uniform float uGrassClock, uGust;
uniform vec4 uGrassCar;
varying vec4 vBlade;
${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
vec3 transformed = vec3( 0.0 );
{
	vec2 off = aTuft.xz - cameraPosition.xz;
	vec4 kind = tuftKind( aTuft.xz, aTuft.w );
	float tall = aTuft.w * kind.y * smoothstep( ${radius}, ${(this.radius * 0.62).toFixed(2)}, length( off ) )${hole ? ` * smoothstep( ${(hole * 0.6).toFixed(2)}, ${hole.toFixed(2)}, length( off ) )` : ''};
	float turn = fract( aTuft.x * 7.13 + aTuft.z * 3.71 ) * 6.283;
	vec2 cs = vec2( cos( turn ), sin( turn ) );
	vec3 p = vec3( mat2( cs.x, cs.y, - cs.y, cs.x ) * ( position.xz * mix( 1.0, kind.z, position.y ) + aEdge * kind.x ), position.y ).xzy;
	float up = p.y;
	// Gusts run over the field as waves; single blades shiver
	float gust = sin( aTuft.x * 0.23 + aTuft.z * 0.17 - uGrassClock * 1.9 ) + 0.6 * sin( aTuft.x * 0.61 - aTuft.z * 0.42 - uGrassClock * 3.1 );
	vec2 sway = vec2( 0.86, 0.5 ) * ( 0.16 + 0.15 * gust ) * uGust + 0.03 * sin( uGrassClock * 7.0 + turn * 5.0 + vec2( 0.0, 2.0 ) ) * uGust;
	// Under the car, and where its wheels have been
	vec2 way = vec2( sin( uGrassCar.w ), cos( uGrassCar.w ) );
	vec2 fromCar = aTuft.xz - uGrassCar.xz;
	vec2 own = vec2( dot( fromCar, vec2( way.y, - way.x ) ), dot( fromCar, way ) );
	float under = smoothstep( 1.25, 0.8, abs( own.x ) ) * smoothstep( 2.6, 2.05, abs( own.y ) ) * step( abs( aTuft.y - uGrassCar.y ), 1.2 );
	float pressed = max( aBlade.w, under * 0.8 );
	p.xz += up * up * ( sway * ( 1.0 - pressed ) + pressed * 0.8 * way + under * 0.35 * vec2( way.y, - way.x ) * sign( own.x ) );
	p.y = up * ( 1.0 - 0.85 * pressed );
	transformed = aTuft.xyz + p * vec3( 1.0, tall, 1.0 ) + vec3( 0.0, -0.01, 0.0 );
	if ( tall < 0.02 ) transformed = vec3( aTuft.x, -1.0e4, aTuft.z );
	// Dark at the foot, where little light gets in; tip thinness carried in vBlade.a for backlit SSS
	float tip = clamp( up * ( 1.0 - 0.65 * pressed ), 0.0, 1.0 );
	float dry = clamp( kind.w > 0.9 ? 0.8 : kind.w * 1.7 * smoothstep( 0.45, 0.95, up ), 0.0, 1.0 );
	vec3 tone = mix( aBlade.rgb, aBlade.rgb * vec3( 0.72, 0.9, 0.95 ), step( kind.w, -0.05 ) );
	tone = mix( tone, vec3( 1.5, 1.15, 0.62 ) * dot( aBlade.rgb, vec3( 0.3, 0.55, 0.15 ) ) * 1.35, dry );
	vBlade = vec4( tone * mix( ${hole ? 0.72 : 0.48}, 1.08 + 0.12 * gust * uGust, min( up, 1.0 ) ), tip );
}`);
      shader.fragmentShader = `uniform vec3 uGrassSun;
uniform vec3 uGrassSunLight;
uniform float uGrassNight;
varying vec4 vBlade;
${shader.fragmentShader}`
        .replace('#include <color_fragment>', 'diffuseColor.rgb = vBlade.rgb;')
        // Lit from above on both sides, like the ground they stand on
        .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ); vec3 nonPerturbedNormal = normal;')
        // View-dependent backlit SSS translucency & root-to-tip ambient occlusion
        .replace('#include <lights_fragment_end>', /* glsl */ `
#include <lights_fragment_end>
{
	float gDay = ( 1.0 - uGrassNight ) * smoothstep( -0.02, 0.08, uGrassSun.y );
	if ( gDay > 0.002 ) {
		vec3 gSunV = normalize( ( viewMatrix * vec4( uGrassSun, 0.0 ) ).xyz );
		vec3 gSssDir = normalize( - gSunV + geometryNormal * 0.28 );
		float gVoH = clamp( dot( geometryViewDir, gSssDir ), 0.0, 1.0 );
		float gBack = pow( gVoH, 5.0 ) * 0.9 + gVoH * gVoH * 0.14;
		float gTip = vBlade.a * vBlade.a;
		// Respect cast shadows so shaded grass under trees/buildings stays naturally subdued
		float gLit = clamp( ( reflectedLight.directDiffuse.r + reflectedLight.directDiffuse.g ) / max( uGrassSun.y, 0.15 ) * 2.2, 0.12, 1.0 );
		float gGolden = 1.0 - smoothstep( 0.08, 0.45, uGrassSun.y );
		vec3 gTint = mix( vec3( 1.02, 1.28, 0.40 ), vec3( 1.55, 1.12, 0.34 ), gGolden );
		reflectedLight.directDiffuse += vBlade.rgb * gTint * uGrassSunLight * gDay * gBack * gTip * gLit * ( 0.95 + 0.75 * gGolden );
	}
	reflectedLight.indirectDiffuse *= mix( 0.62, 1.05, vBlade.a );
}`);
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.receiveShadow = shadows;
    this.mesh.visible = false;
    this.mesh.name = hole ? 'grass-ring' : 'grass';
    if (count > 5000 && !hole) {
      this.outer = new Grass(RING.n * RING.n, turfAt, false, RING.cell, this.radius * 0.96);
      this.mesh.add(this.outer.mesh);
    }
  }

  private readonly gust = { value: 1 };

  private sow(i: number, j: number) {
    const { n, cell, turf } = this, a = ((i % n) + n) % n, b = ((j % n) + n) % n;
    const k = this.slots[b * n + a], tile = this.tile(a, b);
    const x = (i + 0.1 + 0.8 * luck(i, j, 1)) * cell, z = (j + 0.1 + 0.8 * luck(i, j, 2)) * cell;
    const at = this.at.array as Float32Array, look = this.look.array as Float32Array;
    if (at[k + 3] > 0) this.grown--;
    at[k] = x;
    at[k + 2] = z;
    if (this.turfAt(x, z, turf)) {
      const shade = 0.72 + 0.5 * luck(i, j, 3);
      at[k + 1] = turf.y;
      at[k + 3] = turf.tall * (0.55 + 0.75 * luck(i, j, 4)) * (0.8 + 0.35 * Math.sin(x * 0.31 + 2 * Math.sin(z * 0.23)));
      look[k] = turf.r * shade;
      look[k + 1] = turf.g * shade;
      look[k + 2] = turf.b * shade;
      this.grown++;
    } else at[k + 3] = 0;
    look[k + 3] = 0;
    this.newAt[tile] = this.newLook[tile] = 1;
  }

  private tile(a: number, b: number) { return Math.floor(b / TILE) * Math.ceil(this.n / TILE) + Math.floor(a / TILE); }

  /** Tiles that have changed, those in a row as one */
  private send(to: THREE.InstancedBufferAttribute, fresh: Uint8Array) {
    const { begins } = this;
    for (let t = 0; t < fresh.length; t++) {
      if (!fresh[t]) continue;
      const from = t;
      while (t < fresh.length && fresh[t]) fresh[t++] = 0;
      to.addUpdateRange(begins[from], begins[t] - begins[from]);
      to.needsUpdate = true;
    }
    // Nobody is drawing: once somebody does, all of it
    if (to.updateRanges.length > 99) {
      to.clearUpdateRanges();
      to.addUpdateRange(0, to.array.length);
    }
  }

  /** @param wind 1 is a breeze */
  update(car: Vehicle, camera: THREE.Vector3, wind: number) {
    const { n, cell } = this;
    if (n === 0) return;
    this.gust.value = Math.min(2.2, 0.35 + 0.65 * wind);
    this.outer?.update(car, camera, wind);
    const i = Math.round(camera.x / cell);
    const j = Math.round(camera.z / cell);
    const h = n >> 1;
    if (!(Math.abs(i - this.ci) < n && Math.abs(j - this.cj) < n)) {
      for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) this.sow(i - h + a, j - h + b);
      this.ci = i;
      this.cj = j;
    }
    let stepsX = 0;
    while (this.ci !== i && stepsX < 3) {
      const way = Math.sign(i - this.ci);
      this.ci += way;
      const edge = way > 0 ? this.ci - h + n - 1 : this.ci - h;
      for (let b = 0; b < n; b++) this.sow(edge, this.cj - h + b);
      stepsX++;
    }
    let stepsZ = 0;
    while (this.cj !== j && stepsZ < 3) {
      const way = Math.sign(j - this.cj);
      this.cj += way;
      const edge = way > 0 ? this.cj - h + n - 1 : this.cj - h;
      for (let a = 0; a < n; a++) this.sow(this.ci - h + a, edge);
      stepsZ++;
    }
    // The ring hangs on this mesh, so it stays when there is lawn only further off, with nothing of its own to draw
    this.mesh.visible = this.grown > 0 || !!this.outer?.mesh.visible;
    this.mesh.geometry.instanceCount = this.grown > 0 ? this.n * this.n : 0;
    if (this.grown > 0 && car.speed > 0.2 && car.wheels.some((w) => w.onGround && w.surface === 'grass')) this.press(car);
    // What does not grow need not be sent; it is noted for later
    if (!this.grown) return;
    this.send(this.at, this.newAt);
    this.send(this.look, this.newLook);
  }

  private press(car: Vehicle) {
    const { n, cell, ci, cj } = this;
    const h = n >> 1;
    const at = this.at.array as Float32Array, look = this.look.array as Float32Array;
    for (let w = 0; w < 4; w++) {
      const wheel = car.wheels[w];
      if (!wheel.onGround) continue;
      const { x, z } = wheel.contact;
      const a = Math.floor(x / cell);
      const b = Math.floor(z / cell);
      for (let j = b - 1; j <= b + 1; j++) for (let i = a - 1; i <= a + 1; i++) {
        if (i < ci - h || j < cj - h || i >= ci - h + n || j >= cj - h + n) continue;
        const u = ((i % n) + n) % n, v = ((j % n) + n) % n, k = this.slots[v * n + u];
        if (at[k + 3] <= 0 || look[k + 3] > 0.8 || (at[k] - x) ** 2 + (at[k + 2] - z) ** 2 > 0.075) continue;
        look[k + 3] = 0.82 + 0.15 * luck(i, j, 6);
        this.newLook[this.tile(u, v)] = 1;
      }
    }
  }

  dispose() {
    this.outer?.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
