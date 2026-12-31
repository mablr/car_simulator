import * as THREE from 'three';
import { isHandheld } from './quality';

/**
 * Shared procedural PBR texture kit: paired seamless tileable albedo, Sobel tangent-space
 * OpenGL normal, roughness, and optional metalness maps built from deterministic pure-JS
 * typed arrays (`THREE.DataTexture`). Zero DOM dependency (safe in both Browser and Node/Vitest)
 * and lazily cached at module scope so repeated calls share GPU allocations cleanly.
 */
export interface PbrSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  metalnessMap?: THREE.Texture;
}

const pbrCache = new Map<string, PbrSet>();
const texCache = new Map<string, THREE.Texture>();

/** Whether a texture is one of the kit's own handles, which nobody else may dispose of */
export function isSharedTexture(texture: THREE.Texture): boolean {
  for (const t of texCache.values()) if (t === texture) return true;
  for (const set of pbrCache.values()) if (Object.values(set).includes(texture)) return true;
  return false;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

/** Deterministic integer hash -> [0, 1). */
function hash2i(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) * (1 / 4294967296);
}

/** 100% seamless periodic value noise on a `(px × py)` integer toroidal lattice. */
function tileNoise(u: number, v: number, px: number, py: number, seed: number): number {
  const fx = u * px;
  const fy = v * py;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const ix0 = ((x0 % px) + px) % px;
  const iy0 = ((y0 % py) + py) % py;
  const ix1 = (ix0 + 1) % px;
  const iy1 = (iy0 + 1) % py;
  const n00 = hash2i(ix0, iy0, seed);
  const n10 = hash2i(ix1, iy0, seed);
  const n01 = hash2i(ix0, iy1, seed);
  const n11 = hash2i(ix1, iy1, seed);
  return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
}

/** Multi-octave seamless periodic FBM (each octave doubles period to preserve tileability). */
function tileFbm(u: number, v: number, px: number, py: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = px;
  let fy = py;
  for (let o = 0; o < octaves; o++) {
    sum += tileNoise(u, v, fx, fy, seed + o * 97) * amp;
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
}

interface WorleySample {
  f1: number;
  f2: number;
  edge: number;
  id: number;
}

/** Seamless periodic Worley/Voronoi cellular sample on `(px × py)` cells. */
function tileWorley(u: number, v: number, px: number, py: number, seed: number, jitter = 0.85): WorleySample {
  const gx = u * px;
  const gy = v * py;
  const bx = Math.floor(gx);
  const by = Math.floor(gy);
  let f1 = 9;
  let f2 = 9;
  let bestId = 0;
  const offset = (1 - jitter) * 0.5;
  for (let dy = -1; dy <= 1; dy++) {
    const cy = by + dy;
    const wy = ((cy % py) + py) % py;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = bx + dx;
      const wx = ((cx % px) + px) % px;
      const jx = offset + hash2i(wx, wy, seed) * jitter;
      const jy = offset + hash2i(wx, wy, seed + 53) * jitter;
      const d = Math.hypot(cx + jx - gx, cy + jy - gy);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        bestId = hash2i(wx, wy, seed + 131);
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return { f1, f2, edge: f2 - f1, id: bestId };
}

function defaultAnisotropy(): number {
  return isHandheld() ? 2 : 8;
}

function makeDataTexture(
  data: Uint8Array,
  width: number,
  height: number,
  srgb: boolean,
  wrap = true,
): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = defaultAnisotropy();
  tex.needsUpdate = true;
  return tex;
}

function neutralNormalTexture(): THREE.DataTexture {
  const data = new Uint8Array([
    128, 128, 255, 255, 128, 128, 255, 255,
    128, 128, 255, 255, 128, 128, 255, 255,
  ]);
  return makeDataTexture(data, 2, 2, false, true);
}

/**
 * Bakes an OpenGL tangent-space normal map from a `[0..1]` row-major `Float32Array` heightfield
 * (row 0 = v 0 bottom, row `heightPx - 1` = v 1 top) using a 3×3 Sobel gradient operator.
 */
export function bakeNormalMap(
  height: Float32Array,
  width: number,
  heightPx: number,
  strength = 2.0,
  wrap = true,
): THREE.DataTexture {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, heightPx | 0);
  const rgba = new Uint8Array(w * h * 4);

  const sample = (x: number, y: number): number => {
    const sx = wrap ? ((x % w) + w) % w : x < 0 ? 0 : x >= w ? w - 1 : x;
    const sy = wrap ? ((y % h) + h) % h : y < 0 ? 0 : y >= h ? h - 1 : y;
    return height[sy * w + sx] ?? 0;
  };

  for (let y = 0; y < h; y++) {
    const ym1 = wrap ? (y - 1 + h) % h : y > 0 ? y - 1 : 0;
    const yp1 = wrap ? (y + 1) % h : y + 1 < h ? y + 1 : h - 1;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const xm1 = wrap ? (x - 1 + w) % w : x > 0 ? x - 1 : 0;
      const xp1 = wrap ? (x + 1) % w : x + 1 < w ? x + 1 : w - 1;

      const tl = sample(xm1, ym1);
      const t = sample(x, ym1);
      const tr = sample(xp1, ym1);
      const l = sample(xm1, y);
      const r = sample(xp1, y);
      const bl = sample(xm1, yp1);
      const b = sample(x, yp1);
      const br = sample(xp1, yp1);

      // Sobel gradients normalized by 4 so a 0..1 unit step produces slope ~1.0
      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * 0.25;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * 0.25;

      const nx = -dx * strength;
      const ny = -dy * strength;
      const nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);

      const o = (row + x) * 4;
      rgba[o] = clampByte((nx * inv * 0.5 + 0.5) * 255);
      rgba[o + 1] = clampByte((ny * inv * 0.5 + 0.5) * 255);
      rgba[o + 2] = clampByte((nz * inv * 0.5 + 0.5) * 255);
      rgba[o + 3] = 255;
    }
  }

  return makeDataTexture(rgba, w, h, false, wrap);
}

