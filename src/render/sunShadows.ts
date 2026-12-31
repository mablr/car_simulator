import * as THREE from 'three';
import { begun } from './pass';
import { CAR_LAYER, ShadowSquare, SPARE_LAYER } from './nearShadow';
import { CAR, COARSE, FAR, FINE, PLAN, WIDE } from './softShadows';
import type { StillScene } from './stillScene';

/** Around the middle of the car, m: all of it is in there, whichever way it stands */
const CAR_REACH = 3.4;
/** Other cars this near throw a shadow as well, m, and that is how much wider half the map of the car may get for them */
const COMPANY = 42, COMPANY_REACH = 12;
/** Dots around the edge that are not used, so that a wide look does not end up on the map next to it */
const RIM = COARSE * 2;
/** How far to the side the light of the sun spreads for each metre, on a clear day: the disc, and the glow close around it */
const SUN_WIDTH = 0.0056;

export interface ShadowSizes {
  /** Dots a side. 0: there is none */
  car: number;
  fine: number;
  wide: number;
  far: number;
  /** Half the width of the wide one, m */
  reach: number;
}

/** A corner of the sheet */
interface Place { x: number; y: number; small: { x: number; y: number } }

/** Where each map lies on the sheet, and the small copies beside them. Nothing lies on top of anything else. */
export function lay({ car, fine, wide, far }: ShadowSizes) {
  const places: Place[] = [];
  const column = Math.max(car, fine, far);
  const row = fine ? wide : 0;
  // The car sits below the big one, or beside it where there are only those two
  places[CAR] = { x: fine ? 0 : wide, y: row, small: { x: 0, y: 0 } };
  places[FINE] = { x: wide, y: 0, small: { x: 0, y: 0 } };
  places[WIDE] = { x: 0, y: 0, small: { x: 0, y: 0 } };
  places[FAR] = { x: wide, y: fine, small: { x: 0, y: 0 } };
  let x = fine ? car : wide;
  const y = fine ? wide : car;
  for (const [i, size] of [[WIDE, wide], [FAR, far], [FINE, fine], [CAR, car]] as const) {
    places[i].small = { x, y };
    x += (2 * size) / COARSE;
  }
  return { places, width: Math.max(wide + column, x), height: Math.max(wide, y + Math.max(wide / COARSE, fine ? car : 0)) };
}

const FULL = 'void main() { gl_Position = vec4( vec2( gl_VertexID & 1, gl_VertexID >> 1 ) * 4.0 - 1.0, 0.0, 1.0 ); }';
const pass = (name: string, fragmentShader: string) => new THREE.ShaderMaterial({
  name, vertexShader: FULL, fragmentShader, depthFunc: THREE.AlwaysDepth, blending: THREE.NoBlending, side: THREE.DoubleSide,
  uniforms: { uFrom: { value: null }, uShift: { value: new THREE.Vector2() }, uWide: { value: 0 } },
});
const HEAD = 'uniform highp sampler2D uFrom;\nuniform vec2 uShift;\nuniform float uWide;\n';

/** A picture of nothing but depth: three.js would add one of colours, as large, that nobody looks at */
class DepthSheet {
  readonly target: THREE.WebGLRenderTarget;
  readonly depth: THREE.DepthTexture;
  private frame?: WebGLFramebuffer;

  /** @param compare whether shaders ask it what is nearer, or read it as it is */
  constructor(width: number, height: number, compare: boolean) {
    this.depth = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
    this.depth.format = THREE.DepthFormat;
    this.depth.compareFunction = compare ? THREE.LessEqualCompare : null;
    this.depth.minFilter = this.depth.magFilter = compare ? THREE.LinearFilter : THREE.NearestFilter;
    this.depth.needsUpdate = true;
    this.target = new THREE.WebGLRenderTarget(width, height, { depthTexture: this.depth, generateMipmaps: false });
    this.target.scissorTest = true;
  }

