import * as THREE from 'three';
import { asset } from '../assets';
import { CLIMATE } from './climate';
import { photo } from './photo';
import { chosenQuality, COST, isHandheld } from './quality';
import { chainOnBeforeCompile, SHARED_FOG_UNIFORMS } from './shaders';
import { drawn } from './texture';
import { stream } from '../random';
import { FORM_GLSL } from './treeForm';

/** Shared by everything that moves in the wind, s */
export const WIND_TIME = { value: 0 };
/** Seen from this spot (x, z), trees are drawn with leaves of their own up to z metres, and as a mere outline beyond w metres */
export const TREE_FOCUS = { value: new THREE.Vector4(0, 0, 0, 200) };
/** One way of drawing a tree turns into the next over the last part of its reach. In a short stretch, so that few trees are half one and half the other. */
export const TREE_FADE = 0.82;
/** Up to here every twig is drawn, m */
export const TREE_CLOSE = { value: 0 };

/** Cover from which on there is a leaf. blockEncoder.ts keeps to it in the smaller copies of the picture. */
const LEAF_FROM = 0.42;
/** Whether each edge is looked at several times in the picture being drawn. In the mirrors it is not: there a leaf covers all of a dot or nothing. */
const MANY_LOOKS = { value: 0 };

interface Pictures { map: THREE.Texture; relief?: THREE.Texture }
let pictures: Pictures | undefined;
/** Sprays of spruce, which only some maps have */
let needlePictures: Pictures | undefined;

/** Foliage made of photographed leaves. Without it (no network, old browser) leaves are drawn. */
export async function loadLeaves(needles = false) {
  if (pictures && (needlePictures || !needles)) return;
  const size = COST[chosenQuality()].photos;
  const fetchOne = async (file: string, colour: boolean) => {
    const image = new Image();
    image.src = asset(`textures/${size}/${file}.avif`);
    await image.decode();
    const t = new THREE.Texture(image);
    t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 4;
    // Far off, leaves must cover as much of the sky as they do close by
    if (!colour) t.userData.holds = 'cover';
    t.needsUpdate = true;
    return t;
  };
  try {
    const pair = async (file: string) => {
      const [map, relief] = await Promise.all([fetchOne(file, true), fetchOne(`${file}.nr`, false)]);
      return { map, relief };
    };
    const [leaves, sprays] = await Promise.all([pictures ?? pair('leaves'), needles ? pair('needles') : undefined]);
    pictures = leaves;
    if (sprays) {
      // One kind, not five side by side
      for (const t of [sprays.map, sprays.relief]) { t.wrapS = THREE.RepeatWrapping; t.repeat.x = 5; }
      needlePictures = sprays;
    }
  } catch { /* drawn when first needed */ }
}

function drawnLeaves() {
  const random = stream('leaves');
  const map = drawn(256, 256, (ctx) => {
    for (let i = 0; i < 700; i++) {
      const a = random() * 6.3, r = Math.sqrt(random()) * 104, v = 0.5 + (i / 900) * 0.5;
      ctx.fillStyle = `rgb(${88 * v} ${116 * v} ${50 * v})`;
      ctx.beginPath();
      ctx.ellipse(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 10, 5, random() * 6.3, 0, 7);
      ctx.fill();
    }
    // The loose one in the corner, see singleLeaf in trees.ts
    ctx.fillStyle = 'rgb(88 116 50)';
    ctx.beginPath();
    ctx.ellipse(23, 234, 8, 18, 0, 0, 7);
    ctx.fill();
  }, 4);
  map.repeat.set(5, 2);
  return map;
}

