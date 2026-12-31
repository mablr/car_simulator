import { afterEach, describe, expect, it, vi } from 'vitest';
import { AWAKE, wake } from '../src/render/awake';
import { FRONT_DEEP, wallDepth } from '../src/render/facade';
import { SHOP_BAYS, SHOP_ENDS, SHOPS, shopRow } from '../src/world/shopfront';
import { awningUv, kindsOf, railingUv, shapeOf, trimming, trimmings } from '../src/world/trimmings';

describe('who is awake', () => {
  const at = (hour: number) => { wake(hour); return { homes: AWAKE.value.x, shops: AWAKE.value.y }; };

  it('lights homes in the evening and shops by day', () => {
    expect(at(21).homes).toBeGreaterThan(at(12).homes * 4);
    expect(at(21).homes).toBeGreaterThan(at(3.5).homes * 8);
    expect(at(12).shops).toBeGreaterThan(0.9);
    expect(at(4).shops).toBeLessThan(0.1);
  });

  it('never has all windows change at once, not even at midnight', () => {
    let before = at(-0.1);
    for (let h = 0; h < 24.2; h += 0.05) {
      const now = at(h);
      for (const share of [now.homes, now.shops]) { expect(share).toBeGreaterThanOrEqual(0); expect(share).toBeLessThanOrEqual(1); }
      expect(Math.abs(now.homes - before.homes)).toBeLessThan(0.05);
      expect(Math.abs(now.shops - before.shops)).toBeLessThan(0.05);
      before = now;
    }
  });
});

describe('relief of a front', () => {
  it('has drawings looked up with slopes told by hand only next to an edge: that is several times slower', () => {
    const [before, after] = FRONT_DEEP.split('if ( wallJump > 0.0 ) {');
    for (const picture of ['roughnessMap', 'map', 'normalMap']) {
      expect(before).toContain(`texture2D( ${picture}, wallUv )`);
      expect(after.slice(0, after.indexOf('}'))).toContain(`textureGrad( ${picture}, wallUv, wallDx, wallDy )`);
    }
    expect(FRONT_DEEP.match(/textureGrad\(/g)).toHaveLength(3);
  });

  it('leaves the wall where its triangles are, with panes well behind and sills a little before it', () => {
    expect(wallDepth(0.7)).toBe(0);
    expect(wallDepth(0.2)).toBeCloseTo(0.2);
    expect(wallDepth(1)).toBeLessThan(0);
    expect(wallDepth(1)).toBeGreaterThan(-0.1);
  });
});

describe('rows of shops', () => {
  it('fill any front with whole shops, no two alike side by side', () => {
    for (let bays = 1; bays < 14; bays++) for (let seed = 0; seed < 40; seed++) {
      const row = shopRow(bays, seed);
      let at = 0;
      row.forEach((s, i) => {
        expect(s.at).toBe(at);
        expect(s.bays).toBe(SHOPS[s.shop][1]);
        at += s.bays;
        // One bay is left over, and only one shop is that narrow
        if (i && row[i - 1].shop === s.shop) expect(s.bays).toBe(1);
      });
      expect(at).toBe(bays);
    }
  });

  it('differ from house to house', () => {
    expect(new Set(Array.from({ length: 60 }, (_, seed) => shopRow(6, seed).map((s) => s.shop).join())).size).toBeGreaterThan(8);
  });

  it('are painted next to each other without a gap', () => {
    let at = 0;
    for (const [from, bays] of SHOPS) { expect(from).toBe(at); at += bays; }
    expect(at).toBe(SHOP_BAYS);
    // The room behind each is as wide as its front, and has one light switch
    expect(SHOP_ENDS).toEqual([2, 3, 6, SHOP_BAYS]);
  });
});

describe('the sheet of small things', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('hides what is behind a near awning, whatever order they are drawn in', () => {
    const paint: object = new Proxy({}, { get: () => () => paint, set: () => true });
    vi.stubGlobal('document', { createElement: () => ({ width: 1, height: 1, getContext: () => paint }) });
    const sheet = trimmings('fr');
    expect(sheet.depthWrite).toBe(true);
    expect(sheet.alphaTest).toBeGreaterThan(0);
  });

  it('gives each of them a place of its own', () => {
    const boxes: number[][] = [];
    for (const what of ['name', 'sign', 'aerial', 'skylight', 'bill', 'scribble'] as const) for (let k = 0; k < kindsOf(what); k++) {
      const uv = trimming(what, k);
      const [u, v] = [uv.filter((_, i) => i % 2 === 0), uv.filter((_, i) => i % 2 === 1)];
      boxes.push([Math.min(...u), Math.min(...v), Math.max(...u), Math.max(...v)]);
      expect(shapeOf(what)).toBeGreaterThan(0.1);
    }
    for (const which of [0, 1]) { const v = awningUv(which, 3).filter((_, i) => i % 2); boxes.push([0, Math.min(...v), 1, Math.max(...v)]); }
    const v = railingUv(4).filter((_, i) => i % 2);
    boxes.push([0, Math.min(...v), 1, Math.max(...v)]);
    boxes.forEach(([a, b, c, d], i) => {
      expect(Math.min(a, b)).toBeGreaterThanOrEqual(0);
      expect(Math.max(c, d)).toBeLessThanOrEqual(1);
      for (const [e, f, g, h] of boxes.slice(i + 1)) expect(Math.min(c, g) - Math.max(a, e) > 1e-6 && Math.min(d, h) - Math.max(b, f) > 1e-6).toBe(false);
    });
  });
});
