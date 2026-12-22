import { build, type Carmap } from './carmap';
import { encode } from './cityFile';

type WorkerInput = Carmap | { buffer: ArrayBuffer; gzipped?: boolean };

const workerPost = self.postMessage.bind(self) as (message: unknown, transfer?: Transferable[]) => void;

/** Works out a map away from the page, transferring compressed ArrayBuffer back zero-copy */
self.onmessage = async ({ data }: MessageEvent<WorkerInput>) => {
  try {
    let source: Carmap;
    if (data && typeof data === 'object' && 'buffer' in data && data.buffer instanceof ArrayBuffer) {
      let jsonText: string;
      if (data.gzipped) {
        jsonText = await new Response(new Blob([data.buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
      } else {
        jsonText = new TextDecoder().decode(data.buffer);
      }
      source = JSON.parse(jsonText) as Carmap;
    } else {
      source = data as Carmap;
    }
    const map = build(source);
    const json = JSON.stringify(encode(map));
    if (typeof CompressionStream !== 'undefined') {
      const compressed = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      workerPost({ name: map.name, data: compressed, gzipped: true }, [compressed]);
    } else {
      const encoded = new TextEncoder().encode(json).buffer;
      workerPost({ name: map.name, data: encoded, gzipped: false }, [encoded]);
    }
  } catch (e) {
    workerPost({ problem: e instanceof Error ? e.message : String(e) });
  }
};
