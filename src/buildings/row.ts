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

/** Metres beyond two lots' half diagonals within which `nearLots` lists them for each other (findNeighbours and findEaveRoom ask for less). */
const NEAR = 1;

/**
 * For every placed building, the others whose lots could stand within NEAR metres of it, in ascending order: a grid
 * over the lots' directions (cells as wide as the widest pair can reach) instead of every lot against every other.
 * The callers keep their own exact test, so a list holds more than they take, never less.
 */
export function nearLots(placed: readonly Placed[]): number[][] {
  const n = placed.length;
  const out: number[][] = placed.map(() => []);
  if (!n) return out;
  let maxReach = 0;
  let level = Infinity;
  for (const p of placed) {
    maxReach = Math.max(maxReach, Math.hypot(p.lot.width, p.lot.depth) / 2);
    level = Math.min(level, p.lot.level);
  }
  // Two lots within reach are at most this far apart along the chord of the smallest level's sphere.
  const cell = 2 * maxReach + NEAR;
  const key = (i: number, j: number, k: number) => `${i},${j},${k}`;
  const at = placed.map((p) => p.lot.dir.map((c) => Math.floor((c * level) / cell)));
  const grid = new Map<string, number[]>();
  at.forEach((c, i) => {
    const k = key(c[0], c[1], c[2]);
    let l = grid.get(k);
    if (!l) grid.set(k, (l = []));
    l.push(i);
  });
  for (let i = 0; i < n; i++) {
    const c = at[i];
    const l = out[i];
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let d = -1; d <= 1; d++) {
          const g = grid.get(key(c[0] + a, c[1] + b, c[2] + d));
          if (g) for (const j of g) if (j !== i) l.push(j);
        }
    l.sort((x, y) => x - y);
  }
  return out;
}

/**
 * For every placed building, the neighbours' profiles on each of its joined sides. `from` and `to` take a slice of
 * the buildings (a bake in slices), written into `out`; `near` is `nearLots` (worked out here when not given).
 */