/**
 * Bakes an OpenGL tangent-space normal map from an `HTMLCanvasElement` height/relief canvas.
 * Flips rows into OpenGL UV order (`DataTexture.flipY = false`) so the output aligns pixel-for-pixel
 * with `THREE.CanvasTexture` (`flipY = true`). Gracefully returns a neutral `(128, 128, 255)` map
 * in headless Node or when a 2D context is unavailable.
 */
export function bakeNormalFromCanvas(
  canvas: HTMLCanvasElement,
  strength = 2.0,
  wrap = true,
): THREE.Texture {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return neutralNormalTexture();
  }
  const w = canvas.width | 0;
  const h = canvas.height | 0;
  if (w <= 0 || h <= 0) return neutralNormalTexture();

  let pixels: Uint8ClampedArray;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') return neutralNormalTexture();
    pixels = ctx.getImageData(0, 0, w, h).data;
  } catch {
    return neutralNormalTexture();
  }

  const height = new Float32Array(w * h);
  for (let cy = 0; cy < h; cy++) {
    // Flip canvas top-down row cy -> OpenGL bottom-up row (h - 1 - cy)
    const dstRow = (h - 1 - cy) * w;
    const srcRow = cy * w * 4;
    for (let cx = 0; cx < w; cx++) {
      const o = srcRow + cx * 4;
      // Rec.709 luminance (equals green channel on grayscale relief canvases)
      height[dstRow + cx] = (pixels[o] * 0.2126 + pixels[o + 1] * 0.7152 + pixels[o + 2] * 0.0722) / 255;
    }
  }
  return bakeNormalMap(height, w, h, strength, wrap);
}

interface BuildBuffers {
  albedo: Uint8Array;
  rough: Uint8Array;
  height: Float32Array;
  metal?: Uint8Array;
}

function allocBuffers(size: number, withMetal = false): BuildBuffers {
  const n = size * size;
  return {
    albedo: new Uint8Array(n * 4),
    rough: new Uint8Array(n * 4),
    height: new Float32Array(n),
    metal: withMetal ? new Uint8Array(n * 4) : undefined,
  };
}

function writeRgb(buf: Uint8Array, idx: number, r: number, g: number, b: number): void {
  const o = idx * 4;
  buf[o] = clampByte(r);
  buf[o + 1] = clampByte(g);
  buf[o + 2] = clampByte(b);
  buf[o + 3] = 255;
}

function writeGray(buf: Uint8Array, idx: number, v01: number): void {
  const b = clampByte(v01 * 255);
  const o = idx * 4;
  buf[o] = b;
  buf[o + 1] = b;
  buf[o + 2] = b;
  buf[o + 3] = 255;
}

function finalizePbr(
  buffers: BuildBuffers,
  size: number,
  normalStrength: number,
  wrap = true,
): PbrSet {
  const map = makeDataTexture(buffers.albedo, size, size, true, wrap);
  const normalMap = bakeNormalMap(buffers.height, size, size, normalStrength, wrap);
  const roughnessMap = makeDataTexture(buffers.rough, size, size, false, wrap);
  const set: PbrSet = { map, normalMap, roughnessMap };
  if (buffers.metal) {
    set.metalnessMap = makeDataTexture(buffers.metal, size, size, false, wrap);
  }
  return set;
}

function cloneTextureHandle(src: THREE.Texture, repeatX: number, repeatY: number): THREE.Texture {
  const cloned = src.clone();
  cloned.colorSpace = src.colorSpace;
  cloned.wrapS = src.wrapS;
  cloned.wrapT = src.wrapT;
  cloned.minFilter = src.minFilter;
  cloned.magFilter = src.magFilter;
  cloned.generateMipmaps = src.generateMipmaps;
  cloned.anisotropy = src.anisotropy;
  cloned.repeat.set(repeatX, repeatY);
  cloned.needsUpdate = true;
  return cloned;
}

/** 1. Motorsport 2×2 diagonal twill carbon-fiber weave (charcoal-graphite directional sheen). */
export function carbonTwillPbr(repeatX = 1, repeatY = 1): PbrSet {
  const key = `carbonTwill:${repeatX}x${repeatY}`;
  const cached = pbrCache.get(key);
  if (cached) return cached;

  let base = pbrCache.get('carbonTwill:1x1');
  if (!base) {
    const size = 256;
    const cells = 16;
    const b = allocBuffers(size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      const gy = v * cells;
      const row = Math.floor(gy);
      const ly = gy - row;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const gx = u * cells;
        const col = Math.floor(gx);
        const lx = gx - col;

        // 2×2 twill step: 2 over, 2 under, advancing 1 per row -> crisp 45° diagonal rib
        const phase = (col + row) & 3;
        const isWarp = phase < 2;
        const across = isWarp ? lx : ly;
        // Each tow floats over two others in one piece: a dip at every crossing would look like laid bricks
        const along = isWarp ? (phase + ly) / 2 : (phase - 2 + lx) / 2;

        // Cylindrical tow crown + subtle tuck at the over/under crossing edge
        const crown = Math.pow(Math.sin(Math.PI * across), 0.58);
        const tuck = 0.78 + 0.22 * Math.sin(Math.PI * along);
        const edgeGap = smoothstep(0.0, 0.09, across) * smoothstep(0.0, 0.09, 1 - across);
        const filament = 0.5 + 0.5 * Math.sin(across * Math.PI * 10);
        const fineGrain = tileNoise(u, v, 64, 64, 17);

        const h = clamp(crown * tuck * edgeGap * 0.86 + filament * 0.08 * edgeGap + fineGrain * 0.04, 0, 1);

        // Two-tone anisotropic warp vs weft reflectance (iconic motorsport carbon look)
        const sheen = isWarp
          ? lerp(22, 66, crown * tuck) + filament * 7
          : lerp(15, 44, crown * tuck) + filament * 5;
        const resinDark = lerp(0.82, 1.0, edgeGap);
        const r = sheen * resinDark * 0.96;
        const g = sheen * resinDark * 0.99;
        const bl = sheen * resinDark * 1.06;

        // Clear-coated carbon roughness: 0.22 (gloss resin valleys) .. 0.38 (fiber crowns)
        const rough = isWarp
          ? lerp(0.22, 0.34, crown * 0.75 + filament * 0.25)
          : lerp(0.24, 0.38, crown * 0.75 + filament * 0.25);

        const idx = y * size + x;
        writeRgb(b.albedo, idx, r, g, bl);
        writeGray(b.rough, idx, rough);
        b.height[idx] = h;
      }
    }

    base = finalizePbr(b, size, 3.0, true);
    pbrCache.set('carbonTwill:1x1', base);
  }

  if (repeatX === 1 && repeatY === 1) return base;

  const scaled: PbrSet = {
    map: cloneTextureHandle(base.map, repeatX, repeatY),
    normalMap: cloneTextureHandle(base.normalMap, repeatX, repeatY),
    roughnessMap: cloneTextureHandle(base.roughnessMap, repeatX, repeatY),
  };
  pbrCache.set(key, scaled);
  return scaled;
}

