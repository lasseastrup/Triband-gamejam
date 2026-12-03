/**
 * Each cell planned flat in a chart of its own: its polygon from the skeleton's shared points, cut into blocks by a
 * grid of its own streets (round one's Cutter), each piece moved in to the back of its pavements; the middle's plaza
 * and medians, and the strips between the Edge Road and the outline (quays at the shore, verges inland).
 *
 * A street that ends on a skeleton road is handed to the cell across that road, so a street end there can meet it in
 * a crossing and keeps a junction's gap from it.
 */
import { Rng, mixSeed } from '../../../../core/rng';
import type { Vec3 } from '../../../math';
import { pieceBlock, trueArea, type BlockDraft } from '../blocks';
import { chartData, cityChart } from '../chart';
import { DEG, area, snap, snapP, snapUnit, type P } from '../geom';
import { BLOCKS, GRID, ROAD_CLASSES, halfWidth } from '../params';
import { Cutter, JunctionLog, type CellDraft, type RoadDraft } from '../streets';
import type { CityChart, DistrictKind, RoadClass, RoadRole } from '../types';
import { TAU, frameAt, groundDist, polarDir } from './frame';
import { SKELETON } from './params';
import type { SkelCell, SkelPoint, Skeleton } from './skeleton';
import type { CityChartData, CityFrame } from './types';

/** A grid street made in a cell: its chart ends, class, and the junction keys of its ends and of the tees on it. */
export interface StreetDraft {
  id: number;
  cell: number;
  cls: RoadClass;
  a: P;
  b: P;
}

/** A street end on a road, as a direction, with the key every cell knows it by and the side it came from. */
export interface TeeDraft {
  key: string;
  dir: Vec3;
  side: number;
}

export interface CellResult {
  chart: CityChart;
  data: CityChartData;
  kind: DistrictKind;
  blocks: BlockDraft[];
  /** Junction keys of chart points in this cell (street ends), for the network. */
  keys: Map<string, string>;
}

export interface CellContext {
  frame: CityFrame;
  level: number;
  reach: number;
  seed: number;
  sk: Skeleton;
  /** Global road classes and roles by id (skeleton roads first, grid streets appended as cells make them). */
  cls: RoadClass[];
  /** Street ends on each road so far (skeleton and grid). */
  tees: Map<number, TeeDraft[]>;
  streets: StreetDraft[];
  /** Junction directions by key (skeleton junctions keyed `s:rho|theta`, street ends `c<cell>:x,z`). */
  dirs: Map<string, Vec3>;
}

const ROLE: Record<string, RoadRole> = { ring: 'ring', band: 'edge', radial: 'radial', edge: 'edge', grid: 'grid' };

/** The chart for a cell: centred on it, true at 0.6 of its reach from that centre. */
export function cellChartAt(centre: Vec3, level: number, extent: number): CityChartData {
  const f = frameAt(centre);
  const q = ((0.6 * extent) / (2 * level)) ** 2;
  const d = chartData(f.centre, level, snapUnit(1 / (1 + q)));
  return { centre: f.centre, east: f.east, south: f.south, radius: snap(d.radius), k: d.k };
}

