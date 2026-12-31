import * as THREE from 'three';
import { bakeNormalFromCanvas } from '../render/pbrTextures';
import { pick as oneOf } from '../render/pick';
import { isHandheld } from '../render/quality';
import { stream } from '../random';

let chances = stream('paint');
/** Chance for whoever draws a texture, 0 up to 1: the same at every visit */
export const roll = () => chances();
/** Start again from a name, so that a drawing does not depend on what was drawn before it */
export const seedPaint = (name: string) => void (chances = stream(name));

/** How many kinds of wall there are besides: each has its own dirt, tint and curtains (see render/photo) */
const SEEDS = 25;
/**
 * The fourth colour byte of a building's corners: its last digit picks the paint on shutters and doors, the rest is
 * the number that sets the building apart from its neighbours.
 */
export const paintByte = (paint: number, luck: number) => (paint % 10) + 10 * Math.min(SEEDS - 1, Math.floor(luck * SEEDS));
/** The same house with other paint: every shop picks its own */
export const repaint = (byte: number, luck: number) => byte - (byte % PAINTS.length) + Math.floor(luck * PAINTS.length);

/** Paint on shutters and doors. A corner's fourth colour byte picks one. */
export const PAINTS = ['#f1efe6', '#93a7b3', '#3f6f4c', '#7c2f33', '#7a5236', '#a9aaa4', '#9fb39a', '#4b3b30', '#d9cfb4', '#5b7386'];

const colorByPart = (paints: readonly string[]) => (shader: { fragmentShader: string; uniforms: Record<string, THREE.IUniform> }) => {
  // A list the card is told, not one in its text: fronts and shopfronts then share a program
  shader.uniforms.uPaints = { value: paints.map((c) => new THREE.Color(c)) };
  shader.fragmentShader = `uniform vec3 uPaints[ ${paints.length} ];\n${shader.fragmentShader}`.replace('#include <color_fragment>', `
    #ifdef PHOTO
      vec4 part = photoDrawnRough;
    #else
      vec4 part = texture2D(roughnessMap, vRoughnessMapUv);
    #endif
    int paint = int(vColor.a * 255.0 + 0.5) % ${paints.length};
    diffuseColor.rgb *= mix(vec3(1.0), vColor.rgb, part.r) * mix(vec3(1.0), ${oneOf('uPaints', 'paint', paints.length)}, part.b);`);
};

/** A tilt has a length of one, so its third number says nothing new: the height goes there instead */
function keepHeight(tilts: THREE.Texture, ctx: CanvasRenderingContext2D) {
  const { data, width, height } = tilts.image as { data?: Uint8Array; width: number; height: number };
  if (!data || width !== ctx.canvas.width || height !== ctx.canvas.height) return;
  const relief = ctx.getImageData(0, 0, width, height).data;
  for (let y = 0; y < height; y++) for (let x = 0, from = (height - 1 - y) * width * 4, to = y * width * 4; x < width; x++) data[to + x * 4 + 2] = relief[from + x * 4];
  tilts.userData.height = true;
}

export const pick = <T>(list: readonly T[]) => list[Math.floor(roll() * list.length)];

/** Paints colour, roughness and relief together. Units are metres, y upwards. */
export class Painter {
  private readonly layers: CanvasRenderingContext2D[];
  /** What a building's own colours apply to: its walls (1), its shutters and doors (2), or everything */
  part: 0 | 1 | 2 | null = null;
  /** What shutters and doors may be painted with: as many as there are digits */
  paints: readonly string[] = PAINTS;
  constructor(readonly width: number, readonly height: number, readonly scale = 100) {
    this.layers = [0, 1, 2].map(() => {
      const c = document.createElement('canvas');
      // Powers of two keep the mipmaps clean
      c.width = THREE.MathUtils.ceilPowerOfTwo(width * scale * 0.75);
      c.height = THREE.MathUtils.ceilPowerOfTwo(height * scale * 0.75);
      const ctx = c.getContext('2d')!;
      ctx.setTransform(c.width / width, 0, 0, -c.height / height, 0, c.height);
      return ctx;
    });
  }

  /** @param rough 0..1, @param relief 0 = deep, 1 = proud */
  shape(color: string, rough: number, relief: number, path: (ctx: CanvasRenderingContext2D) => void) {
    const c0 = this.layers[0];
    const c1 = this.layers[1];
    const c2 = this.layers[2];
    const r255 = (rough * 255) | 0;
    const h255 = (relief * 255) | 0;
    c0.fillStyle = color;
    c0.beginPath();
    path(c0);
    c0.fill();
    c1.fillStyle = this.part === null ? `rgb(${r255} ${r255} ${r255})` : `rgb(${this.part === 1 ? 255 : 0} ${r255} ${this.part === 2 ? 255 : 0})`;
    c1.beginPath();
    path(c1);
    c1.fill();
    c2.fillStyle = `rgb(${h255} ${h255} ${h255})`;
    c2.beginPath();
    path(c2);
    c2.fill();
  }

