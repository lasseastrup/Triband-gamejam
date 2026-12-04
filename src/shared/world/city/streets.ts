/**
 * The street plan: where every road runs, in chart metres, before anything has a width.
 *
 * - **The Ring**, a polygon round the middle with a corner per radial, its sides roads of their own.
 * - **Radials** from each corner of the Ring out to **the Edge Road**, which runs just inside the outline: a verge's
 *   width in inland, a quay's width in at the shore.
 * - **Neighbourhoods**: the cells between two radials, the Ring and the Edge Road. Each is cut into blocks by streets
 *   on a grid of its own, turned to suit it: the biggest piece first, across its longer side, along the grid line
 *   nearest its middle that meets both roads it ends on at a good angle, clear of corners and other junctions (or
 *   joining a street end across the road into a crossing), until every piece is about a block.
 *
 * Every street ends on another road: no dead ends. The inside of the Ring is the central plaza: no streets there.
 */
import { Rng, mixSeed } from '../../../core/rng';
import { DEG, area, centroid, dist, extent, inset, lineHits, pointIn, rayHit, snap, snapP, snapUnit, splitPiece, type P, type Piece } from './geom';
import { EDGE, GRID, RING, ROAD_CLASSES, halfWidth } from './params';
import type { CityChart, CityOutline, DistrictKind, RoadClass, RoadRole } from './types';

export interface RoadDraft {
  id: number;
  role: RoadRole;
  cls: RoadClass;
  line: P[];
  /** The cell a grid street lies in (0 for the Ring, -1 for the Edge Road). */
  cell: number;
}

export interface CellDraft {
  index: number;
  poly: P[];
  roads: number[];
  kind: DistrictKind;
  /** The share of its Edge Road on the shore (0 for downtown). */
  shore: number;
  /** Grid direction (unit, snapped). */
  ax: number;
  az: number;
  /** The class of the streets cut in it, when not the district's own (the planet city's cells take lanes). */
  gridCls?: RoadClass;
  /** Street spacing (true metres), when not the district's own. */
  spacing?: number;
  /**
   * Grown streets (the planet city): each cut turns off the grid by up to `wander` radians, bends once at a kink
   * up to `kink` of its length aside, and meets its roads at no sharper angle than `minAngle` degrees.
   */
  wander?: number;
  kink?: number;
  minAngle?: number;
}

export interface PieceDraft extends Piece {
  cell: number;
  kind: DistrictKind;
}

export interface StreetPlan {
  roads: RoadDraft[];
  cells: CellDraft[];
  pieces: PieceDraft[];
  ring: P[];
  /** The Edge Road's centre line, closed, counter-clockwise, with the radials' ends among its corners. */
  edge: P[];
  /** Per Edge Road corner: 1 on the shore. */
  edgeShore: number[];
  /** Indices into `edge` of radial k's end. */
  radialEnds: number[];
  /** Ids of the first ring, radial and edge roads (k-th is first + k). */
  ringIds: number;
  radialIds: number;
  edgeIds: number;
  /** Tees: per road, the points where streets meet it (besides its ends). */
  tees: Map<number, P[]>;
}

const TAU = 2 * Math.PI;

/** Outline radius at any bearing, interpolated. */
function outlineAt(o: CityOutline, a: number): { r: number; shore: number } {
  const n = o.radius.length;
  let t = (a / TAU) * n;
  t = ((t % n) + n) % n;
  const i = Math.floor(t);
  const f = t - i;
  const j = (i + 1) % n;
  return { r: o.radius[i] + (o.radius[j] - o.radius[i]) * f, shore: o.shore[i] + (o.shore[j] - o.shore[i]) * f };
}

/** The Edge Road's centre line: the outline moved in by a verge or a quay and half an avenue, corners about EDGE.step apart. */
/** The deviation of the shore's easing along the Edge Road, in fine bearings (256 to the turn). */
const EASE = 8;