  /** Also after the graphics chip has lost everything */
  ready(renderer: THREE.WebGLRenderer) {
    const { properties, state } = renderer;
    const kept = properties.get(this.target) as { __useDefaultFramebuffer?: boolean };
    if (kept.__useDefaultFramebuffer !== undefined) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    renderer.initTexture(this.depth);
    this.frame = gl.createFramebuffer()!;
    state.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, (properties.get(this.depth) as { __webglTexture: WebGLTexture }).__webglTexture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    (renderer as unknown as { setRenderTargetFramebuffer(target: THREE.WebGLRenderTarget, frame: WebGLFramebuffer): void }).setRenderTargetFramebuffer(this.target, this.frame);
  }

  /** Only this part of it is drawn on from now on */
  part(x: number, y: number, w: number, h: number) {
    this.target.viewport.set(x, y, w, h);
    this.target.scissor.set(x, y, w, h);
    return this.target;
  }

  dispose(renderer: THREE.WebGLRenderer) {
    if (this.frame) (renderer.getContext() as WebGL2RenderingContext).deleteFramebuffer(this.frame);
    this.depth.dispose();
    this.target.dispose();
  }
}

/** A lamp for three.js to draw a part of one map for. It hangs nowhere and lights nothing. */
class Slice {
  readonly light = new THREE.DirectionalLight(0x000000, 0);
  /** three.js wants a list */
  readonly only = [this.light];
  readonly camera: THREE.OrthographicCamera;
  private readonly view = new THREE.Vector4();
  private readonly both = new THREE.Matrix4();

  constructor(layers: number[]) {
    const { shadow } = this.light;
    this.camera = shadow.camera;
    this.light.castShadow = true;
    shadow.autoUpdate = false;
    this.camera.layers.disableAll();
    for (const l of layers) this.camera.layers.enable(l);
    this.camera.matrixAutoUpdate = this.camera.matrixWorldAutoUpdate = false;
    // It is told exactly what to look at
    shadow.updateMatrices = () => {};
    shadow.getViewport = () => this.view;
  }

  /** @param turn from the axes of the sun to those of the world. @param at middle, and @param half half the width, both in those of the sun */
  aim(turn: THREE.Matrix4, at: THREE.Vector3, x: number, y: number, half: number, deep: number) {
    const { camera: c } = this;
    c.matrixWorld.copy(turn).setPosition(c.position.set(at.x + x, at.y + y, at.z).applyMatrix4(turn));
    c.matrixWorldInverse.copy(c.matrixWorld).invert();
    c.left = c.bottom = -half;
    c.right = c.top = half;
    c.near = -deep;
    c.far = deep;
    c.updateProjectionMatrix();
    this.light.shadow.getFrustum().setFromProjectionMatrix(this.both.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse));
    this.light.shadow.needsUpdate = true;
  }

  /** Where on what it will be drawn */
  onto(sheet: DepthSheet, x: number, y: number, size: number) {
    const { target } = sheet;
    const { shadow } = this.light;
    shadow.map = sheet.part(x, y, size, size);
    shadow.mapSize.set(target.width, target.height);
    this.view.set(x / target.width, y / target.height, size / target.width, size / target.height);
  }
}

/**
 * All shadows of the sun. Four maps from fine to wide lie on one sheet that every material reads. What stands still is
 * drawn when the car has come far enough and not for every frame: the surroundings of the car at once, the wide maps a
 * quarter a frame on a sheet behind, which then takes the place of the one in front from one frame to the next, with
 * its place in the world. Only the car itself is drawn for every frame, on its own map, which fits it so tightly that
 * a dot is a centimetre wide.
 */
