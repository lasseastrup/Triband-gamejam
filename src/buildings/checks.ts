/**
 * Checks on built buildings, shared by the unit tests and the dev page's smoke: the shared walls of a terrace row are
 * covered once (no gap, no two faces in one plane), the meshes hold only numbers, and no piece is longer than the
 * mesher allows.
 */
import { lotAxes, lotLocal, lotPoint, type Lot } from '../shared/world/lots';
import type { Vec3 } from '../shared/math';
import { FOUNDATION, designBuilding } from './design';
import { buildInto, type BuildQuality, type Seg } from './geometry';
import { MAX_EDGE, Mesher, type MeshArrays } from './mesher';
import { findNeighbours, type Placed } from './row';
import { sideProfile } from './geometry';

export interface RowReport {
  /** Pairs of lots wall to wall that were checked. */
  pairs: number;
  /** Points sampled on the shared walls; those covered by no face though a wall stands there; by two or more. */
  samples: number;
  gaps: number;
  doubles: number;
  /** The largest distance (metres) between the two buildings' front corners on a shared wall, at 0 and 6 m up (at one radius). */
  cornerGap: number;
  problems: string[];
}

const at = (segs: readonly Seg[], u: number): number | null => {
  for (const g of segs) if (u >= g.u0 - 1e-9 && u <= g.u1 + 1e-9) return g.y0 + ((g.y1 - g.y0) * (u - g.u0)) / Math.max(1e-9, g.u1 - g.u0);
  return null;
};

/**
 * Builds a row's buildings one by one (each with its neighbours) and samples every shared wall: each point where one
 * wall stands over the other must lie in exactly one face of the two buildings' meshes, and no point in two.
 */
export function checkRow(lots: readonly Lot[], quality: BuildQuality = 'medium', step = 0.2): RowReport {
  const placed: Placed[] = lots.map((lot) => ({ lot, axes: lotAxes(lot), design: designBuilding(lot) }));
  const nbs = findNeighbours(placed);
  const meshes: MeshArrays[] = placed.map((p, i) => {
    const m = new Mesher();
    buildInto(m, p.design, p.axes, { quality, neighbours: nbs[i] });
    return m.arrays();
  });
  const report: RowReport = { pairs: 0, samples: 0, gaps: 0, doubles: 0, cornerGap: 0, problems: [] };
  const loc: Vec3 = [0, 0, 0];
  for (let i = 0; i < placed.length; i++) {
    const right = nbs[i].right;
    if (!right?.length) continue;
    const A = placed[i];
    const x1 = A.design.tiers[0].x1;
    const z0 = A.design.tiers[0].z0;
    const z1 = A.design.tiers[0].z1;
    // Which building stands there: the one whose left wall lies on this one's right.
    const j = placed.findIndex((p, k) => {
      if (k === i || p.design.sides.left !== 'joined') return false;
      const q = lotPoint(p.axes, p.design.tiers[0].x0, 0, 0);
      lotLocal(A.axes, q, loc);
      return Math.abs(loc[0] - x1) < 0.05 && Math.abs(loc[2]) < 0.5 * A.lot.depth;
    });
    if (j < 0) continue;
    report.pairs++;
    const B = placed[j];
    for (const y of [0, 6]) {
      const pa = lotPoint(A.axes, x1, y, z1);
      // At the same radius: B's y counts from its own level.
      const pb = lotPoint(B.axes, B.design.tiers[0].x0, y + A.lot.level - B.lot.level, B.design.tiers[0].z1);
      report.cornerGap = Math.max(report.cornerGap, Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]));
    }
    // Faces lying on the shared plane, from both meshes, flattened to (u along A's right side, y).
    const tris: number[][] = [];
    for (const k of [i, j]) {
      const m = meshes[k];
      const p = m.position;
      const flat: number[] = [];
      for (let v = 0; v < p.length; v += 3) {
        lotLocal(A.axes, [p[v], p[v + 1], p[v + 2]], loc);
        flat.push(loc[0], z1 - loc[2], loc[1]);
      }
      for (let t = 0; t < m.index.length; t += 3) {
        const a = m.index[t] * 3, b = m.index[t + 1] * 3, c = m.index[t + 2] * 3;
        if (Math.abs(flat[a] - x1) > 0.02 || Math.abs(flat[b] - x1) > 0.02 || Math.abs(flat[c] - x1) > 0.02) continue;
        tris.push([flat[a + 1], flat[a + 2], flat[b + 1], flat[b + 2], flat[c + 1], flat[c + 2], k]);
      }
    }
    const mine = sideProfile(A.design, 'right');
    const theirs = right.flatMap((n) => n.segs);
    const L = z1 - z0;
    for (let u = step / 2 + 0.013; u < L; u += step) {
      const ta = at(mine, u) ?? -Infinity;
      const tb = at(theirs, u) ?? -Infinity;
      const top = Math.max(ta, tb);
      for (let y = -FOUNDATION + step / 2 + 0.007; y < top + 1; y += step) {
        // Skip points within a few centimetres of an outline (the tops, where one wall gives way to the other).
        if (Math.abs(y - ta) < 0.04 || Math.abs(y - tb) < 0.04) continue;
        // How many of the two buildings have a face here (a point on an edge between two of one's faces counts once).
        let by = 0;
        for (const t of tris) if (inTri(u, y, t)) by |= t[6] === i ? 1 : 2;
        const n = (by & 1) + (by >> 1);
        report.samples++;
        // Under both tops the wall is inside both buildings: nobody sees it, and neither draws it.
        const want = y < top && y > Math.min(ta, tb) ? 1 : 0;
        if (want === 1 && n === 0) {
          report.gaps++;
          if (report.problems.length < 12) report.problems.push(`gap between ${A.lot.id} and ${B.lot.id} at u ${u.toFixed(2)} y ${y.toFixed(2)}`);
        }
        if (n > 1) {
          report.doubles++;
          if (report.problems.length < 12) report.problems.push(`two faces between ${A.lot.id} and ${B.lot.id} at u ${u.toFixed(2)} y ${y.toFixed(2)}`);
        }
      }
    }
  }
  return report;
}

function inTri(x: number, y: number, t: number[]): boolean {
  const [ax, ay, bx, by, cx, cy] = t;
  const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  if (Math.abs(d) < 1e-12) return false;
  const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
  const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
  const l3 = 1 - l1 - l2;
  return l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6;
}

/** True when every number in the mesh is a number. */
export function finiteMesh(m: MeshArrays): boolean {
  for (const a of [m.position, m.normal, m.wall]) for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false;
  return true;
}

/** The longest edge of any triangle measured along the ground (metres), in the lot's frame. */
export function longestGroundEdge(m: MeshArrays, lot: Lot): number {
  const axes = lotAxes(lot);
  const loc: Vec3 = [0, 0, 0];
  const flat: number[] = [];
  for (let v = 0; v < m.position.length; v += 3) {
    lotLocal(axes, [m.position[v], m.position[v + 1], m.position[v + 2]], loc);
    flat.push(loc[0], loc[2]);
  }
  let worst = 0;
  for (let t = 0; t < m.index.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = m.index[t + e] * 2;
      const b = m.index[t + ((e + 1) % 3)] * 2;
      worst = Math.max(worst, Math.hypot(flat[a] - flat[b], flat[a + 1] - flat[b + 1]));
    }
  }
  return worst;
}

export { MAX_EDGE };
