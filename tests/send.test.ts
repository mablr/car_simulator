import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { nearAndAlike } from '../src/render/order';
import { meetPrograms, sameForAll, sendLess } from '../src/render/send';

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

  /** Goes through materials as three.js does: each has a list of its own, with what it holds */
  function studio() {
    const sent: string[] = [], looked: string[] = [], kept = new Map<object, Record<string, unknown>>();
    const gl = { uniform1f: (at: string, v: number) => { sent.push(`${at} ${v}`); }, uniform3f: (at: string, ...v: number[]) => { sent.push(`${at} ${v}`); }, uniform4fv: (at: string, v: Float32Array) => { sent.push(`${at} ${[...v]}`); } };
    const textures = { setTextureUnits() {} };
    const state = { bindTexture: (_kind: number, t: { name: string }, at: number) => { sent.push(`${t.name} at ${at - 0x84c0}`); } };
    type Upload = (material: { id: number }) => void;
    let scene: ((draw: Upload) => void) | undefined;
    const renderer = {
      info: { programs: [] as { id: number; getUniforms(): { seq: Slot[] } }[] }, state, properties: { get: (m: object) => kept.get(m)! },
      render() { scene!((m) => renderer.renderBufferDirect(0, 0, 0, m)); },
      renderBufferDirect(_c: unknown, _s: unknown, _g: unknown, material: { id: number }) {
        const k = kept.get(material)! as { uniformsList?: Slot[]; uniforms: Record<string, { value: unknown }>; currentProgram: { getUniforms(): { seq: Slot[] } } };
        k.uniformsList ??= k.currentProgram.getUniforms().seq.filter((s) => s.id in k.uniforms);
        for (const s of k.uniformsList) s.setValue(gl, k.uniforms[s.id].value, textures);
      },
    };
    sendLess(renderer as unknown as THREE.WebGLRenderer);
    let ids = 0;
    const look = (s: Slot) => { const set = s.setValue; s.setValue = function (...a) { looked.push(s.id); set.apply(this, a); }; return s; };
    return {
      renderer, sent, looked, kept,
      /** Pictures are bound by way of the renderer, at the place it was told */
      picture: (id: string): Slot => ({ id, type: SAMPLER, setValue(this: Slot & { place: number }, _gl, v) { if (v) renderer.state.bindTexture(0, v as { name: string }, 0x84c0 + this.place); } }),
      program(slots: Slot[]) { const p = { id: ids++, getUniforms: () => ({ seq: slots }) }; renderer.info.programs.push(p); p.getUniforms().seq.forEach(look); return p; },
      material(currentProgram: object, uniforms: Record<string, unknown>) { const m = { id: ids++ }; kept.set(m, { currentProgram, uniforms }); return m; },
      draw(f: (draw: Upload) => void) { sent.length = looked.length = 0; scene = f; renderer.render(); return sent.splice(0); },
    };
  }

  it('looks once a picture at what is the same for all, and at the rest for each material', () => {
    const { program, material, draw, looked } = studio(), rain = { value: 0.25 }, plan = new Float32Array(4).fill(1);
    sameForAll({ rain }, { plan: { value: plan } });
    const one = program([slot('uRain', FLOAT), slot('uTint', VEC3), slot('uPlan', VEC4, 1)]);
    // three.js copies what holds the list, but not the list
    const make = (r: number) => material(one, { uRain: rain, uTint: { value: new THREE.Color(r, 0, 0) }, uPlan: { value: plan } });
    const all = [make(0.25), make(0.5), make(0.75)], picture = (draws: (m: { id: number }) => void) => { for (const m of all) draws(m); };
    expect(draw(picture)).toEqual(['uRain 0.25', 'uTint 0.25,0,0', 'uPlan 1,1,1,1', 'uTint 0.5,0,0', 'uTint 0.75,0,0']);
    draw(picture);
    expect(draw(picture)).toEqual(['uTint 0.25,0,0', 'uTint 0.5,0,0', 'uTint 0.75,0,0']);
    expect(looked.filter((l) => l === 'uTint')).toHaveLength(3);
    expect(looked.filter((l) => l !== 'uTint')).toEqual(['uRain', 'uPlan']);
    rain.value = 0.5;
    plan[2] = 7;
    expect(draw(picture)).toEqual(['uRain 0.5', 'uPlan 1,1,7,1', 'uTint 0.25,0,0', 'uTint 0.5,0,0', 'uTint 0.75,0,0']);
  });

  it('notices what is changed between pictures, for draws that belong to none', () => {
    const { program, material, draw, renderer, sent } = studio(), rain = { value: 0 };
    sameForAll({ rain });
    const pass = material(program([slot('uRain', FLOAT)]), { uRain: rain });
    for (let i = 0; i < 3; i++) draw((d) => d(pass));
    for (const v of [1, 2]) { rain.value = v; renderer.renderBufferDirect(0, 0, 0, pass); }
    expect(sent).toEqual(['uRain 1', 'uRain 2']);
  });

  it('tells it again when a material of the same program had a value of its own', () => {
    const { program, material, draw } = studio(), rain = { value: 1 };
    sameForAll({ rain });
    const one = program([slot('uRain', FLOAT)]), plain = material(one, { uRain: rain }), dry = material(one, { uRain: { value: 0 } });
    for (let i = 0; i < 3; i++) expect(draw((d) => { d(plain); d(dry); d(plain); d(dry); })).toEqual(['uRain 1', 'uRain 0', 'uRain 1', 'uRain 0']);
  });

  it('puts a texture in its place once a picture, and again when another one was there or it has changed', () => {
    const { program, material, draw, picture, renderer } = studio(), noise = { name: 'noise', version: 1 }, sand = { name: 'sand', version: 1 };
    const [one, two] = [0, 1].map(() => program([picture('uNoise')]));
    const a = material(one, { uNoise: { value: noise } }), b = material(two, { uNoise: { value: noise } }), c = material(two, { uNoise: { value: sand } });
    // Each program has to be told the place once
    draw((d) => { d(a); d(b); });
    expect(draw((d) => { d(a); d(b); d(a); })).toHaveLength(1);
    expect(draw((d) => { d(a); d(c); d(a); }).map((s) => s.split(' ')[0])).toEqual(['noise', 'sand', 'noise']);
    expect(draw((d) => { d(a); noise.version++; d(b); d(a); })).toHaveLength(2);
    // Somebody sends a picture by way of the same place
    expect(draw((d) => { d(a); renderer.state.bindTexture(0, sand, 0x84c0 + 6); d(b); }).map((s) => s.split(' ')[0])).toEqual(['noise', 'sand', 'noise']);
  });

  it('knows which program a material has, so that those of one are drawn in a row', () => {
    const { program, material, draw } = studio(), [one, two] = [program([slot('uA', FLOAT)]), program([slot('uA', FLOAT)])];
    const all = [one, two, one, two].map((p) => material(p, { uA: { value: 1 } }));
    draw((d) => all.forEach(d));
    const list = all.map((m, i) => ({ groupOrder: 0, renderOrder: 0, z: 50, id: i, material: m, materialVariant: 0 })).sort(nearAndAlike);
    expect(list.map((l) => all.indexOf(l.material))).toEqual([0, 2, 1, 3]);
  });
});
