import * as THREE from 'three';
import { sameForAll } from './send';
import type { Vehicle } from '../physics/vehicle';
import { clamp, smoothstep } from '../physics/util';
import { chance, stream } from '../random';
import type { CarModel } from './carModel';
import { chainOnBeforeCompile } from './shaders';
import { createSoil, type Soil } from './soil';
import { pick } from './pick';

/** Middle and half size of the box around the car that directions are taken in, from its centre of gravity, m */
const HALF = new THREE.Vector3(0.95, 0.66, 2.15);
/** A step of the whole coat is spread over this many ticks */
const SLICES = 16;
const PARTS = 4;
/** Spots on each side of a tile */
const TILE = 8;
/** m to one repeat of the pattern of the dirt */
const REPEAT = 1.15;

/** m rolled, and m slid, after which a road has worn a third off what is left on a tread; and the same on soft ground, until it is covered */
const ROLLED = 320;
const SLID = 16;
const COVERED = 22;

const PARS = /* glsl */ `
uniform sampler2D uGrimeMap, uGrimeGrain;
uniform vec3 uGrimeAt, uGrimeDust, uGrimeMud;
uniform mat3 uGrimeTurn;
uniform vec4 uGrimeMean;
/** 0: spotless, nothing to work out */
uniform float uGrimeOn;
#ifdef GRIME_WHEEL
	uniform vec4 uGrimeWheels[ 4 ];
	// Dust and mud on the middle of each tread, and the same on its shoulders
	uniform vec4 uGrimeTreads[ 4 ];
	// Radius and half the width of the front and rear tyres, m, and whether they have grooves
	uniform vec3 uGrimeTyres[ 2 ];
	varying vec3 vGrimeAt;
#endif
`;

/**
 * Dirt as it is seen. How much there is comes from a coarse map around the car; how it lies from a fine pattern:
 * r blotches, g what ran down, b specks, a grain.
 */
