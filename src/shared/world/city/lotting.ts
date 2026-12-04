/**
 * Lots on the built blocks: terrace rows along the block's street fronts (`lotRow`), the front wall on the back of the
 * pavement, a courtyard in the middle: rows back to back where the block is deep enough for two, one row where it is
 * not. The busiest road's front is lotted first and owns the corners; the rows after it stop short of the lots
 * already there.
 *
 * Rows are planned in the chart (where the block is) and laid on the planet in true metres: each row's frame stands
 * at the middle of its stretch of pavement, its fronts along the great circle there. The pavement's line on the planet
 * bends away from that great circle by a few centimetres over a row (the chart is conformal, not geodesic), so the
 * fronts are set back to the line's innermost point: no front ever stands on the pavement.
 */
import { Rng, mixSeed } from '../../../core/rng';
import type { Vec3 } from '../../math';
import { lotLocal, lotAxes, lotRow, type Lot, type LotUse, type RowLot } from '../lots';
import type { BlockDraft } from './blocks';
import { DEG, centroid, dist, pointIn, segDist2, segmentsCrossClear, snap, snapP, snapUnit, type P } from './geom';
import { APRON, lotQuad } from './measure';
import { LOT_CORNER, LOT_MIN_DEPTH, LOT_MIN_WIDTH, LOT_STYLE, type LotStyle } from './params';
import type { CityChart, DistrictKind, RoadClass } from './types';

export const RANK: Record<RoadClass, number> = { boulevard: 4, avenue: 3, street: 2, lane: 1 };

/** What a use's buildings come in (src/buildings's ranges): a lot's storeys are kept inside. */
export const USE_STOREYS: Record<Exclude<LotUse, 'landmark'>, [number, number]> = { home: [1, 2], shop: [1, 4], flats: [3, 6], works: [1, 2] };

/** A lot's footprint in the chart, for keeping rows apart while planning. */
interface Rect {
  pts: P[];
  /** Its bounding box, to pass over it quickly. */
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

function rectOf(pts: P[]): Rect {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p[0]);
    z0 = Math.min(z0, p[1]);
    x1 = Math.max(x1, p[0]);
    z1 = Math.max(z1, p[1]);
  }
  return { pts, x0, z0, x1, z1 };
}

/** Whether a box (with a margin) misses a rect's box. */
function apart(r: Rect, x0: number, z0: number, x1: number, z1: number, m: number): boolean {
  return x1 < r.x0 - m || x0 > r.x1 + m || z1 < r.z0 - m || z0 > r.z1 + m;
}

export interface LotContext {
  chart: CityChart;
  level: number;
  seed: number;
  /** Road classes by id. */
  classes: RoadClass[];
  /** District index per kind. */
  districtOf: (kind: DistrictKind) => number;
  /** The Ring's chart radius and the outline's mean, for the skyline. */
  ringR: number;
  mean: number;
  /** Roads with a quay across them (Edge Road stretches by the sea): their fronts get the harbour's sheds. */
  harbourRoads: ReadonlySet<number>;
  /** The Ring's sides: their fronts get the tallest buildings the district allows. */
  ringRoads: ReadonlySet<number>;
  /** How far down the skyline a block is (0 by the plaza, 1 at the edge); round one works it out from ringR and mean. */
  fallOf?: (block: BlockDraft) => number;
  /** How far a front may bow off the line its row stands on (chart metres; BOW when left out). */
  bow?: number;
  /** Lot sizes and uses by district, when not round one's LOT_STYLE. */
  styles?: Record<DistrictKind, LotStyle>;
}

interface Front {
  i: number;
  j: number;
  road: number;
  rank: number;
  len: number;
}

/**
 * Lots for one block; `firstId` is the next lot id. The first front lotted owns its corners, so the order matters on a
 * small block: each front is tried first in turn (the rest after it, busiest and longest first) and the order that
 * lots the most wins (ties: the earlier).
 */
export function lotBlock(ctx: LotContext, block: BlockDraft, blockIndex: number, firstId: number): Lot[] {
  const poly = block.poly;
  const n = poly.length;
  // Fronts: runs of edges along one road that barely turn; each is lotted along its line, bends and all.
  const fronts: Front[] = runs(poly, block.roads)
    .filter((f) => f.road >= 0 && block.pavements[f.i] > 0)
    .map((f) => ({ ...f, rank: RANK[ctx.classes[f.road]], len: dist(poly[f.i], poly[(f.j + 1) % n]) }));
  fronts.sort((a, b) => b.rank - a.rank || b.len - a.len || a.i - b.i);
  // The order that walls the most street wins (the sum of the lots' frontages, to a centimetre; ties: the earlier).
  let best: Lot[] = [];
  let bestFront = -1;
  for (let k = 0; k < Math.min(fronts.length, ORDERS); k++) {
    const order = [fronts[k], ...fronts.filter((_, i) => i !== k)];
    const lots = attempt(ctx, block, blockIndex, firstId, order);
    let front = 0;
    for (const l of lots) front += Math.round(l.width * 100);
    if (front > bestFront) {
      best = lots;
      bestFront = front;
    }
  }
  return best;
}

