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
import { centroid, dist, pointIn, segDist2, segmentsCross, snap, snapP, snapUnit, type P } from './geom';
import { APRON, lotQuad } from './measure';
import { LOT_CORNER, LOT_MIN_DEPTH, LOT_MIN_WIDTH, LOT_STYLE, type LotStyle } from './params';
import type { CityChart, DistrictKind, RoadClass } from './types';

export const RANK: Record<RoadClass, number> = { boulevard: 4, avenue: 3, street: 2, lane: 1 };

/** What a use's buildings come in (src/buildings's ranges): a lot's storeys are kept inside. */
export const USE_STOREYS: Record<Exclude<LotUse, 'landmark'>, [number, number]> = { home: [1, 2], shop: [1, 4], flats: [3, 6], works: [1, 2] };

/** A lot's footprint in the chart, for keeping rows apart while planning. */
interface Rect {
  pts: P[];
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
  // Fronts: runs of edges along one road that barely turn (the Edge Road bends in short steps), each lotted along
  // its chord.
  const fronts: Front[] = runs(poly, block.roads)
    .flatMap((f) => straighten(poly, f, ctx.bow ?? BOW))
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
  for (const f of fronts) {
    // By the quays the front is the harbour's: sheds behind a loading apron, whatever the district.
    const harbour = ctx.harbourRoads.has(f.road);
    const kind: DistrictKind = harbour ? 'harbour' : block.kind;
    const style = (ctx.styles ?? LOT_STYLE)[kind];
    const apron = harbour ? APRON : 0;
    const a0 = poly[f.i];
    const b0 = poly[(f.j + 1) % n];
    const len = f.len;
    if (len < 4) continue;
    const ux = (b0[0] - a0[0]) / len;
    const uz = (b0[1] - a0[1]) / len;
    // Into the block: the left of the edge.
    const nx = -uz;
    const nz = ux;
    // A run that bends inward has corners inside its chord: the fronts stand on the line through the innermost.
    let shift = 0;
    const edges = (f.j - f.i + n) % n;
    for (let m = 1; m <= edges; m++) {
      const v = poly[(f.i + m) % n];
      shift = Math.max(shift, (v[0] - a0[0]) * nx + (v[1] - a0[1]) * nz);
    }
    const a: P = [a0[0] + nx * shift, a0[1] + nz * shift];
    const b: P = [b0[0] + nx * shift, b0[1] + nz * shift];
    const sc = ctx.chart.scaleAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    // Room behind this front: to the far side of the block, measured from the front's middle.
    const room = depthRoom(poly, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, nx, nz) * sc - apron;
    const want = snap(style.depth[0] + (style.depth[1] - style.depth[0]) * rng.next());
    // Back to back with the row across the block when there is room for two, else one row through to its far side,
    // as shallow as LOT_MIN_DEPTH where the block is thin.
    let depth: number;
    if (room >= 2 * style.depth[0] + 1) depth = Math.min(want, snap(room / 2 - 0.5));
    else if (room >= LOT_MIN_DEPTH + 0.5) depth = Math.min(want, snap(room - 0.5));
    else continue;
    const dc = (depth + apron) / sc;
    // Where along the front a row of this depth fits inside the block and clear of the rows already there.
    const free = freeSpans(poly, a, ux, uz, nx, nz, len, dc, placed, LOT_CORNER / sc);
    for (const [u0, u1] of free) {
      const trueLen = (u1 - u0) * sc;
      const widths = splitWidths(trueLen, style.width, rng);
      if (!widths) continue;
      const row = layRow(ctx, block, kind, blockIndex, f.road, a, ux, uz, nx, nz, u0, u1, depth, apron, widths, fall, rng, firstId + lots.length);
      if (!row) continue;
      lots.push(...row);
      // Each lot's footprint as it was laid (a row may sit deeper than its front, or be centred on the stretch).
      for (const lot of row) placed.push({ pts: lotQuad(ctx.chart, lot, apron).map((p) => snapP(p[0], p[1])) });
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

/** A run may bow off its chord by this much (chart metres) before it is split at its farthest corner. */
const BOW = 0.75;

/**
 * A run's lots stand on one straight line: along its chord, or through its innermost corner when it bows inward (the
 * Edge Road round a bay). A run that bends far either way would leave them deep in the block, off the pavement: split
 * it at the corner farthest from the chord until each part is nearly straight.
 */
function straighten(poly: readonly P[], run: { i: number; j: number; road: number }, bow: number): { i: number; j: number; road: number }[] {
  const n = poly.length;
  const edges = (run.j - run.i + n) % n;
  if (edges === 0) return [run];
  const a = poly[run.i];
  const b = poly[(run.j + 1) % n];
  const len = dist(a, b);
  if (len <= 0) return [run];
  const nx = -(b[1] - a[1]) / len;
  const nz = (b[0] - a[0]) / len;
  let deepest = -1;
  let depth = bow;
  for (let m = 1; m <= edges; m++) {
    const v = poly[(run.i + m) % n];
    const o = snap(Math.abs((v[0] - a[0]) * nx + (v[1] - a[1]) * nz));
    if (o > depth) {
      depth = o;
      deepest = m;
    }
  }
  if (deepest < 0) return [run];
  const k = (run.i + deepest) % n;
  return [
    ...straighten(poly, { i: run.i, j: (k + n - 1) % n, road: run.road }, bow),
    ...straighten(poly, { i: k, j: run.j, road: run.road }, bow),
  ];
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

/**
 * The stretches [u0, u1] along a front (chart metres from its start) where a row `dc` deep stays inside the block and
 * `gap` clear of the rows already placed.
 */
function freeSpans(poly: readonly P[], a: P, ux: number, uz: number, nx: number, nz: number, len: number, dc: number, placed: readonly Rect[], gap: number): [number, number][] {
  // Sample the front finely: a slice is free when its four corners are in the block and outside every placed row.
  const step = 0.25;
  const steps = Math.floor(len / step);
  const ok: boolean[] = [];
  for (let s = 0; s <= steps; s++) {
    const u = s * step;
    const fx = a[0] + ux * u;
    const fz = a[1] + uz * u;
    let good = true;
    // Inside the block along the whole depth (a hair in from the front, which lies on the outline).
    for (const v of [0.02, dc * 0.5, dc]) {
      if (!pointIn(poly, fx + nx * v, fz + nz * v)) {
        good = false;
        break;
      }
    }
    if (good) {
      for (const r of placed) {
        if (nearRect(r.pts, fx, fz, nx, nz, dc, gap)) {
          good = false;
          break;
        }
      }
    }
    ok.push(good);
  }
  const spans: [number, number][] = [];
  let start = -1;
  for (let s = 0; s <= steps + 1; s++) {
    const good = s <= steps && ok[s];
    if (good && start < 0) start = s;
    if (!good && start >= 0) {
      // Keep the side lines in from the block's edges at both ends: a quarter metre, which also covers the few
      // centimetres a row's straight frame on the sphere strays from the chart's straight slices.
      const u0 = start * step + Math.max(gap, step);
      const u1 = (s - 1) * step - Math.max(gap, step);
      if (u1 - u0 > 1) spans.push([snap(u0), snap(u1)]);
      start = -1;
    }
  }
  return spans;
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
    if (segmentsCross(s0, s1, p, q)) return true;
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
  const specs: RowLot[] = fitted.map((w) => {
    const use = pickUse(style, rng);
    const [lo, hi] = style.storeys;
    const s = onRing ? hi + peak : Math.round(hi - (hi - lo) * fall + peak + (rng.next() - 0.5));
    const [ua, ub] = USE_STOREYS[use];
    return { width: w, depth, level: ctx.level, storeys: Math.min(ub, Math.max(ua, Math.min(hi + peak, Math.max(lo, s)))), use };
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