function edgeRoad(o: CityOutline, chart: CityChart): { pts: P[]; shore: number[] } {
  const N = 256;
  const avenue = halfWidth(ROAD_CLASSES.avenue);
  // The shore eased over a long stretch (a deviation of EASE fine bearings, about 12 m on a tiny planet), so the road
  // swings gently from verge to quay instead of kinking: a kink is a corner the lots behind it cannot follow.
  const fine: { p: P; shore: number }[] = [];
  for (let i = 0; i < N; i++) {
    const a = (TAU * i) / N;
    const c = snapUnit(Math.cos(a));
    const s = snapUnit(Math.sin(a));
    let w = 0;
    let tw = 0;
    for (let d = -3 * EASE; d <= 3 * EASE; d++) {
      const k = snapUnit(Math.exp(-(d * d) / (2 * EASE * EASE)));
      w += outlineAt(o, a + (d * TAU) / N).shore * k;
      tw += k;
    }
    const ease = snap(w / tw);
    const { r } = outlineAt(o, a);
    const sc = chart.scaleAt(r * c, r * s);
    const inset = (EDGE.verge + (EDGE.quay - EDGE.verge) * ease + avenue) / sc;
    const q = snap(r - inset);
    fine.push({ p: snapP(q * c, q * s), shore: ease >= 0.5 ? 1 : 0 });
  }
  const pts: P[] = [];
  const shore: number[] = [];
  let walked = EDGE.step;
  for (let i = 0; i < N; i++) {
    if (i > 0) walked += dist(fine[i - 1].p, fine[i].p);
    if (walked >= EDGE.step) {
      pts.push(fine[i].p);
      shore.push(fine[i].shore);
      walked = 0;
    }
  }
  if (dist(pts[pts.length - 1], pts[0]) < EDGE.step * 0.5) {
    pts.pop();
    shore.pop();
  }
  return { pts, shore };
}

/** The shortest radial (true metres): a junction gap and a little. */
const RADIAL_MIN = GRID.junctionGap + 3;

