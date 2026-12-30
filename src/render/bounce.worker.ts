import { Field, type FieldOptions, LEVELS, type Lit, type Patch, type Shape } from './bounceField';

/** What the page asks for, any of these at a time */
export interface Order {
  open?: FieldOptions;
  lamps?: (readonly [x: number, z: number])[];
  crowns?: Float32Array;
  shape?: Shape;
  /** Forget that one */
  drop?: number;
  light?: Lit;
  /** Go there. `trip` comes back with the answer. */
  to?: [x: number, z: number];
  trip?: number;
}
/** A part that is ready, or word that all of a grid is, around `middle`. `all`: and that there is nothing left to do */
export type Reply = Patch | { level: number; middle: [number, number]; trip: number; all: boolean };

const scope = self as unknown as { onmessage: (e: { data: Order }) => void; postMessage(reply: Reply, transfer?: Transferable[]): void };
let field: Field | undefined;
let going = false, trip = 0;
const told = LEVELS.map(() => '');

scope.onmessage = ({ data }) => {
  if (data.open) field = new Field(data.open);
  if (!field) return;
  if (data.lamps) field.hang(data.lamps);
  if (data.crowns) field.shapes.plant(data.crowns);
  if (data.shape) field.shapes.add(data.shape);
  if (data.drop !== undefined) field.shapes.drop(data.drop);
  if (data.light) field.lit(data.light);
  if (data.to) { field.centre(...data.to); trip = data.trip!; told.fill(''); }
  if ((data.to || data.light) && !going && trip) { going = true; next(); }
};

/** A few milliseconds at a time, so that word of where the eye has got to is heard in between */
const { port1, port2 } = new MessageChannel();
port1.onmessage = work;
const next = () => port2.postMessage(0);
function work() {
  const until = performance.now() + 8;
  let more = true;
  while (more && performance.now() < until) {
    const done = field!.work();
    if (typeof done === 'object') scope.postMessage(done, [done.data.buffer as ArrayBuffer]);
    more = done !== false;
    LEVELS.forEach((_, level) => {
      const middle = field!.ready(level);
      if (!middle) return;
      const word = `${middle} ${trip} ${!more}`;
      if (told[level] !== word && (told[level] = word)) scope.postMessage({ level, middle, trip, all: !more });
    });
  }
  going = more;
  if (more) next();
}
