/**
 * What the city's plan tells the buildings beyond the lots: each lot's district kind and paint slot and which landmark
 * it is (`cityContexts`), and the gaps between buildings a board could wedge in (`findGaps`).
 */
import type { Vec3 } from '../shared/math';
import { lotLocal, lotPoint, type Lot, type LotAxes } from '../shared/world/lots';
import type { CityPlan } from '../shared/world/city/sphere';
import { LANDMARK_STYLES, type DesignContext, type LandmarkStyle } from './design';

/** What the buildings read of a plan (any CityPlan has it). */
export type BuildingsPlan = Pick<CityPlan, 'seed' | 'lots' | 'lotBlocks' | 'landmarks' | 'blocks' | 'cells' | 'districts'>;

/** The plan of a world, when it has a city. */
export function worldPlan(world: object): BuildingsPlan | null {
  return (world as { city?: BuildingsPlan | null }).city ?? null;
}

/**
 * Per lot: its cell's kind (a cell keeps its own kind within a merged district), its district's paint slot, and its
 * landmark style: the first landmark is the central one, one on a quay is the lighthouse, the rest take the styles in
 * turn from a place the seed picks. A lot the plan does not know (another list) gets no context.
 */
export function cityContexts(plan: BuildingsPlan | null, lots: readonly Lot[]): DesignContext[] {
  if (!plan) return lots.map(() => ({}));
  const index = new Map<number, number>();
  plan.lots.forEach((l, i) => index.set(l.id, i));
  const styles = new Map<number, LandmarkStyle>();
  let k = plan.seed % LANDMARK_STYLES.length;
  plan.landmarks.forEach((id, n) => {
    const i = index.get(id);
    const quay = i !== undefined && plan.blocks[plan.lotBlocks[i]]?.use === 'quay';
    if (n === 0) styles.set(id, 'central');
    else if (quay) styles.set(id, 'lighthouse');
    else styles.set(id, LANDMARK_STYLES[k++ % LANDMARK_STYLES.length]);
  });
  return lots.map((lot) => {
    const i = index.get(lot.id);
    if (i === undefined || plan.lots[i] !== lot) return {};
    const block = plan.blocks[plan.lotBlocks[i]];
    const cell = block ? plan.cells[block.cell] : undefined;
    const district = plan.districts[lot.district];
    return {
      kind: cell?.kind ?? district?.kind,
      slot: district ? district.colour : -1,
      landmark: lot.use === 'landmark' ? styles.get(lot.id) : undefined,
    };
  });
}

/** A gap closed by a wall: drawn with lot `owner`'s building, from `a` to `b` in its own metres (x, z). */
export interface GapWall {
  owner: number;
  other: number;
  a: [number, number];
  b: [number, number];
  /** The way the other building's front faces at `b`, in the owner's metres (unit x, z): the wall stays behind it. */
  bFront: [number, number];
  /** Metres across the gap at the fronts and at the backs (as found). */
  front: number;
  back: number;
}

/** A gap narrower than this somewhere along it is one a board can wedge in (wider than a board, it can get in). */
export const WEDGE = 0.8;
/** Fronts closer than this already touch; farther apart than this, the gap is a way through and is left open. */
const TOUCH = 0.05;
const OPEN = 3;

const _p: Vec3 = [0, 0, 0];
const _q: Vec3 = [0, 0, 0];
const _l: Vec3 = [0, 0, 0];
const _m: Vec3 = [0, 0, 0];

/**
 * Pairs of neighbouring buildings on the same block, not built wall to wall, whose side gap is under WEDGE somewhere
 * between their fronts and backs (the wedges a concave front leaves between straight lots): each gets a wall across
 * its front, so the gap is closed at pavement level.
 */
export function findGaps(lots: readonly Lot[], axes: readonly LotAxes[], plan: BuildingsPlan | null): GapWall[] {
  const block = new Map<number, number>();
  if (plan) plan.lots.forEach((l, i) => block.set(l.id, plan.lotBlocks[i]));
  const out: GapWall[] = [];
  const reach = lots.map((l) => Math.hypot(l.width, l.depth) / 2);
  const corner = (i: number, side: number, front: boolean, out3: Vec3) =>
    lotPoint(axes[i], (side * lots[i].width) / 2, 0, ((front ? 1 : -1) * lots[i].depth) / 2, out3);
  for (let i = 0; i < lots.length; i++) {
    const a = lots[i];
    for (let j = i + 1; j < lots.length; j++) {
      const b = lots[j];
      if (plan && block.get(a.id) !== block.get(b.id)) continue;
      const cos = a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] + a.dir[2] * b.dir[2];
      if (cos < Math.cos((reach[i] + reach[j] + OPEN) / a.level)) continue;
      // Fronts facing about the same way: the same row.
      if (a.front[0] * b.front[0] + a.front[1] * b.front[1] + a.front[2] * b.front[2] < 0.5) continue;
      let best: GapWall | null = null;
      for (const si of [-1, 1]) {
        const sideI = a.sides[si < 0 ? 0 : 1];
        for (const sj of [-1, 1]) {
          const sideJ = b.sides[sj < 0 ? 0 : 1];
          if (sideI === 'joined' && sideJ === 'joined') continue;
          corner(i, si, true, _p);
          corner(j, sj, true, _q);
          const f = Math.hypot(_p[0] - _q[0], _p[1] - _q[1], _p[2] - _q[2]);
          if (best && f >= best.front) continue;
          lotLocal(axes[i], _q, _l);
          const qa: [number, number] = [_l[0], _l[2]];
          // A metre out of the other's front at that corner, seen from the owner: the way its front faces there.
          lotPoint(axes[j], (sj * b.width) / 2, 0, b.depth / 2 + 1, _m);
          lotLocal(axes[i], _m, _m);
          const fl = Math.hypot(_m[0] - qa[0], _m[2] - qa[1]) || 1;
          const bFront: [number, number] = [(_m[0] - qa[0]) / fl, (_m[2] - qa[1]) / fl];
          corner(i, si, false, _p);
          corner(j, sj, false, _q);
          const bk = Math.hypot(_p[0] - _q[0], _p[1] - _q[1], _p[2] - _q[2]);
          best = { owner: i, other: j, a: [(si * a.width) / 2, a.depth / 2], b: qa, bFront, front: f, back: bk };
        }
      }
      if (!best || best.front < TOUCH || best.front > OPEN) continue;
      if (Math.min(best.front, best.back) >= WEDGE) continue;
      out.push(best);
    }
  }
  return out;
}
