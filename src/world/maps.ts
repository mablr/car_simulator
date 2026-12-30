import { asset } from '../assets';
import { MAPS } from './catalog';
import { City } from './city';
import type { World } from './kit';
import { localMap } from './localMaps';
import { loadLeaves } from '../render/foliage';
import { ProvingGround } from './provingGround';

export { chosenCar, chosenMap } from './catalog';

declare global {
  interface Window {
    /** Download started by index.html */
    cityFile?: Promise<Response>;
  }
}

/** How each map of the game opens */
const file = (id: string, name: string, request = () => fetch(asset(`maps/${id}.bin`))) => async () => City.open(await download(request()), name);
const OPEN: Record<string, () => World | Promise<World>> = {
  ...Object.fromEntries(MAPS.map(({ id, name }) => [id, file(id, name)])),
  cite: file('cite', MAPS[0].name, () => window.cityFile ?? fetch(asset('maps/cite.bin'))),
  test: () => loadLeaves().then(() => new ProvingGround()),
};

async function download(request: Promise<Response>) {
  const file = await request;
  if (!file.ok) throw new Error(`Map not found (${file.status})`);
  return file.blob();
}

/** `ready` is told the name just before the work begins, and may take a moment to show it */
export async function openMap(id: string, ready: (name: string) => Promise<void>): Promise<World> {
  const own = MAPS.find((m) => m.id === id);
  if (own) {
    await ready(own.name);
    return OPEN[id]();
  }
  const map = await localMap(Number(id.slice('local-'.length)));
  if (!map) throw new Error('It is not stored in this browser.');
  await ready(map.name);
  return City.open(new Blob([map.data]), map.name);
}
