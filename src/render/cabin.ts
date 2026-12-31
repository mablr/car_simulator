import * as THREE from 'three';
import { stream } from '../random';
import { bakeOpen, Cells, flatWindow, SIDES } from './cabinShade';
import { CLIMATE, type Daylight } from './climate';
import type { Openings } from './openings';
import { smooth } from './openings';
import { effectiveCost } from './quality';
import { chainOnBeforeCompile, copyMaterial } from './shaders';
import { PLAN, SUN_LOOK, FINE, WIDE } from './softShadows';
import { SHINING } from './weathered';

/**
 * Light inside a car. Out in the open every surface gets the light of half the sky; in here only what the windows let
 * in, and from their side. How much of the outside each corner of the cabin sees is worked out once (cabinShade.ts).
 * On top come the patches of sun the shadow map leaves, what they throw back, street lamps passing by, and the glow of
 * the instruments. Shining things mirror the windows, and are dark where they mirror the cabin.
 */

/** Lamps of the street whose light is followed through the windows */
const LAMPS = 2;
/** Windows at most */
const PANES = 4;
const PER = 1 + SIDES;

/**
 * Where the sun is looked for, in the axes of the car. All over it: with one single spot the whole cabin, and the glare in
 * the glass, would flash from one picture to the next under every tree.
 */
const ROOF = [[0.5, 1.45, 0.9], [-0.5, 1.5, 0.35], [0.5, 1.55, -0.3], [-0.5, 1.5, -0.9]] as const;

/** Shared by everything in the cabin, the glass and the mirrors of the car one sits in */
export const CABIN = {
  /** From the world to the axes of the car, y = 0 on the road */
  uCabin: { value: new THREE.Matrix4() },
  uCabinPanes: { value: Array.from({ length: PANES * PER }, () => new THREE.Vector4(0, 0, 0, -1)) },
  /** The shadow map of the sun, and the way to it. Spots above the car tell how much of it stands in the light. */
  uCabinShade: { value: null as THREE.Texture | null },
  uCabinToShade: { value: new THREE.Matrix4() },
  uCabinRoof: { value: ROOF.map(() => new THREE.Vector3()) },
  uCabinSun: { value: new THREE.Vector3(0, 1, 0) },
  /** What sun and sky throw about in the cabin after they have come in: light on every surface */
  uCabinWarm: { value: new THREE.Color() },
  uCabinSoft: { value: 0 },
  /** The same of street lamps and of the headlights on the road */
  uCabinLent: { value: new THREE.Color(0) },
  /** How far the eye opens to the shade in here */
  uCabinEye: { value: 1.5 },
  uCabinNight: CLIMATE.uNight,
  /** xyz in the axes of the car, w how bright */
  uCabinLamps: { value: Array.from({ length: LAMPS }, () => new THREE.Vector4()) },
  /** The instruments and the screen in the middle: where, and what light they give */
  uCabinGlowAt: { value: [new THREE.Vector3(), new THREE.Vector3()] },
  uCabinGlow: { value: [new THREE.Color(0), new THREE.Color(0)] },
  /** How bright a screen shines: dimmed at night */
  uCabinScreen: { value: 1 },
};

/** Whether light finds its way out through a window. For anything that knows CABIN. */
export const THROUGH = /* glsl */ `
uniform vec4 uCabinPanes[ ${PANES * PER} ];
/** @param p in the axes of the car. @param d a way of length one. @param soft how wide it spreads for each metre. @returns 0 to 1 */
float cabinThrough( vec3 p, vec3 d, float soft ) {
	float best = 0.0;
	for ( int k = 0; k < ${PANES * PER}; k += ${PER} ) {
		vec4 pane = uCabinPanes[ k ];
		float towards = dot( pane.xyz, d );
		if ( towards < 0.02 ) continue;
		float t = - ( dot( pane.xyz, p ) + pane.w ) / towards;
		if ( t < 0.0 ) continue;
		vec4 q = vec4( p + d * t, 1.0 );
		float in1 = min( min( min( dot( uCabinPanes[ k + 1 ], q ), dot( uCabinPanes[ k + 2 ], q ) ), min( dot( uCabinPanes[ k + 3 ], q ), dot( uCabinPanes[ k + 4 ], q ) ) ), min( dot( uCabinPanes[ k + 5 ], q ), dot( uCabinPanes[ k + 6 ], q ) ) );
		float wide = 0.008 + soft * t;
		best = max( best, smoothstep( - wide, wide, in1 ) );
	}
	return best;
}
`;