/** Plan one cell of a band (not the middle). `kind` decides its grid and lots; an open cell is not cut. */
export function planCell(ctx: CellContext, id: number, cell: SkelCell, kind: DistrictKind, open: boolean): CellResult {
  const { frame, level, sk } = ctx;
  const t1 = cell.theta1 > cell.theta0 ? cell.theta1 : cell.theta1 + TAU;
  const tm = snapUnit(((cell.theta0 + t1) / 2) % TAU);
  const rm = snap((cell.inner + cell.outer) / 2);
  const centre = polarDir(frame, level, rm, tm);
  let extent = 0;
  for (const s of cell.sides) for (const p of s.pts) extent = Math.max(extent, groundDist(centre, p.dir, level));
  const data = cellChartAt(centre, level, extent);
  const chart = cityChart(data);
  const keys = new Map<string, string>();

  // The polygon: every side's points (every stride-th, and its ends), its edges tagged with local road ids.
  const local: RoadDraft[] = [];
  const localOf = new Map<number, number>();
  const toLocal = (g: number): number => {
    let l = localOf.get(g);
    if (l === undefined) {
      l = local.length;
      localOf.set(g, l);
      const r = sk.roads[g];
      local.push({ id: l, role: ROLE[r.role], cls: ctx.cls[g], line: r.pts.map((p) => at(chart, p)), cell: -1 });
    }
    return l;
  };
  const globalOf: number[] = [];
  const poly: P[] = [];
  const roads: number[] = [];
  for (const side of cell.sides) {
    const l = toLocal(side.road);
    const pts = side.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      if (i % SKELETON.stride !== 0 && i !== pts.length - 2) continue;
      // Skip to the side's last point after the stride, so the side ends exactly at the next side's start.
      poly.push(at(chart, pts[i]));
      roads.push(l);
    }
  }
  fixEdges(poly, roads);
  for (const g of localOf.keys()) globalOf[localOf.get(g)!] = g;

  // The grid: across the cell from the centre outward, turned a little.
  const out = at(chart, { rho: 0, theta: 0, dir: polarDir(frame, level, rm + 10, tm) });
  const inn = at(chart, { rho: 0, theta: 0, dir: polarDir(frame, level, rm - 10, tm) });
  const rng = new Rng(mixSeed(ctx.seed, 0xce11 + id * 7919));
  const angle = Math.atan2(out[1] - inn[1], out[0] - inn[0]) + (rng.next() * 2 - 1) * GRID.turn * DEG;
  const draft: CellDraft = { index: id, poly, roads, kind, shore: 0, ax: snapUnit(Math.cos(angle)), az: snapUnit(Math.sin(angle)), gridCls: 'lane', spacing: SKELETON.laneSpacing };

  // Junctions already on the cell's roads: the skeleton's, and street ends the cells across them made.
  const log = new JunctionLog(chart);
  for (const side of cell.sides) {
    const l = localOf.get(side.road)!;
    for (const j of sk.roads[side.road].junctions) {
      const d = sk.junctions.get(j.key)!;
      const p = at(chart, { rho: 0, theta: 0, dir: d });
      log.fixed(l, p, p);
    }
    for (const t of ctx.tees.get(side.road) ?? []) {
      const p = at(chart, { rho: 0, theta: 0, dir: t.dir });
      log.tee(l, p, t.side);
      keys.set(`${p[0]},${p[1]}`, t.key);
    }
  }
  const pieces = open ? [{ poly: poly.slice(), roads: roads.slice(), cell: id, kind }] : new Cutter(draft, log, chart, rng, local, 1e9, 1e9).cutAll();

  // New streets: global ids, and their ends handed on as tees of the roads they end on.
  for (let l = 0; l < local.length; l++) {
    if (globalOf[l] !== undefined) continue;
    const g = ctx.cls.length;
    globalOf[l] = g;
    ctx.cls.push(local[l].cls);
    ctx.streets.push({ id: g, cell: id, cls: local[l].cls, a: local[l].line[0], b: local[l].line[1] });
  }
  const keyOf = (p: P): string => {
    const k = `${p[0]},${p[1]}`;
    let key = keys.get(k);
    if (!key) {
      key = `c${id}:${k}`;
      keys.set(k, key);
      const d = chart.toDir(p[0], p[1]);
      ctx.dirs.set(key, [snapUnit(d[0]), snapUnit(d[1]), snapUnit(d[2])]);
    }
    return key;
  };
  for (let l = 0; l < local.length; l++) {
    const g = globalOf[l];
    const known = new Set((ctx.tees.get(g) ?? []).map((t) => t.key));
    for (const t of log.teeSides(l)) {
      const key = keyOf(t.p);
      if (known.has(key)) continue;
      known.add(key);
      const list = ctx.tees.get(g) ?? [];
      list.push({ key, dir: ctx.dirs.get(key)!, side: t.side });
      ctx.tees.set(g, list);
    }
  }

  // Blocks: each piece at the back of its pavements.
  const blocks: BlockDraft[] = [];
  for (const piece of pieces) {
    const b = pieceBlock(chart, local, piece.poly, piece.roads);
    if (!b) continue;
    const a = trueArea(chart, b.poly);
    const pocket = !open && a < BLOCKS.pocketArea;
    blocks.push({
      poly: b.poly,
      roads: b.roads.map((r) => globalOf[r]),
      pavements: b.pavements,
      use: open ? (kind === 'park' ? 'park' : 'plaza') : pocket ? 'plaza' : 'built',
      kind,
      cell: id,
      square: false,
      pocket,
      area: a,
      ring: b.roads.some((r) => sk.roads[globalOf[r]]?.role === 'ring'),
    });
  }
  if (cell.band === sk.bands) blocks.push(...rim(ctx, chart, cell, id, kind));
  blocks.push(...radialMedians(ctx, chart, cell, id));
  return { chart, data, kind, blocks, keys };
}