export class SunShadows {
  readonly squares: (ShadowSquare | undefined)[];
  /** The lamps that others can ask what is about to be drawn: the wide maps one after the other, and the fine one */
  readonly lamps: readonly [THREE.DirectionalLight, THREE.DirectionalLight];
  /** Other cars, if there are any: their places */
  company?: THREE.Object3D;
  private readonly big: Slice;
  private readonly close = new Slice([0, SPARE_LAYER]);
  private readonly own = new Slice([CAR_LAYER]);
  private readonly sheet: DepthSheet;
  /** Where a wide map is put together, and where the small ones are drawn, one after the other */
  private readonly back: DepthSheet;
  private readonly bench: DepthSheet;
  /** On the way to the small copies */
  private readonly rough: DepthSheet;
  private readonly places: Place[];
  private readonly turn = new THREE.Matrix4();
  private readonly unturn = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly none = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  /** The car as the sun sees it: everything is told from there, or a map kilometres wide would blur the numbers */
  private readonly origin = new THREE.Vector3();
  private sunHeight = 1;
  /** Which of the wide ones is being drawn */
  private building = -1;
  private fineDue = false;
  private carDue = false;
  private all = true;
  private waited = 0;
  private wasMoving = false;
  private wasFalling = false;
  private tick = 0;
  private readonly sheets: DepthSheet[];
  /** three.js makes a new one after the graphics chip has lost everything */
  private hooked?: THREE.WebGLShadowMap;
  private stock!: Draw;
  private readonly solid = {} as { setMaterial: State['setMaterial']; pushed: State['setMaterial'] };
  private readonly tri = new THREE.Mesh(new THREE.BufferGeometry());
  private readonly copy = pass('ShadowCopy', `${HEAD}void main() { gl_FragDepth = texelFetch( uFrom, ivec2( gl_FragCoord.xy + uShift ), 0 ).r; }`);
  // The nearest of each block on the left, the furthest on the right
  private readonly gather = pass('ShadowGather', `${HEAD}
void main() {
	vec2 at = floor( gl_FragCoord.xy - uShift );
	bool far = at.x >= uWide;
	ivec2 from = ivec2( far ? at.x - uWide : at.x, at.y ) * ${COARSE};
	float best = far ? 0.0 : 1.0;
	for ( int y = 0; y < ${COARSE}; y ++ ) for ( int x = 0; x < ${COARSE}; x ++ ) {
		float d = texelFetch( uFrom, from + ivec2( x, y ), 0 ).r;
		best = far ? max( best, d ) : min( best, d );
	}
	gl_FragDepth = best;
}`);
  // And of the blocks around it
  private readonly widen = pass('ShadowWiden', `${HEAD}
void main() {
	vec2 at = floor( gl_FragCoord.xy - uShift );
	bool far = at.x >= uWide;
	ivec2 low = ivec2( far ? uWide : 0.0, 0.0 ), high = low + ivec2( uWide ) - 1;
	float best = far ? 0.0 : 1.0;
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		float d = texelFetch( uFrom, clamp( ivec2( at ) + ivec2( x, y ), low, high ), 0 ).r;
		best = far ? max( best, d ) : min( best, d );
	}
	gl_FragDepth = best;
}`);

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly sun: THREE.DirectionalLight, private readonly sizes: ShadowSizes, private readonly direction: THREE.Vector3) {
    const { car, fine, wide, far, reach } = sizes;
    this.big = new Slice([0, SPARE_LAYER]);
    this.lamps = [this.big.light, this.close.light];
    this.squares = [
      new ShadowSquare(this.carReach(), car, 0, 0, 0.02),
      fine ? new ShadowSquare(20, fine, 4.6, 0.36) : undefined,
      new ShadowSquare(reach, wide, reach * 0.13, far ? 0.3 : 0.42, 0.14),
      far ? new ShadowSquare(reach * 3, far, reach * 0.4, 0.16, 0.2) : undefined,
    ];
    const { places, width, height } = lay(sizes);
    this.places = places;
    this.sheet = new DepthSheet(width, height, true);
    this.back = new DepthSheet(wide, wide, false);
    const small = Math.max(car, fine);
    this.bench = new DepthSheet(small, small, false);
    this.rough = new DepthSheet((2 * wide) / COARSE, wide / COARSE, false);
    this.tri.geometry.setDrawRange(0, 3);
    this.tri.frustumCulled = false;

    sun.shadow.autoUpdate = sun.shadow.needsUpdate = false;
    sun.shadow.bias = sun.shadow.normalBias = 0;
    sun.shadow.map = this.sheet.target;
    PLAN.fill(0);
    for (let c = 0; c < 4; c++) PLAN[c * 16 + 10] = -1;
    PLAN[64] = SUN_WIDTH;
    this.aim();

    this.sheets = [this.sheet, this.back, this.bench, this.rough];
    this.hook();
  }

  /** Knows what of the map the sun can see */
  still?: Pick<StillScene, 'look' | 'back'>;

  /** Drawn where three.js would draw its own: every program and list it needs is in place then */
  private hook() {
    const { renderer: { shadowMap }, solid } = this;
    this.hooked = shadowMap;
    this.stock = shadowMap.render.bind(shadowMap) as unknown as Draw;
    (shadowMap as unknown as { render: Draw }).render = (lights, scene, camera) => {
      begun(this.renderer);
      if (!shadowMap.enabled || (!shadowMap.autoUpdate && !shadowMap.needsUpdate)) return;
      // Another scene, such as the sky on its own, has nothing to do with these
      if (!lights.includes(this.sun)) return;
      this.draw(scene, camera);
      shadowMap.needsUpdate = false;
    };
    const state = this.renderer.state as unknown as State;
    const set = solid.setMaterial = state.setMaterial;
    // Of solid things only what faces away from the sun is in the maps, and that is dark anyway. Leaves, cloth and sheets
    // are in there with both sides: they are pushed back a little, by the slope they have, not to shade themselves.
    solid.pushed = (material, turned) => {
      set(material, turned);
      if (material.side === THREE.DoubleSide) state.setPolygonOffset(true, 1.6, 2);
    };
  }

  /** The sun has moved */
  aim() {
    this.turn.lookAt(this.direction, this.none, this.up);
    this.unturn.copy(this.turn).transpose();
    this.sunHeight = this.direction.y;
    // Seen from elsewhere, what is on the sheet is wrong altogether
    for (const s of this.squares) if (s) s.live = false;
    this.renew();
  }

  /** Everything is to be drawn again, and at once: the car was put somewhere else, or something is there no more */
  renew() { this.all = true; }

  /** @param width how much the air spreads the light of the sun, 1 on a clear day */
  haze(width: number) { PLAN[64] = SUN_WIDTH * width; }

  /**
   * What is to be drawn in this frame.
   * @param carMoved whether the car, or anything on it, is not where it was
   * @param moving bits are flying about near the car
   * @param falling something large is moving, that is not the car
   * @returns whether a lot is to be drawn, so that others better wait
   */
  update(car: THREE.Vector3, ahead: THREE.Vector3 | undefined, carMoved: boolean, moving: boolean, falling: boolean) {
    if (this.renderer.shadowMap !== this.hooked) {
      this.hook();
      this.aim();
    }
    const { squares, origin, v, all, sunHeight } = this;
    origin.copy(car).applyMatrix4(this.unturn);
    for (let c = FINE; c <= FAR; c++) {
      const s = squares[c];
      if (!s) continue;
      v.copy(car);
      if (ahead) v.addScaledVector(ahead, s.lead * s.reach);
      s.wish.copy(v.applyMatrix4(this.unturn));
    }
    const fine = squares[FINE], wide = squares[WIDE]!, far = squares[FAR];
    this.tick ^= 1;
    if (all) {
      // The distance has to wait for a frame, as there is only one place to draw a wide map
      this.building = WIDE;
      wide.begin(sunHeight);
      if (far) far.old = true;
    }
    // What an earlier call asked for and nobody has drawn yet is still to be drawn
    this.fineDue = !!fine && (this.fineDue || all || fine.stale || (moving && this.tick > 0) || (this.wasMoving && !moving));
    if (this.fineDue) {
      fine!.begin(sunHeight);
      this.close.aim(this.turn, fine!.next, 0, 0, fine!.reach, fine!.nextDeep);
    }
    this.wasMoving = moving;

    if (this.building < 0) {
      // What falls far away is only in the wide map: that one goes round and round until it lies still
      if (wide.stale || falling || this.wasFalling) this.building = WIDE;
      else if (far?.stale) this.building = FAR;
      if (this.building >= 0) squares[this.building]!.begin(sunHeight, 2);
      if (!falling) this.wasFalling = false;
    }
    if (falling) this.wasFalling = true;
    const next = this.building < 0 ? undefined : squares[this.building]!;
    // Not both in one frame, but nothing waits for ever either
    const wait = !all && this.fineDue && this.waited < 2 && wide.live;
    this.waited = wait ? this.waited + 1 : 0;
    this.big.light.shadow.needsUpdate = false;
    if (next && !wait) {
      const { split, tile, reach } = next;
      const half = reach / split;
      this.big.aim(this.turn, next.next, half * (2 * (tile % split) + 1 - split), half * (2 * Math.floor(tile / split) + 1 - split), half, next.nextDeep);
    }

    this.carDue = this.carDue || all || carMoved || moving || falling || !!this.company?.children.length;
    if (this.carDue) this.fitCar(car);
    this.all = false;
    return all;
  }

  /** Just as wide as the car, or as those that drive close to it, as long as its own shadow stays sharp */
  private fitCar(car: THREE.Vector3) {
    const own = this.squares[CAR]!;
    const { origin, v, company } = this;
    let left = origin.x, right = left, low = origin.y, high = low, wide = 0, seen = 0;
    // The nearest first: whoever does not fit on it any more goes without
    while (company) {
      let next: THREE.Object3D | undefined, least = COMPANY;
      for (const other of company.children) {
        const away = other.visible && !(other as THREE.Sprite).isSprite ? other.position.distanceTo(car) : Infinity;
        if (away > seen && away < least) {
          next = other;
          least = away;
        }
      }
      if (!next) break;
      seen = least;
      v.copy(next.position).applyMatrix4(this.unturn);
      const l = Math.min(left, v.x), r = Math.max(right, v.x), b = Math.min(low, v.y), t = Math.max(high, v.y);
      // In steps, or the dots would change their size all the time
      const most = Math.ceil(Math.max(r - l, t - b) / 4) * 2;
      if (most > COMPANY_REACH) break;
      left = l; right = r; low = b; high = t; wide = most;
    }
    own.reach = this.carReach(wide);
    own.wish.set((left + right) / 2, (low + high) / 2, origin.z);
    own.begin(this.sunHeight);
    this.own.aim(this.turn, own.next, 0, 0, own.reach, own.nextDeep);
  }

  /** Half the width of the map of the car, with the rim that is not used and `more` for others */
  private carReach(more = 0) { return (CAR_REACH + more) / (1 - (2 * RIM) / this.sizes.car); }

  private render(slice: Slice, scene: THREE.Scene, camera: THREE.Camera) {
    const state = this.renderer.state as unknown as State;
    this.renderer.shadowMap.needsUpdate = slice.light.shadow.needsUpdate = true;
    state.setMaterial = this.solid.pushed;
    this.still?.look(slice.camera, true);
    this.stock(slice.only, scene, camera);
    this.still?.back();
    state.setMaterial = this.solid.setMaterial;
  }

  private draw(scene: THREE.Scene, camera: THREE.Camera) {
    const { renderer, squares, back, bench } = this;
    const target = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    for (const s of this.sheets) s.ready(renderer);
    if (this.big.light.shadow.needsUpdate && this.building >= 0) {
      const s = squares[this.building]!;
      const part = s.size / s.split;
      this.big.onto(back, (s.tile % s.split) * part, Math.floor(s.tile / s.split) * part, part);
      this.render(this.big, scene, camera);
      if (++s.tile === s.split * s.split) {
        this.publish(this.building, back);
        this.building = -1;
      }
    }
    if (this.fineDue) {
      this.close.onto(bench, 0, 0, this.sizes.fine);
      this.render(this.close, scene, camera);
      this.publish(FINE, bench);
      this.fineDue = false;
    }
    if (this.carDue) {
      this.own.onto(bench, 0, 0, this.sizes.car);
      this.render(this.own, scene, camera);
      this.publish(CAR, bench);
      this.carDue = false;
    }
    this.tell();
    renderer.setRenderTarget(target, face, level);
  }

  /** From the sheet behind to the one in front, with its small copy */
  private publish(c: number, from: DepthSheet) {
    const { sheet, rough, copy, gather, widen } = this;
    const { x, y, small } = this.places[c];
    const s = this.squares[c]!;
    const wide = s.size / COARSE;
    this.run(copy, from, sheet, x, y, s.size, s.size, -x, -y, 0);
    this.run(gather, from, rough, 0, 0, 2 * wide, wide, 0, 0, wide);
    this.run(widen, rough, sheet, small.x, small.y, 2 * wide, wide, small.x, small.y, wide);
    s.finish();
  }

  private run(material: THREE.ShaderMaterial, from: DepthSheet, to: DepthSheet, x: number, y: number, w: number, h: number, dx: number, dy: number, wide: number) {
    const { renderer, tri } = this;
    const u = material.uniforms;
    u.uFrom.value = from.depth;
    u.uShift.value.set(dx, dy);
    u.uWide.value = wide;
    material.uniformsNeedUpdate = true;
    renderer.setRenderTarget(to.part(x, y, w, h));
    renderer.renderBufferDirect(this.own.camera, null!, tri.geometry, material, tri, null!);
  }

  /** Tell the shaders where everything is now. Together with the maps, never before: water mirrors the world with last frame's. */
  private tell() {
    const { origin, sheet: { target: { width, height } }, places, sun } = this;
    const e = sun.shadow.matrix.copy(this.unturn).elements;
    e[12] = -origin.x; e[13] = -origin.y; e[14] = -origin.z;
    for (let c = 0; c < 4; c++) {
      const s = this.squares[c], o = c * 16;
      PLAN[o + 10] = -1;
      if (!s?.live) continue;
      const { at, size, reach, deep, texel } = s;
      const { x, y, small } = places[c];
      const dx = at.x - origin.x, dy = at.y - origin.y;
      const perMetre = size / (2 * reach);
      PLAN[o] = perMetre / width;
      PLAN[o + 1] = perMetre / height;
      PLAN[o + 2] = (x + size / 2 - dx * perMetre) / width;
      PLAN[o + 3] = (y + size / 2 - dy * perMetre) / height;
      const small1 = perMetre / COARSE, half = size / COARSE / 2;
      PLAN[o + 4] = small1 / width;
      PLAN[o + 5] = small1 / height;
      PLAN[o + 6] = (small.x + half - dx * small1) / width;
      PLAN[o + 7] = (small.y + half - dy * small1) / height;
      // The square glides along with the car, over a map that stays where it is: nothing jumps when that is drawn again
      const most = reach - RIM * texel;
      const sure = c === CAR ? most : Math.min(most, s.sure);
      const slip = most - sure;
      PLAN[o + 8] = dx + (c === CAR ? 0 : THREE.MathUtils.clamp(s.wish.x - at.x, -slip, slip));
      PLAN[o + 9] = dy + (c === CAR ? 0 : THREE.MathUtils.clamp(s.wish.y - at.y, -slip, slip));
      PLAN[o + 10] = sure;
      PLAN[o + 11] = 1 / (s.blend * sure);
      PLAN[o + 12] = 0.5 + (at.z - origin.z) / (2 * deep);
      PLAN[o + 13] = 1 / (2 * deep);
      PLAN[o + 14] = texel;
      PLAN[o + 15] = size / COARSE / width;
    }
    PLAN[65] = sun.shadow.intensity;
  }

  dispose() {
    for (const s of this.sheets) s.dispose(this.renderer);
    for (const m of [this.copy, this.gather, this.widen]) m.dispose();
    this.tri.geometry.dispose();
  }
}

interface State {
  setMaterial(material: THREE.Material, turned: boolean): void;
  setPolygonOffset(on: boolean, factor?: number, units?: number): void;
}
type Draw = (lights: THREE.Light[], scene: THREE.Scene, camera: THREE.Camera) => void;
