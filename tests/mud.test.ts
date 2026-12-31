import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Vehicle } from '../src/physics/vehicle';
import { Mud, MUD } from '../src/render/mud';
import { begun } from '../src/render/pass';

const SIZE = 1024, CELLS = SIZE / 32, SIDE = 32 * 0.025;

/** Counts what is drawn */
const drawn = { times: 0 };
const renderer = {
  getRenderTarget: () => null, setRenderTarget() {}, getClearAlpha: () => 1, getClearColor: (c: THREE.Color) => c, setClearColor() {}, clear() {},
  getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, properties: { get: () => ({}) },
  render() { drawn.times++; }, autoClear: true, shadowMap: { autoUpdate: false, needsUpdate: false },
} as unknown as THREE.WebGLRenderer;

function car(groundKind: string, surface = groundKind, slideSpeed = 0) {
  const wheel = (x: number, z: number) => ({ onGround: true, groundKind, surface, load: 3000, steerAngle: 0, contact: new THREE.Vector3(x, 0, z), tire: { slideSpeed }, axle: { tire: { width: 0.22 } } });
  const wheels = [wheel(-0.7, 1.2), wheel(0.7, 1.2), wheel(-0.7, -1.2), wheel(0.7, -1.2)];
  const body = { position: new THREE.Vector3(), orientation: new THREE.Quaternion(), wheels };
  return { body: body as unknown as Vehicle, to(z: number) { const by = z - body.position.z; body.position.z = z; for (const w of wheels) w.contact.z += by; } };
}
const cells = () => (MUD.uMudCells.value as THREE.DataTexture).image.data as Uint8Array;
const marked = () => cells().reduce((n, v) => n + Number(v > 0), 0);

describe('ruts', () => {
  let mud: Mud;
  beforeEach(() => { mud = new Mud(renderer, SIZE); drawn.times = 0; });
  const picture = (c: ReturnType<typeof car>) => { mud.update(1 / 60, c.body); begun(renderer); };
  const drive = (c: ReturnType<typeof car>, from: number, to: number) => { for (let z = from; z <= to; z += 0.25) { c.to(z); picture(c); } };

  it('are left in earth and grass, not on a road, and cost nothing there', () => {
    drive(car('asphalt'), 0, 5);
    expect([marked(), drawn.times, mud.sink]).toEqual([0, 0, 0]);
    drive(car('dirt'), 0, 5);
    expect(marked()).toBeGreaterThan(10);
    expect(drawn.times).toBeGreaterThan(10);
  });

  it('are nothing new while the car stands still', () => {
    const c = car('dirt');
    drive(c, 0, 2);
    drawn.times = 0;
    for (let i = 0; i < 30; i++) picture(c);
    expect(drawn.times).toBe(0);
  });

  it('are deeper where the tyres slide, but never swallow the car', () => {
    drive(car('grass'), 0, 12);
    const rolling = mud.sink;
    mud.clear();
    drive(car('grass', 'grass', 9), 0, 12);
    expect(mud.sink).toBeGreaterThan(rolling * 1.5);
    expect(mud.sink).toBeLessThanOrEqual(0.075);
    const earth = mud.sink;
    mud.clear();
    drive(car('dirt', 'dirt', 9), 0, 12);
    // Gravel is firm
    expect(mud.sink).toBeGreaterThan(0);
    expect(mud.sink).toBeLessThan(earth * 0.4);
  });

  it('are forgotten once far away, so that the texture can be used again', () => {
    const c = car('dirt');
    drive(c, 0, 200);
    // Two tracks of two or three cells each, as far as the square reaches
    expect(marked()).toBeLessThanOrEqual(CELLS * 6);
    expect(marked()).toBeGreaterThan(CELLS);
    const at = MUD.uMudAt.value;
    expect(Math.abs(at.y - 200)).toBeLessThanOrEqual(SIDE);
    // Off to somewhere else on a road: not a trace
    const road = car('asphalt');
    road.to(1000);
    mud.update(1 / 60, road.body);
    expect(marked()).toBe(0);
  });

  it('change as much in a second at 30 pictures as at 120', () => {
    const left = (hertz: number) => {
      const { uniforms: u } = (mud as unknown as { press: THREE.ShaderMaterial }).press;
      const c = car('grass', 'grass', 9);
      mud.clear();
      let steep = 1, open = 1, dug = 0;
      for (let i = 0; i <= hertz / 2; i++) {
        c.to(i * (4 / hertz));
        mud.update(1 / hertz, c.body);
        if (!i) continue;
        steep *= 1 - u.uSlump.value;
        open *= 1 - u.uFill.value.x;
        dug += u.uSoft.value[0].y;
      }
      return [Math.log(steep), Math.log(open), dug];
    };
    const [slow, fast] = [left(30), left(120)];
    slow.forEach((v, i) => expect(v / fast[i]).toBeCloseTo(1, 3));
  });
});
