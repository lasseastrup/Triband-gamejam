/**
 * Blocks: the ground between roads, at the back of the pavements, each with what it is for.
 *
 * A piece of the street plan becomes a block by moving each of its edges in by its road's half width (true metres,
 * turned into chart metres at each end of the edge, so the pavement is its true width all along however the chart's
 * scale changes). Every edge remembers its road and that road's pavement, which is all a pourer needs: inside a block
 * is pavement level, the first metres outside are pavement, then the kerb, then the carriageway, and the corners round
 * themselves.
 *
 * Besides the pieces: the Ring's median, one strip per side stopping short of the junctions; and outside the Edge
 * Road, the quay along the shore and the verge inland, out to the outline.
 */
import { area, centroid, clipHalf, dist, inset, interiorAngle, snap, snapP, snapUnit, type P } from './geom';
import { BLOCKS, ROAD_CLASSES, halfWidth } from './params';
import type { RoadDraft, StreetPlan } from './streets';
import type { BlockUse, CityChart, CityOutline, DistrictKind } from './types';

export interface BlockDraft {
  poly: P[];
  roads: number[];
  pavements: number[];
  use: BlockUse;
  kind: DistrictKind;
  cell: number;
  square: boolean;
  pocket: boolean;
  /** True m². */
  area: number;
  /** Touches the Ring (for the skyline's peak). */
  ring: boolean;
}

const TAU = 2 * Math.PI;

/** True area of a chart polygon (the scale at its middle, squared). */
function trueArea(chart: CityChart, poly: readonly P[]): number {
  const [cx, cz] = centroid(poly);
  const s = chart.scaleAt(cx, cz);
  return snap(area(poly) * s * s);
}

function minAngle(poly: readonly P[]): number {
  let m = 360;
  for (let i = 0; i < poly.length; i++) m = Math.min(m, interiorAngle(poly, i));
  return m;
}

/** A piece moved in to the back of its roads' pavements. */
function pieceBlock(chart: CityChart, roads: readonly RoadDraft[], poly: readonly P[], ids: readonly number[]): { poly: P[]; roads: number[]; pavements: number[] } | null {
  const n = poly.length;
  const wa: number[] = [];
  const wb: number[] = [];
  for (let i = 0; i < n; i++) {
    const hw = halfWidth(ROAD_CLASSES[roads[ids[i]].cls]);
    const a = poly[i];
    const b = poly[(i + 1) % n];
    wa.push(hw / chart.scaleAt(a[0], a[1]));
    wb.push(hw / chart.scaleAt(b[0], b[1]));
  }
  const r = inset(poly, wa, wb);
  if (!r) return null;
  const rids = r.from.map((e) => ids[e]);
  return { poly: r.poly, roads: rids, pavements: rids.map((id) => ROAD_CLASSES[roads[id].cls].pavement) };
}

export function buildBlocks(chart: CityChart, outline: CityOutline, plan: StreetPlan): BlockDraft[] {
  const out: BlockDraft[] = [];
  const { roads } = plan;
  for (const piece of plan.pieces) {
    const b = pieceBlock(chart, roads, piece.poly, piece.roads);
    if (!b) continue;
    const a = trueArea(chart, b.poly);
    const downtown = piece.cell === 0;
    // A big block with one sharp corner is still built: its lots leave the corner open.
    const pocket = !downtown && (a < BLOCKS.pocketArea || (minAngle(b.poly) < BLOCKS.pocketAngle && a < 2 * BLOCKS.pocketArea));
    out.push({
      ...b,
      use: downtown || pocket ? 'plaza' : 'built',
      kind: piece.kind,
      cell: piece.cell,
      square: false,
      pocket,
      area: a,
      ring: piece.roads.some((id) => roads[id].role === 'ring'),
    });
  }
  out.push(...medians(chart, plan));
  out.push(...rim(chart, outline, plan));
  return out;
}

