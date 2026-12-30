import * as THREE from 'three';
import { isF1Car } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { CLIMATE, type Daylight } from './climate';
import { asSheet, SHEET } from './grade';
import { Pass } from './pass';
import { isHandheld } from './quality';

const FULL = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }';
/** How long the shutter stays open, s */
const SHUTTER = 1 / 90;
/** The longest a point is drawn out, as a share of the height of the picture */
const LONGEST = 0.042;
/** Air is looked through this far, m */
const REACH = 112;

/** The pyramid of ever smaller pictures starts at a quarter of the width */
const FIRST = 4;
const LEVELS = 5;
/** Shade in corners is looked for this far around, m */
const CORNER = 1.15;

/**
 * Everything between the light of the scene and the dots of the screen.
 *
 * The scene is drawn once, as light and not yet as colours for the screen, onto a sheet that may have fewer dots than
 * the screen. Then, on small pictures: the shade in corners (from the depth), the light that hangs in the air (walking
 * each line of sight through the shadow map that is there anyway, and past the lamps), and a pyramid of blurred
 * pictures that is both the glare of the lens and the light meter. A single last pass puts it all together, blurs what
 * moves past, and develops the print: the costly grading runs once for each dot and not once for each layer of things.
 */
export class Lens {
  /** Whether things that move past are blurred */
  blur = true;
  /** Light in the air, and shade in corners: the first to go on a slow machine */
  airy = true;
  bloom: boolean;
  /** Dots of the sheet for each dot of the screen, a side */
  scale = 1;
  readonly sheet: THREE.WebGLRenderTarget;
  private readonly air: THREE.WebGLRenderTarget;
  private readonly soft: THREE.WebGLRenderTarget;
  private readonly corners?: THREE.WebGLRenderTarget;
  private readonly cornersSoft?: THREE.WebGLRenderTarget;
  /** Quarter, eighth ... of the picture */
  private readonly pyramid: THREE.WebGLRenderTarget[] = [];
  /** A single dot: how far the eye has opened */
  private readonly eye: THREE.WebGLRenderTarget;
  /** The finished picture, before it is drawn larger */
  private flat?: THREE.WebGLRenderTarget;
  private readonly gather: Pass;
  private readonly smooth: Pass;
  private readonly occlude?: Pass;
  private readonly occludeSmooth?: Pass;
  private readonly shrinkFirst: Pass;
  private readonly shrink: Pass;
  private readonly spread: Pass;
  private readonly meter: Pass;
  private readonly show: Pass;
  private enlarge?: Pass;
  private metered = false;
  private readonly size = new THREE.Vector2();
  private readonly view = new THREE.Matrix4();
  private readonly viewBefore = new THREE.Matrix4();
  private readonly body = new THREE.Matrix4();
  private readonly bodyBefore = new THREE.Matrix4();
  private readonly unview = new THREE.Matrix4();
  private readonly at = new THREE.Vector3(NaN, 0, 0);
  private readonly one = new THREE.Vector3(1, 1, 1);
  private seenFrom = '';

