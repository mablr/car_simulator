import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { CABIN, SUNNY, touchMap } from './cabin';
import { CLIMATE } from './climate';
import type { Glazing } from './glazing';
import { asSheet } from './grade';
import { FULL, overwrite, type Pass } from './pass';
import { PLAN } from './softShadows';

const { PI, abs, atan2, cos, exp, hypot, max, min, random, sqrt } = Math;

/** Seconds for a wiper to go up and come back */
const SWEEP = 1.35;
/** How far a blade turns, rad from the foot of the glass */
const LOW = 0.1, HIGH = 1.95;
/** Drops that move, and stamps for one frame */
const DROPS = 150, STAMPS = 420;
/** Largest drop that still clings to dry glass, m across half */
const CLING = 0.0029;

/** Where the wipers are on a screen of this size: across from the middle, up from the foot, how long, m */
export const pivots = (wide: number, tall: number) => [{ x: 0.352 * wide, len: tall * 0.8 }, { x: -0.255 * wide, len: tall * 0.8 }];

/** The two pointed at by whoever goes round: angle of the blades at a time of the swing */
export const bladeAt = (swing: number) => LOW + (HIGH - LOW) * (0.5 - 0.5 * cos(swing));

/** Water that runs over a screen: where each drop is and what becomes of it. No graphics, no memory made on the way. */
export class Runnels {
  readonly x = new Float32Array(DROPS);
  readonly y = new Float32Array(DROPS);
  readonly r = new Float32Array(DROPS);
  private readonly vx = new Float32Array(DROPS);
  private readonly vy = new Float32Array(DROPS);
  /** How far till it leaves a bead behind, m, and how hard it clings here */
  private readonly left = new Float32Array(DROPS);
  private readonly hold = new Float32Array(DROPS);
  private readonly all = [this.x, this.y, this.r, this.vx, this.vy, this.left, this.hold];
  count = 0;

  /** @param random where luck comes from, for tests */
  constructor(readonly wide: number, readonly tall: number, private readonly random = Math.random) {}

  add(x: number, y: number, r: number) {
    if (this.count >= DROPS) return;
    const i = this.count++;
    this.x[i] = x; this.y[i] = y; this.r[i] = r;
    this.vx[i] = this.vy[i] = 0;
    this.left[i] = 0.008 + 0.02 * this.random();
    this.hold[i] = this.random();
  }

  drop(i: number) {
    const n = --this.count;
    for (const a of this.all) a[i] = a[n];
  }

  /**
   * @param across and @param up what pushes them along the glass, m/s²: weight, wind and the turns of the car
   * @param wet how closely smaller drops lie in their way, 0 to 1
   * @param trail told of each stretch: from, to, how wide. @param bead told of what stays behind
   */
  step(dt: number, across: number, up: number, wet: number, trail: (x0: number, y0: number, x1: number, y1: number, r: number) => void, bead: (x: number, y: number, r: number) => void) {
    const { x, y, r, vx, vy, left, hold } = this;
    const push = hypot(across, up);
    for (let i = this.count - 1; i >= 0; i--) {
      // Weight grows with all of the drop, what holds it only with its rim
      const free = push * (r[i] / CLING) ** 2 - (5.2 + 5 * hold[i]) * (hypot(vx[i], vy[i]) > 0.01 ? 0.55 : 1);
      if (free > 0) {
        const goal = min(0.9, free * 0.008 * (r[i] / CLING)), k = 1 - exp(-dt * 14);
        // It feels its way along the wettest path: a little to and fro
        const sway = (this.random() - 0.5) * 0.5;
        const ux = across / push - (up / push) * sway, uy = up / push + (across / push) * sway;
        vx[i] += (ux * goal - vx[i]) * k;
        vy[i] += (uy * goal - vy[i]) * k;
      } else { vx[i] *= exp(-dt * 20); vy[i] *= exp(-dt * 20); }
      const dx = vx[i] * dt, dy = vy[i] * dt, way = hypot(dx, dy);
      if (way > 1e-5) {
        const x0 = x[i], y0 = y[i];
        x[i] += dx;
        y[i] += dy;
        trail(x0, y0, x[i], y[i], r[i]);
        // It takes up what lies there, and leaves a film and beads
        r[i] = min(0.0056, max(0.0004, sqrt(r[i] * r[i] + way * (0.00006 * wet - 0.0045 * r[i]))));
        if (this.random() < way * 60) hold[i] = this.random();
        if ((left[i] -= way) < 0) {
          left[i] = 0.006 + 0.03 * this.random();
          bead(x0, y0, r[i] * (0.3 + 0.25 * this.random()));
        }
      }
      if (y[i] < -0.01 || y[i] > this.tall + 0.01 || abs(x[i]) > this.wide / 2 + 0.01) { this.drop(i); continue; }
      for (let j = 0; j < i; j++) {
        const ex = x[j] - x[i], ey = y[j] - y[i], reach = (r[i] + r[j]) * 0.85;
        if (ex * ex + ey * ey > reach * reach) continue;
        const a = r[i] ** 3, b = r[j] ** 3;
        x[j] = (x[j] * b + x[i] * a) / (a + b);
        y[j] = (y[j] * b + y[i] * a) / (a + b);
        r[j] = min(0.0056, Math.cbrt(a + b));
        this.drop(i);
        break;
      }
    }
  }
}