/** 2. Coarse matte Group B rally Kevlar / carbon-aramid composite basket weave. */
export function kevlarWeavePbr(): PbrSet {
  const key = 'kevlarWeave';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const cells = 12;
  const b = allocBuffers(size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const gy = v * cells;
    const row = Math.floor(gy);
    const ly = gy - row;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const gx = u * cells;
      const col = Math.floor(gx);
      const lx = gx - col;

      // Coarse 2×2 hopsack/basket weave
      const isWarp = (((col >> 1) + (row >> 1)) & 1) === 0;
      const across = isWarp ? lx : ly;
      const along = isWarp ? ly : lx;

      const crown = Math.pow(Math.sin(Math.PI * across), 0.65);
      const arch = 0.72 + 0.28 * Math.sin(Math.PI * along);
      const gap = smoothstep(0.0, 0.12, across) * smoothstep(0.0, 0.12, 1 - across);
      const fibers = 0.5 + 0.5 * Math.sin(across * Math.PI * 14 + tileNoise(u, v, 32, 32, 23) * 1.4);
      const macro = tileFbm(u, v, 6, 6, 3, 29);

      const h = clamp(crown * arch * gap * 0.85 + fibers * 0.1 * gap + macro * 0.05, 0, 1);

      // Dark charcoal-olive aramid weft alternating with matte charcoal warp
      const tint = isWarp ? [38, 40, 35] : [64, 60, 38];
      const shade = lerp(0.42, 1.15, crown * arch * gap) * lerp(0.88, 1.12, macro) + fibers * 0.07;
      const rough = clamp(lerp(0.62, 0.84, 1 - gap * 0.35 + (fibers - 0.5) * 0.16 + (macro - 0.5) * 0.12), 0.62, 0.84);

      const idx = y * size + x;
      writeRgb(b.albedo, idx, tint[0] * shade, tint[1] * shade, tint[2] * shade);
      writeGray(b.rough, idx, rough);
      b.height[idx] = h;
    }
  }

  const set = finalizePbr(b, size, 3.4, true);
  pbrCache.set(key, set);
  return set;
}

/** 3. Subtle automotive metallic paint clearcoat micro-flake tangent-space normal map. */
export function microFlakeNormal(): THREE.Texture {
  const key = 'microFlakeNormal';
  const cached = texCache.get(key);
  if (cached) return cached;

  const size = 256;
  const rgba = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const fy = y >> 1;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const fx = x >> 1;

      // Per-micro-flake random facet orientation + subtle clearcoat orange-peel undulation
      const active = hash2i(fx, fy, 41) < 0.72 ? 1.0 : 0.35;
      const angle = hash2i(fx, fy, 43) * Math.PI * 2;
      const tilt = (0.08 + hash2i(fx, fy, 47) * 0.16) * active;

      const peelX = (tileNoise(u + 0.01, v, 16, 16, 51) - tileNoise(u - 0.01, v, 16, 16, 51)) * 0.08;
      const peelY = (tileNoise(u, v + 0.01, 16, 16, 51) - tileNoise(u, v - 0.01, 16, 16, 51)) * 0.08;

      const nx = Math.cos(angle) * tilt + peelX;
      const ny = Math.sin(angle) * tilt + peelY;
      const nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);

      const o = (y * size + x) * 4;
      rgba[o] = clampByte((nx * inv * 0.5 + 0.5) * 255);
      rgba[o + 1] = clampByte((ny * inv * 0.5 + 0.5) * 255);
      rgba[o + 2] = clampByte((nz * inv * 0.5 + 0.5) * 255);
      rgba[o + 3] = 255;
    }
  }

  const tex = makeDataTexture(rgba, size, size, false, true);
  texCache.set(key, tex);
  return tex;
}

/** 4. Fine anisotropic horizontal brushed metal (`aluminum`, `titanium`, `dark`). */
export function brushedMetalPbr(tone: 'aluminum' | 'titanium' | 'dark' = 'aluminum'): PbrSet {
  const key = `brushedMetal:${tone}`;
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const b = allocBuffers(size);
  const baseRgb: [number, number, number] =
    tone === 'aluminum' ? [202, 207, 212]
      : tone === 'titanium' ? [168, 160, 148]
        : [58, 63, 70];
  const seed = tone === 'aluminum' ? 61 : tone === 'titanium' ? 71 : 83;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Fine per-row abrasive scratch bias
    const rowLine = hash2i(0, y, seed + 19);
    const fineBand = tileNoise(0.25, v, 2, 128, seed + 31);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Stretched horizontal streaks (low X freq, very high Y freq)
      const streak1 = tileFbm(u, v, 4, 64, 3, seed);
      const streak2 = tileNoise(u, v, 8, 128, seed + 7);
      const macro = tileFbm(u, v, 2, 8, 2, seed + 13);

      const brush = streak1 * 0.5 + streak2 * 0.3 + rowLine * 0.12 + fineBand * 0.08;
      const shade = lerp(0.84, 1.14, brush) * lerp(0.95, 1.05, macro);
      const rough = clamp(lerp(0.34, 0.18, brush * 0.8 + macro * 0.2), 0.18, 0.34);

      const idx = y * size + x;
      writeRgb(b.albedo, idx, baseRgb[0] * shade, baseRgb[1] * shade, baseRgb[2] * shade);
      writeGray(b.rough, idx, rough);
      b.height[idx] = clamp(brush * 0.85 + macro * 0.15, 0, 1);
    }
  }

  const set = finalizePbr(b, size, 1.8, true);
  pbrCache.set(key, set);
  return set;
}

