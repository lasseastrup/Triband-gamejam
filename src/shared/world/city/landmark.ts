/** A landmark lot on its own in the middle of a plaza, square to the plaza's longest side. */
import { mixSeed } from '../../../core/rng';
import type { Lot } from '../lots';
import type { BlockDraft } from './blocks';
import { bearing, centroid, dist, pointIn, segDist2, snap, snapUnit, type P } from './geom';
import { LANDMARK } from './params';
import type { CityChart } from './types';

/**
 * The landmark stands square to the plaza's longest side: of the four ways that side's normal can face, the one
 * nearest the first gate (so its front still looks the way into town).
 */
export function squaredFacing(poly: readonly P[], toward: number): number {
  let best = 0;
  let bestL = -1;
  for (let i = 0; i < poly.length; i++) {
    const l = dist(poly[i], poly[(i + 1) % poly.length]);
    if (l > bestL + 1e-9) {
      bestL = l;
      best = i;
    }
  }
  const a = poly[best];
  const b = poly[(best + 1) % poly.length];
  // Out of the plaza: the right of a counter-clockwise edge.
  const out = bearing(b[1] - a[1], -(b[0] - a[0]));
  let pick = out;
  let off = Infinity;
  for (let k = 0; k < 4; k++) {
    const f = snapUnit((out + (k * Math.PI) / 2) % (2 * Math.PI));
    const d = Math.abs(f - toward);
    const sep = snapUnit(Math.min(d, 2 * Math.PI - d));
    if (sep < off - 1e-9) {
      off = sep;
      pick = f;
    }
  }
  return pick;
}

/** Chart metres from (x, z) to the nearest side of a polygon. */
function clearance(poly: readonly P[], x: number, z: number): number {
  let inner = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    inner = Math.min(inner, Math.sqrt(segDist2(x, z, a[0], a[1], b[0], b[1])));
  }
  return inner;
}

/**
 * The point of a polygon farthest from its sides, and how far that is (chart metres): the middle of the widest
 * circle it holds. A grid over it, then finer grids round the best point; ties go to the first point found.
 */
export function widestPoint(poly: readonly P[]): { at: P; r: number } {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (const [x, z] of poly) {
    x0 = Math.min(x0, x);
    z0 = Math.min(z0, z);
    x1 = Math.max(x1, x);
    z1 = Math.max(z1, z);
  }
  let step = Math.max(x1 - x0, z1 - z0) / 24;
  const [ccx, ccz] = centroid(poly);
  let best: P = [snap(ccx), snap(ccz)];
  let bestR = pointIn(poly, best[0], best[1]) ? clearance(poly, best[0], best[1]) : -1;
  let cx = (x0 + x1) / 2;
  let cz = (z0 + z1) / 2;
  let half = 12;
  for (let round = 0; round < 4 && step > 1e-3; round++) {
    for (let i = -half; i <= half; i++) {
      for (let k = -half; k <= half; k++) {
        const x = snap(cx + i * step);
        const z = snap(cz + k * step);
        if (!pointIn(poly, x, z)) continue;
        const r = clearance(poly, x, z);
        if (r > bestR + 1e-6) {
          bestR = r;
          best = [x, z];
        }
      }
    }
    cx = best[0];
    cz = best[1];
    step /= 4;
    half = 4;
  }
  return { at: best, r: Math.max(0, bestR) };
}

/**
 * The landmark on a plaza: a lot on its own at the plaza's middle (or at `at`), its front toward `facing`; as big as
 * leaves a forecourt of 4 m all round, up to the landmark's own size, and never over the plaza's edge.
 */
export function landmarkLot(chart: CityChart, level: number, seed: number, plaza: BlockDraft, facing: number, id: number, district: number, at?: P): Lot {
  const [cx, cz] = at ?? centroid(plaza.poly);
  const mx = snap(cx);
  const mz = snap(cz);
  // As big as leaves a forecourt of 4 m all round, up to the landmark's own size.
  let inner = Infinity;
  for (let i = 0; i < plaza.poly.length; i++) {
    const a = plaza.poly[i];
    const b = plaza.poly[(i + 1) % plaza.poly.length];
    inner = Math.min(inner, Math.sqrt(segDist2(mx, mz, a[0], a[1], b[0], b[1])));
  }
  const sc = chart.scaleAt(mx, mz);
  let side = snap(Math.max(9, Math.min(LANDMARK.width, (inner * sc - 4) * Math.SQRT2)));
  const dir = chart.toDir(mx, mz);
  const fx = snapUnit(Math.cos(facing));
  const fz = snapUnit(Math.sin(facing));
  // Its corners (chart metres, a hair inside) on the plaza: a narrow plaza takes a smaller landmark.
  const fits = (s: number): boolean => {
    const h = s / 2 / sc + 0.05;
    for (const [a, b] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
      if (!pointIn(plaza.poly, mx + (fx * a - fz * b) * h, mz + (fz * a + fx * b) * h)) return false;
    }
    return true;
  };
  while (side > 6 && !fits(side)) side = snap(side - 0.25);
  const q = chart.toDir(mx + fx * 0.05, mz + fz * 0.05);
  let tx = q[0] - dir[0];
  let ty = q[1] - dir[1];
  let tz = q[2] - dir[2];
  const k = tx * dir[0] + ty * dir[1] + tz * dir[2];
  tx -= dir[0] * k;
  ty -= dir[1] * k;
  tz -= dir[2] * k;
  const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
  return {
    id,
    district,
    dir: [snapUnit(dir[0]), snapUnit(dir[1]), snapUnit(dir[2])],
    level,
    front: [snapUnit(tx / tl), snapUnit(ty / tl), snapUnit(tz / tl)],
    width: side,
    depth: side,
    storeys: LANDMARK.storeys,
    use: 'landmark',
    sides: ['yard', 'yard', 'yard'],
    seed: mixSeed(seed, 0x1a4d),
  };
}

