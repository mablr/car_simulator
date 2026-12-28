import * as THREE from 'three';
import { photo } from './photo';
import { chosenQuality, COST } from './quality';
import { chainOnBeforeCompile, translucent } from './shaders';
import { drawn } from './texture';

/** Shared by everything that moves in the wind, s */
export const WIND_TIME = { value: 0 };
/** Seen from this spot (x, z), trees are drawn in full up to z metres, and as a mere outline beyond w metres */
export const TREE_FOCUS = { value: new THREE.Vector4(0, 0, 0, 200) };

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
    image.src = `${import.meta.env.BASE_URL}textures/${size}/${file}.avif`;
    await image.decode();
    const t = new THREE.Texture(image);
    t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 4;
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
  const map = drawn(256, 256, (ctx) => {
    for (let i = 0; i < 900; i++) {
      const a = Math.random() * 6.3, r = Math.sqrt(Math.random()) * 104, v = 0.5 + (i / 900) * 0.5;
      ctx.fillStyle = `rgb(${88 * v} ${116 * v} ${50 * v})`;
      ctx.beginPath();
      ctx.ellipse(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 10, 5, Math.random() * 6.3, 0, 7);
      ctx.fill();
    }
  }, 4);
  map.repeat.set(5, 2);
  return map;
}

const SWAY = /* glsl */ `
uniform float uWind;
uniform vec4 uTreeFocus;
#ifdef TREE_FADES
	varying vec2 vShown;
#endif
attribute vec4 aSway;
#ifdef TREE_PUSHED
	attribute vec3 aPush;
#endif
#ifdef TREE_PARTS
	attribute float aParts;
#endif
#ifdef TREE_CUT
	attribute float aCut;
	varying vec3 vCut;
#endif
`;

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
	float own = dot( stands, vec2( 0.37, 0.53 ) );
	float gust = 0.55 + 0.45 * sin( uWind * 0.43 - dot( stands, vec2( 0.031, 0.022 ) ) ) * sin( uWind * 0.19 + 1.3 );
	vec2 wind = vec2( 0.81, 0.58 );
	vec2 lean = wind * gust * ( 0.6 + 0.4 * sin( uWind * 1.25 + own ) ) * 0.0011;
	vec3 shake = vec3( 0.0 );
	#ifdef TREE_PARTS
		lean = vec2( 0.0 ); // what lies on the ground only rustles
		gust *= 0.4;
	#endif
	#ifdef TREE_PUSHED
		lean += aPush.xy;
		shake = aPush.z * aSway.y * vec3( sin( uWind * 31.0 + aSway.x * 40.0 ), 0.7 * sin( uWind * 37.0 + aSway.x * 60.0 ), sin( uWind * 27.0 + aSway.x * 50.0 ) );
	#endif
	#ifndef TREE_STILL
		float limb = sin( uWind * 1.7 + aSway.x * 6.28 + own );
		shake += aSway.y * gust * ( vec3( wind.x, 0.45, wind.y ) * limb * 0.075 );
		#ifdef TREE_LEAVES
			float leaf = dot( position, vec3( 3.1, 4.7, 3.7 ) ) + own;
			shake += aSway.y * ( 0.35 + 0.65 * gust ) * 0.022 * vec3( sin( uWind * 5.3 + leaf ), sin( uWind * 6.7 + leaf * 1.3 ), sin( uWind * 4.9 + leaf * 0.8 ) );
		#endif
	#endif
	vec3 moved = vec3( lean.x * up * up, 0.0, lean.y * up * up );
	moved.y = - dot( moved.xz, moved.xz ) / max( 2.0 * up, 0.5 );
	transformed += ( moved + shake ) * grown / size;
	#ifdef TREE_PARTS
		if ( ( ( int( aParts ) >> int( aSway.w + 0.5 ) ) & 1 ) == 0 ) transformed = vec3( 0.0 );
	#endif
	#ifdef TREE_FADES
		// One way of drawing a tree melts into the next: each gets the share of pixels the other leaves
		float away = distance( stands, uTreeFocus.xy );
		float close = 1.0 - smoothstep( uTreeFocus.z * 0.62, uTreeFocus.z, away );
		#ifdef TREE_LEAVES
			float remote = smoothstep( uTreeFocus.w * 0.72, uTreeFocus.w, away );
		#else
			float remote = smoothstep( uTreeFocus.w + 40.0, uTreeFocus.w + 90.0, away );
		#endif
		#if defined( TREE_LIGHT )
			vShown = vec2( close, 1.0 - remote );
		#elif defined( TREE_STILL )
			vShown = vec2( 1.0 - remote, 1.0 );
		#else
			vShown = vec2( 0.0, close );
		#endif
		if ( vShown.x >= vShown.y ) transformed = vec3( 0.0 );
	#endif
}
`;

type Part = 'full' | 'light' | 'far' | 'felled' | 'loose';

function sway<T extends THREE.MeshStandardMaterial>(mat: T, part: Part, leaves: boolean): T {
  const flags = [leaves && 'TREE_LEAVES', (part === 'full' || part === 'felled') && 'TREE_PUSHED', part === 'light' && 'TREE_LIGHT', (part === 'far' || part === 'loose') && 'TREE_STILL', part !== 'felled' && part !== 'loose' && 'TREE_FADES', part === 'felled' && 'TREE_PARTS', part === 'felled' && !leaves && 'TREE_CUT'].filter(Boolean) as string[];
  const defines = flags.map((f) => `#define ${f}\n`).join('');
  return chainOnBeforeCompile<T>(mat, `tree-${flags.join('-')}`, (shader) => {
    shader.uniforms.uWind = WIND_TIME;
    shader.uniforms.uTreeFocus = TREE_FOCUS;
    shader.vertexShader = defines + shader.vertexShader
      .replace('#include <common>', `#include <common>\n${SWAY}${leaves ? 'attribute float aKind;\n' : ''}`)
      .replace('#include <begin_vertex>', MOVE)
      .replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\n\tvColor.rgb *= aSway.z;\n#endif');
    shader.fragmentShader = defines + shader.fragmentShader;
    if (flags.includes('TREE_FADES')) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vShown;')
        .replace('#include <clipping_planes_fragment>', /* glsl */ `
#include <clipping_planes_fragment>
if ( vShown.x > 0.0 || vShown.y < 1.0 ) {
	float grain = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
	if ( grain < vShown.x || grain >= vShown.y ) discard;
}`);
    }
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
    if (!leaves) return;
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', /* glsl */ `
#include <uv_vertex>
vMapUv = ( mapTransform * vec3( uv + vec2( aKind * 0.2, 0.0 ), 1.0 ) ).xy;
#ifdef USE_ALPHAMAP
	vAlphaMapUv = vMapUv;
#endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <alphamap_fragment>', /* glsl */ `
#ifdef USE_ALPHAMAP
	vec4 leafNr = texture2D( alphaMap, vAlphaMapUv );
	vec2 leafDx = dFdx( vAlphaMapUv ) * vec2( textureSize( alphaMap, 0 ) ), leafDy = dFdy( vAlphaMapUv ) * vec2( textureSize( alphaMap, 0 ) );
	// Averaged from afar, gaps would eat the leaves: make up for it
	diffuseColor.a *= leafNr.g * ( 1.0 + 0.16 * max( 0.0, 0.5 * log2( max( dot( leafDx, leafDx ), dot( leafDy, leafDy ) ) ) ) );
#endif`)
      // A crown is lit as a whole, whichever side of a leaf one sees
      .replace('#include <normal_fragment_maps>', /* glsl */ `
#include <normal_fragment_maps>
normal = normalize( vNormal );
#if defined( TREE_PUSHED ) && defined( USE_ALPHAMAP )
{
	vec3 q0 = dFdx( - vViewPosition ), q1 = dFdy( - vViewPosition );
	vec2 st0 = dFdx( vAlphaMapUv ), st1 = dFdy( vAlphaMapUv );
	float turned = st0.x * st1.y - st1.x * st0.y;
	vec3 t = ( q0 * st1.y - q1 * st0.y ) * sign( turned ), b = ( q1 * st0.x - q0 * st1.x ) * sign( turned );
	vec2 slope = leafNr.rb * 2.0 - 1.0;
	normal = normalize( normal + 0.85 * ( slope.x * t / max( length( t ), 1e-6 ) + slope.y * b / max( length( b ), 1e-6 ) ) );
}
#endif`);
  });
}