/** Whether a blade goes over a spot while it turns from one angle to another */
export function sweptBy(x: number, y: number, pivot: { x: number; len: number }, from: number, to: number) {
  const dx = x - pivot.x, r = hypot(dx, y);
  if (r > pivot.len || r < pivot.len * 0.2) return false;
  const a = atan2(y, dx);
  return a >= min(from, to) - 0.004 && a <= max(from, to) + 0.004;
}

const STAMP = /* glsl */ `
attribute vec4 aWay, aHow;
uniform vec2 uSize;
varying vec2 vOff;
varying vec4 vHow;
varying float vLong;
void main() {
	vec2 along = aWay.zw - aWay.xy;
	float len = length( along );
	vec2 u = len > 1e-6 ? along / len : vec2( 1.0, 0.0 );
	float r = aHow.x;
	vOff = vec2( position.x * ( len + 2.0 * r ) + 0.5 * len, position.y * 2.0 * r );
	vLong = len;
	vHow = aHow;
	vec2 at = aWay.xy + u * vOff.x + vec2( - u.y, u.x ) * vOff.y;
	gl_Position = vec4( at.x / uSize.x * 2.0, at.y / uSize.y * 2.0 - 1.0, 0.0, 1.0 );
}`;
const STAMP_PARS = /* glsl */ `
varying vec2 vOff;
varying vec4 vHow;
varying float vLong;
/** 0 in the middle, 1 at the rim */
float off() { return length( vec2( vOff.x - clamp( vOff.x, 0.0, vLong ), vOff.y ) ) / vHow.x; }
`;

const layer = (name: string, size: THREE.Vector2, fragmentShader: string, blending: Partial<THREE.ShaderMaterialParameters>) => new THREE.ShaderMaterial({
  name, uniforms: { uSize: { value: size } }, vertexShader: STAMP, fragmentShader: STAMP_PARS + fragmentShader, depthTest: false, depthWrite: false, transparent: true, toneMapped: false, blending: THREE.CustomBlending, ...blending,
});

/**
 * The windscreen from inside: rain that gathers on it, runs and is wiped away, and what low sun shows of the dust and
 * the scratches in the glass.
 *
 * How high the water stands is kept in a small picture of the glass: red what sits still, green what runs. Each frame adds
 * a few stamps to it and the blades clear their sector, so it costs little, however many drops there are. What shows is one
 * surface out of that height: where two drops touch they flow together by themselves. Drops turn upside down what is
 * behind them; for that the picture before this one is at hand, a quarter as wide.
 */
