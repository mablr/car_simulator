import type { SpaRaceSession } from './multiplayer/spaMultiplayer';
import type { CarId } from './physics/carSpec';
import { loadCarKit } from './render/car/kits';
import { chosenCar, chosenMap } from './world/catalog';

/** Fetch the game and what this car is made of, side by side */
export const fetchGame = (car: CarId) => Promise.all([import('./game'), loadCarKit(car)]);

/** Drive: what the address asks for, or a race with others */
export async function start(session?: SpaRaceSession) {
  const [{ startGame }] = await fetchGame(session ? session.car : chosenCar(chosenMap()));
  return startGame(session);
}