const LOOK = /* glsl */ `
float grimeHides = 0.0;
vec2 grimeWet = vec2( 0.0 );
if ( uGrimeOn > 0.0 ) {
	vec3 grimeP = cameraPosition - uGrimeAt + ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz;
	grimeP = grimeP * uGrimeTurn;
	#ifdef GRIME_WHEEL
		int grimeCorner = ( grimeP.z > 0.0 ? 0 : 2 ) + ( grimeP.x > 0.0 ? 0 : 1 );
		vec4 coat = ${pick('uGrimeWheels', 'grimeCorner', 4)};
		float grimeRim = length( vGrimeAt.yz );
		vec4 grain = texture2D( uGrimeGrain, ( vGrimeAt.yz + vGrimeAt.x * vec2( 0.8, 0.6 ) ) * ${(1.6 / REPEAT).toFixed(3)} );
		// Most of it sticks where the wheel meets the ground
		coat.xy *= 0.55 + 0.6 * smoothstep( 0.16, 0.33, grimeRim );
		#ifdef GRIME_TYRE
			// The road wears the tread clean while the wall stays as it is, first the middle and last what sits in the grooves
			vec3 form = grimeP.z > 0.0 ? uGrimeTyres[ 0 ] : uGrimeTyres[ 1 ];
			vec4 trod = ${pick('uGrimeTreads', 'grimeCorner', 4)};
			vec2 left = mix( trod.xy, trod.zw, smoothstep( 0.5, 0.95, abs( vGrimeAt.x ) / form.y ) );
			left = mix( left, sqrt( left ), form.z * smoothstep( 0.0085, 0.0055, diffuseColor.g ) );
			coat.xy = mix( coat.xy, left, smoothstep( form.x - 0.034, form.x - 0.014, grimeRim ) );
		#endif
		grain.g = 0.5;
	#else
		vec3 grimeQ = grimeP / vec3( ${HALF.x}, ${HALF.y}, ${HALF.z} );
		// Parts torn off lie somewhere else: as dirty as the car on the whole
		float grimeOff = max( max( abs( grimeQ.x ), abs( grimeQ.y ) ), abs( grimeQ.z ) );
		vec3 grimeO = grimeQ / ( abs( grimeQ.x ) + abs( grimeQ.y ) + abs( grimeQ.z ) + 1e-4 );
		vec2 grimeUv = grimeO.y >= 0.0 ? grimeO.xz : ( 1.0 - abs( grimeO.zx ) ) * vec2( grimeO.x < 0.0 ? - 1.0 : 1.0, grimeO.z < 0.0 ? - 1.0 : 1.0 );
		vec4 coat = grimeOff > 1.7 ? uGrimeMean : textureLod( uGrimeMap, grimeUv * 0.5 + 0.5, 0.0 );
		vec3 grimeN = abs( ( vec4( normal, 0.0 ) * viewMatrix ).xyz * uGrimeTurn );
		// Projected from two sides, so that there is no seam where one gives way to the other
		vec3 grimeS = grimeP * ${(1 / REPEAT).toFixed(3)};
		float grimeSide = smoothstep( - 0.16, 0.16, max( grimeN.x, grimeN.z ) - grimeN.y );
		// Along the flanks the wind draws it out
		grimeS.z *= 0.58;
		vec2 grimeWall = grimeN.x > grimeN.z ? grimeS.zy : grimeS.xy + vec2( 0.37, 0.0 );
		vec2 wallX = grimeN.x > grimeN.z ? dFdx( grimeS.zy ) : dFdx( grimeS.xy ), wallY = grimeN.x > grimeN.z ? dFdy( grimeS.zy ) : dFdy( grimeS.xy );
		vec2 roofX = dFdx( grimeS.xz ), roofY = dFdy( grimeS.xz );
		vec4 grain = vec4( 0.0 );
		// Nearly everywhere one of the two is enough
		if ( grimeSide > 0.0 ) grain += grimeSide * textureGrad( uGrimeGrain, grimeWall, wallX, wallY );
		if ( grimeSide < 1.0 ) grain += ( 1.0 - grimeSide ) * textureGrad( uGrimeGrain, grimeS.xz + vec2( 0.0, 0.61 ), roofX, roofY );
		grain.g = mix( 0.5, grain.g, grimeSide );
	#endif
	#ifdef GRIME_GLASS
		coat.xy *= GRIME_GLASS;
	#endif
	// Water cuts lines through dust on its way down
	float ran = smoothstep( 0.52, 0.74, grain.g ) * coat.b;
	float dust = 1.0 - exp( - coat.r * coat.r * ( 0.35 + 1.5 * grain.r + 0.5 * grain.a ) * 1.7 );
	dust *= ( 1.0 - 0.85 * ran ) * ( 1.0 - 0.55 * coat.b );
	// Mud sits in splashes with an edge. More of it: more of them, until they run into each other
	float pile = 0.56 * grain.b + 0.42 * grain.r + 0.34 * ( grain.a - 0.5 ) + 0.4 * ( grain.g - 0.5 ) * ( 0.4 + coat.a );
	float line = 1.02 - 0.95 * pow( coat.g, 0.7 );
	float mud = smoothstep( line - 0.06, line + 0.2, pile );
	float thick = clamp( ( pile - line ) * 2.6, 0.0, 1.0 ) * mud;
	// Around the splashes a thin brown film
	dust = max( dust, coat.g * ( 0.4 + 0.7 * grain.r ) * ( 0.7 + 0.6 * grain.a ) );
	grimeHides = 1.0 - ( 1.0 - dust * 0.86 ) * ( 1.0 - mud );
	vec3 dirt = mix( mix( uGrimeDust, uGrimeMud, clamp( coat.g * 2.0 - coat.r, 0.0, 0.85 ) ), uGrimeMud * ( 0.8 + 0.4 * grain.a ), mud );
	// It dries from the thin edges inwards, and gets lighter
	float damp = clamp( coat.a * 1.5 - 0.5 + 0.5 * thick, 0.0, 1.0 ) * step( 0.01, coat.a );
	dirt *= mix( 1.45, 0.62, max( damp, coat.b * 0.8 ) );
	diffuseColor.rgb = mix( diffuseColor.rgb, dirt, grimeHides );
	roughnessFactor = mix( roughnessFactor, mix( 0.95, 0.26 + 0.2 * grain.a, max( damp * mud, coat.b * 0.7 ) ), grimeHides );
	metalnessFactor *= 1.0 - grimeHides;
	totalEmissiveRadiance *= 1.0 - 0.75 * grimeHides;
	// Drops and runs on what is still clean
	float bead = coat.b * smoothstep( 0.55, 0.8, max( grain.b * 0.9, grain.g ) ) * ( 1.0 - mud );
	roughnessFactor = mix( roughnessFactor, 0.07, bead * 0.8 );
	grimeWet = vec2( coat.b, bead );
	#ifndef GRIME_GLASS
		float high = ( thick * 0.004 + mud * 0.0014 + bead * 0.0009 ) / ( 1.0 + 0.02 * dot( vViewPosition, vViewPosition ) );
		vec3 sx = dFdx( vViewPosition ), sy = dFdy( vViewPosition ), r1 = cross( sy, normal ), r2 = cross( normal, sx );
		float det = dot( sx, r1 );
		vec3 up = sign( det ) * ( dFdx( high ) * r1 + dFdy( high ) * r2 );
		normal = normalize( max( abs( det ), 1e-9 ) * normal + up );
	#endif
}
`;