/** How much of the car the sun shines on, out of the shadow maps. For a vertex shader. */
export const SUNNY = /* glsl */ `
uniform highp sampler2DShadow uCabinShade;
uniform mat4 uCabinToShade;
uniform vec4 uSunPlan[ 17 ];
uniform vec3 uCabinRoof[ ${ROOF.length} ];
${SUN_LOOK}
float cabinSunny() {
	float lit = 0.0;
	for ( int i = 0; i < ${ROOF.length}; i ++ ) {
		vec3 at = ( uCabinToShade * vec4( uCabinRoof[ i ], 1.0 ) ).xyz;
		lit += min( sunLook( uCabinShade, at, ${FINE} ), sunLook( uCabinShade, at, ${WIDE} ) );
	}
	return lit / ${ROOF.length}.0;
}
`;

const VERTEX = /* glsl */ `
attribute vec4 aOpen;
varying vec4 vOpen;
varying vec3 vCabinAt, vCabinOwn;
varying float vSunny;
uniform mat4 uCabin;
${SUNNY}
`;

const PARS = /* glsl */ `
varying vec4 vOpen;
varying vec3 vCabinAt, vCabinOwn;
varying float vSunny;
uniform mat4 uCabin;
#ifndef NORMAL_MATRIX
#define NORMAL_MATRIX
uniform mat3 normalMatrix;
#endif
uniform vec3 uCabinWarm, uCabinLent, uCabinGlowAt[ 2 ], uCabinGlow[ 2 ];
uniform vec4 uCabinLamps[ ${LAMPS} ], uCabinWear;
uniform float uCabinSoft, uCabinEye, uCabinNight, uCabinScreen;
uniform sampler2D uCabinTouch;
vec3 cabinTurn( vec3 view ) { return mat3( uCabin ) * ( vec4( view, 0.0 ) * viewMatrix ).xyz; }
#ifdef CABIN_PANES
${THROUGH}
#endif
/** The same where no windows are known: seen in the mean way out, and less and less aside of it */
float cabinAside( vec3 d, vec3 way, float share ) { return smoothstep( 0.25 - 0.4 * share, 1.25 - 0.4 * share, dot( d, way ) + share * 0.5 ); }
`;

/**
 * Grain, dust and the marks of hands, laid on along whichever axis the surface faces most. How coarse a picture is read
 * is worked out by hand: at the seams between the axes the chip would get it wrong.
 */
const TOUCHED = /* glsl */ `
{
	vec3 ownX = dFdx( vCabinOwn ), ownY = dFdy( vCabinOwn ), ownFace = abs( cross( ownX, ownY ) );
	bool sideways = ownFace.x > ownFace.y && ownFace.x > ownFace.z, level = ! sideways && ownFace.y > ownFace.z;
	vec2 on = sideways ? vCabinOwn.zy : level ? vCabinOwn.xz : vCabinOwn.xy;
	float dotWide = log2( max( max( length( ownX ), length( ownY ) ), 1e-6 ) * 512.0 );
	vec4 wide = textureLod( uCabinTouch, on * 2.3 + 0.17, dotWide + 1.2 );
	float settled = 0.2 + 0.8 * smoothstep( 0.35, 0.95, dot( normal, viewMatrix[ 1 ].xyz ) );
	float dust = uCabinWear.y * settled * smoothstep( 0.32, 0.8, wide.b );
#ifdef CABIN_FINE
	vec4 fine = textureLod( uCabinTouch, on * 19.0, dotWide + 4.25 );
	dust *= 0.55 + 0.9 * fine.b;
	if ( uCabinWear.x > 0.0 ) {
		vec2 slope = ( fine.rg - 0.5 ) * uCabinWear.x;
		vec3 push = normalMatrix * ( sideways ? vec3( 0.0, slope.y, slope.x ) : level ? vec3( slope.x, 0.0, slope.y ) : vec3( slope, 0.0 ) );
		normal = normalize( normal - push + normal * dot( normal, push ) );
		// What the grain hides from afar it still does to the shine
		roughnessFactor = clamp( roughnessFactor + ( fine.b - 0.5 ) * 0.12 * uCabinWear.x, 0.05, 1.0 );
	}
#endif
	// Where hands pass, plastic is polished and glass is smeared
	float hands = smoothstep( 0.45, 0.85, wide.a );
	roughnessFactor = clamp( roughnessFactor + uCabinWear.z * hands + ( wide.b - 0.5 ) * 0.1, 0.045, 1.0 );
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.21, 0.19, 0.165 ), dust * 0.3 );
	roughnessFactor = mix( roughnessFactor, 0.95, dust * 0.7 );
#ifdef CABIN_FINE
	// Holes and stitches too small for a dot make it duller, or each would glint on its own
	vec3 turnX = dFdx( normal ), turnY = dFdy( normal );
	roughnessFactor = sqrt( sqrt( pow2( pow2( roughnessFactor ) ) + min( 0.5 * ( dot( turnX, turnX ) + dot( turnY, turnY ) ), 0.18 ) ) );
#endif
}
`;

