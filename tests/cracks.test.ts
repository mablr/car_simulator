import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrackJob } from '../src/render/cracks.worker';
import type { Star } from '../src/render/cracks';
import { CrackSheet } from '../src/render/glazing';

/** Draws nothing by itself: the test says when it is done */
class Drawer {
  static last: Drawer;
  jobs: CrackJob[] = [];
  onmessage?: (e: { data: Uint8Array }) => void;
  onerror?: () => void;
  constructor() { Drawer.last = this; }
  postMessage(job: CrackJob) { this.jobs.push(job); }
  answer(shade: number) {
    const { width, height } = this.jobs[this.jobs.length - 1];
    this.onmessage!({ data: new Uint8Array(width * height * 4).fill(shade) });
  }
  terminate() { /* nothing runs */ }
}

/** Notes how much is sent to which texture */
function card() {
  const sent: { to: THREE.Texture; bytes: number; from: number }[] = [];
  const renderer = {
    copyTextureToTexture: (_: THREE.Texture, to: THREE.Texture, part: THREE.Box2) => {
      sent.push({ to, from: part.min.y, bytes: (part.max.x - part.min.x) * (part.max.y - part.min.y) * 4 });
    },
  } as unknown as THREE.WebGLRenderer;
  return { sent, renderer };
}

const hit = (seed: number): Star[] => [{ u: 0.5, v: 0.5, force: 5, frame: false, seed }];

describe('Cracks in the windscreen', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', Drawer);
    vi.stubGlobal('OffscreenCanvas', class {});
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('are sent bit by bit, and show once they are complete', () => {
    const glass = { value: null as THREE.Texture | null }, sheet = new CrackSheet([0, 0, 1, 3], 1024, glass), { sent, renderer } = card();
    const plain = glass.value;
    sheet.draw(hit(1));
    sheet.send(renderer);
    expect(sent).toHaveLength(0);
    Drawer.last.answer(7);
    for (let i = 0; i < 20 && glass.value === plain; i++) sheet.send(renderer);
    expect(glass.value).toBe(sent[0].to);
    expect(sent.reduce((n, s) => n + s.bytes, 0)).toBe(1024 * 3072 * 4);
    expect(Math.max(...sent.map((s) => s.bytes))).toBeLessThanOrEqual(4 << 20);
    // Nothing more to do after that
    const many = sent.length;
    sheet.send(renderer);
    expect(sent).toHaveLength(many);
  });

  it('never change where they are being looked at', () => {
    const glass = { value: null as THREE.Texture | null }, sheet = new CrackSheet([0, 0, 1, 3], 1024, glass), { sent, renderer } = card();
    for (let n = 1; n < 5; n++) {
      sheet.draw(hit(n));
      Drawer.last.answer(n);
      const seen = glass.value;
      while (glass.value === seen) {
        sheet.send(renderer);
        expect(sent[sent.length - 1].to).not.toBe(seen);
      }
      expect((glass.value!.image as { data: Uint8Array }).data[0]).toBe(n);
    }
  });

  it('are drawn one after the other, only the last of those that are waiting', () => {
    const glass = { value: null as THREE.Texture | null }, sheet = new CrackSheet([0, 0, 1, 1], 64, glass), { renderer } = card();
    for (let n = 1; n < 5; n++) sheet.draw(hit(n));
    const { jobs } = Drawer.last;
    expect(jobs.map((j) => j.stars[0].seed)).toEqual([1]);
    Drawer.last.answer(1);
    sheet.send(renderer);
    expect(jobs.map((j) => j.stars[0].seed)).toEqual([1, 4]);
  });

  it('are sent from the start again when the graphics card has lost half of them', () => {
    const glass = { value: null as THREE.Texture | null }, sheet = new CrackSheet([0, 0, 1, 3], 1024, glass), { sent, renderer } = card();
    renderer.initTexture = () => {};
    sheet.draw(hit(1));
    Drawer.last.answer(1);
    sheet.send(renderer);
    sheet.warm(renderer);
    sent.length = 0;
    const plain = glass.value;
    while (glass.value === plain) sheet.send(renderer);
    expect(sent.reduce((n, s) => n + s.bytes, 0)).toBe(1024 * 3072 * 4);
  });

  it('are gone with a new windscreen, also those still being drawn', () => {
    const glass = { value: null as THREE.Texture | null }, sheet = new CrackSheet([0, 0, 1, 1], 64, glass), { sent, renderer } = card();
    const plain = glass.value;
    sheet.draw(hit(1));
    sheet.mend();
    sheet.draw(hit(2));
    Drawer.last.answer(1);
    sheet.send(renderer);
    expect(sent).toHaveLength(0);
    Drawer.last.answer(2);
    sheet.send(renderer);
    expect((glass.value!.image as { data: Uint8Array }).data[0]).toBe(2);
    sheet.mend();
    expect(glass.value).toBe(plain);
  });
});
