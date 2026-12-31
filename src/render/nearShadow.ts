import * as THREE from 'three';

/**
 * The car throws its shadow into a map of its own, drawn for every frame. The others hold what stands still, and are only
 * drawn when the car has come some way: there its shadow would stay behind on the road.
 */
export const CAR_LAYER = 1;
/** Only the sun sees what is on this one. Nothing is while one drives, but three.js only heeds the layers of a lamp that has more than the first. */
export const SPARE_LAYER = 2;

/** What a shadow map covers, as the sun sees it: a square of the world, some way around where the car was when it was drawn */
export class ShadowSquare {
  /** Middle of what is on the sheet now, and of what is being drawn to take its place. The sun is at the end of z. */
  readonly at = new THREE.Vector3();
  readonly next = new THREE.Vector3();
  /** Where it would best be */
  readonly wish = new THREE.Vector3();
  /** How far towards the sun and away from it, m */
  deep = 300;
  nextDeep = 300;
  /** Whether what is on the sheet is of any use */
  live = false;
  /** Something in it is no longer where it was */
  old = false;
  /** Tiles drawn of the next one; -1: none is wanted */
  tile = -1;
  /** Drawn in this many pieces a side, a frame for each */
  split = 1;

  /**
   * @param reach half the width, m
   * @param size dots a side
   * @param step how far the car may get before it is drawn again, m
   * @param lead how much of the reach lies ahead of the car
   * @param blend share of the width over which it gives way to the next wider one
   */
  constructor(public reach: number, readonly size: number, readonly step = 0, readonly lead = 0, readonly blend = 0.25) {}

  get texel() { return (2 * this.reach) / this.size; }

  /** Half the width of the square that is always covered, however far the car got in the meantime */
  get sure() { return this.reach - this.step * 1.12 - 3 * this.texel; }

  /** Whether it has to be drawn again */
  get stale() { return !this.live || this.old || Math.max(Math.abs(this.wish.x - this.at.x), Math.abs(this.wish.y - this.at.y)) > this.step; }

  /**
   * Start with the next one. In whole dots, counted from the middle of the world: then a wall falls on the same dots
   * each time and its shadow stands still.
   * @param low how high the sun stands, as the sine of the angle: the lower, the deeper the square has to look
   */
  begin(low: number, split = 1) {
    const { next, wish, texel } = this;
    next.set(Math.round(wish.x / texel) * texel, Math.round(wish.y / texel) * texel, wish.z);
    this.nextDeep = Math.min(2600, 260 + this.reach * Math.sqrt(Math.max(0, 1 - low * low)) / Math.max(low, 0.05));
    this.split = split;
    this.tile = 0;
  }

  /** What was drawn is on the sheet now */
  finish() {
    this.at.copy(this.next);
    this.deep = this.nextDeep;
    this.live = true;
    this.old = false;
    this.tile = -1;
  }
}
