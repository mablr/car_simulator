import { cityFrom, readJson } from './cityFile';
import { CityGround } from './cityGround';

/**
 * The player's own maps. They are read from a file on the device and kept in the browser's
 * database, so they are still there after a reload. Nothing is sent anywhere.
 */
export interface LocalMap {
  key: number;
  /** File name; loading the same one again replaces the map */
  file: string;
  name: string;
  data: ArrayBuffer;
}

const LIMIT = 60e6; // bytes

function settled<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function store(mode: IDBTransactionMode) {
  const open = indexedDB.open('car-simulator', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('maps', { keyPath: 'key', autoIncrement: true });
  const db = await settled(open);
  const transaction = db.transaction('maps', mode);
  transaction.oncomplete = transaction.onabort = () => db.close();
  return transaction.objectStore('maps');
}

export const localMaps = async (): Promise<LocalMap[]> =>
  (await settled((await store('readonly')).getAll())).sort((a: LocalMap, b: LocalMap) => a.name.localeCompare(b.name));
export const localMap = async (key: number): Promise<LocalMap | undefined> => settled((await store('readonly')).get(key));
export const forget = async (key: number) => settled((await store('readwrite')).delete(key));

/** Ask for a map file. Resolves to null if the player changes their mind. */
export function pickFile() {
  return new Promise<File | null>((resolve) => {
    // No list of file types: phones would grey out the ones they do not know
    const input = Object.assign(document.createElement('input'), { type: 'file' });
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** Work out a .carmap in the background */
function construct(source: unknown) {
  return new Promise<{ name: string; packed: string }>((resolve, reject) => {
    const worker = new Worker(new URL('./build.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.problem) reject(new Error(data.problem));
      else resolve(data);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('The map could not be built'));
    };
    worker.postMessage(source);
  });
}

const zip = (text: string) => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

/** Check a file, and find the map's name and what to keep of it */
export async function inspect(file: Blob & { name: string }) {
  if (file.size > LIMIT) throw new Error('The file is larger than 60 MB');
  const data = await readJson(file);
  if (data?.format === 'carmap') {
    const { name, packed } = await construct(data);
    return { name, data: await zip(packed) };
  }
  const map = cityFrom(data);
  if (!new CityGround(map).paved(map.start.x, map.start.z)) throw new Error('The start is not on a street');
  return { name: map.name || file.name.replace(/\.\w+$/, ''), data: await file.arrayBuffer() };
}

/** Keep a map in this browser. Returns its key. */
export async function addMap(file: File) {
  const { name, data } = await inspect(file);
  const known = (await localMaps()).find((m) => m.file === file.name);
  return settled((await store('readwrite')).put({ file: file.name, name, data, ...(known && { key: known.key }) })) as Promise<number>;
}
