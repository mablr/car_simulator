import * as THREE from 'three';
import type { Damage, GlassHit } from '../physics/damage';
import { Tempered } from '../physics/tempered';
import type { Flake } from './debris';
import { chosenQuality, COST } from './quality';
import { chainOnBeforeCompile } from './shaders';

/** Dents in the windscreen that can be told apart */
const DENTS = 7;
/** The screens slope: their depth as seen from above, stretched to about their true length */
const SLOPE = 1.25;
const clamp = THREE.MathUtils.clamp;

function dice(seed: number) {
  let s = (seed * 7919 + 13) % 2147483647;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const COMMON = /* glsl */ `
varying vec2 vPane;
varying float vRim;
varying float vEdge;
uniform sampler2D uGlass;
uniform vec4 uBox;
uniform vec2 uHit;
uniform float uBroken;
float paneHash( vec2 p ) { p = fract( p * vec2( 0.1031, 0.1030 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
vec2 paneHash2( vec2 p ) { return vec2( paneHash( p ), paneHash( p + 57.3 ) ); }
`;

/**
 * Result: `glassHole` 1 where nothing is left, `glassWhite` how much a crack scatters light, `glassTilt` how this
 * splinter leans.
 */
const LOOK = {
  // The cracks have been drawn beforehand: lean in red and green, cracks in blue, tears in alpha
  laminated: /* glsl */ `
	vec4 drawnGlass = texture2D( uGlass, ( vPane - uBox.xy ) / uBox.zw );
	glassHole = 1.0 - smoothstep( 0.35, 0.6, drawnGlass.a );
	glassWhite = min( 1.0, drawnGlass.b * 1.35 );
	glassTilt = ( drawnGlass.rg - 0.502 ) * 2.0;
`,
  // Dice of about a centimetre, everywhere at once. Which are still there comes from \`Tempered\`.
  tempered: /* glsl */ `
	vec2 fromHit = vPane - uHit;
	float hitFar = length( fromHit ) + 1e-4;
	// Near the hit they are drawn out along its rays
	vec2 q = vPane / 0.0105;
	vec2 cellAt = floor( q ), cellIn = q - cellAt, bestCell = cellAt;
	float d1 = 9.0, d2 = 9.0;
	for ( int j = - 1; j <= 1; j ++ ) for ( int i = - 1; i <= 1; i ++ ) {
		vec2 c = vec2( float( i ), float( j ) );
		vec2 o = c + 0.12 + 0.76 * paneHash2( cellAt + c ) - cellIn;
		float d = dot( o, o );
		if ( d < d1 ) { d2 = d1; d1 = d; bestCell = cellAt + c; } else if ( d < d2 ) d2 = d;
	}
	vec2 seedAt = ( bestCell + 0.5 ) * 0.0105 + ( paneHash2( floor( bestCell / 1.7 ) ) - 0.5 ) * 0.03;
	vec2 cellUv = clamp( ( seedAt - uBox.xy ) / uBox.zw, 0.0, 1.0 );
	glassHole = step( 0.75, texture2D( uGlass, cellUv ).r );
	float dotPx = length( fwidth( q ) );
	float seam = 1.0 - smoothstep( 0.03, 0.2 + dotPx * 0.7, sqrt( d2 ) - sqrt( d1 ) );
	float rays = 0.5 + 0.5 * sin( atan( fromHit.y, fromHit.x ) * 23.0 + 3.0 * sin( hitFar * 9.0 ) );
	float far = smoothstep( 0.35, 1.3, dotPx );
	glassWhite = mix( 0.16 + 0.75 * seam, 0.5, far ) + 0.16 * ( rays - 0.5 ) + 0.3 * exp( - hitFar * 14.0 );
	glassWhite *= 0.8 + 0.4 * paneHash( floor( bestCell / 3.0 ) );
	glassTilt = ( paneHash2( bestCell + 9.0 ) - 0.5 ) * mix( 1.5, 0.5, far );
`,
};

/** A hit on the windscreen, in its own plane */
interface Star { u: number; v: number; force: number; frame: boolean; seed: number }

/** Draws every crack of a windscreen. Radial ones come first and run far; the rings between them follow, and close up towards the hit. */
export class CrackSheet {
  readonly texture: THREE.CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;
  /** Pixels per metre */
  private readonly k: number;
  private readonly plain: () => void;

  constructor(private readonly box: readonly [number, number, number, number], width: number) {
    const canvas = document.createElement('canvas');
    this.k = width / box[2];
    canvas.width = width;
    canvas.height = Math.max(8, Math.round(box[3] * this.k));
    this.ctx = canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.anisotropy = 4;
    this.plain = () => {
      this.ctx.globalCompositeOperation = 'source-over';
      this.ctx.fillStyle = 'rgb(128,128,0)';
      this.ctx.fillRect(0, 0, canvas.width, canvas.height);
    };
    this.plain();
  }

  draw(stars: Star[]) {
    this.plain();
    const webs = stars.map((s) => (s.frame ? undefined : this.web(s)));
    for (const [i, s] of stars.entries()) if (!s.frame) this.facets(webs[i]!, dice(s.seed + 5));
    this.ctx.globalCompositeOperation = 'lighter';
    for (const [i, s] of stars.entries()) {
      if (s.frame) this.edge(s);
      else this.cracks(webs[i]!, s);
    }
    this.ctx.globalCompositeOperation = 'destination-out';
    for (const s of stars) this.tear(s);
    this.ctx.globalCompositeOperation = 'source-over';
    this.texture.needsUpdate = true;
  }

  private to(u: number, v: number): [number, number] {
    return [(u - this.box[0]) * this.k, this.ctx.canvas.height - (v - this.box[1]) * this.k];
  }

  private stroke(points: [number, number][], wide: number, bright: number) {
    const { ctx } = this;
    ctx.lineWidth = Math.max(0.6, wide * this.k);
    ctx.strokeStyle = `rgb(0,0,${Math.round(255 * clamp(bright, 0, 1))})`;
    ctx.beginPath();
    points.forEach(([u, v], i) => (i ? ctx.lineTo(...this.to(u, v)) : ctx.moveTo(...this.to(u, v))));
    ctx.stroke();
  }

  /** Points along each ray, on common rings: `web[ray][ring]`; a ray that has stopped has no more points */
  private web(s: Star) {
    const random = dice(s.seed);
    const hard = clamp((s.force - 1) / 9, 0, 1);
    const rays = Math.round(13 + 15 * hard);
    const reach = 0.16 + 0.85 * hard ** 0.7;
    const radii = [0.008];
    while (radii[radii.length - 1] < 1.5) radii.push(radii[radii.length - 1] * 1.2 + 0.012);
    return Array.from({ length: rays }, (_, r) => {
      let angle = ((r + 0.7 * random()) / rays) * Math.PI * 2;
      const end = reach * (random() < 0.3 ? 1.3 + random() : 0.35 + 0.8 * random());
      const points: [number, number][] = [];
      for (const radius of radii) {
        if (radius > end && points.length > 2) break;
        const wobble = radius * (0.97 + 0.06 * random());
        points.push([s.u + Math.cos(angle) * wobble, s.v + Math.sin(angle) * wobble]);
        angle += (random() - 0.5) * 0.09;
      }
      return points;
    });
  }

  /** Every splinter leans its own way and so catches another part of the sky */
  private facets(web: [number, number][][], random: () => number) {
    const { ctx } = this;
    web.forEach((ray, r) => {
      const next = web[(r + 1) % web.length];
      const last = Math.min(ray.length, next.length);
      for (let k = 1; k < last; k++) {
        const lean = 70 * Math.exp(-k / 9);
        const c = () => Math.round(128 + (random() - 0.5) * 2 * lean);
        ctx.fillStyle = `rgb(${c()},${c()},${Math.round(20 * Math.exp(-k / 6))})`;
        ctx.beginPath();
        ctx.moveTo(...this.to(...ray[k - 1]));
        for (const p of [ray[k], next[k], next[k - 1]]) ctx.lineTo(...this.to(...p));
        ctx.fill();
      }
    });
  }

  private cracks(web: [number, number][][], s: Star) {
    const random = dice(s.seed + 11);
    const hard = clamp((s.force - 1) / 9, 0, 1);
    web.forEach((ray, r) => {
      const next = web[(r + 1) % web.length];
      const half = Math.ceil(ray.length / 2);
      this.stroke(ray.slice(0, half), 0.0021, 0.8);
      this.stroke(ray.slice(half - 1), 0.0014, 0.55);
      // Some split on their way
      if (ray.length > 9 && random() < 0.45) {
        const from = 5 + Math.floor(random() * (ray.length - 7));
        const [p, q] = [ray[from], ray[from - 1]];
        let angle = Math.atan2(p[1] - q[1], p[0] - q[0]) + (random() < 0.5 ? -1 : 1) * (0.25 + 0.3 * random());
        const twig: [number, number][] = [p];
        for (let n = 2 + random() * 5; n > 0; n--) {
          const [a, b] = twig[twig.length - 1];
          twig.push([a + Math.cos(angle) * 0.04, b + Math.sin(angle) * 0.04]);
          angle += (random() - 0.5) * 0.25;
        }
        this.stroke(twig, 0.0012, 0.45);
      }
      for (let k = 1; k < Math.min(ray.length, next.length); k++) {
        // Close together at the hit, further out only here and there
        if (random() > (0.55 + 0.5 * hard) * Math.exp(-k / (5 + 8 * hard)) + 0.05) continue;
        const [a, b] = [ray[k], next[Math.min(next.length - 1, k + (random() < 0.2 ? 1 : 0))]];
        const pull = 0.94 + 0.04 * random();
        const middle: [number, number] = [s.u + ((a[0] + b[0]) / 2 - s.u) * pull, s.v + ((a[1] + b[1]) / 2 - s.v) * pull];
        this.stroke([a, middle, b], 0.0016, 0.65 * Math.exp(-k / 20));
      }
    });
    // The glass in the middle is ground to powder
    const powder = 0.008 + 0.034 * hard;
    for (let n = 60 + 220 * hard; n > 0; n--) {
      const [far, a, turn] = [powder * random() ** 0.7, random() * 6.283, random() * 6.283];
      const [u, v] = [s.u + Math.cos(a) * far, s.v + Math.sin(a) * far];
      const l = 0.003 + 0.004 * random();
      this.stroke([[u, v], [u + Math.cos(turn) * l, v + Math.sin(turn) * l]], 0.0015, 0.5);
    }
  }

  /** The frame has given way: long cracks wander in from its edge, more or less side by side */
  private edge(s: Star) {
    const random = dice(s.seed);
    const hard = clamp((s.force - 1) / 9, 0, 1);
    const [u0, v0, wide, tall] = this.box;
    const inward = Math.atan2(v0 + tall / 2 - s.v, u0 + wide / 2 - s.u);
    const run = (u: number, v: number, angle: number, long: number, level: number) => {
      const line: [number, number][] = [[u, v]];
      const bend = (random() - 0.5) * 0.12;
      for (let l = 0; l < long; l += 0.03) {
        angle += bend + (random() - 0.5) * 0.22;
        u += Math.cos(angle) * 0.03;
        v += Math.sin(angle) * 0.03;
        line.push([u, v]);
        if (level < 2 && random() < 0.05 + 0.07 * hard) run(u, v, angle + (random() < 0.5 ? -1 : 1) * (0.35 + 0.5 * random()), (long - l) * 0.7, level + 1);
      }
      this.stroke(line, 0.0021 - 0.0004 * level, 0.75 - 0.12 * level);
    };
    const n = Math.round(2 + 6 * hard);
    for (let i = 0; i < n; i++) run(s.u + (random() - 0.5) * 0.12, s.v + (random() - 0.5) * 0.08, inward + (random() - 0.5) * 1.9, 0.2 + (0.35 + 1.1 * hard) * random(), 0);
  }

  /** Only the hardest blows tear the film */
  private tear(s: Star) {
    if (s.frame || s.force < 9) return;
    const { ctx } = this;
    const random = dice(s.seed + 3);
    const size = Math.min(0.13, 0.012 * (s.force - 8));
    let angle = random() * 3;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    for (let i = 0; i < 11; i++, angle += 0.571) {
      const r = size * (i % 2 ? 0.25 + 0.3 * random() : 0.7 + 0.5 * random());
      const p = this.to(s.u + Math.cos(angle) * r, s.v + Math.sin(angle) * r);
      if (i) ctx.lineTo(...p);
      else ctx.moveTo(...p);
    }
    ctx.fill();
  }
}

/** One window of the car as it is drawn */
interface Pane {
  outside: THREE.MeshPhysicalMaterial;
  inside: THREE.MeshBasicMaterial;
  uniforms: {
    uGlass: { value: THREE.Texture | null };
    uBox: { value: THREE.Vector4 };
    uHit: { value: THREE.Vector2 };
    uBroken: { value: number };
    uDents: { value: THREE.Vector4[] };
  };
  mesh?: THREE.Mesh;
  tempered?: Tempered;
  mask?: THREE.DataTexture;
  sheet?: CrackSheet;
  /** Where the dice sit that it falls apart into */
  tiles?: Tiles;
  /** Which hits have been drawn */
  drawn: number;
}

/** Dice laid over a pane in rows, each between three corners of its mesh */
interface Tiles {
  size: number;
  count: number;
  corners: Uint16Array;
  weights: Float32Array;
  cell: Uint16Array;
  /** How far each is from the lower edge, m */
  above: Float32Array;
}

/** What takes the glass that comes off. All in car axes from the road. */
export interface Shed {
  crumb(at: THREE.Vector3, v: THREE.Vector3): void;
  /** Called before its dice are handed over */
  flake(f: Flake): void;
  die(f: Flake, off: THREE.Vector3, size: number, sill: number): void;
}

/** What there is to hear since the last frame, 0 to 1: a pane bursting, a windscreen cracking, dice coming down */
export interface GlassNoise { burst: number; crack: number; pour: number }

/**
 * The windows of the car. The windscreen is two sheets of glass on a film: it cracks around each blow, whitens and
 * caves in, yet stays. The others are tempered: they crack all over at once, hang on for a moment and drop out.
 */
export class Glazing {
  /** Windscreen, rear window, left and right side windows, as in `Damage.glass` */
  readonly panes: Pane[];
  private readonly at = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly heard: GlassNoise = { burst: 0, crack: 0, pour: 0 };
  private seated = false;

  /** @param framed whether the panes are glued in, with black enamel round the edge */
  constructor(materials: THREE.MeshPhysicalMaterial[], private readonly framed = true) {
    this.panes = materials.map((outside, i) => {
      outside.transparent = true;
      outside.depthWrite = false;
      outside.side = THREE.DoubleSide;
      outside.forceSinglePass = true;
      outside.blending = THREE.CustomBlending;
      outside.blendSrc = THREE.OneFactor;
      outside.blendDst = THREE.OneMinusSrcAlphaFactor;
      const uniforms = {
        uGlass: { value: null }, uBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uHit: { value: new THREE.Vector2() }, uBroken: { value: 0 },
        uDents: { value: Array.from({ length: DENTS }, () => new THREE.Vector4(0, 0, 1, 0)) },
      };
      const inside = new THREE.MeshBasicMaterial({ color: 0xdfe8ea, transparent: true, depthWrite: false, side: THREE.DoubleSide });
      patch(outside, i, uniforms, false);
      patch(inside, i, uniforms, true);
      return { outside, inside, uniforms, drawn: 0 };
    });
  }

  /** Hand over the finished mesh of a window before anything has bent it. @returns whether it was one */
  fit(mesh: THREE.Mesh) {
    const i = this.panes.findIndex((p) => p.outside === mesh.material);
    if (i < 0) return false;
    const pane = this.panes[i];
    const { position, uv } = mesh.geometry.attributes;
    const flat = new Float32Array(position.count * 2);
    const ring: number[] = [];
    for (let k = 0; k < position.count; k++) {
      flat[k * 2] = i < 2 ? position.getX(k) : position.getZ(k);
      flat[k * 2 + 1] = i < 2 ? position.getZ(k) * SLOPE : position.getY(k);
      if (uv.getX(k) > 0.999) ring.push(flat[k * 2], flat[k * 2 + 1]);
    }
    mesh.geometry.setAttribute('aPane', new THREE.BufferAttribute(flat, 2));
    // How far in from the edge each point is, m. On the screens the plan is stretched by their slope already.
    const rim = new Float32Array(position.count).fill(1);
    if (this.framed) for (let k = 0; k < position.count; k++) for (let e = 0; e < ring.length; e += 2) {
      const f = (e + 2) % ring.length;
      const [ax, ay, bx, by] = [ring[e], ring[e + 1], ring[f] - ring[e], ring[f + 1] - ring[e + 1]];
      const [px, py] = [flat[k * 2] - ax, flat[k * 2 + 1] - ay];
      const t = Math.min(1, Math.max(0, (px * bx + py * by) / (bx * bx + by * by || 1)));
      rim[k] = Math.min(rim[k], Math.hypot(px - bx * t, py - by * t));
    }
    mesh.geometry.setAttribute('aRim', new THREE.BufferAttribute(rim, 1));
    pane.mesh = mesh;
    mesh.renderOrder = 1;
    const glass = new Tempered(ring, i === 1 ? 2.6 : 2.1);
    pane.uniforms.uBox.value.set(...(glass.box as [number, number, number, number]));
    if (i) pane.tempered = glass;
    return true;
  }

  /** From the driver's seat the broken panes are looked through, not at */
  sit(inside: boolean) {
    this.seated = inside;
    for (const p of this.panes) if (p.mesh) {
      p.mesh.material = inside ? p.inside : p.outside;
      p.mesh.visible = !inside || p.uniforms.uBroken.value > 0;
      p.mesh.renderOrder = inside ? 2 : 1;
    }
  }

  /** @param shake how hard the car is being shaken, g. @param share how many dice one pane may fall into. @returns the same object every time */
  update(damage: Damage, dt: number, shake: number, share: number, shed: Shed) {
    const { hits } = damage;
    const { heard } = this;
    heard.burst = heard.crack = heard.pour = 0;
    for (let i = 0; i < this.panes.length; i++) {
      const p = this.panes[i];
      if (!p.mesh) continue;
      if (!damage.glass[i]) { if (p.uniforms.uBroken.value) this.mend(p); continue; }
      let news = 0;
      for (let k = 0; k < hits.length; k++) if (hits[k].pane === i) news += hits[k].version;
      const fresh = news !== p.drawn;
      p.drawn = news;
      if (!p.uniforms.uBroken.value) {
        p.uniforms.uBroken.value = 1;
        p.mesh.visible = true;
      }
      if (p.tempered) {
        const t = p.tempered;
        if (!t.broken) {
          const hit = hits.find((h) => h.pane === i);
          const [u, v] = this.place(p, i, hit);
          p.uniforms.uHit.value.set(u, v);
          t.shatter(u, v, hit?.force ?? 1);
          heard.burst = Math.max(heard.burst, Math.min(1, 0.55 + 0.05 * (hit?.force ?? 1)));
        } else t.step(dt, shake);
        if (t.fallenCount) {
          heard.pour += t.fallenCount / t.cells.length;
          this.drop(p, i, share, shed);
        }
        if (!p.mask || t.fallenCount) this.showHoles(p);
      } else if (fresh) {
        heard.crack = Math.max(heard.crack, Math.min(1, 0.35 + 0.07 * hits.reduce((f, h) => (h.pane ? f : h.force), 0)));
        this.crack(p, hits, share, shed);
      }
    }
    return heard;
  }

  dispose() {
    for (const p of this.panes) {
      p.mask?.dispose();
      p.sheet?.texture.dispose();
      p.inside.dispose();
    }
  }

  private mend(p: Pane) {
    p.uniforms.uBroken.value = 0;
    p.drawn = 0;
    for (const d of p.uniforms.uDents.value) d.w = 0;
    p.tempered?.reset();
    if (p.mask) this.showHoles(p);
    if (p.mesh && this.seated) p.mesh.visible = false;
  }

  /** The spot on the pane a blow has reached */
  private place(p: Pane, i: number, hit?: GlassHit): [number, number] {
    const b = p.uniforms.uBox.value;
    if (!hit) return [b.x + b.z / 2, b.y + b.w / 2];
    let [u, v] = i < 2 ? [hit.at.x, hit.at.z * SLOPE] : [hit.at.z, hit.at.y];
    // From the front, a blow lands low on the screen; only the glass itself can be struck inside the frame
    const inset = hit.frame ? 0.02 : 0.16;
    u = clamp(u, b.x + b.z * inset, b.x + b.z * (1 - inset));
    v = clamp(v, b.y + b.w * inset, b.y + b.w * (1 - inset));
    return [u, v];
  }

  private crack(p: Pane, hits: GlassHit[], share: number, shed: Shed) {
    const own = hits.filter((h) => !h.pane);
    const stars = own.map((h, k): Star => {
      const [u, v] = this.place(p, 0, h);
      return { u, v, force: h.force, frame: h.frame, seed: 1 + k * 31 + Math.round(Math.abs(h.at.x) * 97 + Math.abs(h.at.z) * 53) };
    });
    stars.forEach((s, k) => {
      const hard = clamp((s.force - 1) / 9, 0, 1);
      if (k < DENTS) p.uniforms.uDents.value[k].set(s.u, s.v, s.frame ? 0.42 : 0.15 + 0.15 * hard, (s.frame ? 0.05 : 0.085) * hard);
    });
    if (typeof document !== 'undefined') {
      p.sheet ??= new CrackSheet(p.uniforms.uBox.value.toArray() as [number, number, number, number], COST[chosenQuality()].cracks);
      p.sheet.draw(stars);
      p.uniforms.uGlass.value = p.sheet.texture;
    }
    // The film keeps nearly everything; a little comes off where it was struck
    const last = stars[stars.length - 1];
    if (!last) return;
    const from = this.corner(p, last.u, last.v);
    for (let n = Math.min(40, share * 0.006 * last.force); n > 0; n--) {
      this.at.fromBufferAttribute(p.mesh!.geometry.attributes.position, from).add(this.v.set(Math.random() - 0.5, 0, Math.random() - 0.5).multiplyScalar(0.12));
      shed.crumb(this.at, this.v.set((Math.random() - 0.5) * 1.6, 0.5 + Math.random(), 0.4 + Math.random()));
    }
  }

  private corner(p: Pane, u: number, v: number) {
    const flat = p.mesh!.geometry.attributes.aPane.array;
    let [best, at] = [Infinity, 0];
    for (let k = 0; k < flat.length; k += 2) {
      const d = (flat[k] - u) ** 2 + (flat[k + 1] - v) ** 2;
      if (d < best) [best, at] = [d, k / 2];
    }
    return at;
  }

  /** Lay dice over the pane, and note where on the mesh each one is */
  private tile(p: Pane, share: number): Tiles {
    const t = p.tempered!;
    const [u0, v0, wide, tall] = t.box;
    const glass = t.cells.reduce((n, c) => n + (c ? 1 : 0), 0) / t.cells.length;
    const size = Math.max(0.011, Math.sqrt((wide * tall * glass) / share));
    const [cols, rows] = [Math.ceil(wide / size), Math.ceil(tall / size)];
    const { aPane } = p.mesh!.geometry.attributes;
    const index = p.mesh!.geometry.index!;
    const seen = new Uint8Array(cols * rows);
    const [corners, weights, cell, above]: number[][] = [[], [], [], []];
    const lowest = new Float32Array(t.cols).fill(Infinity);
    t.cells.forEach((c, i) => { if (c) lowest[i % t.cols] = Math.min(lowest[i % t.cols], t.v(i)); });
    for (let k = 0; k < index.count; k += 3) {
      const [a, b, c] = [index.getX(k), index.getX(k + 1), index.getX(k + 2)];
      const [au, av, bu, bv, cu, cv] = [aPane.getX(a), aPane.getY(a), aPane.getX(b), aPane.getY(b), aPane.getX(c), aPane.getY(c)];
      const area = (bu - au) * (cv - av) - (cu - au) * (bv - av);
      if (Math.abs(area) < 1e-10) continue;
      const from = (lo: number, start: number) => Math.max(0, Math.floor((lo - start) / size - 0.5));
      for (let y = from(Math.min(av, bv, cv), v0); y < rows && v0 + (y + 0.5) * size <= Math.max(av, bv, cv); y++) {
        for (let x = from(Math.min(au, bu, cu), u0); x < cols && u0 + (x + 0.5) * size <= Math.max(au, bu, cu); x++) {
          if (seen[y * cols + x]) continue;
          const [u, v] = [u0 + (x + 0.5) * size, v0 + (y + 0.5) * size];
          const wb = ((u - au) * (cv - av) - (cu - au) * (v - av)) / area;
          const wc = ((bu - au) * (v - av) - (u - au) * (bv - av)) / area;
          if (wb < -1e-4 || wc < -1e-4 || wb + wc > 1.0001) continue;
          const col = Math.min(t.cols - 1, Math.floor(((u - u0) / wide) * t.cols));
          const own = Math.min(t.rows - 1, Math.floor(((v - v0) / tall) * t.rows)) * t.cols + col;
          if (!t.cells[own]) continue;
          seen[y * cols + x] = 1;
          corners.push(a, b, c);
          weights.push(1 - wb - wc, wb, wc);
          cell.push(own);
          above.push(Math.max(0, v - lowest[col] + 0.014));
        }
      }
    }
    return { size, count: cell.length, corners: Uint16Array.from(corners), weights: Float32Array.from(weights), cell: Uint16Array.from(cell), above: Float32Array.from(above) };
  }

  /** What has just let go leaves in flakes, in the very place it held in the pane */
  private drop(p: Pane, pane: number, share: number, shed: Shed) {
    const t = p.tempered!;
    const tiles = (p.tiles ??= this.tile(p, share));
    const { position, normal } = p.mesh!.geometry.attributes;
    const loose = new Set<number>();
    for (let k = 0; k < t.fallenCount; k++) loose.add(t.fallen[k]);
    const groups = new Map<number, { dice: number[]; at: THREE.Vector3[]; out: THREE.Vector3 }>();
    for (let k = 0; k < tiles.count; k++) {
      if (!loose.has(tiles.cell[k])) continue;
      const id = t.flake[tiles.cell[k]];
      let g = groups.get(id);
      if (!g) groups.set(id, (g = { dice: [], at: [], out: new THREE.Vector3() }));
      const at = new THREE.Vector3();
      for (let c = 0; c < 3; c++) {
        at.addScaledVector(this.v.fromBufferAttribute(position, tiles.corners[k * 3 + c]), tiles.weights[k * 3 + c]);
        g.out.addScaledVector(this.v.fromBufferAttribute(normal, tiles.corners[k * 3 + c]), tiles.weights[k * 3 + c]);
      }
      g.dice.push(k);
      g.at.push(at);
    }
    const hard = Math.min(1, t.fallenCount / t.cells.length);
    const about = (n: number) => (Math.random() - 0.5) * 2 * n;
    for (const { dice, at, out } of groups.values()) {
      out.normalize();
      const middle = at.reduce((s, a) => s.add(a), new THREE.Vector3()).divideScalar(at.length);
      // Straight down along the pane, and across it
      const down = new THREE.Vector3(0, -1, 0).addScaledVector(out, out.y).normalize();
      const across = new THREE.Vector3().crossVectors(out, down);
      // The sloping rear window mostly falls in
      const inside = Math.random() < (pane === 1 ? 0.7 : 0.5);
      const f: Flake = {
        p: middle, q: new THREE.Quaternion(), inside, down,
        // Clear of the door below, which bulges
        v: inside ? new THREE.Vector3() : out.clone().multiplyScalar(0.8 + 0.6 * Math.random() + 1.8 * hard).add(this.v.set(about(0.25), 0, about(0.25))),
        spin: new THREE.Vector3(about(2.5), about(1), about(2.5)).multiplyScalar(inside ? 0 : 1 + 2 * hard),
        lie: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, out, new THREE.Vector3().crossVectors(across, out))),
        stretch: Math.min(1.6, pane === 1 ? 1 / (SLOPE * Math.max(0.4, Math.abs(down.z))) : 1 / Math.max(0.5, Math.abs(down.y))),
        life: inside ? 3 : 0.12 + 0.5 * Math.random() * (1 - 0.6 * hard),
        reach: 0,
      };
      for (const a of at) f.reach = Math.max(f.reach, a.distanceTo(middle));
      f.reach *= 0.6;
      for (const a of at) a.sub(middle).addScaledVector(across, about(tiles.size * 0.22)).addScaledVector(down, about(tiles.size * 0.22));
      middle.addScaledVector(out, 0.012);
      shed.flake(f);
      dice.forEach((k, n) => shed.die(f, at[n], tiles.size, tiles.above[k]));
    }
  }

  private showHoles(p: Pane) {
    const t = p.tempered!;
    if (!p.mask) {
      p.mask = new THREE.DataTexture(new Uint8Array(t.cols * t.rows), t.cols, t.rows, THREE.RedFormat);
      p.mask.unpackAlignment = 1;
      p.uniforms.uGlass.value = p.mask;
    }
    const data = p.mask.image.data as Uint8Array;
    for (let k = 0; k < data.length; k++) data[k] = t.cells[k] === 2 ? 255 : 0;
    p.mask.needsUpdate = true;
  }
}

