/**
 * How much of the city's streets have a wall: the share of the length of every built block's street fronts that has a
 * lot standing on it. It is the number that tells a street from a car park, so the plan reports it and the tests hold
 * it up.
 */
import type { Vec3 } from '../../math';
import { lotAxes, lotPoint, type Lot } from '../lots';
import { dist, pointIn, type P } from './geom';
import type { CityChart } from './types';

/** Samples along a front (chart metres apart), and how far in from the pavement's back each is tested. */
const STEP = 0.5;
const IN = 1;
/** A works lot stands back behind its loading apron: its front counts out to the pavement. */
export const APRON = 3.5;

/** A lot's ground floor in the chart, with its apron when it has one (corners, counter-clockwise from back left). */
export function lotQuad(chart: CityChart, lot: Lot, apron = 0): P[] {
  const ax = lotAxes(lot);
  const w = lot.width / 2;
  const d = lot.depth / 2;
  const v: Vec3 = [0, 0, 0];
  const out: P[] = [];
  for (const [x, z] of [[-w, -d], [w, -d], [w, d + apron], [-w, d + apron]]) {
    const c = chart.toChart(lotPoint(ax, x, 0, z, v));
    out.push([c[0], c[1]]);
  }
  return out;
}

export interface FrontCover {
  /** Chart metres of street front on built blocks, and how many of them have a lot on them. */
  total: number;
  covered: number;
}

/**
 * Street fronts of the given blocks (edges facing a road over a pavement) and the length with a lot on them. `blocks`
 * are outlines with their edges' roads; `lots` with the block each stands on.
 */
export function frontCover(
  chart: CityChart,
  blocks: readonly { poly: readonly P[]; roads: readonly number[]; pavements: readonly number[]; built: boolean }[],
  lots: readonly Lot[],
  lotBlocks: readonly number[],
): FrontCover {
  const quads: P[][][] = blocks.map(() => []);
  lots.forEach((l, i) => {
    if (l.use !== 'landmark') quads[lotBlocks[i]]?.push(lotQuad(chart, l, l.use === 'works' ? APRON : 0));
  });
  let total = 0;
  let covered = 0;
  blocks.forEach((b, bi) => {
    if (!b.built) return;
    const n = b.poly.length;
    for (let e = 0; e < n; e++) {
      if (b.roads[e] < 0 || b.pavements[e] <= 0) continue;
      const a = b.poly[e];
      const c = b.poly[(e + 1) % n];
      const len = dist(a, c);
      if (len <= 0) continue;
      const ux = (c[0] - a[0]) / len;
      const uz = (c[1] - a[1]) / len;
      const steps = Math.max(1, Math.round(len / STEP));
      let hit = 0;
      for (let s = 0; s < steps; s++) {
        const u = ((s + 0.5) / steps) * len;
        // A step in from the front, along the block's inward normal (its left).
        const x = a[0] + ux * u - uz * IN;
        const z = a[1] + uz * u + ux * IN;
        if (quads[bi].some((q) => pointIn(q, x, z))) hit++;
      }
      total += len;
      covered += (len * hit) / steps;
    }
  });
  return { total, covered };
}
