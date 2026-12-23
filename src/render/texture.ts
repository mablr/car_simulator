import * as THREE from 'three';

/** A texture drawn in code; the game has no image files. */
export function drawn(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void, anisotropy = 8) {
  if (typeof document === 'undefined') {
    const stub = { width, height } as unknown as HTMLCanvasElement;
    const t = new THREE.CanvasTexture(stub);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = anisotropy;
    return t;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

/** One line of centred text */
export function lettering(ctx: CanvasRenderingContext2D, text: string, font: string, color: string, x: number, y: number, background?: string, maxWidth?: number) {
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  ctx.fillStyle = color;
  ctx.font = `${font} "Helvetica Neue", Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y, maxWidth);
}
