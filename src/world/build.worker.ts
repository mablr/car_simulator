import { build, type Carmap } from './carmap';
import { encode } from './cityFile';

/** Works out a map away from the page, which goes on running meanwhile */
self.onmessage = ({ data }: MessageEvent<Carmap>) => {
  try {
    const map = build(data);
    postMessage({ name: map.name, packed: JSON.stringify(encode(map)) });
  } catch (e) {
    postMessage({ problem: e instanceof Error ? e.message : String(e) });
  }
};
