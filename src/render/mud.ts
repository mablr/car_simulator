import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { clamp, smoothstep } from '../physics/util';
import { CLIMATE } from './climate';
import { PUDDLES } from './puddles';

/** Side of a dot of the height map, m */
const DOT = 0.025;
/** Dots to a cell of the coarse map that tells where there are ruts at all */
const CELL = 32;
/** Side of the scratch sheet and of the corner of it each wheel gets, dots */
const SCRATCH = 256;
const CORNER = SCRATCH / 2;
/** How far from the middle of a tyre the ground moves, m */
const AROUND = 0.42;
/** The highest ridge and the deepest rut there can be, m */
const TOP = 0.09;
const DEEP = 0.14;

/** What the ground and the flat tyre marks need to know */
export const MUD = {
  uMud: { value: null as THREE.Texture | null },
  uMudCells: { value: null as THREE.Texture | null },
  /** Middle of the square that is remembered, half its side (0: none), and up to where ruts are seen in depth, m */
  uMudAt: { value: new THREE.Vector4(0, 0, 0, 0) },
};

export const MUD_CELLS = /* glsl */ `
uniform sampler2D uMudCells;
uniform vec4 uMudAt;
/** How much of the ruts shows at a point: none where nobody has been, fading out at the rim of what is remembered */
float mudShown( vec2 p ) {
	vec2 off = abs( p - uMudAt.xy );
	float rim = uMudAt.z - max( off.x, off.y );
	if ( rim <= 1.0 || textureLod( uMudCells, p / ( 2.0 * uMudAt.z ), 0.0 ).r < 0.5 ) return 0.0;
	return smoothstep( 1.0, 5.0, rim );
}
`;

export const MUD_PARS = /* glsl */ `
${MUD_CELLS}
uniform sampler2D uMud;
float mudShade = 1.0;
vec2 mudAt( vec2 p ) { return textureLod( uMud, p / ( 2.0 * uMudAt.z ), 0.0 ).rg; }
`;

/**
 * Ruts as they are seen: the view ray is followed down to the ground as the tyres have left it. Before the rain
 * gets to it, so that water gathers in them. Expects `weatherAt`.
 */