  rect(x: number, y: number, w: number, h: number, color: string, rough = 0.9, relief = 0.7) {
    const c0 = this.layers[0];
    const c1 = this.layers[1];
    const c2 = this.layers[2];
    const r255 = (rough * 255) | 0;
    const h255 = (relief * 255) | 0;
    c0.fillStyle = color;
    c0.fillRect(x, y, w, h);
    c1.fillStyle = this.part === null ? `rgb(${r255} ${r255} ${r255})` : `rgb(${this.part === 1 ? 255 : 0} ${r255} ${this.part === 2 ? 255 : 0})`;
    c1.fillRect(x, y, w, h);
    c2.fillStyle = `rgb(${h255} ${h255} ${h255})`;
    c2.fillRect(x, y, w, h);
  }

  /** Rectangle with a round (rise = w / 2), segmental or pointed top */
  arch(x: number, y: number, w: number, h: number, rise: number, color: string, rough = 0.9, relief = 0.7, pointed = false) {
    this.shape(color, rough, relief, (c) => {
      c.moveTo(x, y);
      c.lineTo(x + w, y);
      c.lineTo(x + w, y + h - rise);
      if (pointed) {
        c.quadraticCurveTo(x + w, y + h - rise * 0.35, x + w / 2, y + h);
        c.quadraticCurveTo(x, y + h - rise * 0.35, x, y + h - rise);
      } else {
        c.ellipse(x + w / 2, y + h - rise, w / 2, rise, 0, 0, Math.PI);
      }
    });
  }

  grain(amount: number) {
    const ctx = this.layers[0];
    const image = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
    const data = image.data;
    const scale = amount * (1 / 4294967296);
    const half = amount * 0.5;
    let s = ((ctx.canvas.width * 73856093) ^ (ctx.canvas.height * 19349663) ^ ((amount * 83492791) | 0)) || 1;
    for (let i = 0, len = data.length; i < len; i += 4) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      const n = (s >>> 0) * scale - half;
      data[i] += n;
      data[i + 1] += n;
      data[i + 2] += n;
    }
    ctx.putImageData(image, 0, 0);
  }

  /** @param tall the height comes along in the third number of the tilts, for fronts whose openings have depth (render/facade.ts) */
  material(options: THREE.MeshStandardMaterialParameters = {}, bump = 3, tall = false) {
    const aniso = isHandheld() ? 2 : 8;
    const map = new THREE.CanvasTexture(this.layers[0].canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.anisotropy = aniso;
    map.userData.tile = [this.width, this.height];

    const roughnessMap = new THREE.CanvasTexture(this.layers[1].canvas);
    roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
    roughnessMap.anisotropy = aniso;

    const params: THREE.MeshStandardMaterialParameters = {
      map,
      roughnessMap,
      vertexColors: true,
    };
    if (bump > 0) {
      const strength = Math.min(3.5, 1.1 + bump * 0.35);
      const normalMap = bakeNormalFromCanvas(this.layers[2].canvas, strength, true);
      if (tall) keepHeight(normalMap, this.layers[2]);
      // Share map.repeat so scaling helpers touching [map, roughnessMap, bumpMap] keep normalMap synced
      normalMap.repeat = map.repeat;
      const scale = THREE.MathUtils.clamp(0.42 + bump * 0.08, 0.5, 0.78);
      params.normalMap = normalMap;
      params.normalScale = new THREE.Vector2(scale, scale);
    }

    const material = new THREE.MeshStandardMaterial({ ...params, ...options });
    if (this.part !== null) {
      material.onBeforeCompile = colorByPart(this.paints);
      // The same for all lists of paint
      material.customProgramCacheKey = () => 'paints';
    }
    return material;
  }
}

export const STONE = '#efe7d6';
export const JOINT = '#d3c9b4';
export const GLASS = ['#2c363d', '#36424a', '#252d33', '#414e55'];
export const IRON = '#1d2022';

/** Courses of cut stone */
export function ashlar(p: Painter, course: number, block: number, joint = JOINT) {
  p.rect(0, 0, p.width, p.height, STONE, 0.92, 0.7);
  for (let y = 0, k = 0; y < p.height; y += course, k++) {
    for (let x = (k % 2) * block * 0.5; x < p.width; x += block) {
      const v = 226 + roll() * 16;
      p.rect(x, y, block, course, `rgb(${v + 6} ${v - 2} ${v - 20})`, 0.92, 0.7);
      p.rect(x, y, 0.015, course, joint, 0.95, 0.6);
    }
    p.rect(0, y, p.width, 0.018, joint, 0.95, 0.58);
  }
}

export function sash(p: Painter, x: number, y: number, w: number, h: number, panes: number, frame = '#e9e8e3') {
  p.rect(x, y, w, h, frame, 0.6, 0.35);
  const gap = 0.05;
  const leaf = (w - gap * 3) / 2;
  const glass = pick(GLASS);
  const curtain = roll();
  for (const side of [0, 1]) {
    const lx = x + gap + side * (leaf + gap);
    p.rect(lx, y + gap, leaf, h - gap * 2, glass, 0.08, 0.2);
    if (curtain < 0.45) p.rect(side ? lx + leaf * 0.35 : lx, y + gap, leaf * 0.65, h - gap * 2, '#a9a99f', 0.3, 0.2);
    for (let k = 1; k < panes; k++) p.rect(lx, y + (h * k) / panes, leaf, 0.035, frame, 0.6, 0.35);
  }
}

