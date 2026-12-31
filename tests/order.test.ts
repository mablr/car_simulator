import { describe, expect, it } from 'vitest';
import { farFirst, nearAndAlike, type RenderItem, sortDraws } from '../src/render/order';

let ids = 0;
const item = (z: number, made: number, more: Partial<RenderItem> = {}): RenderItem => ({ groupOrder: 0, renderOrder: 0, z, id: ids++, material: { id: made }, materialVariant: 0, ...more });
/** How often another material comes up */
const changes = (list: RenderItem[]) => list.filter((it, i) => i && it.material.id !== list[i - 1].material.id).length;

describe('the order things are drawn in', () => {
  it('keeps what is made of the same together, among things about as far away', () => {
    // Trunks, leaves and stones in turn, from 100 to 129 m
    const list = Array.from({ length: 30 }, (_, i) => item(100 + i, i % 3));
    expect(changes([...list].sort((a, b) => a.z - b.z))).toBe(29);
    expect(changes([...list].sort(nearAndAlike))).toBeLessThanOrEqual(5);
  });

  it('hardly ever changes the material within a band, and still draws what is near before what it hides', () => {
    const list = Array.from({ length: 240 }, (_, i) => item(((i * 7919) % 4001) / 4, (i * 31) % 20)), before = changes([...list].sort((a, b) => a.z - b.z));
    list.sort(nearAndAlike);
    expect(before).toBeGreaterThan(200);
    // Five bands beyond arm's length, and no material comes twice in any
    expect(changes(list)).toBeLessThan(5 * 20);
    for (const edge of [3, 12, 30, 100, 400]) {
      const last = list.reduce((at, a, i) => (a.z < edge ? i : at), -1);
      expect(last).toBeLessThan(list.findIndex((a) => a.z >= edge));
    }
  });

  it('goes strictly by distance at arm\'s length: the parts of the car around the driver hide one another', () => {
    const list = Array.from({ length: 30 }, (_, i) => item(((i * 7) % 30) / 10, i % 3)).sort(nearAndAlike);
    expect(list.map((a) => a.z)).toEqual(Array.from({ length: 30 }, (_, i) => i / 10));
  });

  it('does not take a field for the nearest thing of all because its middle is behind the camera', () => {
    const field = item(-2500, 1), wall = item(-20, 2), car = item(5, 3), house = item(60, 1);
    expect([field, house, wall, car].sort(nearAndAlike)).toEqual([car, wall, house, field]);
  });

  it('is the same whichever way one asks, and does not lose its way behind the eye or at the end of the world', () => {
    const list = [-40, -0.1, 0, 0.5, 1, 3, 3, 90, 8e3, 7e4, 1e6, 1e9].flatMap((z) => [item(z, 1), item(z, 2), item(z, 2, { materialVariant: 1 })]);
    const sorted = [...list].sort(nearAndAlike);
    expect([...list].reverse().sort(nearAndAlike)).toEqual(sorted);
    sorted.forEach((a, i) => sorted.forEach((b, k) => expect(Math.sign(nearAndAlike(a, b))).toBe(Math.sign(i - k))));
    expect(sorted.at(-1)!.z).toBe(1e9);
  });

  it('leaves alone what was given a place, and what shows through goes from the back to the metre', () => {
    const sky = item(1, 1, { renderOrder: 100 }), wall = item(500, 2), decal = item(3, 1, { renderOrder: 1 });
    expect([sky, decal, wall].sort(nearAndAlike)).toEqual([wall, decal, sky]);
    const panes = [item(10, 1), item(11, 2), item(10.5, 1), item(12, 2)];
    expect(panes.sort(farFirst).map((p) => p.z)).toEqual([12, 11, 10.5, 10]);
  });

  it('is what the renderer is told', () => {
    const told: unknown[] = [];
    sortDraws({ setOpaqueSort: (f: unknown) => told.push(f), setTransparentSort: (f: unknown) => told.push(f) } as never);
    expect(told).toEqual([nearAndAlike, farFirst]);
  });
});
