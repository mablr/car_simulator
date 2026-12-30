import { expect, it } from 'vitest';
import { CAR_SPECS } from '../src/physics/carSpec';
import { measure } from './runs';

// @ts-ignore no Node types in this browser project
const { readFileSync, writeFileSync } = await import('node:fs');
// @ts-ignore
const record = !!process.env.RECORD;

/**
 * How every car drives today, kept in runs.json. A change to the physics that moves a number has to say so:
 * RECORD=1 npx vitest run tests/regression.test.ts writes the new table, and the diff shows what became of each car.
 */
const FILE = new URL('./runs.json', import.meta.url);
type Table = Record<string, Record<string, number | null>>;

it('every car still drives the way it was last recorded', { timeout: 120000 }, () => {
  const now: Table = {};
  for (const [id, spec] of Object.entries(CAR_SPECS)) {
    // `null` for what a car cannot do at all, such as a quarter mile in slicks on gravel
    now[id] = Object.fromEntries(Object.entries(measure(spec)).map(([k, v]) => [k, Number.isFinite(v) ? +v.toPrecision(4) : null]));
  }
  if (record) writeFileSync(FILE, `${JSON.stringify(now, null, 1)}\n`);
  const before = JSON.parse(readFileSync(FILE, 'utf8')) as Table;
  const moved: string[] = [];
  for (const id in now) for (const k in now[id]) {
    const a = before[id]?.[k], b = now[id][k];
    // The end of a lap adds up everything before it, so allow it some metres
    const slack = k.startsWith('lap') || k.startsWith('gravelLap') ? 0.02 : 0.005;
    if (a === b) continue;
    if (a == null || b == null || Math.abs(a - b) > slack * Math.abs(a) + 1e-3) moved.push(`${id} ${k}: ${a} -> ${b}`);
  }
  expect(moved).toEqual([]);
});