export function leafMaterial(part: Part, needles = false) {
  const { map, relief } = (needles && needlePictures) || (pictures ??= { map: drawnLeaves() });
  const mat = new THREE.MeshStandardMaterial({ map, alphaTest: 0.42, roughness: 0.85, side: THREE.DoubleSide, envMapIntensity: 0.3 });
  if (relief) mat.alphaMap = relief;
  return sway(translucent(mat), part, true);
}

export function barkMaterial(part: Part, drawing: THREE.Texture) {
  const mat = new THREE.MeshStandardMaterial({ map: drawing, roughness: 0.95 });
  if (part === 'felled') mat.side = THREE.DoubleSide;
  return sway(photo(mat, 'bark', { replace: true, relief: 1.3 }), part, false);
}

/** Shadows of trees in pieces: only the pieces that are there */
export function piecesDepth(leaves: boolean) {
  const mat = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 aSway;\nattribute float aParts;\nattribute float ${leaves ? 'aKind' : 'aCut'};`)
      .replace('#include <uv_vertex>', leaves ? '#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = ( mapTransform * vec3( uv + vec2( aKind * 0.2, 0.0 ), 1.0 ) ).xy;\n#endif\n#ifdef USE_ALPHAMAP\nvAlphaMapUv = vMapUv;\n#endif' : '#include <uv_vertex>')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
${leaves ? '' : 'if ( aCut > 0.0 ) transformed.y = max( transformed.y, aCut );\nif ( aCut < 0.0 ) transformed.y = min( transformed.y, - aCut );'}
if ( ( ( int( aParts ) >> int( aSway.w + 0.5 ) ) & 1 ) == 0 ) transformed = vec3( 0.0 );`);
  };
  mat.customProgramCacheKey = () => `tree-pieces-${leaves}`;
  return mat;
}