/** 5. Radial brake rotor disc centered at `(0.5, 0.5)` with lathe grooves & cross-drilled vents / slots. */
export function brakeRotorPbr(kind: 'steel' | 'carbon'): PbrSet {
  const key = `brakeRotor:${kind}`;
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = isHandheld() ? 256 : 512;
  const b = allocBuffers(size);
  const isSteel = kind === 'steel';
  const seed = isSteel ? 101 : 109;

  // Cross-drilled hole layout: swept spiral spokes across the friction annulus [0.24..0.46]
  const spokeCount = isSteel ? 12 : 18;
  const holesPerSpoke = isSteel ? 3 : 4;

  for (let y = 0; y < size; y++) {
    const dy = (y + 0.5) / size - 0.5;
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size - 0.5;
      const r = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;

      // Concentric pad-wear lathe grooves
      const lathe =
        0.5
        + 0.24 * Math.sin(r * 420)
        + 0.16 * Math.sin(r * 980 + 1.3)
        + 0.1 * Math.sin(r * 1740 + 2.7);
      const radialStreak = tileNoise(r * 2.5, (ang / (Math.PI * 2) + 1) % 1, 32, 4, seed);

      let colR = 0;
      let colG = 0;
      let colB = 0;
      let rough = 0.4;
      let h = 0.5;

      if (r < 0.215) {
        // Central anodized rotor bell hat + 8 mounting bobbins at r = 0.175
        const bellAng = ((ang + Math.PI) / (Math.PI * 2)) * 8;
        const bobIdx = Math.round(bellAng);
        const bobAng = (bobIdx / 8) * Math.PI * 2 - Math.PI;
        const bx = Math.cos(bobAng) * 0.172;
        const by = Math.sin(bobAng) * 0.172;
        const dBob = Math.hypot(dx - bx, dy - by);
        const isBobbin = dBob < 0.022;
        const isCenterBore = r < 0.075;

        if (isCenterBore) {
          colR = 14; colG = 15; colB = 18;
          rough = 0.85;
          h = 0.05;
        } else if (isBobbin) {
          const rim = smoothstep(0.022, 0.015, dBob);
          colR = lerp(42, 138, rim);
          colG = lerp(44, 142, rim);
          colB = lerp(48, 148, rim);
          rough = lerp(0.5, 0.28, rim);
          h = lerp(0.32, 0.78, rim);
        } else {
          const stepRim = smoothstep(0.195, 0.215, r);
          const bellBase = isSteel ? 42 : 52;
          colR = bellBase + radialStreak * 10 - stepRim * 12;
          colG = bellBase + 2 + radialStreak * 10 - stepRim * 12;
          colB = bellBase + 6 + radialStreak * 10 - stepRim * 12;
          rough = 0.46;
          h = 0.34 - stepRim * 0.1;
        }
      } else if (r <= 0.488) {
        // Swept friction ring
        let holeFactor = 0; // 1 = inside drilled bore
        let bevelFactor = 0;
        const sector = (Math.PI * 2) / spokeCount;
        const spiralTwist = (r - 0.24) * 2.15;
        const shifted = ang - spiralTwist;
        const nearestSpoke = Math.round(shifted / sector) * sector;
        const dAng = shifted - nearestSpoke;

        for (let k = 0; k < holesPerSpoke; k++) {
          const hr = lerp(0.27, 0.44, holesPerSpoke > 1 ? k / (holesPerSpoke - 1) : 0.5);
          const holeR = isSteel ? 0.0135 : 0.0085;
          const arcDist = dAng * r;
          const dist = Math.hypot(r - hr, arcDist);
          if (dist < holeR * 1.55) {
            holeFactor = Math.max(holeFactor, 1 - smoothstep(holeR * 0.72, holeR, dist));
            bevelFactor = Math.max(bevelFactor, 1 - smoothstep(holeR, holeR * 1.55, dist));
          }
        }

        // Carbon rotors also feature crisp radial gas-evacuation slots between hole spokes
        let slotFactor = 0;
        if (!isSteel) {
          const slotSector = (Math.PI * 2) / 6;
          const slotShift = ang - (r - 0.24) * 1.65 + slotSector * 0.5;
          const slotNear = Math.round(slotShift / slotSector) * slotSector;
          const slotDist = Math.abs(slotShift - slotNear) * r;
          if (r > 0.255 && r < 0.468 && slotDist < 0.0075) {
            slotFactor = 1 - smoothstep(0.0032, 0.0075, slotDist);
          }
        }

        const cut = Math.max(holeFactor, slotFactor);
        const chamfer = Math.max(bevelFactor, slotFactor * 0.85);
        const outerEdge = smoothstep(0.488, 0.474, r) * smoothstep(0.215, 0.23, r);

        if (isSteel) {
          // Machined cast-iron / steel with subtle heat-blued mid-band
          const heatBand = Math.exp(-Math.pow((r - 0.355) / 0.065, 2));
          const tone = lerp(142, 198, lathe * 0.65 + radialStreak * 0.35) * lerp(0.76, 1.0, outerEdge);
          colR = lerp(tone + heatBand * 6, 14, cut);
          colG = lerp(tone + heatBand * 1, 15, cut);
          colB = lerp(tone + 6 + heatBand * 9, 18, cut);
          rough = lerp(lerp(0.24, 0.42, 1 - lathe * 0.6 + radialStreak * 0.2), 0.84, cut);
          h = lerp(0.68 + lathe * 0.14 - chamfer * 0.22, 0.05, cut) * lerp(0.75, 1.0, outerEdge);
        } else {
          // F1 sintered carbon-carbon disc
          const sinter = tileNoise(u, v, 48, 48, seed + 17);
          const weave = 0.5 + 0.5 * Math.sin(u * 140) * Math.sin(v * 140);
          const baseC = lerp(34, 62, lathe * 0.45 + sinter * 0.4 + weave * 0.15) * lerp(0.78, 1.0, outerEdge);
          colR = lerp(baseC * 0.98, 10, cut);
          colG = lerp(baseC, 11, cut);
          colB = lerp(baseC * 1.05, 13, cut);
          rough = lerp(lerp(0.56, 0.78, 1 - lathe * 0.4 + sinter * 0.35), 0.9, cut);
          h = lerp(0.66 + lathe * 0.12 + sinter * 0.08 - chamfer * 0.2, 0.04, cut) * lerp(0.75, 1.0, outerEdge);
        }
      } else {
        // Outer vented edge / disc boundary
        colR = 26; colG = 28; colB = 31;
        rough = 0.78;
        h = 0.12;
      }

      const idx = y * size + x;
      writeRgb(b.albedo, idx, colR, colG, colB);
      writeGray(b.rough, idx, rough);
      b.height[idx] = clamp(h, 0, 1);
    }
  }

  const set = finalizePbr(b, size, 3.0, false);
  pbrCache.set(key, set);
  return set;
}