/** The middle: the central plaza inside the Ring, and the Ring's medians. */
export function planMiddle(ctx: CellContext): CellResult {
  const { frame, level, sk } = ctx;
  const cell = sk.cells[0];
  const data = cellChartAt(frame.centre, level, SKELETON.ring + 10);
  const chart = cityChart(data);
  const local: RoadDraft[] = [];
  const poly: P[] = [];
  const roads: number[] = [];
  for (const side of cell.sides) {
    const l = local.length;
    local.push({ id: l, role: 'ring', cls: ctx.cls[side.road], line: [], cell: 0 });
    for (let i = 0; i < side.pts.length - 1; i++) {
      poly.push(at(chart, side.pts[i]));
      roads.push(l);
    }
  }
  fixEdges(poly, roads);
  const blocks: BlockDraft[] = [];
  const b = pieceBlock(chart, local, poly, roads);
  if (b) {
    blocks.push({
      poly: b.poly,
      roads: b.roads.map((r) => cell.sides[r].road),
      pavements: b.pavements,
      use: 'plaza',
      kind: 'downtown',
      cell: 0,
      square: false,
      pocket: false,
      area: trueArea(chart, b.poly),
      ring: true,
    });
  }
  // The Ring's medians: a strip down its middle between its junctions, short of the crossing traffic.
  const boulevard = ROAD_CLASSES.boulevard;
  for (const side of cell.sides) {
    const road = sk.roads[side.road];
    for (let j = 0; j + 1 < road.junctions.length; j++) {
      const a = road.pts[road.junctions[j].at];
      const z = road.pts[road.junctions[j + 1].at];
      const za = z.theta > a.theta ? z.theta : z.theta + TAU;
      const r = SKELETON.ring;
      const circ = level * Math.sin(r / level);
      const clear = (ROAD_CLASSES.avenue.carriageway / 2 + BLOCKS.medianGap) / circ;
      const t0 = a.theta + clear;
      const t1 = za - clear;
      if ((t1 - t0) * circ < 3) continue;
      const strip = band(ctx, chart, () => r - boulevard.median / 2, () => r + boulevard.median / 2, t0, t1);
      blocks.push(medianBlock(chart, strip, side.road, 0, 'downtown'));
    }
  }
  return { chart, data, kind: 'downtown', blocks, keys: new Map() };
}

/** A main-street radial's medians along this cell's side at theta0 (each median belongs to the cell on its left). */
function radialMedians(ctx: CellContext, chart: CityChart, cell: SkelCell, id: number): BlockDraft[] {
  const { level, sk } = ctx;
  const side = cell.sides[3];
  const road = sk.roads[side.road];
  if (road.cls !== 'boulevard') return [];
  const boulevard = ROAD_CLASSES.boulevard;
  const r0 = Math.min(side.pts[0].rho, side.pts[side.pts.length - 1].rho);
  const r1 = Math.max(side.pts[0].rho, side.pts[side.pts.length - 1].rho);
  // Short of the ring roads it crosses: their carriageways and a gap.
  const a = r0 + ROAD_CLASSES[ctx.cls[cell.sides[0].road]].carriageway / 2 + BLOCKS.medianGap;
  const z = r1 - ROAD_CLASSES[ctx.cls[cell.sides[2].road]].carriageway / 2 - BLOCKS.medianGap;
  if (z - a < 3) return [];
  const t = road.theta;
  const half = (rho: number) => boulevard.median / 2 / (level * Math.sin(rho / level));
  // A strip along the bearing: out along one side, back along the other.
  const m = Math.max(1, Math.ceil((z - a) / SKELETON.step / SKELETON.stride));
  const left: P[] = [];
  const right: P[] = [];
  for (let i = 0; i <= m; i++) {
    const rho = snap(a + ((z - a) * i) / m);
    left.push(at(chart, { rho, theta: 0, dir: polarDir(ctx.frame, level, rho, snapUnit(t + half(rho))) }));
    right.push(at(chart, { rho, theta: 0, dir: polarDir(ctx.frame, level, rho, snapUnit(t - half(rho))) }));
  }
  return [medianBlock(chart, [...right, ...left.reverse()], side.road, id, 'downtown')];
}

function medianBlock(chart: CityChart, poly: P[], road: number, cell: number, kind: DistrictKind): BlockDraft {
  if (area(poly) < 0) poly.reverse();
  return { poly, roads: poly.map(() => road), pavements: poly.map(() => 0), use: 'median', kind, cell, square: false, pocket: false, area: trueArea(chart, poly), ring: true };
}

/** Points between two distances by bearing, as a closed strip from t0 to t1 (inner edge out, outer edge back). */
function band(ctx: CellContext, chart: CityChart, inner: (t: number) => number, outer: (t: number) => number, t0: number, t1: number): P[] {
  const { level, frame } = ctx;
  const rm = (inner(t0) + outer(t0)) / 2;
  const m = Math.max(1, Math.ceil(((t1 - t0) * level * Math.sin(rm / level)) / (SKELETON.step * SKELETON.stride)));
  const a: P[] = [];
  const b: P[] = [];
  for (let i = 0; i <= m; i++) {
    const t = snapUnit((t0 + ((t1 - t0) * i) / m) % TAU);
    a.push(at(chart, { rho: 0, theta: 0, dir: polarDir(frame, level, snap(inner(t)), t) }));
    b.push(at(chart, { rho: 0, theta: 0, dir: polarDir(frame, level, snap(outer(t)), t) }));
  }
  return [...a, ...b.reverse()];
}

