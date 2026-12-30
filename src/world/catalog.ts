import { CAR_SPECS, type CarId } from '../physics/carSpec';

/** The maps that come with the game. To add one, add it here and say in maps.ts how it opens. */
export const MAPS: { id: string; name: string; place: string; defaultCar?: CarId }[] = [
  { id: 'cite', name: 'Île de la Cité', place: 'Paris' },
  { id: 'copacabana', name: 'Copacabana, Rio de Janeiro', place: 'Rio de Janeiro' },
  { id: 'portugal', name: 'Rally de Portugal — Fafe', place: 'Gravel stage, Fafe', defaultCar: 'quattro' },
  { id: 'spa', name: 'Circuit de Spa-Francorchamps', place: 'Ardennes, Belgium', defaultCar: 'rb19' },
  { id: 'test', name: 'Test track', place: 'Room to crash' },
];

/** The player's own maps have a number, so their names never show up in an address. */
export const localId = (key: number) => `local-${key}`;

/** The car a map opens with when none is asked for */
export function defaultCarForMap(mapId: string): CarId {
  return MAPS.find((m) => m.id === mapId)?.defaultCar ?? 'a110';
}

/** Which map the address asks for: ?map=test, ?map=local-3, otherwise the first */
export function chosenMap() {
  const id = new URLSearchParams(location.search).get('map') ?? '';
  return /^local-\d+$/.test(id) || MAPS.some((m) => m.id === id) ? id : MAPS[0].id;
}

/** Which car the address asks for: ?car=quattro, ?car=a110, otherwise the map's default */
export function chosenCar(mapId: string): CarId {
  const search = typeof location !== 'undefined' ? location.search : '';
  const id = new URLSearchParams(search).get('car') ?? '';
  return Object.prototype.hasOwnProperty.call(CAR_SPECS, id) ? (id as CarId) : defaultCarForMap(mapId);
}

/** Two maps have scenery of their own, by the name of the map: also when the player has added it as a file */
export const isPortugalMap = (name = '') => /portugal|fafe/i.test(name);
export const isSpaMap = (name = '') => /\bspa\b|francorchamps/i.test(name);