export const MUD_LOOK = /* glsl */ `
float mudHigh = 0.0, mudBare = 0.0, mudCrest = 0.0;
float mudShow = uMudAt.z > 0.0 ? mudShown( weatherAt.xz ) : 0.0;
if ( mudShow > 0.0 ) {
	vec3 mudUp = ( vec4( nonPerturbedNormal, 0.0 ) * viewMatrix ).xyz;
	vec3 mudEye = cameraPosition - weatherAt;
	float mudAway = length( mudEye );
	mudEye /= max( mudAway, 1e-4 );
	float mudSteep = dot( mudEye, mudUp );
	vec2 spot = weatherAt.xz;
	if ( mudAway < uMudAt.w ) {
		vec2 run = ( mudEye - mudUp * mudSteep ).xz / max( mudSteep, 0.17 ) * ( 1.0 - smoothstep( 0.6, 1.0, mudAway / uMudAt.w ) );
		const float down = ${((TOP + DEEP) / 9).toFixed(5)};
		float high = ${TOP.toFixed(3)}, over = high;
		for ( int i = 0; i < 9; i ++ ) {
			high -= down;
			float ground = mudAt( spot + run * high ).r;
			if ( ground >= high ) {
				// Between this step and the one before
				high += down * ( ground - high ) / max( ground - high + over, 1e-4 );
				break;
			}
			over = high - ground;
		}
		spot += run * high;
	}
	const float dot1 = ${DOT.toFixed(4)};
	vec2 here = mudAt( spot );
	float hR = mudAt( spot + vec2( dot1, 0.0 ) ).r;
	float hL = mudAt( spot - vec2( dot1, 0.0 ) ).r;
	float hU = mudAt( spot + vec2( 0.0, dot1 ) ).r;
	float hD = mudAt( spot - vec2( 0.0, dot1 ) ).r;
	vec2 tilt = vec2( hR - hL, hU - hD ) / ( 2.0 * dot1 );
	// Sharper rut-wall bevel accent where slope climbs steeply from trough to ridge
	float wallSteep = smoothstep( 0.14, 0.85, length( tilt ) );
	tilt *= 1.0 + 0.36 * wallSteep;
	float mudCurv = clamp( ( ( hR + hL + hU + hD ) * 0.25 - here.r ) / dot1, - 1.0, 1.0 );
	mudHigh = here.r * mudShow;
	mudBare = smoothstep( 0.06, 0.5, here.g ) * mudShow;
	float mudTrough = smoothstep( 0.012, - 0.055, here.r );
	mudCrest = smoothstep( 0.004, 0.032, here.r );
	// Too small to see from further off: smooth, or it would glitter
	float fine = 1.0 / ( 1.0 + pow( mudAway * 0.0018 / max( mudSteep, 0.05 ) / dot1, 2.0 ) );
	float crumbs = 0.5;
	float pebPeak = 0.0;
	if ( mudAway < 18.0 && mudBare > 0.0 ) {
		float detailFade = 1.0 - smoothstep( 10.0, 18.0, mudAway );
		// Coarse mud clods and finer gravel pebble micro-bumps
		vec2 dx = dFdx( weatherAt.xz ) * 1.7, dy = dFdy( weatherAt.xz ) * 1.7;
		crumbs = textureGrad( uDips, spot * 1.7, dx, dy ).r;
		vec2 grain = vec2( textureGrad( uDips, spot * 1.7 + vec2( 0.012, 0.0 ), dx, dy ).r, textureGrad( uDips, spot * 1.7 + vec2( 0.0, 0.012 ), dx, dy ).r ) - crumbs;
		vec2 dxP = dx * 3.1, dyP = dy * 3.1;
		float peb = textureGrad( uDips, spot * 5.27, dxP, dyP ).r;
		float pebX = textureGrad( uDips, spot * 5.27 + vec2( 0.015, 0.0 ), dxP, dyP ).r;
		float pebY = textureGrad( uDips, spot * 5.27 + vec2( 0.0, 0.015 ), dxP, dyP ).r;
		pebPeak = smoothstep( 0.48, 0.88, peb );
		vec2 pebGrad = ( vec2( pebX, pebY ) - peb ) * ( 0.75 + 1.15 * pebPeak );
		tilt += ( grain * 1.85 + pebGrad * 2.15 * ( 0.65 + 0.65 * mudCrest ) ) * mudBare * detailFade;
	}
	tilt = clamp( tilt * fine * mudShow, - 1.85, 1.85 );
	#ifdef MUD_GROWN
		// Under grass there is earth, under bare sand more sand, damper
		float mudGreen = ( 2.0 * diffuseColor.g - diffuseColor.r - diffuseColor.b ) / ( diffuseColor.r + diffuseColor.g + diffuseColor.b + 1e-4 );
		float mudSand = smoothstep( 0.3, 0.48, diffuseColor.r ) * ( 1.0 - smoothstep( 0.1, 0.25, mudGreen ) );
		vec3 soil = mix( vec3( 0.2, 0.135, 0.078 ), diffuseColor.rgb * vec3( 0.88, 0.84, 0.78 ), mudSand );
	#else
		vec3 soil = mix( diffuseColor.rgb * vec3( 0.8, 0.74, 0.68 ), vec3( 0.2, 0.135, 0.078 ), 0.3 * uWet );
	#endif
	// Deep down it is darker and damp, ridges dry lighter; concave crevices hold soft occlusion
	soil *= ( 0.72 + 0.52 * crumbs + 0.12 * pebPeak * mudCrest ) * mix( 1.0, 0.54, mudTrough ) * ( 1.0 - 0.16 * max( mudCurv, 0.0 ) + 0.08 * max( - mudCurv, 0.0 ) );
	diffuseColor.rgb = mix( diffuseColor.rgb, soil, mudBare );
	// Glossy damp mud bottom (~0.18) vs dry matte crust (~0.90), broken up by proud pebbles
	float mudDamp = clamp( mudTrough * ( 0.86 + 0.14 * uWet ) + uWet * 0.30 * ( 1.0 - mudCrest ), 0.0, 1.0 ) * ( 1.0 - 0.38 * pebPeak );
	float dryCrustRough = clamp( 0.89 + 0.05 * mudCrest + 0.06 * ( crumbs - 0.5 ), 0.84, 0.95 );
	float dampTroughRough = mix( 0.19, 0.15, uWet ) + 0.05 * crumbs;
	roughnessFactor = mix( roughnessFactor, mix( dryCrustRough, dampTroughRough, mudDamp ), mudBare );
	normal = normalize( mix( normal, nonPerturbedNormal, mudBare * 0.85 ) - ( viewMatrix * vec4( tilt.x, 0.0, tilt.y, 0.0 ) ).xyz );
	if ( mudAway < 22.0 && uCloudSun.y > 0.02 ) {
		// Ridges throw shadows into the ruts
		float low = uCloudSun.y / max( length( uCloudSun.xz ), 0.05 );
		vec2 sunward = normalize( uCloudSun.xz + 1e-4 );
		float above = 0.0;
		for ( int i = 1; i <= 3; i ++ ) {
			float d = float( i * i ) * 0.022 + 0.012;
			above = max( above, mudAt( spot + sunward * d ).r - here.r - d * low );
		}
		mudShade = 1.0 - 0.85 * smoothstep( 0.0, 0.022, above ) * mudShow * ( 1.0 - smoothstep( 15.0, 22.0, mudAway ) );
	}
}
`;

