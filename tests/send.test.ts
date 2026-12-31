import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { meetPrograms, sendLess } from '../src/render/send';

const FLOAT = 0x1406, VEC2 = 0x8b50, VEC3 = 0x8b51, VEC4 = 0x8b52, MAT4 = 0x8b5c, SAMPLER = 0x8b5e;
type Slot = { id: string; type: number; size?: number; addr?: string; seq?: Slot[]; setValue: (...a: unknown[]) => void };

/** A program with these slots as three.js hands it over, and what arrives at the graphics chip */
function program(slots: Slot[], renderer = { info: { programs: [] as unknown[] } }) {
  const sent: string[] = [], units: string[] = [];
  const gl = new Proxy({}, { get: (_, name) => (at: string, ...what: unknown[]) => { sent.push(`${String(name)} ${at} ${what.map((w) => (ArrayBuffer.isView(w) ? [...(w as Float32Array)].join(',') : w)).join(' ')}`); } });
  const textures = { next: 0, setTextureUnits(n: number) { this.next = n; }, allocateTextureUnit() { return this.next++; } };
  sendLess(renderer as unknown as THREE.WebGLRenderer);
  renderer.info.programs.push({ getUniforms: () => ({ seq: slots }) });
  const seq = () => (renderer.info.programs.at(-1) as { getUniforms(): { seq: Slot[] } }).getUniforms().seq;
  const give = (values: Record<string, unknown>, from = seq()) => { for (const s of from) if (s.id in values) s.setValue(gl, values[s.id], textures); return sent.splice(0); };
  return { give, gl, units, seq, renderer };
}
const slot = (id: string, type: number, size?: number): Slot => ({ id, type, size, addr: id, setValue() { throw new Error(`${id} is still told by three.js`); } });
const sampler = (id: string, units: Record<string, number>, size?: number): Slot => ({ id, type: SAMPLER, size, setValue: (_gl, _v, textures) => { for (let i = 0; i < (size ?? 1); i++) units[i ? `${id}${i}` : id] = (textures as { allocateTextureUnit(): number }).allocateTextureUnit(); } });

describe('what a program is told', () => {
  it('hears of lists only when something in them has changed', () => {
    const { give } = program([slot('plan', VEC4, 2), slot('lamps', VEC4, 2), slot('spots', VEC3, 2), slot('shade', MAT4, 1)]);
    const plan = new Float32Array([0.1, 1, 2, 3, 4, 5, 6, 7]), lamps = [new THREE.Vector4(1, 2, 3, 4), new THREE.Vector4()], spots = [new THREE.Vector3(1, 0.3, 2), new THREE.Vector3()], shade = [new THREE.Matrix4().makeRotationX(0.3)];
    const all = { plan, lamps, spots, shade };
    expect(give(all)).toHaveLength(4);
    expect(give(all)).toEqual([]);
    lamps[1].w = 5;
    expect(give(all)).toEqual(['uniform4fv lamps 1,2,3,4,0,0,0,5']);
    plan[7] = 8;
    spots[0].y = 0.5;
    expect(give(all)).toEqual([`uniform4fv plan ${[...plan]}`, 'uniform3fv spots 1,0.5,2,0,0,0']);
    shade[0].elements[12] = 7;
    expect(give(all)[0]).toMatch(/^uniformMatrix4fv shade false .*,7,0,0,1$/);
  });

  it('takes numbers, vectors, colours and plain lists of numbers', () => {
    const { give } = program([slot('one', FLOAT), slot('two', VEC2), slot('point', VEC3), slot('tint', VEC3), slot('box', VEC4), slot('row', FLOAT, 3), slot('flat', VEC3)]);
    const all = { one: 0.1, two: new THREE.Vector2(1, 2), point: new THREE.Vector3(0, 0, 0), tint: new THREE.Color(0.25, 0.5, 1), box: new THREE.Vector4(1, 2, 3, 4), row: [1, 2, 3], flat: [4, 5, 6] };
    expect(give(all)).toEqual([`uniform1f one ${Math.fround(0.1)}`, 'uniform2f two 1 2', 'uniform3f point 0 0 0', 'uniform3f tint 0.25 0.5 1', 'uniform4f box 1 2 3 4', 'uniform1fv row 1,2,3', 'uniform3f flat 4 5 6']);
    expect(give(all)).toEqual([]);
    all.tint.g = 0.75;
    all.row[2] = 4;
    expect(give(all)).toEqual(['uniform3f tint 0.25 0.75 1', 'uniform1fv row 1,2,4']);
  });

  it('fills up with nothing what a short list leaves open', () => {
    const { give } = program([slot('few', FLOAT, 4)]);
    expect(give({ few: new Float32Array([1, 2]) })).toEqual(['uniform1fv few 1,2,0,0']);
    expect(give({ few: [1, 3] })).toEqual(['uniform1fv few 1,3,0,0']);
  });

  it('reaches into the parts of a lamp', () => {
    const colour = slot('color', VEC3), seen: string[] = [];
    const { give, gl, seq } = program([{ id: 'lights', type: 0, seq: [colour], setValue() {} }]);
    seq();
    colour.setValue({ ...gl, uniform3f: (_: string, r: number) => seen.push(`${r}`) }, new THREE.Color(1, 1, 1));
    colour.setValue({ ...gl, uniform3f: (_: string, r: number) => seen.push(`${r}`) }, new THREE.Color(1, 1, 1));
    expect(seen).toEqual(['1']);
    expect(give({})).toEqual([]);
  });

  it('gives a texture the same place in every program, and no two the same', () => {
    const a: Record<string, number> = {}, b: Record<string, number> = {};
    const first = program([sampler('uMine', a), sampler('envMap', a), sampler('map', a), sampler('uLampMap', a)]);
    first.give({ uMine: 1, envMap: 1, map: 1, uLampMap: 1 });
    const second = program([sampler('uLampMap', b), sampler('directionalShadowMap', b, 1), sampler('uPair', b, 2), sampler('map', b), sampler('uOther', b)], first.renderer);
    second.give({ uLampMap: 1, directionalShadowMap: 1, uPair: 1, map: 1, uOther: 1 });
    expect([a.uLampMap, a.map]).toEqual([b.uLampMap, b.map]);
    for (const units of [a, b]) {
      const places = Object.values(units);
      expect(new Set(places).size).toBe(places.length);
      expect(Math.max(...places)).toBeLessThan(16);
    }
  });

  it('leaves a program alone that has more textures than there are places', () => {
    const units: Record<string, number> = {};
    const { give } = program([sampler('uMany', units, 12), sampler('uMore', units, 6)]);
    give({ uMany: 1 });
    expect(units.uMany).toBe(0);
  });

  it('asks every program for its inputs before the drive, also those nothing has used', () => {
    const renderer = { info: { programs: [] as unknown[] } }, asked: string[] = [];
    sendLess(renderer as unknown as THREE.WebGLRenderer);
    for (const name of ['road', 'fence']) renderer.info.programs.push({ getUniforms: () => { asked.push(name); return { seq: [] }; }, getAttributes: () => { asked.push(`${name}'s points`); } });
    expect(asked).toEqual([]);
    expect(meetPrograms(renderer as unknown as THREE.WebGLRenderer)).toBe(2);
    expect(asked).toEqual(['road', "road's points", 'fence', "fence's points"]);
  });
});