/** After the material is known: dirt has no lacquer */
const COAT = /* glsl */ `
#ifdef USE_CLEARCOAT
	material.clearcoat *= 1.0 - grimeHides;
	material.clearcoatRoughness = mix( material.clearcoatRoughness, 0.03, grimeWet.y );
#endif
`;

/** The pattern of the dirt: four layers that repeat without a seam, the same for every car */
function grainTexture(size: number) {
  const field = (salt: number, nx: number, ny: number) => {
    const at = (i: number, j: number) => chance(((i % nx) + nx) % nx, ((j % ny) + ny) % ny, salt);
    return (u: number, v: number) => {
      const x = u * nx, y = v * ny, i = Math.floor(x), j = Math.floor(y);
      const [a, b] = [x - i, y - j].map((t) => t * t * (3 - 2 * t));
      return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
    };
  };
  const blotch = [[3, 0.42], [7, 0.27], [17, 0.19], [41, 0.12]].map(([n, w], k) => ({ f: field(11 + k, n, n), w }));
  const runs = [field(21, 46, 3), field(22, 90, 5), field(23, 9, 2)];
  const wobble = field(31, 5, 9);
  const fine = [field(41, 64, 64), field(42, 120, 120)];
  const data = new Uint8Array(size * size * 4);
  // Splashes: many small, few large, each drawn out a little downwards
  const spots = new Float32Array(size * size);
  const next = stream('splashes');
  for (let n = 0; n < 2600; n++) {
    const x = next() * size, y = next() * size, r = (0.0022 + 0.026 * next() ** 7) * size, long = 1 + 0.7 * next(), full = 0.55 + 0.45 * next(), turn = next() * 6.283;
    for (let j = -Math.ceil(r * long); j <= r * long; j++) for (let i = -Math.ceil(r); i <= r; i++) {
      const a = Math.atan2(j, i), rim = r * (1 + 0.16 * Math.sin(a * 5 + turn) + 0.1 * Math.sin(a * 9 - turn));
      const d = Math.hypot(i, j / long) / rim;
      if (d >= 1) continue;
      const k = ((Math.floor(y + j) + size) % size) * size + ((Math.floor(x + i) + size) % size);
      spots[k] = Math.max(spots[k], full * (1 - d * d) ** 0.6);
    }
  }
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const u = i / size, v = j / size, k = (j * size + i) * 4;
    let b = 0;
    for (const { f, w } of blotch) b += f(u, v) * w;
    const w = u + (wobble(u, v) - 0.5) * 0.03;
    const run = (runs[0](w, v) * 0.6 + runs[1](w, v) * 0.4) * (0.55 + 0.75 * runs[2](u, v));
    data[k] = clamp((b - 0.24) * 1.9, 0, 1) * 255;
    data[k + 1] = clamp(run * 1.25, 0, 1) * 255;
    data[k + 2] = spots[j * size + i] * 255;
    data[k + 3] = (fine[0](u, v) * 0.5 + fine[1](u, v) * 0.5) * 255;
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** What goes on around the car, for the dirt it picks up */
export interface Surroundings {
  /** How wet the ground is, 0..1 */
  wet: number;
  /** How hard it rains, 0..1 */
  rain: number;
  /** Depth of the puddle each tyre stands in, m */
  puddles: ArrayLike<number>;
  /** How far the car is under water, m */
  depth: number;
  soil(x: number, z: number, kind: string, out: Soil): Soil;
}

/**
 * The dirt on the car. A coarse map of its outside, spread out from its middle, remembers for each spot how much dust,
 * mud and water there is and how damp the mud still is. Tyres and rain change it bit by bit; it stays until it is washed off.
 */
export class Grime {
  readonly size: number;
  /** Dust, mud, water, dampness of the mud, for each spot, 0..1 */
  readonly coat: Float32Array;
  /** The same for each wheel */
  readonly wheels = [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, 0));
  /** What the ground touches of each tyre: dust and mud on its middle, dust and mud on its shoulders, 0..1 */
  readonly treads = [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, 0));
  /** Where each spot is from the middle of the car, m, and how far it faces up */
  private readonly spot: Float32Array;
  /** Around the spots of each tile of the map, from where to where: most splashes reach but a few of them */
  private readonly tiles: Float32Array;
  /** What dust in the wake settles on, and what falls from above */
  private readonly wake: Float32Array;
  private readonly bytes: Uint8Array;
  private readonly map: THREE.DataTexture;
  private readonly grain: THREE.DataTexture;
  private readonly uniforms;
  private readonly soil = createSoil();
  private readonly due = [0, 0, 0, 0];
  private slice = 0;
  private since = 0;
  private dusty = 0;
  private spray = 0;
  private touched = true;
  /** Something landed on it since the last round, and something looks different since the last upload */
  private struck = false;
  private changed = false;
  /** All that lies on it, as counted in the last round */
  private heap = 0;

  constructor(model: Pick<CarModel, 'root' | 'interior' | 'glazing' | 'wheelMaterials'>, size: number) {
    this.size = size;
    const n = size * size;
    this.coat = new Float32Array(n * PARTS);
    this.spot = new Float32Array(n * PARTS);
    this.wake = new Float32Array(n);
    this.bytes = new Uint8Array(n * PARTS);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      // The map is an octahedron unfolded: its middle looks up, its corners down
      let x = ((i + 0.5) / size) * 2 - 1, z = ((j + 0.5) / size) * 2 - 1;
      const y = 1 - Math.abs(x) - Math.abs(z);
      if (y < 0) [x, z] = [(1 - Math.abs(z)) * Math.sign(x), (1 - Math.abs(x)) * Math.sign(z)];
      const far = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)), k = j * size + i;
      const [qx, qy, qz] = [x / far, y / far, z / far];
      this.spot.set([qx * HALF.x, qy * HALF.y, qz * HALF.z, smoothstep(0.55, 1, qy)], k * PARTS);
      const low = smoothstep(0.75, -0.8, qy);
      // The air behind the car turns and lays it on the tail; along the sides there is more the further back
      this.wake[k] = 0.09 + 0.95 * smoothstep(-0.75, -1, qz) + smoothstep(0.7, 1, Math.abs(qx)) * low * (0.3 + 0.4 * smoothstep(1, -1, qz)) + 0.12 * smoothstep(0.8, 1, qy);
    }
    const across = Math.ceil(size / TILE);
    this.tiles = new Float32Array(across * across * 6);
    for (let c = 0; c < this.tiles.length; c++) this.tiles[c] = c % 6 < 3 ? Infinity : -Infinity;
    for (let k = 0; k < n; k++) for (let c = 0, o = 6 * (Math.floor(Math.floor(k / size) / TILE) * across + Math.floor((k % size) / TILE)); c < 3; c++, o++) {
      this.tiles[o] = Math.min(this.tiles[o], this.spot[k * PARTS + c]);
      this.tiles[o + 3] = Math.max(this.tiles[o + 3], this.spot[k * PARTS + c]);
    }
    this.map = new THREE.DataTexture(this.bytes, size, size);
    this.map.magFilter = this.map.minFilter = THREE.LinearFilter;
    this.map.needsUpdate = true;
    this.grain = grainTexture(256);
    this.uniforms = {
      uGrimeMap: { value: this.map }, uGrimeGrain: { value: this.grain }, uGrimeAt: { value: new THREE.Vector3() }, uGrimeTurn: { value: new THREE.Matrix3() },
      uGrimeDust: { value: new THREE.Color(0.42, 0.31, 0.19) }, uGrimeMud: { value: new THREE.Color(0.13, 0.085, 0.045) },
      uGrimeMean: { value: new THREE.Vector4(0, 0, 0, 0) }, uGrimeOn: { value: 0 }, uGrimeWheels: { value: this.wheels },
      uGrimeTreads: { value: this.treads }, uGrimeTyres: { value: [new THREE.Vector3(0.33, 0.12, 0), new THREE.Vector3(0.33, 0.12, 0)] },
    };
    sameForAll(this.uniforms);
    this.wear(model);
  }

  /** Every material of the outside gets its coat; the cockpit stays clean */
  private wear(model: Pick<CarModel, 'root' | 'interior' | 'glazing' | 'wheelMaterials'>) {
    const panes = new Map(model.glazing.panes.map((p, i) => [p.outside as THREE.Material, i]));
    const wheels = new Set<THREE.Material>(Object.values(model.wheelMaterials));
    const visit = (o: THREE.Object3D) => {
      if (o === model.interior.group) return;
      const { material } = o as THREE.Mesh;
      for (const mat of material ? [material].flat() : []) {
        if (!(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) continue;
        const pane = panes.get(mat);
        if (pane === undefined && mat.transparent) continue;
        // The wipers keep most of the windscreen clear
        this.dress(mat as THREE.MeshStandardMaterial, pane === undefined ? 0 : pane ? 0.75 : 0.34, wheels.has(mat), mat === model.wheelMaterials.rubber);
      }
      o.children.forEach(visit);
    };
    visit(model.root);
  }

  private dress(mat: THREE.MeshStandardMaterial, glass: number, wheel: boolean, tyre: boolean) {
    const defines = wheel ? `#define GRIME_WHEEL\n${tyre ? '#define GRIME_TYRE\n' : ''}` : glass ? `#define GRIME_GLASS ${glass.toFixed(2)}\n` : '';
    chainOnBeforeCompile(mat, `grime-${tyre ? 'tyre' : wheel ? 'wheel' : glass}`, (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      if (wheel) {
        shader.vertexShader = `varying vec3 vGrimeAt;\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\n	vGrimeAt = position;');
      }
      shader.fragmentShader = defines + shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${PARS}`)
        .replace('#include <lights_physical_fragment>', `${LOOK}\n#include <lights_physical_fragment>\n${COAT}`);
      // On glass it also hides what is behind
      if (glass) shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', 'diffuseColor.a = mix( diffuseColor.a, 1.0 - glassHole, grimeHides );\n#include <opaque_fragment>');
    });
  }

  /** As it comes from the wash */
  clean() {
    this.coat.fill(0);
    this.bytes.fill(0);
    for (const w of [...this.wheels, ...this.treads]) w.set(0, 0, 0, 0);
    this.uniforms.uGrimeMean.value.set(0, 0, 0, 0);
    this.due.fill(0);
    this.dusty = this.spray = 0;
    this.struck = false;
    this.heap = 0;
    this.uniforms.uGrimeOn.value = 0;
    this.map.needsUpdate = true;
  }

  /** Something wet lands on it. All in m from the middle of the car. @param mud 0: clear water, which washes @param drawn how much further the wind takes it along the car than across */
  splash(x: number, y: number, z: number, wide: number, mud: number, drawn = 1) {
    const { coat, spot, tiles, size } = this, across = Math.ceil(size / TILE);
    this.struck = true;
    for (let o = 0, t = 0; o < tiles.length; o += 6, t++) {
      const a = Math.max(tiles[o] - x, x - tiles[o + 3], 0), b = Math.max(tiles[o + 1] - y, y - tiles[o + 4], 0), c = Math.max(tiles[o + 2] - z, z - tiles[o + 5], 0) / drawn;
      if (a * a + b * b + c * c >= wide * wide) continue;
      const left = (t % across) * TILE, top = Math.floor(t / across) * TILE;
      for (let j = top, down = Math.min(top + TILE, size); j < down; j++) for (let k = (j * size + left) * PARTS, end = (j * size + Math.min(left + TILE, size)) * PARTS; k < end; k += PARTS) {
        const d = ((spot[k] - x) ** 2 + (spot[k + 1] - y) ** 2 + ((spot[k + 2] - z) / drawn) ** 2) / (wide * wide);
        if (d >= 1) continue;
        const share = (1 - d) * (1 - d);
        if (mud > 0) {
          coat[k + 1] = Math.min(1, coat[k + 1] + share * mud);
          coat[k + 3] = Math.max(coat[k + 3], Math.min(1, share * 2));
        } else {
          coat[k + 2] = Math.min(1, coat[k + 2] + share);
          coat[k] *= 1 - 0.4 * share;
          coat[k + 1] *= 1 - 0.12 * share;
        }
      }
    }
  }

  /** With each step of the car */
  tick(dt: number, car: Vehicle, around: Surroundings) {
    const { wet, rain, puddles } = around;
    const { cgHeight } = car.spec;
    const pace = clamp(car.speed / 26, 0, 1.3), dry = 1 - smoothstep(0.12, 0.5, wet);
    const way = Math.sign(car.forwardSpeed || 1);
    let loud = 0, spray = 0;
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i], own = this.wheels[i];
      if (car.damage.wheels[i].lost) continue;
      const depth = puddles[i] ?? 0;
      const { radius, width, tread } = w.axle.tire;
      this.uniforms.uGrimeTyres.value[w.axle.z > 0 ? 0 : 1].set(radius, width / 2, tread > 0 ? 1 : 0);
      const earth = w.onGround && (w.groundKind === 'dirt' || w.surface === 'grass');
      const slip = clamp((w.tire.slideSpeed - 0.8) / 6, 0, 1), rolls = Math.min(1, Math.abs(car.wheelSpeed(i) * w.tire.radius) / 14);
      if (earth && (rolls > 0.05 || slip > 0)) {
        around.soil(w.contact.x, w.contact.z, w.groundKind === 'dirt' ? 'dirt' : 'grass', this.soil);
        const { uGrimeDust: { value: dust }, uGrimeMud: { value: mud } } = this.uniforms;
        const { colour, sand } = this.soil;
        // What is ground to dust is paler than the ground; mud is darker, but for sand
        const k = dt * 0.12 * (rolls + slip), pale = w.groundKind === 'dirt' ? 0.95 : 0.75 + 0.3 * sand;
        dust.r += (colour.r * pale + 0.06 - dust.r) * k;
        dust.g += (colour.g * pale + 0.05 - dust.g) * k;
        dust.b += (colour.b * pale + 0.035 - dust.b) * k;
        const dark = 0.36 + 0.24 * sand;
        mud.r += (colour.r * dark + 0.03 - mud.r) * k;
        mud.g += (colour.g * dark + 0.018 - mud.g) * k;
        mud.b += (colour.b * dark + 0.01 - mud.b) * k;
        const thrown = (0.16 * rolls + slip) * (w.groundKind === 'dirt' ? 1 : 0.75 + 0.5 * sand);
        loud += thrown * (0.25 + pace) * dry;
        own.x = Math.min(1, own.x + dt * thrown * dry * 0.16);
        // Mud needs water in the ground
        const soggy = Math.max(smoothstep(0.15, 0.7, wet), depth > 0.004 ? 0.8 : 0);
        const much = soggy * (0.5 * rolls * pace + slip) * (0.4 + 0.6 * rolls);
        own.y = Math.min(1, own.y + dt * much * 0.5);
        own.w = Math.max(own.w, soggy);
        this.due[i] = Math.min(this.due[i] + dt * 26 * much, 4);
        const { side } = w, x = side * w.axle.halfTrack, { z } = w.axle;
        for (; this.due[i] >= 1; this.due[i]--) {
          const up = Math.random() ** 1.9, low = 0.14 - cgHeight + up * (0.75 + 0.35 * pace);
          // Off the front wheels along the flank, off the rear ones up the tail, some of it over the arch
          const back = Math.random();
          if (z > 0 || Math.random() < 0.4) this.splash(side * HALF.x, low, z - way * (0.28 + back * (z > 0 ? 1.7 : 0.6)), 0.05 + 0.17 * Math.random() ** 2, 0.22 + 0.4 * Math.random(), 1 + 1.6 * pace);
          else this.splash(x + (Math.random() - 0.5) * 0.7, low + 0.1, -HALF.z * way, 0.06 + 0.2 * Math.random() ** 2, 0.2 + 0.4 * Math.random());
        }
      } else {
        this.due[i] = 0;
        // On a road it is shaken and worn off
        const off = Math.exp(-dt * rolls * (0.02 + 0.12 * wet));
        own.x *= off;
        own.y *= off;
      }
      this.trample(i, dt, car, earth, wet, depth);
      if (depth > 0.004) {
        own.x *= 1 - Math.min(1, dt * 3);
        own.z = 1;
        spray += Math.min(1, depth / 0.03) * pace;
        // A wing of water runs over the flank behind it; from a hole in a track it is brown
        if (Math.random() < dt * 14 * pace) this.splash(w.side * HALF.x, 0.1 - cgHeight + 0.5 * Math.random(), w.axle.z - way * Math.random(), 0.18 + 0.25 * Math.random(), earth ? 0.12 : 0);
      }
      own.z += (Math.max(rain, wet > 0.3 ? 0.7 * rolls : 0) - own.z) * Math.min(1, dt * 0.4);
      own.w = Math.max(0, own.w - dt * 0.03 * (1 - rain));
      if (wet > 0.3) spray += 0.18 * wet * pace;
    }
    this.dusty += (loud / 4 - this.dusty) * Math.min(1, dt * 3);
    this.spray += (Math.min(1, spray) - this.spray) * Math.min(1, dt * 3);
    this.since += dt;
    if (this.slice === 0) {
      this.touched = this.dusty > 0.002 || rain > 0 || around.depth > 0 || this.spray > 0.01 || this.heap > 0 || this.struck;
      this.struck = false;
      this.heap = 0;
      if (!this.touched) this.uniforms.uGrimeMean.value.set(0, 0, 0, 0);
    }
    if (this.touched) this.settle(this.since, rain, around.depth, cgHeight);
    this.slice = (this.slice + 1) % SLICES;
    if (this.slice) return;
    this.since = 0;
    if (this.changed) this.map.needsUpdate = true;
    this.changed = false;
    this.uniforms.uGrimeOn.value = this.touched || this.wheels.some((w) => w.x + w.y + w.z > 0.004) || this.treads.some((t) => t.x + t.y + t.z + t.w > 0.004) ? 1 : 0;
  }

  /** The tread takes on the ground it rolls over within a few turns, and a road wears it off again: slowly rolling, soon sliding */
  private trample(i: number, dt: number, car: Vehicle, earth: boolean, wet: number, depth: number) {
    const w = car.wheels[i], t = this.treads[i];
    const spins = Math.abs(car.wheelSpeed(i) * w.tire.radius);
    // What is thick does not hold on against its own weight at speed
    const thick = dt * 0.9 * Math.min(4, (spins / 18) ** 2);
    if (t.y > 0.4) t.y -= (t.y - 0.4) * Math.min(1, thick);
    if (t.w > 0.4) t.w -= (t.w - 0.4) * Math.min(1, thick * 0.6);
    if (!w.onGround || w.load <= 0) return;
    const rolled = Math.sqrt(car.velocity.x ** 2 + car.velocity.z ** 2) * dt, slid = w.tire.slideSpeed * dt;
    if (earth) {
      const soggy = Math.max(smoothstep(0.15, 0.7, wet), depth > 0.004 ? 0.8 : 0), much = 1 - Math.exp(-(rolled + 2 * slid) / COVERED);
      const dust = (w.groundKind === 'dirt' ? 0.95 : 0.6) * (1 - soggy);
      t.x += (dust - t.x) * much; t.z += (dust - t.z) * much;
      t.y += (Math.max(t.y, 0.95 * soggy) - t.y) * much; t.w += (Math.max(t.w, soggy) - t.w) * much;
      return;
    }
    const press = clamp(w.load / w.sprungLoad, 0.3, 2.5);
    // Water on the road loosens it
    const worn = press * (rolled / ROLLED + slid / SLID) * (1 + 1.5 * wet) + (depth > 0.004 ? rolled / 60 : 0);
    const middle = Math.exp(-worn), shoulder = Math.exp(-worn * (0.3 + 0.5 * clamp(w.tire.slideSpeed / 4, 0, 1)));
    t.x *= middle; t.y *= middle;
    t.z *= shoulder; t.w *= shoulder;
    // Nothing that anybody could see
    if (t.x + t.y + t.z + t.w < 0.004) t.set(0, 0, 0, 0);
  }

  /** One slice of the coat, as it changes over all of the slices together */
  private settle(step: number, rain: number, depth: number, cgHeight: number) {
    const { coat, spot, wake, bytes, size, slice, dusty, spray } = this;
    // The first slices know only part of the time that a round takes
    const dt = (step * SLICES) / (slice + 1), mean = this.uniforms.uGrimeMean.value;
    const from = Math.floor((size * slice) / SLICES) * size * PARTS, to = Math.floor((size * (slice + 1)) / SLICES) * size * PARTS;
    // In dry weather nothing is washed off, and most of the sums are about nothing
    const pouring = rain > 0 || spray > 0 || depth > 0;
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let k = from; k < to; k += PARTS) {
      const all = wake[k / PARTS];
      let dust = coat[k], mud = coat[k + 1], water = coat[k + 2], damp = coat[k + 3];
      if (!pouring && mud === 0 && water === 0 && damp === 0) {
        // Nothing but dust there, as nearly everywhere: the other three are 0 already and stay so
        dust += (1 - dust) * dusty * all * 0.09 * dt;
        if (dust < 1e-3) dust = 0;
        coat[k] = dust;
        const byte = Math.floor(coat[k] * 255);
        if (bytes[k] !== byte) { bytes[k] = byte; this.changed = true; }
        s0 += dust;
        continue;
      }
      dust += (1 - dust) * dusty * all * 0.09 * dt;
      let goal = 0;
      if (pouring) {
        const up = spot[k + 3], y = spot[k + 1] + cgHeight, low = clamp(1 - y / 0.7, 0, 1);
        const pours = Math.min(1, rain * (0.55 + 0.45 * up) + spray * (low * 0.8 + 0.5 * all));
        const drowned = depth > 0 && y < depth ? 1 : 0;
        goal = Math.max(pours, drowned);
        water += (goal - water) * Math.min(1, dt * (goal > water ? 0.5 + 8 * drowned : 0.045));
        dust *= Math.exp(-dt * (0.09 * water * pours + 1.2 * drowned));
        mud *= Math.exp(-dt * (0.012 * rain * (0.5 + up) + 0.1 * drowned));
      } else if (water > 0) water -= water * Math.min(1, dt * 0.045);
      damp = clamp(damp + dt * (goal * 0.6 - 0.03), 0, 1);
      if (dust < 1e-3) dust = 0;
      if (mud < 1e-3) mud = 0;
      if (water < 2e-3) water = 0;
      coat[k] = dust; coat[k + 1] = mud; coat[k + 2] = water; coat[k + 3] = mud ? damp : 0;
      for (let c = 0; c < PARTS; c++) {
        const byte = Math.floor(coat[k + c] * 255);
        if (bytes[k + c] === byte) continue;
        bytes[k + c] = byte;
        this.changed = true;
      }
      s0 += dust; s1 += mud; s2 += water; s3 += coat[k + 3];
    }
    this.heap += s0 + s1 + s2;
    const many = Math.max((to - from) / PARTS, 1);
    mean.x += (s0 / many - mean.x) / SLICES;
    mean.y += (s1 / many - mean.y) / SLICES;
    mean.z += (s2 / many - mean.z) / SLICES;
    mean.w += (s3 / many - mean.w) / SLICES;
  }

  /** Where the car is in the picture about to be drawn */
  update(car: Vehicle, sink: number) {
    const { uGrimeAt: { value: at }, uGrimeTurn: { value: turn } } = this.uniforms;
    at.copy(car.position);
    at.y -= sink;
    const { x, y, z, w } = car.orientation;
    turn.set(
      1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
      2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
      2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    );
  }

  dispose() {
    this.map.dispose();
    this.grain.dispose();
  }
}
