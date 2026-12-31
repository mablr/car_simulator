/** Yes or no, as chosen last time on this device */
export class Kept {
  on: boolean;

  /** @param first what it is as long as nobody has chosen */
  constructor(private readonly key: string, first: () => boolean) {
    let saved: string | null = null;
    try { saved = localStorage.getItem(key); } catch { /* private window */ }
    this.on = saved ? saved === 'on' : first();
  }

  set(on: boolean) {
    this.on = on;
    try { localStorage.setItem(this.key, on ? 'on' : 'off'); } catch { /* private window */ }
  }
}