/** How many fronts are tried first (the busiest and longest): enough to find the best corners, and cheap. */
const ORDERS = 4;

function attempt(ctx: LotContext, block: BlockDraft, blockIndex: number, firstId: number, fronts: readonly Front[]): Lot[] {
  const rng = new Rng(mixSeed(ctx.seed, 0x1075 + blockIndex * 7919));
  const poly = block.poly;
  const n = poly.length;
  const placed: Rect[] = [];
  const lots: Lot[] = [];
  const [cx, cz] = centroid(poly);
  const r = Math.sqrt(cx * cx + cz * cz);
  // The skyline: a low peak round the plaza, falling off toward the edge.
  const fall = ctx.fallOf ? ctx.fallOf(block) : snap(Math.min(1, Math.max(0, (r - ctx.ringR) / Math.max(1, ctx.mean - ctx.ringR))));
  // The corners where one front ends and the next begins, by vertex: the interior angle there (degrees).
  const joints = jointsOf(poly, fronts);
  for (const f of fronts) {
    // By the quays the front is the harbour's: sheds behind a loading apron, whatever the district.
    const harbour = ctx.harbourRoads.has(f.road);
    const kind: DistrictKind = harbour ? 'harbour' : block.kind;
    const style = (ctx.styles ?? LOT_STYLE)[kind];
    const apron = harbour ? APRON : 0;
    const line = polylineOf(poly, f);
    const len = line.cum[line.cum.length - 1];
    if (len < 4) continue;
    const mid = pointAlong(line, len / 2);
    const sc = ctx.chart.scaleAt(mid.x, mid.z);
    // Room behind this front: to the far side of the block, measured from the front's middle.
    const room = depthRoom(poly, mid.x, mid.z, -mid.uz, mid.ux) * sc - apron;
    const want = snap(style.depth[0] + (style.depth[1] - style.depth[0]) * rng.next());
    // Back to back with the row across the block when there is room for two, else one row through to its far side,
    // as shallow as LOT_MIN_DEPTH where the block is thin.
    let depth: number;
    if (room >= 2 * style.depth[0] + 1) depth = Math.min(want, snap(room / 2 - 0.5));
    else if (room >= LOT_MIN_DEPTH + 0.5) depth = Math.min(want, snap(room - 0.5));
    else continue;
    const dc = (depth + apron) / sc;
    const gap = LOT_CORNER / sc;
    // A row that reaches a near-square or obtuse corner first ends in a shallow lot there (see SHALLOW_CORNER).
    const shallow = (vtx: number) => {
      const t = joints.get(vtx);
      return t !== undefined && t >= SHALLOW_CORNER[0] && t <= SHALLOW_CORNER[1];
    };
    // Where along the front a row of this depth fits inside the block and clear of the rows already there.
    // Where a stretch stops short of a corner (a sharp one, or another row's lot), a shallow lot may reach further.
    const low = Math.min(depth, LOT_MIN_DEPTH);
    const dcLow = (low + apron) / sc;
    let lowSpans: [number, number][] | null = null;
    for (const [t0, t1] of freeSpansAlong(poly, line, dc, placed, gap)) {
      const reach = 0.75 / sc;
      const short0 = joints.has(f.i) && t0 > reach;
      const short1 = joints.has((f.j + 1) % n) && t1 < len - reach;
      if ((short0 || short1) && !lowSpans) lowSpans = dcLow < dc ? freeSpansAlong(poly, line, dcLow, placed, gap) : [];
      const wide = short0 || short1 ? lowSpans!.find(([a, b]) => a <= t0 && b >= t1) : undefined;
      const ext0 = wide && joints.has(f.i) && wide[0] < t0 - reach && wide[0] <= reach + dc ? wide[0] : -1;
      const ext1 = wide && joints.has((f.j + 1) % n) && wide[1] > t1 + reach && wide[1] >= len - reach - dc ? wide[1] : -1;
      const s0 = ext0 >= 0 ? ext0 : t0;
      const s1 = ext1 >= 0 ? ext1 : t1;
      const ends: [number, number] = [
        ext0 >= 0 || (s0 <= reach && shallow(f.i)) ? low : depth,
        ext1 >= 0 || (s1 >= len - reach && shallow((f.j + 1) % n)) ? low : depth,
      ];
      const chords = chainChords(poly, line, s0, s1, sc, [ends[0] === low ? dcLow : dc, dc, ends[1] === low ? dcLow : dc], gap, style.width, ctx.bow ?? BOW, placed, rng, ctx.chart);
      // Lots on one straight line, wall to wall, are one row; a lot turned from its neighbour starts a new one.
      for (let k = 0; k < chords.length; ) {
        let m = k + 1;
        while (m < chords.length && sameLine(chords[m - 1], chords[m])) m++;
        let run = chords.slice(k, m);
        k = m;
        // Laid on the sphere, a row's lots skew a little in the chart, the more the further from the row's start: a
        // row whose end lot would then touch a row already laid gives that lot up and is laid again without it.
        for (let tries = 0; run.length > 0 && tries < 4; tries++) {
          const c0 = run[0];
          const span = run.reduce((t, c) => t + c.len, 0);
          const rowDepth = Math.abs(c0.dc - dcLow) < 1e-9 ? low : depth;
          const row = layRow(ctx, block, kind, blockIndex, f.road, c0.a, c0.ux, c0.uz, -c0.uz, c0.ux, 0, span, rowDepth, apron, run.map((c) => snap(c.len * sc)), fall, rng, firstId + lots.length);
          if (!row) break;
          // Each lot's footprint as it was laid.
          const laid = row.map((lot) => rectOf(lotQuad(ctx.chart, lot, apron).map((p) => snapP(p[0], p[1]))));
          const hit = (r: Rect): boolean => placed.some((o) => !apart(o, r.x0, r.z0, r.x1, r.z1, 0.01) && quadsClash(r.pts, o.pts, 0));
          const firstHit = laid.findIndex(hit);
          if (firstHit < 0) {
            lots.push(...row);
            placed.push(...laid);
            break;
          }
          // Which chord the clashing lot stands on: the lots lie in chord order or the reverse of it.
          const along = (r: Rect): number => (r.pts[0][0] + r.pts[1][0]) / 2 * c0.ux + (r.pts[0][1] + r.pts[1][1]) / 2 * c0.uz;
          const reversed = laid.length > 1 && along(laid[0]) > along(laid[laid.length - 1]);
          const at = reversed ? laid.length - 1 - firstHit : firstHit;
          if (at === 0) run = run.slice(1);
          else if (at === run.length - 1) run = run.slice(0, -1);
          else run = run.slice(0, at);
        }
      }
    }
  }
  return lots;
}