/** 6. Motorsport hexagonal/diamond radiator mesh grille (dark void cells + metallic bevel strands). */
export function meshGrillePbr(): PbrSet {
  const key = 'meshGrille';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const cols = 16;
  const rows = 10;
  const b = allocBuffers(size);

  // Tileable stretched honeycomb hex grid: 2 staggered cell centers per rectangular tile
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const py = v * rows;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const px = u * cols;

      // Evaluate periodic diamond/hex lattice using dual shifted grids
      const ax = fract(px) - 0.5;
      const ay = fract(py) - 0.5;
      const bx = fract(px + 0.5) - 0.5;
      const by = fract(py + 0.5) - 0.5;

      // Stretched hex metric: max(|x|*0.5 + |y|*0.866, |x|)
      const hexA = Math.max(Math.abs(ax) * 0.5 + Math.abs(ay) * 0.866, Math.abs(ax));
      const hexB = Math.max(Math.abs(bx) * 0.5 + Math.abs(by) * 0.866, Math.abs(bx));
      const cellDist = Math.min(hexA, hexB);

      // Edge sits near cellDist ≈ 0.48..0.50; wire covers outer band
      const wireStart = 0.355;
      const onWire = smoothstep(wireStart - 0.02, wireStart + 0.02, cellDist);
      const wireProfile = clamp((cellDist - wireStart) / (0.5 - wireStart), 0, 1);
      const bevel = Math.sin(wireProfile * Math.PI * 0.85);
      const grain = tileNoise(u, v, 64, 64, 127);

      // Faint radiator fin texture visible inside the dark void
      const finShadow = 0.5 + 0.5 * Math.sin(u * Math.PI * 96);
      const voidTone = 10 + finShadow * 6;
      const wireTone = lerp(56, 128, bevel) * lerp(0.92, 1.08, grain);

      const tone = lerp(voidTone, wireTone, onWire);
      const rough = lerp(0.9, lerp(0.46, 0.28, bevel), onWire);
      const h = lerp(0.04 + finShadow * 0.03, 0.38 + bevel * 0.62, onWire);

      const idx = y * size + x;
      writeRgb(b.albedo, idx, tone * 0.96, tone * 0.99, tone * 1.05);
      writeGray(b.rough, idx, rough);
      b.height[idx] = clamp(h, 0, 1);
    }
  }

  const set = finalizePbr(b, size, 3.6, true);
  pbrCache.set(key, set);
  return set;
}

/** 7. Automotive Nappa perforated leather (organic pebble grain + regular micro-perforation dimples). */
export function perforatedLeatherPbr(): PbrSet {
  const key = 'perforatedLeather';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const perfGrid = 16;
  const b = allocBuffers(size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const py = v * perfGrid;
    const row = Math.floor(py);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Staggered row offset for authentic automotive seat perforation pattern
      const px = u * perfGrid + (row & 1) * 0.5;
      const lx = fract(px) - 0.5;
      const ly = fract(py) - 0.5;
      const dHole = Math.hypot(lx, ly);

      // Organic leather pebble grain via periodic Worley cells
      const w = tileWorley(u, v, 24, 24, 149, 0.82);
      const pebble = smoothstep(0.0, 0.22, w.edge);
      const micro = tileNoise(u, v, 64, 64, 157);

      // Concave rolled dimple around each perforation hole
      const hole = 1 - smoothstep(0.15, 0.21, dHole);
      const dimple = smoothstep(0.18, 0.36, dHole);

      const h = clamp((0.55 + pebble * 0.34 + micro * 0.06) * lerp(0.45, 1.0, dimple) * (1 - hole * 0.85), 0, 1);
      const leatherTone = lerp(28, 50, pebble * 0.72 + micro * 0.28) * lerp(0.68, 1.0, dimple);
      const tone = lerp(leatherTone, 11, hole);
      // Leather roughness kept strictly in authentic automotive satin range 0.42..0.62
      const rough = clamp(lerp(0.6, 0.42, pebble * 0.75 * dimple) + hole * 0.06, 0.42, 0.62);

      const idx = y * size + x;
      writeRgb(b.albedo, idx, tone * 0.98, tone * 0.99, tone * 1.04);
      writeGray(b.rough, idx, rough);
      b.height[idx] = h;
    }
  }

  const set = finalizePbr(b, size, 2.6, true);
  pbrCache.set(key, set);
  return set;
}

