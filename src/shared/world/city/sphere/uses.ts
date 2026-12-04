/**
 * A neighbourhood's square, set into a corner of a block on one of the cell's ring roads: a quarter or so of the cell's
 * built area, its two sides along the ring road and the radial (or the block's other front at that end), the rest of
 * the block an L of rows round it. Not a cut across the block, so the rows on both ring roads stay whole elsewhere.
 */
import { trueArea, type BlockDraft } from '../blocks';
import { area, clipHalf, pointIn, snap, snapP, snapUnit, type P } from '../geom';
import { BLOCKS } from '../params';
import type { CityChart } from '../types';

/** The share of a cell's built area its square aims at (the brief: a quarter to a third at most). */
export const SQUARE_SHARE = 0.25;

/**
 * Set a square into the corner of `block` at one end (`atEnd`: the far end) of its front along `road`, about `target`
 * true m². Returns [square, rest], or null when the block has no front on that road or would be left too small.
 */
export function cornerSquare(chart: CityChart, block: BlockDraft, road: number, atEnd: boolean, target: number): [BlockDraft, BlockDraft] | null {
  const poly = block.poly;
  const n = poly.length;
  // The run of edges along the road (the longest, if the road comes back).
  let bestI = -1;
  let bestLen = 0;
  let bestJ = -1;
  for (let i = 0; i < n; i++) {
    if (block.roads[i] !== road || block.roads[(i + n - 1) % n] === road) continue;
    let j = i;
    let len = 0;
    while (block.roads[j % n] === road && len < 1e9 && j < i + n) {
      const a = poly[j % n];
      const b = poly[(j + 1) % n];
      len += Math.hypot(b[0] - a[0], b[1] - a[1]);
      j++;
    }
    if (len > bestLen + 1e-9) {
      bestLen = len;
      bestI = i;
      bestJ = (j - 1) % n;
    }
  }
  if (bestI < 0) {
    // The whole outline on one road (cannot happen for a block of a cell, but keep it safe).
    return null;
  }
  const a = poly[bestI];
  const b = poly[(bestJ + 1) % n];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1) return null;
  // u along the front from the corner chosen, nrm into the block (the left of a counter-clockwise front).
  let ux = (b[0] - a[0]) / len;
  let uz = (b[1] - a[1]) / len;
  const nx = snapUnit(-uz);
  const nz = snapUnit(ux);
  const o = atEnd ? b : a;
  if (atEnd) {
    ux = -ux;
    uz = -uz;
  }
  ux = snapUnit(ux);
  uz = snapUnit(uz);
  const ou = o[0] * ux + o[1] * uz;
  const on = o[0] * nx + o[1] * nz;
  let depth = 0;
  for (const p of poly) depth = Math.max(depth, p[0] * nx + p[1] * nz - on);
  // Square-ish, but no deeper than half the block and no longer than 0.6 of the front; then scaled to the target.
  const sc = chart.scaleAt(o[0], o[1]);
  const want = Math.min(target, block.area - BLOCKS.restMin) / (sc * sc);
  if (want * sc * sc < BLOCKS.squareMin) return null;
  const shapeOf = (f: number): [number, number] => {
    let d = Math.min(depth * 0.5, Math.sqrt(want)) * f;
    let w = (want / Math.max(1e-6, Math.min(depth * 0.5, Math.sqrt(want)))) * f;
    w = Math.min(w, len * 0.6);
    d = Math.min(d, depth * 0.62);
    return [w, d];
  };
  const square = (w: number, d: number): P[] => clipHalf(clipHalf(poly, nx, nz, on + d), ux, uz, ou + w);
  let lo = 0.2;
  let hi = 2.5;
  for (let k = 0; k < 40; k++) {
    const f = (lo + hi) / 2;
    const [w, d] = shapeOf(f);
    if (area(square(w, d)) < want) lo = f;
    else hi = f;
  }
  const [w0, d0] = shapeOf((lo + hi) / 2);
  const w = snap(w0);
  const d = snap(d0);
  const c1 = ou + w;
  const c2 = on + d;
  const corner: P = [o[0] + ux * w + nx * d, o[1] + uz * w + nz * d];
  if (!pointIn(poly, corner[0], corner[1])) return null;

  // The rest: the outline outside the square, with the square's two inner sides in place of what it took.
  const inQ = (p: P) => p[0] * ux + p[1] * uz < c1 && p[0] * nx + p[1] * nz < c2;
  const rest: P[] = [];
  for (let i = 0; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    const pin = inQ(p);
    const qin = inQ(q);
    if (!pin) rest.push(p);
    if (pin === qin) continue;
    // Where the edge crosses the square's boundary: entering, the last of its half-planes to let it in; leaving, the
    // first to let it out.
    const tOf = (kx: number, kz: number, c: number) => {
      const dp = p[0] * kx + p[1] * kz - c;
      const dq = q[0] * kx + q[1] * kz - c;
      return dp === dq ? null : dp / (dp - dq);
    };
    const ts = [tOf(ux, uz, c1), tOf(nx, nz, c2)].filter((t): t is number => t !== null && t >= 0 && t <= 1);
    const t = pin ? Math.min(...ts) : Math.max(...ts);
    const x: P = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    if (!pin) {
      rest.push(x, corner);
    } else rest.push(x);
  }
  const sq = square(w, d);
  const tagged = poly.map((p, i) => ({ p, road: block.roads[i], pave: block.pavements[i] }));
  const part = (pts: P[]): BlockDraft | null => {
    const out: P[] = [];
    for (const p of pts) {
      const s = snapP(p[0], p[1]);
      const last = out[out.length - 1];
      if (!last || last[0] !== s[0] || last[1] !== s[1]) out.push(s);
    }
    while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
    if (out.length < 3 || area(out) < 1) return null;
    const from = out.map((p, i) => sourceEdge(tagged, p, out[(i + 1) % out.length]));
    const roads = from.map((e) => (e < 0 ? -1 : tagged[e].road));
    const pavements = from.map((e) => (e < 0 ? 0 : tagged[e].pave));
    return { ...block, poly: out, roads, pavements, area: trueArea(chart, out) };
  };
  const s = part(sq);
  const r = part(rest);
  if (!s || !r || r.area < BLOCKS.restMin * 0.8) return null;
  return [s, r];
}

/** The original edge a new edge lies along (-1: none, a side of the square). */
function sourceEdge(tagged: { p: P }[], p: P, q: P): number {
  const mx = (p[0] + q[0]) / 2;
  const mz = (p[1] + q[1]) / 2;
  for (let i = 0; i < tagged.length; i++) {
    const a = tagged[i].p;
    const b = tagged[(i + 1) % tagged.length].p;
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const l2 = ex * ex + ez * ez;
    if (l2 < 1e-9) continue;
    const t = ((mx - a[0]) * ex + (mz - a[1]) * ez) / l2;
    if (t < -0.001 || t > 1.001) continue;
    if (Math.abs((mx - a[0]) * ez - (mz - a[1]) * ex) / Math.sqrt(l2) < 0.05) return i;
  }
  return -1;
}
