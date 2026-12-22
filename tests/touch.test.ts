import { describe, expect, it } from 'vitest';
import { slideSteer, tiltSteer, wheelAngle } from '../src/ui/touch';

describe('touch steering', () => {
  it('reads the same wheel angle however the device is held', () => {
    // Upright phone leaning back, level, then turned clockwise about the screen
    for (const lean of [20, 45, 80]) expect(wheelAngle(lean, 0, 0)).toBeCloseTo(0, 5);
    expect(wheelAngle(0, 20, 0)).toBeCloseTo(20, 5);
    // On its side, turned either way: top edge to the left (90), or to the right (-90 or 270)
    for (const lean of [-20, -60, -85]) expect(wheelAngle(0, lean, 90)).toBeCloseTo(0, 5);
    expect(wheelAngle(15, -50, 90)).toBeCloseTo(15, 5);
    expect(wheelAngle(15, 50, -90)).toBeCloseTo(-15, 5);
    expect(wheelAngle(15, 50, 270)).toBeCloseTo(-15, 5);
  });

  it('turns right when tilted clockwise, with a still middle and full lock in easy reach', () => {
    expect(tiltSteer(1)).toBeCloseTo(0, 9);
    expect(tiltSteer(10)).toBeLessThan(0);
    expect(tiltSteer(-10)).toBeGreaterThan(0);
    expect(tiltSteer(40)).toBe(-1);
  });

  it('slides to full lock and comes back at once', () => {
    expect(slideSteer(100, 100).steer).toBeCloseTo(0, 9);
    const far = slideSteer(400, 100);
    expect(far.steer).toBe(-1);
    expect(Math.abs(slideSteer(380, far.centre).steer)).toBeLessThan(0.7);
    expect(slideSteer(40, 100).steer).toBeGreaterThan(0.8);
  });
});