/** Runs of consecutive edges along the same road turning less than 30° at each corner: first edge i, last edge j. */
export function runs(poly: readonly P[], roads: readonly number[]): { i: number; j: number; road: number }[] {
  const n = poly.length;
  const smooth = (k: number): boolean => {
    // Edge k continues edge k - 1: the same road, and a small turn at their shared corner.
    const k0 = (k + n - 1) % n;
    if (roads[k] !== roads[k0]) return false;
    const a = poly[k0];
    const b = poly[k];
    const c = poly[(k + 1) % n];
    const ux = b[0] - a[0];
    const uz = b[1] - a[1];
    const vx = c[0] - b[0];
    const vz = c[1] - b[1];
    const cos = (ux * vx + uz * vz) / Math.sqrt((ux * ux + uz * uz) * (vx * vx + vz * vz));
    return snapUnit(cos) > snapUnit(Math.cos((30 * Math.PI) / 180));
  };
  let start = -1;
  for (let k = 0; k < n; k++) {
    if (!smooth(k)) {
      start = k;
      break;
    }
  }
  if (start < 0) return [{ i: 0, j: n - 1, road: roads[0] }];
  const out: { i: number; j: number; road: number }[] = [];
  for (let m = 0; m < n; m++) {
    const k = (start + m) % n;
    if (m === 0 || !smooth(k)) out.push({ i: k, j: k, road: roads[k] });
    else out[out.length - 1].j = k;
  }
  return out;
}

/** A lot whose front bridges a bend of its street may stand this far off the street's line (chart metres). */
const BOW = 0.75;

/**
 * Corners (interior angle, degrees) between two fronts at which the row that reaches the corner first ends in a
 * shallow lot. The row round the corner must stand off until its lots clear the corner lot's back: about that lot's
 * depth times the sine of the angle, less the bit the corner lot's side wall already walls. A shallow corner lot halves
 * the bare stretch at an obtuse corner; rectangles cannot do better (a lot set across the corner leans into both rows).
 */
const SHALLOW_CORNER: [number, number] = [86, 177];

/** Where fronts meet: the vertex where one front ends and the next begins, and the interior angle there (degrees). */
function jointsOf(poly: readonly P[], fronts: readonly Front[]): Map<number, number> {
  const n = poly.length;
  const out = new Map<number, number>();
  for (const f of fronts) {
    const v = (f.j + 1) % n;
    if (!fronts.some((g) => g.i === v)) continue;
    // Measured between points a few metres either side, so a short wiggle in the outline does not decide it.
    const p = alongOutline(poly, v, 3, -1);
    const q = alongOutline(poly, v, 3, 1);
    const c = poly[v];
    const ux = c[0] - p[0];
    const uz = c[1] - p[1];
    const vx = q[0] - c[0];
    const vz = q[1] - c[1];
    out.set(v, snap(180 - Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz) / DEG));
  }
  return out;
}

/** The point `s` chart metres along the outline from vertex v, forward (dir 1) or back (dir -1). */
function alongOutline(poly: readonly P[], v: number, s: number, dir: 1 | -1): P {
  const n = poly.length;
  let k = v;
  let left = s;
  for (let m = 0; m < n; m++) {
    const k2 = (k + dir + n) % n;
    const a = poly[k];
    const b = poly[k2];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l >= left && l > 0) return [a[0] + ((b[0] - a[0]) * left) / l, a[1] + ((b[1] - a[1]) * left) / l];
    left -= l;
    k = k2;
  }
  return poly[v];
}

