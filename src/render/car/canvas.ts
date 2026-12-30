import * as THREE from 'three';
import { bakeNormalFromCanvas } from '../pbrTextures';

type Rgba = readonly [number, number, number, number];

/** A plain 2 x 2 texture, for tests in Node where nothing can be drawn */
function plain(rgba: Rgba, linear: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([...rgba, ...rgba, ...rgba, ...rgba]), 2, 2, THREE.RGBAFormat);
  tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** A drawn texture; one flat colour where there is no canvas */
export function canvasTexture(
  width: number,
  height: number,
  fallback: Rgba,
  draw: (ctx: CanvasRenderingContext2D) => void,
  { linear = false, anisotropy = 8 }: { linear?: boolean; anisotropy?: number } = {},
): THREE.Texture {
  if (typeof document === 'undefined') return plain(fallback, linear);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return plain(fallback, linear);
  draw(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

/** The same with its flat colour as one number */
export const safeCanvasTexture = (
  width: number,
  height: number,
  hex: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  anisotropy = 8,
  linear = false,
) => canvasTexture(width, height, [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255, 255], draw, { linear, anisotropy });

/** Node-safe grayscale relief canvas -> OpenGL tangent-space normal map via `bakeNormalFromCanvas`. */
export function safeNormalFromCanvas(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  strength = 2.4,
  wrap = false,
): THREE.Texture {
  if (typeof document === 'undefined') {
    return bakeNormalFromCanvas(null as unknown as HTMLCanvasElement, strength, wrap);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return bakeNormalFromCanvas(canvas, strength, wrap);
  draw(ctx);
  return bakeNormalFromCanvas(canvas, strength, wrap);
}

/** Clones a cached texture handle with independent tiling so shared `pbrTextures` cache stays pristine. */
export function cloneTiledTexture(src: THREE.Texture, repeatX: number, repeatY: number): THREE.Texture {
  const tex = src.clone();
  tex.colorSpace = src.colorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = src.minFilter;
  tex.magFilter = src.magFilter;
  tex.generateMipmaps = src.generateMipmaps;
  tex.anisotropy = src.anisotropy;
  tex.repeat.set(repeatX, repeatY);
  tex.needsUpdate = true;
  return tex;
}

export function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  font: string,
  color: string,
  x: number,
  y: number,
  maxWidth?: number,
) {
  ctx.fillStyle = color;
  ctx.font = `${font} "Helvetica Neue", Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y, maxWidth);
}
