import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { CLIMATE, type Daylight } from './climate';
import { Cloud, CLOUD_OVER } from './cloud';
import { asSheet, SHEET } from './grade';
import { Corners } from './corners';
import { FOLLOWED, MOVED, Movers } from './movers';
import { EVEN, FULL, inARow, overwrite, Pass, type Sight, SIGHT, sightUniforms, smallTarget } from './pass';
import { isHandheld } from './quality';
import { PLAN, SUN_LOOK, WIDE } from './softShadows';
import { Steady } from './steady';
import { type Lamps, WetMirror } from './wetMirror';

/** How long the shutter stays open, s */
const SHUTTER = 1 / 90;
/** The longest a point is drawn out, as a share of the height of the picture */
const LONGEST = 0.042;
/** The longest arc on a wheel, rad: by then the gaps between five spokes are filled */
const MOST_TURN = 1.3;
/** Air is looked through this far, m */
const REACH = 112;

/** The pyramid of ever smaller pictures starts at a quarter of the width */
const FIRST = 4;
const LEVELS = 5;

/**
 * Lays what was found out on small pictures over the light of the scene: the shade in corners, what the wet road mirrors,
 * and the light that hangs in the air.
 */
const FINISH = /* glsl */ `
uniform sampler2D uAir, uCorners, uMirror;
uniform bool uGlow, uShaded, uMirrored;
uniform float uSunShare;
/** A smaller picture that keeps the distance in alpha, without running over edges */
vec4 around( sampler2D small, float deep, float most, float slack ) {
	vec2 q = vAt * vec2( textureSize( small, 0 ) ) - 0.5, f = fract( q );
	ivec2 i0 = ivec2( floor( q ) ), rim = textureSize( small, 0 ) - 1;
	vec4 sum = vec4( 0.0 );
	float all = 0.0;
	for ( int k = 0; k < 4; k ++ ) {
		ivec2 o = ivec2( k & 1, k >> 1 );
		vec4 n = texelFetch( small, clamp( i0 + o, ivec2( 0 ), rim ), 0 );
		vec2 g = mix( 1.0 - f, f, vec2( o ) );
		float w = ( g.x * g.y + 1e-3 ) * ( 1e-3 + step( abs( min( n.a, most ) - min( deep, most ) ), slack * deep + 0.3 ) );
		sum += n * w;
		all += w;
	}
	return sum / all;
}
${CLOUD_OVER}
vec3 finished( vec3 light, float deep ) {
	if ( uShaded && deep < 120.0 ) {
		vec2 corner = around( uCorners, deep, 1000.0, 0.06 ).rg;
		// It is the light of the sky that corners lack. Where the sun or a lamp shines, that is the smaller part.
		float bright = dot( light, vec3( 0.2126, 0.7152, 0.0722 ) );
		float open = mix( 1.0, corner.r, 0.95 - 0.6 * smoothstep( 0.18, 1.1, bright ) );
		// Light that strikes a corner goes to and fro in it, and takes on its colour (Jimenez 2016). How bright a thing is
		// by itself is not known here, but its tint is.
		vec3 tone = light * 0.55 / max( max( light.r, light.g ), max( light.b, 1e-4 ) );
		light *= max( vec3( open ), ( ( open * ( 2.0404 * tone - 0.3324 ) - 4.7951 * tone + 0.6417 ) * open + 2.7552 * tone + 0.6903 ) * open );
		light *= 1.0 - uSunShare * corner.g;
	}
	if ( uMirrored && deep < 160.0 ) {
		vec3 m = around( uMirror, deep, 1000.0, 0.1 ).rgb;
		m /= max( 1.0 - max( max( abs( m.r ), abs( m.g ) ), abs( m.b ) ), 0.02 );
		// What was mirrored before is taken away, but never more than there was
		light = max( light * 0.3, light + m );
	}
	if ( uClouded ) light = throughCloud( light, deep );
	if ( uGlow ) {
		vec4 air = around( uAir, deep, 110.0, 0.12 );
		float here = min( deep, 110.0 ), there = min( air.a, 110.0 ), slack = 0.12 * here + 0.3;
		if ( abs( there - here ) > slack ) {
			// The small picture missed this thing: a leaf or a post in front of far more air. A little further on it mostly caught one as near
			ivec2 rim = textureSize( uAir, 0 ) - 1, at = ivec2( vAt * vec2( rim + 1 ) );
			for ( int k = 0; k < 25; k ++ ) {
				vec4 n = texelFetch( uAir, clamp( at + ivec2( k % 5, k / 5 ) - 2, ivec2( 0 ), rim ), 0 );
				float is = min( n.a, 110.0 );
				if ( abs( is - here ) < abs( there - here ) ) { air = n; there = is; }
			}
			// and if not, only the part of the light up to it counts
			air.rgb *= min( 1.0, ( here + slack ) / max( there, 0.1 ) );
		}
		light += air.rgb;
	}
	return light;
}
`;