const SWAY = /* glsl */ `
uniform float uWind;
uniform vec4 uTreeFocus;
uniform float uTreeClose;
#ifdef TREE_LEAVES
	varying vec2 vCanopyAo;
#else
	varying float vRootAo;
#endif
attribute vec4 aSway;
#if defined( TREE_NEAR ) || defined( TREE_MANY )
	// Which part it is, see PARTS. Those that differ in the vertices only, and by next to nothing, share a program.
	uniform float uTreePart;
#endif
#ifdef TREE_NEAR
	#define treeDown ( uTreePart > 2.5 )
#else
	#define treeDown true
#endif
#if defined( TREE_PUSHED ) || defined( TREE_NEAR )
	attribute vec3 aPush;
#endif
#ifdef TREE_PARTS
	attribute float aParts;
	attribute vec2 aHome;
#endif
#ifdef TREE_CUT
	attribute float aCut;
	varying vec3 vCut;
#endif
${FORM_GLSL}`;

/** Trunks lean with the gusts, limbs swing at their own rhythm, leaves flutter; a blow bends and shakes the lot */
const MOVE = /* glsl */ `
#include <begin_vertex>
{
	#ifdef TREE_CUT
		vCut = vec3( position.y, aCut, atan( position.z, position.x ) );
	#endif
	mat3 grown = mat3( instanceMatrix );
	vec3 size = max( vec3( dot( grown[ 0 ], grown[ 0 ] ), dot( grown[ 1 ], grown[ 1 ] ), dot( grown[ 2 ], grown[ 2 ] ) ), 1e-9 );
	vec2 stands = instanceMatrix[ 3 ].xz;
	float up = max( position.y, 0.0 ) * sqrt( size.y );
	#ifdef TREE_PARTS
		transformed = bent( transformed, treeDown ? aHome : stands, aSway );
	#else
	#ifdef TREE_MANY
		if ( uTreePart < 4.5 )
	#endif
			transformed = bent( transformed, stands, aSway );
	#endif
	#ifdef TREE_LEAVES
		vec3 crownUp = grown * objectNormal;
		float crownY = crownUp.y / max( length( crownUp ), 1e-5 );
		vCanopyAo = vec2( clamp( ( aSway.z - 0.30 ) / 0.74, 0.0, 1.0 ), crownY * 0.5 + 0.5 );
	#else
		vRootAo = smoothstep( 0.0, 0.85, up );
	#endif
	float own = dot( stands, vec2( 0.37, 0.53 ) );
	float gust = 0.55 + 0.45 * sin( uWind * 0.43 - dot( stands, vec2( 0.031, 0.022 ) ) ) * sin( uWind * 0.19 + 1.3 );
	vec2 wind = vec2( 0.81, 0.58 );
	vec2 lean = wind * gust * ( 0.6 + 0.4 * sin( uWind * 1.25 + own ) ) * 0.0011;
	vec3 shake = vec3( 0.0 );
	#ifdef TREE_PARTS
		if ( treeDown ) {
			lean = vec2( 0.0 ); // what lies on the ground only rustles
			gust *= 0.4;
		}
	#endif
	#if defined( TREE_PUSHED ) || defined( TREE_NEAR )
	#ifdef TREE_NEAR
		// The others have no such attribute: what is read then is whatever was left there
		if ( uTreePart < 0.5 || treeDown )
	#endif
		{
			lean += aPush.xy;
			shake = aPush.z * aSway.y * vec3( sin( uWind * 31.0 + aSway.x * 40.0 ), 0.7 * sin( uWind * 37.0 + aSway.x * 60.0 ), sin( uWind * 27.0 + aSway.x * 50.0 ) );
		}
	#endif
	#ifdef TREE_MANY
		if ( uTreePart < 3.5 )
	#endif
	{
		float limb = sin( uWind * 1.7 + aSway.x * 6.28 + own );
		shake += aSway.y * gust * ( vec3( wind.x, 0.45, wind.y ) * limb * 0.075 );
		#ifdef TREE_LEAVES
			float leaf = dot( position, vec3( 3.1, 4.7, 3.7 ) ) + own;
			shake += aSway.y * ( 0.35 + 0.65 * gust ) * 0.022 * vec3( sin( uWind * 5.3 + leaf ), sin( uWind * 6.7 + leaf * 1.3 ), sin( uWind * 4.9 + leaf * 0.8 ) );
		#endif
	}
	vec3 moved = vec3( lean.x * up * up, 0.0, lean.y * up * up );
	moved.y = - dot( moved.xz, moved.xz ) / max( 2.0 * up, 0.5 );
	transformed += ( moved + shake ) * grown / size;
	#ifdef TREE_PARTS
		if ( treeDown ? ( ( int( aParts ) >> int( aSway.w + 0.5 ) ) & 1 ) == 0 : limbGone( stands, aSway ) ) transformed = vec3( 0.0 );
	#elif defined( TREE_MANY )
		if ( uTreePart < 3.5 && limbGone( stands, aSway ) ) transformed = vec3( 0.0 );
	#else
		if ( limbGone( stands, aSway ) ) transformed = vec3( 0.0 );
	#endif
	#ifdef TREE_FADES
		// One way of drawing a tree turns into the next spray by spray: each is drawn whole, by one of the two. A screen of dots would
		// show, close by as well as in a wood on the horizon, as nothing evens it out while one drives.
		float away = distance( stands, uTreeFocus.xy );
		float close = 1.0 - smoothstep( uTreeFocus.z * ${TREE_FADE}, uTreeFocus.z, away );
		float whole = min( close, 1.0 - smoothstep( uTreeClose * ${TREE_FADE}, uTreeClose, away ) );
		#ifdef TREE_LEAVES
			float remote = smoothstep( uTreeFocus.w * 0.72, uTreeFocus.w, away );
		#else
			float remote = smoothstep( uTreeFocus.w + 40.0, uTreeFocus.w + 90.0, away );
		#endif
		vec2 shown = uTreePart > 3.5 ? vec2( 1.0 - remote, 1.0 ) : uTreePart > 1.5 ? vec2( close, 1.0 - remote ) : uTreePart > 0.5 ? vec2( whole, close ) : vec2( 0.0, whole );
		// What has come off is there wherever it lies
		if ( uTreePart > 2.5 && ( uTreePart < 3.5 || uTreePart > 4.5 ) ) shown = vec2( - 1.0, 2.0 );
		float luck = fract( sin( ( aSway.x + own ) * 127.1 ) * 43758.5453 );
		if ( luck < shown.x || luck >= shown.y ) transformed = vec3( 0.0 );
	#endif
}
`;