/** The Ring's median: a strip down the middle of each side, stopping short of the junctions at its corners. */
function medians(chart: CityChart, plan: StreetPlan): BlockDraft[] {
  const out: BlockDraft[] = [];
  const boulevard = ROAD_CLASSES.boulevard;
  const avenue = ROAD_CLASSES.avenue;
  const n = plan.ring.length;
  for (let k = 0; k < n; k++) {
    const a = plan.ring[k];
    const b = plan.ring[(k + 1) % n];
    const len = dist(a, b);
    const ux = (b[0] - a[0]) / len;
    const uz = (b[1] - a[1]) / len;
    // Clear of the crossing traffic: the radial's carriageway and the next side's, and a gap.
    const endAt = (corner: P, k2: number, dir: number): number => {
      const sc = chart.scaleAt(corner[0], corner[1]);
      const radial = plan.roads[plan.radialIds + k2].line;
      const rx = radial[1][0] - radial[0][0];
      const rz = radial[1][1] - radial[0][1];
      const rl = Math.sqrt(rx * rx + rz * rz);
      const sin = Math.max(0.3, snapUnit(Math.abs((ux * rz - uz * rx) / rl)));
      const clear = (avenue.carriageway / 2 + BLOCKS.medianGap) / sin + boulevard.carriageway / 2;
      return snap((clear / sc) * dir);
    };
    const s0 = endAt(a, k, 1);
    const s1 = len + endAt(b, (k + 1) % n, -1);
    if (s1 - s0 < 3) continue;
    const sc = chart.scaleAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    const h = boulevard.median / 2 / sc;
    const nx = -uz * h;
    const nz = ux * h;
    const p0: P = [a[0] + ux * s0, a[1] + uz * s0];
    const p1: P = [a[0] + ux * s1, a[1] + uz * s1];
    const poly: P[] = [snapP(p0[0] - nx, p0[1] - nz), snapP(p1[0] - nx, p1[1] - nz), snapP(p1[0] + nx, p1[1] + nz), snapP(p0[0] + nx, p0[1] + nz)];
    const id = plan.ringIds + k;
    out.push({ poly, roads: [id, id, id, id], pavements: [0, 0, 0, 0], use: 'median', kind: 'downtown', cell: 0, square: false, pocket: false, area: trueArea(chart, poly), ring: true });
  }
  return out;
}

/** Outline radius at a bearing (chart metres), interpolated. */
function outlineR(o: CityOutline, a: number): number {
  const n = o.radius.length;
  let t = (a / TAU) * n;
  t = ((t % n) + n) % n;
  const i = Math.floor(t);
  const f = t - i;
  return o.radius[i] + (o.radius[(i + 1) % n] - o.radius[i]) * f;
}

function bearingOf(p: P): number {
  const a = Math.atan2(p[1], p[0]);
  return snapUnit(a < 0 ? a + TAU : a);
}

/**
 * Outside the Edge Road, out to the outline: a strip per stretch of road, cut where the shore starts and stops into
 * the quay (on the shore) and the verge (inland).
 */
function rim(chart: CityChart, outline: CityOutline, plan: StreetPlan): BlockDraft[] {
  const { edge, edgeShore, radialEnds } = plan;
  const m = edge.length;
  const hw = halfWidth(ROAD_CLASSES.avenue);
  // The Edge Road's outer pavement: the closed road moved out by half an avenue.
  const wa: number[] = [];
  const wb: number[] = [];
  for (let i = 0; i < m; i++) {
    const a = edge[i];
    const b = edge[(i + 1) % m];
    wa.push(-hw / chart.scaleAt(a[0], a[1]));
    wb.push(-hw / chart.scaleAt(b[0], b[1]));
  }
  const outer = inset(edge, wa, wb);
  if (!outer) return [];
  const M = outer.poly.length;
  const out: BlockDraft[] = [];
  const n = radialEnds.length;
  for (let k = 0; k < n; k++) {
    const road = plan.edgeIds + k;
    const i0 = radialEnds[k];
    const i1 = radialEnds[(k + 1) % n];
    // The outer pavement's edges that came from this stretch's edges (a short one may have folded away).
    const span = (i1 - i0 + m) % m;
    const js: number[] = [];
    for (let j = 0; j < M; j++) if ((outer.from[j] - i0 + m) % m < span) js.push(j);
    if (js.length === 0) continue;
    js.sort((a, b) => ((outer.from[a] - i0 + m) % m) - ((outer.from[b] - i0 + m) % m));
    const inner = js.map((j) => outer.poly[j]);
    inner.push(outer.poly[(js[js.length - 1] + 1) % M]);
    const idx = js.map((j) => outer.from[j]);
    const b0 = bearingOf(inner[0]);
    let b1 = bearingOf(inner[inner.length - 1]);
    if (b1 <= b0) b1 += TAU;
    // The outline from b0 to b1, then back along the road's outer pavement.
    const poly: P[] = [];
    const roadsOf: number[] = [];
    const steps = Math.max(2, Math.ceil(((b1 - b0) / TAU) * outline.radius.length * 2));
    for (let s = 0; s <= steps; s++) {
      const a = b0 + ((b1 - b0) * s) / steps;
      const r = outlineR(outline, a);
      poly.push(snapP(r * Math.cos(a), r * Math.sin(a)));
      roadsOf.push(-1);
    }
    roadsOf[roadsOf.length - 1] = -1;
    for (let j = inner.length - 1; j >= 0; j--) {
      poly.push(inner[j]);
      roadsOf.push(j > 0 ? road : -1);
    }
    if (area(poly) <= 0) continue;
    // Cut at the shore's ends: the runs of shore and inland along the stretch.
    const flags = idx.map((i) => edgeShore[i]);
    const cuts: { a: number; shore: number }[] = [];
    let runStart = b0;
    for (let j = 1; j < flags.length; j++) {
      if (flags[j] === flags[j - 1]) continue;
      let a = bearingOf([(inner[j][0] + inner[j - 1][0]) / 2, (inner[j][1] + inner[j - 1][1]) / 2]);
      if (a < b0) a += TAU;
      cuts.push({ a: runStart, shore: flags[j - 1] });
      runStart = a;
    }
    cuts.push({ a: runStart, shore: flags[flags.length - 1] ?? 0 });
    for (let c = 0; c < cuts.length; c++) {
      const from = cuts[c].a;
      const to = c + 1 < cuts.length ? cuts[c + 1].a : b1;
      let part = poly.slice();
      const tagged = poly.map((p, i) => ({ p, road: roadsOf[i] }));
      // Keep bearings after `from` and before `to`: half-planes through the centre.
      if (c > 0) part = clipHalf(part, snapUnit(Math.sin(from)), snapUnit(-Math.cos(from)), 0);
      if (c + 1 < cuts.length) part = clipHalf(part, snapUnit(-Math.sin(to)), snapUnit(Math.cos(to)), 0);
      part = part.map((p) => snapP(p[0], p[1]));
      if (part.length < 3 || area(part) < 1) continue;
      // Each new edge faces the road when it lies along the road's outer pavement.
      const rds = part.map((p, i) => {
        const q = part[(i + 1) % part.length];
        return edgeOn(tagged, p, q);
      });
      const shore = cuts[c].shore === 1;
      out.push({
        poly: part,
        roads: rds,
        pavements: rds.map((r) => (r >= 0 ? ROAD_CLASSES.avenue.pavement : 0)),
        use: shore ? 'quay' : 'verge',
        kind: shore ? 'harbour' : 'residential',
        cell: -1,
        square: false,
        pocket: false,
        area: trueArea(chart, part),
        ring: false,
      });
    }
  }
  return out;
}