/** How far things are drawn out while the shutter is open, and which of them lie on the way of which */
const DRAWN_OUT = /* glsl */ `
vec4 tagOf( vec2 at ) { ivec2 size = textureSize( uWho, 0 ); return tagAt( clamp( ivec2( at * vec2( size ) ), ivec2( 0 ), size - 1 ) ); }
bool listed( int who ) { return who > 0 && who < 255; }
/** How far it turns between two pictures, rad. 0: no wheel */
float turnOf( int who ) { return listed( who ) ? noted( who, 4 ).y : 0.0; }
/** What one looks at stays sharper than the shutter would have it: the own car */
float shareOf( int who ) { return listed( who ) ? noted( who, 4 ).x : 1.0; }
vec2 wayOf( vec2 at, vec4 clip, vec4 tag ) {
	vec4 was = before( clip, tag );
	// Beside a wheel at speed the ground came from behind the camera, where no picture has a place for it: then only so far back
	float part = min( uOpen, 0.7 / max( 1.0 - was.w, 1e-3 ) );
	was = mix( clip, was, part );
	return ( at - ( was.xy / was.w * 0.5 + 0.5 ) ) * ( uOpen / max( part, 1e-3 ) * shareOf( whoIn( tag ) ) );
}
/** A point of a wheel, in the axes of its hub, after a part of a turn: where in the picture, and how far away */
vec3 turned( mat4 out1, vec3 p, float by ) {
	float c = cos( by ), s = sin( by );
	vec4 q = out1 * vec4( p.x, c * p.y - s * p.z, s * p.y + c * p.z, 1.0 );
	return vec3( q.xy / q.w * 0.5 + 0.5, q.w );
}
/** Whether what stands at \`at\` passes the dot here, which shows \`who\` this far away. 1: yes, 2: only if there is nothing else around */
int joins( vec2 at, int who, float deep ) {
	float e = textureLod( uDepth, at, 0.0 ).r;
	bool nearer = away( e ) < deep * 0.82;
	// Scenery with nothing else around, as nearly everywhere
	bool alone = textureLod( uWho, at, 0.0 ).r == 0.0;
	if ( alone && who == 0 && ! nearer ) return 1;
	vec4 tag = tagOf( at );
	int other = whoIn( tag );
	// Right beside a thing its colour is in the dot already
	if ( other == who && ( who > 0 || ! nearer ) ) return who > 0 ? 1 : 0;
	// Past the edges of something that rushes by one sees what is behind, but not past those of the own car
	if ( other == 0 && ! nearer ) return shareOf( who ) == 1.0 ? 1 : 0;
	// In front of it: only if it gets here by itself while the shutter is open
	vec2 off = ( at - vAt ) * vec2( uAspect, 1.0 ), way = wayOf( at, vec4( vec3( at, e ) * 2.0 - 1.0, 1.0 ), tag ) * vec2( uAspect, 1.0 );
	if ( dot( way, way ) * 0.25 > dot( off, off ) ) return 1;
	// A blade of grass or a stone in front of the car has the car on both sides. The road before it has not, and must not take its colour.
	return away( e ) > deep && shareOf( who ) == 1.0 ? 2 : 0;
}
`;

