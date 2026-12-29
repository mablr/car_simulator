import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { clamp, smoothstep } from '../physics/util';
import { CLIMATE } from './climate';
import { CAR_SHADE } from './photo';
import { chainOnBeforeCompile } from './shaders';

const SIZE = 128;

let sharedPuffTexture: THREE.DataTexture | undefined;

/** Four organic domain-warped puffs side by side: billowing normals (RG), curling wisp density (B), soft optical thickness (A) */
function puffs() {
  if (sharedPuffTexture) return sharedPuffTexture;
  const data = new Uint8Array(SIZE * 4 * SIZE * 4);
  const hash = (x: number, y: number, s: number) => Math.abs((Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453) % 1);
  const noise = (x: number, y: number, s: number) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const u = smoothstep(0, 1, x - i);
    const v = smoothstep(0, 1, y - j);
    return (hash(i, j, s) * (1 - u) + hash(i + 1, j, s) * u) * (1 - v) + (hash(i, j + 1, s) * (1 - u) + hash(i + 1, j + 1, s) * u) * v;
  };
  const fbmBillow = (x: number, y: number, seed: number) => {
    let n = 0;
    for (let o = 0, a = 0.5, f = 2.1; o < 5; o++, a *= 0.5, f *= 2.08) {
      n += a * (1 - Math.abs(2 * noise(x * f + 9.3, y * f + 9.7, seed + o) - 1));
    }
    return n;
  };
  const thick = new Float32Array(SIZE * SIZE);
  const wisp = new Float32Array(SIZE * SIZE);
  const at = (x: number, y: number) => thick[clamp(y, 0, SIZE - 1) * SIZE + clamp(x, 0, SIZE - 1)];
  const invSize = 2 / SIZE;
  for (let t = 0; t < 4; t++) {
    for (let y = 0; y < SIZE; y++) {
      const py = (y + 0.5) * invSize - 1;
      for (let x = 0; x < SIZE; x++) {
        const px = (x + 0.5) * invSize - 1;
        // Domain-warped curling eddies break any circular silhouette into organic billowing smoke/dust lobes
        const wx = (noise(px * 2.4 + 4.1, py * 2.4 + 7.3, t * 11 + 1) - 0.5) * 0.42;
        const wy = (noise(px * 2.4 + 8.7, py * 2.4 + 2.9, t * 11 + 2) - 0.5) * 0.42;
        const qx = px + wx;
        const qy = py + wy;
        const n = fbmBillow(qx, qy, t * 7);
        const fine = fbmBillow(qx * 1.9 + 3.2, qy * 1.9 - 1.7, t * 7 + 31);
        // Smooth radial falloff modulated by domain-warped curl so outer edges dissolve organically
        const dist = Math.hypot(px + wx * 0.45, py + wy * 0.45);
        const radial = clamp(1 - dist, 0, 1);
        const softRadial = radial * radial * (3 - 2 * radial);
        const body = clamp(n * 1.42 - 0.18 + 0.42 * softRadial, 0, 1);
        thick[y * SIZE + x] = clamp(softRadial * 1.55, 0, 1) * body;
        wisp[y * SIZE + x] = clamp(fine * 1.25 - 0.15 + 0.25 * n, 0, 1);
      }
    }
    for (let y = 0; y < SIZE; y++) {
      const py = (y + 0.5) * invSize - 1;
      for (let x = 0; x < SIZE; x++) {
        const px = (x + 0.5) * invSize - 1;
        const k = (y * SIZE * 4 + t * SIZE + x) * 4;
        // Round as a whole, and billowing in the small with crisp local curl relief
        data[k] = clamp(px * 0.55 - (at(x + 2, y) - at(x - 2, y)) * 1.85, -1, 1) * 127 + 128;
        data[k + 1] = clamp(py * 0.55 - (at(x, y + 2) - at(x, y - 2)) * 1.85, -1, 1) * 127 + 128;
        data[k + 2] = wisp[y * SIZE + x] * 255;
        data[k + 3] = at(x, y) * 255;
      }
    }
  }
  const texture = new THREE.DataTexture(data, SIZE * 4, SIZE);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  sharedPuffTexture = texture;
  return texture;
}

interface Puff {
  p: THREE.Vector3;
  v: THREE.Vector3;
  age: number;
  life: number;
  from: number;
  to: number;
  size: number;
  alpha: number;
  heat: number;
  seed: number;
  spinBase: number;
  spinRate: number;
  quad: number;
  floor: number;
  /** Made by this car just now: it is behind the body, not in its way, s */
  own: number;
  r: number;
  g: number;
  b: number;
  /** Squared distance from the camera */
  far: number;
}
const byFar = (a: Puff, b: Puff) => b.far - a.far;
type Tint = readonly [number, number, number];
/** Cool blue-grey vulcanized tire smoke */
const RUBBER_SMOKE: Tint = [0.58, 0.61, 0.67];
const STEAM: Tint = [0.95, 0.96, 0.98];
const BURNT: Tint = [0.13, 0.13, 0.14];
export const DUST: Tint = [0.52, 0.47, 0.4];
/** Earthy-olive grass/turf kickup */
const TURF_DUST: Tint = [0.42, 0.44, 0.28];
/** Fine bits of straw */
export const CHAFF: Tint = [0.72, 0.6, 0.36];
/** Warm sunlit Portuguese golden-ochre gravel dust (#c9a675 / #b48d59 sunlit linear range) */
export const GRAVEL_DUST: Tint = [0.66, 0.49, 0.28];
const GRAVEL_DUST_DEEP: Tint = [0.53, 0.34, 0.16];
/** Crisp silvery-white fine water mist thrown by tires on wet asphalt */
const MIST: Tint = [0.75, 0.80, 0.86];
const MUDDY_MIST: Tint = [0.6, 0.52, 0.43];
const about = (spread: number) => (Math.random() - 0.5) * spread;