/** Both passes are drawn as one square for each wheel, no larger than the ground it moves */
const BOX = /* glsl */ `
uniform vec4 uBox[ 4 ];
varying vec2 vAt;
`;

/**
 * Soft ground with a memory. Tyres press it down, plough it aside when they slide and dig in when they spin;
 * what leaves the rut stands beside it as a ridge, and slumps where that gets too steep. Heights are kept for
 * a square around the car, on a texture that wraps around, so nothing has to be moved along: only the patch
 * under each wheel is ever drawn.
 */
export class Mud {
  /** How far the car has sunk in, m */
  sink = 0;
  private readonly sheet: THREE.WebGLRenderTarget;
  private readonly scratch: THREE.WebGLRenderTarget;
  private readonly cells: THREE.DataTexture;
  private readonly known: Uint8Array;
  /** Which cell of the world each of them now stands for */
  private readonly cellX: Int32Array;
  private readonly cellZ: Int32Array;
  private readonly across: number;
  private readonly press: THREE.ShaderMaterial;
  private readonly keep: THREE.ShaderMaterial;
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly before = [0, 1, 2, 3].map(() => new THREE.Vector2(NaN, NaN));
  private readonly along = [0, 0, 0, 0];
  private readonly axle = new THREE.Vector3();
  private readonly colour = new THREE.Color();
  private middleX = NaN;
  private middleZ = NaN;

