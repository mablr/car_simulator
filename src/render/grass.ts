import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { CLIMATE } from './climate';
import { CAR_SHADE } from './photo';
import { chainOnBeforeCompile } from './shaders';

/** What grows at a point: how high the ground is there, the colour of the blades and how tall they stand, 0..1 */
export interface Turf { y: number; r: number; g: number; b: number; tall: number }
export type TurfAt = (x: number, z: number, out: Turf) => boolean;

const BLADES = 5;

/** Always the same number for the same place */
const luck = (i: number, j: number, k: number) => {
  const v = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453;
  return v - Math.floor(v);
};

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
  private first = Infinity;
  private last = -1;
  private grown = 0;

  constructor(count: number, private readonly turfAt: TurfAt, shadows: boolean, private readonly cell = 0.46) {
    this.n = Math.floor(Math.sqrt(count));
    this.radius = (this.n * cell) / 2;
    const geometry = new THREE.InstancedBufferGeometry();
    const corners = new Float32Array(BLADES * 9);
    for (let b = 0; b < BLADES; b++) {
      const a = (b / BLADES) * 6.283 + luck(b, 1, 0), out = 0.05 + 0.16 * luck(b, 2, 0), wide = 0.007 + 0.007 * luck(b, 3, 0);
      const [x, z] = [Math.sin(a) * out, Math.cos(a) * out];
      const [sx, sz] = [Math.cos(a * 2.3) * wide, Math.sin(a * 2.3) * wide];
      const lean = 0.05 + 0.13 * luck(b, 4, 0), tall = 0.62 + 0.38 * luck(b, 5, 0);
      corners.set([x - sx, 0, z - sz, x + sx, 0, z + sz, x + Math.sin(a) * lean, tall, z + Math.cos(a) * lean], b * 9);
    }
    const normals = new Float32Array(corners.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    geometry.setAttribute('position', new THREE.BufferAttribute(corners, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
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
    chainOnBeforeCompile(material, `grass-${radius}`, (shader) => {
      shader.uniforms.uGrassClock = CLIMATE.uClock;
      shader.uniforms.uGrassCar = CAR_SHADE;
      shader.uniforms.uGust = this.gust;
      shader.vertexShader = `attribute vec4 aTuft, aBlade;
uniform float uGrassClock, uGust;
uniform vec4 uGrassCar;
varying vec3 vBlade;
${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
vec3 transformed = vec3( 0.0 );
{
	vec2 off = aTuft.xz - cameraPosition.xz;
	float tall = aTuft.w * smoothstep( ${radius}, ${(this.radius * 0.62).toFixed(2)}, length( off ) );
	float turn = fract( aTuft.x * 7.13 + aTuft.z * 3.71 ) * 6.283;
	vec2 cs = vec2( cos( turn ), sin( turn ) );
	vec3 p = vec3( mat2( cs.x, cs.y, - cs.y, cs.x ) * position.xz, position.y ).xzy;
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
	// Dark at the foot, where little light gets in
	vBlade = aBlade.rgb * mix( 0.55, 1.08 + 0.12 * gust * uGust, up );
}`);
      shader.fragmentShader = `varying vec3 vBlade;\n${shader.fragmentShader}`
        .replace('#include <color_fragment>', 'diffuseColor.rgb = vBlade;')
        // Lit from above on both sides, like the ground they stand on
        .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ); vec3 nonPerturbedNormal = normal;');
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.receiveShadow = shadows;
    this.mesh.visible = false;
  }

  private readonly gust = { value: 1 };

  private sow(i: number, j: number) {
    const { n, cell, turf } = this;
    const k = ((((j % n) + n) % n) * n + (((i % n) + n) % n)) * 4;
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
    this.touch(k);
  }

  private touch(k: number) {
    if (k < this.first) this.first = k;
    if (k > this.last) this.last = k;
  }

  /** @param wind 1 is a breeze */
  update(car: Vehicle, camera: THREE.Vector3, wind: number) {
    const { n, cell } = this;
    this.gust.value = Math.min(2.2, 0.35 + 0.65 * wind);
    const [i, j] = [Math.round(camera.x / cell), Math.round(camera.z / cell)];
    const h = n >> 1;
    if (!(Math.abs(i - this.ci) < n && Math.abs(j - this.cj) < n)) {
      for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) this.sow(i - h + a, j - h + b);
      this.ci = i;
      this.cj = j;
    }
    while (this.ci !== i) {
      const way = Math.sign(i - this.ci);
      this.ci += way;
      const edge = way > 0 ? this.ci - h + n - 1 : this.ci - h;
      for (let b = 0; b < n; b++) this.sow(edge, this.cj - h + b);
    }
    while (this.cj !== j) {
      const way = Math.sign(j - this.cj);
      this.cj += way;
      const edge = way > 0 ? this.cj - h + n - 1 : this.cj - h;
      for (let a = 0; a < n; a++) this.sow(this.ci - h + a, edge);
    }
    this.mesh.visible = this.grown > 0;
    if (this.grown > 0 && car.speed > 0.2) this.press(car);
    if (this.last < 0) return;
    for (const a of [this.at, this.look]) {
      a.addUpdateRange(this.first, this.last - this.first + 4);
      a.needsUpdate = true;
    }
    this.first = Infinity;
    this.last = -1;
  }

  private press(car: Vehicle) {
    const { n, cell, ci, cj } = this;
    const h = n >> 1;
    const at = this.at.array as Float32Array, look = this.look.array as Float32Array;
    for (let w = 0; w < 4; w++) {
      const wheel = car.wheels[w];
      if (!wheel.onGround) continue;
      const { x, z } = wheel.contact;
      const [a, b] = [Math.floor(x / cell), Math.floor(z / cell)];
      for (let j = b - 1; j <= b + 1; j++) for (let i = a - 1; i <= a + 1; i++) {
        if (i < ci - h || j < cj - h || i >= ci - h + n || j >= cj - h + n) continue;
        const k = ((((j % n) + n) % n) * n + (((i % n) + n) % n)) * 4;
        if (at[k + 3] <= 0 || look[k + 3] > 0.8 || (at[k] - x) ** 2 + (at[k + 2] - z) ** 2 > 0.075) continue;
        look[k + 3] = 0.82 + 0.15 * luck(i, j, 6);
        this.touch(k);
      }
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