/**
 * Smoke from sliding tyres, steam from a holed radiator, and dust. The air it hangs in moves with the car:
 * pushed aside by the nose, dragged along and stirred up behind the tail.
 */
export class Smoke {
  readonly mesh: THREE.Mesh;
  private readonly puffs: Puff[];
  private readonly live: Puff[] = [];
  private readonly at: THREE.InstancedBufferAttribute;
  private readonly look: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly atArr: Float32Array;
  private readonly lookArr: Float32Array;
  private readonly tintArr: Float32Array;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly due = [0, 0, 0, 0];
  private readonly prevGround = [true, true, true, true];
  private steamDue = 0;
  /** How wet the ground is, 0..1: no dust, hardly any smoke, but spray */
  wet = 0;
  private next = 0;
  private readonly pos = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly nose = new THREE.Vector3();
  private readonly probe = new THREE.Vector3(0, 0.3, 1.9);
  private readonly dustTint: [number, number, number] = [GRAVEL_DUST[0], GRAVEL_DUST[1], GRAVEL_DUST[2]];
  private readonly turfTint: [number, number, number] = [TURF_DUST[0], TURF_DUST[1], TURF_DUST[2]];
  private readonly mistTint: [number, number, number] = [MIST[0], MIST[1], MIST[2]];