function patch(mat: THREE.Material, i: number, uniforms: Pane['uniforms'], inside: boolean) {
  const kind = i ? 'tempered' : 'laminated';
  mat.defines = { ...mat.defines, USE_UV: '' };
  chainOnBeforeCompile(mat as THREE.MeshPhysicalMaterial, `${kind}${inside ? '-inside' : ''}`, (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = /* glsl */ `
attribute vec2 aPane;
attribute float aRim;
varying float vEdge;
varying vec2 vPane;
varying float vRim;
uniform float uBroken;
uniform vec4 uDents[ ${DENTS} ];
${shader.vertexShader}`
      .replace('#include <begin_vertex>', /* glsl */ `
#include <begin_vertex>
vPane = aPane;
vEdge = aRim;
vRim = uv.x;
${i ? '' : `
if ( uBroken > 0.5 ) {
	float sag = 0.0;
	for ( int k = 0; k < ${DENTS}; k ++ ) {
		vec2 away = ( aPane - uDents[ k ].xy ) / uDents[ k ].z;
		sag += uDents[ k ].w * exp( - dot( away, away ) );
	}
	// Glued in all round
	transformed -= normal * min( sag, 0.13 ) * ( 1.0 - pow( uv.x, 5.0 ) );
}`}`)
      // Seen from outside, the glass lies on the body: neither a dent nor the folds of crushed metal may cover it
      .replace('#include <project_vertex>', inside ? '#include <project_vertex>' : /* glsl */ `
#include <project_vertex>
if ( uBroken > 0.5 ) {
	vec4 flush = modelViewMatrix * vec4( position, 1.0 );
	flush.xyz *= 1.0 - min( 0.5, ( 0.05 + 5.5 * distance( transformed, position ) ) / length( flush.xyz ) );
	flush = projectionMatrix * flush;
	gl_Position.z = flush.z / flush.w * gl_Position.w;
}`);
    if (!inside && !i) {
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', /* glsl */ `
#include <beginnormal_vertex>
if ( uBroken > 0.5 ) for ( int k = 0; k < ${DENTS}; k ++ ) {
	vec2 away = ( aPane - uDents[ k ].xy ) / uDents[ k ].z;
	vec2 fall = - 2.0 * away / uDents[ k ].z * uDents[ k ].w * exp( - dot( away, away ) );
	objectNormal += vec3( fall.x, 0.0, fall.y * ${SLOPE} );
}`);
    }
    const look = /* glsl */ `
float glassHole = 0.0, glassWhite = 0.0;
vec2 glassTilt = vec2( 0.0 );
if ( uBroken > 0.5 ) {
${LOOK[kind]}
	glassWhite = clamp( glassWhite, 0.0, 1.0 ) * ( 1.0 - glassHole );
	glassTilt *= 1.0 - glassHole;
}`;
    shader.fragmentShader = COMMON + shader.fragmentShader;
    if (inside) {
      // Looked through against the light: cracks are bright, the glass between them only a little milky
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', /* glsl */ `
#include <map_fragment>
${look}
diffuseColor.rgb *= 0.82 + 0.35 * ( glassTilt.x + glassTilt.y );
diffuseColor.a *= ( ${i ? '0.3 + 0.6 * glassWhite' : '0.95 * glassWhite + 0.4 * length( glassTilt )'} ) * ( 1.0 - glassHole );`);
      return;
    }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <roughnessmap_fragment>', /* glsl */ `
#include <roughnessmap_fragment>
${look}
// The longer the way through the tinted glass, the darker
float glassDark = 1.0 - pow( 1.0 - opacity, 1.0 / sqrt( 1.0 - 0.433 * ( 1.0 - pow2( dot( normalize( vNormal ), normalize( vViewPosition ) ) ) ) ) );
{
	// Black enamel hides the glue all round, and ends in dots that get smaller
	const float band = ${i ? '0.016' : '0.03'}, faded = 0.02;
	float cover = clamp( 1.0 - ( vEdge - band ) / faded, 0.0, 1.0 );
	vec2 dots = vPane / 0.0044;
	float blur = fwidth( dots.x ) + fwidth( dots.y );
	float frit = mix( smoothstep( - 0.12, 0.12, cover * 0.98 - 0.12 - length( fract( dots ) - 0.5 ) ), cover, smoothstep( 0.4, 1.2, blur ) );
	frit = vEdge < band ? 1.0 : frit;
	glassDark = mix( glassDark, 1.0, frit );
	// The cut edge shows the green of the iron in it
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.012, 0.055, 0.04 ), 1.0 - smoothstep( 0.0015, 0.0035, vEdge ) );
	roughnessFactor = mix( roughnessFactor, 0.12, frit );
}
if ( uBroken > 0.5 ) {
	diffuseColor.rgb = mix( mix( diffuseColor.rgb, ${i ? 'vec3( 0.5, 0.6, 0.58 )' : 'vec3( 0.8, 0.85, 0.86 )'}, glassWhite ), vec3( 0.003, 0.0033, 0.0036 ), glassHole );
	roughnessFactor = mix( mix( roughnessFactor, 0.6, glassWhite ), 1.0, glassHole );
}`)
      .replace('#include <clearcoat_normal_fragment_maps>', /* glsl */ `
#include <clearcoat_normal_fragment_maps>
if ( uBroken > 0.5 ) {
	normal = normalize( normal + vec3( glassTilt * 0.35, 0.0 ) );
	#ifdef USE_CLEARCOAT
	clearcoatNormal = normal;
	#endif
}`)
      // What the glass mirrors is added to what is behind it. Broken pieces and bright reflections hide more of that.
      .replace('#include <opaque_fragment>', /* glsl */ `
diffuseColor.a = ( 1.0 - glassHole ) * clamp( glassDark + ${i ? '0.75' : '0.9'} * glassWhite + 0.8 * dot( outgoingLight, vec3( 0.25, 0.65, 0.1 ) ), 0.0, 1.0 );
outgoingLight *= 1.0 - glassHole;
#include <opaque_fragment>`)
      .replace('#include <lights_physical_fragment>', /* glsl */ `
#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
	material.clearcoat *= ( 1.0 - glassHole ) * ( 1.0 - 0.6 * glassWhite );
	material.specularColor *= 1.0 - glassHole;
	material.specularColorBlended *= 1.0 - glassHole;
	material.specularF90 *= 1.0 - glassHole;
#endif`);
  });
}

