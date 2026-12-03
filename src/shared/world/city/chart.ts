/**
 * The city chart: a stereographic map of the planet centred on the city, flat for laying out and conformal, so
 * junctions and blocks keep their shapes and only their size changes, by the same factor in every direction.
 *
 * With D = 2·r·k (r the chart's radius, k its scale at the centre), (u, v) = (x, z) / D and q = u² + v², the unit
 * direction is n = (2u·E + 2v·S + (1 − q)·C) / (1 + q) and the scale is 1 / (k·(1 + q)); the other way,
 * x = D·(n·E) / (1 + n·C). Plain arithmetic, no trig: the same answer on every machine for the same centre and axes.
 */
import type { Vec3 } from '../../math';
import type { CityChart, CityChartData } from './types';

export function cityChart(data: CityChartData): CityChart {
  const { centre: C, east: E, south: S, radius, k } = data;
  const D = 2 * radius * k;
  return {
    ...data,
    toChart(dir: Vec3, out: [number, number] = [0, 0]): [number, number] {
      const l = Math.sqrt(dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]) || 1;
      const nc = (dir[0] * C[0] + dir[1] * C[1] + dir[2] * C[2]) / l;
      const f = D / (l * (1 + nc));
      out[0] = (dir[0] * E[0] + dir[1] * E[1] + dir[2] * E[2]) * f;
      out[1] = (dir[0] * S[0] + dir[1] * S[1] + dir[2] * S[2]) * f;
      return out;
    },
    toDir(x: number, z: number, out: Vec3 = [0, 0, 0]): Vec3 {
      const u = x / D;
      const v = z / D;
      const q = u * u + v * v;
      const inv = 1 / (1 + q);
      const a = 2 * u * inv;
      const b = 2 * v * inv;
      const c = (1 - q) * inv;
      out[0] = a * E[0] + b * S[0] + c * C[0];
      out[1] = a * E[1] + b * S[1] + c * C[1];
      out[2] = a * E[2] + b * S[2] + c * C[2];
      return out;
    },
    scaleAt(x: number, z: number): number {
      const u = x / D;
      const v = z / D;
      return 1 / (k * (1 + u * u + v * v));
    },
  };
}

/** Plain data for a chart centred on `centre` (unit), with east and south from the planet's +y as north. */
export function chartData(centre: Vec3, radius: number, k: number): CityChartData {
  // East is north × up; at a pole, any tangent will do.
  let ex = centre[2];
  let ey = 0;
  let ez = -centre[0];
  let l = Math.sqrt(ex * ex + ez * ez);
  if (l < 1e-6) {
    ex = 1;
    ez = 0;
    l = 1;
  }
  ex /= l;
  ez /= l;
  // South is east × up, so that (east, up, south) is right-handed like three.js's (x, y, z).
  const sx = ey * centre[2] - ez * centre[1];
  const sy = ez * centre[0] - ex * centre[2];
  const sz = ex * centre[1] - ey * centre[0];
  return { centre: [centre[0], centre[1], centre[2]], east: [ex, ey, ez], south: [sx, sy, sz], radius, k };
}