/** In place of light from the open sky */
const INSIDE = /* glsl */ `
float cabinShare = clamp( vOpen.w, 0.0, 1.0 );
vec3 cabinWay = vOpen.xyz / max( length( vOpen.xyz ), 1e-4 );
vec3 cabinWayWorld = ( vec4( cabinWay, 0.0 ) * uCabin ).xyz;
vec3 cabinWayView = ( viewMatrix * vec4( cabinWayWorld, 0.0 ) ).xyz;
#if defined( RE_IndirectDiffuse )
	irradiance = ambientLightColor;
	#if NUM_HEMI_LIGHTS > 0
		irradiance += getHemisphereLightIrradiance( hemisphereLights[ 0 ], cabinWayView );
	#endif
#endif
`;

const AFTER = /* glsl */ `
vec3 cabinFace = cabinTurn( geometryNormal );
#if defined( RE_IndirectDiffuse )
	// The eye gets used to the blue of a cabin that only the sky lights
	irradiance = mix( irradiance, vec3( luminance( irradiance ) ), 0.45 );
	// What has come in goes round once more, over all of it alike but a little more from below, where the sun falls
	vec3 cabinRound = ( uCabinWarm * vSunny + uCabinLent + irradiance * uCabinSoft ) * ( 0.85 - 0.15 * cabinFace.y );
	irradiance = irradiance * cabinShare * uCabinEye + cabinRound;
#else
	vec3 cabinRound = vec3( 0.0 );
#endif
#if defined( RE_IndirectSpecular )
{
	#ifdef CABIN_PANES
		vec3 mirrored = cabinTurn( reflect( - geometryViewDir, geometryNormal ) );
		float seen = cabinThrough( vCabinAt, mirrored, 0.02 + material.roughness * material.roughness * 1.3 );
		seen = mix( seen, cabinShare, material.roughness * material.roughness );
		#ifdef USE_CLEARCOAT
			float coated = cabinThrough( vCabinAt, cabinTurn( reflect( - geometryViewDir, geometryClearcoatNormal ) ), 0.02 + material.clearcoatRoughness );
		#endif
	#else
		float seen = cabinAside( cabinTurn( reflect( - geometryViewDir, geometryNormal ) ), cabinWay, cabinShare );
		seen = mix( seen, cabinShare, material.roughness );
		#ifdef USE_CLEARCOAT
			float coated = seen;
		#endif
	#endif
	vec3 dim = cabinRound * 0.05;
	radiance = radiance * seen + dim;
	#ifdef USE_CLEARCOAT
		clearcoatRadiance = clearcoatRadiance * coated + dim;
	#endif
}
#endif
vec3 cabinDull = reflectedLight.directDiffuse, cabinShine = reflectedLight.directSpecular;
`;

