import * as THREE from 'three';

/** Covers the picture; `vAt` runs from 0 to 1 */
export const FULL = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }';

/** What every pass that looks at the depth of the picture has to know. One object, shared by all of them. */
export const sightUniforms = (depth: THREE.Texture | null) => ({
  uDepth: { value: depth },
  /** Nearest and farthest distance the camera draws, m */
  uRange: { value: new THREE.Vector2(0.1, 10000) },
  /** Half the width and height of the picture, one metre away */
  uWide: { value: new THREE.Vector2(1, 1) },
  /** How far that window is pushed aside for this picture, m */
  uLean: { value: new THREE.Vector2() },
  /** Counts pictures, for grain that differs from one to the next. Stands still where nothing evens it out. */
  uTurn: { value: 0 },
});
export type Sight = ReturnType<typeof sightUniforms>;

/** Distances and places from the depth of the picture. Places are as the camera sees them: x right, y up, z backwards. */
export const SIGHT = /* glsl */ `
uniform sampler2D uDepth;
uniform vec2 uRange, uWide, uLean;
uniform float uTurn;
/** Distance along the view, m, of a depth as the graphics chip keeps it */
float away( float d ) { return uRange.x * uRange.y / ( uRange.y - d * ( uRange.y - uRange.x ) ); }
/** The place of the thing in a dot. Always the middle of a dot: half way between, chance would decide which depth is read. */
vec3 spotOf( ivec2 dot1, ivec2 size ) {
	dot1 = clamp( dot1, ivec2( 0 ), size - 1 );
	float d = away( texelFetch( uDepth, dot1, 0 ).r );
	return vec3( ( ( ( vec2( dot1 ) + 0.5 ) / vec2( size ) * 2.0 - 1.0 ) * uWide + uLean ) * d, - d );
}
/** Of the two neighbours, unless it is no other dot at all, at the edge of the picture */
vec3 nearer( vec3 a, vec3 b ) { return dot( b, b ) == 0.0 || ( dot( a, a ) > 0.0 && abs( a.z ) < abs( b.z ) ) ? a : b; }
/** Which way the surface in a dot faces: the nearer neighbour on each side belongs to it */
vec3 facingOf( ivec2 dot1, ivec2 size, vec3 p ) {
	vec3 r = spotOf( dot1 + ivec2( 1, 0 ), size ) - p, l = p - spotOf( dot1 - ivec2( 1, 0 ), size );
	vec3 t = spotOf( dot1 + ivec2( 0, 1 ), size ) - p, b = p - spotOf( dot1 - ivec2( 0, 1 ), size );
	return normalize( cross( nearer( r, l ), nearer( t, b ) ) );
}
/** Grain without clumps, another one for each picture (Jimenez 2014) */
float grain( vec2 at ) { return fract( 52.9829189 * fract( dot( at + 5.588238 * uTurn, vec2( 0.06711056, 0.00583715 ) ) ) ); }
`;

/** A picture of numbers for the next pass */
export const smallTarget = (more: THREE.RenderTargetOptions = {}) => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, ...more });

/** A pass that writes over what was there */
export const overwrite = (name: string, uniforms: Record<string, THREE.IUniform>, fragmentShader: string) => new Pass(new THREE.ShaderMaterial({
  name, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false, uniforms, vertexShader: FULL, fragmentShader,
}));

/**
 * One, two, one over nine dots that belong to the same surface: exactly what makes neighbours even that took turns.
 * The distance lies in alpha.
 */
export const EVEN = /* glsl */ `
uniform sampler2D uRaw;
void main() {
	ivec2 at = ivec2( gl_FragCoord.xy ), rim = textureSize( uRaw, 0 ) - 1;
	vec4 c = texelFetch( uRaw, at, 0 );
	vec3 sum = vec3( 0.0 );
	float all = 0.0;
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		vec4 n = texelFetch( uRaw, clamp( at + ivec2( x, y ), ivec2( 0 ), rim ), 0 );
		float w = float( ( 2 - abs( x ) ) * ( 2 - abs( y ) ) ) * ( 0.02 + step( abs( n.a - c.a ), SLACK * c.a + 0.1 ) );
		sum += n.rgb * w;
		all += w;
	}
	gl_FragColor = vec4( sum / all, c.a );
}`;

/** Whoever has several passes under way */
let rowing: THREE.WebGLRenderer | undefined;
const EMPTY = new THREE.Scene(), NOWHERE = new THREE.Camera();
for (const o of [EMPTY, NOWHERE]) o.matrixAutoUpdate = o.matrixWorldAutoUpdate = false;

/**
 * Many passes one after another. three.js gets ready for a whole scene each time it is asked to draw, with lights, lists
 * and clipping, which for one rectangle takes longer than all the rest: here it does that once, for all of them together.
 */
export function inARow(renderer: THREE.WebGLRenderer, passes: () => void) {
  if (rowing) return passes();
  const { shadowMap, autoClear } = renderer, { autoUpdate, needsUpdate } = shadowMap, before = renderer.getRenderTarget();
  shadowMap.autoUpdate = shadowMap.needsUpdate = renderer.autoClear = false;
  renderer.setRenderTarget(null);
  const back = () => {
    renderer.autoClear = autoClear;
    shadowMap.autoUpdate = autoUpdate;
    shadowMap.needsUpdate = needsUpdate;
  };
  // Still within the drawing of that scene, in which there is nothing
  EMPTY.onAfterRender = () => {
    back();
    rowing = renderer;
    try { passes(); } finally { rowing = undefined; }
  };
  // Without a graphics chip, for the moment, nothing is called
  try { renderer.render(EMPTY, NOWHERE); } finally { back(); }
  renderer.setRenderTarget(before);
}

