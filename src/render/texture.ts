import * as THREE from 'three';

/** A texture drawn in code */
export function drawn(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void, anisotropy = 8) {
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

/** Pressed straw, seen from close by. @param strings around the bale, or else just tangled */
export function paintStraw(ctx: CanvasRenderingContext2D, strings = true) {
  ctx.fillStyle = '#b99345';
  ctx.fillRect(0, 0, 512, 512);
  let s = 0x51a7c3d1;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  const palette = ['#cfb05f', '#dfc477', '#a88138', '#8d6a2b', '#c6a250', '#e6cf88'];
  ctx.lineCap = 'round';
  for (let i = 0; i < 4200; i++) {
    const [x, y, len] = [rand() * 512, rand() * 512, 14 + rand() * 34];
    // Mostly level in a bale, as it is pressed in layers
    const ang = (rand() - 0.5) * (strings ? 0.42 : 1.6);
    ctx.strokeStyle = palette[Math.floor(rand() * palette.length)];
    ctx.lineWidth = 1.2 + rand() * 2.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    ctx.stroke();
  }
  if (!strings) return;
  // Two weathered sisal twine bindings across the bale
  ctx.fillStyle = '#5a4326';
  ctx.fillRect(128, 0, 12, 512);
  ctx.fillRect(372, 0, 12, 512);
}