/** The road of the original edge a clipped edge p–q lies along (-1 if none). */
function edgeOn(tagged: { p: P; road: number }[], p: P, q: P): number {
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
    const off = Math.abs((mx - a[0]) * ez - (mz - a[1]) * ex) / Math.sqrt(l2);
    if (off < 0.05) return tagged[i].road;
  }
  return -1;
}

/**
 * Cut a square off one end of a block: across its longest front, at the end nearer `toward`, about `share` of its
 * area. Returns [square, the rest]; the cut between them faces no road. Null when either comes out too small.
 */
export function squareOff(chart: CityChart, b: BlockDraft, share: number, toward: P): [BlockDraft, BlockDraft] | null {
  const n = b.poly.length;
  let best = -1;
  let bestL = -1;
  for (let i = 0; i < n; i++) {
    if (b.roads[i] < 0) continue;
    const l = dist(b.poly[i], b.poly[(i + 1) % n]);
    if (l > bestL) {
      bestL = l;
      best = i;
    }
  }
  if (best < 0) return null;
  const a = b.poly[best];
  const e = b.poly[(best + 1) % n];
  let ux = (e[0] - a[0]) / bestL;
  let uz = (e[1] - a[1]) / bestL;
  // u runs toward the far end: the square is the part with u below the cut.
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of b.poly) {
    const v = p[0] * ux + p[1] * uz;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const t = toward[0] * ux + toward[1] * uz;
  if (Math.abs(t - lo) > Math.abs(t - hi)) {
    ux = -ux;
    uz = -uz;
    [lo, hi] = [-hi, -lo];
  }
  const whole = area(b.poly);
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    if (area(clipHalf(b.poly, ux, uz, mid)) < share * whole) lo = mid;
    else hi = mid;
  }
  const c = snap((lo + hi) / 2);
  const tagged = b.poly.map((p, i) => ({ p, road: b.roads[i], pave: b.pavements[i] }));
  const part = (sx: number, sz: number, sc: number): BlockDraft | null => {
    const poly = clipHalf(b.poly, sx, sz, sc).map((p) => snapP(p[0], p[1]));
    if (poly.length < 3 || area(poly) < 1) return null;
    const roads = poly.map((p, i) => edgeOn(tagged, p, poly[(i + 1) % poly.length]));
    const pavements = roads.map((r) => (r < 0 ? 0 : (tagged.find((q) => q.road === r)?.pave ?? 0)));
    return { ...b, poly, roads, pavements, area: trueArea(chart, poly) };
  };
  const sq = part(ux, uz, c);
  const rest = part(-ux, -uz, -c);
  if (!sq || !rest || sq.area < 100 || rest.area < BLOCKS.pocketArea) return null;
  return [sq, rest];
}