/** Street lamps: weathered.ts lets them shine as if there were no car around */
const LAMPLIT = /* glsl */ `
{
	vec3 lent = vec3( 0.0 );
	if ( uCabinNight > 0.02 ) {
		reflectedLight.directDiffuse -= max( reflectedLight.directDiffuse - cabinDull, vec3( 0.0 ) ) * ( 1.0 - 0.5 * cabinShare );
		reflectedLight.directSpecular -= max( reflectedLight.directSpecular - cabinShine, vec3( 0.0 ) ) * ( 1.0 - cabinShare );
		#ifdef CABIN_FINE
			#ifdef CABIN_PANES
				#define CABIN_LAMP cabinThrough( vCabinAt, to, 0.012 )
			#else
				// Half of it is there already, see above
				#define CABIN_LAMP ( cabinAside( to, cabinWay, cabinShare ) * ( 1.0 - 0.5 * cabinShare ) )
			#endif
			for ( int i = 0; i < ${LAMPS}; i ++ ) {
				vec3 to = uCabinLamps[ i ].xyz - vCabinAt;
				float near2 = dot( to, to ), away = sqrt( near2 );
				to /= away;
				float face = dot( cabinFace, to );
				if ( uCabinLamps[ i ].w <= 0.0 || face <= 0.0 ) continue;
				// As strong as in weathered.ts, less what the glass keeps
				lent += vec3( 1.0, 0.66, 0.34 ) * ( 1.9 * uCabinNight * uCabinLamps[ i ].w * face / ( 1.0 + near2 / 15.0 ) * CABIN_LAMP );
			}
		#endif
	}
	for ( int i = 0; i < 2; i ++ ) {
		vec3 to = uCabinGlowAt[ i ] - vCabinAt;
		float near2 = dot( to, to );
		to *= inversesqrt( near2 + 1e-5 );
		// It shines at whoever drives, and a little upwards
		lent += uCabinGlow[ i ] * ( max( dot( cabinFace, to ), 0.0 ) * max( dot( to, vec3( 0.0, - 0.23, 0.97 ) ) + 0.12, 0.0 ) / ( near2 + 0.012 ) );
	}
	reflectedLight.directDiffuse += lent * diffuseColor.rgb;
}
`;

export interface Wear {
  /** How deep the grain is: 0 where the material has a relief of its own */
  grain?: number;
  /** Dust on what lies level */
  dust?: number;
  /** What hands do to the shine: above 0 they smear it, below they polish it */
  hands?: number;
  screen?: boolean;
  /** Printed, with little bulbs that light it at night */
  bulbs?: boolean;
}

const wears = new WeakMap<THREE.Material, Required<Wear>>();
/** Says how worn a material of a cabin is, before the cabin is fitted out */
export function worn<T extends THREE.Material>(material: T, { grain = 0, dust = 0.5, hands = 0, screen = false, bulbs = false }: Wear): T {
  wears.set(material, { grain, dust, hands, screen, bulbs });
  return material;
}

/** Glass over a picture that shines by itself: instruments and displays. As light, so that the lens develops it like all the rest. */
export function shiningScreen(map: THREE.Texture): THREE.MeshStandardMaterial {
  return worn(new THREE.MeshStandardMaterial({ color: 0x050607, roughness: 0.13, emissive: 0xffffff, emissiveMap: map, envMapIntensity: 0.9 }), { dust: 0.35, hands: 0.2, screen: true });
}

/** Something that shines by itself, whatever falls on it: lamps and small displays. As light, not as finished colour. */
export function glowing(params: THREE.MeshBasicMaterialParameters) {
  return chainOnBeforeCompile(new THREE.MeshBasicMaterial({ ...params, fog: false }), 'cabin-glowing', (shader) => {
    shader.uniforms.uCabinScreen = CABIN.uCabinScreen;
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uCabinScreen;').replace('#include <opaque_fragment>', 'outgoingLight *= uCabinScreen;\n#include <opaque_fragment>');
  });
}

/**
 * Grain of moulded plastic and hide in red and green, as slopes; dust and lint in blue; smears and prints in alpha.
 * It repeats without a seam.
 */
