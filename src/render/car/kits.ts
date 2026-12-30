import { CAR_SPECS, type CarId, isF1Car } from '../../physics/carSpec';

/**
 * The models of the cars that are not always there: a hundred kilobytes each, fetched only
 * for a game that needs it. `loadCarKit` before the game starts; then a car can be put together without waiting.
 */
type F1Kit = typeof import('../f12023Models') & typeof import('../rb19Interior');
type QuattroKit = typeof import('../quattroModel') & typeof import('../quattroInterior');

let f1: F1Kit | undefined;
let quattro: QuattroKit | undefined;

/** Fetch what this car is built from. All Formula 1 cars share one kit; the Alpine comes with the game. */
export async function loadCarKit(id: CarId): Promise<void> {
  if (isF1Car(CAR_SPECS[id])) {
    const [model, interior] = await Promise.all([import('../f12023Models'), import('../rb19Interior')]);
    f1 = { ...model, ...interior };
  } else if (id === 'quattro') {
    const [model, interior] = await Promise.all([import('../quattroModel'), import('../quattroInterior')]);
    quattro = { ...model, ...interior };
  }
}

const ready = <T>(kit: T | undefined, name: string): T => {
  if (!kit) throw new Error(`loadCarKit first: the ${name} is not there yet`);
  return kit;
};
export const f1Kit = () => ready(f1, 'Formula 1 car');
export const quattroKit = () => ready(quattro, 'quattro');