/** Passes whose shader is there, but has not drawn anything yet, and what each is to draw on */
const fresh = new Map<Pass, Set<THREE.WebGLRenderTarget | null>>();

/**
 * Has each of them draw a single dot. Asking for a shader is only half of it: the driver does the rest when it is first drawn with, and the
 * first rain waited for five of them at once. After all have been asked for, so that a driver which can builds them side by side.
 */
export function drawFresh(renderer: THREE.WebGLRenderer) {
  for (const [pass, targets] of fresh) for (const target of targets) pass.dot(renderer, target);
  fresh.clear();
}

/** What only has to be there once the next picture is drawn, and whose it is */
const waiting = new Map<object, () => void>();

/**
 * Passes that the next picture looks at. They are drawn along with it, as soon as it has begun: it is ready for that then,
 * and they cost next to nothing. Whatever they are made of must stay as it is until then: see `finished`.
 */
export function before(renderer: THREE.WebGLRenderer, whose: object, passes: () => void) {
  finished(renderer, whose);
  waiting.set(whose, passes);
}

/** Nothing of that one waits any more. To be asked before anything is changed that its passes are made of. */
export function finished(renderer: THREE.WebGLRenderer, whose: object) {
  if (waiting.has(whose)) inARow(renderer, drawWaiting);
}

/** Nobody wants them any more */
export const forget = (whose: object) => { waiting.delete(whose); };

function drawWaiting() {
  const all = [...waiting.values()];
  waiting.clear();
  for (const passes of all) passes();
}

/** A picture has begun: called where three.js draws its shadows, before anything of the picture itself */
export function begun(renderer: THREE.WebGLRenderer) {
  if (!waiting.size || rowing) return;
  const target = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
  rowing = renderer;
  try { drawWaiting(); } finally { rowing = undefined; }
  renderer.setRenderTarget(target, face, level);
}

/** One pass over a texture */
export class Pass {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly quad: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  /** @param geometry what it draws, if not all of it. @param clears whether what was there is taken away before */
  constructor(readonly material: THREE.ShaderMaterial, geometry: THREE.BufferGeometry = new THREE.PlaneGeometry(1, 1), private readonly clears = !material.transparent) {
    this.quad = new THREE.Mesh(geometry, material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    // Nothing here ever moves, and a dozen of these are drawn in every picture
    for (const o of [this.scene, this.camera, this.quad]) o.matrixAutoUpdate = o.matrixWorldAutoUpdate = false;
  }

  /** @param layer of a target that has several */
  run(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null, layer = 0) {
    const before = renderer.getRenderTarget();
    if (rowing === renderer && !layer && this.short(renderer, target)) { renderer.setRenderTarget(before); return; }
    const { autoUpdate, needsUpdate } = renderer.shadowMap;
    renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false;
    // What is laid over something must find it still there
    const { autoClear } = renderer;
    renderer.autoClear = this.clears;
    renderer.setRenderTarget(target, layer);
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(before);
    renderer.shadowMap.autoUpdate = autoUpdate;
    renderer.shadowMap.needsUpdate = needsUpdate;
    if (rowing) this.known(renderer).drawn = true;
  }

  /** What three.js keeps about the material. It forgets it when the graphics chip has forgotten everything, and so whether the rectangle has been sent. */
  private known(renderer: THREE.WebGLRenderer) { return renderer.properties.get(this.material) as { drawn?: boolean }; }

  /** In a row, once all of it has been drawn before: nothing but the rectangle. @returns whether that was possible */
  private short(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null) {
    // Smaller copies are only made after a whole scene
    if (!this.known(renderer).drawn || target?.samples || target?.texture.generateMipmaps) return false;
    const { material, quad } = this, { buffers } = renderer.state;
    renderer.setRenderTarget(target);
    if (this.clears) {
      buffers.depth.setTest(true);
      buffers.depth.setMask(true);
      buffers.color.setMask(true);
      renderer.clear();
    }
    // The same one may come twice running, with other numbers
    material.uniformsNeedUpdate = true;
    renderer.renderBufferDirect(this.camera, this.scene, quad.geometry, material, quad, null as unknown as THREE.GeometryGroup);
    return true;
  }

  /** Has its shader made for this target now, so that no frame has to wait for it later */
  warm(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null) {
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.compile(this.scene, this.camera);
    renderer.setRenderTarget(before);
    fresh.set(this, (fresh.get(this) ?? new Set()).add(target));
  }

  /** Only the dot in the corner */
  dot(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null) {
    if (target) {
      const { scissor, scissorTest } = target, was = scissor.clone();
      scissor.set(0, 0, 1, 1);
      target.scissorTest = true;
      this.run(renderer, target);
      scissor.copy(was);
      target.scissorTest = scissorTest;
    } else {
      const was = renderer.getScissor(new THREE.Vector4()), on = renderer.getScissorTest();
      renderer.setScissor(0, 0, 1, 1);
      renderer.setScissorTest(true);
      this.run(renderer, null);
      renderer.setScissor(was);
      renderer.setScissorTest(on);
    }
  }

  dispose() {
    fresh.delete(this);
    this.quad.geometry.dispose();
    this.material.dispose();
  }
}
