import { readCity } from './cityFile';
import { CityGround } from './cityGround';

/**
 * The player's own maps. They are read from a folder on the device and kept in the browser's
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
const isMap = (name: string) => /\.(bin|json)$/i.test(name) && !name.startsWith('.');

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

/** Ask for a folder. Resolves to null if the player changes their mind. */
export async function pickFolder(): Promise<File[] | null> {
  const pick = (window as { showDirectoryPicker?: (o: object) => Promise<{ values(): AsyncIterable<FileSystemHandle> }> }).showDirectoryPicker;
  if (!pick) return pickFiles(true);
  try {
    const files: File[] = [];
    for await (const entry of (await pick.call(window, { id: 'maps' })).values()) {
      if (entry.kind === 'file' && isMap(entry.name)) files.push(await (entry as FileSystemFileHandle).getFile());
    }
    return files;
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null;
    throw e;
  }
}

/** Ask for single files, or for a folder in browsers without a folder picker of their own */
export function pickFiles(folder = false) {
  return new Promise<File[] | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.webkitdirectory = folder;
    // Files in the folder itself, not in the folders inside it
    input.onchange = () => resolve([...(input.files ?? [])].filter((f) => isMap(f.name) && f.webkitRelativePath.split('/').length <= 2));
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** Check a file and find the map's name */
export async function inspect(file: Blob & { name: string }) {
  if (file.size > LIMIT) throw new Error('The file is too large');
  const map = await readCity(file);
  if (!new CityGround(map).kindAt(map.start.x, map.start.z)) throw new Error('The start is not on a street');
  return map.name || file.name.replace(/\.\w+$/, '');
}

/** Keep the maps among these files. Returns their names, and what is wrong with the others. */
export async function addMaps(files: File[]) {
  const known = new Map((await localMaps()).map((m) => [m.file, m.key]));
  const added: string[] = [];
  const refused: string[] = [];
  for (const file of files) {
    let name: string;
    try {
      name = await inspect(file);
    } catch (e) {
      refused.push(`${file.name}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    const key = known.get(file.name);
    const map = { file: file.name, name, data: await file.arrayBuffer(), ...(key !== undefined && { key }) };
    await settled((await store('readwrite')).put(map));
    added.push(name);
  }
  return { added, refused };
}
