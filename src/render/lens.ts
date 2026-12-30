import * as THREE from 'three';
import { isF1Car } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { CLIMATE, type Daylight } from './climate';
import { Pass } from './pass';
import { isHandheld } from './quality';

const FULL = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }';
/** How long the shutter stays open, s */
const SHUTTER = 1 / 90;
/** The longest a point is drawn out, as a share of the height of the picture */
const LONGEST = 0.042;
/** Air is looked through this far, m */
const REACH = 112;

/**
 * What a real lens would add to the picture: light that hangs in the air (volumetric sun-shafts & beams),
 * depth-aware velocity motion blur, optional 3-level progressive mip pyramid HDR bloom/halation, and subtle optical vignette.
 *
 * The scene is drawn once, as always, only onto a texture; colours arrive there ready for the screen, so no
 * material needs another shader. Light in the air is gathered on a small picture by walking along each line
 * of sight through the shadow map that is there anyway, and past the lamps at night, dusk, mist or rain.
 * The blur follows each point back to where it was a moment ago, worked out from its depth and the two cameras;
 * the car moves along with the camera and stays razor-sharp.
 */
export class Lens {
  /** Whether things that move past are blurred */
  blur = true;
  /** Neither light in the air, bloom, nor blur: the picture as it is */
  plain = false;
  private bloomEnabled: boolean;
  private readonly sheet: THREE.WebGLRenderTarget;
  private readonly air: THREE.WebGLRenderTarget;
  private readonly soft: THREE.WebGLRenderTarget;
  private bloom4A?: THREE.WebGLRenderTarget;
  private bloom4B?: THREE.WebGLRenderTarget;
  private bloom8A?: THREE.WebGLRenderTarget;
  private bloom8B?: THREE.WebGLRenderTarget;
  private bloom16A?: THREE.WebGLRenderTarget;
  private bloom16B?: THREE.WebGLRenderTarget;
  private bloomExtract?: Pass;
  private bloomDown?: Pass;
  private bloomBlur?: Pass;
  private readonly gather: Pass;
  private readonly smooth: Pass;
  private readonly show: Pass;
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
   * @param bloom optional 3-level progressive mip pyramid HDR bloom/halation (Desktop High only)
   */
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly sun: THREE.DirectionalLight,
    private readonly coarse: number,
    steps: number,
    taps: number,
    bloom = false,
  ) {
    this.bloomEnabled = bloom;
    // On handheld GPUs, offscreen 4x MSAA render targets eat tile memory/VRAM and risk Safari OOM;
    // the main canvas already runs with hardware antialias on handheld.
    this.sheet = new THREE.WebGLRenderTarget(1, 1, { samples: isHandheld() ? 0 : 4, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType), internalFormat: 'RGBA8', colorSpace: THREE.SRGBColorSpace, generateMipmaps: false });
    // Tells three.js to finish colours as it does for the screen. The headsets' pictures work the same way.
    (this.sheet as THREE.WebGLRenderTarget & { isXRRenderTarget?: boolean }).isXRRenderTarget = true;
    const small = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    this.air = small();
    this.soft = small();
    const u = CLIMATE;
    const depth = { value: this.sheet.depthTexture };
    const range = { value: new THREE.Vector2(0.1, 10000) };
    const far = /* glsl */ `
uniform vec2 uRange;
/** Distance along the view, m, of a depth as the graphics chip keeps it */
float away( float d ) { return uRange.x * uRange.y / ( uRange.y - d * ( uRange.y - uRange.x ) ); }
`;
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
	gl_FragColor = vec4( min( light, 8.0 ), min( deep, 2000.0 ) );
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
    this.show = new Pass(new THREE.ShaderMaterial({
      name: 'Lens', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: {
        uPicture: { value: this.sheet.texture }, uDepth: depth, uRange: range, uAir: { value: this.soft.texture },
        uBloom4: { value: null }, uBloom8: { value: null }, uBloom16: { value: null },
        uPlain: { value: false }, uGlow: { value: false }, uBloomOn: { value: false }, uBloomStrength: { value: 0.48 },
        uBack: { value: new THREE.Matrix4() }, uBackCar: { value: new THREE.Matrix4() }, uToCar: { value: new THREE.Matrix4() },
        uCar: { value: new THREE.Vector2() }, uCarBounds: { value: new THREE.Vector2(1.08, 2.35) },
        uOpen: { value: 0 }, uSpeed: { value: 0 }, uAspect: { value: 1 }, uTall: { value: 1 },
      },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uPicture, uDepth, uAir, uBloom4, uBloom8, uBloom16;
uniform mat4 uBack, uBackCar, uToCar;
uniform vec2 uCar, uCarBounds;
uniform float uOpen, uSpeed, uAspect, uTall, uBloomStrength;
uniform bool uPlain, uGlow, uBloomOn;
${far}
bool ofCar( vec4 clip ) {
	vec4 p = uToCar * clip;
	p.xyz /= p.w;
	return abs( p.x ) < uCarBounds.x && abs( p.z ) < uCarBounds.y && p.y > uCar.x && p.y < uCar.y;
}
void main() {
	vec3 c = textureLod( uPicture, vAt, 0.0 ).rgb;
	if ( uPlain ) { gl_FragColor = vec4( c, 1.0 ); return; }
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
			vec3 sum = c * c;
			float all = 1.0;
			for ( int i = 0; i < n; i ++ ) {
				float frac = ( float( i ) + grain ) / float( n ) - 0.5;
				vec2 at = vAt + way * frac;
				float e = textureLod( uDepth, at, 0.0 ).r;
				// What stands in front, and the car above all, must not bleed into what is behind
				if ( away( e ) < deep * 0.82 || ( ! onCar && ofCar( vec4( vec3( at, e ) * 2.0 - 1.0, 1.0 ) ) ) ) continue;
				vec3 s = textureLod( uPicture, at, 0.0 ).rgb;
				float w = 1.0 - 0.32 * abs( frac * 2.0 );
				// Light adds up, not the numbers on the screen
				sum += s * s * w;
				all += w;
			}
			c = sqrt( sum / all );
		}
	}
	vec3 lin = c * c;
	if ( uGlow ) {
		// The small picture of the air, without running over edges
		vec2 q = vAt * vec2( textureSize( uAir, 0 ) ) - 0.5, f = fract( q );
		ivec2 i0 = ivec2( floor( q ) ), rim = textureSize( uAir, 0 ) - 1;
		vec3 air = vec3( 0.0 );
		float all = 0.0;
		for ( int k = 0; k < 4; k ++ ) {
			ivec2 o = ivec2( k & 1, k >> 1 );
			vec4 n = texelFetch( uAir, clamp( i0 + o, ivec2( 0 ), rim ), 0 );
			vec2 g = mix( 1.0 - f, f, vec2( o ) );
			float w = ( g.x * g.y + 1e-3 ) * ( 1e-3 + step( abs( min( n.a, 110.0 ) - min( deep, 110.0 ) ), 0.12 * deep + 0.3 ) );
			air += n.rgb * w;
			all += w;
		}
		// Added as light is, never past white
		lin = 1.0 - ( 1.0 - lin ) * exp( - air / all );
	}
	if ( uBloomOn ) {
		// 3-level progressive mip pyramid HDR bloom + subtle warm film halation
		vec3 mip4 = textureLod( uBloom4, vAt, 0.0 ).rgb;
		vec3 mip8 = textureLod( uBloom8, vAt, 0.0 ).rgb;
		vec3 mip16 = textureLod( uBloom16, vAt, 0.0 ).rgb;
		vec3 bloom = ( mip4 * 0.42 + mip8 * 0.36 + mip16 * 0.22 ) * vec3( 1.04, 1.0, 0.95 );
		lin = 1.0 - ( 1.0 - lin ) * exp( - bloom * uBloomStrength );
	}
	c = sqrt( max( lin, 0.0 ) );
	// Subtle cinema optical vignette (~7-9% corner falloff, zero tunnel vision)
	vec2 vigUv = ( vAt - 0.5 ) * vec2( uAspect * 0.56, 1.0 );
	c *= clamp( 1.0 - dot( vigUv, vigUv ) * 0.15, 0.91, 1.0 );
	// Imperceptible triangular dither to eliminate 8-bit sky gradient banding
	float dither = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.00583715, 0.06711056 ) ) ) );
	c += ( dither - 0.5 ) / 255.0;
	gl_FragColor = vec4( clamp( c, 0.0, 1.0 ), 1.0 );
}`,
    }));
  }

  get bloom(): boolean {
    return this.bloomEnabled;
  }

  set bloom(enabled: boolean) {
    this.bloomEnabled = enabled;
  }

  setBloom(enabled: boolean): void {
    this.bloomEnabled = enabled;
  }

  /** Lazily allocates the 3-level progressive mip pyramid (1/4, 1/8, 1/16) and bloom passes only when enabled. */
  private ensureBloom(w: number, h: number) {
    const w4 = Math.max(1, Math.ceil(w / 4));
    const h4 = Math.max(1, Math.ceil(h / 4));
    const w8 = Math.max(1, Math.ceil(w / 8));
    const h8 = Math.max(1, Math.ceil(h / 8));
    const w16 = Math.max(1, Math.ceil(w / 16));
    const h16 = Math.max(1, Math.ceil(h / 16));
    if (!this.bloom4A || !this.bloom4B || !this.bloom8A || !this.bloom8B || !this.bloom16A || !this.bloom16B) {
      const makeTarget = (tw: number, th: number) => new THREE.WebGLRenderTarget(tw, th, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
      });
      this.bloom4A = makeTarget(w4, h4);
      this.bloom4B = makeTarget(w4, h4);
      this.bloom8A = makeTarget(w8, h8);
      this.bloom8B = makeTarget(w8, h8);
      this.bloom16A = makeTarget(w16, h16);
      this.bloom16B = makeTarget(w16, h16);
      this.bloomExtract = new Pass(new THREE.ShaderMaterial({
        name: 'BloomExtract', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
        uniforms: {
          uPicture: { value: this.sheet.texture },
          uTexel: { value: new THREE.Vector2(1 / Math.max(w, 1), 1 / Math.max(h, 1)) },
        },
        vertexShader: FULL,
        fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uPicture;
uniform vec2 uTexel;
vec3 brightPass( vec2 uv ) {
	vec3 s = textureLod( uPicture, uv, 0.0 ).rgb;
	vec3 lin = s * s;
	// Weight intense luminance and saturated high-energy emissive channels (brake/rain lights, lamps, sun, wet glints)
	float luma = dot( lin, vec3( 0.2126, 0.7152, 0.0722 ) );
	float energy = max( luma, max( lin.r * 1.16, max( lin.g, lin.b ) * 0.90 ) );
	// Soft-knee threshold + smooth non-linear highlight punch keeps normal daylight surfaces crisp
	float threshold = 0.54;
	float knee = 0.24;
	float soft = clamp( energy - threshold + knee, 0.0, 2.0 * knee );
	soft = ( soft * soft ) / ( 4.0 * knee + 1e-4 );
	float punch = pow( max( energy - threshold, 0.0 ), 1.12 ) * 1.85;
	float contrib = max( soft, punch ) / max( energy, 1e-4 );
	return lin * contrib;
}
void main() {
	// 4-tap box prefilter reduces sub-pixel specular fireflies before Gaussian pyramid blur
	vec2 o = uTexel;
	vec3 sum = brightPass( vAt + vec2( - o.x, - o.y ) )
		+ brightPass( vAt + vec2(   o.x, - o.y ) )
		+ brightPass( vAt + vec2( - o.x,   o.y ) )
		+ brightPass( vAt + vec2(   o.x,   o.y ) );
	gl_FragColor = vec4( sum * 0.25, 1.0 );
}`,
      }));
      this.bloomDown = new Pass(new THREE.ShaderMaterial({
        name: 'BloomDownsample', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
        uniforms: {
          uSource: { value: this.bloom4A.texture },
          uTexel: { value: new THREE.Vector2(1 / w4, 1 / h4) },
        },
        vertexShader: FULL,
        // 4-tap bilinear box downsample across mip levels
        fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uSource;
uniform vec2 uTexel;
void main() {
	vec2 o = uTexel;
	vec3 sum = textureLod( uSource, vAt + vec2( - o.x, - o.y ), 0.0 ).rgb
		+ textureLod( uSource, vAt + vec2(   o.x, - o.y ), 0.0 ).rgb
		+ textureLod( uSource, vAt + vec2( - o.x,   o.y ), 0.0 ).rgb
		+ textureLod( uSource, vAt + vec2(   o.x,   o.y ), 0.0 ).rgb;
	gl_FragColor = vec4( sum * 0.25, 1.0 );
}`,
      }));
      this.bloomBlur = new Pass(new THREE.ShaderMaterial({
        name: 'BloomBlur', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
        uniforms: {
          uSource: { value: this.bloom4A.texture },
          uStep: { value: new THREE.Vector2() },
        },
        vertexShader: FULL,
        // 9-tap separable Gaussian using bilinear hardware taps (5 fetches)
        fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uSource;
uniform vec2 uStep;
void main() {
	vec3 sum = textureLod( uSource, vAt, 0.0 ).rgb * 0.227027;
	sum += ( textureLod( uSource, vAt + uStep * 1.384615, 0.0 ).rgb + textureLod( uSource, vAt - uStep * 1.384615, 0.0 ).rgb ) * 0.316216;
	sum += ( textureLod( uSource, vAt + uStep * 3.230769, 0.0 ).rgb + textureLod( uSource, vAt - uStep * 3.230769, 0.0 ).rgb ) * 0.070270;
	gl_FragColor = vec4( sum, 1.0 );
}`,
      }));
      const u = this.show.material.uniforms;
      u.uBloom4.value = this.bloom4A.texture;
      u.uBloom8.value = this.bloom8A.texture;
      u.uBloom16.value = this.bloom16A.texture;
    }
    if (this.bloom4A.width !== w4 || this.bloom4A.height !== h4) {
      this.bloom4A.setSize(w4, h4);
      this.bloom4B.setSize(w4, h4);
    }
    if (this.bloom8A.width !== w8 || this.bloom8A.height !== h8) {
      this.bloom8A.setSize(w8, h8);
      this.bloom8B.setSize(w8, h8);
    }
    if (this.bloom16A.width !== w16 || this.bloom16A.height !== h16) {
      this.bloom16A.setSize(w16, h16);
      this.bloom16B.setSize(w16, h16);
    }
    (this.bloomExtract!.material.uniforms.uTexel.value as THREE.Vector2).set(1 / Math.max(w, 1), 1 / Math.max(h, 1));
  }

  /** @param view name of the camera: a cut from one to another is no movement */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, car: Vehicle, light: Daylight, view: string, dt: number) {
    const { renderer, sheet, size, sun, coarse } = this;
    if (this.plain) {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      return;
    }
    renderer.getDrawingBufferSize(size);
    if (sheet.width !== size.x || sheet.height !== size.y) {
      sheet.setSize(size.x, size.y);
      const airW = Math.ceil(size.x / coarse);
      const airH = Math.ceil(size.y / coarse);
      this.air.setSize(airW, airH);
      this.soft.setSize(airW, airH);
    }
    renderer.setRenderTarget(sheet);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);

    const show = this.show.material.uniforms;
    show.uPlain.value = false;
    this.follow(camera, car, view, dt);
    show.uAspect.value = size.x / size.y;
    show.uTall.value = size.y;
    show.uSpeed.value = car.speed;
    const u = this.gather.material.uniforms;
    (u.uRange.value as THREE.Vector2).set(camera.near, camera.far);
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
    // Active whenever sun shafts, street lamps, or headlight beams can scatter in the air
    const glow = !!u.uShade.value && (CLIMATE.uNight.value > 0.02 || CLIMATE.uBeam.value.x > 0.01 || light.power * u.uThick.value > 0.003);
    show.uGlow.value = glow;
    if (glow) {
      this.gather.run(renderer, this.air);
      this.smooth.run(renderer, this.soft);
    }
    const doBloom = this.bloomEnabled;
    show.uBloomOn.value = doBloom;
    if (doBloom) {
      show.uBloomStrength.value = bloomStrength(light.toLight.y, CLIMATE.uNight.value, CLIMATE.uRain.value);
      this.ensureBloom(size.x, size.y);
      const downU = this.bloomDown!.material.uniforms;
      const blurU = this.bloomBlur!.material.uniforms;
      const downTexel = downU.uTexel.value as THREE.Vector2;
      const blurStep = blurU.uStep.value as THREE.Vector2;
      // Level 1 (1/4): 4-tap box prefilter + bright-pass -> bloom4A, separable 9-tap Gaussian H/V
      this.bloomExtract!.run(renderer, this.bloom4A!);
      blurU.uSource.value = this.bloom4A!.texture;
      blurStep.set(1.35 / this.bloom4A!.width, 0);
      this.bloomBlur!.run(renderer, this.bloom4B!);
      blurU.uSource.value = this.bloom4B!.texture;
      blurStep.set(0, 1.35 / this.bloom4A!.height);
      this.bloomBlur!.run(renderer, this.bloom4A!);
      // Level 2 (1/8): 4-tap downsample bloom4A -> bloom8A, separable 9-tap Gaussian H/V
      downU.uSource.value = this.bloom4A!.texture;
      downTexel.set(1 / this.bloom4A!.width, 1 / this.bloom4A!.height);
      this.bloomDown!.run(renderer, this.bloom8A!);
      blurU.uSource.value = this.bloom8A!.texture;
      blurStep.set(1.35 / this.bloom8A!.width, 0);
      this.bloomBlur!.run(renderer, this.bloom8B!);
      blurU.uSource.value = this.bloom8B!.texture;
      blurStep.set(0, 1.35 / this.bloom8A!.height);
      this.bloomBlur!.run(renderer, this.bloom8A!);
      // Level 3 (1/16): 4-tap downsample bloom8A -> bloom16A, separable 9-tap Gaussian H/V
      downU.uSource.value = this.bloom8A!.texture;
      downTexel.set(1 / this.bloom8A!.width, 1 / this.bloom8A!.height);
      this.bloomDown!.run(renderer, this.bloom16A!);
      blurU.uSource.value = this.bloom16A!.texture;
      blurStep.set(1.35 / this.bloom16A!.width, 0);
      this.bloomBlur!.run(renderer, this.bloom16B!);
      blurU.uSource.value = this.bloom16B!.texture;
      blurStep.set(0, 1.35 / this.bloom16A!.height);
      this.bloomBlur!.run(renderer, this.bloom16A!);
    }
    this.show.run(renderer, null);
  }

  /** Where everything was a moment ago */
  private follow(camera: THREE.PerspectiveCamera, car: Vehicle, view: string, dt: number) {
    const { view: now, viewBefore, body, bodyBefore, unview, at, show: { material: { uniforms: u } } } = this;
    now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    unview.copy(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
    body.compose(car.position, car.orientation, this.one);
    const jumped = view !== this.seenFrom || !(at.distanceTo(camera.position) < 1 + car.speed * dt * 3);
    u.uOpen.value = this.blur ? shutter(dt, jumped) : 0;
    if (u.uOpen.value > 0) {
      (u.uBack.value as THREE.Matrix4).multiplyMatrices(viewBefore, unview);
      // As fixed to the car: from the picture to the car, and with the car of a moment ago back into its picture
      const toCar = (u.uToCar.value as THREE.Matrix4).copy(body).invert().multiply(unview);
      (u.uBackCar.value as THREE.Matrix4).multiplyMatrices(viewBefore, bodyBefore).multiply(toCar);
      u.uCar.value.set(0.03 - car.spec.cgHeight, (car.spec.id === 'quattro' ? 1.44 : 1.35) - car.spec.cgHeight);
      (u.uCarBounds.value as THREE.Vector2).set(1.08, isF1Car(car.spec) ? 2.88 : 2.35);
    }
    viewBefore.copy(now);
    bodyBefore.copy(body);
    at.copy(camera.position);
    this.seenFrom = view;
  }

  dispose() {
    for (const t of [
      this.sheet, this.air, this.soft,
      this.bloom4A, this.bloom4B,
      this.bloom8A, this.bloom8B,
      this.bloom16A, this.bloom16B,
    ]) t?.dispose();
    this.sheet.depthTexture?.dispose();
    for (const p of [
      this.gather, this.smooth, this.show,
      this.bloomExtract, this.bloomDown, this.bloomBlur,
    ]) p?.dispose();
  }
}