export class WetScreen {
  readonly mesh?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly runnels!: Runnels;
  private readonly water!: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly flat = new THREE.Camera();
  private readonly clear!: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly wipe!: THREE.InstancedBufferGeometry;
  private readonly stamp!: THREE.InstancedBufferGeometry;
  private readonly stamps!: THREE.InstancedBufferAttribute[];
  private readonly shrink!: Pass;
  private readonly behind!: THREE.WebGLRenderTarget;
  private readonly arms!: ReturnType<typeof pivots>;
  /** Told by drops that move, see `Runnels.step` */
  private readonly trail = (x0: number, y0: number, x1: number, y1: number, r: number) => this.put(this.wipe, x0, y0, x1, y1, r * 0.95, 0.06);
  private readonly bead = (x: number, y: number, r: number) => this.put(this.stamp, x, y, x, y, r, 0.9);
  private going = 0;
  /** Where in their swing the blades last wiped the picture of the water */
  private wiped = 0;
  /** How much of the water on a visor has gone since it was last taken off the picture, as a power of e */
  private gone = 0;
  private wet = 0;
  private due = 0;
  private dirty = false;
  /** Seconds without rain */
  private dry = 0;

  /**
   * @param before the picture as light. None on Low, where drops only show the sky.
   * @param visor of a helmet: without wipers, so near that all is out of focus, and blown dry by the wind
   */
  constructor(private readonly pane: Pick<Glazing['panes'][number], 'mesh' | 'uniforms'>, private readonly renderer?: THREE.WebGLRenderer, private readonly before?: THREE.Texture, size = 1024, private readonly visor = false) {
    if (!pane.mesh || !renderer) return;
    const box = pane.uniforms.uBox.value;
    this.arms = visor ? [{ x: 0, len: -1 }, { x: 0, len: -1 }] : pivots(box.z, box.w);
    this.runnels = new Runnels(box.z, box.w);
    const metres = new THREE.Vector2(box.z, box.w);
    this.water = new THREE.WebGLRenderTarget(size, size / 2, { depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.clear = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      name: 'Wipe', depthTest: false, depthWrite: false, transparent: true, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
      uniforms: { uSize: { value: metres }, uArms: { value: this.arms.map(({ x, len }) => new THREE.Vector2(x, len)) }, uFrom: { value: 0 }, uTo: { value: 0 }, uStay: { value: 1 } },
      vertexShader: FULL,
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform vec2 uSize, uArms[ 2 ];
uniform float uFrom, uTo, uStay;
float worn( float r ) { return fract( sin( floor( r * 420.0 ) * 91.7 ) * 4375.5 ); }
void main() {
	vec2 p = vec2( ( vAt.x - 0.5 ) * uSize.x, vAt.y * uSize.y );
	float kept = uStay;
	for ( int i = 0; i < 2; i ++ ) {
		vec2 off = p - vec2( uArms[ i ].x, 0.0 );
		float r = length( off ), a = atan( off.y, off.x ), rim = 0.0025 / max( r, 0.05 );
		if ( r > uArms[ i ].y || r < uArms[ i ].y * 0.2 || a < min( uFrom, uTo ) - rim || a > max( uFrom, uTo ) + rim ) continue;
		// Rubber that is no longer new leaves threads of water
		kept = min( kept, worn( r + float( i ) ) > 0.93 ? 0.62 : 0.0 );
	}
	gl_FragColor = vec4( kept, 0.0, 1.0, 1.0 );
}`,
    }));
    this.clear.renderOrder = 0;
    const quads = () => {
      const g = new THREE.InstancedBufferGeometry();
      const { index, attributes: { position } } = new THREE.PlaneGeometry(1, 1);
      g.setIndex(index).setAttribute('position', position);
      for (const name of ['aWay', 'aHow']) g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(STAMPS * 4), 4).setUsage(THREE.DynamicDrawUsage));
      g.instanceCount = 0;
      return g;
    };
    this.wipe = quads();
    this.stamp = quads();
    this.stamps = [this.wipe, this.stamp].flatMap(({ attributes: { aWay, aHow } }) => [aWay, aHow] as THREE.InstancedBufferAttribute[]);
    const wipe = new THREE.Mesh(this.wipe, layer('Runnel', metres, 'void main() { float d = off(); if ( d > 1.0 ) discard; gl_FragColor = vec4( mix( vHow.y, 1.0, smoothstep( 0.7, 1.0, d ) ), 1.0, 1.0, 1.0 ); }', { blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor }));
    const stamp = new THREE.Mesh(this.stamp, layer('Drop', metres, 'void main() { float d = off(); if ( d > 1.0 ) discard; float h = vHow.y * sqrt( 1.0 - d * d ); gl_FragColor = vec4( h * ( 1.0 - vHow.z ), h * vHow.z, 0.0, 1.0 ); }', { blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor }));
    wipe.renderOrder = 1;
    stamp.renderOrder = 2;
    this.scene.add(this.clear, wipe, stamp);
    this.scene.matrixWorldAutoUpdate = false;
    for (const m of this.scene.children) m.frustumCulled = false;

    this.behind = asSheet(new THREE.WebGLRenderTarget(256, 144, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }));
    this.shrink = overwrite('ShrinkBehind', { uPicture: { value: before ?? null } }, /* glsl */ `
varying vec2 vAt;
uniform sampler2D uPicture;
void main() {
	vec2 d = 0.25 / vec2( 256.0, 144.0 );
	vec3 c = 0.25 * ( texture2D( uPicture, vAt + d ) + texture2D( uPicture, vAt - d ) + texture2D( uPicture, vAt + vec2( d.x, - d.y ) ) + texture2D( uPicture, vAt + vec2( - d.x, d.y ) ) ).rgb;
	// Drops show it and are in the next one themselves: a dot that is no number would spread from picture to picture
	gl_FragColor = vec4( dot( c, vec3( 1.0 ) ) < 1e5 ? c : vec3( 0.0 ), 1.0 );
}`);
    // Now, and not with the first drop. three.js makes another one for each kind of target.
    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(this.water);
    renderer.compile(this.scene, this.flat);
    renderer.setRenderTarget(target);
    if (before) this.shrink.warm(renderer, this.behind);

    const u = CLIMATE;
    this.mesh = new THREE.Mesh(pane.mesh.geometry, new THREE.ShaderMaterial({
      name: 'WetScreen', transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      premultipliedAlpha: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      defines: { SHARP: visor ? '2.2' : '0.6', ...(before && { PICTURE: 1 }), ...(visor && { VISOR: 1 }) },
      uniforms: {
        ...CABIN, uBox: pane.uniforms.uBox, uArms: this.clear.material.uniforms.uArms, uSwing: { value: 0 }, uWet: { value: 0 }, uFilm: { value: 0 }, uMoving: { value: 0 }, uDry: { value: 0 }, uGlare: { value: 0 },
        uWater: { value: this.water.texture }, uBehind: { value: this.behind.texture }, uCabinTouch: { value: touchMap() },
        uSkyHorizon: u.uSkyHorizon, uSkyZenith: u.uSkyZenith, uNight: u.uNight, uSunColor: { value: new THREE.Color() }, uSunPlan: { value: PLAN },
      },
      vertexShader: /* glsl */ `
attribute vec2 aPane;
varying vec2 vPane;
varying vec3 vAt, vFace;
varying float vSunny;
varying vec2 vSun;
uniform vec3 uCabinSun;
uniform mat4 uCabin;
${SUNNY}
void main() {
	vPane = aPane;
	vec4 at = modelMatrix * vec4( position, 1.0 );
	vAt = at.xyz;
	vFace = mat3( modelMatrix ) * normal;
	vSunny = cabinSunny();
	gl_Position = projectionMatrix * viewMatrix * at;
}`,
      fragmentShader: /* glsl */ `
varying vec2 vPane;
varying vec3 vAt, vFace;
varying float vSunny;
uniform mat4 uCabin;
uniform vec4 uBox;
uniform vec2 uArms[ 2 ];
uniform float uSwing, uWet, uFilm, uMoving, uDry, uGlare, uNight;
uniform vec3 uSkyHorizon, uSkyZenith, uCabinSun, uCabinWarm, uSunColor;
uniform sampler2D uWater, uCabinTouch, uBehind;
/** x: seconds since the blade that turns about this point was here, y: distance to the blade, m, z: to its arm */
vec3 wiped( vec2 p, vec2 arm ) {
	vec2 off = p - vec2( arm.x, 0.0 );
	float len = arm.y, r = length( off ), a = atan( off.y, off.x );
	if ( r > len + 0.02 ) return vec3( 9.0 );
	float blade = mix( ${LOW.toFixed(3)}, ${HIGH.toFixed(3)}, 0.5 - 0.5 * cos( uSwing ) );
	float turn = ( a - blade ) * r;
	vec2 line = vec2( r < len && r > len * 0.2 ? abs( turn ) : 9.0, r < len * 0.62 ? abs( turn + 0.02 * ( 1.0 - r / ( len * 0.62 ) ) ) - 0.004 * ( 1.0 - r / len ) : 9.0 );
	if ( a < ${LOW.toFixed(3)} || a > ${HIGH.toFixed(3)} || r > len || r < len * 0.2 ) return vec3( 9.0, line );
	float way = acos( clamp( 1.0 - 2.0 * ( a - ${LOW.toFixed(3)} ) / ${(HIGH - LOW).toFixed(3)}, - 1.0, 1.0 ) );
	return vec3( min( mod( uSwing - way, 6.283185 ), mod( uSwing + way, 6.283185 ) ) / 6.283185 * ${SWEEP.toFixed(2)}, line );
}
vec3 shown( vec3 c ) {
	#ifdef TONE_MAPPING
		c = toneMapping( c );
	#endif
	return linearToOutputTexel( vec4( c, 1.0 ) ).rgb;
}
float height( vec2 at ) { vec2 w = textureLod( uWater, at, 0.0 ).rg; return max( w.r - uDry, w.g ); }
void main() {
	vec2 at = ( vPane - uBox.xy ) / uBox.zw;
	at.y = 1.0 - at.y;
	vec2 p = vec2( ( at.x - 0.5 ) * uBox.z, at.y * uBox.w );
	vec3 look = normalize( vAt - cameraPosition ), face = normalize( vFace );
	vec3 glow = vec3( 0.0 );
	vec4 c = vec4( 0.0 );
	vec3 one = wiped( p, uArms[ 0 ] ), two = wiped( p, uArms[ 1 ] );
	if ( uGlare > 0.0 ) {
		// Dust and fine scratches throw some of the light aside, the more the closer one looks to the sun
		vec3 way = mat3( uCabin ) * look;
		float near1 = clamp( dot( way, uCabinSun ), 0.0, 1.0 );
		vec4 dust = texture2D( uCabinTouch, p * 1.7 ), fine = texture2D( uCabinTouch, p * 9.0 + 0.3 );
		float clean = min( one.x, two.x ) < 8.9 ? 0.55 : 1.0;
		float veil = ( 0.35 + 1.3 * smoothstep( 0.35, 0.8, dust.b ) * ( 0.6 + 0.8 * fine.b ) + 0.7 * smoothstep( 0.5, 0.95, dust.a ) ) * clean;
		float cut = 0.0;
		for ( int i = 0; i < 2; i ++ ) {
			vec2 off = p - vec2( uArms[ i ].x, 0.0 );
			float r = length( off );
			if ( r > uArms[ i ].y || r < uArms[ i ].y * 0.2 ) continue;
			// Blades scratch in arcs, and a scratch shines where it lies across the way to the sun
			vec2 across = normalize( vec2( dFdx( r ), dFdy( r ) ) + 1e-7 );
			vec3 toSun = ( viewMatrix * ( vec4( uCabinSun, 0.0 ) * uCabin ) ).xyz, here = ( viewMatrix * vec4( look, 0.0 ) ).xyz;
			vec2 to = normalize( toSun.xy / max( - toSun.z, 0.05 ) - here.xy / max( - here.z, 0.05 ) + 1e-5 );
			float thin = textureLod( uCabinTouch, vec2( r * 7.0, atan( off.y, off.x ) * 0.05 + float( i ) * 0.3 ), 0.0 ).b;
			cut += pow( abs( dot( across, to ) ), 24.0 ) * smoothstep( 0.45, 0.75, thin );
		}
		#ifdef VISOR
			veil *= 0.35;
			cut = 0.0;
		#endif
		float facing1 = abs( dot( normalize( mat3( uCabin ) * face ), uCabinSun ) );
		float spread = 0.0007 / ( 0.0016 + ( 1.0 - near1 ) ) + 0.007;
		glow = uSunColor * ( vSunny * uGlare * facing1 * ( veil * spread + cut * 0.0026 / ( 0.018 + ( 1.0 - near1 ) ) ) );
		// The top of the dashboard mirrored in the glass, faint and out of focus
		float steep = 1.0 - abs( dot( look, face ) );
		glow += uCabinWarm * vSunny * ( 0.10 * ( 0.04 + 0.5 * steep * steep * steep ) * ( 1.0 - smoothstep( 0.1, 0.75, at.y ) ) );
	}
	#ifndef PICTURE
		// Laid over a finished picture, where faint light counts for more
		glow *= 0.3;
	#endif
	if ( uWet > 0.0 ) {
		vec2 dot1 = 1.0 / vec2( textureSize( uWater, 0 ) );
		float h = height( at );
		vec2 slope = vec2( height( at + vec2( dot1.x, 0.0 ) ) - height( at - vec2( dot1.x, 0.0 ) ), height( at + vec2( 0.0, dot1.y ) ) - height( at - vec2( 0.0, dot1.y ) ) );
		float soft = clamp( fwidth( h ), 0.05, 0.3 );
		#ifdef VISOR
			// A finger's breadth from the eye: no edges
			float there = smoothstep( 0.12, 0.95, h );
		#else
			float there = smoothstep( 0.3 - soft, 0.3 + soft, h );
		#endif
		// Behind a blade a film stays for a moment, and dulls what is behind it
		float since = min( one.x, two.x ), film = uFilm * ( since < 8.9 ? 1.0 - smoothstep( 0.0, 0.55, since ) : 0.35 );
		// Upside down and the wrong way round, as in any drop. Across the glass counts to the left.
		vec2 bent = vec2( - slope.x, slope.y ) * 0.42;
		#ifdef PICTURE
			vec2 screen = gl_FragCoord.xy / vec2( textureSize( uBehind, 0 ) );
			vec2 spot = clamp( SCREEN_AT + vec2( bent.x, bent.y * 1.4 ), 0.004, 0.996 );
			vec3 seen = textureLod( uBehind, spot, SHARP ).rgb;
			vec3 dull = textureLod( uBehind, SCREEN_AT, 2.6 ).rgb;
		#else
			vec3 sky = mix( uSkyHorizon, uSkyZenith, 0.3 ) * 0.85;
			vec3 seen = mix( uSkyHorizon * 0.12, sky, smoothstep( - 0.5, 0.5, bent.y * 3.0 - 0.15 ) );
			vec3 dull = uSkyHorizon * 0.5;
		#endif
		// Light that meets the rim of a drop too flatly does not get through
		float rim = clamp( length( slope ) * 1.35, 0.0, 1.0 );
		#ifndef VISOR
			seen *= 1.0 - 0.42 * rim * rim;
		#endif
		#ifdef VISOR
			c.a = there * 0.62;
		#else
			c.a = there * 0.96;
		#endif
		c.rgb = seen;
		#ifdef PICTURE
			float haze = film * 0.5 * ( 1.0 - there );
		#else
			float haze = film * 0.2 * ( 1.0 - there );
		#endif
		c.rgb = mix( c.rgb, dull, haze / max( c.a + haze, 1e-4 ) );
		c.a = c.a + haze;
	}
	if ( uMoving > 0.0 ) {
		float w = max( fwidth( p.y ), 0.0004 );
		float blade = 1.0 - smoothstep( 0.0042 - w, 0.0042 + w, min( one.y, two.y ) ), arm = 1.0 - smoothstep( 0.0035 - w, 0.0035 + w, min( one.z, two.z ) );
		vec3 black = uSkyHorizon * mix( 0.012, 0.03, arm );
		float much = max( blade, arm );
		c = mix( c, vec4( black, 1.0 ), much );
		glow *= 1.0 - much;
	}
	if ( c.a < 0.004 && dot( glow, vec3( 1.0 ) ) < 0.0005 ) discard;
	gl_FragColor = vec4( shown( c.rgb ) * c.a + shown( glow ), c.a );
}`.replaceAll('SCREEN_AT', '( gl_FragCoord.xy / uScreen )').replace('			vec2 screen = gl_FragCoord.xy / vec2( textureSize( uBehind, 0 ) );\n', '').replace('uniform vec4 uBox;', 'uniform vec4 uBox;\nuniform vec2 uScreen;'),
    }));
    this.mesh.material.uniforms.uScreen = { value: new THREE.Vector2(1, 1) };
    this.mesh.renderOrder = 3;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    pane.mesh.parent!.add(this.mesh);
    this.mesh.matrix.copy(pane.mesh.matrix);
  }

  private put(into: THREE.InstancedBufferGeometry, x0: number, y0: number, x1: number, y1: number, r: number, much: number, runs = 0) {
    const n = into.instanceCount;
    if (n >= STAMPS) return;
    into.instanceCount = n + 1;
    const way = into.attributes.aWay.array, how = into.attributes.aHow.array, i = n * 4;
    way[i] = x0; way[i + 1] = y0; way[i + 2] = x1; way[i + 3] = y1;
    how[i] = r; how[i + 1] = much; how[i + 2] = runs;
  }

  /** Moves the blades. With each frame, as they are seen from outside too. @param rain 0 to 1, or what is thrown at the car */
  swing(dt: number, rain: number) {
    if (!this.mesh) return;
    const { uSwing } = this.mesh.material.uniforms as Record<string, THREE.IUniform<number>>, before = uSwing.value;
    // The last sweep is finished before they rest
    const resting = rain < 0.03;
    if (!resting && !this.visor) this.going = 1;
    if (!this.going) return;
    uSwing.value = (before + (dt / SWEEP) * 2 * PI) % (2 * PI);
    if (resting && uSwing.value < before) { this.going = 0; uSwing.value = 0; }
  }

  /** The water. @param rain 0 to 1, or what is thrown at the car. @param inside whether somebody looks through it from the driver's seat */
  update(dt: number, rain: number, car: Vehicle, inside: boolean) {
    const { mesh, pane, renderer, runnels } = this;
    if (!mesh || !renderer) return;
    const u = mesh.material.uniforms;
    const whole = pane.uniforms.uBroken.value === 0;
    const resting = rain < 0.03;
    const before = this.wiped, { x: wide, y: tall } = this.clear.material.uniforms.uSize.value as THREE.Vector2;
    this.wiped = u.uSwing.value as number;
    this.dry = resting ? this.dry + dt : 0;
    this.wet += (min(1, rain * 1.3) - this.wet) * min(1, dt * 1.2);
    const some = !resting || (this.dry < 40 && this.dirty);
    if (some && whole && dt > 0) {
      const { wipe, stamp } = this;
      wipe.instanceCount = stamp.instanceCount = 0;
      const pace = car.speed;
      this.due = min(this.due + dt * rain * (this.visor ? 1900 : 1300) * wide * tall * (1 + pace / 22), 200);
      for (; this.due >= 1; this.due--) {
        const x = (random() - 0.5) * wide, y = random() * tall, luck = random();
        const r = (0.0012 + 0.0026 * luck ** 4) * (this.visor ? 1.7 : 1);
        if (r > CLING * 0.85) runnels.add(x, y, r);
        else this.put(stamp, x, y, x + (random() - 0.5) * 0.0008, y + 0.0011 * min(1, pace / 20) * random(), r, 0.75 + 0.25 * random());
      }
      // Along the glass: weight down it, wind up it and out to the sides, and the turns of the car
      const { x: ax, y: ay, z: az } = car.acceleration, wind = min(26, pace * pace * 0.0165);
      runnels.step(min(dt, 0.05), -ax, wind - ay * 0.55 + az * 0.83, this.wet, this.trail, this.bead);
      const from = bladeAt(before), to = bladeAt(u.uSwing.value as number);
      if (this.going) for (let i = runnels.count - 1; i >= 0; i--) if (sweptBy(runnels.x[i], runnels.y[i], this.arms[0], from, to) || sweptBy(runnels.x[i], runnels.y[i], this.arms[1], from, to)) runnels.drop(i);
      for (let i = 0; i < runnels.count; i++) this.put(stamp, runnels.x[i], runnels.y[i], runnels.x[i], runnels.y[i] + 0.0006, runnels.r[i], 1, 1);
      for (const a of this.stamps) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, (a === wipe.attributes.aWay || a === wipe.attributes.aHow ? wipe : stamp).instanceCount * 4);
        a.needsUpdate = true;
      }
      const w = this.clear.material.uniforms;
      // Nothing is wiped while they rest: an empty sector
      w.uFrom.value = this.going ? from : 9;
      w.uTo.value = this.going ? to : 9;
      // Not bit by bit: the picture has 256 steps, and less than half of one would be rounded away with every frame
      if (this.visor) this.gone += dt * (0.6 + pace / 20);
      w.uStay.value = this.gone > 0.04 ? exp(-this.gone) : 1;
      if (this.gone > 0.04) this.gone = 0;
      this.paint(renderer);
      this.dirty = true;
    } else if (this.dirty && this.dry >= 40) {
      this.dirty = false;
      runnels.count = 0;
      this.paint(renderer, true);
    }
    const { uCabinSun } = CABIN;
    const sun = uCabinSun.value;
    u.uWet.value = this.dirty && whole ? 1 : 0;
    u.uFilm.value = this.wet;
    u.uMoving.value = this.going || (inside && whole && !this.visor) ? 1 : 0;
    u.uDry.value = max(0, (this.dry - 6) / 34) * 0.75;
    u.uGlare.value = inside && whole && sun.y > -0.05 ? 1 : 0;
    mesh.visible = whole && (u.uWet.value > 0 || u.uMoving.value > 0 || u.uGlare.value > 0);
    if (mesh.visible && this.before && u.uWet.value) this.shrink.run(renderer, this.behind);
  }

  /** Dots of the picture it is drawn into */
  size(width: number, height: number) { this.mesh?.material.uniforms.uScreen.value.set(width, height); }

  /** What the sun brings, for the glare in the glass */
  light(sun: THREE.Color, power: number) {
    (this.mesh?.material.uniforms.uSunColor.value as THREE.Color | undefined)?.copy(sun).multiplyScalar(power);
  }

  private paint(renderer: THREE.WebGLRenderer, wash = false) {
    const target = renderer.getRenderTarget(), { autoClear } = renderer;
    renderer.setRenderTarget(this.water);
    renderer.autoClear = false;
    if (wash) renderer.clear(true, false, false);
    else renderer.render(this.scene, this.flat);
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(target);
  }

  dispose() {
    this.water?.dispose();
    this.behind?.dispose();
    this.shrink?.dispose();
    for (const m of this.scene.children as THREE.Mesh[]) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    this.mesh?.material.dispose();
  }
}

/** The visor of a helmet, as a pane for `WetScreen`: a flat piece that goes wherever the eye does */
export function visorPane(): Pick<Glazing['panes'][number], 'mesh' | 'uniforms'> {
  const [wide, tall] = [0.36, 0.19];
  const g = new THREE.PlaneGeometry(wide, tall).translate(0, 0, -0.12), { position } = g.attributes;
  // As on a windscreen seen from inside: across to the left, and down
  const flat = Float32Array.from({ length: position.count * 2 }, (_, i) => (i % 2 ? -position.getY(i >> 1) : -position.getX(i >> 1)));
  g.setAttribute('aPane', new THREE.BufferAttribute(flat, 2));
  const mesh = new THREE.Mesh(g);
  new THREE.Group().add(mesh);
  return { mesh, uniforms: { uGlass: { value: null }, uBox: { value: new THREE.Vector4(-wide / 2, -tall / 2, wide, tall) }, uHit: { value: new THREE.Vector2() }, uBroken: { value: 0 }, uDents: { value: [] } } };
}