/** No two boughs of a tree are of quite the same green, nor two sprays on them: some in new leaf, some old and dark. On the whole it stays the green of the tree. */
const GREENS = /* glsl */ `	#ifdef TREE_MANY
		if ( uTreePart < 4.5 )
	#endif
	{
		#ifdef TREE_PARTS
			vec2 grew = treeDown ? aHome : instanceMatrix[ 3 ].xz; // it keeps its colours when it falls
		#else
			vec2 grew = instanceMatrix[ 3 ].xz;
		#endif
		float spray = fract( aSway.x * 57.0 ), bough = fract( aSway.w * 0.618 + dot( grew, vec2( 0.37, 0.53 ) ) );
		vColor.rgb *= mix( vec3( 0.8, 0.9, 1.16 ), vec3( 1.22, 1.1, 0.78 ), 0.55 * spray + 0.45 * bough ) * ( 0.87 + 0.26 * fract( spray * 7.3 ) );
	}
`;

/** All of a tree, without its twigs, light, felled, far off, and leaves that fly about: the shader knows them by their number */
const PARTS = { full: 0, mid: 1, light: 2, felled: 3, far: 4, loose: 5 };
type Part = keyof typeof PARTS;

function sway<T extends THREE.MeshStandardMaterial>(mat: T, part: Part, leaves: boolean): T {
  // Light leaves are lit more simply, as are all that are further off or fly about. The bark of a felled tree shows where it broke.
  const many = leaves && (part === 'light' || part === 'far' || part === 'loose'), near = !many && (leaves || part !== 'felled');
  const flags = [leaves && 'TREE_LEAVES', near && 'TREE_NEAR', many && 'TREE_MANY', (near || many) && 'TREE_FADES', !near && !many && 'TREE_PUSHED', !many && (leaves || !near) && 'TREE_PARTS', !near && !many && 'TREE_CUT'].filter(Boolean) as string[];
  const defines = flags.map((f) => `#define ${f}\n`).join('');
  return chainOnBeforeCompile<T>(mat, `tree-${flags.join('-')}`, (shader) => {
    shader.uniforms.uWind = WIND_TIME;
    shader.uniforms.uTreeFocus = TREE_FOCUS;
    shader.uniforms.uTreeClose = TREE_CLOSE;
    shader.uniforms.uTreePart = { value: PARTS[part] };
    shader.vertexShader = defines + shader.vertexShader
      .replace('#include <common>', `#include <common>\n${SWAY}${leaves ? 'attribute float aKind;\n' : ''}`)
      .replace('#include <begin_vertex>', MOVE)
      .replace('#include <color_vertex>', `#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\n\tvColor.rgb *= aSway.z;\n${leaves ? GREENS : ''}#endif`);
    shader.fragmentShader = defines + shader.fragmentShader;
    if (part === 'felled' && !leaves) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vCut;')
        .replace('#include <map_fragment>', /* glsl */ `
if ( vCut.y != 0.0 ) {
	// Splintered, not sawn
	float torn = abs( vCut.y ) + 0.05 * sin( vCut.z * 3.0 + 1.0 ) + 0.06 * abs( sin( vCut.z * 11.0 ) ) + 0.03 * sin( vCut.z * 23.0 );
	if ( ( vCut.x - torn ) * sign( vCut.y ) < 0.0 ) discard;
}
#include <map_fragment>`)
        // Fresh wood where one looks into the break
        .replace('#include <color_fragment>', '#include <color_fragment>\nif ( ! gl_FrontFacing ) diffuseColor.rgb = vec3( 0.52, 0.36, 0.19 ) * ( 0.75 + 0.25 * sin( vCut.z * 40.0 ) );');
    }
    if (!leaves) {
      // Trunk-base contact AO where roots enter soil/grass (lower ~0.85 m)
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vRootAo;')
        .replace('#include <aomap_fragment>', /* glsl */ `
#include <aomap_fragment>
{
	float rootOcc = mix( 0.44, 1.0, vRootAo );
	reflectedLight.indirectDiffuse *= rootOcc * mix( vec3( 0.86, 0.91, 0.96 ), vec3( 1.0 ), vRootAo );
	reflectedLight.indirectSpecular *= rootOcc;
	reflectedLight.directDiffuse *= mix( 0.72, 1.0, vRootAo );
}`);
      return;
    }
    shader.uniforms.uLeafSun = CLIMATE.uSkySun;
    shader.uniforms.uLeafSunLight = CLIMATE.uSunLight;
    shader.uniforms.uLeafNight = CLIMATE.uNight;
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', /* glsl */ `
#include <uv_vertex>
vMapUv = ( mapTransform * vec3( uv + vec2( aKind * 0.2, 0.0 ), 1.0 ) ).xy;
#ifdef USE_ALPHAMAP
	vAlphaMapUv = vMapUv;
#endif`);
    shader.uniforms.uManyLooks = MANY_LOOKS;
    // Out of a softer copy of the picture a spray comes as one large leaf. Sharper than by half a copy it would flicker: no picture is added to the one before.
    shader.fragmentShader = `#define LEAF_SHARP -0.5\n${shader.fragmentShader}`
      .replace('#include <common>', /* glsl */ `
#include <common>
uniform vec3 uLeafSun;
uniform vec3 uLeafSunLight;
uniform float uLeafNight, uManyLooks;
varying vec2 vCanopyAo;`)
      .replace('#include <alphamap_fragment>', /* glsl */ `
#ifdef USE_ALPHAMAP
	vec4 leafNr = texture2D( alphaMap, vAlphaMapUv, LEAF_SHARP );
	// The smaller copies cover as much as the first, see blockEncoder.ts
	diffuseColor.a *= leafNr.g;
#endif`)
      .replace('#include <alphatest_fragment>', /* glsl */ `
#ifdef ALPHA_TO_COVERAGE
	// Even to both sides of the edge, so that leaves get neither thinner nor fatter
	diffuseColor.a = clamp( ( diffuseColor.a - alphaTest ) / max( fwidth( diffuseColor.a ), 1e-3 ) + 0.5, 0.0, 1.0 );
	if ( uManyLooks < 0.5 ) diffuseColor.a = step( 0.5, diffuseColor.a );
	if ( diffuseColor.a == 0.0 ) discard;
#else
	if ( diffuseColor.a < alphaTest ) discard;
#endif`)
      .replace('#include <map_fragment>', '#ifdef USE_MAP\n\tdiffuseColor *= texture2D( map, vMapUv, LEAF_SHARP );\n#endif')
      // A crown is lit as a whole, whichever side of a leaf one sees
      .replace('#include <normal_fragment_maps>', /* glsl */ `
#include <normal_fragment_maps>
normal = normalize( vNormal );
#if ( defined( TREE_PUSHED ) || defined( TREE_NEAR ) ) && defined( USE_ALPHAMAP )
{
	vec3 q0 = dFdx( - vViewPosition ), q1 = dFdy( - vViewPosition );
	vec2 st0 = dFdx( vAlphaMapUv ), st1 = dFdy( vAlphaMapUv );
	float turned = st0.x * st1.y - st1.x * st0.y;
	vec3 t = ( q0 * st1.y - q1 * st0.y ) * sign( turned ), b = ( q1 * st0.x - q0 * st1.x ) * sign( turned );
	vec2 slope = leafNr.rb * 2.0 - 1.0;
	normal = normalize( normal + 0.85 * ( slope.x * t / max( length( t ), 1e-6 ) + slope.y * b / max( length( b ), 1e-6 ) ) );
}
#endif`)
      // Physically motivated backlit Subsurface Scattering (SSS) & wrap diffuse for foliage
      .replace('#include <lights_fragment_end>', /* glsl */ `
#include <lights_fragment_end>
{
	// The crown is lit like one round thing, but it does not shine like one: against the low sun it would turn to chalk
	reflectedLight.directSpecular *= 0.3;
	float sssDay = ( 1.0 - uLeafNight ) * smoothstep( -0.02, 0.08, uLeafSun.y );
	float sssLit = 1.0;
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
		// Light that comes through a leaf has to reach it first. A little finds its way through the crown.
		vec3 sssAt = vDirectionalShadowCoord[ 0 ].xyz, sssFace = cross( dFdx( sssAt ), dFdy( sssAt ) );
		if ( receiveShadow && sssDay > 0.002 ) sssLit = mix( 0.12, 1.0, dot( geometryNormal, directLight.direction ) > 0.0 ? directLight.color.g / max( directionalLights[ 0 ].color.g, 1e-4 ) : sunLight( sssAt, sssFace ) );
	#endif
	if ( sssDay > 0.002 ) {
		vec3 sssSunV = normalize( ( viewMatrix * vec4( uLeafSun, 0.0 ) ).xyz );
		// View-dependent Henyey-Greenstein / normal-distorted backlit transmission
		vec3 sssDir = normalize( - sssSunV + geometryNormal * 0.36 );
		float sssVoH = clamp( dot( geometryViewDir, sssDir ), 0.0, 1.0 );
		float sssTight = pow( sssVoH, 4.5 );
		float sssBroad = sssVoH * sssVoH;
		float backLight = sssTight * 0.85 + sssBroad * 0.22;

		// Outer canopy tips transmit vividly; dense interior core stays shadowed
		float thinness = mix( 0.22, 1.0, vCanopyAo.x ) * ( 0.72 + 0.28 * vCanopyAo.y );
		// Subtle wrap diffuse keeps shaded foliage lush instead of chalky grey
		float sssNL = dot( geometryNormal, sssSunV );
		float wrap = clamp( ( sssNL + 0.45 ) / 1.45, 0.0, 1.0 );
		float wrapFill = max( 0.0, wrap - max( 0.0, sssNL ) ) * ( 0.22 + 0.14 * vCanopyAo.x );

		// Sun-elevation palette: warm golden-amber-emerald at Golden Hour, fresh luminous green at midday
		float golden = 1.0 - smoothstep( 0.08, 0.48, uLeafSun.y );
		vec3 sssTint = mix( vec3( 1.05, 1.38, 0.42 ), vec3( 1.65, 1.18, 0.36 ), golden );
		vec3 sunRad = uLeafSunLight * ( sssDay * sssLit );
		float rimLift = 0.55 + 0.45 * clamp( - sssNL * 0.5 + 0.5, 0.0, 1.0 );
		reflectedLight.directDiffuse += sunRad * diffuseColor.rgb * sssTint * ( backLight * thinness * rimLift * ( 1.45 + 0.75 * golden ) + wrapFill * 0.45 );
	}
}`)
      // Volumetric internal canopy self-AO: cooler, deeper interior & underside vs bright sunlit outer tips
      .replace('#include <aomap_fragment>', /* glsl */ `
#include <aomap_fragment>
{
	float coreAo = mix( 0.38, 1.0, vCanopyAo.x * ( 0.62 + 0.38 * vCanopyAo.y ) );
	vec3 aoTint = mix( vec3( 0.66, 0.77, 0.84 ), vec3( 1.0 ), coreAo );
	reflectedLight.indirectDiffuse *= aoTint * mix( 0.64, 1.04, coreAo );
	reflectedLight.indirectSpecular *= coreAo;
	reflectedLight.directDiffuse *= mix( 0.74, 1.0, smoothstep( 0.0, 0.52, vCanopyAo.x ) );
}`);
  });
}