  /** @param size dots across what is remembered, a multiple of 32 */
  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly size: number) {
    const across = (this.across = size / CELL);
    const target = (n: number, filter: THREE.MagnificationTextureFilter) => new THREE.WebGLRenderTarget(n, n, {
      type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false, magFilter: filter, minFilter: filter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: false,
    });
    this.sheet = target(size, THREE.LinearFilter);
    this.scratch = target(SCRATCH, THREE.NearestFilter);
    this.known = new Uint8Array(across * across);
    this.cellX = new Int32Array(across * across);
    this.cellZ = new Int32Array(across * across);
    this.cells = new THREE.DataTexture(this.known, across, across, THREE.RedFormat);
    this.cells.wrapS = this.cells.wrapT = THREE.RepeatWrapping;
    this.cells.unpackAlignment = 1;
    this.cells.needsUpdate = true;
    MUD.uMud.value = this.sheet.texture;
    MUD.uMudCells.value = this.cells;
    MUD.uMudAt.value.set(0, 0, 0, 24);

    const vectors = () => ({ value: [0, 1, 2, 3].map(() => new THREE.Vector4()) });
    const box = vectors();
    this.press = new THREE.ShaderMaterial({
      name: 'MudPress', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { uBox: box, uLast: { value: this.sheet.texture }, uDips: PUDDLES.uDips, uPath: vectors(), uTyre: vectors(), uSoft: vectors(), uSlump: { value: 0.24 }, uFill: { value: new THREE.Vector4() } },
      vertexShader: /* glsl */ `${BOX}
void main() {
	int i = gl_InstanceID & 3;
	vec2 dots = position.xy * uBox[ i ].zw;
	vAt = ( uBox[ i ].xy + dots ) * ${DOT.toFixed(4)};
	gl_Position = vec4( ( dots + vec2( i & 1, i >> 1 ) * ${CORNER.toFixed(1)} ) / ${(SCRATCH / 2).toFixed(1)} - 1.0, 0.0, 1.0 );
	if ( gl_InstanceID > 3 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
}`,
      fragmentShader: /* glsl */ `
varying vec2 vAt;
uniform sampler2D uLast, uDips;
/** From and to, m. Half width, depth it presses to, slip 0..1, and the way it has rolled. Softness, what it digs out beyond, the side it leans to, and how much is earth rather than stones */
uniform vec4 uPath[ 4 ], uTyre[ 4 ], uSoft[ 4 ];
/** Shares of this step: how far steep walls slump, and how much of what a wheel moves falls back into older ruts */
uniform float uSlump;
uniform vec4 uFill;
vec2 last( vec2 p ) { return textureLod( uLast, p / ${(size * DOT).toFixed(4)}, 0.0 ).rg; }
void main() {
	const float o = ${DOT.toFixed(4)};
	vec2 c = last( vAt );
	// Too steep to stand: it slumps, while preserving crisper rut-wall bevels
	float round = ( last( vAt + vec2( o, 0.0 ) ).r + last( vAt - vec2( o, 0.0 ) ).r + last( vAt + vec2( 0.0, o ) ).r + last( vAt - vec2( 0.0, o ) ).r ) * 0.25;
	float h = mix( c.r, round, uSlump * smoothstep( 0.011, 0.028, abs( round - c.r ) ) ), g = c.g;
	float lump = textureLod( uDips, vAt * 0.83, 0.0 ).r * 0.6 + textureLod( uDips, vAt.yx * 2.3, 0.0 ).r * 0.4;
	for ( int i = 0; i < 4; i ++ ) {
		float soft = uSoft[ i ].x;
		if ( soft <= 0.0 ) continue;
		vec2 way = uPath[ i ].zw - uPath[ i ].xy, off = vAt - uPath[ i ].xy;
		float far = length( way );
		vec2 dir = far > 1e-4 ? way / far : vec2( 0.0, 1.0 );
		float t = dot( off, dir ), s = dot( off, vec2( - dir.y, dir.x ) );
		float away = length( vec2( t - clamp( t, 0.0, far ), s ) );
		float half1 = uTyre[ i ].x, slip = uTyre[ i ].z, along = uTyre[ i ].w + t;
		// The print of the tread while it rolls, long smears once it slides
		float lugs = smoothstep( - 0.35, 0.35, sin( ( along + abs( s ) * 0.55 ) * 52.0 ) ) * 0.016 * ( 1.0 - smoothstep( 0.12, 0.45, slip ) );
		float smears = ( textureLod( uDips, vec2( s * 1.15 + float( i ) * 0.31, along * 0.045 ), 0.0 ).r - 0.5 ) * 0.036 * slip;
		// Churned up, it lies in clods at the bottom too
		float clods = max( lump - 0.55, 0.0 ) * 0.11 * slip * uSoft[ i ].w;
		float bed = ( lugs + smears + clods ) * soft - uTyre[ i ].y;
		float under = smoothstep( half1 + 0.018, half1 - 0.016, away + ( lump - 0.5 ) * 0.045 * ( 0.4 + slip ) );
		// Under loose gravel the ground is hard
		h = mix( h, min( h, max( min( h, bed ) - uSoft[ i ].y, mix( - 0.03, ${(-DEEP + 0.005).toFixed(3)}, uSoft[ i ].w ) ) ), under );
		// What was there stands beside it and ahead of it, in lumps
		float broad = 0.04 + 0.055 * slip, x = ( away - half1 - broad * 0.95 ) / broad;
		float ridge = exp( - x * x ) * smoothstep( - 0.03, 0.03, t ) * soft * ( 0.012 + 0.062 * slip ) * ( 0.35 + 1.1 * lump ) * clamp( 1.0 + uSoft[ i ].z * sign( s ), 0.25, 1.75 ) * ( 1.0 - under );
		h = h < 0.0 ? min( h + ridge * uFill[ i ], max( ridge, 0.0 ) ) : max( h, ridge );
		g = max( g, max( under * ( 0.6 + 0.4 * slip ), smoothstep( 0.003, 0.016, ridge ) ) * mix( 0.32, 1.0, uSoft[ i ].w ) );
	}
	gl_FragColor = vec4( clamp( h, ${(-DEEP + 0.005).toFixed(3)}, ${(TOP - 0.002).toFixed(3)} ), g, 0.0, 1.0 );
}`,
    });
    this.keep = new THREE.ShaderMaterial({
      name: 'MudKeep', depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { uBox: box, uDrawn: { value: this.scratch.texture } },
      // Where the square runs over the rim of the texture it comes in again on the other side
      vertexShader: /* glsl */ `${BOX}
void main() {
	int i = gl_InstanceID & 3;
	const float n = ${size.toFixed(1)};
	vec2 dots = position.xy * uBox[ i ].zw;
	vAt = ( dots + vec2( i & 1, i >> 1 ) * ${CORNER.toFixed(1)} ) / ${SCRATCH.toFixed(1)};
	vec2 at = uBox[ i ].xy - floor( uBox[ i ].xy / n ) * n + dots - vec2( ( gl_InstanceID >> 2 ) & 1, gl_InstanceID >> 3 ) * n;
	gl_Position = vec4( at / n * 2.0 - 1.0, 0.0, 1.0 );
}`,
      fragmentShader: 'varying vec2 vAt; uniform sampler2D uDrawn; void main() { gl_FragColor = textureLod( uDrawn, vAt, 0.0 ); }',
    });
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
    this.geometry.setIndex([0, 1, 2, 1, 3, 2]);
    this.geometry.instanceCount = 16;
    this.mesh = new THREE.Mesh(this.geometry, this.press);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    this.clear();
  }

  /** Untouched ground again */
  clear() {
    this.known.fill(0);
    this.cells.needsUpdate = true;
    for (const b of this.before) b.x = NaN;
    this.sink = 0;
    this.wipe(0, 0, this.size);
  }

  private wipe(x: number, y: number, side: number) {
    const { renderer, sheet, colour } = this;
    const target = renderer.getRenderTarget(), alpha = renderer.getClearAlpha();
    renderer.getClearColor(colour);
    sheet.scissor.set(x, y, side, side);
    sheet.scissorTest = true;
    renderer.setRenderTarget(sheet);
    renderer.setClearColor(0, 0);
    renderer.clear(true, false, false);
    renderer.setClearColor(colour, alpha);
    sheet.scissorTest = false;
    renderer.setRenderTarget(target);
  }

  /** The square moves along with the car, a cell at a time. What it leaves behind is forgotten. */
  private follow(x: number, z: number) {
    const side = CELL * DOT, { across, known, cellX, cellZ } = this;
    const cx = Math.round(x / side), cz = Math.round(z / side);
    MUD.uMudAt.value.set(cx * side, cz * side, (this.size * DOT) / 2, MUD.uMudAt.value.w);
    if (cx === this.middleX && cz === this.middleZ) return;
    this.middleX = cx;
    this.middleZ = cz;
    for (let k = 0; k < known.length; k++) {
      if (known[k] && (Math.abs(cellX[k] - cx) > across / 2 || Math.abs(cellZ[k] - cz) > across / 2)) {
        known[k] = 0;
        this.wipe((k % across) * CELL, Math.floor(k / across) * CELL, CELL);
        this.cells.needsUpdate = true;
      }
    }
  }

  private mark(box: THREE.Vector4) {
    const { across, known, cellX, cellZ } = this;
    for (let z = Math.floor(box.y / CELL); z <= Math.floor((box.y + box.w - 1) / CELL); z++) {
      for (let x = Math.floor(box.x / CELL); x <= Math.floor((box.x + box.z - 1) / CELL); x++) {
        const k = (z - Math.floor(z / across) * across) * across + x - Math.floor(x / across) * across;
        if (!known[k]) this.cells.needsUpdate = true;
        known[k] = 255;
        cellX[k] = x;
        cellZ[k] = z;
      }
    }
  }

  update(dt: number, car: Vehicle) {
    if (dt <= 0) return;
    const { press, before, along, axle } = this;
    this.follow(car.position.x, car.position.z);
    const wet = smoothstep(0.15, 0.7, CLIMATE.uWet.value);
    const boxes = press.uniforms.uBox.value as THREE.Vector4[], paths = press.uniforms.uPath.value as THREE.Vector4[];
    const tyres = press.uniforms.uTyre.value as THREE.Vector4[], softs = press.uniforms.uSoft.value as THREE.Vector4[];
    const fill = press.uniforms.uFill.value as THREE.Vector4;
    // As much in a second whether that is 30 pictures or 144
    press.uniforms.uSlump.value = 1 - Math.exp(-16.5 * dt);
    let any = false, sunk = 0;
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i], b = before[i];
      boxes[i].set(0, 0, 0, 0);
      softs[i].set(0, 0, 0, 0);
      // Tracks are made of gravel, rolled firm; the soft earth is where the grass grows
      const firm = w.groundKind === 'dirt';
      const soft = !w.onGround ? 0 : firm ? 0.12 + 0.16 * wet : w.surface === 'grass' ? 0.35 + 0.85 * wet : 0;
      const { x, z } = w.contact;
      if (!soft || Number.isNaN(b.x)) { b.set(soft ? x : NaN, z); continue; }
      const dx = x - b.x, dz = z - b.y, moved = Math.hypot(dx, dz);
      const slip = clamp((w.tire.slideSpeed - 0.35) / 3.2, 0, 1);
      const load = clamp(w.load / 3600, 0.3, 1.3);
      const depth = soft * load * (0.022 + 0.06 * slip);
      sunk += depth;
      if (moved > (CORNER - 6) * DOT - 2 * AROUND) { b.set(x, z); continue; }
      if (moved < 0.004 && slip < 0.05) continue;
      // Sliding sideways it scrapes with its length, not its width
      axle.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation);
      const straight = moved > 1e-4 ? Math.min(1, Math.abs(axle.x * dx + axle.z * dz) / moved) : 0;
      const half = (w.axle.tire.width / 2) * Math.sqrt(1 - straight * straight) + 0.13 * straight;
      const x0 = Math.floor((Math.min(x, b.x) - AROUND) / DOT), z0 = Math.floor((Math.min(z, b.y) - AROUND) / DOT);
      boxes[i].set(x0, z0, Math.ceil((Math.max(x, b.x) + AROUND) / DOT) - x0, Math.ceil((Math.max(z, b.y) + AROUND) / DOT) - z0);
      paths[i].set(b.x, b.y, x, z);
      tyres[i].set(half, depth, slip, along[i]);
      fill.setComponent(i, 1 - Math.exp(-9 * moved - 5 * slip * dt));
      // A slide pushes most of it out on the side it goes to
      const lean = moved > 1e-4 ? ((-dz * axle.x + dx * axle.z) / moved) * Math.sign(dx * axle.x + dz * axle.z) * straight : 0;
      softs[i].set(soft, soft * slip * dt * 0.16, lean * 0.6, firm ? 0 : 1);
      along[i] = (along[i] + moved) % 251.327;
      b.set(x, z);
      this.mark(boxes[i]);
      any = true;
    }
    this.sink += (Math.min(sunk / 4, 0.075) - this.sink) * Math.min(1, dt * 7);
    if (!any) return;
    this.draw();
  }

  /** Have the shaders made while the map loads, not when a wheel first sinks in */
  warm() {
    for (const b of this.press.uniforms.uBox.value as THREE.Vector4[]) b.set(0, 0, 0, 0);
    this.draw();
  }

  private draw() {
    const { renderer, mesh } = this, target = renderer.getRenderTarget();
    const { autoClear, shadowMap: { autoUpdate, needsUpdate } } = renderer;
    renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = renderer.autoClear = false;
    mesh.material = this.press;
    renderer.setRenderTarget(this.scratch);
    renderer.render(this.scene, this.camera);
    mesh.material = this.keep;
    renderer.setRenderTarget(this.sheet);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(target);
    renderer.autoClear = autoClear;
    renderer.shadowMap.autoUpdate = autoUpdate;
    renderer.shadowMap.needsUpdate = needsUpdate;
  }

  dispose() {
    MUD.uMudAt.value.z = 0;
    this.sheet.dispose();
    this.scratch.dispose();
    this.cells.dispose();
    this.press.dispose();
    this.keep.dispose();
    this.geometry.dispose();
  }
}