/** 8. Ultra-matte directional suede / Alcantara micro-nap (roughness 0.86–0.95). */
export function alcantaraPbr(): PbrSet {
  const key = 'alcantara';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const b = allocBuffers(size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Soft velvety hand-swipe clouding + fine directional micro-nap fibers
      const swipe = tileFbm(u, v, 4, 4, 3, 173);
      const napA = tileNoise(u, v, 32, 64, 179);
      const napB = tileNoise(u, v, 64, 32, 181);
      const fuzz = hash2i(x, y, 191);

      const fiber = napA * 0.45 + napB * 0.35 + fuzz * 0.2;
      const tone = lerp(26, 48, swipe * 0.62 + fiber * 0.38);
      const rough = clamp(lerp(0.86, 0.95, 1 - swipe * 0.5 + fuzz * 0.35), 0.86, 0.95);
      const h = clamp(0.35 + fiber * 0.5 + swipe * 0.15, 0, 1);

      const idx = y * size + x;
      writeRgb(b.albedo, idx, tone * 0.96, tone * 0.98, tone * 1.04);
      writeGray(b.rough, idx, rough);
      b.height[idx] = h;
    }
  }

  const set = finalizePbr(b, size, 1.5, true);
  pbrCache.set(key, set);
  return set;
}

/** 9. Weathered circuit kerb concrete with raised transverse rumble ribs, paint wear & rubber scuffs. */
export function paintedKerbPbr(): PbrSet {
  const key = 'paintedKerb';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const ribs = 4;
  const b = allocBuffers(size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rv = fract(v * ribs);
    // Asymmetric chamfered FIA rumble rib: smooth rise, proud flat crest, crisp back drop
    const ribRamp = smoothstep(0.06, 0.34, rv) * (1 - smoothstep(0.68, 0.92, rv));

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const agg = tileFbm(u, v, 16, 16, 3, 211);
      const fine = tileNoise(u, v, 64, 64, 223);

      // Paint chipping concentrated along rib crests & worn aggregate edges
      const wearMask = smoothstep(0.56, 0.78, agg * 0.7 + ribRamp * 0.35);
      // Diagonal rubber tire scuff streaks grazing across the kerb
      const scuffWave = tileFbm(u * 1.0 + v * 0.5, v, 6, 4, 3, 227);
      const scuff = smoothstep(0.62, 0.82, scuffWave) * (0.45 + 0.55 * ribRamp);

      // Neutral light paintable concrete so vertex colors / material color multiply cleanly
      let toneR = lerp(222, 238, ribRamp * 0.5 + fine * 0.5);
      let toneG = lerp(220, 236, ribRamp * 0.5 + fine * 0.5);
      let toneB = lerp(214, 230, ribRamp * 0.5 + fine * 0.5);

      // Exposed raw concrete where paint chipped
      const raw = lerp(142, 174, fine);
      toneR = lerp(toneR, raw, wearMask * 0.55);
      toneG = lerp(toneG, raw - 2, wearMask * 0.55);
      toneB = lerp(toneB, raw - 6, wearMask * 0.55);

      // Black rubber tire-rub smears
      toneR = lerp(toneR, 58, scuff * 0.72);
      toneG = lerp(toneG, 56, scuff * 0.72);
      toneB = lerp(toneB, 55, scuff * 0.72);

      const rough = clamp(lerp(0.86, 0.66, ribRamp * 0.35 + scuff * 0.5) + (agg - 0.5) * 0.12, 0.58, 0.92);
      const h = clamp(0.2 + ribRamp * 0.64 + (agg - 0.5) * 0.12 + (fine - 0.5) * 0.06, 0, 1);

      const idx = y * size + x;
      writeRgb(b.albedo, idx, toneR, toneG, toneB);
      writeGray(b.rough, idx, rough);
      b.height[idx] = h;
    }
  }

  const set = finalizePbr(b, size, 3.2, true);
  pbrCache.set(key, set);
  return set;
}

/** 10. Cast-concrete jersey barrier with vertical formwork seams, rain weathering & tire-rub scuffs. */
export function concreteBarrierPbr(): PbrSet {
  const key = 'concreteBarrier';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const b = allocBuffers(size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Subtle horizontal concrete pour lift lines
    const liftLine = 0.5 + 0.5 * Math.sin(v * Math.PI * 12);
    // Tire-rub zone concentrated along mid-lower wheel height
    const rubBand = Math.exp(-Math.pow((v - 0.34) / 0.15, 2));
    // Rain drip staining strongest near top edge
    const topWet = smoothstep(0.55, 1.0, v);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const panelU = fract(u * 2);
      // Recessed vertical formwork joint at u = 0 and u = 0.5
      const seamDist = Math.min(panelU, 1 - panelU);
      const seam = 1 - smoothstep(0.008, 0.024, seamDist);

      // Tie-rod cone holes (2 per panel at v = 0.28 and 0.72)
      const dTie1 = Math.hypot((panelU - 0.5) * 0.5, v - 0.28);
      const dTie2 = Math.hypot((panelU - 0.5) * 0.5, v - 0.72);
      const tieHole = 1 - smoothstep(0.012, 0.02, Math.min(dTie1, dTie2));

      const macro = tileFbm(u, v, 6, 6, 3, 239);
      const micro = tileNoise(u, v, 48, 48, 241);
      const rainStreak = tileFbm(u, v, 16, 2, 3, 251);
      // A tyre leaves a long thin streak, here and there; blots would show how often the picture repeats
      const scuffNoise = tileFbm(u, v, 2, 56, 2, 257), here = smoothstep(0.42, 0.7, tileFbm(u, v, 3, 5, 2, 263));

      const rainDark = topWet * smoothstep(0.45, 0.85, rainStreak) * 0.26;
      const tireRub = rubBand * here * smoothstep(0.5, 0.78, scuffNoise) * 0.34;

      let base = lerp(152, 194, macro * 0.65 + micro * 0.25 + liftLine * 0.1);
      base *= 1 - rainDark - seam * 0.34 - tieHole * 0.42;

      const r = lerp(base + 2, 54, tireRub);
      const g = lerp(base + 1, 52, tireRub);
      const bl = lerp(base - 3, 50, tireRub);

      const rough = clamp(lerp(0.92, 0.72, tireRub * 0.85 + (1 - micro) * 0.15) + seam * 0.04, 0.66, 0.96);
      const h = clamp(
        0.65 + (macro - 0.5) * 0.14 + (micro - 0.5) * 0.08 + (liftLine - 0.5) * 0.04 - seam * 0.48 - tieHole * 0.42,
        0,
        1,
      );

      const idx = y * size + x;
      writeRgb(b.albedo, idx, r, g, bl);
      writeGray(b.rough, idx, rough);
      b.height[idx] = h;
    }
  }

  const set = finalizePbr(b, size, 2.6, true);
  pbrCache.set(key, set);
  return set;
}