/**
 * The strips outside the Edge Road along this cell, out to the outline: a quay where the shore eases past half, a
 * verge elsewhere, cut where it changes.
 */
function rim(ctx: CellContext, chart: CityChart, cell: SkelCell, id: number, kind: DistrictKind): BlockDraft[] {
  const { sk, reach } = ctx;
  const road = cell.sides[2].road;
  const avenue = ROAD_CLASSES.avenue;
  const hw = halfWidth(avenue);
  const t0 = cell.theta0;
  const t1 = cell.theta1 > t0 ? cell.theta1 : cell.theta1 + TAU;
  // Runs of shore and inland along the cell's stretch, sampled a degree apart.
  const runs: { a: number; z: number; shore: boolean }[] = [];
  const steps = Math.max(2, Math.ceil((t1 - t0) / DEG));
  for (let i = 0; i < steps; i++) {
    const a = snapUnit(t0 + ((t1 - t0) * i) / steps);
    const z = i + 1 === steps ? t1 : snapUnit(t0 + ((t1 - t0) * (i + 1)) / steps);
    const shore = sk.ease(((a + z) / 2) % TAU) >= 0.5;
    const last = runs[runs.length - 1];
    if (last && last.shore === shore) last.z = z;
    else runs.push({ a, z, shore });
  }
  const out: BlockDraft[] = [];
  for (const r of runs) {
    const poly = band(ctx, chart, (t) => sk.edgeRho(t) + hw, () => reach, r.a, r.z);
    if (area(poly) < 0) poly.reverse();
    if (Math.abs(area(poly)) < 1) continue;
    // The edges along the Edge Road face it; the outline and the ends face nothing.
    const n = poly.length;
    const half = n / 2;
    const roads = poly.map((_, i) => (i < half - 1 ? road : -1));
    const fixed = orientRoads(poly, roads, ctx, chart, road, hw);
    out.push({
      poly,
      roads: fixed,
      pavements: fixed.map((x) => (x >= 0 ? avenue.pavement : 0)),
      use: r.shore ? 'quay' : 'verge',
      kind: r.shore ? 'harbour' : kind,
      cell: id,
      square: false,
      pocket: false,
      area: trueArea(chart, poly),
      ring: false,
    });
  }
  return out;
}

/** Which edges of a rim strip lie along the Edge Road's outer pavement: those whose ends are both near it. */
function orientRoads(poly: P[], _roads: number[], ctx: CellContext, chart: CityChart, road: number, hw: number): number[] {
  const { sk } = ctx;
  const line = sk.roads[road].pts.map((p) => at(chart, p));
  const near = (p: P): boolean => {
    let best = Infinity;
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i];
      const b = line[i + 1];
      const ex = b[0] - a[0];
      const ez = b[1] - a[1];
      const l2 = ex * ex + ez * ez || 1;
      let t = ((p[0] - a[0]) * ex + (p[1] - a[1]) * ez) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      best = Math.min(best, Math.hypot(a[0] + ex * t - p[0], a[1] + ez * t - p[1]) * chart.scaleAt(p[0], p[1]));
    }
    return Math.abs(best - hw) < 0.3;
  };
  const on = poly.map(near);
  return poly.map((_, i) => (on[i] && on[(i + 1) % poly.length] ? road : -1));
}

/** A skeleton point in a chart, snapped to a centimetre. */
export function at(chart: CityChart, p: SkelPoint): P {
  const c = chart.toChart(p.dir);
  return snapP(c[0], c[1]);
}

/** Drop repeated points and make the polygon counter-clockwise (positive area), keeping each edge's road. */
function fixEdges(poly: P[], roads: number[]): void {
  for (let i = poly.length - 1; i >= 0 && poly.length > 3; i--) {
    const j = (i + 1) % poly.length;
    if (poly[i][0] === poly[j][0] && poly[i][1] === poly[j][1]) {
      poly.splice(j, 1);
      roads.splice(i, 1);
    }
  }
  if (area(poly) >= 0) return;
  const n = poly.length;
  const p2 = poly.slice().reverse();
  const r2 = p2.map((_, j) => roads[(((n - 2 - j) % n) + n) % n]);
  poly.splice(0, n, ...p2);
  roads.splice(0, n, ...r2);
}

export { ROAD_CLASSES };