  /**
   * @param coarse how many dots of the screen share one of the air, a side.
   * @param steps along each line of sight
   * @param taps motion blur taps
   * @param bloom glare of bright things
   * @param shade whether corners are darker
   */
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly sun: THREE.DirectionalLight,
    private readonly coarse: number,
    steps: number,
    taps: number,
    bloom = false,
    shade = false,
  ) {
    this.bloom = bloom;
    const has = (name: string) => renderer.extensions.has(name);
    // As small as eight bits a colour, but it keeps the sun apart from a white wall
    const light: THREE.RenderTargetOptions = has('EXT_color_buffer_float')
      ? { type: THREE.UnsignedInt101111Type, format: THREE.RGBFormat }
      : { type: has('EXT_color_buffer_half_float') ? THREE.HalfFloatType : THREE.UnsignedByteType };
    // Phones draw tile by tile, where two looks a dot cost little; four would eat their memory.
    // On HiDPI desktop screens (> 1.2 DPR), 2x MSAA halves resolve bandwidth with crisp edges.
    const dpr = renderer.getPixelRatio?.() ?? 1;
    this.sheet = asSheet(new THREE.WebGLRenderTarget(1, 1, { ...light, samples: isHandheld() ? 2 : (dpr > 1.2 ? 2 : 4), depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType), generateMipmaps: false }));
    const small = (more: THREE.RenderTargetOptions = {}) => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, ...more });
    this.air = small();
    this.soft = small();
    this.eye = small();
    for (let i = 0; i < LEVELS; i++) this.pyramid.push(small({ ...light, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }));
    const u = CLIMATE;
    const depth = { value: this.sheet.depthTexture };
    const range = { value: new THREE.Vector2(0.1, 10000) };
    const wide = { value: new THREE.Vector2(1, 1) };
    const far = /* glsl */ `
uniform vec2 uRange;
/** Distance along the view, m, of a depth as the graphics chip keeps it */
float away( float d ) { return uRange.x * uRange.y / ( uRange.y - d * ( uRange.y - uRange.x ) ); }
`;
    if (shade) {
      this.corners = small({ format: THREE.RGFormat });
      this.cornersSoft = small({ format: THREE.RGFormat });
      // Jimenez et al., "Practical real-time strategies for accurate indirect occlusion", 2016: how much of the sky above a
      // spot is free, from the highest things to both sides in a few directions
      this.occlude = new Pass(new THREE.ShaderMaterial({
        name: 'Corners', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
        uniforms: { uDepth: depth, uRange: range, uWide: wide },
        vertexShader: FULL,
        fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uDepth;
uniform vec2 uWide;
${far}
vec3 spot( vec2 at ) {
	// Beyond the edge the last dot has to stay where it is, or the road ahead of it bends upwards
	// And always the middle of a dot: half the dots lie on a corner between four, where chance decides which depth is read
	ivec2 size = textureSize( uDepth, 0 ), i = clamp( ivec2( floor( at * vec2( size ) + 0.01 ) ), ivec2( 0 ), size - 1 );
	at = ( vec2( i ) + 0.5 ) / vec2( size );
	float d = away( texelFetch( uDepth, i, 0 ).r );
	return vec3( ( at * 2.0 - 1.0 ) * uWide * d, - d );
}
/** Of the two neighbours, unless it is no other dot at all, at the edge of the picture */
vec3 nearer( vec3 a, vec3 b ) { return dot( b, b ) == 0.0 || ( dot( a, a ) > 0.0 && abs( a.z ) < abs( b.z ) ) ? a : b; }
/** 1 close by, 0 at the end of the reach, and 0 for a look that came back to the very same dot */
float counts( float far1, float reach ) { return far1 > 1e-3 ? clamp( 1.6 - 1.6 * far1 / reach, 0.0, 1.0 ) : 0.0; }
void main() {
	vec3 p = spot( vAt );
	float deep = - p.z;
	gl_FragColor = vec4( 1.0, min( deep, 2000.0 ), 0.0, 1.0 );
	float fade = 1.0 - smoothstep( 45.0, 90.0, deep );
	if ( fade <= 0.0 ) return;
	vec2 dot1 = 1.0 / vec2( textureSize( uDepth, 0 ) );
	// The nearer neighbour on each side belongs to the same surface
	vec3 r = spot( vAt + vec2( dot1.x, 0.0 ) ) - p, l = p - spot( vAt - vec2( dot1.x, 0.0 ) );
	vec3 t = spot( vAt + vec2( 0.0, dot1.y ) ) - p, b = p - spot( vAt - vec2( 0.0, dot1.y ) );
	vec3 n = normalize( cross( nearer( r, l ), nearer( t, b ) ) );
	float radius = min( ${CORNER.toFixed(2)}, deep * 0.45 );
	vec2 reach = 0.5 * radius / ( deep * uWide );
	vec3 v = normalize( - p );
	ivec2 dots = ivec2( gl_FragCoord.xy ) & 1;
	float turn = ( float( dots.x ^ dots.y ) * 2.0 + float( dots.y ) ) * 0.25;
	float free = 0.0;
	for ( int s = 0; s < 2; s ++ ) {
		float phi = ( float( s ) + turn ) * 1.5707963;
		vec2 way = vec2( cos( phi ), sin( phi ) );
		vec3 along = vec3( way, 0.0 ), ortho = along - dot( along, v ) * v, axis = normalize( cross( along, v ) );
		vec3 inPlane = n - axis * dot( n, axis );
		float len = max( length( inPlane ), 1e-4 );
		float cosN = clamp( dot( inPlane, v ) / len, -1.0, 1.0 );
		float lean = sign( dot( ortho, inPlane ) ) * acos( cosN );
		// Nothing is darker than the surface's own horizon
		float low0 = cos( lean + 1.5707963 ), low1 = cos( lean - 1.5707963 ), top0 = low0, top1 = low1;
		for ( int i = 0; i < 3; i ++ ) {
			float q = ( float( i ) + 0.35 + 0.65 * fract( turn + 0.618 * float( s ) ) ) / 3.0;
			vec2 off = way * reach * q * q;
			// At least one dot away, or a flat road shades itself
			off += sign( way ) * dot1 * abs( way ) * 1.2;
			vec3 e = spot( vAt + off ) - p, f = spot( vAt - off ) - p;
			float le = max( length( e ), 1e-4 ), lf = max( length( f ), 1e-4 );
			top0 = max( top0, mix( low0, dot( e, v ) / le, counts( le, radius ) ) );
			top1 = max( top1, mix( low1, dot( f, v ) / lf, counts( lf, radius ) ) );
		}
		float h0 = - acos( clamp( top1, -1.0, 1.0 ) ), h1 = acos( clamp( top0, -1.0, 1.0 ) ), sinN = sin( lean );
		free += len * 0.25 * ( ( cosN + 2.0 * h0 * sinN - cos( 2.0 * h0 - lean ) ) + ( cosN + 2.0 * h1 * sinN - cos( 2.0 * h1 - lean ) ) );
	}
	free = clamp( free * 0.5, 0.05, 1.0 );
	gl_FragColor.r = mix( 1.0, free, fade );
}`,
      }));
      this.occludeSmooth = new Pass(new THREE.ShaderMaterial({
        name: 'CornersSmooth', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
        uniforms: { uRaw: { value: this.corners.texture } },
        vertexShader: FULL,
        fragmentShader: /* glsl */ `
uniform sampler2D uRaw;
void main() {
	ivec2 at = ivec2( gl_FragCoord.xy ), rim = textureSize( uRaw, 0 ) - 1;
	vec2 c = texelFetch( uRaw, at, 0 ).rg;
	float sum = 0.0, all = 0.0;
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		vec2 n = texelFetch( uRaw, clamp( at + ivec2( x, y ), ivec2( 0 ), rim ), 0 ).rg;
		float w = float( ( 2 - abs( x ) ) * ( 2 - abs( y ) ) ) * ( 0.02 + step( abs( n.g - c.g ), 0.06 * c.g + 0.1 ) );
		sum += n.r * w;
		all += w;
	}
	gl_FragColor = vec4( sum / all, c.g, 0.0, 1.0 );
}`,
      }));
    }
    this.gather = new Pass(new THREE.ShaderMaterial({
      name: 'Air', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: {
        uDepth: depth, uRange: range, uShade: { value: null }, uToShade: { value: new THREE.Matrix4() }, uEye: { value: new THREE.Vector3() }, uUnview: { value: new THREE.Matrix4() }, uForward: { value: new THREE.Vector3() },
        uToLight: { value: new THREE.Vector3() }, uLight: { value: new THREE.Color() }, uThick: { value: 0 }, uGround: { value: 0 }, uExposure: { value: 1 },
        uNight: u.uNight, uRain: u.uRain, uLampMap: u.uLampMap, uLampBox: u.uLampBox, uBeamAt: u.uBeamAt, uBeam: u.uBeam, uBeamTurn: u.uBeamTurn,
      },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uDepth, uLampMap;
uniform highp sampler2DShadow uShade;
uniform mat4 uToShade, uUnview;
uniform mat3 uBeamTurn;
uniform vec4 uLampBox;
uniform vec3 uEye, uForward, uToLight, uLight, uBeamAt, uBeam;
uniform float uThick, uGround, uExposure, uNight, uRain;
${far}
void main() {
	float deep = away( textureLod( uDepth, vAt, 0.0 ).r );
	vec4 end = uUnview * vec4( vAt * 2.0 - 1.0, 1.0, 1.0 );
	vec3 ray = normalize( end.xyz / end.w - uEye );
	float reach = min( deep / max( dot( ray, uForward ), 0.1 ), ${REACH.toFixed(1)} );
	// Four neighbours look at different places in turn, and are mixed afterwards: four times the steps for free
	ivec2 dot1 = ivec2( gl_FragCoord.xy ) & 1;
	float shift = ( float( dot1.x ^ dot1.y ) * 2.0 + float( dot1.y ) + 0.5 ) * 0.25;
	// Dual-lobe Mie phase: broad atmospheric scatter + tight golden-hour crepuscular sun-shaft lobe
	float along = dot( ray, uToLight );
	float lowSun = smoothstep( 0.55, 0.06, uToLight.y ) * ( 1.0 - smoothstep( 0.15, 0.72, uNight ) );
	float broad = 0.006 + 0.066 / pow( max( 1.3364 - 1.16 * along, 0.08 ), 1.5 );
	float tight = 0.032 / pow( max( 1.6724 - 1.64 * along, 0.06 ), 1.5 );
	float phase = broad + tight * ( 0.32 + 1.05 * lowSun );
	// Headlight scattering works in Dusk, Night, Mist, Rain, and Storm (not just pitch-black night)
	float mistAtmo = smoothstep( 0.0014, 0.0062, uThick );
	float beamAtmo = max( uNight, clamp( uRain * 0.78 + mistAtmo * 0.88, 0.0, 1.0 ) );
	bool hasStreet = uNight > 0.02;
	bool hasBeam = uBeam.x > 0.01 && beamAtmo > 0.05;
	vec4 a = uToShade * vec4( uEye, 1.0 ), b = uToShade * vec4( ray, 0.0 );
	float lit = 0.0;
	vec3 street = vec3( 0.0 );
	vec3 head = vec3( 0.0 );
	for ( int i = 0; i < ${steps}; i ++ ) {
		// Closer together near the eye
		float u = ( float( i ) + shift ) / ${steps.toFixed(1)}, t = u * u * reach, wide = 2.0 * u * reach / ${steps.toFixed(1)};
		vec3 p = uEye + ray * t;
		float thick = wide * exp( - max( p.y - uGround, 0.0 ) * 0.03 );
		vec3 s = a.xyz + b.xyz * t;
		vec2 rim = abs( s.xy - 0.5 );
		lit += thick * ( max( rim.x, rim.y ) < 0.5 && s.z < 1.0 ? textureLod( uShade, s, 0.0 ) : 1.0 );
		if ( hasStreet ) {
			vec2 on = ( p.xz - uLampBox.xy ) * uLampBox.zw;
			if ( on.x > 0.0 && on.y > 0.0 && on.x < 1.0 && on.y < 1.0 ) {
				vec2 lamp = textureLod( uLampMap, on, 0.0 ).rg;
				if ( lamp.r > 0.002 ) {
					float below = lamp.g / lamp.r - p.y;
					// The light hangs together around the lamp and widens towards the ground
					street += vec3( 1.0, 0.66, 0.34 ) * thick * lamp.r * lamp.r * ( below > 0.0 ? 1.0 / ( 1.0 + below * below * 0.05 ) : exp( below * 1.6 ) ) * 3.4;
				}
			}
		}
		if ( hasBeam ) {
			vec3 own = ( p - uBeamAt ) * uBeamTurn;
			if ( own.z > 0.15 && own.z < 46.0 ) {
				// Twin headlight lobes converging smoothly down the road
				float zInv = 1.0 / ( own.z + 0.55 );
				float sL = ( own.x - 0.56 ) * zInv;
				float sR = ( own.x + 0.56 ) * zInv;
				float high = own.y * zInv;
				float twin = exp( - sL * sL * 14.0 ) + exp( - sR * sR * 14.0 );
				float cut = smoothstep( 0.05, - 0.03, high ) * smoothstep( - 0.48, - 0.04, high );
				head += vec3( 1.0, 0.94, 0.83 ) * thick * uBeam.x * twin * cut * 195.0 / ( 24.0 + dot( own, own ) );
			} else if ( own.z < - uBeam.z && own.z > - ( uBeam.z + 8.0 ) && uBeam.y > 0.05 ) {
				// Subtle crimson volumetric glow behind rear taillights in mist/rain/night
				float rz = - uBeam.z - own.z;
				float spread = ( own.x * own.x + ( own.y - 0.05 ) * ( own.y - 0.05 ) * 1.8 ) / ( 0.45 + rz * rz * 0.35 );
				head += vec3( 1.0, 0.10, 0.04 ) * thick * uBeam.y * exp( - spread * 2.2 ) * 18.0 / ( 4.0 + rz * rz );
			}
		}
	}
	vec3 sunTint = mix( vec3( 1.0 ), vec3( 1.12, 0.95, 0.78 ), lowSun * 0.65 );
	vec3 sunAir = uLight * sunTint * lit * phase * uThick;
	vec3 streetAir = street * uNight * 2.5 * uThick;
	vec3 beamAir = head * ( 0.45 + 1.95 * beamAtmo ) * max( uThick, 0.0022 );
	vec3 light = ( sunAir + streetAir + beamAir ) * uExposure;
	gl_FragColor = vec4( min( light, 60.0 ), min( deep, 2000.0 ) );
}`,
    }));
    this.smooth = new Pass(new THREE.ShaderMaterial({
      name: 'AirSmooth', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { uAir: { value: this.air.texture } },
      vertexShader: FULL,
      // One, two, one: exactly what makes the four different neighbours even
      fragmentShader: /* glsl */ `
uniform sampler2D uAir;
void main() {
	ivec2 at = ivec2( gl_FragCoord.xy ), rim = textureSize( uAir, 0 ) - 1;
	vec4 c = texelFetch( uAir, at, 0 );
	vec3 sum = vec3( 0.0 );
	float all = 0.0;
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		vec4 n = texelFetch( uAir, clamp( at + ivec2( x, y ), ivec2( 0 ), rim ), 0 );
		float w = float( ( 2 - abs( x ) ) * ( 2 - abs( y ) ) ) * ( 0.02 + step( abs( min( n.a, 110.0 ) - min( c.a, 110.0 ) ), 0.12 * c.a + 0.3 ) );
		sum += n.rgb * w;
		all += w;
	}
	gl_FragColor = vec4( sum / all, c.a );
}`,
    }));
    this.shrinkFirst = new Pass(new THREE.ShaderMaterial({
      name: 'ShrinkFirst', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { uPicture: { value: this.sheet.texture }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uPicture;
uniform vec2 uTexel;
${SHEET}
void main() {
	// Sixteen dots in four looks. Single glittering ones count for less, or they would flicker as large blots.
	vec3 sum = vec3( 0.0 );
	float all = 0.0;
	for ( int k = 0; k < 4; k ++ ) {
		vec3 c = min( fromSheet( textureLod( uPicture, vAt + uTexel * ( vec2( k & 1, k >> 1 ) * 2.0 - 1.0 ), 0.0 ).rgb ), vec3( 400.0 ) );
		float w = 1.0 / ( 1.0 + max( max( c.r, c.g ), c.b ) );
		sum += c * w;
		all += w;
	}
	gl_FragColor = vec4( sum / all, 1.0 );
}`,
    }));
    this.shrink = new Pass(new THREE.ShaderMaterial({
      name: 'Shrink', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { uSource: { value: null } },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uSource;
void main() {
	vec2 o = 1.0 / vec2( textureSize( uSource, 0 ) );
	gl_FragColor = vec4( 0.25 * ( textureLod( uSource, vAt - o, 0.0 ).rgb + textureLod( uSource, vAt + o, 0.0 ).rgb
		+ textureLod( uSource, vAt + vec2( o.x, - o.y ), 0.0 ).rgb + textureLod( uSource, vAt + vec2( - o.x, o.y ), 0.0 ).rgb ), 1.0 );
}`,
    }));
    // Laid over the next larger picture, so each level needs only one
    this.spread = new Pass(new THREE.ShaderMaterial({
      name: 'Spread', depthTest: false, depthWrite: false, transparent: true, blending: THREE.NormalBlending,
      uniforms: { uSource: { value: null } },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uSource;
void main() {
	vec2 o = 1.0 / vec2( textureSize( uSource, 0 ) );
	vec3 sum = textureLod( uSource, vAt, 0.0 ).rgb * 4.0;
	for ( int k = 0; k < 4; k ++ ) {
		vec2 d = vec2( k & 1, k >> 1 ) * 2.0 - 1.0;
		sum += textureLod( uSource, vAt + d * o, 0.0 ).rgb + 2.0 * textureLod( uSource, vAt + ( k < 2 ? vec2( d.x, 0.0 ) : vec2( 0.0, d.x ) ) * o, 0.0 ).rgb;
	}
	gl_FragColor = vec4( sum / 16.0, 0.62 );
}`,
    }));
    this.meter = new Pass(new THREE.ShaderMaterial({
      name: 'Meter', depthTest: false, depthWrite: false, transparent: true, blending: THREE.NormalBlending,
      uniforms: { uSource: { value: this.pyramid[LEVELS - 1].texture }, uPace: { value: 1 }, uKey: { value: -1.7 } },
      vertexShader: FULL,
      // The middle of the picture counts most, the sky little. The eye follows only part of the way: a wood stays darker than a beach.
      fragmentShader: /* glsl */ `
uniform sampler2D uSource;
uniform float uPace, uKey;
void main() {
	float sum = 0.0, all = 0.0;
	for ( int y = 0; y < 8; y ++ ) for ( int x = 0; x < 8; x ++ ) {
		vec2 at = ( vec2( x, y ) + 0.5 ) / 8.0, off = ( at - vec2( 0.5, 0.42 ) ) * vec2( 1.6, 2.2 );
		float w = exp( - dot( off, off ) );
		sum += w * log2( max( dot( textureLod( uSource, at, 0.0 ).rgb, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-3 ) );
		all += w;
	}
	gl_FragColor = vec4( vec3( clamp( exp2( ( uKey - sum / all ) * 0.3 ), 0.78, 1.3 ) ), uPace );
}`,
    }));
    this.show = new Pass(new THREE.ShaderMaterial({
      name: 'Lens', depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
      uniforms: {
        uPicture: { value: this.sheet.texture }, uDepth: depth, uRange: range, uAir: { value: this.soft.texture }, uEye: { value: this.eye.texture },
        uGlare: { value: this.pyramid[0].texture }, uCorners: { value: this.cornersSoft?.texture ?? null }, toneMappingExposure: { value: 1 },
        uGlow: { value: false }, uShaded: { value: false }, uMetered: { value: false }, uBloomOn: { value: false }, uBloomStrength: { value: 0.04 },
        uBack: { value: new THREE.Matrix4() }, uBackCar: { value: new THREE.Matrix4() }, uToCar: { value: new THREE.Matrix4() },
        uCar: { value: new THREE.Vector2() }, uCarBounds: { value: new THREE.Vector2(1.08, 2.35) },
        uOpen: { value: 0 }, uSpeed: { value: 0 }, uAspect: { value: 1 }, uTall: { value: 1 },
      },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
#include <tonemapping_pars_fragment>
varying vec2 vAt;
uniform sampler2D uPicture, uDepth, uAir, uGlare, uCorners, uEye;
uniform mat4 uBack, uBackCar, uToCar;
uniform vec2 uCar, uCarBounds;
uniform float uOpen, uSpeed, uAspect, uTall, uBloomStrength;
uniform bool uGlow, uShaded, uMetered, uBloomOn;
${far}
bool ofCar( vec4 clip ) {
	vec4 p = uToCar * clip;
	p.xyz /= p.w;
	return abs( p.x ) < uCarBounds.x && abs( p.z ) < uCarBounds.y && p.y > uCar.x && p.y < uCar.y;
}
/** A smaller picture that keeps the depth beside its value, without running over edges */
vec4 around( sampler2D small, float deep, float most, float slack ) {
	vec2 q = vAt * vec2( textureSize( small, 0 ) ) - 0.5, f = fract( q );
	ivec2 i0 = ivec2( floor( q ) ), rim = textureSize( small, 0 ) - 1;
	vec4 sum = vec4( 0.0 );
	float all = 0.0;
	for ( int k = 0; k < 4; k ++ ) {
		ivec2 o = ivec2( k & 1, k >> 1 );
		vec4 n = texelFetch( small, clamp( i0 + o, ivec2( 0 ), rim ), 0 );
		vec2 g = mix( 1.0 - f, f, vec2( o ) );
		float w = ( g.x * g.y + 1e-3 ) * ( 1e-3 + step( abs( min( most > 500.0 ? n.g : n.a, most ) - min( deep, most ) ), slack * deep + 0.3 ) );
		sum += n * w;
		all += w;
	}
	return sum / all;
}
void main() {
	vec3 c = textureLod( uPicture, vAt, 0.0 ).rgb;
	float d = textureLod( uDepth, vAt, 0.0 ).r, deep = away( d );
	if ( uOpen > 0.0 ) {
		vec4 clip = vec4( vec3( vAt, d ) * 2.0 - 1.0, 1.0 );
		bool onCar = ofCar( clip );
		vec4 was = ( onCar ? uBackCar : uBack ) * clip;
		vec2 way = was.w > 0.01 ? ( vAt - ( was.xy / was.w * 0.5 + 0.5 ) ) * uOpen : vec2( 0.0 );
		// Keep hero car bodywork razor-sharp while letting road, kerbs, fences & trees streak smoothly
		if ( onCar ) {
			way *= 0.15;
		} else {
			// Subtle peripheral high-speed radial motion sense above 150 km/h (41.67 m/s)
			float highSpeed = smoothstep( 41.67, 88.0, uSpeed );
			if ( highSpeed > 0.001 ) {
				vec2 rad = ( vAt - 0.5 ) * vec2( uAspect, 1.0 );
				float radLen = length( rad );
				float edge = smoothstep( 0.28, 0.80, radLen );
				vec2 radDir = rad / max( radLen, 1e-4 );
				way += vec2( radDir.x / max( uAspect, 0.5 ), radDir.y ) * ( edge * highSpeed * 0.014 * min( uOpen, 1.0 ) );
			}
		}
		float far1 = length( way * vec2( uAspect, 1.0 ) );
		way *= min( 1.0, ${LONGEST.toFixed(3)} / max( far1, 1e-6 ) );
		float dots = min( far1, ${LONGEST.toFixed(3)} ) * uTall;
		// Most of the time most of the picture stands nearly still, and costs nothing here
		if ( dots > 1.0 ) {
			int n = int( clamp( dots, 2.0, ${taps.toFixed(1)} ) );
			float grain = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
			// Only gaps between the looks need it; on a short way it would fray the edges
			grain = mix( 0.5, grain, clamp( dots / ${taps.toFixed(1)} - 1.0, 0.0, 1.0 ) );
			vec3 sum = c;
			float all = 1.0;
			for ( int i = 0; i < n; i ++ ) {
				float frac = ( float( i ) + grain ) / float( n ) - 0.5;
				vec2 at = vAt + way * frac;
				float e = textureLod( uDepth, at, 0.0 ).r;
				// What stands in front, and the car above all, must not bleed into what is behind
				if ( away( e ) < deep * 0.82 || ( ! onCar && ofCar( vec4( vec3( at, e ) * 2.0 - 1.0, 1.0 ) ) ) ) continue;
				float w = 1.0 - 0.32 * abs( frac * 2.0 );
				sum += textureLod( uPicture, at, 0.0 ).rgb * w;
				all += w;
			}
			c = sum / all;
		}
	}
	vec3 light = fromSheet( c );
	if ( uShaded && deep < 90.0 ) {
		float open = around( uCorners, deep, 1000.0, 0.06 ).r;
		// It is the light of the sky that corners lack. Where the sun or a lamp shines, that is the smaller part.
		float bright = dot( light, vec3( 0.2126, 0.7152, 0.0722 ) );
		light *= mix( 1.0, open, 0.92 - 0.6 * smoothstep( 0.18, 1.1, bright ) );
	}
	if ( uGlow ) light += around( uAir, deep, 110.0, 0.12 ).rgb;
	if ( uBloomOn ) light = mix( light, textureLod( uGlare, vAt, 0.0 ).rgb, uBloomStrength );
	if ( uMetered ) light *= textureLod( uEye, vec2( 0.5 ), 0.0 ).r;
	// Subtle cinema optical vignette (zero tunnel vision)
	vec2 vigUv = ( vAt - 0.5 ) * vec2( uAspect * 0.56, 1.0 );
	light *= clamp( 1.0 - dot( vigUv, vigUv ) * 0.33, 0.8, 1.0 );
	c = graded( light );
	c = mix( c * 12.92, 1.055 * pow( max( c, vec3( 0.0 ) ), vec3( 0.41667 ) ) - 0.055, step( 0.0031308, c ) );
	// Imperceptible noise against steps in the sky
	c += ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.00583715, 0.06711056 ) ) ) ) - 0.5 ) / 255.0;
	gl_FragColor = vec4( clamp( c, 0.0, 1.0 ), 1.0 );
}`,
    }));
    this.wide = wide.value;
    this.range = range.value;
  }
  private readonly wide: THREE.Vector2;
  private readonly range: THREE.Vector2;

  /**
   * Draws the picture larger, along edges and not across them: the first half of AMD's FidelityFX Super Resolution 1
   * (MIT licence), written for a graphics chip that hands out one dot at a time.
   */
  private enlarger() {
    this.flat ??= new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    return (this.enlarge ??= new Pass(new THREE.ShaderMaterial({
      name: 'Enlarge', depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
      uniforms: { uFlat: { value: this.flat.texture }, uSize: { value: this.size } },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
uniform sampler2D uFlat;
uniform vec2 uSize;
ivec2 base, rim;
vec3 look( int x, int y ) { return texelFetch( uFlat, clamp( base + ivec2( x, y ), ivec2( 0 ), rim ), 0 ).rgb; }
float bright( vec3 c ) { return c.g + 0.5 * ( c.r + c.b ); }
void edge( inout vec2 dir, inout float len, float w, float up, float left, float mid, float right, float down ) {
	vec2 plus = vec2( right, down ) - mid, minus = mid - vec2( left, up ), slope = vec2( right - left, down - up );
	vec2 l = clamp( abs( slope ) / max( max( abs( plus ), abs( minus ) ), vec2( 1e-5 ) ), 0.0, 1.0 );
	dir += slope * w;
	len += dot( l * l, vec2( w ) );
}
void add( inout vec3 sum, inout float all, vec2 off, vec2 dir, vec2 len, float lob, float clp, vec3 c ) {
	vec2 v = vec2( dot( off, dir ), dot( off, vec2( - dir.y, dir.x ) ) ) * len;
	float d2 = min( dot( v, v ), clp ), b = 0.4 * d2 - 1.0, a = lob * d2 - 1.0;
	float w = ( 1.5625 * b * b - 0.5625 ) * a * a;
	sum += c * w;
	all += w;
}
void main() {
	vec2 from = vec2( textureSize( uFlat, 0 ) );
	rim = ivec2( from ) - 1;
	vec2 p = gl_FragCoord.xy * from / uSize - 0.5;
	base = ivec2( floor( p ) );
	p = fract( p );
	vec3 b = look( 0, -1 ), c = look( 1, -1 ), e = look( -1, 0 ), f = look( 0, 0 ), g = look( 1, 0 ), h = look( 2, 0 );
	vec3 i = look( -1, 1 ), j = look( 0, 1 ), k = look( 1, 1 ), l = look( 2, 1 ), n = look( 0, 2 ), o = look( 1, 2 );
	float bL = bright( b ), cL = bright( c ), eL = bright( e ), fL = bright( f ), gL = bright( g ), hL = bright( h );
	float iL = bright( i ), jL = bright( j ), kL = bright( k ), lL = bright( l ), nL = bright( n ), oL = bright( o );
	vec2 dir = vec2( 0.0 );
	float len = 0.0;
	edge( dir, len, ( 1.0 - p.x ) * ( 1.0 - p.y ), bL, eL, fL, gL, jL );
	edge( dir, len, p.x * ( 1.0 - p.y ), cL, fL, gL, hL, kL );
	edge( dir, len, ( 1.0 - p.x ) * p.y, fL, iL, jL, kL, nL );
	edge( dir, len, p.x * p.y, gL, jL, kL, lL, oL );
	float size = dot( dir, dir );
	dir = size < 1.0 / 32768.0 ? vec2( 1.0, 0.0 ) : dir * inversesqrt( size );
	len *= 0.5;
	len *= len;
	float stretch = 1.0 / max( abs( dir.x ), abs( dir.y ) );
	vec2 len2 = vec2( 1.0 + ( stretch - 1.0 ) * len, 1.0 - 0.5 * len );
	float lob = 0.5 - 0.29 * len, clp = 1.0 / lob;
	vec3 sum = vec3( 0.0 );
	float all = 0.0;
	add( sum, all, vec2( 0.0, -1.0 ) - p, dir, len2, lob, clp, b );
	add( sum, all, vec2( 1.0, -1.0 ) - p, dir, len2, lob, clp, c );
	add( sum, all, vec2( -1.0, 1.0 ) - p, dir, len2, lob, clp, i );
	add( sum, all, vec2( 0.0, 1.0 ) - p, dir, len2, lob, clp, j );
	add( sum, all, vec2( 0.0, 0.0 ) - p, dir, len2, lob, clp, f );
	add( sum, all, vec2( -1.0, 0.0 ) - p, dir, len2, lob, clp, e );
	add( sum, all, vec2( 1.0, 1.0 ) - p, dir, len2, lob, clp, k );
	add( sum, all, vec2( 2.0, 1.0 ) - p, dir, len2, lob, clp, l );
	add( sum, all, vec2( 2.0, 0.0 ) - p, dir, len2, lob, clp, h );
	add( sum, all, vec2( 1.0, 0.0 ) - p, dir, len2, lob, clp, g );
	add( sum, all, vec2( 1.0, 2.0 ) - p, dir, len2, lob, clp, o );
	add( sum, all, vec2( 0.0, 2.0 ) - p, dir, len2, lob, clp, n );
	// Never beyond the four dots around: no bright seams along dark edges
	gl_FragColor = vec4( clamp( sum / all, min( min( f, g ), min( j, k ) ), max( max( f, g ), max( j, k ) ) ), 1.0 );
}`,
    })));
  }

  /** Sizes everything for the screen. Shaders made while the sheet is the target are the ones that will be used. */
  prepare() {
    const { renderer, sheet, size, coarse } = this;
    renderer.getDrawingBufferSize(size);
    const w = Math.max(1, Math.round(size.x * this.scale)), h = Math.max(1, Math.round(size.y * this.scale));
    if (sheet.width === w && sheet.height === h) return sheet;
    sheet.setSize(w, h);
    const part = (n: number, ...targets: (THREE.WebGLRenderTarget | undefined)[]) => { for (const t of targets) t?.setSize(Math.ceil(w / n), Math.ceil(h / n)); };
    part(coarse, this.air, this.soft);
    part(2, this.corners, this.cornersSoft);
    this.pyramid.forEach((t, i) => part(FIRST << i, t));
    (this.shrinkFirst.material.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    return sheet;
  }

  /** @param view name of the camera: a cut from one to another is no movement */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, car: Vehicle, light: Daylight, view: string, dt: number) {
    const { renderer, sun, pyramid } = this;
    const sheet = this.prepare();
    renderer.setRenderTarget(sheet);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);

    const show = this.show.material.uniforms;
    this.follow(camera, car, view, dt);
    show.uAspect.value = sheet.width / sheet.height;
    show.uTall.value = sheet.height;
    show.uSpeed.value = car.speed;
    const u = this.gather.material.uniforms;
    this.range.set(camera.near, camera.far);
    const tan = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
    this.wide.set(tan * camera.aspect, tan);
    u.uShade.value = sun.shadow.map?.depthTexture ?? null;
    u.uToShade.value.copy(sun.shadow.matrix);
    u.uEye.value.setFromMatrixPosition(camera.matrixWorld);
    u.uUnview.value.copy(this.unview);
    camera.getWorldDirection(u.uForward.value);
    u.uToLight.value.copy(light.toLight);
    u.uLight.value.copy(light.sun).multiplyScalar(light.power);
    u.uThick.value = airThickness(light.far);
    u.uGround.value = car.position.y;
    u.uExposure.value = light.exposure;
    // Active whenever sun shafts (golden hour/mist/rain), street lamps, or headlight beams can scatter in the air;
    // skipped in crystal-clear midday where volumetric tint is negligible (saves 2 full post passes/frame).
    const glow = this.airy && !!u.uShade.value && (CLIMATE.uNight.value > 0.02 || CLIMATE.uBeam.value.x > 0.01 || light.power * u.uThick.value > 0.015);
    show.uGlow.value = glow;
    if (glow) {
      this.gather.run(renderer, this.air);
      this.smooth.run(renderer, this.soft);
    }
    const shaded = this.airy && !!this.occlude;
    show.uShaded.value = shaded;
    if (shaded) {
      this.occlude!.run(renderer, this.corners!);
      this.occludeSmooth!.run(renderer, this.cornersSoft!);
    }
    show.uBloomOn.value = this.bloom;
    show.uMetered.value = this.bloom;
    if (this.bloom) {
      show.uBloomStrength.value = bloomStrength(light.toLight.y, CLIMATE.uNight.value, CLIMATE.uRain.value);
      this.shrinkFirst.run(renderer, pyramid[0]);
      for (let i = 1; i < LEVELS; i++) {
        this.shrink.material.uniforms.uSource.value = pyramid[i - 1].texture;
        this.shrink.run(renderer, pyramid[i]);
      }
      // Half a second to get used to a tunnel; at once where the camera has jumped
      this.meter.material.uniforms.uPace.value = this.metered ? 1 - Math.exp(-dt / 0.6) : 1;
      // Night is to look like night
      this.meter.material.uniforms.uKey.value = -1.7 - 2.3 * CLIMATE.uNight.value;
      this.metered = true;
      this.meter.run(renderer, this.eye);
      for (let i = LEVELS - 1; i > 0; i--) {
        this.spread.material.uniforms.uSource.value = pyramid[i].texture;
        this.spread.run(renderer, pyramid[i - 1]);
      }
    }
    if (sheet.width === this.size.x && sheet.height === this.size.y) {
      this.show.run(renderer, null);
      return;
    }
    const enlarge = this.enlarger();
    if (this.flat!.width !== sheet.width || this.flat!.height !== sheet.height) this.flat!.setSize(sheet.width, sheet.height);
    this.show.run(renderer, this.flat!);
    enlarge.run(renderer, null);
  }

  private readonly foot = new THREE.Vector3();
  private readonly turned = new THREE.Quaternion();

  /** Where everything was a moment ago */
  private follow(camera: THREE.PerspectiveCamera, car: Vehicle, view: string, dt: number) {
    const { view: now, viewBefore, body, bodyBefore, unview, at, show: { material: { uniforms: u } } } = this;
    now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    unview.copy(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
    body.compose(car.position, car.orientation, this.one);
    const jumped = view !== this.seenFrom || !(at.distanceTo(camera.position) < 1 + car.speed * dt * 3);
    u.uOpen.value = this.blur ? shutter(dt, jumped) : 0;
    if (jumped) this.metered = false;
    if (u.uOpen.value > 0) {
      (u.uBack.value as THREE.Matrix4).multiplyMatrices(viewBefore, unview);
      // As fixed to the car: from the picture to the car, and with the car of a moment ago back into its picture
      const toCar = (u.uToCar.value as THREE.Matrix4).copy(body).invert().multiply(unview);
      (u.uBackCar.value as THREE.Matrix4).multiplyMatrices(viewBefore, bodyBefore).multiply(toCar);
      // The car ends where its wheels stand, also with its springs pressed together: the road itself streaks
      let floor = -car.spec.cgHeight;
      for (const w of car.wheels) if (w.onGround) floor = Math.max(floor, this.foot.copy(w.contact).sub(car.position).applyQuaternion(this.turned.copy(car.orientation).invert()).y);
      u.uCar.value.set(floor + 0.08, (car.spec.id === 'quattro' ? 1.44 : 1.35) - car.spec.cgHeight);
      (u.uCarBounds.value as THREE.Vector2).set(1.08, isF1Car(car.spec) ? 2.88 : 2.35);
    }
    viewBefore.copy(now);
    bodyBefore.copy(body);
    at.copy(camera.position);
    this.seenFrom = view;
  }

  dispose() {
    for (const t of [this.sheet, this.air, this.soft, this.corners, this.cornersSoft, this.eye, this.flat, ...this.pyramid]) t?.dispose();
    this.sheet.depthTexture?.dispose();
    for (const p of [this.gather, this.smooth, this.occlude, this.occludeSmooth, this.shrinkFirst, this.shrink, this.spread, this.meter, this.show, this.enlarge]) p?.dispose();
  }
}

/** Share of the way since the last frame that the open shutter sees. The blur looks the same on slow and on fast screens. */
export const shutter = (dt: number, jumped: boolean) => (jumped || dt <= 0 ? 0 : Math.min(SHUTTER / dt, 1.5));

/** How much light a metre of air throws about. @param far how far one can see, 1 on a clear day */
export const airThickness = (far: number) => 0.0011 / Math.max(far, 0.03) ** 0.6;

/**
 * Share of the light that the lens throws about: little in clear bright midday, so white bodywork and buildings stay
 * crisp, about twice as much in golden hour, dusk, night, and rain.
 */
export function bloomStrength(sunY: number, night: number, rain: number): number {
  const lowSun = (1 - THREE.MathUtils.smoothstep(sunY, 0.05, 0.5))
    * (1 - THREE.MathUtils.smoothstep(night, 0.2, 0.75));
  const dark = THREE.MathUtils.smoothstep(night, 0.05, 0.65);
  const wet = THREE.MathUtils.smoothstep(rain, 0.05, 0.75);
  const mood = Math.max(Math.min(1, lowSun * 1.1), dark, wet);
  return 0.045 + mood * 0.05;
}
