import type { BufferAttribute } from 'three';

/** Up to this many things in a row that have not changed go along, as one more run costs more than they do; and at most this many runs */
const GAP = 64;
const MOST = 16;

/** Which stretches of a buffer have changed: only those are sent to the graphics card. Told in rising order. */
export class Runs {
  private readonly from = new Uint32Array(MOST);
  private readonly to = new Uint32Array(MOST);
  private many = 0;
  private gap = GAP;

  begin() {
    this.many = 0;
    this.gap = GAP;
  }

  add(i: number) {
    const { from, to } = this;
    if (this.many && i - to[this.many - 1] <= this.gap) { to[this.many - 1] = i + 1; return; }
    while (this.many === MOST) {
      // Too many of them: bridge wider gaps
      this.gap *= 2;
      let n = 0;
      for (let k = 1; k < MOST; k++) {
        if (from[k] - to[n] <= this.gap) to[n] = to[k];
        else { from[++n] = from[k]; to[n] = to[k]; }
      }
      this.many = n + 1;
      if (i - to[n] <= this.gap) { to[n] = i + 1; return; }
    }
    from[this.many] = i;
    to[this.many++] = i + 1;
  }

  /** @param each how many numbers belong to one of what was counted */
  send(buffer: BufferAttribute, each = buffer.itemSize) {
    if (!this.many) return;
    // Out of view nothing is sent, and the list would only grow
    if (buffer.updateRanges.length > 3 * MOST) whole(buffer);
    else for (let k = 0; k < this.many; k++) buffer.addUpdateRange(this.from[k] * each, (this.to[k] - this.from[k]) * each);
    buffer.needsUpdate = true;
  }
}

/** Send all of it, whatever else is still waiting to be sent */
export function whole(buffer: BufferAttribute) {
  buffer.clearUpdateRanges();
  buffer.addUpdateRange(0, buffer.array.length);
  buffer.needsUpdate = true;
}