/** 11. Corrugated galvanized steel Armco W-beam guardrail (with `metalnessMap`). */
export function armcoMetalPbr(): PbrSet {
  const key = 'armcoMetal';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const b = allocBuffers(size, true);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Classic horizontal Armco W-beam profile: 2 deep troughs + 3 bold rounded crests
    const wWave = 0.5 + 0.5 * Math.cos(v * Math.PI * 4);
    const edgeRoll = smoothstep(0.0, 0.07, v) * smoothstep(0.0, 0.07, 1 - v);
    const troughMask = 1 - smoothstep(0.05, 0.45, wWave);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Vertical splice lap plate near u = 0.04..0.11 with 3 bolt heads
      const spliceDist = Math.abs(u - 0.06);
      const splicePlate = 1 - smoothstep(0.025, 0.036, spliceDist);
      const spliceSeam = 1 - smoothstep(0.003, 0.01, Math.abs(u - 0.024));

      let bolt = 0;
      for (const bv of [0.16, 0.5, 0.84]) {
        const db = Math.hypot((u - 0.062) * 1.0, (v - bv) * 1.0);
        bolt = Math.max(bolt, 1 - smoothstep(0.014, 0.024, db));
      }

      // Hot-dip galvanized zinc crystalline spangle + horizontal roll streaks
      const spangle = tileWorley(u, v, 20, 20, 263, 0.9);
      const brush = tileNoise(u, v, 4, 64, 269);
      const grimeNoise = tileFbm(u, v, 8, 8, 3, 271);
      const grime = clamp(troughMask * smoothstep(0.45, 0.82, grimeNoise) * 0.72 + spliceSeam * 0.5, 0, 1);

      const zincBright = lerp(164, 214, spangle.id * 0.42 + brush * 0.33 + wWave * 0.25);
      const plateShade = lerp(1.0, 0.94, splicePlate) * lerp(1.0, 1.08, bolt);
      const r = lerp(zincBright * plateShade * 0.97, 88, grime);
      const g = lerp(zincBright * plateShade * 0.99, 86, grime);
      const bl = lerp(zincBright * plateShade * 1.03, 82, grime);

      const rough = clamp(lerp(0.28, 0.46, 1 - spangle.id * 0.55 + brush * 0.2) + grime * 0.26, 0.26, 0.72);
      const metal = clamp(lerp(0.92, 0.34, grime) - spliceSeam * 0.25, 0.22, 0.96);
      const h = clamp(
        0.18 + wWave * 0.56 * edgeRoll + splicePlate * 0.09 + bolt * 0.16 - spliceSeam * 0.14 + (spangle.id - 0.5) * 0.03,
        0,
        1,
      );

      const idx = y * size + x;
      writeRgb(b.albedo, idx, r, g, bl);
      writeGray(b.rough, idx, rough);
      writeGray(b.metal!, idx, metal);
      b.height[idx] = h;
    }
  }

  const set = finalizePbr(b, size, 3.2, true);
  pbrCache.set(key, set);
  return set;
}

/** 12. Rustic Portuguese dry-stone granite masonry blocks with deep mortar joints & mineral grain. */
export function graniteWallPbr(): PbrSet {
  const key = 'graniteWall';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const courses = 6;
  const b = allocBuffers(size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      // Gently undulating rustic stone courses
      const warpV = v + (tileNoise(u, v, 6, 6, 281) - 0.5) * 0.025;
      const cy = warpV * courses;
      const row = ((Math.floor(cy) % courses) + courses) % courses;
      const ly = fract(cy);

      const blocksInRow = 3 + (row % 2);
      const rowOffset = hash2i(row, 11, 283) * 0.7;
      const cx = (u + rowOffset) * blocksInRow + (tileNoise(u, v, 8, 8, 293) - 0.5) * 0.08;
      const col = ((Math.floor(cx) % blocksInRow) + blocksInRow) % blocksInRow;
      const lx = fract(cx);

      // Distance from mortar joint edges
      const edgeX = Math.min(lx, 1 - lx);
      const edgeY = Math.min(ly, 1 - ly);
      const jointDist = Math.min(edgeX * (courses / blocksInRow), edgeY);
      const mortarMask = 1 - smoothstep(0.035, 0.105, jointDist);
      const bevel = smoothstep(0.05, 0.22, jointDist);

      // Per-block stone identity & crystalline granite speckle
      const blockId = hash2i(col, row, 307);
      const blockWarm = hash2i(col, row, 311);
      const chip = tileFbm(u, v, 12, 12, 3, 313);
      const speckle = hash2i(x, y, 317);
      const moss = smoothstep(0.55, 0.85, tileFbm(u, v, 8, 8, 2, 331)) * smoothstep(0.28, 0.02, jointDist);

      const baseTone = lerp(112, 168, blockId) * lerp(0.86, 1.12, chip) + (speckle - 0.5) * 26;
      const warmShift = (blockWarm - 0.45) * 18;
      let r = baseTone + warmShift;
      let g = baseTone + warmShift * 0.45;
      let bl = baseTone - warmShift * 0.65;

      // Subtle olive lichen/moss tucked into damp joints
      r = lerp(r, 82, moss * 0.48);
      g = lerp(g, 96, moss * 0.48);
      bl = lerp(bl, 58, moss * 0.48);

      // Deep shadowed mortar crevices
      r = lerp(r, 56, mortarMask);
      g = lerp(g, 53, mortarMask);
      bl = lerp(bl, 47, mortarMask);

      const rough = clamp(lerp(0.8, 0.94, mortarMask * 0.7 + (1 - speckle) * 0.2 + moss * 0.15), 0.74, 0.96);
      const h = clamp(lerp(0.08, 0.58 + bevel * 0.28 + (chip - 0.5) * 0.22 + (speckle - 0.5) * 0.05, 1 - mortarMask), 0, 1);

      const idx = y * size + x;
      writeRgb(b.albedo, idx, r, g, bl);
      writeGray(b.rough, idx, rough);
      b.height[idx] = h;
    }
  }

  const set = finalizePbr(b, size, 3.8, true);
  pbrCache.set(key, set);
  return set;
}

