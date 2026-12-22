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

/** Work out a .carmap in the background, using zero-copy Transferable ArrayBuffers both ways */
function construct(payload: unknown, transfer: Transferable[] = []) {
  return new Promise<{ name: string; data: ArrayBuffer; gzipped: boolean }>((resolve, reject) => {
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
    worker.postMessage(payload, transfer);
  });
}

const zip = (input: string | ArrayBuffer) => new Response(new Blob([input]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

/** Fast header peek so large .carmap files bypass main-thread JSON.parse and clone completely */
function looksLikeCarmap(buf: ArrayBuffer): boolean {
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 8192)));
  return /"format"\s*:\s*"carmap"/.test(head);
}

/** Check a file, and find the map's name and what to keep of it */
export async function inspect(file: Blob & { name: string }) {
  if (file.size > LIMIT) throw new Error('The file is larger than 60 MB');
  const rawBuf = await file.arrayBuffer();
  const bytes = new Uint8Array(rawBuf);
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip && typeof Worker !== 'undefined' && looksLikeCarmap(rawBuf)) {
    const res = await construct({ buffer: rawBuf, gzipped: false }, [rawBuf]);
    return { name: res.name, data: res.gzipped ? res.data : await zip(res.data) };
  }
  const data = await readJson(new Blob([rawBuf]));
  if (data?.format === 'carmap') {
    const res = await construct(data);
    return { name: res.name, data: res.gzipped ? res.data : await zip(res.data) };
  }
  const map = cityFrom(data);
  if (!new CityGround(map).paved(map.start.x, map.start.z)) throw new Error('The start is not on a street');
  return { name: map.name || file.name.replace(/\.\w+$/, ''), data: rawBuf };
}

/** Keep a map in this browser. Returns its key. */
export async function addMap(file: File) {
  const { name, data } = await inspect(file);
  const known = (await localMaps()).find((m) => m.file === file.name);
  return settled((await store('readwrite')).put({ file: file.name, name, data, ...(known && { key: known.key }) })) as Promise<number>;
}
