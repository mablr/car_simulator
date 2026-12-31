import * as THREE from 'three';
import { CAR_SHAPE, CAR_SHAPE_GLSL } from './carShape';
import { CLIMATE, CLOUD_HIGH, CLOUD_TILE, cloudOver } from './climate';
import { CAR, FINE, PLAN, SUN_LOOK, WIDE } from './softShadows';
import { HEADLIGHT, HEADLIGHT_GLSL } from './headlight';
import { CAR_SHADE } from './photo';
import { AERIAL_UNIFORM } from './aerial';
import { TRAIL_GLSL } from './aerosol';

/** A disc rather than a square, whose corners would be empty: light and shade are worked out at its 17 points */
export function disc() {
  const at = [0, 0, 0];
  for (const r of [0.56, 1 / Math.cos(Math.PI / 8)]) for (let k = 0; k < 8; k++) {
    const a = ((k + 0.5) / 8) * Math.PI * 2;
    at.push(Math.cos(a) * r, Math.sin(a) * r, 0);
  }
  const index: number[] = [];
  for (let k = 0; k < 8; k++) {
    const n = (k + 1) % 8, [a, b, c, d] = [1 + k, 1 + n, 9 + k, 9 + n];
    index.push(0, a, b, a, c, d, a, d, b);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  g.setIndex(index);
  g.instanceCount = 0;
  return g;
}

const VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
#if NUM_DIR_LIGHTS > 0
	struct DirectionalLight { vec3 direction; vec3 color; };
	uniform DirectionalLight directionalLights[ NUM_DIR_LIGHTS ];
#endif
#if NUM_HEMI_LIGHTS > 0
	struct HemisphereLight { vec3 direction; vec3 skyColor; vec3 groundColor; };
	uniform HemisphereLight hemisphereLights[ NUM_HEMI_LIGHTS ];
#endif
uniform vec3 ambientLightColor;
#if defined( PLUME_SHADE ) && defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_DIR_LIGHT_SHADOWS > 0
	#define PLUME_SHADOWS
	uniform highp sampler2DShadow directionalShadowMap[ NUM_DIR_LIGHT_SHADOWS ];
	uniform mat4 directionalShadowMatrix[ NUM_DIR_LIGHT_SHADOWS ];
	uniform vec4 uSunPlan[ 17 ];
	${SUN_LOOK}
#endif
uniform vec4 uCarShade, uLampBox;
uniform vec3 uSkySun, uSkyGlow, uSunLight, uSkyHorizon, uCloudAt, uBeamAt, uBeam;
uniform mat3 uBeamTurn;
uniform float uNight, uWet, uFlash, uCloudCover;
uniform sampler2D uCloudMap, uLampMap;
#ifdef PLUME_CLOUD
	${TRAIL_GLSL}
	varying vec3 vDisc;
	uniform vec4 uTail;
	uniform vec3 uSkySide, uSkyAway;
#elif defined( PLUME_HAZE )
	// Where and when it rose; size, s it lasts, how dense, chance; colour; the wind so far, the ground there, and how it slopes along the wind
	attribute vec4 hazeFrom, hazeLook, hazeTint, hazeFoot;
	uniform float uNow;
	uniform vec2 uDrift;
#else
	attribute vec4 puffAt, puffLook, puffTint;
	attribute vec2 puffFoot;
#endif
#if ! defined( PLUME_HAZE ) || defined( PLUME_CLOUD )
	${CAR_SHAPE_GLSL}
#endif
${HEADLIGHT_GLSL}
varying vec4 vPuff;
varying vec4 vSun;
varying vec3 vSky, vGround, vGlow, vToSun;
varying vec2 vUp;

/** Share of the sun that gets to a point: one look at the shadow map for each corner, not one for each dot */
float plumeSun( vec3 p ) {
	float lit = 1.0;
	#ifdef PLUME_SHADOWS
		vec3 at = ( directionalShadowMatrix[ 0 ] * vec4( p, 1.0 ) ).xyz;
		// The finest that covers it, and the car, which has a map of its own
		vec2 off = abs( at.xy - uSunPlan[ ${FINE * 4 + 2} ].xy );
		lit = max( off.x, off.y ) < uSunPlan[ ${FINE * 4 + 2} ].z ? sunLook( directionalShadowMap[ 0 ], at, ${FINE} ) : sunLook( directionalShadowMap[ 0 ], at, ${WIDE} );
		lit = min( lit, sunLook( directionalShadowMap[ 0 ], at, ${CAR} ) );
		lit = 0.3 + 0.7 * lit;
	#endif
	if ( uCloudAt.z > 0.0 ) {
		vec2 up = ( p.xz + uSkySun.xz / max( uSkySun.y, 0.12 ) * ${CLOUD_HIGH.toFixed(1)} ) * ${(1 / CLOUD_TILE).toExponential(5)} + uCloudAt.xy;
		vec2 over = ${cloudOver('textureLod( uCloudMap, up, 0.0 ).rg', 'uCloudCover')};
		lit *= 1.0 - over.x * over.y * uCloudAt.z;
	}
	return lit;
}

void main() {
	#ifdef PLUME_CLOUD
		vec3 bell;
		vec4 stretch1 = trailAt( bell );
		vec4 tint = vec4( mix( vec3( 0.94, 0.95, 0.97 ), vec3( 0.6, 0.52, 0.43 ), trailWind.w ), 0.0 );
		vec3 middle = stretch1.xyz;
		float luck = fract( trailFrom.w * 7.31 + trailFrom.x * 0.37 ), other = fract( luck * 17.3 ), foot = trailFrom.y;
		// It rises from the wheels, low and narrow at first; and no two billows are as large and as high: all alike they would be a tube
		float grown = smoothstep( - 0.03, 0.2, uTrailNow.x - trailFrom.w ), billow = mix( 0.72, 1.24, other ) * mix( 0.5, 1.0, grown );
		bell.yz *= billow;
		middle.y = foot + ( middle.y - foot ) * mix( 0.45, 1.0, grown ) * mix( 0.78, 1.22, luck );
		float size = 0.5 * ( bell.y + bell.z ) * 1.6, turn = luck * 6.283, erode = 0.0, quad = floor( luck * 3.999 ), thick = stretch1.w * min( billow, 1.0 ) * grown;
		vec2 slope = vec2( 0.0 );
	#elif defined( PLUME_HAZE )
		float age = uNow - hazeFrom.w, t = age / hazeLook.y;
		vec4 tint = vec4( hazeTint.rgb, 0.0 );
		// Turbulence spreads it as the root of time; what it gains in size it loses in thickness
		float size = hazeLook.x * ( 1.0 + 0.75 * sqrt( max( age, 0.0 ) ) );
		vec2 blown = ( uDrift - hazeFoot.xy ) * ( 0.75 + 0.5 * hazeLook.w );
		vec3 middle = hazeFrom.xyz;
		middle.xz += blown;
		float foot = hazeFoot.z + clamp( hazeFoot.w, - 0.4, 0.4 ) * length( blown );
		middle.y = foot + size * 0.42 + 0.05 * age;
		float turn = hazeLook.w * 6.283 + ( hazeLook.w - 0.5 ) * 0.16 * age;
		float erode = 0.03 + 0.4 * t * t, quad = floor( fract( hazeLook.w * 7.13 ) * 3.999 );
		float thick = t < 0.0 || t > 1.0 ? 0.0 : hazeLook.z * smoothstep( 0.0, 0.9, age ) * pow( hazeLook.x / size, 0.7 ) * pow( 1.0 - t, 1.3 );
		vec2 slope = vec2( 0.0 );
	#else
		vec4 tint = puffTint;
		vec3 middle = puffAt.xyz;
		float size = puffAt.w, turn = puffLook.x, erode = puffLook.y, thick = puffLook.z, quad = puffLook.w, foot = puffTint.w;
		vec2 slope = puffFoot;
	#endif
	float c = cos( turn ), s = sin( turn );
	vec2 turned = vec2( c * position.x - s * position.y, s * position.x + c * position.y ) * size;
	vec3 camRight = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] ), camUp = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
	#ifdef PLUME_CLOUD
		// The bell as the eye sees it: where neighbours overlap they add up to one even body
		vec3 way = vec3( trailWay.x, 0.0, trailWay.y ), side = vec3( trailWay.y, 0.0, - trailWay.x );
		vec2 seenAs = vec2( length( vec3( dot( camRight, way ) * bell.x, dot( camRight, side ) * bell.y, camRight.y * bell.z ) ), length( vec3( dot( camUp, way ) * bell.x, dot( camUp, side ) * bell.y, camUp.y * bell.z ) ) );
		thick /= 6.2832 * seenAs.x * seenAs.y;
		// An eye that stands in it sees what of it lies ahead: that part is drawn a little way off. All of them share out the whole, so that nothing blinks as they pass
		vec3 ahead = - vec3( viewMatrix[ 0 ][ 2 ], viewMatrix[ 1 ][ 2 ], viewMatrix[ 2 ][ 2 ] );
		float off1 = dot( middle - cameraPosition, ahead ), least = 1.3 + 0.75 * size, deep1 = length( vec3( dot( ahead, way ) * bell.x, dot( ahead, side ) * bell.y, ahead.y * bell.z ) );
		if ( off1 < least ) {
			float share = 0.5 + 0.5 * tanh( clamp( 0.8 * off1 / deep1, - 9.0, 9.0 ) );
			middle += ahead * ( least - off1 );
			thick *= share * smoothstep( 0.1, 0.25, share );
		}
		vDisc = vec3( position.xy * 2.5, 30.0 );
		turned = vDisc.xy * seenAs;
	#endif
	vec3 p = middle + camRight * turned.x + camUp * turned.y;
	float camDist = distance( p, cameraPosition );
	// Too thin to see, or all of it in the lens: not drawn at all. That is settled for the whole puff: single corners taken away would tear it up
	vec3 toMiddle = middle - cameraPosition;
	#ifdef PLUME_CLOUD
		// The camera behind a fast car stands in it: what is left out must be little, or there would be none to see
		vec2 lens = vec2( 0.3 + 0.2 * size, 1.0 + 0.75 * size );
	#else
		vec2 lens = vec2( 0.5 + 0.35 * size, 1.9 + 1.25 * size );
	#endif
	bool seen = thick > 0.003 && dot( toMiddle, toMiddle ) + 1.18 * size * size > lens.x * lens.x;
	// Nothing in the lens. A large one would fill the whole picture sooner
	thick *= smoothstep( lens.x, lens.y, camDist );
	#if ! defined( PLUME_HAZE ) || defined( PLUME_CLOUD )
	{
		// None in the car itself, and thin against it: it never shows where a flat puff cuts through the bodywork
		vec3 off;
		thick *= smoothstep( 0.0, 0.3, carDistance( p, off ) );
	}
	#endif
	{
		// Thinner between the camera behind the car and its tail, so that wheels and road stay readable
		vec3 toCar = uCarShade.xyz + vec3( 0.0, 0.68, 0.0 ) - cameraPosition;
		float far2 = dot( toCar, toCar );
		if ( far2 > 4.0 && far2 < 144.0 ) {
			float along = dot( p - cameraPosition, toCar ) / far2;
			float beside = distance( p, cameraPosition + toCar * along );
			#ifdef PLUME_CLOUD
				// All of them together hide no more than so much of it, shared out by how long a piece of the way each fills. Settled for each dot: beside the car even the rim of a thick one is dense
				float most = mix( 0.18, 1.2, smoothstep( 0.6, 3.4, beside ) ) * min( 1.0, 3.6 * bell.x / sqrt( far2 ) );
				vDisc.z = mix( most, 30.0, smoothstep( 1.0, 1.25, along ) );
			#else
				thick *= mix( 1.0, mix( 0.24, 1.0, smoothstep( 0.32, 1.5, beside ) ), smoothstep( 0.04, 0.22, along ) * smoothstep( 0.98, 0.8, along ) );
			#endif
		}
	}
	vec4 mvPosition = viewMatrix * vec4( p, 1.0 );
	gl_Position = seen ? projectionMatrix * mvPosition : vec4( 2.0, 2.0, 2.0, 1.0 );
	#include <fog_vertex>
	vec2 at1 = position.xy;
	#ifdef PLUME_CLOUD
		// Each its own way round, or the same tatters would stand one behind the other like ribs
		at1 = vec2( c * at1.x + s * at1.y, c * at1.y - s * at1.x );
	#endif
	vPuff = vec4( ( quad + 0.01 + 0.98 * ( at1.x * 0.5 + 0.5 ) ) * 0.25, at1.y * 0.5 + 0.5, thick, ( p.y - foot - dot( slope, p.xz - middle.xz ) ) / ( 0.1 + 0.34 * size ) );

	float sun = plumeSun( p );
	vec3 sunward = vec3( 0.0, 1.0, 0.0 );
	vec3 direct = vec3( 0.0 );
	#if NUM_DIR_LIGHTS > 0
		sunward = directionalLights[ 0 ].direction;
		direct = directionalLights[ 0 ].color * sun;
	#endif
	// Where the sun is, as the picture of the puff sees it
	vToSun = vec3( vec2( c * sunward.x + s * sunward.y, c * sunward.y - s * sunward.x ), sunward.z );
	vec3 up = viewMatrix[ 1 ].xyz;
	vUp = vec2( c * up.x + s * up.y, c * up.y - s * up.x );
	vec3 sky = ambientLightColor, ground = ambientLightColor;
	#if NUM_HEMI_LIGHTS > 0
		sky += hemisphereLights[ 0 ].skyColor;
		ground += mix( hemisphereLights[ 0 ].groundColor, hemisphereLights[ 0 ].skyColor, 0.35 );
	#endif

	// Lamps: a street lamp has no side here, the car's own have a cone
	vec3 glow = vec3( 0.0 );
	if ( uNight > 0.02 ) {
		vec2 mapAt = ( p.xz - uLampBox.xy ) * uLampBox.zw;
		if ( mapAt.x > 0.0 && mapAt.y > 0.0 && mapAt.x < 1.0 && mapAt.y < 1.0 ) {
			vec2 lamps = textureLod( uLampMap, mapAt, 0.0 ).rg;
			if ( lamps.r > 0.002 ) {
				float below = lamps.g / lamps.r - p.y;
				glow += vec3( 1.0, 0.66, 0.34 ) * lamps.r * ( below > 0.0 ? 1.0 / ( 1.0 + below * below * 0.012 ) : exp( below * 0.9 ) ) * 1.5 * uNight * tint.rgb;
			}
		}
	}
	vec3 view = ( p - cameraPosition ) / max( camDist, 1e-3 );
	float toSun = dot( view, uSkySun );
	float sunUp = smoothstep( - 0.08, 0.14, uSkySun.y ) * ( 0.25 + 0.75 * sun );
	// Light goes on forwards through dust and mist: a broad lobe and a sharp one
	float broad = 1.3364 - 1.16 * toSun, sharp = 1.6724 - 1.64 * toSun;
	float phase = min( 0.0190 / ( broad * sqrt( broad ) ) + 0.0085 / ( sharp * sqrt( sharp ) ), 1.65 );
	#ifdef PLUME_CLOUD
		float mist = 1.0 - trailWind.w;
	#else
		float mist = smoothstep( 0.01, 0.09, tint.b - tint.r ) * smoothstep( 0.56, 0.74, tint.b );
	#endif
	float warm = smoothstep( 0.08, 0.28, tint.r - tint.b );
	float lowSun = smoothstep( 0.55, 0.03, uSkySun.y );
	vec3 sunCol = uSunLight * ( 0.58 + 0.32 * lowSun ) + uSkyGlow * ( 0.22 + 0.24 * lowSun );
	vec3 dustGlow = sunCol * mix( vec3( 1.04, 0.96, 0.84 ), vec3( 1.24, 0.88, 0.44 ), warm * 0.7 + lowSun * 0.45 );
	#ifdef PLUME_CLOUD
		// The sky all round it, not only the side where the sun goes down
		vec3 ring = 0.25 * ( uSkyHorizon + uSkyAway ) + 0.5 * uSkySide;
	#else
		vec3 ring = uSkyHorizon;
	#endif
	vec3 mistGlow = ring * 0.72 + sunCol * 0.45 + vec3( 0.18, 0.21, 0.24 ) * ( 1.0 - uNight );
	glow += mix( dustGlow, mistGlow, mist * 0.78 ) * phase * sunUp * ( 0.45 + 0.55 * tint.rgb );
	// Wet spray stays bright under a closed sky
	glow += ( ring * 0.42 + uFlash * 0.85 ) * mist * 0.72 * ( 1.0 - 0.6 * uNight ) * tint.rgb;
	if ( uBeam.y + uBeam.x > 0.02 ) {
		vec3 own = ( p - uBeamAt ) * uBeamTurn;
		vec3 tail = own - vec3( 0.0, 0.06, - uBeam.z );
		if ( tail.z < 0.45 && tail.z > - 9.5 && abs( tail.x ) < 3.4 ) {
			vec2 left = tail.xz + vec2( 0.64, 0.0 ), right = tail.xz - vec2( 0.64, 0.0 );
			float near2 = min( dot( left, left ), dot( right, right ) ) + tail.y * tail.y * 1.4;
			float behind = smoothstep( 0.45, - 0.45, tail.z ) * smoothstep( - 9.5, - 2.2, tail.z );
			glow += vec3( 0.42, 0.03, 0.01 ) * uBeam.y * mix( 0.6, 1.05, clamp( uNight * 1.35 + uWet * 0.28, 0.0, 1.0 ) ) * behind * 0.8 / ( 0.52 + near2 * 0.72 ) * ( 0.42 + 0.58 * tint.rgb );
		}
		if ( uNight > 0.04 && own.z > 0.35 && own.z < 28.0 ) {
			// Light goes round in it, so that it shines a little above the edge of the beam as well
			glow += ( headLight( own ) + 0.25 * headLight( own - vec3( 0.0, 0.09 * own.z, 0.0 ) ) ) * uBeam.x * uNight * 0.007 * ( 0.4 + 0.6 * tint.rgb );
		}
	}
	#ifdef PLUME_CLOUD
		if ( uTail.w > 0.02 ) {
			vec3 off = p - uTail.xyz;
			glow += vec3( 0.42, 0.03, 0.01 ) * uTail.w * 0.8 / ( 0.52 + dot( off, off ) * 0.72 );
		}
		// Most of it stands in the shade of the rest, the lower over the road the more: a measure of its own for each veil would show as rings
		float deep = mix( 0.48, 0.85, smoothstep( 0.0, 4.5, p.y - foot ) );
		// What stands upright is lit by the ring of sky around it as much as from above
		sky = mix( sky, ring * min( PI, 1.4 * dot( sky, vec3( 0.2126, 0.7152, 0.0722 ) ) / max( dot( ring, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-6 ) ), 0.6 );
		ground = mix( ground, sky, 0.6 );
		direct *= deep;
		glow *= 0.72 * deep;
	#endif
	vSun = vec4( direct * tint.rgb * RECIPROCAL_PI, erode );
	vSky = sky * tint.rgb * RECIPROCAL_PI;
	vGround = ground * tint.rgb * RECIPROCAL_PI;
	vGlow = glow;
}`;

const FRAGMENT = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform sampler2D uPuffs;
varying vec4 vPuff;
varying vec4 vSun;
varying vec3 vSky, vGround, vGlow, vToSun;
varying vec2 vUp;
#ifdef PLUME_CLOUD
	varying vec3 vDisc;
#endif
void main() {
	vec4 puff = texture2D( uPuffs, vPuff.xy );
	// Its rim dissolves into strands as it ages
	float wisp = mix( puff.a, puff.a * ( 0.52 + 0.72 * puff.b ), smoothstep( 0.02, 0.42, vSun.w ) );
	float cover = smoothstep( vSun.w, vSun.w + 0.54, wisp );
	float foot = clamp( vPuff.w, 0.0, 1.0 );
	float alpha = cover * vPuff.z * foot * foot * ( 3.0 - 2.0 * foot );
	#ifdef PLUME_CLOUD
		// Eddies push its outline in and out, further out the more: many smooth ones one behind the other would show as shells
		vec2 bell = vDisc.xy + ( puff.rg - 0.5 ) * 1.5;
		cover = max( exp( - 0.5 * dot( bell, bell ) ) - 0.044, 0.0 ) * 1.046 * smoothstep( 6.2, 3.0, dot( vDisc.xy, vDisc.xy ) );
		alpha = 1.0 - exp( - vDisc.z * ( 1.0 - exp( - vPuff.z * cover * ( 0.72 + 0.56 * puff.b ) / vDisc.z ) ) );
		// However thick, it thins out towards the rim, in tatters: or it would be a white disc with an edge
		alpha *= smoothstep( 0.0, 0.8, cover * ( 0.4 + 1.2 * puff.b ) );
		alpha *= foot * foot * ( 3.0 - 2.0 * foot );
	#endif
	if ( alpha < 0.004 ) discard;
	vec3 bulge = vec3( puff.rg * 2.0 - 1.0, 0.45 );
	#ifdef PLUME_CLOUD
		// One body: were each veil rounded for itself, their rims would show as rings one inside the other
		bulge.xy *= 0.5;
		cover = 0.5;
	#endif
	bulge *= inversesqrt( dot( bulge, bulge ) );
	// Light seeps round and through it: no side is quite dark, thick parts are darker away from the sun
	float facing = dot( bulge, vToSun );
	float lit = max( facing * 0.62 + 0.38, 0.0 ) * ( 1.0 - 0.3 * cover * ( 0.5 - 0.5 * facing ) );
	float rim = ( 0.34 + 0.66 * ( 1.0 - smoothstep( 0.16, 0.84, cover ) ) + 0.22 * puff.b ) * ( 1.0 - 0.38 * cover );
	vec3 colour = vSun.rgb * lit + mix( vGround, vSky, 0.5 + 0.5 * dot( bulge.xy, vUp ) ) + vGlow * rim;
	#ifdef PLUME_CLOUD
		// Heads of cloud with darker creases between them, and the darker the closer to the road
		colour *= mix( 0.62, 1.2, smoothstep( 0.15, 0.85, 0.65 * puff.b + 0.35 * puff.a ) ) * mix( 0.8, 1.06, clamp( vPuff.w * 0.3, 0.0, 1.0 ) );
	#endif
	gl_FragColor = vec4( colour, alpha );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}`;