/** How far the block reaches behind a front, from a point on it along the inward normal (chart metres). */
export function depthRoom(poly: readonly P[], px: number, pz: number, nx: number, nz: number): number {
  let best = Infinity;
  const ox = px + nx * 0.01;
  const oz = pz + nz * 0.01;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const den = nx * ez - nz * ex;
    if (Math.abs(den) < 1e-12) continue;
    const wx = a[0] - ox;
    const wz = a[1] - oz;
    const t = (wx * ez - wz * ex) / den;
    const s = (wx * nz - wz * nx) / den;
    if (t > 0 && s >= 0 && s <= 1 && t < best) best = t;
  }
  return best === Infinity ? 0 : best + 0.01;
}

/** A front's line through its corners, and the chart metres along it to each. */
interface Polyline {
  pts: P[];
  cum: number[];
}

function polylineOf(poly: readonly P[], f: { i: number; j: number }): Polyline {
  const n = poly.length;
  const pts: P[] = [];
  const cum: number[] = [];
  for (let m = 0; m <= ((f.j - f.i + n) % n) + 1; m++) {
    const p = poly[(f.i + m) % n];
    cum.push(m === 0 ? 0 : cum[m - 1] + Math.hypot(p[0] - pts[m - 1][0], p[1] - pts[m - 1][1]));
    pts.push(p);
  }
  return { pts, cum };
}

/** The point s along a line, the direction of the edge it is on, and that edge's index. */
function pointAlong(line: Polyline, s: number): { x: number; z: number; ux: number; uz: number; k: number } {
  const { pts, cum } = line;
  // The last edge starting at or before s (the line's last edge beyond its end).
  let lo = 0;
  let hi = pts.length - 2;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (cum[m] <= s) lo = m;
    else hi = m - 1;
  }
  const k = lo;
  const a = pts[k];
  const b = pts[k + 1];
  const l = cum[k + 1] - cum[k];
  const t = l > 0 ? (s - cum[k]) / l : 0;
  return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, ux: l > 0 ? (b[0] - a[0]) / l : 1, uz: l > 0 ? (b[1] - a[1]) / l : 0, k };
}

/**
 * The stretches [s0, s1] along a front's line (chart metres from its start) where a lot `dc` deep, standing square to
 * the line where it is, stays inside the block and `gap` clear of the lots already placed.
 */
function freeSpansAlong(poly: readonly P[], line: Polyline, dc: number, placed: readonly Rect[], gap: number): [number, number][] {
  // A slice is free when its inward segment is in the block and clear of every placed lot.
  const free = (u: number): boolean => {
    const q = pointAlong(line, u);
    const nx = -q.uz;
    const nz = q.ux;
    // Inside the block along the whole depth (a hair in from the front, which lies on the outline).
    for (const v of [0.02, dc * 0.5, dc]) if (!pointIn(poly, q.x + nx * v, q.z + nz * v)) return false;
    const ex = q.x + nx * dc;
    const ez = q.z + nz * dc;
    for (const r of placed) {
      if (apart(r, Math.min(q.x, ex), Math.min(q.z, ez), Math.max(q.x, ex), Math.max(q.z, ez), gap)) continue;
      if (nearRect(r.pts, q.x, q.z, nx, nz, dc, gap)) return false;
    }
    return true;
  };
  // Sample the line every quarter metre, then find each end of a free stretch to a centimetre or so.
  const step = 0.25;
  const len = line.cum[line.cum.length - 1];
  // A line within a nanometre of a whole number of steps has that many (the last bit of its length does not decide).
  const steps = Math.floor(len / step + 1e-9);
  const ok: boolean[] = [];
  for (let s = 0; s <= steps; s++) ok.push(free(s * step));
  const edge = (bad: number, good: number): number => {
    let b = bad;
    let g = good;
    for (let k = 0; k < 5; k++) {
      const m = (b + g) / 2;
      if (free(m)) g = m;
      else b = m;
    }
    return g;
  };
  // The side lines stay this far in from where the stretch ends: the gap, and the few centimetres a row's straight
  // frame on the sphere strays from the chart's straight slices.
  const inset = gap + 0.05;
  const spans: [number, number][] = [];
  let start = -1;
  for (let s = 0; s <= steps + 1; s++) {
    const good = s <= steps && ok[s];
    if (good && start < 0) start = s;
    if (!good && start >= 0) {
      const u0 = (start > 0 ? edge((start - 1) * step, start * step) : 0) + inset;
      const u1 = (s <= steps ? edge(s * step, (s - 1) * step) : Math.min(len, (s - 1) * step)) - inset;
      if (u1 - u0 > 1) spans.push([snap(u0), snap(u1)]);
      start = -1;
    }
  }
  return spans;
}

/** A lot's front in the chart: from a, along (ux, uz), len long; set `shift` in from the line where the line bows in. */
interface Chord {
  a: P;
  ux: number;
  uz: number;
  len: number;
  shift: number;
  s0: number;
  s1: number;
  /** Its depth (chart metres): a row is one depth, since lots of two depths in one frame do not quite share a wall. */
  dc: number;
}

