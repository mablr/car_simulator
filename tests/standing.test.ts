import { describe, expect, it } from 'vitest';
import { ALPINE_A110, RED_BULL_RB19 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { floatSpeed, ploughs, soak, type Soaked } from '../src/physics/standing';
import { Vehicle } from '../src/physics/vehicle';
import { braking, drive, rolling, uniform } from './runs';

const wade = (depth: number, speed: number, { tread = 7, pressure = 215e3, wet = 1, behind = false } = {}) => {
  const out: Soaked = { grip: 1, lift: 0, fade: 0, drag: 0, splash: 0 };
  soak('asphalt', wet, depth, speed, tread, pressure, 0.205, behind, out);
  return { ...out };
};

describe('water on the road', () => {
  it('floats a tyre at about the speed Horne found, 6.35 sqrt(kPa) km/h, sooner with less air or tread', () => {
    const horne = 6.35 * Math.sqrt(215);
    const own = floatSpeed(0.008, 215e3, 7, 0.8) * 3.6;
    expect(own / horne).toBeGreaterThan(0.85);
    expect(own / horne).toBeLessThan(1.15);
    expect(floatSpeed(0.008, 140e3, 7, 0.8)).toBeLessThan(floatSpeed(0.008, 215e3, 7, 0.8));
    expect(floatSpeed(0.008, 215e3, 0, 0.8)).toBeLessThan(floatSpeed(0.008, 215e3, 7, 0.8));
    expect(floatSpeed(0.008, 215e3, 7, 0.8)).toBeLessThan(floatSpeed(0.002, 215e3, 7, 0.8));
  });

  it('carries the load with the square of the speed, but no film that the grooves swallow', () => {
    const slow = wade(0.02, 10), fast = wade(0.02, 20);
    expect(fast.lift / slow.lift).toBeCloseTo(4, 5);
    expect(wade(0.02, 40).lift).toBeGreaterThan(0.95);
    expect(wade(0.02, 40).grip).toBeLessThan(0.1);
    expect(wade(0, 40).lift).toBe(0);
    expect(wade(0, 40, { tread: 0 }).lift).toBeGreaterThan(0.2);
    expect(wade(0.006, 25, { behind: true }).lift).toBeLessThan(wade(0.006, 25).lift);
  });

  it('holds a wading tyre back by the push of the water it moves', () => {
    // At most the momentum of all the water in its way, stopped dead: rho b h v²
    const all = 1000 * 0.205 * 0.02 * 20 * 20;
    const { drag, splash } = wade(0.02, 20, { wet: 0 });
    expect(drag).toBeGreaterThan(0.15 * all);
    expect(drag).toBeLessThan(0.5 * all);
    expect(splash).toBeCloseTo(0.205 * 0.02 * 20, 6);
  });

  it('holds back a body that dips into it, more so the faster and the deeper, and not one that clears it', () => {
    const lost = (dips: number, speed: number) => speed * (1 - ploughs(dips, 1.8, 1200, speed, 0.1));
    expect(lost(-0.05, 25)).toBe(0);
    expect(lost(0.05, 25)).toBeGreaterThan(0.3);
    expect(lost(0.05, 25)).toBeLessThan(1);
    expect(lost(0.05, 25)).toBeGreaterThan(3 * lost(0.05, 12));
    expect(lost(0.1, 25)).toBeGreaterThan(1.8 * lost(0.05, 25));
  });

  it('pulls the car towards the side whose wheels run through a puddle', () => {
    const pull = (left: number, right: number) => {
      const car = rolling(ALPINE_A110, 90);
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      const v = car.speed;
      drive(car, 0.4, () => {
        car.puddle[0] = car.puddle[2] = left;
        car.puddle[1] = car.puddle[3] = right;
        return {};
      });
      return { yaw: car.angularVelocity.y, lost: v - car.speed };
    };
    expect(pull(0.02, 0).yaw).toBeGreaterThan(0.02);
    expect(pull(0, 0.02).yaw).toBeLessThan(-0.02);
    expect(Math.abs(pull(0.02, 0.02).yaw)).toBeLessThan(0.005);
    expect(pull(0.02, 0.02).lost).toBeGreaterThan(pull(0, 0).lost + 0.4);
  });

  it('makes locked wheels slide on much further than turning ones, more so the faster', () => {
    const wetStop = (kmh: number, abs: boolean) => {
      const car = rolling(ALPINE_A110, kmh, FLAT, 1);
      car.absEnabled = abs;
      const { z } = car.position;
      drive(car, 30, () => ({ brake: 1 }), () => car.speed < 0.3);
      return car.position.z - z;
    };
    const at60 = wetStop(60, false) / wetStop(60, true), at120 = wetStop(120, false) / wetStop(120, true);
    expect(at60).toBeGreaterThan(1.15);
    expect(at120).toBeGreaterThan(at60);
    // Published wet stops of road cars from 100 km/h lie between some 38 and 50 m
    const usual = braking(ALPINE_A110, 100, FLAT, 1);
    expect(usual).toBeGreaterThan(37);
    expect(usual).toBeLessThan(50);
  });

  it('is told to the stability control, which then expects no more than the road gives', () => {
    const car = rolling(ALPINE_A110, 80, FLAT, 1);
    expect(car.footing).toBeGreaterThan(0.7);
    expect(car.footing).toBeLessThan(0.9);
    for (let i = 0; i < 4; i++) car.puddle[i] = 0.03;
    drive(car, 0.05, () => ({}));
    expect(car.footing).toBeLessThan(0.45);
    expect(rolling(ALPINE_A110, 80).footing).toBe(1);
    expect(rolling(ALPINE_A110, 80, uniform('cobbles', 0.86, 1.3)).footing).toBeCloseTo(0.86, 5);
  });

  it('sees a Formula 1 car change to grooved tyres while it stands, and back', () => {
    const car = new Vehicle(RED_BULL_RB19, FLAT);
    expect(car.wheels[0].tire.onRain).toBe(false);
    car.wet = 0.8;
    drive(car, 0.01, () => ({}));
    expect(car.wheels.every((w) => w.tire.onRain && w.tire.grooves > 3)).toBe(true);
    car.velocity.z = 40;
    car.wet = 0;
    drive(car, 0.01, () => ({}));
    expect(car.wheels[0].tire.onRain).toBe(true); // not on the move
    car.reset();
    expect(car.wheels[0].tire.onRain).toBe(false);
  });
});