export function touchPixels(n = 512) {
  const random = stream('cabin');
  const data = new Uint8Array(n * n * 4);
  // Little hills, as in hide: how far the nearest and second nearest of many scattered points are
  const cells = 40, spots = new Float32Array(cells * cells * 2);
  for (let i = 0; i < spots.length; i++) spots[i] = random();
  const high = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = (x / n) * cells, v = (y / n) * cells, ci = Math.floor(u), cj = Math.floor(v);
    let [d1, d2] = [9, 9];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const o = (((cj + j + cells) % cells) * cells + ((ci + i + cells) % cells)) * 2;
      const dx = ci + i + spots[o] - u, dy = cj + j + spots[o + 1] - v, d = dx * dx + dy * dy;
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    high[y * n + x] = Math.min(1, (Math.sqrt(d2) - Math.sqrt(d1)) * 1.9);
  }
  // Clouds of several sizes, for dust and smears
  const cloud = (from: number, octaves: number) => {
    const out = new Float32Array(n * n);
    let much = 0.5;
    for (let o = 0, c = from; o < octaves; o++, c *= 2, much *= 0.55) {
      const grid = Float32Array.from({ length: c * c }, random);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const u = (x / n) * c, v = (y / n) * c, i = Math.floor(u), j = Math.floor(v);
        const [fu, fv] = [u - i, v - j].map((f) => f * f * (3 - 2 * f));
        const at = (a: number, b: number) => grid[((j + b) % c) * c + ((i + a) % c)];
        out[y * n + x] += much * ((at(0, 0) * (1 - fu) + at(1, 0) * fu) * (1 - fv) + (at(0, 1) * (1 - fu) + at(1, 1) * fu) * fv);
      }
    }
    return out;
  };
  const dust = cloud(6, 6), smear = cloud(4, 4);
  // Specks and hairs, and prints of fingers: ridges in ovals
  const dab = (map: Float32Array, x: number, y: number, r: number, f: (dx: number, dy: number, d: number) => number) => {
    for (let j = Math.floor(y - r); j <= y + r; j++) for (let i = Math.floor(x - r); i <= x + r; i++) {
      const dx = i - x, dy = j - y, d = Math.hypot(dx, dy) / r;
      if (d < 1) map[((j + n) % n) * n + ((i + n) % n)] += f(dx, dy, d);
    }
  };
  for (let k = 0; k < 420; k++) dab(dust, random() * n, random() * n, 0.8 + random() * 1.6, (_x, _y, d) => 0.4 * (1 - d));
  for (let k = 0; k < 46; k++) {
    let [x, y, a] = [random() * n, random() * n, random() * 6.28];
    for (let s = 0; s < 14 + random() * 22; s++) { dab(dust, x, y, 1.1, (_x, _y, d) => 0.22 * (1 - d)); a += (random() - 0.5) * 0.5; x += Math.cos(a); y += Math.sin(a); }
  }
  for (let k = 0; k < 15; k++) {
    const turn = random() * 3.14, c = Math.cos(turn), s = Math.sin(turn), wave = random() * 6;
    dab(smear, random() * n, random() * n, 11 + random() * 5, (dx, dy, d) => {
      const u = (dx * c + dy * s) * 1.35, v = -dx * s + dy * c;
      return (Math.hypot(u, v) < 13 ? 0.34 : 0.1) * (0.55 + 0.45 * Math.sin(Math.hypot(u, v + 5) * 2.4 + 0.5 * Math.sin(v * 0.4 + wave))) * (1 - d * d);
    });
  }
  const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const o = (y * n + x) * 4, h = (a: number, b: number) => high[((y + b + n) % n) * n + ((x + a + n) % n)];
    data[o] = byte(0.5 + (h(1, 0) - h(-1, 0)) * 0.9);
    data[o + 1] = byte(0.5 + (h(0, 1) - h(0, -1)) * 0.9);
    data[o + 2] = byte(dust[y * n + x]);
    data[o + 3] = byte(smear[y * n + x]);
  }
  return data;
}

let touch: THREE.DataTexture | undefined;
/** Shared by all cabins, and never thrown away */
export function touchMap() {
  if (touch) return touch;
  const n = effectiveCost().fineSurroundings ? 512 : 256;
  touch = new THREE.DataTexture(touchPixels(n), n, n);
  touch.wrapS = touch.wrapT = THREE.RepeatWrapping;
  touch.magFilter = THREE.LinearFilter;
  touch.minFilter = THREE.LinearMipmapLinearFilter;
  touch.generateMipmaps = true;
  touch.anisotropy = 4;
  touch.needsUpdate = true;
  return touch;
}

