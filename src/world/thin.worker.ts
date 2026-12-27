// @ts-expect-error three.js ships it without types
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import type { ThinReply, ThinTask } from './thin';

const scope = self as unknown as { onmessage: (e: { data: ThinTask }) => void; postMessage(reply: ThinReply, transfer: Transferable[]): void };

/** Leaves out corners that cannot be told apart from further off. The outline stays, so that neighbours still meet. */
export function thinned({ index, position, color, errors }: Omit<ThinTask, 'id'>): Uint32Array[] {
  let last = index;
  return errors.map((error) => {
    const least = Math.max(3, Math.floor(last.length / 60) * 3);
    const [kept] = color
      ? MeshoptSimplifier.simplifyWithAttributes(last, position, 3, color, 3, [1.6, 1.6, 1.6], null, least, error, ['LockBorder', 'ErrorAbsolute'])
      : MeshoptSimplifier.simplify(last, position, 3, least, error, ['LockBorder', 'ErrorAbsolute']);
    return (last = kept as Uint32Array).slice();
  });
}

scope.onmessage = async ({ data }) => {
  await MeshoptSimplifier.ready;
  const levels = thinned(data);
  scope.postMessage({ id: data.id, levels }, levels.map((l) => l.buffer as ArrayBuffer));
};