/**
 * Everything between the light of the scene and the dots of the screen.
 *
 * The scene is drawn once, as light and not yet as colours for the screen, onto a sheet that may have fewer dots than
 * the screen. Then, on small pictures: the shade in corners (from the depth), what the wet road mirrors, the light that
 * hangs in the air (walking each line of sight through the shadow map that is there anyway, and past the lamps), and a
 * pyramid of blurred pictures that is both the glare of the lens and the light meter. A single last pass puts it all
 * together, blurs what moves past, and develops the print: the costly grading runs once for each dot and not once for
 * each layer of things.
 *
 * There are two ways to fill a screen that has more dots than the sheet. Steady: each frame looks at slightly different
 * places, and they add up over time (see `Steady`). Or each frame for itself, drawn larger along edges.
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
  private readonly corners?: Corners;
  private readonly mirror?: WetMirror;
  private readonly steady?: Steady;
  /** Light with everything laid over it, for `Steady` */
  private readonly whole?: THREE.WebGLRenderTarget;
  /** Rays around strong lamps */
  private readonly star?: THREE.WebGLRenderTarget;
  /** Quarter, eighth ... of the picture */
  private readonly pyramid: THREE.WebGLRenderTarget[] = [];
  /** A single dot: how far the eye has opened */
  private readonly eye: THREE.WebGLRenderTarget;
  /** The finished picture, before it is drawn larger */
  private flat?: THREE.WebGLRenderTarget;
  private readonly gather: Pass;
  private readonly smooth: Pass;
  private readonly lay?: Pass;
  private readonly rays?: Pass;
  private readonly shrinkFirst: Pass;
  private readonly shrink: Pass;
  private readonly spread: Pass;
  private readonly meter: Pass;
  private readonly show: Pass;
  private enlarge?: Pass;
  private metered = false;
  private readonly size = new THREE.Vector2();
  private readonly at = new THREE.Vector3(NaN, 0, 0);
  private readonly sight: Sight;
  /** Where everything was a moment ago, and what moves by itself */
  readonly movers: Movers;
  private readonly spoil: number[] = [];
  private seenFrom: string | number = '';
  /** The lamps of the streets, for their streaks on wet roads */
  set lamps(street: Lamps | undefined) { if (this.mirror) this.mirror.street = street; }
  /** Height of open water, which has a mirror of its own, m */
  waterLevel?: number;
  /** Fine water behind the cars, which is walked through as the air is */
  cloud?: Cloud;

  /**
   * @param coarse how many dots of the screen share one of the air, a side.
   * @param steps along each line of sight
   * @param taps motion blur taps
   * @param bloom glare of bright things
   * @param shade whether corners are darker, and wet roads mirror what stands on them
   * @param steady whether the picture adds up over time, see above
   * @param samples looks at each edge: 4, 2 or 0
   */
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly sun: THREE.DirectionalLight,
    private readonly coarse: number,
    private readonly steps: number,
    taps: number,
    bloom = false,
    shade = false,
    steady = false,
    // Phones draw tile by tile, where two looks a dot cost little; four would eat their memory. On a fine screen two do as well
    samples = isHandheld() || (renderer.getPixelRatio?.() ?? 1) > 1.2 ? 2 : 4,
  ) {
    this.bloom = bloom;
    const has = (name: string) => renderer.extensions.has(name);
    // As small as eight bits a colour, but it keeps the sun apart from a white wall
    const light: THREE.RenderTargetOptions = has('EXT_color_buffer_float')
      ? { type: THREE.UnsignedInt101111Type, format: THREE.RGBFormat }
      : { type: has('EXT_color_buffer_half_float') ? THREE.HalfFloatType : THREE.UnsignedByteType };
    this.sheet = asSheet(new THREE.WebGLRenderTarget(1, 1, { ...light, samples, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType), generateMipmaps: false }));
    const small = smallTarget;
    this.air = small();
    this.soft = small();
    this.eye = small();
    for (let i = 0; i < LEVELS; i++) this.pyramid.push(small({ ...light, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }));
    const u = CLIMATE;
    const sight = (this.sight = sightUniforms(this.sheet.depthTexture));
    this.movers = new Movers(this.sheet);
    const moved = this.movers.uniforms;
    if (shade) {
      this.corners = new Corners(sight, sun);
      this.mirror = new WetMirror(sight, this.sheet.texture, moved.uWho);
    }
    this.gather = overwrite('Air', {
      ...sight, uShade: { value: null }, uSunPlan: { value: PLAN }, uToShade: { value: new THREE.Matrix4() }, uUnlook: { value: new THREE.Matrix4() },
      uToLight: { value: new THREE.Vector3() }, uLight: { value: new THREE.Color() }, uThick: { value: 0 }, uGround: { value: 0 }, uExposure: { value: 1 },
      uNight: u.uNight, uRain: u.uRain, uLampMap: u.uLampMap, uLampBox: u.uLampBox, uBeamAt: u.uBeamAt, uBeam: u.uBeam, uBeamTurn: u.uBeamTurn,
    }, /* glsl */ `
varying vec2 vAt;
uniform sampler2D uLampMap;
uniform highp sampler2DShadow uShade;
uniform mat4 uToShade, uUnlook;
uniform mat3 uBeamTurn;
uniform vec4 uLampBox, uSunPlan[ 17 ];
uniform vec3 uToLight, uLight, uBeamAt, uBeam;
uniform float uThick, uGround, uExposure, uNight, uRain;
${SIGHT}
${SUN_LOOK}
void main() {
	float deep = away( textureLod( uDepth, vAt, 0.0 ).r );
	vec3 ray = vec3( ( vAt * 2.0 - 1.0 ) * uWide + uLean, - 1.0 ), uEye = uUnlook[ 3 ].xyz;
	float reach = min( deep * length( ray ), ${REACH.toFixed(1)} );
	ray = normalize( mat3( uUnlook ) * ray );
	// Four neighbours look at different places in turn, and are mixed afterwards: four times the steps for free
	ivec2 dot1 = ivec2( gl_FragCoord.xy ) & 1;
	float shift = fract( ( float( dot1.x ^ dot1.y ) * 2.0 + float( dot1.y ) + 0.5 ) * 0.25 + uTurn * 0.618034 );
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
		lit += thick * sunLook( uShade, a.xyz + b.xyz * t, ${WIDE} );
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
				head += vec3( 1.0, 0.10, 0.04 ) * thick * uBeam.y * exp( - spread * 2.2 ) * 7.0 / ( 4.0 + rz * rz );
			}
		}
	}
	vec3 sunTint = mix( vec3( 1.0 ), vec3( 1.12, 0.95, 0.78 ), lowSun * 0.65 );
	vec3 sunAir = uLight * sunTint * lit * phase * uThick;
	vec3 streetAir = street * uNight * 2.5 * uThick;
	vec3 beamAir = head * ( 0.45 + 1.95 * beamAtmo ) * max( uThick, 0.0022 );
	vec3 light = ( sunAir + streetAir + beamAir ) * uExposure;
	gl_FragColor = vec4( min( light, 60.0 ), min( deep, 2000.0 ) );
}`);
    this.smooth = overwrite('AirEven', { uRaw: { value: this.air.texture } }, EVEN.replaceAll('SLACK', '0.12'));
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
    const finish = {
      uAir: { value: this.soft.texture }, uCorners: { value: this.corners?.soft.texture ?? null }, uMirror: { value: this.mirror?.soft.texture ?? null },
      uGlow: { value: false }, uShaded: { value: false }, uMirrored: { value: false }, uSunShare: { value: 0 }, uCloud: { value: null }, uClouded: { value: false },
    };
    this.finish = finish;
    if (steady) {
      this.whole = small(light);
      this.lay = overwrite('Lay', { ...sight, ...finish, uPicture: { value: this.sheet.texture } }, /* glsl */ `
varying vec2 vAt;
uniform sampler2D uPicture;
${SIGHT}
${SHEET}
${FINISH}
void main() {
	ivec2 at = ivec2( gl_FragCoord.xy );
	gl_FragColor = vec4( toSheet( finished( fromSheet( texelFetch( uPicture, at, 0 ).rgb ), away( texelFetch( uDepth, at, 0 ).r ) ) ), 1.0 );
}`);
      this.steady = new Steady(sight, moved);
    }
    if (bloom) {
      this.star = small({ ...light, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      // Edges of the iris and scratches of the front lens: strong lamps get a long flat ray and four short ones.
      // 40 looks for 1/64 of the dots, and only when it is dark
      this.rays = overwrite('Star', { uSource: { value: this.pyramid[1].texture } }, /* glsl */ `
varying vec2 vAt;
uniform sampler2D uSource;
void main() {
	vec2 o = 1.0 / vec2( textureSize( uSource, 0 ) );
	vec3 sum = vec3( 0.0 );
	for ( int k = 0; k < 6; k ++ ) {
		bool flat1 = k < 2;
		vec2 way = flat1 ? vec2( float( k ) * 2.0 - 1.0, 0.0 ) : normalize( vec2( ( k & 1 ) == 0 ? 0.42 : - 0.42, k < 4 ? 1.0 : - 1.0 ) );
		int n = flat1 ? 12 : 4;
		for ( int i = 0; i < n; i ++ ) {
			float t = float( i ) + 0.5;
			// In turn above, on and below the line: a lamp close by would leave a bar with hard edges
			vec2 off = flat1 ? vec2( 0.0, float( i % 3 - 1 ) * 0.9 ) : vec2( 0.0 );
			vec3 c = textureLod( uSource, vAt + ( way * t + off ) * o, 0.0 ).rgb;
			float most = max( max( c.r, c.g ), c.b );
			c *= smoothstep( 0.9, 3.0, most ) * exp( - t * ( flat1 ? 0.28 : 0.75 ) );
			sum += flat1 ? c * vec3( 0.8, 0.95, 1.25 ) : c;
		}
	}
	gl_FragColor = vec4( min( sum * 0.06, vec3( 8.0 ) ), 1.0 );
}`);
    }
    this.show = overwrite('Lens', {
      ...sight, ...moved, ...finish,
      uPicture: { value: this.sheet.texture }, uEye: { value: this.eye.texture }, uGlare: { value: this.pyramid[0].texture }, uStar: { value: this.star?.texture ?? null }, uStars: { value: 0 },
      toneMappingExposure: { value: 1 }, uMetered: { value: false }, uBloomOn: { value: false }, uBloomStrength: { value: 0.04 },
      uOpen: { value: 0 }, uSpeed: { value: 0 }, uAspect: { value: 1 }, uTall: { value: 1 },
    }, /* glsl */ `
#include <tonemapping_pars_fragment>
varying vec2 vAt;
uniform sampler2D uPicture, uGlare, uEye, uStar;
uniform float uOpen, uSpeed, uAspect, uTall, uBloomStrength, uStars;
uniform bool uMetered, uBloomOn;
${SIGHT}
${MOVED}
${DRAWN_OUT}
${steady ? '' : FINISH}
void main() {
	vec3 c = textureLod( uPicture, vAt, 0.0 ).rgb;
	float d = textureLod( uDepth, vAt, 0.0 ).r, deep = away( d );
	bool still = true;
	if ( uOpen > 0.0 ) {
		vec4 clip = vec4( vec3( vAt, d ) * 2.0 - 1.0, 1.0 );
		ivec2 here = ivec2( vAt * vec2( textureSize( uWho, 0 ) ) );
		vec4 tag = tagHere( here );
		int who = whoIn( tag );
		vec2 stretch = vec2( uAspect, 1.0 );
		if ( turnOf( who ) != 0.0 ) {
			// A wheel goes round its hub: along arcs, and further than any streak
			float turn = clamp( turnOf( who ) * uOpen, - ${MOST_TURN.toFixed(1)}, ${MOST_TURN.toFixed(1)} );
			vec4 own = mat4( noted( who, 5 ), noted( who, 6 ), noted( who, 7 ), noted( who, 8 ) ) * clip;
			own.xyz /= own.w;
			mat4 out1 = mat4( noted( who, 9 ), noted( who, 10 ), noted( who, 11 ), noted( who, 12 ) );
			// Between the spokes something far behind them is seen: what counts is where the look goes through the sheet they lie in
			if ( tag.g > 0.5 ) {
				vec4 eye = mat4( noted( who, 5 ), noted( who, 6 ), noted( who, 7 ), noted( who, 8 ) ) * vec4( clip.xy, - 1.0, 1.0 );
				eye.xyz /= eye.w;
				float face = noted( who, 4 ).z, deeper = own.x - eye.x;
				if ( abs( deeper ) > 1e-3 ) own.xyz = mix( eye.xyz, own.xyz, clamp( ( face - eye.x ) / deeper, 0.0, 1.0 ) );
				clip = out1 * vec4( own.xyz, 1.0 );
				clip /= clip.w;
			}
			// A slow one is followed, so what its way tells of the turning is not to be counted twice
			if ( abs( turnOf( who ) ) < ${FOLLOWED.toFixed(2)} ) turn *= 1.0 - shareOf( who );
			vec2 way = wayOf( vAt, clip, tag );
			way *= min( 1.0, ${LONGEST.toFixed(3)} / max( length( way * stretch ), 1e-6 ) );
			// Seen from the side all of it moves; at the ends of the arc, the most
			float dots = max( length( ( turned( out1, own.xyz, 0.1 ).xy - vAt ) * stretch ) * abs( turn ) * 10.0, length( way * stretch ) ) * uTall;
			if ( dots > 1.0 ) {
				still = false;
				float n = clamp( ceil( dots * 0.7 ), 3.0, ${(taps * 2).toFixed(1)} );
				float luck = mix( 0.5, grain( gl_FragCoord.xy ), clamp( dots / n - 1.0, 0.0, 1.0 ) );
				vec3 sum = c * 0.5;
				float all = 0.5;
				for ( float i = 0.0; i < n; i ++ ) {
					float frac = ( i + luck ) / n - 0.5;
					vec3 there = turned( out1, own.xyz, turn * frac );
					vec2 at = there.xy + way * frac;
					// Dots at the rim of the wheel hold some of the road. And the tread goes round behind the side of the tyre: it must
					// not take the colour of its stripes.
					if ( abs( textureLod( uWho, at, 0.0 ).r * 255.0 - float( who ) ) > 0.1 || away( textureLod( uDepth, at, 0.0 ).r ) < there.z * 0.985 - 0.01 ) continue;
					sum += textureLod( uPicture, at, 0.0 ).rgb;
					all += 1.0;
				}
				c = sum / all;
			}
		} else {
		vec2 way = wayOf( vAt, clip, tag );
		if ( who == 0 ) {
			// Subtle peripheral high-speed radial motion sense above 150 km/h (41.67 m/s)
			float highSpeed = smoothstep( 41.67, 88.0, uSpeed );
			if ( highSpeed > 0.001 ) {
				vec2 rad = ( vAt - 0.5 ) * stretch;
				float radLen = length( rad );
				float edge = smoothstep( 0.28, 0.80, radLen );
				vec2 radDir = rad / max( radLen, 1e-4 );
				way += vec2( radDir.x / max( uAspect, 0.5 ), radDir.y ) * ( edge * highSpeed * 0.014 * min( uOpen, 1.0 ) );
			}
		}
		float far1 = length( way * stretch );
		way *= min( 1.0, ${LONGEST.toFixed(3)} / max( far1, 1e-6 ) );
		float dots = min( far1, ${LONGEST.toFixed(3)} ) * uTall;
		// Most of the time most of the picture stands nearly still, and costs nothing here
		if ( dots > 1.0 ) {
			still = false;
			int n = int( clamp( dots, 2.0, ${taps.toFixed(1)} ) );
			// Only gaps between the looks need it; on a short way it would fray the edges
			float luck = mix( 0.5, fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ), clamp( dots / ${taps.toFixed(1)} - 1.0, 0.0, 1.0 ) );
			vec3 sum = c;
			float all = 1.0;
			for ( int i = 0; i < n; i ++ ) {
				float frac = ( float( i ) + luck ) / float( n ) - 0.5;
				vec2 at = vAt + way * frac;
				float w = 1.0 - 0.32 * abs( frac * 2.0 );
				int join = joins( at, who, deep );
				if ( join != 1 ) {
					// Something is in the way there. What the streak loses on one side it gets from the other, or it would be shorter
					// around the car than elsewhere.
					at = vAt - way * frac;
					int instead = joins( at, who, deep );
					if ( instead != 1 && join * instead != 4 ) continue;
					if ( instead == 2 ) w *= 0.5;
				}
				sum += textureLod( uPicture, at, 0.0 ).rgb * w;
				all += w;
			}
			c = sum / all;
		}
		}
	}
${steady ? /* glsl */ `
	if ( still ) {
		// Mixing again and again has taken the edge off
		vec2 o = 1.0 / vec2( textureSize( uPicture, 0 ) );
		vec3 a = textureLod( uPicture, vAt - vec2( o.x, 0.0 ), 0.0 ).rgb, b = textureLod( uPicture, vAt + vec2( o.x, 0.0 ), 0.0 ).rgb;
		vec3 e = textureLod( uPicture, vAt - vec2( 0.0, o.y ), 0.0 ).rgb, f = textureLod( uPicture, vAt + vec2( 0.0, o.y ), 0.0 ).rgb;
		vec3 low = min( min( a, b ), min( e, f ) ), high = max( max( a, b ), max( e, f ) );
		c = clamp( c + ( c - 0.25 * ( a + b + e + f ) ) * 0.8, min( low, c ), max( high, c ) );
	}
	vec3 light = fromSheet( c );` : `
	vec3 light = finished( fromSheet( c ), deep );`}
	if ( uBloomOn ) light = mix( light, textureLod( uGlare, vAt, 0.0 ).rgb, uBloomStrength );
	if ( uStars > 0.0 ) light += textureLod( uStar, vAt, 0.0 ).rgb * uStars;
	if ( uMetered ) light *= textureLod( uEye, vec2( 0.5 ), 0.0 ).r;
	// Subtle cinema optical vignette (zero tunnel vision)
	vec2 vigUv = ( vAt - 0.5 ) * vec2( uAspect * 0.56, 1.0 );
	light *= clamp( 1.0 - dot( vigUv, vigUv ) * 0.33, 0.8, 1.0 );
	c = graded( light );
	c = mix( c * 12.92, 1.055 * pow( max( c, vec3( 0.0 ) ), vec3( 0.41667 ) ) - 0.055, step( 0.0031308, c ) );
	// Imperceptible noise against steps in the sky
	c += ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.00583715, 0.06711056 ) ) ) ) - 0.5 ) / 255.0;
	gl_FragColor = vec4( clamp( c, 0.0, 1.0 ), 1.0 );
}`);
  }
  private readonly finish: Record<'uAir' | 'uCorners' | 'uMirror' | 'uGlow' | 'uShaded' | 'uMirrored' | 'uSunShare' | 'uCloud' | 'uClouded', THREE.IUniform>;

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
    const { renderer, sheet, size, coarse, steady } = this;
    renderer.getDrawingBufferSize(size);
    const w = Math.max(1, Math.round(size.x * this.scale)), h = Math.max(1, Math.round(size.y * this.scale));
    const finished = steady ? size : { x: w, y: h };
    const glare = this.pyramid[0], [gw, gh] = [Math.ceil(finished.x / FIRST), Math.ceil(finished.y / FIRST)];
    if (glare.width !== gw || glare.height !== gh) {
      this.pyramid.forEach((t, i) => t.setSize(Math.ceil(finished.x / (FIRST << i)), Math.ceil(finished.y / (FIRST << i))));
      this.star?.setSize(Math.ceil(finished.x / 8), Math.ceil(finished.y / 8));
      (this.shrinkFirst.material.uniforms.uTexel.value as THREE.Vector2).set(1 / finished.x, 1 / finished.y);
    }
    steady?.setSize(size.x, size.y);
    if (sheet.width === w && sheet.height === h) return sheet;
    sheet.setSize(w, h);
    this.whole?.setSize(w, h);
    for (const t of [this.air, this.soft]) t.setSize(Math.ceil(w / coarse), Math.ceil(h / coarse));
    this.movers.setSize(w, h);
    this.corners?.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
    this.mirror?.setSize(w, h);
    return sheet;
  }

  /**
   * Has every shader made that some later hour, weather or size of the picture will ask for: the light of lamps in the air,
   * the wet road, the rays at night and the enlarging. Made in the middle of a drive, each would hold up a frame.
   */
  warm() {
    const { renderer } = this;
    this.gather.warm(renderer, this.air);
    this.smooth.warm(renderer, this.soft);
    this.corners?.warm(renderer);
    this.mirror?.warm(renderer);
    this.cloud?.warm(renderer, this.sight, this.gather.material.uniforms, this.steps > 8 ? 14 : 9);
    if (this.star) this.rays?.warm(renderer, this.star);
    this.show.warm(renderer, null);
    if (this.steady) return;
    this.enlarger().warm(renderer, null);
    // three.js makes another one for a target that is not the screen
    this.show.warm(renderer, this.flat!);
  }

  /** Makes the shaders that are first needed in the middle of a drive */
  compile(camera: THREE.Camera) { this.movers.warm(this.renderer, camera); }

  /** @param view name or number of the take: a cut from one to another is no movement */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, car: Vehicle, light: Daylight, view: string | number, dt: number) {
    const { renderer, steady, sight } = this;
    const sheet = this.prepare();
    // Too slow for that: veils, as on Low
    if (this.cloud) this.cloud.marched = this.airy && Cloud.able(renderer);
    const tan = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
    sight.uRange.value.set(camera.near, camera.far);
    sight.uWide.value.set(tan * camera.aspect, tan);
    const lens = camera.projectionMatrix.elements, [right, up] = [lens[8], lens[9]];
    if (steady) sight.uTurn.value = steady.nudge(camera, sheet.width, sheet.height) % 1024;
    sight.uLean.value.set(lens[8] * sight.uWide.value.x, lens[9] * sight.uWide.value.y);
    renderer.setRenderTarget(sheet);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    this.spill();
    const [asideX, asideY] = [lens[8], lens[9]];
    lens[8] = right;
    lens[9] = up;

    const show = this.show.material.uniforms;
    const jumped = this.follow(camera, car, view, dt);
    const any = this.movers.follow(camera, dt, jumped) && (!!steady || show.uOpen.value > 0);
    // Exactly as the picture was drawn
    lens[8] = asideX;
    lens[9] = asideY;
    this.movers.draw(renderer, camera, any);
    lens[8] = right;
    lens[9] = up;
    inARow(renderer, () => this.develop(scene, camera, car, light, jumped, dt));
  }

  /** From the light of the scene to the dots of the screen */
  private develop(scene: THREE.Scene, camera: THREE.PerspectiveCamera, car: Vehicle, light: Daylight, jumped: boolean, dt: number) {
    const { renderer, sun, pyramid, steady, sheet, finish } = this, show = this.show.material.uniforms;
    show.uAspect.value = this.size.x / this.size.y;
    show.uTall.value = steady ? this.size.y : sheet.height;
    show.uSpeed.value = car.speed;
    const night = CLIMATE.uNight.value;
    const u = this.gather.material.uniforms;
    u.uShade.value = sun.shadow.map?.depthTexture ?? null;
    u.uToShade.value.copy(sun.shadow.matrix);
    u.uUnlook.value.copy(camera.matrixWorld);
    u.uToLight.value.copy(light.toLight);
    u.uLight.value.copy(light.sun).multiplyScalar(light.power);
    u.uThick.value = airThickness(light.far);
    u.uGround.value = car.position.y;
    u.uExposure.value = light.exposure;
    // Active whenever sun shafts, street lamps, or headlight beams can scatter in the air; not on a clear midday,
    // when it adds next to nothing and would cost two passes
    finish.uGlow.value = this.airy && !!u.uShade.value && (night > 0.02 || CLIMATE.uBeam.value.x > 0.01 || light.power * u.uThick.value > 0.015);
    if (finish.uGlow.value) {
      this.gather.run(renderer, this.air);
      this.smooth.run(renderer, this.soft);
    }
    const cloud = this.cloud?.marched && this.cloud.draw(renderer, this.sight, u, light, Math.ceil(sheet.width / 4), Math.ceil(sheet.height / 4), this.steps > 8 ? 14 : 9, dt, car);
    finish.uClouded.value = !!cloud;
    finish.uCloud.value = cloud || this.air.texture;
    finish.uShaded.value = this.airy && !!this.corners;
    if (finish.uShaded.value) {
      this.corners!.run(renderer, camera, light, car.position);
      // What the sun brings, against what comes from all around
      finish.uSunShare.value = light.power / (light.power + 1.6 + 1.2 * light.hemi);
    }
    finish.uMirrored.value = this.airy && !!this.mirror?.run(renderer, scene, camera, light.exposure, this.waterLevel, car);
    let picture = sheet;
    if (steady) {
      if (jumped) steady.forget();
      const plain = !finish.uGlow.value && !finish.uClouded.value && !finish.uShaded.value && !finish.uMirrored.value;
      if (!plain) this.lay!.run(renderer, this.whole!);
      picture = steady.run(renderer, (plain ? sheet : this.whole!).texture);
    }
    show.uPicture.value = this.shrinkFirst.material.uniforms.uPicture.value = picture.texture;
    show.uBloomOn.value = this.bloom;
    show.uMetered.value = this.bloom;
    show.uStars.value = 0;
    if (this.bloom) {
      show.uBloomStrength.value = bloomStrength(light.toLight.y, night, CLIMATE.uRain.value);
      this.shrinkFirst.run(renderer, pyramid[0]);
      for (let i = 1; i < LEVELS; i++) {
        this.shrink.material.uniforms.uSource.value = pyramid[i - 1].texture;
        this.shrink.run(renderer, pyramid[i]);
      }
      // Half a second to get used to a tunnel; at once where the camera has jumped
      this.meter.material.uniforms.uPace.value = this.metered ? 1 - Math.exp(-dt / 0.6) : 1;
      // Night is to look like night
      this.meter.material.uniforms.uKey.value = -1.7 - 2.3 * night;
      this.metered = true;
      this.meter.run(renderer, this.eye);
      if (this.rays && night > 0.1) {
        show.uStars.value = Math.min(1, night * 1.2 - 0.1);
        this.rays.run(renderer, this.star!);
      }
      for (let i = LEVELS - 1; i > 0; i--) {
        this.spread.material.uniforms.uSource.value = pyramid[i].texture;
        this.spread.run(renderer, pyramid[i - 1]);
      }
    }
    if (steady || (sheet.width === this.size.x && sheet.height === this.size.y)) {
      this.show.run(renderer, null);
      return;
    }
    const enlarge = this.enlarger();
    if (this.flat!.width !== sheet.width || this.flat!.height !== sheet.height) this.flat!.setSize(sheet.width, sheet.height);
    this.show.run(renderer, this.flat!);
    enlarge.run(renderer, null);
  }

  /**
   * The four looks at each edge have been mixed into one, and nobody needs them any more. Chips that draw tile by tile
   * keep them on the chip until told otherwise, and would write all of them out: 32 bytes a dot. three.js says so only
   * to one make of headset.
   */
  private spill() {
    const { renderer, sheet, spoil } = this;
    if (!sheet.samples) return;
    const many = (renderer.properties?.get(sheet) as { __webglMultisampledFramebuffer?: WebGLFramebuffer } | undefined)?.__webglMultisampledFramebuffer;
    if (!many) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (!spoil.length) spoil.push(gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT);
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, many);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, spoil);
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  }

  /**
   * How long the shutter is open. @returns whether the camera has jumped. The game says so by a new take; what is caught
   * here besides is a leap no hand can make, however far out the camera is and however slow the machine.
   */
  private follow(camera: THREE.PerspectiveCamera, car: Vehicle, view: string | number, dt: number) {
    const { at } = this;
    const jumped = view !== this.seenFrom || !(at.distanceTo(camera.position) < 2 + camera.position.distanceTo(car.position) * 0.6 + car.speed * dt * 3);
    this.show.material.uniforms.uOpen.value = this.blur ? shutter(dt, jumped) : 0;
    if (jumped) this.metered = false;
    at.copy(camera.position);
    this.seenFrom = view;
    return jumped;
  }

  dispose() {
    for (const t of [this.sheet, this.movers, this.air, this.soft, this.corners, this.mirror, this.steady, this.whole, this.star, this.eye, this.flat, ...this.pyramid]) t?.dispose();
    this.sheet.depthTexture?.dispose();
    for (const p of [this.gather, this.smooth, this.lay, this.rays, this.shrinkFirst, this.shrink, this.spread, this.meter, this.show, this.enlarge]) p?.dispose();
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