/** Puts a material under the light of the cabin. @param panes whether it has windows, and with them a roof */
export function cabinLight(material: THREE.MeshStandardMaterial, fine: boolean, panes: boolean) {
  const { grain, dust, hands, screen, bulbs } = wears.get(material) ?? { grain: 0, dust: 0.4, hands: 0, screen: false, bulbs: false };
  const uWear = { value: new THREE.Vector4(grain, dust, hands, 0) };
  // Stood in for light that was not worked out
  if (!screen && !material.emissiveMap) material.emissive.setScalar(0);
  chainOnBeforeCompile(material, `cabin-${fine}-${panes}-${screen}-${bulbs}`, (shader) => {
    Object.assign(shader.uniforms, CABIN, { uCabinWear: uWear, uCabinTouch: { value: touchMap() }, uSunPlan: { value: PLAN } });
    shader.vertexShader = VERTEX + shader.vertexShader.replace('#include <project_vertex>', /* glsl */ `
#include <project_vertex>
	vOpen = aOpen;
	vCabinOwn = position;
	vCabinAt = ( uCabin * ( modelMatrix * vec4( transformed, 1.0 ) ) ).xyz;
	vSunny = cabinSunny();`);
    const maps = THREE.ShaderChunk.lights_fragment_maps.replaceAll('getIBLIrradiance( geometryNormal )', 'getIBLIrradiance( cabinWayView )').replace('bounceDull( irradiance, bounceFace )', 'bounceDull( irradiance, cabinWayWorld )');
    shader.fragmentShader = (fine ? `#define CABIN_FINE\n${panes ? '#define CABIN_PANES\n' : ''}` : '') + shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${bulbs ? '	totalEmissiveRadiance *= uCabinScreen * smoothstep( 0.05, 0.6, uCabinNight );' : screen ? '	totalEmissiveRadiance *= uCabinScreen;' : ''}`)
      .replace('#include <lights_physical_fragment>', `${TOUCHED}\n#include <lights_physical_fragment>`)
      .replace('#include <lights_fragment_maps>', `${INSIDE}\n${maps}\n${AFTER}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>\n${LAMPLIT}`);
  });
}

/** What a car says about its cabin */
export interface CabinPlan {
  /** Windows in its skin, and that skin. None: it has no roof */
  windows?: Openings & { glasshouse: THREE.BufferGeometry };
  /** Below this nothing is open, m */
  sill: number;
  /** Middle of the instruments and of the screen beside them, and the light they give at night: colour times brightness times m² */
  glow: [at: readonly [number, number, number], colour: number, much: number][];
  /** Materials that belong to the body as well, and are copied for in here */
  borrowed?: readonly THREE.Material[];
}

/** What is known of a cabin once it is fitted out */
export interface Cabin {
  /** Share of the outside its surfaces see, on average */
  open: number;
  panes: number[];
  plan: CabinPlan;
}

/** Lights everything in a finished cabin. Slow: once, while loading. */
export function fitCabin(group: THREE.Object3D, plan: CabinPlan, fine = effectiveCost().fineSurroundings): Cabin {
  group.updateMatrixWorld(true);
  const box = new THREE.Box3(new THREE.Vector3(-0.96, 0.12, -1.5), new THREE.Vector3(0.96, 1.42, 1.25));
  const cells = new Cells(box, plan.sill);
  const meshes: THREE.Mesh[] = [];
  const back = new THREE.Matrix4().copy(group.matrixWorld).invert(), own = new THREE.Matrix4();
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    cells.add(mesh.geometry, own.multiplyMatrices(back, mesh.matrixWorld));
    if ((mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) meshes.push(mesh);
  });
  const open = bakeOpen(meshes, cells, group, fine);
  const lit = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  for (const mesh of meshes) {
    const from = mesh.material as THREE.MeshStandardMaterial;
    let mat = lit.get(from);
    if (!mat) {
      // The paint on the doors is that of the body, which stands in the open: not that one
      mat = plan.borrowed?.includes(from) ? copyMaterial(from) : from;
      lit.set(from, mat);
      cabinLight(mat, fine, !!plan.windows);
    }
    mesh.material = mat;
    mesh.receiveShadow = true;
  }
  return { open, panes: plan.windows ? windowsOf(plan.windows) : [], plan };
}

