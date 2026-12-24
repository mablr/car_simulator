import { CAR_SPECS, type CarId } from '../physics/carSpec';
import { City } from './city';
import type { World } from './kit';
import { localMap } from './localMaps';
import { loadLeaves } from '../render/foliage';
import { ProvingGround } from './provingGround';

declare global {
  interface Window {
    /** Download started by index.html */
    cityFile?: Promise<Response>;
  }
}

/** The maps that come with the game. To add one, add a line here. */
export const MAPS: { id: string; name: string; defaultCar?: CarId; open(): World | Promise<World> }[] = [
  { id: 'cite', name: 'Île de la Cité', open: async () => City.open(await download(window.cityFile ?? fetch(`${import.meta.env.BASE_URL}maps/cite.bin`)), 'Île de la Cité') },
  { id: 'copacabana', name: 'Copacabana, Rio de Janeiro', open: async () => City.open(await download(fetch(`${import.meta.env.BASE_URL}maps/copacabana.bin`)), 'Copacabana, Rio de Janeiro') },
  { id: 'portugal', name: 'Rally de Portugal — Fafe', defaultCar: 'quattro', open: async () => City.open(await download(fetch(`${import.meta.env.BASE_URL}maps/portugal.bin`)), 'Rally de Portugal — Fafe') },
  { id: 'test', name: 'Test track', open: () => loadLeaves().then(() => new ProvingGround()) },
];

/** The player's own maps have a number, so their names never show up in an address. */
export const localId = (key: number) => `local-${key}`;

async function download(request: Promise<Response>) {
  const file = await request;
  if (!file.ok) throw new Error(`Map not found (${file.status})`);
  return file.blob();
}

/** Which map the address asks for: ?map=test, ?map=local-3, otherwise the first */
export function chosenMap() {
  const id = new URLSearchParams(location.search).get('map') ?? '';
  return /^local-\d+$/.test(id) || MAPS.some((m) => m.id === id) ? id : MAPS[0].id;
}

/** The car a map opens with when no ?car= query override is present */
export function defaultCarForMap(mapId: string): CarId {
  return MAPS.find((m) => m.id === mapId)?.defaultCar ?? 'a110';
}

/** Which car the address asks for: ?car=quattro, ?car=a110, otherwise the map's default */
export function chosenCar(mapId: string): CarId {
  const search = typeof location !== 'undefined' ? location.search : '';
  const id = new URLSearchParams(search).get('car') ?? '';
  return Object.prototype.hasOwnProperty.call(CAR_SPECS, id) ? (id as CarId) : defaultCarForMap(mapId);
}

/** `ready` is told the name just before the work begins, and may take a moment to show it */
export async function openMap(id: string, ready: (name: string) => Promise<void>): Promise<World> {
  const own = MAPS.find((m) => m.id === id);
  if (own) {
    await ready(own.name);
    return own.open();
  }
  const map = await localMap(Number(id.slice('local-'.length)));
  if (!map) throw new Error('It is not stored in this browser.');
  await ready(map.name);
  return City.open(new Blob([map.data]), map.name);
}