/**
 * Lots along a stretch [s0, s1] of a front's line, each its front the chord between two points on the line: on a
 * straight front a row, on a bent one lots turned a little from each other, following the bend. Widths are split to
 * fill what is left of the stretch, one lot at a time; a lot that would clash with the last (a bend that closes the
 * lots' backs together) moves along until it clears, and one that would bridge a bend sharper than `bow` (chart
 * metres off the line) ends at the bend.
 */
/** How far apart two neighbouring lots turned from each other at a bend keep (chart metres): the few centimetres a row's frame on the sphere strays from the chart, with room to spare. */
const TURNED_GAP = 0.1;
/** Two lots in line closer than this (chart metres) stand wall to wall in one row. */
const JOIN = 0.05;

function chainChords(
  poly: readonly P[],
  line: Polyline,
  s0: number,
  s1: number,
  sc: number,
  depths: [number, number, number],
  gap: number,
  range: [number, number],
  bow: number,
  placed: readonly Rect[],
  rng: Rng,
  chart: Pick<CityChart, 'scaleAt'>,
): Chord[] {
  const out: Chord[] = [];
  const quads: Rect[] = [];
  const min = LOT_MIN_WIDTH / sc;
  // The lot from sa to sb along the line: its front the chord, set in from the line where the line's corners between
  // bow into the block. 'bend' when the line strays further than `bow` off the chord either way (too sharp to
  // bridge); null when it does not stand inside the block clear of every lot.
  const [dcFirst, dc, dcLast] = depths;
  const lotFrom = (sa: number, sb: number, dc: number): { c: Chord; quad: P[] } | 'bend' | null => {
    const p = pointAlong(line, sa);
    const q = pointAlong(line, sb);
    const len = Math.hypot(q.x - p.x, q.z - p.z);
    if (len <= 0) return null;
    const ux = (q.x - p.x) / len;
    const uz = (q.z - p.z) / len;
    let inward = 0;
    let outward = 0;
    for (let k = p.k + 1; k <= q.k; k++) {
      const v = line.pts[k];
      if (line.cum[k] >= sb) break;
      const off = (v[0] - p.x) * -uz + (v[1] - p.z) * ux;
      inward = Math.max(inward, off);
      outward = Math.max(outward, -off);
    }
    if (snap(Math.max(inward, outward)) > bow) return 'bend';
    const c: Chord = { a: [p.x - uz * inward, p.z + ux * inward], ux, uz, len, shift: snap(inward), s0: sa, s1: sb, dc };
    const nx = -uz;
    const nz = ux;
    const quad: P[] = [c.a, [c.a[0] + ux * len, c.a[1] + uz * len], [c.a[0] + ux * len + nx * dc, c.a[1] + uz * len + nz * dc], [c.a[0] + nx * dc, c.a[1] + nz * dc]];
    const box = rectOf(quad);
    // Its neighbours along the stretch may stand wall to wall with it (a row): they may overlap it by this hair.
    const e = 0.02;
    const short: P[] = [
      [quad[0][0] + ux * e, quad[0][1] + uz * e],
      [quad[1][0] - ux * e, quad[1][1] - uz * e],
      [quad[2][0] - ux * e, quad[2][1] - uz * e],
      [quad[3][0] + ux * e, quad[3][1] + uz * e],
    ];
    // Wall to wall only in line: a neighbour turned from it (at a bend) must clear it, or their backs close together.
    const front: P[] = [short[0], short[1], quad[2], quad[3]];
    const clash = (r: Rect): boolean => {
      if (apart(r, box.x0, box.z0, box.x1, box.z1, gap)) return false;
      const vx = r.pts[1][0] - r.pts[0][0];
      const vz = r.pts[1][1] - r.pts[0][1];
      const vl = Math.hypot(vx, vz) || 1;
      // In line: parallel and on the same front line (the row's frame is one; two rows' frames differ by centimetres).
      const off = (r.pts[0][0] - quad[0][0]) * -uz + (r.pts[0][1] - quad[0][1]) * ux;
      const inLine = Math.abs(ux * vz - uz * vx) / vl < 0.005 && ux * vx + uz * vz > 0 && Math.abs(off) < 0.01 && Math.abs(Math.hypot(r.pts[3][0] - r.pts[0][0], r.pts[3][1] - r.pts[0][1]) - dc) < 0.01;
      if (!inLine) return quadsClash(front, r.pts, TURNED_GAP);
      // In line, it either joins the neighbour's row (within JOIN of it) or stands clear of it like a turned one. The
      // gap between the two along the line decides, negative where they overlap: more than the hair `e` of overlap
      // clashes. Not their outlines: wall to wall, the two share a side and their fronts lie on one line, and which of
      // two collinear edges "crosses" the other is the last bit's to say (it flipped a seed's plan between machines).
      let lo = Infinity;
      let hi = -Infinity;
      for (const v of r.pts) {
        const t = (v[0] - quad[0][0]) * ux + (v[1] - quad[0][1]) * uz;
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
      const along = Math.max(lo - len, -hi);
      return along < -e || (along > JOIN && along < TURNED_GAP);
    };
    if (quads.some(clash)) return null;
    if (placed.some((r) => !apart(r, box.x0, box.z0, box.x1, box.z1, gap) && quadsClash(quad, r.pts, gap))) return null;
    // Laid on the sphere a lot keeps its true depth, which the chart draws deeper where its scale is less than at the
    // front's middle (sc): the lot must fit at that depth.
    const sl = Math.min(chart.scaleAt(quad[0][0], quad[0][1]), chart.scaleAt(quad[1][0], quad[1][1]));
    const deep = sl < sc ? (dc * sc) / sl : dc;
    const inner: P[] = deep > dc ? [quad[0], quad[1], [quad[1][0] + nx * deep, quad[1][1] + nz * deep], [quad[0][0] + nx * deep, quad[0][1] + nz * deep]] : quad;
    if (!quadInside(poly, inner)) return null;
    return { c, quad };
  };
  // The stretch's last lot first, from its far end back: so the far end is walled to its corner as well as the near
  // one, and what the bends leave over falls between lots in the middle.
  let last: Chord | null = null;
  if ((s1 - s0) * sc >= 2 * LOT_MIN_WIDTH) {
    const widths = splitWidths(snap((s1 - s0) * sc), range, rng);
    const w = widths ? widths[widths.length - 1] : 0;
    for (let b = snap(s1 - w / sc); w > 0 && s1 - b >= min - 1e-9; b = snap(b + 0.25 / sc)) {
      const r = lotFrom(b, s1, dcLast);
      if (r === 'bend') {
        // Start at the last corner before the far end instead.
        let k = line.cum.length - 1;
        while (k > 0 && line.cum[k] >= s1) k--;
        const sv = line.cum[k];
        if (sv > b && s1 - sv >= min - 1e-9) {
          b = sv;
          const r2 = lotFrom(sv, s1, dcLast);
          if (r2 && r2 !== 'bend') {
            last = r2.c;
            quads.push(rectOf(r2.quad));
          }
        }
        break;
      }
      if (r) {
        last = r.c;
        quads.push(rectOf(r.quad));
        break;
      }
    }
  }
  const end = last ? last.s0 : s1;
  let s = s0;
  const q = 0.25 / sc;
  for (let guard = 0; guard < 200 && end - s >= LOT_MIN_WIDTH / sc - 1e-9; guard++) {
    const widths = splitWidths(snap((end - s) * sc), range, rng);
    if (!widths) break;
    const w = widths[0] / sc;
    // The widest lot from sa, at most w, that fits: shrunk from its far end a quarter metre at a time (to the first
    // corner past sa straight away when the bend is too sharp).
    const tryAt = (sa: number): { c: Chord; quad: P[] } | null => {
      for (let e = Math.min(end, snap(sa + w)); e - sa >= min - 1e-9; e = snap(e - q)) {
        const r = lotFrom(sa, e, out.length === 0 ? dcFirst : dc);
        if (r === 'bend') {
          const sv = line.cum[pointAlong(line, sa).k + 1];
          const r2 = sv < e && sv - sa >= min - 1e-9 ? lotFrom(sa, sv, out.length === 0 ? dcFirst : dc) : null;
          return r2 && r2 !== 'bend' ? r2 : null;
        }
        if (r) return r;
      }
      return null;
    };
    let found = tryAt(s);
    if (!found) {
      // None fits here (the last lot's back, round a bend): the first start a quarter metre at a time that fits, then
      // found to a centimetre or so.
      let hi = -1;
      for (let k = 1; k <= 40 && end - (s + k * q) >= min - 1e-9; k++) {
        found = tryAt(snap(s + k * q));
        if (found) {
          hi = snap(s + k * q);
          break;
        }
      }
      if (!found) {
        s = snap(s + 40 * q);
        continue;
      }
      let lo = snap(hi - q);
      for (let k = 0; k < 4; k++) {
        const m = snap((lo + hi) / 2);
        const f = m > lo && m < hi ? tryAt(m) : null;
        if (f && found && f.c.s1 >= found.c.s1 - 1e-9) {
          hi = m;
          found = f;
        } else lo = m;
      }
    }
    out.push(found.c);
    quads.push(rectOf(found.quad));
    s = found.c.s1;
  }
  if (last) out.push(last);
  return out;
}

/** Two lots wall to wall on one straight line (one row). */
function sameLine(a: Chord, b: Chord): boolean {
  return Math.abs(a.s1 - b.s0) < JOIN && a.ux * b.ux + a.uz * b.uz > 0 && Math.abs(a.ux * b.uz - a.uz * b.ux) < 0.005 && Math.abs(a.shift - b.shift) < 0.01 && Math.abs(a.dc - b.dc) < 0.01;
}

/** Whether a lot's quad (front on the outline) stands inside the block: no outline edge cuts into it. */
function quadInside(poly: readonly P[], quad: readonly P[]): boolean {
  const [a, b, c, d] = quad;
  const ux = b[0] - a[0];
  const uz = b[1] - a[1];
  const l = Math.hypot(ux, uz);
  const nx = (d[0] - a[0]) / Math.max(1e-9, Math.hypot(d[0] - a[0], d[1] - a[1]));
  const nz = (d[1] - a[1]) / Math.max(1e-9, Math.hypot(d[0] - a[0], d[1] - a[1]));
  // The front corners a hair in, so a front lying on the outline is not taken for a crossing.
  const a1: P = [a[0] + nx * 0.03 + (ux / l) * 0.03, a[1] + nz * 0.03 + (uz / l) * 0.03];
  const b1: P = [b[0] + nx * 0.03 - (ux / l) * 0.03, b[1] + nz * 0.03 - (uz / l) * 0.03];
  if (!pointIn(poly, a1[0], a1[1]) || !pointIn(poly, b1[0], b1[1]) || !pointIn(poly, c[0], c[1]) || !pointIn(poly, d[0], d[1])) return false;
  for (let k = 0; k < poly.length; k++) {
    const p = poly[k];
    const q = poly[(k + 1) % poly.length];
    if (segmentsCrossClear(a1, b1, p, q) || segmentsCrossClear(b1, c, p, q) || segmentsCrossClear(c, d, p, q) || segmentsCrossClear(d, a1, p, q)) return false;
  }
  return true;
}

/** Whether two convex quads overlap or come within `gap` of each other. */
function quadsClash(a: readonly P[], b: readonly P[], gap: number): boolean {
  const g2 = gap * gap;
  for (const p of a) if (pointIn(b, p[0], p[1])) return true;
  for (const p of b) if (pointIn(a, p[0], p[1])) return true;
  for (let i = 0; i < a.length; i++) {
    const p = a[i];
    const q = a[(i + 1) % a.length];
    for (let k = 0; k < b.length; k++) {
      const r = b[k];
      const t = b[(k + 1) % b.length];
      if (segmentsCrossClear(p, q, r, t)) return true;
      if (segDist2(p[0], p[1], r[0], r[1], t[0], t[1]) < g2 || segDist2(r[0], r[1], p[0], p[1], q[0], q[1]) < g2) return true;
    }
  }
  return false;
}

/** Whether the segment from (fx, fz) inward by dc crosses a placed lot or passes within `gap` of it. */
function nearRect(pts: readonly P[], fx: number, fz: number, nx: number, nz: number, dc: number, gap: number): boolean {
  const s0: P = [fx, fz];
  const s1: P = [fx + nx * dc, fz + nz * dc];
  if (pointIn(pts, s0[0], s0[1]) || pointIn(pts, s1[0], s1[1])) return true;
  const g2 = gap * gap;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    if (segmentsCrossClear(s0, s1, p, q)) return true;
    // Two segments that do not cross are nearest at one of the four ends.
    if (segDist2(p[0], p[1], s0[0], s0[1], s1[0], s1[1]) < g2) return true;
    if (segDist2(s0[0], s0[1], p[0], p[1], q[0], q[1]) < g2) return true;
    if (segDist2(s1[0], s1[1], p[0], p[1], q[0], q[1]) < g2) return true;
  }
  return false;
}

