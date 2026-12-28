import { describe, expect, it } from 'vitest';
import { formatStageTime, RallyNavigator } from '../src/ui/rallyHud';
import { FAFE_SCENERY_DATA } from '../src/world/fafeSceneryData';
import type { ChartRoute } from '../src/world/kit';

function fafeRoute(): ChartRoute {
  return {
    points: FAFE_SCENERY_DATA.stageRoute!,
    markers: FAFE_SCENERY_DATA.stageMarkers?.map(([x, z, label, k]) => ({
      x,
      z,
      label,
      kind: k === 0 ? 'start' : k === 2 ? 'finish' : 'sector',
    })),
  };
}

describe('RallyNavigator & WRC SS Fafe stage route', () => {
  it('traces the full ~11.2 km Fafe stage with corner pace-notes, jumps, and finish', () => {
    const nav = new RallyNavigator(fafeRoute());
    expect(nav.totalM).toBeGreaterThan(10500);
    expect(nav.totalM).toBeLessThan(12200);
    expect(nav.notes.length).toBeGreaterThan(25);
    expect(nav.notes.some((n) => n.kind === 'jump')).toBe(true);
    expect(nav.notes[nav.notes.length - 1].kind).toBe('finish');
  });

  it('uses the right-handed (+X = West, +Z = North) sign convention for left vs right turns', () => {
    // Heading +Z (North), turning RIGHT goes East (-X); turning LEFT goes West (+X)
    const rightTurn = new RallyNavigator({
      points: [0, 0, 0, 100, -100, 100],
    });
    const leftTurn = new RallyNavigator({
      points: [0, 0, 0, 100, 100, 100],
    });
    const rBend = rightTurn.notes.find((n) => n.kind !== 'finish');
    const lBend = leftTurn.notes.find((n) => n.kind !== 'finish');
    expect(rBend?.kind).toBe('right');
    expect(lBend?.kind).toBe('left');
  });

  it('tracks monotonic distance countdown, starts & stops the stage timer, and resets cleanly', () => {
    const nav = new RallyNavigator(fafeRoute());
    const p0 = nav.sampleAt(0);
    const h0 = Math.atan2(p0.tx, p0.tz);

    // Sitting still at start does not start the clock
    const idle = nav.update(p0.x, p0.z, h0, 0, 0.5);
    expect(idle.started).toBe(false);
    expect(idle.elapsedS).toBe(0);
    expect(idle.offRoute).toBe(false);

    // Stepping forward along the stage starts the clock and decreases remaining distance monotonically
    let prevRem = idle.remainingM;
    for (let d = 50; d <= 500; d += 50) {
      const p = nav.sampleAt(d);
      const st = nav.update(p.x, p.z, Math.atan2(p.tx, p.tz), 25, 0.25);
      expect(st.started).toBe(true);
      expect(st.finished).toBe(false);
      expect(st.offRoute).toBe(false);
      expect(st.wrongWay).toBe(false);
      expect(st.remainingM).toBeLessThan(prevRem);
      prevRem = st.remainingM;
    }
    expect(nav.state.elapsedS).toBeCloseTo(2.5, 3);

    // Crossing finish stops the timer and fires justFinished exactly once
    const pEnd = nav.sampleAt(nav.totalM - 10);
    const fin = nav.update(pEnd.x, pEnd.z, Math.atan2(pEnd.tx, pEnd.tz), 30, 0.2);
    expect(fin.finished).toBe(true);
    expect(fin.justFinished).toBe(true);
    const finishTime = fin.elapsedS;
    const after = nav.update(pEnd.x, pEnd.z, Math.atan2(pEnd.tx, pEnd.tz), 20, 0.2);
    expect(after.justFinished).toBe(false);
    expect(after.elapsedS).toBe(finishTime);

    // Reset clears timer & flags
    nav.reset();
    expect(nav.state.started).toBe(false);
    expect(nav.state.finished).toBe(false);
    expect(nav.state.elapsedS).toBe(0);
    expect(formatStageTime(125.4)).toBe('02:05.4');
  });

  it('detects off-route drift with accurate return angle and wrong-way driving', () => {
    const straight = new RallyNavigator({ points: [0, 0, 0, 500] });
    // Car 60 m to the right (-X = East) of the north-bound track, facing +Z (heading = 0):
    // Target point on stage is to the LEFT (+X) => returnAngleRad > 0
    const off = straight.update(-60, 100, 0, 15, 0.1);
    expect(off.offRoute).toBe(true);
    expect(off.offRouteM).toBeCloseTo(60, 1);
    expect(off.returnAngleRad).toBeGreaterThan(0.5);
    expect(off.returnAngleRad).toBeLessThan(Math.PI / 2);

    // Driving backwards along the stage (heading = Math.PI facing -Z) triggers wrongWay after > 0.4 s
    let ww = false;
    for (let i = 0; i < 6; i++) {
      ww = straight.update(0, 200 - i * 2, Math.PI, 12, 0.1).wrongWay;
    }
    expect(ww).toBe(true);
  });
});