/**
 * The windows of a parked car, in one piece and one draw call. The instance attribute `aSmashed` is 0 while they are
 * whole; from 0.1 to 1 it says where the windscreen was hit, from one side to the other. The vertex attribute
 * `aScreen` is 1 on the windscreen, which cracks and stays; the other windows are gone.
 */
export function smashable<T extends THREE.MeshStandardMaterial>(mat: T): T {
  mat.side = THREE.DoubleSide;
  return chainOnBeforeCompile<T>(mat, 'smashable', (shader) => {
    shader.vertexShader = `attribute float aSmashed, aScreen;\nvarying float vSmashed;\nvarying vec2 vAt;\n${shader.vertexShader}`
      .replace('#include <begin_vertex>', /* glsl */ `
#include <begin_vertex>
vSmashed = aSmashed;
vAt = vec2( position.x, position.z * 1.1 );
if ( aSmashed > 0.0 ) transformed *= aScreen;`);
    shader.fragmentShader = `varying float vSmashed;\nvarying vec2 vAt;
float paneHash( vec2 p ) { p = fract( p * vec2( 0.1031, 0.1030 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
${shader.fragmentShader}`
      .replace('#include <roughnessmap_fragment>', /* glsl */ `
#include <roughnessmap_fragment>
if ( vSmashed > 0.0 ) {
	vec2 p = vAt - vec2( ( vSmashed - 0.55 ) * 1.1, 0.5 );
	float r = length( p ) + 1e-4, px = length( fwidth( p ) ) * 0.7 + 0.0004;
	float around = ( atan( p.y, p.x ) / 6.28318 + 0.5 ) * 19.0 + 0.07 * sin( r * 13.0 + vSmashed * 40.0 );
	float ray = abs( fract( around + 0.35 * paneHash( vec2( floor( around ), 1.0 ) ) ) - 0.5 ) * 6.28318 * r / 19.0;
	float sector = floor( around );
	float ring = pow( r, 0.8 ) * 15.0 + 0.9 * paneHash( vec2( sector, 5.0 + floor( vSmashed * 9.0 ) ) );
	float gap = abs( fract( ring ) - 0.5 ) / 13.0;
	float web = 1.0 - smoothstep( 0.0009, 0.0009 + px, ray );
	web = max( web, ( 1.0 - smoothstep( 0.0008, 0.0008 + px, gap ) ) * step( paneHash( vec2( sector, floor( ring ) ) ), exp( - r * 2.4 ) ) );
	web = web * min( 1.0, 0.004 / px + 0.2 ) * 0.8 + 0.6 * ( 1.0 - smoothstep( 0.0, 0.13, r ) );
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.62, 0.68, 0.7 ), clamp( web, 0.0, 1.0 ) );
	roughnessFactor = mix( roughnessFactor, 0.7, clamp( web, 0.0, 1.0 ) );
}`);
  });
}