export function planStreets(chart: CityChart, outline: CityOutline, mean: number, seed: number): StreetPlan | null {
  const rng = new Rng(mixSeed(seed, 0xc17e));
  const theta0 = rng.next() * TAU;

  // The Ring and how many radials: corners about RING.side apart.
  const ringR = snap(Math.min(RING.max, Math.max(RING.min, mean * RING.share)));
  const n = Math.min(RING.maxRadials, Math.max(RING.minRadials, Math.round((TAU * ringR) / RING.side)));
  const ring: P[] = [];
  for (let k = 0; k < n; k++) {
    const a = theta0 + (TAU * k) / n;
    const r = ringR + (rng.next() * 2 - 1) * RING.jitter;
    ring.push(snapP(r * Math.cos(a), r * Math.sin(a)));
  }

  // The Edge Road, and where each radial meets it (inserted among its corners).
  const { pts: edge0, shore: shore0 } = edgeRoad(outline, chart);
  const hits: { p: P; seg: number; t: number }[] = [];
  for (let k = 0; k < n; k++) {
    const [vx, vz] = ring[k];
    const a = Math.atan2(vz, vx) + (rng.next() * 2 - 1) * RING.radialTurn * DEG;
    const dx = snapUnit(Math.cos(a));
    const dz = snapUnit(Math.sin(a));
    const hit = rayHit(vx, vz, dx, dz, edge0);
    if (!hit) return null;
    hits.push(hit);
    // Where the shore pulls the Edge Road in close to the Ring, the radial would be shorter than two junctions may be
    // apart: the Ring's corner steps back along the radial's line (the radial keeps its bearing and its end).
    const least = snap(RADIAL_MIN / chart.scaleAt(hit.p[0], hit.p[1]));
    if (dist(ring[k], hit.p) < least) {
      const back = snapP(hit.p[0] - dx * least, hit.p[1] - dz * least);
      // Not so far back that the plaza is squeezed: then the radial stays short (the junction-gap test says so).
      if (Math.hypot(back[0], back[1]) >= ringR * 0.6) ring[k] = back;
    }
  }
  // Insert the ends, segment by segment (two on one segment in order along it).
  const edge: P[] = [];
  const edgeShore: number[] = [];
  const radialEnds: number[] = new Array(n).fill(-1);
  for (let i = 0; i < edge0.length; i++) {
    edge.push(edge0[i]);
    edgeShore.push(shore0[i]);
    const on = hits.map((h, k) => ({ h, k })).filter((e) => e.h.seg === i);
    on.sort((a, b) => dist(edge0[i], a.h.p) - dist(edge0[i], b.h.p) || a.k - b.k);
    for (const { h, k } of on) {
      // An end on a corner (or a centimetre off it) takes the corner.
      const last = edge[edge.length - 1];
      if (dist(last, h.p) < 0.5) {
        edge[edge.length - 1] = h.p;
        radialEnds[k] = edge.length - 1;
      } else {
        edge.push(h.p);
        edgeShore.push(shore0[i]);
        radialEnds[k] = edge.length - 1;
      }
    }
  }
  // The next corner after an end could be a centimetre on: drop it.
  for (let k = 0; k < n; k++) {
    const i = radialEnds[k];
    const j = (i + 1) % edge.length;
    if (!radialEnds.includes(j) && dist(edge[i], edge[j]) < 0.5) {
      edge.splice(j, 1);
      edgeShore.splice(j, 1);
      for (let m = 0; m < n; m++) if (radialEnds[m] > j) radialEnds[m]--;
    }
  }
  // The radials' ends must go round in order, one stretch of Edge Road between neighbours.
  for (let k = 0; k < n; k++) {
    const a = radialEnds[k];
    const b = radialEnds[(k + 1) % n];
    if (a === b) return null;
  }
  const order = radialEnds.map((e, k) => ({ e, k })).sort((p, q) => p.e - q.e);
  const start = order.findIndex((o) => o.k === 0);
  for (let m = 0; m < n; m++) if (order[(start + m) % n].k !== m) return null;

  const roads: RoadDraft[] = [];
  const ringIds = 0;
  for (let k = 0; k < n; k++) roads.push({ id: roads.length, role: 'ring', cls: 'boulevard', line: [ring[k], ring[(k + 1) % n]], cell: 0 });
  const radialIds = roads.length;
  for (let k = 0; k < n; k++) roads.push({ id: roads.length, role: 'radial', cls: 'avenue', line: [ring[k], edge[radialEnds[k]]], cell: -1 });
  const edgeIds = roads.length;
  const stretch = (k: number): number[] => {
    const out: number[] = [];
    const a = radialEnds[k];
    const b = radialEnds[(k + 1) % n];
    for (let i = a; ; i = (i + 1) % edge.length) {
      out.push(i);
      if (i === b) break;
    }
    return out;
  };
  for (let k = 0; k < n; k++) roads.push({ id: roads.length, role: 'edge', cls: 'avenue', line: stretch(k).map((i) => edge[i]), cell: -1 });

  // Cells: downtown, then the neighbourhood between radial k and k + 1.
  const cells: CellDraft[] = [];
  cells.push({ index: 0, poly: ring.slice(), roads: ring.map((_, k) => ringIds + k), kind: 'downtown', shore: 0, ax: 1, az: 0 });
  for (let k = 0; k < n; k++) {
    const k1 = (k + 1) % n;
    const idx = stretch(k);
    const poly: P[] = [ring[k]];
    const ids: number[] = [radialIds + k];
    let sh = 0;
    for (let m = 0; m < idx.length; m++) {
      poly.push(edge[idx[m]]);
      ids.push(m < idx.length - 1 ? edgeIds + k : radialIds + k1);
      if (m < idx.length - 1) sh += edgeShore[idx[m]];
    }
    poly.push(ring[k1]);
    ids.push(ringIds + k);
    if (area(poly) <= 0) return null;
    const mid = Math.atan2(ring[k][1] + ring[k1][1], ring[k][0] + ring[k1][0]);
    const angle = mid + Math.PI / 2 + (rng.next() * 2 - 1) * GRID.turn * DEG;
    cells.push({ index: k + 1, poly, roads: ids, kind: 'midtown', shore: snap(sh / Math.max(1, idx.length - 1)), ax: snapUnit(Math.cos(angle)), az: snapUnit(Math.sin(angle)) });
  }
  assignKinds(cells);

  // Cut the neighbourhoods into blocks. Downtown stays whole: it is the central plaza.
  const log = new JunctionLog(chart);
  for (const r of roads) log.fixed(r.id, r.line[0], r.line[r.line.length - 1]);
  const pieces: PieceDraft[] = [{ poly: cells[0].poly.slice(), roads: cells[0].roads.slice(), cell: 0, kind: 'downtown' }];
  for (const cell of cells.slice(1)) {
    const cutter = new Cutter(cell, log, chart, rng, roads, ringR, mean);
    pieces.push(...cutter.cutAll());
  }
  return { roads, cells, pieces, ring, edge, edgeShore, radialEnds, ringIds, radialIds, edgeIds, tees: log.tees() };
}

