import * as THREE from 'three';
import { Wetness } from './waterMesh';

/** Width of a cell, m */
const STEP = 8;

/**
 * How a river runs between its banks and around its islands. Water that neither piles up nor swirls follows a
 * potential, which is worked out once on a coarse grid: straight through at the edges of the map, never into a bank.
 * Along the banks it is held back, and what is torn off there turns in eddies.
 */
export function riverFlow(covers: (x: number, z: number) => boolean, [x0, z0, x1, z1]: readonly number[], pace = 0.75) {
  const columns = Math.ceil((x1 - x0) / STEP), rows = Math.ceil((z1 - z0) / STEP), n = columns * rows;
  const wet = new Uint8Array(n);
  for (let k = 0; k < n; k++) wet[k] = covers(x0 + ((k % columns) + 0.5) * STEP, z0 + (Math.floor(k / columns) + 0.5) * STEP) ? 1 : 0;
  // The longer side of the map is the way it runs
  const along = x1 - x0 > z1 - z0;
  const drop = new Float32Array(n);
  for (let k = 0; k < n; k++) drop[k] = along ? k % columns : Math.floor(k / columns);
  const last = along ? columns - 1 : rows - 1;
  const inside: number[] = [];
  for (let odd = 0; odd < 2; odd++) for (let k = 0; k < n; k++) {
    const i = k % columns, j = (k - i) / columns, at = along ? i : j;
    if ((i + j) % 2 === odd && wet[k] && at !== 0 && at !== last) inside.push(k);
  }
  for (let round = 0; round < 300; round++) for (const k of inside) {
    const i = k % columns, j = (k - i) / columns;
    let sum = 0, many = 0;
    if (i > 0 && wet[k - 1]) { sum += drop[k - 1]; many++; }
    if (i + 1 < columns && wet[k + 1]) { sum += drop[k + 1]; many++; }
    if (j > 0 && wet[k - columns]) { sum += drop[k - columns]; many++; }
    if (j + 1 < rows && wet[k + columns]) { sum += drop[k + columns]; many++; }
    if (many) drop[k] += (sum / many - drop[k]) * 1.85;
  }
  const flow = new Float32Array(n * 2);
  let mean = 0, count = 0;
  for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
    const k = j * columns + i;
    if (!wet[k]) continue;
    const slope = (a: number, b: number) => (wet[a] && wet[b] ? (drop[b] - drop[a]) / (a === k || b === k ? 1 : 2) : wet[b] ? (drop[b] - drop[k]) / 2 : wet[a] ? (drop[k] - drop[a]) / 2 : 0);
    flow[k * 2] = slope(i ? k - 1 : k, i + 1 < columns ? k + 1 : k);
    flow[k * 2 + 1] = slope(j ? k - columns : k, j + 1 < rows ? k + columns : k);
    mean += Math.hypot(flow[k * 2], flow[k * 2 + 1]);
    count++;
  }
  mean = Math.max(mean / Math.max(count, 1), 1e-6);
  // Steps to the nearest bank, in two sweeps
  const bank = new Float32Array(n);
  for (let k = 0; k < n; k++) bank[k] = wet[k] ? 99 : 0;
  for (let k = 0; k < n; k++) if (bank[k]) bank[k] = Math.min(bank[k], (k % columns ? bank[k - 1] : 99) + 1, (k >= columns ? bank[k - columns] : 99) + 1);
  for (let k = n - 1; k >= 0; k--) if (bank[k]) bank[k] = Math.min(bank[k], ((k + 1) % columns ? bank[k + 1] : 99) + 1, (k + columns < n ? bank[k + columns] : 99) + 1);
  const data = new Uint8Array(n * 4);
  for (let k = 0; k < n; k++) {
    // On land it is as in the water next to it, so that nothing drags the river to a halt a cell before the bank
    let from = k;
    if (!wet[k]) for (const s of [-1, 1, -columns, columns, -columns - 1, columns + 1, 1 - columns, columns - 1]) if (wet[k + s]) { from = k + s; break; }
    const held = pace / mean * Math.min(1, 0.45 + 0.2 * bank[from]);
    const [u, v] = [flow[from * 2] * held, flow[from * 2 + 1] * held];
    const over = Math.max(1, Math.hypot(u, v) / 1.9);
    data[k * 4] = Math.round(127.5 + (u / over) * 63.75);
    data[k * 4 + 1] = Math.round(127.5 + (v / over) * 63.75);
    data[k * 4 + 2] = Math.min(255, bank[k] * 24);
    data[k * 4 + 3] = 255;
  }
  const map = new THREE.DataTexture(data, columns, rows, THREE.RGBAFormat);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return {
    map, box: new THREE.Vector4(x0, z0, 1 / (columns * STEP), 1 / (rows * STEP)),
    wetness: new Wetness(x0, z0, STEP, columns, rows, (i, j) => !!wet[j * columns + i]),
    /** m/s along x and z, for tests */
    at(x: number, z: number): [number, number] {
      const k = Math.min(rows - 1, Math.max(0, Math.floor((z - z0) / STEP))) * columns + Math.min(columns - 1, Math.max(0, Math.floor((x - x0) / STEP)));
      return [(data[k * 4] - 127.5) / 63.75, (data[k * 4 + 1] - 127.5) / 63.75];
    },
  };
}