/** 13. Weathered timber planking with organic wood-grain fibers, knots & plank seams. */
export function woodPlankPbr(): PbrSet {
  const key = 'woodPlank';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const planks = 4;
  const b = allocBuffers(size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const py = v * planks;
    const plank = Math.floor(py);
    const ly = py - plank;
    const hSeam = 1 - smoothstep(0.018, 0.052, Math.min(ly, 1 - ly));
    const plankTone = hash2i(plank, 3, 347);
    const buttPos = 0.18 + hash2i(plank, 7, 349) * 0.64;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Staggered vertical plank butt-joint
      const du = Math.min(Math.abs(u - buttPos), 1 - Math.abs(u - buttPos));
      const vSeam = 1 - smoothstep(0.004, 0.012, du);
      const seam = Math.max(hSeam, vSeam);

      // Periodic wavy growth-ring wood grain stretched along X
      const warp = tileFbm(u, v, 2, 8, 3, 353) * 0.26;
      const ring = 0.5 + 0.5 * Math.sin((ly + warp + plankTone * 3.1) * Math.PI * 10);
      const fiber = tileFbm(u, v, 4, 48, 3, 359);
      const weather = tileFbm(u, v, 4, 4, 2, 367);

      const grain = ring * 0.45 + fiber * 0.55;
      // Warm weathered timber with subtle silver-grey sun bleaching
      const warmR = lerp(104, 158, plankTone * 0.4 + grain * 0.6);
      const warmG = lerp(78, 122, plankTone * 0.4 + grain * 0.6);
      const warmB = lerp(54, 86, plankTone * 0.4 + grain * 0.6);
      const silver = lerp(118, 138, grain);
      const bleach = smoothstep(0.58, 0.9, weather) * 0.35;

      const r = lerp(lerp(warmR, silver, bleach), 34, seam * 0.85);
      const g = lerp(lerp(warmG, silver - 2, bleach), 28, seam * 0.85);
      const bl = lerp(lerp(warmB, silver - 5, bleach), 22, seam * 0.85);

      const rough = clamp(lerp(0.72, 0.92, (1 - grain) * 0.65 + seam * 0.35), 0.72, 0.94);
      const h = clamp(lerp(0.55 + grain * 0.32 + (fiber - 0.5) * 0.14, 0.06, seam), 0, 1);

      const idx = y * size + x;
      writeRgb(b.albedo, idx, r, g, bl);
      writeGray(b.rough, idx, rough);
      b.height[idx] = h;
    }
  }

  const set = finalizePbr(b, size, 2.8, true);
  pbrCache.set(key, set);
  return set;
}

/** 14. Crisp motorsport circuit tarmac aggregate with fine stone chips & bitumen binder roughness. */
export function asphaltTrackPbr(): PbrSet {
  const key = 'asphaltTrack';
  const cached = pbrCache.get(key);
  if (cached) return cached;

  const size = 256;
  const b = allocBuffers(size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      // Dual-scale crushed aggregate chips embedded in dark bitumen binder
      const coarse = tileWorley(u, v, 28, 28, 373, 0.92);
      const fine = tileWorley(u, v, 56, 56, 379, 0.92);
      const macro = tileFbm(u, v, 4, 4, 3, 383);
      const grit = hash2i(x, y, 389);

      const chipA = smoothstep(0.0, 0.24, coarse.edge);
      const chipB = smoothstep(0.0, 0.24, fine.edge);
      const chipHeight = Math.max(chipA * 0.78, chipB * 0.62);

      // Bitumen dark charcoal base + varied mineral stone chip flecks
      const binder = lerp(38, 52, macro);
      const stoneBright = lerp(64, 108, coarse.id * 0.65 + fine.id * 0.35);
      const tone = lerp(binder, stoneBright, chipHeight * 0.58) + (grit - 0.5) * 14;
      const warmStone = (coarse.id - 0.5) * 6 * chipHeight;

      // Bitumen & worn stone tops slightly smoother (0.64), porous micro-voids matte (0.88)
      const rough = clamp(lerp(0.88, 0.64, chipHeight * 0.55 + macro * 0.25) + (grit - 0.5) * 0.08, 0.62, 0.9);
      const h = clamp(0.2 + chipHeight * 0.62 + (grit - 0.5) * 0.14 + (macro - 0.5) * 0.08, 0, 1);

      const idx = y * size + x;
      writeRgb(b.albedo, idx, tone + warmStone, tone, tone + 2 - warmStone * 0.5);
      writeGray(b.rough, idx, rough);
      b.height[idx] = h;
    }
  }

  const set = finalizePbr(b, size, 2.6, true);
  pbrCache.set(key, set);
  return set;
}