/**
 * Which kind each neighbourhood is: the old town the cell most on the shore (and its neighbour too when that is
 * mostly shore as well); the park's cell the most inland one, away from the old town if it can be; midtown the rest
 * (their outer blocks become harbour or residential when they are cut).
 */
function assignKinds(cells: CellDraft[]): void {
  const hoods = cells.slice(1);
  const n = hoods.length;
  let old = 0;
  for (let i = 1; i < n; i++) if (hoods[i].shore > hoods[old].shore) old = i;
  const olds = new Set([old]);
  const l = (old + n - 1) % n;
  const r = (old + 1) % n;
  const side = hoods[l].shore > hoods[r].shore ? l : r;
  if (n >= 6 && hoods[side].shore >= 0.5) olds.add(side);
  let park = -1;
  for (let pass = 0; pass < 2 && park < 0; pass++) {
    for (let i = 0; i < n; i++) {
      if (olds.has(i)) continue;
      const near = olds.has((i + 1) % n) || olds.has((i + n - 1) % n);
      if (pass === 0 && near) continue;
      if (park < 0 || hoods[i].shore < hoods[park].shore) park = i;
    }
  }
  hoods.forEach((h, i) => {
    h.kind = olds.has(i) && h.shore > 0 ? 'oldtown' : i === park ? 'park' : 'midtown';
  });
}

/**
 * Junctions along each road: the fixed ones (the ends of the Ring's sides, the radials and the Edge Road's stretches)
 * and the street ends (tees), each with the side of the road it came from, so a street end across the road can join
 * it in a crossing.
 */
export class JunctionLog {
  private readonly points = new Map<number, { p: P; side: number; tee: boolean }[]>();

  constructor(private readonly chart: CityChart) {}

  fixed(road: number, a: P, b: P): void {
    this.add(road, a, 0, false);
    this.add(road, b, 0, false);
  }

  /** A street end another chart already put on this road (round three: a neighbouring cell's), from `side`. */
  tee(road: number, p: P, side: number): void {
    this.add(road, p, side, true);
  }

  private add(road: number, p: P, side: number, tee: boolean): void {
    const list = this.points.get(road);
    if (list) list.push({ p, side, tee });
    else this.points.set(road, [{ p, side, tee }]);
  }

  /**
   * Where a street from `side` of the road meeting it near p may meet it: p when clear of the others, an existing tee
   * from the other side within the join distance (the two then cross), or null.
   */
  find(road: number, p: P, side: number): { p: P; join: boolean } | null {
    const sc = this.chart.scaleAt(p[0], p[1]);
    const gap = GRID.junctionGap / sc;
    const join = GRID.join / sc;
    let near: P | null = null;
    for (const q of this.points.get(road) ?? []) {
      const d = dist(q.p, p);
      if (d >= gap) continue;
      if (!q.tee || q.side === side || d > join || near) return null;
      near = q.p;
    }
    return near ? { p: near, join: true } : { p, join: false };
  }