/** Smoke, dust and mist: lit at the corners, so that each dot costs one look at a picture. @param haze veils that are written down once, and 'cloud' those of `cloud.ts` */
export function plumeMaterial(puffs: { value: THREE.Texture }, shade: boolean, own: Record<string, THREE.IUniform> = {}, haze: boolean | 'cloud' = false) {
  const u = CLIMATE;
  const material = new THREE.ShaderMaterial({
    name: haze === 'cloud' ? 'Veils' : haze ? 'Haze' : 'Smoke', transparent: true, depthWrite: false, lights: true, fog: true,
    defines: { ...(shade && { PLUME_SHADE: '' }), ...(haze && { PLUME_HAZE: '' }), ...(haze === 'cloud' && { PLUME_CLOUD: '' }) },
    uniforms: {
      uAerial: AERIAL_UNIFORM,
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights), ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      ...CAR_SHAPE, uPuffs: puffs, uCarShade: CAR_SHADE, uSkySun: u.uSkySun, uSkyGlow: u.uSkyGlow, uSunLight: u.uSunLight, uSkyHorizon: u.uSkyHorizon, uSkySide: u.uSkySide, uSkyAway: u.uSkyAway, uNight: u.uNight, uWet: u.uWet, uFlash: u.uFlash,
      uCloudMap: u.uCloudMap, uCloudAt: u.uCloudAt, uCloudCover: u.uCloudCover, uLampMap: u.uLampMap, uLampBox: u.uLampBox, uBeamAt: u.uBeamAt, uBeamTurn: u.uBeamTurn, uBeam: u.uBeam, ...HEADLIGHT, uSunPlan: { value: PLAN }, ...own,
    },
    vertexShader: VERTEX, fragmentShader: FRAGMENT,
  });
  return material;
}

