/**
 * Flat geometry for the plan, in chart metres. Polygons are arrays of [x, z] with a positive shoelace area, so the
 * inside of edge i (from point i to point i + 1) is on its left, toward (−dz, dx).
 *
 * Every number the plan keeps is snapped (`snap`, a centimetre; `snapUnit`, 1e-9 for unit vectors and the like), so a
 * phone and the server, whose Math.sin and friends differ in the last bit, make the same choices: everything after a
 * snap is plain arithmetic, which IEEE makes the same everywhere.
 */
export type P = [number, number];

export const snap = (v: number): number => Math.round(v * 100) / 100 + 0;
export const snapUnit = (v: number): number => Math.round(v * 1e9) / 1e9 + 0;
export const snapP = (x: number, z: number): P => [snap(x), snap(z)];

export const DEG = Math.PI / 180;

/** A length, snapped: decisions taken on it do not hang on the last bit of a square root. */
export function dist(a: P, b: P): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  return snap(Math.sqrt(dx * dx + dz * dz));
}

export function area(poly: readonly P[]): number {
  let s = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

export function centroid(poly: readonly P[]): P {
  let cx = 0;
  let cz = 0;
  let s = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const w = a[0] * b[1] - b[0] * a[1];
    s += w;
    cx += (a[0] + b[0]) * w;
    cz += (a[1] + b[1]) * w;
  }
  if (Math.abs(s) < 1e-9) return [poly[0][0], poly[0][1]];
  return [cx / (3 * s), cz / (3 * s)];
}

/** Interior angle at corner i (degrees, 0..360), for a polygon with a positive area. */
export function interiorAngle(poly: readonly P[], i: number): number {
  const n = poly.length;
  const a = poly[(i + n - 1) % n];
  const b = poly[i];
  const c = poly[(i + 1) % n];
  const ux = b[0] - a[0];
  const uz = b[1] - a[1];
  const vx = c[0] - b[0];
  const vz = c[1] - b[1];
  // The turn at b (left positive); the interior angle of a positive polygon is 180 − turn.
  const turn = Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz) / DEG;
  return snap(180 - turn);
}

export function pointIn(poly: readonly P[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Squared distance from (px, pz) to the segment a–b. */
export function segDist2(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax;
  const ez = bz - az;
  const l2 = ex * ex + ez * ez;
  let t = l2 > 0 ? ((px - ax) * ex + (pz - az) * ez) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = ax + ex * t - px;
  const dz = az + ez * t - pz;
  return dx * dx + dz * dz;
}

/** Distance from a point to a polygon's outline, negative inside. */
export function signedDistance(poly: readonly P[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const d = segDist2(x, z, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  }
  const d = Math.sqrt(best);
  return pointIn(poly, x, z) ? -d : d;
}

/** Where the line n·p = c crosses the polygon's edges: the point and the edge, in order round the polygon. */
export function lineHits(poly: readonly P[], nx: number, nz: number, c: number): { p: P; edge: number }[] {
  const hits: { p: P; edge: number }[] = [];
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    const dp = p[0] * nx + p[1] * nz - c;
    const dq = q[0] * nx + q[1] * nz - c;
    if (dp < 0 === dq < 0) continue;
    const t = dp / (dp - dq);
    hits.push({ p: snapP(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t), edge: i });
  }
  return hits;
}

/** A piece of the plan: an outline and the road along each edge ('' for a cut not yet named). */
export interface Piece {
  poly: P[];
  roads: number[];
}

/**
 * Split a piece along the chord from a (on edge ea) to b (on edge eb). The chord's edge in each half gets road
 * `chord`. Null when a half comes out degenerate.
 */
export function splitPiece(piece: Piece, a: P, ea: number, b: P, eb: number, chord: number, mid: readonly P[] = []): [Piece, Piece] | null {
  const poly = piece.poly;
  const n = poly.length;
  const walk = (from: P, fromEdge: number, to: P, toEdge: number): Piece => {
    const out: P[] = [from];
    const roads: number[] = [piece.roads[fromEdge]];
    for (let i = (fromEdge + 1) % n; ; i = (i + 1) % n) {
      out.push(poly[i]);
      if (i === toEdge) break;
      roads.push(piece.roads[i]);
    }
    roads.push(piece.roads[toEdge]);
    out.push(to);
    roads.push(chord);
    // Back along the chord's bends, from `to` to `from`.
    for (const m of from === a ? mid.slice().reverse() : mid) {
      out.push(m);
      roads.push(chord);
    }
    return clean({ poly: out, roads });
  };
  const h1 = walk(a, ea, b, eb);
  const h2 = walk(b, eb, a, ea);
  if (h1.poly.length < 3 || h2.poly.length < 3 || area(h1.poly) < 20 || area(h2.poly) < 20) return null;
  return [h1, h2];
}

/** Drop repeated points (a cut through a corner), keeping each edge's road. */
export function clean(h: Piece): Piece {
  const poly: P[] = [];
  const roads: number[] = [];
  const n = h.poly.length;
  for (let i = 0; i < n; i++) {
    const p = h.poly[i];
    const q = h.poly[(i + 1) % n];
    if (Math.abs(q[0] - p[0]) < 0.005 && Math.abs(q[1] - p[1]) < 0.005) continue;
    poly.push(p);
    roads.push(h.roads[i]);
  }
  return { poly, roads };
}

/**
 * Move every edge in (to the left) by its own widths at its two ends (chart metres), corners where neighbouring edges
 * meet. Edges that turn round (too short for the widths beside them) are dropped and the rest met again. Returns the
 * new outline and, per new edge, the old edge it came from; null when nothing is left.
 */
export function inset(poly: readonly P[], wa: readonly number[], wb: readonly number[]): { poly: P[]; from: number[] } | null {
  let idx = poly.map((_, i) => i);
  for (let pass = 0; pass < poly.length; pass++) {
    const m = idx.length;
    if (m < 3) return null;
    // Offset lines: a point and a direction each.
    const lines = idx.map((i) => {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const l = Math.sqrt(dx * dx + dz * dz) || 1;
      const nx = -dz / l;
      const nz = dx / l;
      const ax = a[0] + nx * wa[i];
      const az = a[1] + nz * wa[i];
      const bx = b[0] + nx * wb[i];
      const bz = b[1] + nz * wb[i];
      return { ax, az, dx: bx - ax, dz: bz - az, ox: dx, oz: dz };
    });
    const pts: P[] = [];
    for (let j = 0; j < m; j++) {
      const L0 = lines[(j + m - 1) % m];
      const L1 = lines[j];
      const den = L0.dx * L1.dz - L0.dz * L1.dx;
      if (Math.abs(den) < 1e-9 * Math.sqrt((L0.dx * L0.dx + L0.dz * L0.dz) * (L1.dx * L1.dx + L1.dz * L1.dz))) {
        pts.push([L1.ax, L1.az]);
        continue;
      }
      const t = ((L1.ax - L0.ax) * L1.dz - (L1.az - L0.az) * L1.dx) / den;
      pts.push([L0.ax + L0.dx * t, L0.az + L0.dz * t]);
    }
    // An edge whose new direction opposes its old one has collapsed.
    const keep: number[] = [];
    for (let j = 0; j < m; j++) {
      const a = pts[j];
      const b = pts[(j + 1) % m];
      const L = lines[j];
      if ((b[0] - a[0]) * L.ox + (b[1] - a[1]) * L.oz > 1e-6) keep.push(idx[j]);
    }
    if (keep.length === m) {
      const out = pts.map((p) => snapP(p[0], p[1]));
      const c = clean({ poly: out, roads: idx });
      if (c.poly.length < 3 || area(c.poly) <= 0) return null;
      return { poly: c.poly, from: c.roads };
    }
    idx = keep;
  }
  return null;
}

/** Keep the part of a polygon where n·p ≤ c. */
export function clipHalf(poly: readonly P[], nx: number, nz: number, c: number): P[] {
  const out: P[] = [];
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    const dp = p[0] * nx + p[1] * nz - c;
    const dq = q[0] * nx + q[1] * nz - c;
    if (dp <= 0) out.push(p);
    if (dp < 0 !== dq < 0 && dp !== 0 && dq !== 0) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/** Whether a polygon's edges cross each other anywhere but at shared corners. */
export function isSimple(poly: readonly P[]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = poly[j];
      const d = poly[(j + 1) % n];
      if (segmentsCross(a, b, c, d)) return false;
    }
  }
  return true;
}

function orient(a: P, b: P, c: P): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

export function segmentsCross(a: P, b: P, c: P, d: P): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 > 0 !== o2 > 0 && o3 > 0 !== o4 > 0 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0;
}