/** Share of the way since the last frame that the open shutter sees. The blur looks the same on slow and on fast screens. */
export const shutter = (dt: number, jumped: boolean) => (jumped || dt <= 0 ? 0 : Math.min(SHUTTER / dt, 1.5));

/** How much light a metre of air throws about. @param far how far one can see, 1 on a clear day */
export const airThickness = (far: number) => 0.0011 / Math.max(far, 0.03) ** 0.6;

/**
 * Dynamic HDR bloom composite strength: crisp 0.48 in clear bright midday so white bodywork & buildings
 * never wash out, smoothly rising to 0.78–0.88 during Golden Hour, Dusk, Night, and Rain.
 */
export function bloomStrength(sunY: number, night: number, rain: number): number {
  const lowSun = (1 - THREE.MathUtils.smoothstep(sunY, 0.05, 0.5))
    * (1 - THREE.MathUtils.smoothstep(night, 0.2, 0.75));
  const dark = THREE.MathUtils.smoothstep(night, 0.05, 0.65);
  const wet = THREE.MathUtils.smoothstep(rain, 0.05, 0.75);
  const mood = Math.max(Math.min(1, lowSun * 1.1), dark, wet);
  const combo = Math.min(1, Math.max(lowSun, dark)) * wet;
  return 0.48 + mood * 0.36 + combo * 0.04;
}