const FLOATS = 16;

/**
 * What is left of a plume once the car has gone: thin veils that hang over the road for a long time, spread and go with the
 * wind. Each is written down once; the graphics card does the rest.
 */
export class Haze {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly now = { value: 0 };
  /** How far the wind has carried things since the beginning, m */
  private readonly drift = { value: new THREE.Vector2() };
  private next = 0;
  private until = 0;

  constructor(readonly max: number, puffs: { value: THREE.Texture }, shade: boolean, private readonly heightAt: (x: number, z: number) => number) {
    const g = disc();
    this.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(max * FLOATS), FLOATS);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    ['hazeFrom', 'hazeLook', 'hazeTint', 'hazeFoot'].forEach((name, i) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    this.mesh = new THREE.Mesh(g, plumeMaterial(puffs, shade, { uNow: this.now, uDrift: this.drift }, true));
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;
  }

  get lively() { return this.now.value < this.until; }

  clear() {
    this.next = this.until = this.now.value = 0;
    this.drift.value.set(0, 0);
    this.mesh.geometry.instanceCount = 0;
    this.buffer.clearUpdateRanges();
    this.mesh.visible = false;
  }

  /** @param size m from its middle to its rim at first @param life s @param thick 0 to 1 */
  leave(x: number, z: number, size: number, life: number, thick: number, r: number, g: number, b: number, wind: THREE.Vector2) {
    const o = this.next * FLOATS, d = this.buffer.array as Float32Array, floor = this.heightAt(x, z);
    const w = Math.max(wind.length(), 0.01);
    const slope = (this.heightAt(x + (wind.x / w) * 6, z + (wind.y / w) * 6) - floor) / 6;
    d.set([x, floor, z, this.now.value, size, life, thick, Math.random(), r, g, b, 0, this.drift.value.x, this.drift.value.y, floor, slope], o);
    this.buffer.addUpdateRange(o, FLOATS);
    this.buffer.needsUpdate = true;
    this.mesh.geometry.instanceCount = Math.max(this.mesh.geometry.instanceCount, this.next + 1);
    this.next = (this.next + 1) % this.max;
    this.until = Math.max(this.until, this.now.value + life);
  }

  update(dt: number, wind: THREE.Vector2) {
    if (!this.until) return;
    this.now.value += dt;
    this.drift.value.addScaledVector(wind, dt);
    this.mesh.visible = this.lively;
    if (!this.lively) this.clear();
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
