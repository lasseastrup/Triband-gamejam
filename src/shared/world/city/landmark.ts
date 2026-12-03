/** A landmark lot on its own in the middle of a plaza, square to the plaza's longest side. */
import { mixSeed } from '../../../core/rng';
import type { Lot } from '../lots';
import type { BlockDraft } from './blocks';
import { bearing, centroid, dist, segDist2, snap, snapUnit, type P } from './geom';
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

/** The landmark on the central plaza: a lot on its own at the plaza's middle, its front toward the first gate. */
export function landmarkLot(chart: CityChart, level: number, seed: number, plaza: BlockDraft, facing: number, id: number, district: number): Lot {
  const [cx, cz] = centroid(plaza.poly);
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
  const side = snap(Math.max(9, Math.min(LANDMARK.width, (inner * sc - 4) * Math.SQRT2)));
  const dir = chart.toDir(mx, mz);
  const fx = snapUnit(Math.cos(facing));
  const fz = snapUnit(Math.sin(facing));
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

