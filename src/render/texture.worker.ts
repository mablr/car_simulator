import { BlockEncoder, type Packed, type Packing } from './blockEncoder';

/** Fetches, decodes and packs pictures away from the game, with a drawing context of its own. The game only gets finished blocks. */
export interface Job {
  id: number;
  packing: Packing;
  /** One of these three */
  url?: string;
  bitmap?: ImageBitmap;
  data?: { data: Uint8Array<ArrayBuffer>; width: number; height: number };
}
export type Answer = { ready: boolean } | ({ id: number } & (Packed | { error: string }));

const post = postMessage as (answer: Answer, transfer?: Transferable[]) => void;
let encoder: BlockEncoder | undefined;
/** One at a time on the card; fetching and decoding run ahead */
let last: Promise<unknown> = Promise.resolve();

async function decode({ url }: Job) {
  const answer = await fetch(url!);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  return createImageBitmap(await answer.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

onmessage = ({ data: job }: MessageEvent<Job | { software: boolean }>) => {
  if ('software' in job) {
    // Drawing in software, packing takes seconds and saves nothing
    const gl = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('webgl2', { failIfMajorPerformanceCaveat: !job.software, antialias: false, depth: false });
    const names = gl?.getExtension('WEBGL_debug_renderer_info');
    const slow = !!names && /swiftshader|llvmpipe|software|basic render/i.test(String(gl!.getParameter(names.UNMASKED_RENDERER_WEBGL)));
    if (gl && (job.software || !slow)) encoder = new BlockEncoder(gl);
    post({ ready: !!encoder });
    return;
  }
  const image = job.bitmap ?? job.data ?? decode(job);
  if (image instanceof Promise) image.catch(() => { /* told below */ });
  last = last.then(async () => {
    try {
      const picture = await image;
      const packed = await encoder!.pack(picture, job.packing);
      if ('close' in picture) picture.close();
      post({ id: job.id, ...packed }, packed.levels.map((l) => l.data.buffer as ArrayBuffer));
    } catch (e) {
      post({ id: job.id, error: String(e) });
    }
  });
};
