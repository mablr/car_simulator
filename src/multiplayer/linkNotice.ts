import { t } from '../ui/i18n';
import type { LinkState } from './client';

/** A line that comes back sooner than this was never seen to be gone, ms */
const PATIENCE_MS = 1200;
/** How long it says that all is well again, ms */
const RELIEF_MS = 2500;

/** Tells a racer that the line to the server is gone, back, or lost for good, over whatever else is on the screen */
export class LinkNotice {
  private root: HTMLElement | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly onBackToLobby: () => void) {}

  show(state: LinkState) {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (state === 'lost') {
      this.timer = setTimeout(() => this.put(state, t('Connection lost. Your place is kept while we reconnect…')), PATIENCE_MS);
    } else if (state === 'failed') {
      const back = Object.assign(document.createElement('button'), { type: 'button', className: 'solid', textContent: t('Back to the lobby') });
      back.addEventListener('click', this.onBackToLobby);
      this.put(state, t('The connection could not be restored in time. The race goes on without you.')).append(back);
    } else if (this.root) {
      this.put(state, t('Back in the race'));
      this.timer = setTimeout(() => this.clear(), RELIEF_MS);
    }
  }

  private put(state: LinkState, text: string) {
    if (!this.root) {
      this.root = document.createElement('div');
      this.root.id = 'mp-link';
      this.root.className = 'glass';
      this.root.setAttribute('role', 'alert');
      document.body.append(this.root);
    }
    this.root.dataset.state = state;
    this.root.replaceChildren(Object.assign(document.createElement('p'), { textContent: text }));
    return this.root;
  }

  private clear() {
    this.root?.remove();
    this.root = null;
  }
}