  commit(road: number, p: P, side: number, join: boolean): void {
    if (!join) {
      this.add(road, p, side, true);
      return;
    }
    for (const q of this.points.get(road) ?? []) if (q.p[0] === p[0] && q.p[1] === p[1]) q.tee = false;
  }

  /** Every street end on a road, with the side it came from (round three hands them to the cell across the road). */
  teeSides(road: number): { p: P; side: number }[] {
    return (this.points.get(road) ?? []).filter((q) => q.side !== 0).map((q) => ({ p: q.p, side: q.side }));
  }

  tees(): Map<number, P[]> {
    const out = new Map<number, P[]>();
    for (const [road, list] of this.points) {
      const seen = new Set<string>();
      for (const q of list) {
        if (q.side === 0) continue;
        const key = `${q.p[0]},${q.p[1]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const l = out.get(road);
        if (l) l.push(q.p);
        else out.set(road, [q.p]);
      }
    }
    return out;
  }
}

/** One neighbourhood's grid and the cuts made along it. */
export class Cutter {
  private readonly offA: number;
  private readonly offB: number;

  constructor(
    private readonly cell: CellDraft,
    private readonly log: JunctionLog,
    private readonly chart: CityChart,
    rng: Rng,
    private readonly roads: RoadDraft[],
    private readonly ringR: number,
    private readonly mean: number,
  ) {
    this.offA = snap(rng.next());
    this.offB = snap(rng.next());
    this.rng = rng;
  }

  private readonly rng: Rng;

  /** The kind a piece of this cell would be: the cell's, its outer part harbour or residential past the band. */
  kindOf(poly: readonly P[], roads: readonly number[]): DistrictKind {
    const c = this.cell;
    if (c.kind === 'park') return 'park';
    const [cx, cz] = centroid(poly);
    const r = Math.sqrt(cx * cx + cz * cz);
    const band = (this.ringR + this.mean) / 2;
    const touchesRing = roads.some((id) => this.roads[id].role === 'ring');
    const outer = !touchesRing && r > band;
    if (!outer) return c.kind;
    const onShore = c.shore >= 0.3;
    if (c.kind === 'oldtown') return onShore ? 'harbour' : 'oldtown';
    return onShore ? 'harbour' : 'residential';
  }

  cutAll(): PieceDraft[] {
    const c = this.cell;
    let queue: Piece[] = [{ poly: c.poly.slice(), roads: c.roads.slice() }];
    const done: Piece[] = [];
    while (queue.length > 0) {
      // The biggest piece first, so the long streets are laid before the short ones (ties: the order they came).
      queue = queue.map((p, i) => ({ p, i, a: snap(area(p.poly)) })).sort((x, y) => y.a - x.a || x.i - y.i).map((e) => e.p);
      const piece = queue.shift()!;
      const halves = this.cut(piece);
      if (halves) queue.push(...halves);
      else done.push(piece);
    }
    return done.map((p) => ({ ...p, cell: c.index, kind: this.kindOf(p.poly, p.roads) }));
  }

  private cut(piece: Piece): [Piece, Piece] | null {
    const [cx, cz] = centroid(piece.poly);
    const sc = this.chart.scaleAt(cx, cz);
    const kind = this.kindOf(piece.poly, piece.roads);
    const spacing = (this.cell.spacing ?? GRID.spacing[kind === 'park' ? 'midtown' : kind]) / sc;
    let { ax, az } = this.cell;
    if (this.cell.wander) {
      const w = snapUnit((this.rng.next() * 2 - 1) * this.cell.wander);
      const c = Math.cos(w);
      const s = Math.sin(w);
      [ax, az] = [snapUnit(ax * c - az * s), snapUnit(ax * s + az * c)];
    }
    const bx = -az;
    const bz = ax;
    const [a0, a1] = extent(piece.poly, ax, az);
    const [b0, b1] = extent(piece.poly, bx, bz);
    const spanA = (a1 - a0) / spacing;
    const spanB = (b1 - b0) / spacing;
    if (spanA <= GRID.blockSpan && spanB <= GRID.blockSpan) return null;
    // Across the longer extent first: a street along a cuts the b extent.
    const order: boolean[] = spanB >= spanA ? [true, false] : [false, true];
    for (const first of order) {
      const [lo, hi] = first ? [b0, b1] : [a0, a1];
      if ((hi - lo) / spacing <= GRID.blockSpan) continue;
      const mid = (lo + hi) / 2;
      const margin = spacing * 0.42;
      const off = (first ? this.offA : this.offB) * spacing;
      const lines: number[] = [];
      for (let k = Math.ceil((lo + margin - off) / spacing); off + k * spacing < hi - margin; k++) lines.push(snap(off + k * spacing));
      lines.sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid) || p - q);
      // Off the grid as a last resort: a quarter spacing apart round the middle.
      for (let k = 0; k <= 4; k++) {
        for (const c of k === 0 ? [mid] : [mid - (k * spacing) / 4, mid + (k * spacing) / 4]) {
          if (c > lo + margin && c < hi - margin) lines.push(snap(c));
        }
      }
      for (const c of lines) {
        const halves = first ? this.tryCut(piece, bx, bz, c) : this.tryCut(piece, ax, az, c);
        if (halves) return halves;
      }
    }
    return null;
  }

  /** Cut along n·p = c if the street there meets both its roads well; null otherwise. */
  private tryCut(piece: Piece, nx: number, nz: number, c: number): [Piece, Piece] | null {
    const poly = piece.poly;
    const hits = lineHits(poly, nx, nz, c);
    if (hits.length !== 2) return null;
    const [cx, cz] = centroid(poly);
    const sc = this.chart.scaleAt(cx, cz);
    const keep = GRID.cornerKeep / sc;
    const ends: { p: P; join: boolean; road: number; edge: number; side: number }[] = [];
    for (const h of hits) {
      if (!this.awayFromCorners(h.p, poly, keep)) return null;
      const road = piece.roads[h.edge];
      // The side of the road the piece is on: the sign of its edge's left normal toward the piece.
      const a = poly[h.edge];
      const b = poly[(h.edge + 1) % poly.length];
      const side = this.sideOf(road, a, b);
      const placed = this.log.find(road, h.p, side);
      if (!placed) return null;
      // A joined end must still be on this edge of the piece.
      if (placed.join && !onSegment(placed.p, a, b)) return null;
      ends.push({ p: placed.p, join: placed.join, road, edge: h.edge, side });
    }
    const [e0, e1] = ends;
    const len = dist(e0.p, e1.p);
    if (len < GRID.minStreet / sc) return null;
    // A grown street bends once, aside from its middle (drawn even when too small to use, so the stream stays put).
    const kink = this.cell.kink ?? 0;
    const bend = kink > 0 ? snap((this.rng.next() * 2 - 1) * kink) : 0;
    const along = kink > 0 ? snap(0.35 + 0.3 * this.rng.next()) : 0.5;
    const mid: P[] = [];
    if (Math.abs(bend) * len * sc >= 1) {
      const k = snapP(e0.p[0] + (e1.p[0] - e0.p[0]) * along - (e1.p[1] - e0.p[1]) * bend, e0.p[1] + (e1.p[1] - e0.p[1]) * along + (e1.p[0] - e0.p[0]) * bend);
      if (pointIn(poly, k[0], k[1])) mid.push(k);
    }
    const minSin = snapUnit(Math.sin((this.cell.minAngle ?? GRID.minAngle) * DEG));
    for (const e of ends) {
      const a = poly[e.edge];
      const b = poly[(e.edge + 1) % poly.length];
      const ex = b[0] - a[0];
      const ez = b[1] - a[1];
      // The street's own first or last leg.
      const o = mid.length === 0 ? (e === e0 ? e1.p : e0.p) : mid[0];
      const dx = o[0] - e.p[0];
      const dz = o[1] - e.p[1];
      const sin = snapUnit(Math.abs(dx * ez - dz * ex) / (Math.sqrt(dx * dx + dz * dz) * Math.sqrt(ex * ex + ez * ez)));
      if (sin < minSin) return null;
    }
    const id = this.roads.length;
    const halves = splitPiece(piece, e0.p, e0.edge, e1.p, e1.edge, id, mid);
    if (!halves) return null;
    // Both halves must leave a block worth building on once the roads have their widths.
    const cls: RoadClass = this.cell.gridCls ?? (this.cell.kind === 'oldtown' ? 'lane' : 'street');
    for (const h of halves) if (this.blockArea(h, id, cls) < GRID.minBlock) return null;
    for (const e of ends) this.log.commit(e.road, e.p, e.side, e.join);
    // Both crossing roads keep their ids; the new street runs from end to end.
    this.roads.push({ id, role: 'grid', cls, line: [e0.p, ...mid, e1.p], cell: this.cell.index });
    return halves;
  }

  /** True area of the block a piece leaves at the back of its pavements (the street `pending` not yet a road). */
  private blockArea(piece: Piece, pending: number, cls: RoadClass): number {
    const n = piece.poly.length;
    const wa: number[] = [];
    const wb: number[] = [];
    for (let i = 0; i < n; i++) {
      const id = piece.roads[i];
      const hw = halfWidth(ROAD_CLASSES[id === pending ? cls : this.roads[id].cls]);
      const a = piece.poly[i];
      const b = piece.poly[(i + 1) % n];
      wa.push(hw / this.chart.scaleAt(a[0], a[1]));
      wb.push(hw / this.chart.scaleAt(b[0], b[1]));
    }
    const r = inset(piece.poly, wa, wb);
    if (!r) return 0;
    const [cx, cz] = centroid(r.poly);
    const sc = this.chart.scaleAt(cx, cz);
    return area(r.poly) * sc * sc;
  }

  /** +1 or -1: which side of a road a piece edge along it lies on (the left of the road's own direction is +1). */
  private sideOf(road: number, a: P, b: P): number {
    const line = this.roads[road].line;
    // The road segment the edge lies along: the one whose direction best matches the edge's.
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    let best = 0;
    let bestAbs = -1;
    for (let i = 0; i + 1 < line.length; i++) {
      const rx = line[i + 1][0] - line[i][0];
      const rz = line[i + 1][1] - line[i][1];
      const mx = (a[0] + b[0]) / 2 - line[i][0];
      const mz = (a[1] + b[1]) / 2 - line[i][1];
      // Off the segment's line by little, and along it.
      const l2 = rx * rx + rz * rz;
      const t = (mx * rx + mz * rz) / l2;
      if (t < -0.01 || t > 1.01) continue;
      const dot = ex * rx + ez * rz;
      if (Math.abs(dot) > bestAbs) {
        bestAbs = Math.abs(dot);
        best = dot;
      }
    }
    // The piece is on the left of its own edge: on the road's left when they run the same way.
    return best >= 0 ? 1 : -1;
  }

  private awayFromCorners(p: P, poly: readonly P[], keep: number): boolean {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const prev = poly[(i + n - 1) % n];
      const c = poly[i];
      const next = poly[(i + 1) % n];
      const ux = c[0] - prev[0];
      const uz = c[1] - prev[1];
      const vx = next[0] - c[0];
      const vz = next[1] - c[1];
      // Corners of the Edge Road that barely turn are not junctions.
      const turn = snapUnit(Math.abs(Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz)));
      if (turn < snapUnit(25 * DEG)) continue;
      if (dist(p, c) < keep) return false;
    }
    return true;
  }
}

function onSegment(p: P, a: P, b: P): boolean {
  const ex = b[0] - a[0];
  const ez = b[1] - a[1];
  const l2 = ex * ex + ez * ez;
  const t = ((p[0] - a[0]) * ex + (p[1] - a[1]) * ez) / l2;
  if (t < 0 || t > 1) return false;
  const off = Math.abs((p[0] - a[0]) * ez - (p[1] - a[1]) * ex) / Math.sqrt(l2);
  return off < 0.05;
}