export function leafMaterial(part: Part, needles = false) {
  const { map, relief } = (needles && needlePictures) || (pictures ??= { map: drawnLeaves() });
  const mat = new THREE.MeshStandardMaterial({ map, alphaTest: LEAF_FROM, roughness: 0.85, side: THREE.DoubleSide, envMapIntensity: 0.3 });
  if (relief) mat.alphaMap = relief;
  // The picture is looked at several times along an edge: let a leaf cover part of a dot, rather than all or nothing
  mat.alphaToCoverage = chosenQuality() === 'high' && !isHandheld();
  if (mat.alphaToCoverage) mat.onBeforeRender = (renderer) => { MANY_LOOKS.value = renderer.getRenderTarget()?.samples ? 1 : 0; };
  return sway(mat, part, true);
}

/** Single-draw-call soft radial ground AO contact disc shader under trees (zero per-frame JS work) */
export function canopyAoMaterial(reachScale = 0.92) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTreeFocus: TREE_FOCUS,
      uFogFar: SHARED_FOG_UNIFORMS.uFogFar,
      uNight: CLIMATE.uNight,
      uReachScale: { value: reachScale },
    },
    vertexShader: /* glsl */ `
uniform vec4 uTreeFocus;
uniform float uFogFar;
uniform float uReachScale;
attribute vec4 aAo;
varying vec2 vRadial;
varying vec4 vAo;
varying float vFade;
void main() {
	vRadial = position.xz;
	vAo = aAo;
	#ifdef USE_INSTANCING
		vec2 stands = instanceMatrix[ 3 ].xz;
		float away = min( distance( stands, uTreeFocus.xy ), distance( stands, cameraPosition.xz ) );
		float maxDist = min( uTreeFocus.w * uReachScale, max( 45.0, uFogFar * 0.65 ) );
		vFade = 1.0 - smoothstep( maxDist * 0.58, maxDist, away );
		float scaleSq = dot( instanceMatrix[ 0 ].xyz, instanceMatrix[ 0 ].xyz );
		if ( vFade <= 0.002 || scaleSq <= 1e-6 ) {
			gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
			return;
		}
		vec4 wp = modelMatrix * instanceMatrix * vec4( position, 1.0 );
	#else
		vFade = 1.0;
		vec4 wp = modelMatrix * vec4( position, 1.0 );
	#endif
	gl_Position = projectionMatrix * viewMatrix * wp;
}`,
    fragmentShader: /* glsl */ `
uniform float uNight;
varying vec2 vRadial;
varying vec4 vAo;
varying float vFade;
void main() {
	float r2 = dot( vRadial, vRadial );
	if ( r2 >= 1.0 ) {
		gl_FragColor = vec4( 1.0 );
		return;
	}
	// Deterministic organic canopy breakup pulling inward only (zero hard boundary edge, NaN-free)
	float lobe = 1.0 + 0.14 * ( 0.5 + 0.5 * sin( vRadial.x * 3.1 + vAo.w ) * cos( vRadial.y * 3.3 - vAo.w * 0.7 ) );
	float cr2 = min( 1.0, r2 * lobe );
	float inv = 1.0 - cr2;
	float canopy = inv * inv * ( 0.65 + 0.35 * inv );
	// Crisp trunk-root contact shadow tapering cleanly to zero before perimeter
	float core = exp( - r2 * vAo.y ) * smoothstep( 1.0, 0.55, r2 );
	float occ = clamp( canopy * vAo.x + core * vAo.z, 0.0, 0.74 ) * vFade;
	// Cool sky-occluded shadow multiplier (MultiplyBlending with premultipliedAlpha: true -> out = src * dst)
	vec3 darkTint = mix( vec3( 0.24, 0.28, 0.35 ), vec3( 0.38, 0.41, 0.48 ), uNight );
	gl_FragColor = vec4( mix( vec3( 1.0 ), darkTint, occ ), 1.0 );
}`,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.MultiplyBlending,
    premultipliedAlpha: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    toneMapped: false,
  });
}

