import type { CarId } from '../physics/carSpec';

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
