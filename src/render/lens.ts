import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { CLIMATE, type Daylight } from './climate';
import { Pass } from './pass';
import { isHandheld } from './quality';

const FULL = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }';
/** How long the shutter stays open, s */
const SHUTTER = 1 / 90;
/** The longest a point is drawn out, as a share of the height of the picture */
const LONGEST = 0.034;
/** Air is looked through this far, m */
const REACH = 105;

/**
 * What a real lens would add to the picture: light that hangs in the air, and the blur of what moves past.
 *
 * The scene is drawn once, as always, only onto a texture; colours arrive there ready for the screen, so no
 * material needs another shader. Light in the air is gathered on a small picture by walking along each line
 * of sight through the shadow map that is there anyway, and past the lamps at night. The blur follows
 * each point back to where it was a moment ago, worked out from its depth and the two cameras; the car moves along with
 * the camera and stays sharp.
 */
export class Lens {
  /** Whether things that move past are blurred */
  blur = true;
  /** Neither light in the air nor blur: the picture as it is */
  plain = false;
  private readonly sheet: THREE.WebGLRenderTarget;
  private readonly air: THREE.WebGLRenderTarget;
  private readonly soft: THREE.WebGLRenderTarget;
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

  /** @param coarse how many dots of the screen share one of the air, a side. @param steps along each line of sight */
  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly sun: THREE.DirectionalLight, private readonly coarse: number, steps: number, taps: number) {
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
        uNight: u.uNight, uLampMap: u.uLampMap, uLampBox: u.uLampBox, uBeamAt: u.uBeamAt, uBeam: u.uBeam, uBeamTurn: u.uBeamTurn,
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
uniform float uThick, uGround, uExposure, uNight;
${far}
void main() {
	float deep = away( textureLod( uDepth, vAt, 0.0 ).r );
	vec4 end = uUnview * vec4( vAt * 2.0 - 1.0, 1.0, 1.0 );
	vec3 ray = normalize( end.xyz / end.w - uEye );
	float reach = min( deep / max( dot( ray, uForward ), 0.1 ), ${REACH.toFixed(1)} );
	// Four neighbours look at different places in turn, and are mixed afterwards: four times the steps for free
	ivec2 dot1 = ivec2( gl_FragCoord.xy ) & 1;
	float shift = ( float( dot1.x ^ dot1.y ) * 2.0 + float( dot1.y ) + 0.5 ) * 0.25;
	// Dust and droplets throw most of the light on in the direction it already has
	float along = dot( ray, uToLight );
	float phase = 0.006 + 0.062 / pow( 1.3025 - 1.1 * along, 1.5 );
	vec4 a = uToShade * vec4( uEye, 1.0 ), b = uToShade * vec4( ray, 0.0 );
	float lit = 0.0;
	vec3 lamps = vec3( 0.0 );
	for ( int i = 0; i < ${steps}; i ++ ) {
		// Closer together near the eye
		float u = ( float( i ) + shift ) / ${steps.toFixed(1)}, t = u * u * reach, wide = 2.0 * u * reach / ${steps.toFixed(1)};
		vec3 p = uEye + ray * t;
		float thick = wide * exp( - max( p.y - uGround, 0.0 ) * 0.03 );
		vec3 s = a.xyz + b.xyz * t;
		vec2 rim = abs( s.xy - 0.5 );
		lit += thick * ( max( rim.x, rim.y ) < 0.5 && s.z < 1.0 ? textureLod( uShade, s, 0.0 ) : 1.0 );
		if ( uNight > 0.02 ) {
			vec2 on = ( p.xz - uLampBox.xy ) * uLampBox.zw;
			if ( on.x > 0.0 && on.y > 0.0 && on.x < 1.0 && on.y < 1.0 ) {
				vec2 lamp = textureLod( uLampMap, on, 0.0 ).rg;
				if ( lamp.r > 0.002 ) {
					float below = lamp.g / lamp.r - p.y;
					// The light hangs together around the lamp and widens towards the ground
					lamps += vec3( 1.0, 0.66, 0.34 ) * thick * lamp.r * lamp.r * ( below > 0.0 ? 1.0 / ( 1.0 + below * below * 0.05 ) : exp( below * 1.6 ) ) * 3.2;
				}
			}
			if ( uBeam.x > 0.0 ) {
				vec3 own = ( p - uBeamAt ) * uBeamTurn;
				if ( own.z > 0.2 ) {
					float side = own.x / own.z, high = own.y / own.z;
					lamps += vec3( 1.0, 0.93, 0.8 ) * thick * uBeam.x * exp( - side * side * 9.0 ) * smoothstep( 0.03, - 0.04, high ) * smoothstep( - 0.5, - 0.05, high ) * 260.0 / ( 30.0 + dot( own, own ) );
				}
			}
		}
	}
	vec3 light = ( uLight * lit * phase + lamps * uNight * 2.4 ) * uThick * uExposure;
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
        uPicture: { value: this.sheet.texture }, uDepth: depth, uRange: range, uAir: { value: this.soft.texture }, uPlain: { value: false }, uGlow: { value: false },
        uBack: { value: new THREE.Matrix4() }, uBackCar: { value: new THREE.Matrix4() }, uToCar: { value: new THREE.Matrix4() }, uCar: { value: new THREE.Vector2() }, uOpen: { value: 0 }, uAspect: { value: 1 }, uTall: { value: 1 },
      },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uPicture, uDepth, uAir;
uniform mat4 uBack, uBackCar, uToCar;
uniform vec2 uCar;
uniform float uOpen, uAspect, uTall;
uniform bool uPlain, uGlow;
${far}
bool ofCar( vec4 clip ) {
	vec4 p = uToCar * clip;
	p.xyz /= p.w;
	return abs( p.x ) < 1.04 && abs( p.z ) < 2.3 && p.y > uCar.x && p.y < uCar.y;
}
void main() {
	vec3 c = textureLod( uPicture, vAt, 0.0 ).rgb;
	if ( uPlain ) { gl_FragColor = vec4( c, 1.0 ); return; }
	float d = textureLod( uDepth, vAt, 0.0 ).r, deep = away( d );
	if ( uOpen > 0.0 ) {
		vec4 clip = vec4( vec3( vAt, d ) * 2.0 - 1.0, 1.0 );
		vec4 was = ( ofCar( clip ) ? uBackCar : uBack ) * clip;
		vec2 way = was.w > 0.01 ? ( vAt - ( was.xy / was.w * 0.5 + 0.5 ) ) * uOpen : vec2( 0.0 );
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
				vec2 at = vAt + way * ( ( float( i ) + grain ) / float( n ) - 0.5 );
				float e = textureLod( uDepth, at, 0.0 ).r;
				// What stands in front, and the car above all, must not bleed into what is behind
				if ( away( e ) < deep * 0.8 || ofCar( vec4( vec3( at, e ) * 2.0 - 1.0, 1.0 ) ) ) continue;
				vec3 s = textureLod( uPicture, at, 0.0 ).rgb;
				// Light adds up, not the numbers on the screen
				sum += s * s;
				all += 1.0;
			}
			c = sqrt( sum / all );
		}
	}
	if ( ! uGlow ) { gl_FragColor = vec4( c, 1.0 ); return; }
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
	// Added as light is, never past white. A little grain keeps it from showing steps
	c = sqrt( 1.0 - ( 1.0 - c * c ) * exp( - air / all ) );
	c += ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.00583715, 0.06711056 ) ) ) ) - 0.5 ) / 255.0;
	gl_FragColor = vec4( c, 1.0 );
}`,
    }));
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
    // Under dark clouds by day there is nothing to see in the air, so nobody looks
    const glow = !!u.uShade.value && (CLIMATE.uNight.value > 0.02 || light.power * u.uThick.value > 0.004);
    show.uGlow.value = glow;
    if (glow) {
      this.gather.run(renderer, this.air);
      this.smooth.run(renderer, this.soft);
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
      u.uCar.value.set(0.03 - car.spec.cgHeight, 1.35 - car.spec.cgHeight);
    }
    viewBefore.copy(now);
    bodyBefore.copy(body);
    at.copy(camera.position);
    this.seenFrom = view;
  }

  dispose() {
    for (const t of [this.sheet, this.air, this.soft]) t.dispose();
    this.sheet.depthTexture?.dispose();
    for (const p of [this.gather, this.smooth, this.show]) p.dispose();
  }
}

/** Share of the way since the last frame that the open shutter sees. The blur looks the same on slow and on fast screens. */
export const shutter = (dt: number, jumped: boolean) => (jumped || dt <= 0 ? 0 : Math.min(SHUTTER / dt, 1.5));

/** How much light a metre of air throws about. @param far how far one can see, 1 on a clear day */
export const airThickness = (far: number) => 0.0011 / Math.max(far, 0.03) ** 0.6;