/** Twice the area (m²) under which three points count as in line: a hair, far above the last bit of the corners. */
const CROSS_TIE = 1e-9;

/**
 * Whether two segments cross outright: each one's ends lie clearly on either side of the other's line. Ends on or
 * within a hair of the other's line (segments that touch, or lie on one line) do not cross: there the sign of a
 * near-zero area is the last bit's, and a plan must not hang on it.
 */
export function segmentsCrossClear(a: P, b: P, c: P, d: P): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  if (!((o1 > CROSS_TIE && o2 < -CROSS_TIE) || (o1 < -CROSS_TIE && o2 > CROSS_TIE))) return false;
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return (o3 > CROSS_TIE && o4 < -CROSS_TIE) || (o3 < -CROSS_TIE && o4 > CROSS_TIE);
}

/** Projection extent of a polygon on (dx, dz). */
export function extent(poly: readonly P[], dx: number, dz: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of poly) {
    const v = p[0] * dx + p[1] * dz;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

/** Where the ray o + t·d (t > 0) first meets a closed polyline, and on which segment. */
export function rayHit(ox: number, oz: number, dx: number, dz: number, pts: readonly P[]): { p: P; seg: number; t: number } | null {
  let best: { p: P; seg: number; t: number } | null = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-12) continue;
    const wx = a[0] - ox;
    const wz = a[1] - oz;
    const t = (wx * ez - wz * ex) / den;
    const s = (wx * dz - wz * dx) / den;
    if (t <= 1e-9 || s < 0 || s > 1) continue;
    if (!best || t < best.t) best = { p: snapP(ox + t * dx, oz + t * dz), seg: i, t };
  }
  return best;
}

/** Flat [x0, z0, x1, z1, ...]. */
export function flat(poly: readonly P[]): number[] {
  const out: number[] = [];
  for (const p of poly) out.push(p[0], p[1]);
  return out;
}

/** Bearing of (dx, dz) in [0, 2π), to 1e-4. */
export function bearing(dx: number, dz: number): number {
  let a = Math.atan2(dz, dx);
  if (a < 0) a += 2 * Math.PI;
  const s = Math.round(a * 1e4) / 1e4;
  return s >= Math.round(2 * Math.PI * 1e4) / 1e4 ? 0 : s;
}