/** All windows laid flat, seven planes each */
function windowsOf({ screen, rear, side, glasshouse }: Openings & { glasshouse: THREE.BufferGeometry }) {
  const { position } = glasshouse.attributes, middle = new THREE.Vector3(0, 0.9, 0);
  /** The corner of the skin that is nearest, seen along one axis */
  const on = (ring: [number, number][], a: 'x' | 'y' | 'z', b: 'x' | 'y' | 'z', good: (p: THREE.Vector3) => boolean) => ring.map(([u, v]) => {
    let least = Infinity;
    const p = new THREE.Vector3(), best = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i);
      if (!good(p)) continue;
      const d = (p[a] - u) ** 2 + (p[b] - v) ** 2;
      if (d < least) { least = d; best.copy(p); }
    }
    best[a] = u;
    best[b] = v;
    return best;
  });
  const thin = (ring: [number, number][]) => smooth(ring).filter((_, i) => i % 5 === 0);
  const above = (p: THREE.Vector3) => p.y > 0.84;
  const list = [on(thin(screen), 'x', 'z', above), on(thin(rear), 'x', 'z', above), on(thin(side), 'z', 'y', (p) => p.x > 0.3)];
  list.push(list[2].map((p) => new THREE.Vector3(-p.x, p.y, p.z)));
  return list.flatMap((ring) => flatWindow(ring, middle));
}

const lamp = new THREE.Vector4();
const spot = new THREE.Vector3();

/** Tells the materials of a cabin what goes on outside. Once a frame. */
export function lightCabin(cabin: Cabin, body: THREE.Object3D, sun: THREE.DirectionalLight, light: Daylight, exposure: number) {
  const u = CABIN;
  u.uCabin.value.copy(body.matrixWorld).invert();
  const { panes, plan, open } = cabin;
  if (u.uCabinPanes.value[0].w !== (panes[3] ?? -1)) for (let i = 0; i < PANES * PER; i++) {
    if (panes.length) u.uCabinPanes.value[i].fromArray(panes, i * 4);
    else u.uCabinPanes.value[i].set(0, 0, 0, -1);
  }
  u.uCabinShade.value = sun.shadow.map?.depthTexture ?? null;
  u.uCabinToShade.value.copy(sun.shadow.matrix);
  for (let i = 0; i < ROOF.length; i++) u.uCabinRoof.value[i].set(ROOF[i][0], ROOF[i][1], ROOF[i][2]).applyMatrix4(body.matrixWorld);
  const s = u.uCabinSun.value.copy(light.toLight).transformDirection(u.uCabin.value);
  // The sun on what lies behind the windows, spread over all there is inside
  let through = 0;
  for (let k = 0; k < panes.length; k += PER * 4) through += Math.max(0, panes[k] * s.x + panes[k + 1] * s.y + panes[k + 2] * s.z) * (k ? k > PER * 4 ? 0.62 : 0.4 : 1);
  if (!panes.length) through = Math.max(0, s.y);
  // and what a sunny road throws up through them
  u.uCabinWarm.value.copy(light.sun).multiplyScalar(light.power * (through * 0.024 + open * 0.035 * Math.max(0, light.toLight.y)));
  u.uCabinSoft.value = open * 0.6;
  const night = CLIMATE.uNight.value;
  // The eye makes up for part of it, but shade in here stays shade
  u.uCabinEye.value = plan.windows ? 2 : 1.45;
  u.uCabinScreen.value = (1.35 - 0.85 * night) / Math.max(exposure, 0.1);
  for (let i = 0; i < 2; i++) {
    const g = plan.glow[i];
    if (!g) { u.uCabinGlow.value[i].setScalar(0); continue; }
    u.uCabinGlowAt.value[i].fromArray(g[0] as [number, number, number]);
    u.uCabinGlow.value[i].setHex(g[1]).multiplyScalar(g[2] * (1 + 7 * night) * u.uCabinScreen.value);
  }
  // Brighter than it is: an eye that has driven through the dark for a while makes out the wheel and the doors
  let near = 0;
  for (let i = 0; i < LAMPS; i++) {
    lamp.copy(SHINING.uNearLamps.value[i]);
    spot.set(lamp.x, lamp.y, lamp.z).applyMatrix4(u.uCabin.value);
    u.uCabinLamps.value[i].set(spot.x, spot.y, spot.z, night > 0.02 ? lamp.w : 0);
    near += lamp.w / (1 + spot.lengthSq() / 15);
  }
  u.uCabinLent.value.setRGB(1, 0.78, 0.55).multiplyScalar(night * open * (1.2 / Math.max(exposure, 0.1) + 1.3 * near));
}
