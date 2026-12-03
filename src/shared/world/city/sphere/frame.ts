/**
 * Polar places round the city's centre: a distance along the ground (true metres at the city's level) and a bearing
 * (radians from the frame's east toward its south). The skeleton is laid out in these, from snapped numbers, so every
 * cell that draws a road draws it from the same directions.
 */
import type { Vec3 } from '../../../math';
import { snapUnit } from '../geom';
import type { CityFrame } from './types';

export const TAU = 2 * Math.PI;

/** The unit direction `rho` metres from the centre along bearing `theta` (snapped to 1e-9). */
export function polarDir(f: CityFrame, level: number, rho: number, theta: number, out: Vec3 = [0, 0, 0]): Vec3 {
  const a = rho / level;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const ct = Math.cos(theta);
  const st = Math.sin(theta);
  const C = f.centre;
  const E = f.east;
  const S = f.south;
  out[0] = snapUnit(C[0] * ca + (E[0] * ct + S[0] * st) * sa);
  out[1] = snapUnit(C[1] * ca + (E[1] * ct + S[1] * st) * sa);
  out[2] = snapUnit(C[2] * ca + (E[2] * ct + S[2] * st) * sa);
  return out;
}

/** Distance from the centre (metres along the ground at `level`) and bearing in [0, 2π) of a direction. */
export function polarOf(f: CityFrame, level: number, d: Vec3, out: [number, number] = [0, 0]): [number, number] {
  const l = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]) || 1;
  const c = (d[0] * f.centre[0] + d[1] * f.centre[1] + d[2] * f.centre[2]) / l;
  const x = d[0] * f.east[0] + d[1] * f.east[1] + d[2] * f.east[2];
  const z = d[0] * f.south[0] + d[1] * f.south[1] + d[2] * f.south[2];
  out[0] = Math.acos(c < -1 ? -1 : c > 1 ? 1 : c) * level;
  let t = Math.atan2(z, x);
  if (t < 0) t += TAU;
  out[1] = t;
  return out;
}

/** Unit tangent at `a` toward `b` (both unit): the heading of the great circle from a to b. */
export function headingTo(a: Vec3, b: Vec3): Vec3 {
  const k = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  let x = b[0] - a[0] * k;
  let y = b[1] - a[1] * k;
  let z = b[2] - a[2] * k;
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  x /= l;
  y /= l;
  z /= l;
  return [snapUnit(x), snapUnit(y), snapUnit(z)];
}

/** Metres along the ground (at `level`) between two unit directions. */
export function groundDist(a: Vec3, b: Vec3, level: number): number {
  // The chord is robust where acos of the dot is not (near zero).
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  const c = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return 2 * Math.asin(Math.min(1, c / 2)) * level;
}

/** A frame from a centre (unit, snapped): east from the planet's +y as north, south = east × up. */
export function frameAt(centre: Vec3): CityFrame {
  let ex = centre[2];
  let ez = -centre[0];
  let l = Math.sqrt(ex * ex + ez * ez);
  if (l < 1e-6) {
    ex = 1;
    ez = 0;
    l = 1;
  }
  ex /= l;
  ez /= l;
  const sx = -ez * centre[1];
  const sy = ez * centre[0] - ex * centre[2];
  const sz = ex * centre[1];
  return {
    centre: [centre[0], centre[1], centre[2]],
    east: [snapUnit(ex), 0, snapUnit(ez)],
    south: [snapUnit(sx), snapUnit(sy), snapUnit(sz)],
  };
}