/** Widths (true metres, to a centimetre) that fill `len` within the style's range, or null if none fit. */
function splitWidths(len: number, range: [number, number], rng: Rng): number[] | null {
  const [lo, hi] = range;
  // A tenth either side of the style's range is allowed, so every length past the narrowest lot can be filled.
  const min = lo * 0.9;
  const max = hi * 1.1;
  // A stretch too short for the style's narrowest lot still takes one as wide as it is, down to LOT_MIN_WIDTH: a
  // narrow building closes the street better than a gap.
  if (len < min) return len >= LOT_MIN_WIDTH ? [snap(len)] : null;
  // Too long for one lot and too short for two: two narrow ones if they are not too narrow, else one wide one.
  if (len > max && len < 2 * min) {
    if (len / 2 >= Math.max(lo * 0.75, LOT_MIN_WIDTH)) return [snap(len / 2), snap(len - snap(len / 2))];
    return [snap(Math.min(len, hi * 1.35))];
  }
  let count = 0;
  let off = Infinity;
  for (let c = Math.max(1, Math.floor(len / max)); c <= Math.ceil(len / min); c++) {
    const w = len / c;
    if (w < min || w > max) continue;
    const d = Math.abs(w - (lo + hi) / 2);
    if (d < off) {
      off = d;
      count = c;
    }
  }
  if (count === 0) return [hi];
  const [wlo, whi] = [Math.min(lo, len / count), Math.max(hi, len / count)];
  const weights: number[] = [];
  for (let i = 0; i < count; i++) weights.push(0.85 + 0.3 * rng.next());
  let total = 0;
  for (const w of weights) total += w;
  const out = weights.map((w) => snap(Math.min(whi, Math.max(wlo, (len * w) / total))));
  // Hand the rounding over to the last lot, so the row fills its stretch to the centimetre.
  let sum = 0;
  for (let i = 0; i < count - 1; i++) sum += out[i];
  out[count - 1] = snap(len - sum);
  if (out[count - 1] < wlo * 0.97 || out[count - 1] > whi * 1.03) {
    const even = snap(len / count);
    return out.map((_, i) => (i < count - 1 ? even : snap(len - even * (count - 1))));
  }
  return out;
}