export function barkMaterial(part: Part, drawing: THREE.Texture) {
  const mat = new THREE.MeshStandardMaterial({ map: drawing, roughness: 0.95 });
  if (part === 'felled') mat.side = THREE.DoubleSide;
  return sway(photo(mat, 'bark', { replace: true, relief: 1.3 }), part, false);
}

/** three.js asks for more cover from the shadow of a leaf whose edges are soft: that would thin out the shadow of the crown, but not the crown */
const SHADE_OF_LEAF = `#ifdef USE_ALPHATEST\nif ( diffuseColor.a < ${LEAF_FROM} ) discard;\n#endif`;

/** Shadows of trees in pieces: only the pieces that are there */
export function piecesDepth(leaves: boolean) {
  const mat = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', SHADE_OF_LEAF);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 aSway;\nattribute float aParts;\nattribute vec2 aHome;\nattribute float ${leaves ? 'aKind' : 'aCut'};\n${FORM_GLSL}`)
      .replace('#include <uv_vertex>', leaves ? '#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = ( mapTransform * vec3( uv + vec2( aKind * 0.2, 0.0 ), 1.0 ) ).xy;\n#endif\n#ifdef USE_ALPHAMAP\nvAlphaMapUv = vMapUv;\n#endif' : '#include <uv_vertex>')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
transformed = bent( transformed, aHome, aSway );
${leaves ? '' : 'if ( aCut > 0.0 ) transformed.y = max( transformed.y, aCut );\nif ( aCut < 0.0 ) transformed.y = min( transformed.y, - aCut );'}
if ( ( ( int( aParts ) >> int( aSway.w + 0.5 ) ) & 1 ) == 0 ) transformed = vec3( 0.0 );`);
  };
  mat.customProgramCacheKey = () => `tree-pieces-${leaves}`;
  return mat;
}

/**
 * Shadows of trees that stand: as bent, and with as many limbs, as the trees themselves.
 * @param kind column of the picture their leaves are in. three.js itself hands on the picture.
 */
export function standingDepth(kind = 0) {
  const mat = new THREE.MeshDepthMaterial();
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uKind = { value: kind };
    shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', SHADE_OF_LEAF);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uKind;\nattribute vec4 aSway;\n${FORM_GLSL}`)
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_ALPHAMAP\nvAlphaMapUv.x += uKind * 0.2;\n#endif')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
transformed = limbGone( instanceMatrix[ 3 ].xz, aSway ) ? vec3( 0.0 ) : bent( transformed, instanceMatrix[ 3 ].xz, aSway );`);
  };
  mat.customProgramCacheKey = () => 'tree-stands';
  return mat;
}
