/**
 * Who stands against whom. A lot only knows what its sides face; a terrace row's shared walls need the building next
 * door: for each `joined` side, the neighbours whose lot edge lies on that side (found by carrying their edges into
 * this lot's frame with lotPoint and lotLocal), with their wall profiles carried over too, so `exposedPieces` can
 * leave out what the neighbour draws.
 */
import { lotLocal, lotPoint, type Lot, type LotAxes } from '../shared/world/lots';
import type { Vec3 } from '../shared/math';
import { SIDES, type BuildingDesign, type Side } from './design';
import { FOUNDATION } from './design';
import { sideLen, sideProfile, wallPoint, type NeighbourProfile } from './geometry';

export interface Placed {
  lot: Lot;
  axes: LotAxes;
  design: BuildingDesign;
}

/** How far (metres) a neighbour's edge may lie off this lot's edge and still count as standing on it. */
const ON_EDGE = 0.05;

const tmp: Vec3 = [0, 0, 0];
const loc: Vec3 = [0, 0, 0];

/** Metres along side `s` of the lot's ground rectangle at local (x, z), and how far off that side's line. */
function onSide(s: Side, r: { x0: number; x1: number; z0: number; z1: number }, x: number, z: number): [number, number] {
  switch (s) {
    case 'front':
      return [x - r.x0, Math.abs(z - r.z1)];
    case 'right':
      return [r.z1 - z, Math.abs(x - r.x1)];
    case 'back':
      return [r.x1 - x, Math.abs(z - r.z0)];
    default:
      return [z - r.z0, Math.abs(x - r.x0)];
  }
}

/**
 * For every placed building, the neighbours' profiles on each of its joined sides. `from` and `to` take a slice of
 * the buildings (a bake in slices), written into `out`.
 */
export function findNeighbours(
  placed: readonly Placed[],
  from = 0,
  to = placed.length,
  out: Partial<Record<Side, NeighbourProfile[]>>[] = placed.map(() => ({})),
): Partial<Record<Side, NeighbourProfile[]>>[] {
  const reach = placed.map((p) => Math.hypot(p.lot.width, p.lot.depth) / 2);
  for (let i = from; i < to; i++) {
    const me = placed[i];
    const joined = SIDES.filter((s) => me.design.sides[s] === 'joined');
    if (!joined.length) continue;
    const R = me.design.tiers[0];
    for (let j = 0; j < placed.length; j++) {
      if (i === j) continue;
      const nb = placed[j];
      const d = me.lot.dir;
      const e = nb.lot.dir;
      const cos = d[0] * e[0] + d[1] * e[1] + d[2] * e[2];
      if (cos < Math.cos((reach[i] + reach[j] + 1) / me.lot.level)) continue;
      const NR = nb.design.tiers[0];
      for (const ns of SIDES) {
        const NL = sideLen(ns, NR);
        // Its edge's two ends, in this lot's frame.
        const ends: [number, number][] = [];
        for (const u of [0, NL]) {
          const p = wallPoint(ns, NR, u, 0);
          lotPoint(nb.axes, p[0], 0, p[2], tmp);
          lotLocal(me.axes, tmp, loc);
          ends.push([loc[0], loc[2]]);
        }
        for (const s of joined) {
          const [m0, off0] = onSide(s, R, ends[0][0], ends[0][1]);
          const [m1, off1] = onSide(s, R, ends[1][0], ends[1][1]);
          // On this side's line, facing it (running the other way), and overlapping it.
          if (off0 > ON_EDGE || off1 > ON_EDGE || m1 >= m0) continue;
          const L = sideLen(s, R);
          if (Math.min(m0, L) - Math.max(m1, 0) < 0.05) continue;
          const dh = nb.lot.level - me.lot.level;
          const map = (u: number) => m0 + ((m1 - m0) * u) / NL;
          const segs = sideProfile(nb.design, ns).map((g) => ({ u0: map(g.u1), u1: map(g.u0), y0: g.y1 + dh, y1: g.y0 + dh, tier: g.tier }));
          (out[i][s] ??= []).push({ segs, bottom: -FOUNDATION + dh });
        }
      }
    }
  }
  return out;
}
