import * as THREE from 'three';
import { expect, it } from 'vitest';
import { Seen } from '../src/render/gpuQueries';

it('asks anew after the graphics chip has lost everything, and takes the water for visible until it knows', () => {
  let answer: boolean | null = false, made = 0;
  const asked: unknown[] = [];
  const gl = {
    createQuery: () => ({ number: ++made }), beginQuery: (_: number, q: unknown) => { asked.push(q); }, endQuery() {},
    QUERY_RESULT_AVAILABLE: 1, QUERY_RESULT: 2,
    getQueryParameter: (_: unknown, what: number) => (answer === null ? null : what === 1 || answer),
  };
  const mesh = new THREE.Mesh(), seen = new Seen({ getContext: () => gl } as unknown as THREE.WebGLRenderer, mesh);
  const draw = () => { (mesh.onBeforeRender as () => void)(); (mesh.onAfterRender as () => void)(); };
  draw();
  expect(seen.update()).toBe(false);
  // Lost while a question was open: nobody will ever answer it
  draw();
  answer = null;
  expect(seen.update()).toBe(true);
  draw();
  answer = false;
  expect(asked[2]).not.toBe(asked[1]);
  expect(seen.update()).toBe(false);
  // Lost while none was: what one asks with is gone all the same
  seen.reset();
  expect(seen.update()).toBe(true);
  draw();
  expect(asked[3]).not.toBe(asked[2]);
  expect(seen.update()).toBe(false);
});
