export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const RPM = 60 / (2 * Math.PI);
export const G = 9.81;
/** kg/m³ at 20 °C and sea level. One number for the car, its aids and its driver, or they expect different downforce. */
export const AIR_DENSITY = 1.2;