  /** @param shadows whether the smoke lies in the shade of things */
  constructor(private readonly heightAt: (x: number, z: number) => number, private readonly max: number, shadows: boolean) {
    this.puffs = Array.from({ length: max }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), age: 1, life: 0, from: 0, to: 0, size: 0, alpha: 0, heat: 0, seed: 0, spinBase: 0, spinRate: 0, quad: 0, floor: 0, own: 0, r: 1, g: 1, b: 1, far: 0 }));
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2);
    geo.index = quad.index;
    geo.setAttribute('position', quad.attributes.position);
    geo.setAttribute('normal', quad.attributes.normal);
    const attribute = (name: string) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    this.at = attribute('puffAt');
    this.look = attribute('puffLook');
    this.tint = attribute('puffTint');
    this.atArr = this.at.array as Float32Array;
    this.lookArr = this.look.array as Float32Array;
    this.tintArr = this.tint.array as Float32Array;
    this.geo = geo;
    geo.instanceCount = 0;
    const material = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false });
    const map = { value: puffs() };
    const u = CLIMATE;
    chainOnBeforeCompile(material, 'smoke', (shader) => {
      shader.uniforms.uPuffs = map;
      shader.uniforms.uCarShade = CAR_SHADE;
      shader.uniforms.uSmokeSun = u.uSkySun;
      shader.uniforms.uSmokeGlow = u.uSkyGlow;
      shader.uniforms.uSmokeSunLight = u.uSunLight;
      shader.uniforms.uSmokeHorizon = u.uSkyHorizon;
      shader.uniforms.uSmokeNight = u.uNight;
      shader.uniforms.uSmokeWet = u.uWet;
      shader.uniforms.uSmokeFlash = u.uFlash;
      shader.uniforms.uSmokeBeamAt = u.uBeamAt;
      shader.uniforms.uSmokeBeamTurn = u.uBeamTurn;
      shader.uniforms.uSmokeBeam = u.uBeam;
      shader.vertexShader = /* glsl */ `attribute vec4 puffAt;
attribute vec4 puffLook;
attribute vec4 puffTint;
varying vec3 vPuffAt;
varying vec2 vPuffUv;
varying vec4 vPuffLook;
varying vec4 vPuffTint;
${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
	float turnCos = cos( puffLook.x ), turnSin = sin( puffLook.x );
	vec2 turned = mat2( turnCos, turnSin, -turnSin, turnCos ) * position.xy * puffAt.w;
	vec3 transformed = puffAt.xyz
		+ vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] ) * turned.x
		+ vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] ) * turned.y;
	vPuffAt = transformed;
	vPuffUv = vec2( ( puffLook.w + 0.01 + 0.98 * ( position.x * 0.5 + 0.5 ) ) * 0.25, position.y * 0.5 + 0.5 );
	// Its turn goes along as cosine and sine
	vPuffLook = vec4( turnCos, puffLook.yz, turnSin );
	vPuffTint = puffTint;`);
      shader.fragmentShader = /* glsl */ `uniform sampler2D uPuffs;
uniform vec4 uCarShade;
uniform vec3 uSmokeSun;
uniform vec3 uSmokeGlow;
uniform vec3 uSmokeSunLight;
uniform vec3 uSmokeHorizon;
uniform float uSmokeNight;
uniform float uSmokeWet;
uniform float uSmokeFlash;
uniform vec3 uSmokeBeamAt;
uniform mat3 uSmokeBeamTurn;
uniform vec3 uSmokeBeam;
varying vec3 vPuffAt;
varying vec2 vPuffUv;
varying vec4 vPuffLook;
varying vec4 vPuffTint;
${shader.fragmentShader}`
        .replace('#include <map_fragment>', /* glsl */ `
	vec4 puff = texture2D( uPuffs, vPuffUv );
	// Organic curling erosion: outer wisps dissolve into turbulent filaments as the plume ages
	float puffWisp = mix( puff.a, puff.a * ( 0.52 + 0.72 * puff.b ), smoothstep( 0.02, 0.42, vPuffLook.y ) );
	float cover = smoothstep( vPuffLook.y, vPuffLook.y + 0.54, puffWisp );
	float puffEdge = ( 1.0 - smoothstep( 0.16, 0.84, cover ) ) * smoothstep( 0.01, 0.24, cover );
	// Soft ground-hugging melt, car body clearance, near-lens dissolve, and chase sightline clearing
	cover *= smoothstep( 0.0, 0.28, vPuffAt.y - vPuffTint.w );
	vec2 fromCar = vPuffAt.xz - uCarShade.xz;
	vec2 carWay = vec2( sin( uCarShade.w ), cos( uCarShade.w ) );
	vec3 outside = max( vec3( abs( dot( fromCar, vec2( carWay.y, -carWay.x ) ) ) - 0.80, abs( vPuffAt.y - uCarShade.y - 0.58 ) - 0.52, abs( dot( fromCar, carWay ) ) - 2.02 ), 0.0 );
	cover *= smoothstep( 0.0, 0.32, length( outside ) );
	float camDist = distance( vPuffAt, cameraPosition );
	cover *= smoothstep( 0.6, 2.8, camDist );
	// Thin puffs crossing directly between chase camera and car tail so bumper, wheels, and tracks stay readable
	vec3 carTarget = vec3( uCarShade.x, uCarShade.y + 0.68, uCarShade.z );
	vec3 camToCar = carTarget - cameraPosition;
	float camToCarLen2 = dot( camToCar, camToCar );
	if ( camToCarLen2 > 4.0 && camToCarLen2 < 144.0 ) {
		float rayT = dot( vPuffAt - cameraPosition, camToCar ) / camToCarLen2;
		if ( rayT > 0.04 && rayT < 0.96 ) {
			vec3 closest = cameraPosition + camToCar * rayT;
			float rayPerp = length( vPuffAt - closest );
			float corridor = smoothstep( 0.04, 0.22, rayT ) * smoothstep( 0.96, 0.78, rayT );
			cover *= mix( 1.0, mix( 0.26, 1.0, smoothstep( 0.32, 1.45, rayPerp ) ), corridor );
		}
	}
	diffuseColor = vec4( vPuffTint.rgb, cover * vPuffLook.z );
	if ( diffuseColor.a < 0.004 ) discard;`)
        .replace('#include <normal_fragment_maps>', /* glsl */ `
	vec2 bulge = puff.rg * 2.0 - 1.0;
	normal = normalize( vec3( mat2( vPuffLook.x, vPuffLook.w, -vPuffLook.w, vPuffLook.x ) * bulge * 1.55, 0.62 ) );
	#if NUM_DIR_LIGHTS > 0
		// Light wraps softly through billowing curls so cores never crush to black
		normal = normalize( normal + directionalLights[ 0 ].direction * 0.34 );
	#endif`)
        .replace('#include <lights_fragment_end>', /* glsl */ `
	#include <lights_fragment_end>
	{
		// View-dependent Henyey-Greenstein forward scattering & backlit golden silver-lining
		vec3 sView = normalize( vPuffAt - cameraPosition );
		float sSunCos = dot( sView, uSmokeSun );
		float sSunUp = smoothstep( - 0.08, 0.14, uSmokeSun.y );
		// Dual-lobe HG phase (broad dust/smoke body g=0.58 + crisp forward silver-lining g=0.82)
		float hgBroad = 0.0528 / pow( max( 1.3364 - 1.16 * sSunCos, 0.08 ), 1.5 );
		float hgRim = 0.0261 / pow( max( 1.6724 - 1.64 * sSunCos, 0.06 ), 1.5 );
		float sCoolMist = smoothstep( 0.01, 0.09, vPuffTint.b - vPuffTint.r ) * smoothstep( 0.56, 0.74, vPuffTint.b );
		float sWarmDust = smoothstep( 0.08, 0.28, vPuffTint.r - vPuffTint.b );
		float sLowSun = smoothstep( 0.55, 0.03, uSmokeSun.y );
		float sThin = ( 0.34 + 0.66 * puffEdge + 0.22 * puff.b ) * ( 1.0 - 0.38 * cover );
		vec3 sSunCol = uSmokeSunLight * ( 0.58 + 0.32 * sLowSun ) + uSmokeGlow * ( 0.22 + 0.24 * sLowSun );
		// Warm golden-amber glow for backlit dust & drift smoke; crisp silvery-white for rain spray
		vec3 sDustGlow = sSunCol * mix( vec3( 1.04, 0.96, 0.84 ), vec3( 1.24, 0.88, 0.44 ), sWarmDust * 0.7 + sLowSun * 0.45 );
		vec3 sMistGlow = uSmokeHorizon * 0.72 + sSunCol * 0.45 + vec3( 0.18, 0.21, 0.24 ) * ( 1.0 - uSmokeNight );
		vec3 sScatterCol = mix( sDustGlow, sMistGlow, sCoolMist * 0.78 );
		float sPhase = min( hgBroad * 0.36 + hgRim * ( 0.18 + 0.28 * puffEdge ), 1.65 );
		reflectedLight.directDiffuse += sScatterCol * sPhase * sThin * sSunUp * ( 0.45 + 0.55 * diffuseColor.rgb );
		// Subtle sky-cool wrap lift for wet spray so mist stays luminous even under heavy overcast
		reflectedLight.indirectDiffuse += ( uSmokeHorizon * 0.42 + uSmokeFlash * 0.85 ) * sCoolMist * ( 0.45 + 0.55 * puffEdge ) * ( 1.0 - 0.6 * uSmokeNight ) * diffuseColor.rgb;
		// Red brake/taillight volumetric bounce right behind the rear wheels at dusk, night, and rain
		if ( uSmokeBeam.y > 0.02 ) {
			vec3 sOwn = ( vPuffAt - uSmokeBeamAt ) * uSmokeBeamTurn;
			vec3 sTail = sOwn - vec3( 0.0, 0.06, - uSmokeBeam.z );
			if ( sTail.z < 0.45 && sTail.z > - 9.5 && abs( sTail.x ) < 3.4 ) {
				// Dual left/right lamp lobes behind the rear corners so plumes catch rich crimson bounce
				vec2 sTailL = sTail.xz - vec2( - 0.64, 0.0 );
				vec2 sTailR = sTail.xz - vec2( 0.64, 0.0 );
				float sNear2 = min( dot( sTailL, sTailL ), dot( sTailR, sTailR ) ) + sTail.y * sTail.y * 1.4;
				float sBehind = smoothstep( 0.45, - 0.45, sTail.z ) * smoothstep( - 9.5, - 2.2, sTail.z );
				float sDuskMix = mix( 0.30, 1.05, clamp( uSmokeNight * 1.35 + uSmokeWet * 0.28, 0.0, 1.0 ) );
				float sTailGlow = uSmokeBeam.y * sDuskMix * sBehind * ( 0.55 + 0.45 * puffEdge ) / ( 0.52 + sNear2 * 0.72 );
				reflectedLight.directDiffuse += vec3( 1.25, 0.09, 0.03 ) * sTailGlow * ( 0.42 + 0.58 * diffuseColor.rgb );
			}
			// Forward headlight cone catch when driving through dust or spray at night/dusk
			if ( uSmokeBeam.x > 0.02 && sOwn.z > 0.35 && sOwn.z < 28.0 && uSmokeNight > 0.04 ) {
				float sSide = sOwn.x / sOwn.z;
				float sHigh = sOwn.y / sOwn.z;
				float sCone = exp( - sSide * sSide * 4.2 - ( sHigh + 0.04 ) * ( sHigh + 0.04 ) * 22.0 );
				float sBeamLit = uSmokeBeam.x * uSmokeNight * sCone * 9.5 / ( 4.0 + sOwn.z * sOwn.z ) * smoothstep( 0.35, 1.4, sOwn.z );
				reflectedLight.directDiffuse += vec3( 1.0, 0.92, 0.76 ) * sBeamLit * ( 0.5 + 0.5 * puffEdge ) * ( 0.4 + 0.6 * diffuseColor.rgb );
			}
		}
	}`);
    });
    this.mesh = new THREE.Mesh(geo, material);
    // Keep crisp PCF shadows on smoke on High; Low skips their overdraw
    this.mesh.receiveShadow = shadows;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
  }

  get count() {
    return this.live.length;
  }

  clear() {
    for (let i = 0; i < this.puffs.length; i++) {
      const p = this.puffs[i];
      p.age = p.life = 0;
    }
    this.live.length = 0;
    this.due[0] = this.due[1] = this.due[2] = this.due[3] = 0;
    this.prevGround[0] = this.prevGround[1] = this.prevGround[2] = this.prevGround[3] = true;
    this.steamDue = 0;
    this.geo.instanceCount = 0;
    this.at.clearUpdateRanges();
    this.look.clearUpdateRanges();
    this.tint.clearUpdateRanges();
    this.mesh.visible = false;
  }

  private emit(at: THREE.Vector3, v: THREE.Vector3, [r, g, b]: Tint, from: number, to: number, life: number, alpha: number, heat: number, own = 0) {
    const p = this.puffs[this.next];
    this.next = (this.next + 1) % this.max;
    if (p.age >= p.life) this.live.push(p);
    p.p.copy(at);
    p.v.copy(v);
    p.floor = this.heightAt(at.x, at.z);
    const seed = Math.random();
    p.age = 0;
    p.life = life;
    p.from = from;
    p.to = to;
    p.size = from;
    p.alpha = alpha;
    p.heat = heat;
    p.seed = seed;
    p.spinBase = seed * 6.283185;
    p.spinRate = (seed - 0.5) * 1.15;
    p.quad = Math.floor(seed * 3.999);
    p.own = own;
    p.r = r;
    p.g = g;
    p.b = b;
  }

  /** A cloud thrown up at once: a tyre letting go, or a wall being hit */
  burst(at: THREE.Vector3, carVelocity: THREE.Vector3, tint: Tint, strength: number) {
    const count = Math.round(Math.min(5 + 12 * strength, this.max / 8));
    for (let i = 0; i < count; i++) {
      this.vel.set(about(5), Math.random() * 2, about(5)).multiplyScalar(0.4 + strength).addScaledVector(carVelocity, 0.2);
      this.pos.set(at.x + about(0.5), at.y + 0.15 + Math.random() * 0.3, at.z + about(0.5));
      this.emit(this.pos, this.vel, tint, 0.2, 0.8 + Math.random() * 0.9 * strength, 1.2 + Math.random() * 1.4, 0.18 + 0.22 * strength, 0);
    }
  }

  private tyres(car: Vehicle, dt: number) {
    const { ahead, right, pos, vel } = this;
    const plenty = this.max / 420;
    // At a standstill the smoke billows out from under the arches. On the move it is left where it was made.
    const calm = 1 / (1 + (car.speed / 7) ** 2);
    const awd = car.spec.drive === 'awd';
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      const { tire } = w;
      const harm = car.damage.wheels[i];
      const wasGround = this.prevGround[i];
      this.prevGround[i] = w.onGround;
      if (!w.onGround || harm.lost || (harm.punctured && harm.carcass === 0)) continue;
      if (this.wet > 0.3 && this.mist(car, i, dt)) continue;
      const dirt = w.groundKind === 'dirt';
      if (dirt) {
        const landed = !wasGround && (w.travelRate > 0.45 || w.load > 3600);
        const pace = smoothstep(2.5, 16, car.speed);
        const roll = 0.40 * smoothstep(5.5, 28, car.speed);
        const slide = 0.66 * smoothstep(1.25, 8.6, tire.slideSpeed) * clamp(w.load / 2600, 0.35, 1.2) + 0.22 * car.gravelSpray;
        const thick = clamp(Math.max(roll, slide) + 0.18 * Math.min(roll, slide) + (landed ? 0.45 : 0), 0, 1);
        if (thick < 0.02) continue;
        ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
        right.set(w.side, 0, 0).applyQuaternion(car.orientation);
        const spin = car.wheelSpeed(i) * tire.radius - car.velocity.dot(ahead);
        const frontDrive = i < 2 && awd
          ? smoothstep(1.2, 6.0, Math.abs(spin)) * 0.32 + smoothstep(2.0, 7.0, tire.slideSpeed) * 0.20
          : 0;
        // Distinct per-wheel roostertails: rear wheels lead, AWD fronts stay crisp without flooding the tail
        const axleBias = i >= 2 ? 0.96 : awd ? 0.30 + frontDrive : 0.26;
        // Prevent low-speed pull-offs from stacking an opaque wall behind the bumper
        const speedSpread = 0.42 + 0.58 * pace;
        const landBoost = landed ? 2.0 * plenty : 0;
        this.due[i] = Math.min(this.due[i] + (4.5 + 16.5 * thick + 0.38 * car.speed * Math.min(1, thick * 2.5)) * axleBias * speedSpread * plenty * dt + landBoost, 4);
        for (; this.due[i] >= 1; this.due[i]--) {
          const thrown = -clamp(spin, -16, 16) * (0.14 + 0.22 * Math.random());
          // Track-aligned behind each wheel with slight outward bias so center gravel tracks & rear bumper stay visible
          pos.copy(w.contact).addScaledVector(ahead, -0.32 + about(0.16)).addScaledVector(right, about(0.15) + 0.08 + 0.08 * thick);
          pos.addScaledVector(car.velocity, -Math.random() * dt);
          pos.y += 0.11 + Math.random() * 0.13;
          vel.copy(car.velocity).multiplyScalar(0.04 + 0.16 * calm).addScaledVector(ahead, thrown * (0.35 + 0.65 * calm));
          vel.addScaledVector(right, (0.28 + Math.random() * 0.65) * calm + about(0.36) * (1 - calm));
          vel.y += 0.26 + 0.34 * thick + Math.random() * 0.38 + (landed ? 0.45 : 0);
          // Blend golden-ochre sunlit highlights with deep warm terracotta cores
          const depth = Math.random() * 0.68 + 0.32 * thick;
          this.dustTint[0] = GRAVEL_DUST[0] + (GRAVEL_DUST_DEEP[0] - GRAVEL_DUST[0]) * depth;
          this.dustTint[1] = GRAVEL_DUST[1] + (GRAVEL_DUST_DEEP[1] - GRAVEL_DUST[1]) * depth;
          this.dustTint[2] = GRAVEL_DUST[2] + (GRAVEL_DUST_DEEP[2] - GRAVEL_DUST[2]) * depth;
          this.emit(
            pos,
            vel,
            this.dustTint,
            0.18 + 0.10 * thick,
            0.62 + (0.62 + 0.54 * Math.random()) * thick * (0.55 + 0.45 * pace),
            1.35 + (1.45 + 1.0 * Math.random()) * (0.35 + 0.65 * thick),
            (0.11 + 0.14 * thick) * (0.62 + 0.38 * pace),
            0.06 + 0.10 * thick,
            0.8 * (1 - calm),
          );
        }
        continue;
      }
      const soft = w.surface === 'grass';
      if (soft) {
        // Short earthy-olive turf/soil kickup on grass slides or brisk off-road bursts
        const turfThick = clamp(0.42 * smoothstep(1.8, 8.5, tire.slideSpeed) + 0.16 * smoothstep(9, 26, car.speed), 0, 0.72);
        if (turfThick < 0.025) continue;
        this.due[i] = Math.min(this.due[i] + (7 + 26 * turfThick + 0.5 * car.speed * turfThick) * plenty * dt, 4);
        ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
        right.set(w.side, 0, 0).applyQuaternion(car.orientation);
        const spin = car.wheelSpeed(i) * tire.radius - car.velocity.dot(ahead);
        for (; this.due[i] >= 1; this.due[i]--) {
          const thrown = -clamp(spin, -12, 12) * (0.11 + 0.18 * Math.random());
          pos.copy(w.contact).addScaledVector(ahead, -0.22 + about(0.16)).addScaledVector(right, about(0.2) + 0.05);
          pos.addScaledVector(car.velocity, -Math.random() * dt);
          pos.y += 0.10 + Math.random() * 0.12;
          vel.copy(car.velocity).multiplyScalar(0.06 + 0.22 * calm).addScaledVector(ahead, thrown * (0.35 + 0.65 * calm));
          vel.addScaledVector(right, (0.28 + Math.random() * 0.75) * calm + about(0.45) * (1 - calm));
          vel.y += 0.30 + 0.35 * turfThick + Math.random() * 0.45;
          const mixEarth = Math.random() * 0.55;
          this.turfTint[0] = TURF_DUST[0] + (DUST[0] - TURF_DUST[0]) * mixEarth;
          this.turfTint[1] = TURF_DUST[1] + (DUST[1] - TURF_DUST[1]) * mixEarth;
          this.turfTint[2] = TURF_DUST[2] + (DUST[2] - TURF_DUST[2]) * mixEarth;
          this.emit(
            pos,
            vel,
            this.turfTint,
            0.18 + 0.08 * turfThick,
            0.62 + (0.48 + 0.42 * Math.random()) * turfThick,
            0.95 + (0.85 + 0.55 * Math.random()) * turfThick,
            0.17 + 0.22 * turfThick,
            0,
            0.7 * (1 - calm),
          );
        }
        continue;
      }
      // Dry asphalt slip/drift: what the slide turns into heat, W; a hot tyre smokes far more and curls upward
      const power = Math.hypot(tire.fx, tire.fy) * tire.slideSpeed;
      const hot = smoothstep(45, 120, tire.surface);
      const thick = smoothstep(2500, 17000, power) * (0.3 + 0.7 * hot) + 0.12 * smoothstep(130, 190, tire.surface);
      if (thick < 0.02) continue;
      this.due[i] = Math.min(this.due[i] + (10 + 82 * thick + 1.65 * car.speed * Math.min(1, thick * 3)) * plenty * dt, 6);
      ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
      right.set(w.side, 0, 0).applyQuaternion(car.orientation);
      const spin = car.wheelSpeed(i) * tire.radius - car.velocity.dot(ahead);
      for (; this.due[i] >= 1; this.due[i]--) {
        // The tread throws it out behind a spinning wheel, and ahead of a locked one
        const thrown = -clamp(spin, -14, 14) * (0.12 + 0.2 * Math.random());
        pos.copy(w.contact).addScaledVector(ahead, Math.sign(-spin) * 0.18 + about(0.2)).addScaledVector(right, about(0.22) + 0.06);
        pos.addScaledVector(car.velocity, -Math.random() * dt);
        pos.y += 0.12 + Math.random() * 0.14;
        vel.copy(car.velocity).multiplyScalar(0.03 + 0.25 * calm).addScaledVector(ahead, thrown * (0.35 + 0.65 * calm));
        vel.addScaledVector(right, (0.3 + Math.random() * 1.1) * calm + about(0.46) * (1 - calm));
        vel.y += 0.38 + 0.22 * thick + Math.random() * 0.85;
        this.emit(
          pos,
          vel,
          RUBBER_SMOKE,
          0.20 + 0.13 * thick,
          0.86 + (1.05 + Math.random() * 0.95) * thick,
          1.7 + 3.6 * thick * (0.6 + 0.55 * Math.random()),
          0.22 + 0.52 * thick,
          0.62 + 1.12 * thick,
          0.8 * (1 - calm),
        );
      }
    }
  }

  /** Water torn into a haze by a wheel that goes through a puddle. @param side which way is out, 1 m long */
  vapour({ x, y, z }: THREE.Vector3, going: THREE.Vector3, side: THREE.Vector3, pace: number, muddy: boolean) {
    if (Math.random() > this.max / 420) return;
    const { pos, vel } = this;
    const out = 0.5 + 2.6 * pace * Math.random();
    pos.set(x, y + 0.15 + 0.3 * Math.random(), z).addScaledVector(side, 0.15 + 0.35 * Math.random());
    vel.copy(going).multiplyScalar(0.3 + 0.3 * Math.random()).addScaledVector(side, out);
    vel.y += 0.6 + 2.4 * pace * Math.random();
    this.emit(pos, vel, muddy ? MUDDY_MIST : MIST, 0.16, 0.6 + 1.3 * pace * Math.random(), 0.6 + 0.9 * Math.random(), 0.08 + 0.13 * pace, 0, 0.3);
  }

  /** @returns whether there is nothing else to see of this wheel */
  private mist(car: Vehicle, i: number, dt: number) {
    const w = car.wheels[i];
    const wheelSpeed = Math.max(car.speed, Math.abs(car.wheelSpeed(i) * w.tire.radius));
    const speedShare = smoothstep(6.5, 34, wheelSpeed);
    const slipBoost = 0.22 * smoothstep(2.0, 9.0, w.tire.slideSpeed);
    const thick = clamp(this.wet * (speedShare + slipBoost * this.wet) * (i >= 2 ? 1.05 : 0.62) * (w.surface === 'grass' ? 0.52 : 1), 0, 1);
    if (thick < 0.02) return w.tire.surface < 90;
    const { pos, vel, right, ahead } = this;
    ahead.set(0, 0, 1).applyQuaternion(car.orientation);
    right.set(w.side, 0, 0).applyQuaternion(car.orientation);
    const way = Math.sign(car.forwardSpeed || 1);
    this.due[i] = Math.min(this.due[i] + (10 + 1.0 * wheelSpeed) * thick * (this.max / 420) * dt, 4);
    const muddy = w.groundKind === 'dirt';
    for (; this.due[i] >= 1; this.due[i]--) {
      // Crisp rooster-spray mist flung from the rear contact patch into the trailing wake
      pos.copy(w.contact).addScaledVector(ahead, -0.26 * way + about(0.14)).addScaledVector(right, about(0.18));
      pos.addScaledVector(car.velocity, -Math.random() * dt);
      pos.y += 0.16 + Math.random() * 0.20;
      vel.copy(car.velocity).multiplyScalar(0.36 + 0.16 * Math.random()).addScaledVector(right, about(1.45) + w.side * (0.22 + 0.5 * thick * Math.random()));
      vel.y += 0.58 + (0.032 * wheelSpeed + 0.45 * thick) * Math.random();
      if (muddy) {
        const m = 0.55 + 0.35 * Math.random();
        this.mistTint[0] = MIST[0] + (MUDDY_MIST[0] - MIST[0]) * m;
        this.mistTint[1] = MIST[1] + (MUDDY_MIST[1] - MIST[1]) * m;
        this.mistTint[2] = MIST[2] + (MUDDY_MIST[2] - MIST[2]) * m;
      }
      this.emit(
        pos,
        vel,
        muddy ? this.mistTint : MIST,
        0.20 + 0.06 * thick,
        0.92 + (1.15 + 0.5 * Math.random()) * thick,
        0.65 + 0.78 * Math.random(),
        0.11 + 0.22 * thick,
        0.05,
        0.35,
      );
    }
    return true;
  }

  private radiator(car: Vehicle, dt: number) {
    const d = car.damage;
    const steaming = d.leak > 0.05 && d.coolant > 0 ? 0.3 + d.leak : 0;
    const burning = d.temperature > 118 || (d.engine <= 0 && d.temperature > 60) ? 0.7 : 0;
    this.steamDue += Math.max(steaming, burning) * 18 * Math.min(1, this.max / 250) * dt;
    for (; this.steamDue >= 1; this.steamDue--) {
      const back = car.bodywork.offsetNear(this.probe, 0.5, this.nose).z;
      this.pos.set(about(0.8), 0.34, 1.75 + back).applyQuaternion(car.orientation).add(car.position);
      this.vel.set(about(0.8), 1 + Math.random() * 0.6, about(0.8)).addScaledVector(car.velocity, 0.3);
      this.emit(this.pos, this.vel, burning ? BURNT : STEAM, 0.18, 1 + Math.random() * 0.6, 2 + Math.random(), burning ? 0.42 : 0.26, 1.6);
    }
  }

  update(car: Vehicle, camera: THREE.Vector3, dt: number) {
    this.tyres(car, dt);
    this.radiator(car, dt);
    const { live, ahead, right } = this;
    if (!live.length) {
      this.mesh.visible = false;
      return;
    }
    ahead.set(0, 0, 1).applyQuaternion(car.orientation);
    right.set(1, 0, 0).applyQuaternion(car.orientation);
    const road = car.position.y - car.spec.cgHeight;
    const speed = car.velocity.dot(ahead);
    const fast = Math.abs(speed);
    let kept = 0;
    const liveLen = live.length;
    for (let i = 0; i < liveLen; i++) {
      const p = live[i];
      p.age += dt;
      if (p.age >= p.life) continue;
      let size = p.from + (p.to - p.from) * (1 - Math.exp(-p.age * 1.45));
      // Where the air around this puff is going: a light breeze, buoyant thermal rise + gentle turbulent curl for hot tire smoke
      const phase = p.age * 2.8 + p.seed * 31.4;
      const thermalCurl = p.heat > 0.35 ? Math.min(1, p.heat * 0.65) * (1 - Math.exp(-p.age * 1.8)) * 0.34 : 0;
      let ax = 0.45 + Math.sin(phase) * thermalCurl;
      let ay = p.heat > 0 ? p.heat * 0.78 * Math.exp(-p.age * 0.68) : -0.08 * Math.min(1, p.age * 0.5);
      let az = 0.25 + Math.cos(phase * 0.87) * thermalCurl;
      let grip = 2.6;
      const dx = p.p.x - car.position.x;
      const dz = p.p.z - car.position.z;
      if (dx * dx + dz * dz < 64) {
        // ...and what the car does to it
        const x = dx * right.x + dz * right.z;
        const z = (dx * ahead.x + dz * ahead.z) * (speed < 0 ? -1 : 1);
        const y = p.p.y - road;
        const out = x < 0 ? -1 : 1;
        const beside = Math.abs(x);
        let along = 0;
        let across = 0;
        if (p.age < p.own && z > -2.4) {
          // Fresh from under a moving tyre: it stands still and the car leaves it behind
        } else if (y < 1.5 && z < 2.7 && z > -2 && beside < 1 + size * 0.25) {
          // In the way of the body: swept up, over and round it
          along = 0.5;
          across = out * (0.8 + 0.4 * fast);
          ay += 0.16 * fast;
          grip = 4 + fast * 0.8;
        } else if (z <= -2 && z > -8 && beside < 1.9 && y < 2.4) {
          // Ground-hugging trailing vortex wake drags plumes along and rolls them outward/upward
          const w = (1 + (z + 2) / 6) * (1 - beside / 1.9);
          along = 0.36 * w;
          across = (Math.sin(p.age * 7 + p.seed * 40) * 0.26 - out * 0.11) * Math.min(fast, 7) * w;
          ay += (0.06 + 0.18 * Math.cos(p.age * 6 + p.seed * 40)) * Math.min(fast, 12) * w;
          grip = 2.6 + fast * 0.35 * w;
          p.age += dt * fast * 0.03 * w; // torn apart sooner
          size = p.from + (p.to - p.from) * (1 - Math.exp(-p.age * 1.45));
        } else if (z > -2.2 && z < 2.6 && beside < 2.6 && y < 1.8) {
          const w = (2.6 - beside) / 1.6;
          along = 0.12 * w;
          across = out * 0.13 * Math.min(fast, 7) * w;
          grip = 2.6 + fast * 0.15 * w;
        }
        ax += car.velocity.x * along + right.x * across;
        az += car.velocity.z * along + right.z * across;
      }
      const k = 1 - Math.exp(-grip * dt);
      p.v.x += (ax - p.v.x) * k;
      p.v.y += (ay - p.v.y) * k;
      p.v.z += (az - p.v.z) * k;
      p.p.addScaledVector(p.v, dt);
      // Ground-hugging contact cushion: dust & spray roll low along the road while expanding horizontally
      const minY = p.floor + size * (p.heat > 0.35 ? 0.30 : 0.24);
      if (p.p.y < minY) {
        p.p.y = minY;
        if (p.v.y < 0) p.v.y *= -0.15;
      }
      p.size = size;
      p.far = p.p.distanceToSquared(camera);
      live[kept++] = p;
    }
    live.length = kept;
    if (kept === 0) {
      this.geo.instanceCount = 0;
      this.mesh.visible = false;
      return;
    }
    live.sort(byFar);
    const { atArr: at, lookArr: look, tintArr: tint } = this;
    for (let i = 0; i < kept; i++) {
      const p = live[i];
      const t = p.age / p.life;
      const j = i * 4;
      at[j] = p.p.x;
      at[j + 1] = p.p.y;
      at[j + 2] = p.p.z;
      at[j + 3] = p.size;
      look[j] = p.spinBase + p.age * p.spinRate;
      look[j + 1] = 0.02 + 0.42 * t * t;
      look[j + 2] = p.alpha * Math.min(1, p.age * 9) * (1 - t) ** 1.25;
      look[j + 3] = p.quad;
      tint[j] = p.r;
      tint[j + 1] = p.g;
      tint[j + 2] = p.b;
      tint[j + 3] = p.floor;
    }
    const floats = kept * 4;
    this.at.clearUpdateRanges();
    this.at.addUpdateRange(0, floats);
    this.at.needsUpdate = true;
    this.look.clearUpdateRanges();
    this.look.addUpdateRange(0, floats);
    this.look.needsUpdate = true;
    this.tint.clearUpdateRanges();
    this.tint.addUpdateRange(0, floats);
    this.tint.needsUpdate = true;
    this.geo.instanceCount = kept;
    this.mesh.visible = true;
  }
}
