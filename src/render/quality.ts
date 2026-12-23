/** How much the picture may cost. Read once at start; changing it opens the page again. */
export const QUALITIES = { low: 'Low', medium: 'Medium', high: 'High' };
export type Quality = keyof typeof QUALITIES;

const STORE = 'car-simulator-graphics';
const handheld = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

export function chosenQuality(): Quality {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved && saved in QUALITIES) return saved as Quality;
  } catch { /* private window */ }
  return handheld() ? 'medium' : 'high';
}

export function saveQuality(quality: Quality) {
  try { localStorage.setItem(STORE, quality); } catch { /* private window */ }
}

/** What each step pays for. A piece of tyre mark takes 184 bytes. */
export const COST = {
  low: { photos: 0, nearShadow: 0, reflections: 0, rooms: false, smoke: 130, debris: 7, rubble: 12, dice: 120, marks: 6000 },
  medium: { photos: 512, nearShadow: 1024, reflections: 96, rooms: true, smoke: 240, debris: 16, rubble: 24, dice: 350, marks: 14000 },
  high: { photos: 1024, nearShadow: 2048, reflections: 256, rooms: true, smoke: 420, debris: 30, rubble: 40, dice: 900, marks: 27000 },
} satisfies Record<Quality, { photos: number; nearShadow: number; reflections: number; rooms: boolean; smoke: number; debris: number; rubble: number; dice: number; marks: number }>;
