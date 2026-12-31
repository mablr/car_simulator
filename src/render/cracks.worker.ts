import { drawnCracks, type Star } from './cracks';

/** Draws the cracks of a windscreen away from the game: hundreds of strokes on millions of dots, in the very picture of a crash */
export interface CrackJob { box: [number, number, number, number]; width: number; height: number; stars: Star[] }

const post = postMessage as (answer: Uint8Array<ArrayBuffer>, transfer: Transferable[]) => void;
let ctx: OffscreenCanvasRenderingContext2D | undefined;

onmessage = ({ data: { box, width, height, stars } }: MessageEvent<CrackJob>) => {
  if (ctx?.canvas.width !== width || ctx.canvas.height !== height) ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  const data = drawnCracks(ctx, box, width, height, stars);
  post(data, [data.buffer]);
};