export function pickUse(style: (typeof LOT_STYLE)[DistrictKind], rng: Rng): Exclude<LotUse, 'landmark'> {
  let total = 0;
  for (const u of style.uses) total += u.weight;
  let r = rng.next() * total;
  for (const u of style.uses) {
    r -= u.weight;
    if (r < 0) return u.use;
  }
  return style.uses[style.uses.length - 1].use;
}

/** Lay one row on the planet: its frame at the middle of the stretch, fronts set back to the pavement's line. */
function layRow(
  ctx: LotContext,
  block: BlockDraft,
  kind: DistrictKind,
  blockIndex: number,
  road: number,
  a: P,
  ux: number,
  uz: number,
  nx: number,
  nz: number,
  u0: number,
  u1: number,
  depth: number,
  apron: number,
  widths: number[],
  fall: number,
  rng: Rng,
  firstId: number,
  ends?: [number, number],
): Lot[] | null {
  const { chart } = ctx;
  const um = (u0 + u1) / 2;
  const mx = a[0] + ux * um;
  const mz = a[1] + uz * um;
  const dir = chart.toDir(mx, mz);
  // Out of the fronts: toward the street (against the block's inward normal), made a unit tangent at dir.
  const q = chart.toDir(mx - nx * 0.05, mz - nz * 0.05);
  let fx = q[0] - dir[0];
  let fy = q[1] - dir[1];
  let fz = q[2] - dir[2];
  const k = fx * dir[0] + fy * dir[1] + fz * dir[2];
  fx -= dir[0] * k;
  fy -= dir[1] * k;
  fz -= dir[2] * k;
  const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
  const su = (v: number) => snapUnit(v);
  const frame = { dir: [su(dir[0]), su(dir[1]), su(dir[2])] as Vec3, front: [su(fx / fl), su(fy / fl), su(fz / fl)] as Vec3, radius: ctx.level };
  // The stretch's ends and middle in the frame: x along the street, z out of the fronts.
  const axes = lotAxes({ dir: frame.dir, front: frame.front, level: ctx.level, place: { ...frame, x: 0, z: 0 } });
  const local = (u: number): Vec3 => lotLocal(axes, chart.toDir(a[0] + ux * u, a[1] + uz * u));
  const pa = local(u0);
  const pb = local(u1);
  const pm = local(um);
  const x0 = snap(Math.min(pa[0], pb[0]));
  const x1 = snap(Math.max(pa[0], pb[0]));
  // A works row stands back behind its loading apron.
  const frontZ = snap(Math.min(pa[2], pb[2], pm[2], 0) - apron);
  // Lots are laid along the frame's x; when that runs from the stretch's far end, so do the widths and end depths.
  if (pa[0] > pb[0]) {
    widths = widths.slice().reverse();
    if (ends) ends = [ends[1], ends[0]];
  }
  // The widths were split for the chart stretch at the middle's scale; fit them to the true length exactly.
  const total = widths.reduce((s, w) => s + w, 0);
  const span = x1 - x0;
  if (span < total * 0.94) return null;
  // Lots that fill their stretch are fitted to its true length; a row shorter than it stands in its middle.
  const fill = span <= total * 1.06;
  const fitted = fill ? widths.map((w) => snap((w * span) / total)) : widths.slice();
  let sum = 0;
  for (let i = 0; i < fitted.length - 1; i++) sum += fitted[i];
  if (fill) fitted[fitted.length - 1] = snap(span - sum);
  const start = fill ? x0 : snap(x0 + (span - total) / 2);
  const style = (ctx.styles ?? LOT_STYLE)[kind];
  const peak = block.ring ? 1 : 0;
  // Facing the Ring: the tallest the district allows, a wall of them round the plaza.
  const onRing = ctx.ringRoads.has(road);
  const specs: RowLot[] = fitted.map((w, i) => {
    const use = pickUse(style, rng);
    const [lo, hi] = style.storeys;
    const s = onRing ? hi + peak : Math.round(hi - (hi - lo) * fall + peak + (rng.next() - 0.5));
    const [ua, ub] = USE_STOREYS[use];
    const last = i === fitted.length - 1;
    const d = !ends ? depth : i === 0 && last ? Math.min(ends[0], ends[1]) : i === 0 ? ends[0] : last ? ends[1] : depth;
    return { width: w, depth: d, level: ctx.level, storeys: Math.min(ub, Math.max(ua, Math.min(hi + peak, Math.max(lo, s)))), use };
  });
  return lotRow({
    frame,
    start,
    frontZ,
    lots: specs,
    district: ctx.districtOf(kind) >= 0 ? ctx.districtOf(kind) : ctx.districtOf(block.kind),
    firstId,
    seed: mixSeed(ctx.seed, 0x7e44 + blockIndex),
    street: road,
  });
}
