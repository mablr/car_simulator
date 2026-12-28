import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Obstacle } from '../physics/obstacles';
import type { PostPart } from './breakage';
import type { Level } from './crowd';

/**
 * One kind of thing that stands about on a map and can be run into. Whoever designs the scenery says what it looks like,
 * where it stands and what a car feels of it; the map draws, breaks, throws about and restores all kinds the same way.
 *
 * What happens to it follows from its obstacles: a `Post` buckles, a `Rail` folds, one with a mass is pushed along,
 * one with a `breakForce` comes off its fixings and tumbles, and anything else stays put.
 */
export interface Fixture {
  levels: Level[];
  /** Where each one stands. May stretch it along z, or slant it to follow a slope. */
  homes: THREE.Matrix4[];
  colors?: THREE.Color[];
  /** One for each home */
  obstacles: Obstacle[];
  /** For posts and rails: the same with corners enough to bend */
  bent?: PostPart[];
  /** Once it is knocked off: how thick it is, half, if thinner than what the car feels, and how heavy */
  loose?: { half: THREE.Vector3; mass: number };
  /** They are the map's street lamps, in the same order */
  lamps?: boolean;
}

/** A place on the ground, turned by `heading` */
export const standing = (x: number, y: number, z: number, heading: number) => new THREE.Matrix4().makeRotationY(heading).setPosition(x, y, z);

/** From one point to another: upright, but as long as the way between them and following its slope. Modelled `long` along z, from its middle. */
export function between(a: readonly [number, number, number], b: readonly [number, number, number], long: number) {
  const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const flat = Math.hypot(dx, dz) || 1;
  return new THREE.Matrix4().makeBasis(new THREE.Vector3(dz / flat, 0, -dx / flat), new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx, dy, dz).divideScalar(long))
    .setPosition((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
}

/** Corners at the same place become one, whatever their colour was lit like, so that it is shaded smoothly once bent */
export function supple(g: THREE.BufferGeometry) {
  g.deleteAttribute('normal');
  const joined = mergeVertices(g);
  joined.computeVertexNormals();
  return joined;
}