export function findNeighbours(
  placed: readonly Placed[],
  from = 0,
  to = placed.length,
  out: Partial<Record<Side, NeighbourProfile[]>>[] = placed.map(() => ({})),
  near: readonly (readonly number[])[] = nearLots(placed),
): Partial<Record<Side, NeighbourProfile[]>>[] {
  const reach = placed.map((p) => Math.hypot(p.lot.width, p.lot.depth) / 2);
  for (let i = from; i < to; i++) {
    const me = placed[i];
    const joined = SIDES.filter((s) => me.design.sides[s] === 'joined');
    if (!joined.length) continue;
    const R = me.design.tiers[0];
    for (const j of near[i]) {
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

/** What an eave keeps clear of a neighbour's wall (metres). */
const EAVE_CLEAR = 0.03;

/** Clips a convex polygon (x, z pairs) to x ≥ v (k = 0) or z ≥ v (k = 1) when `sign` is 1, ≤ v when −1. */
function clip(poly: [number, number][], k: 0 | 1, v: number, sign: 1 | -1): [number, number][] {
  const out: [number, number][] = [];
  for (let n = 0; n < poly.length; n++) {
    const a = poly[n];
    const b = poly[(n + 1) % poly.length];
    const da = (a[k] - v) * sign;
    const db = (b[k] - v) * sign;
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/**
 * Room for the eaves: for every building with a pitched roof, how far its roof may reach past its top tier's walls on
 * each open side before it would run into a neighbour standing as high as the eave (a lot 10 cm away on a straight
 * row, or one a turning row swings close). A side with nobody near is left out (its full eave). Where the neighbour has
 * eaves of its own, each takes half the gap. The corners past a wall's ends count for the sides (left and right).
 * `from` and `to` take a slice of the buildings (a bake in slices), written into `out`; `near` is `nearLots`.
 */
export function findEaveRoom(
  placed: readonly Placed[],
  from = 0,
  to = placed.length,
  out: Partial<Record<Side, number>>[] = placed.map(() => ({})),
  near: readonly (readonly number[])[] = nearLots(placed),
): Partial<Record<Side, number>>[] {
  const reach = placed.map((p) => Math.hypot(p.lot.width, p.lot.depth) / 2);
  for (let i = from; i < to; i++) {
    const me = placed[i];
    const d = me.design;
    if (d.roof.kind === 'flat') continue;
    const R = d.tiers[d.tiers.length - 1];
    const E = Math.max(d.roof.eave, 0.25) + 0.05;
    // The eave's underside, above this lot's level: a neighbour lower than that is overhung, not run into.
    const under = R.y1 - E * Math.tan(d.roof.pitch) - 0.25;
    const sides = SIDES.filter((s) => d.sides[s] !== 'joined');
    const strips: Record<Side, { x0: number; x1: number; z0: number; z1: number; out: (x: number, z: number) => number }> = {
      front: { x0: R.x0 + 0.05, x1: R.x1 - 0.05, z0: R.z1, z1: R.z1 + E, out: (_x, z) => z - R.z1 },
      back: { x0: R.x0 + 0.05, x1: R.x1 - 0.05, z0: R.z0 - E, z1: R.z0, out: (_x, z) => R.z0 - z },
      right: { x0: R.x1, x1: R.x1 + E, z0: R.z0 - E, z1: R.z1 + E, out: (x) => x - R.x1 },
      left: { x0: R.x0 - E, x1: R.x0, z0: R.z0 - E, z1: R.z1 + E, out: (x) => R.x0 - x },
    };
    // Everything a roof's overhang could reach, in this lot's metres: a neighbour's tier outside it needs no clipping.
    const bx0 = R.x0 - E, bx1 = R.x1 + E, bz0 = R.z0 - E, bz1 = R.z1 + E;
    for (const j of near[i]) {
      const nb = placed[j];
      const a = me.lot.dir;
      const b = nb.lot.dir;
      if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < Math.cos((reach[i] + reach[j] + E + 0.5) / me.lot.level)) continue;
      // Its middle in this lot's metres: a lot whose every point is off the overhangs' box needs no more.
      lotLocal(me.axes, b, loc);
      const slack = reach[j] + 0.5;
      if (loc[0] > bx1 + slack || loc[0] < bx0 - slack || loc[2] > bz1 + slack || loc[2] < bz0 - slack) continue;
      const dh = nb.lot.level - me.lot.level;
      const halve = nb.design.roof.kind !== 'flat';
      nb.design.tiers.forEach((t, k) => {
        const top = (k === nb.design.tiers.length - 1 ? nb.design.height : t.y1 + 1) + dh;
        if (top < under || t.y0 + dh > d.height) return;
        const poly: [number, number][] = [
          [t.x0, t.z0],
          [t.x1, t.z0],
          [t.x1, t.z1],
          [t.x0, t.z1],
        ].map(([x, z]) => {
          lotPoint(nb.axes, x, 0, z, tmp);
          lotLocal(me.axes, tmp, loc);
          return [loc[0], loc[2]] as [number, number];
        });
        let px0 = Infinity, px1 = -Infinity, pz0 = Infinity, pz1 = -Infinity;
        for (const q of poly) {
          px0 = Math.min(px0, q[0]);
          px1 = Math.max(px1, q[0]);
          pz0 = Math.min(pz0, q[1]);
          pz1 = Math.max(pz1, q[1]);
        }
        if (px0 > bx1 || px1 < bx0 || pz0 > bz1 || pz1 < bz0) return;
        for (const s of sides) {
          const st = strips[s];
          let p = clip(poly, 0, st.x0, 1);
          p = clip(p, 0, st.x1, -1);
          p = clip(p, 1, st.z0, 1);
          p = clip(p, 1, st.z1, -1);
          if (!p.length) continue;
          let gap = Infinity;
          for (const q of p) gap = Math.min(gap, st.out(q[0], q[1]));
          const room = Math.max(0, (halve ? gap / 2 : gap) - EAVE_CLEAR);
          if (room < (out[i][s] ?? Infinity)) out[i][s] = room;
        }
      });
    }
  }
  return out;
}
