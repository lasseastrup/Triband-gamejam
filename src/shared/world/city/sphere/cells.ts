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
import { TAU, frameAt, groundDist, polarOf } from './frame';
import { LANES, SKELETON } from './params';
import type { SkelCell, SkelPoint, Skeleton } from './skeleton';
import type { CityChartData, CityFrame } from './types';

/** A grid street made in a cell: its chart ends, class, and the junction keys of its ends and of the tees on it. */
export interface StreetDraft {
  id: number;
  cell: number;
  cls: RoadClass;
  a: P;
  b: P;
  /** Its whole centre line, a to b (a grown street bends). */
  line: P[];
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

/** The chart for a cell: centred on it, true at 0.71 of its reach from that centre (the error at its middle and at its reach then balance). */
export function cellChartAt(centre: Vec3, level: number, extent: number): CityChartData {
  const f = frameAt(centre);
  const q = ((0.71 * extent) / (2 * level)) ** 2;
  const d = chartData(f.centre, level, snapUnit(1 / (1 + q)));
  return { centre: f.centre, east: f.east, south: f.south, radius: snap(d.radius), k: d.k };
}

/**
 * The chart for a cell fitted to what it holds: centred on the smallest cap around those points (found as the
 * smallest circle round them in a first chart, since a stereographic chart maps caps to circles), its scale balanced
 * between that centre and the farthest of them. No chart of a cap is truer: the error is about θ²/8 for a cap of
 * θ radians, where the centroid-centred chart above gave up to a third more on long edge cells. Plain arithmetic.
 */
export function fittedChart(held: Vec3[], level: number): CityChartData {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const d of held) {
    sx += d[0];
    sy += d[1];
    sz += d[2];
  }
  const l0 = Math.sqrt(sx * sx + sy * sy + sz * sz) || 1;
  const first = cityChart(chartData([sx / l0, sy / l0, sz / l0], 1, 1));
  const [cx, cz, r] = smallestCircle(held.map((d) => first.toChart(d)));
  // The cap's centre: halfway between the circle's nearest and farthest points from the first chart's centre.
  const cl = Math.sqrt(cx * cx + cz * cz);
  const ux = cl > 1e-12 ? cx / cl : 1;
  const uz = cl > 1e-12 ? cz / cl : 0;
  const a = first.toDir(cx - r * ux, cz - r * uz);
  const b = first.toDir(cx + r * ux, cz + r * uz);
  const ml = Math.sqrt((a[0] + b[0]) ** 2 + (a[1] + b[1]) ** 2 + (a[2] + b[2]) ** 2) || 1;
  const f = frameAt([snapUnit((a[0] + b[0]) / ml), snapUnit((a[1] + b[1]) / ml), snapUnit((a[2] + b[2]) / ml)]);
  // Scale (1 + cos θ) / 2k: 1 + e at the centre (cos θ = 1), 1 − e at the farthest point, so k = (3 + cos θmax) / 4.
  let cmin = 1;
  for (const d of held) {
    const dl = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]) || 1;
    cmin = Math.min(cmin, (d[0] * f.centre[0] + d[1] * f.centre[1] + d[2] * f.centre[2]) / dl);
  }
  const d = chartData(f.centre, level, snapUnit((3 + cmin) / 4));
  return { centre: f.centre, east: f.east, south: f.south, radius: snap(d.radius), k: d.k };
}

/** The smallest circle round flat points (x, z, radius): Welzl's incremental form, in the order given. */
function smallestCircle(pts: [number, number][]): [number, number, number] {
  const out = (c: [number, number, number], p: [number, number]): boolean => {
    const dx = p[0] - c[0];
    const dz = p[1] - c[1];
    return dx * dx + dz * dz > c[2] * c[2] * (1 + 1e-12) + 1e-18;
  };
  const two = (p: [number, number], q: [number, number]): [number, number, number] => {
    const x = (p[0] + q[0]) / 2;
    const z = (p[1] + q[1]) / 2;
    return [x, z, Math.sqrt((p[0] - x) ** 2 + (p[1] - z) ** 2)];
  };
  const three = (p: [number, number], q: [number, number], s: [number, number]): [number, number, number] => {
    const bx = q[0] - p[0];
    const bz = q[1] - p[1];
    const qx = s[0] - p[0];
    const qz = s[1] - p[1];
    const dd = 2 * (bx * qz - bz * qx);
    if (Math.abs(dd) < 1e-18) {
      // In a line: the widest pair.
      const c1 = two(p, q);
      const c2 = two(p, s);
      const c3 = two(q, s);
      return c1[2] >= c2[2] && c1[2] >= c3[2] ? c1 : c2[2] >= c3[2] ? c2 : c3;
    }
    const b2 = bx * bx + bz * bz;
    const q2 = qx * qx + qz * qz;
    const x = (qz * b2 - bz * q2) / dd;
    const z = (bx * q2 - qx * b2) / dd;
    return [p[0] + x, p[1] + z, Math.sqrt(x * x + z * z)];
  };
  let c: [number, number, number] = [pts[0][0], pts[0][1], 0];
  for (let i = 1; i < pts.length; i++) {
    if (!out(c, pts[i])) continue;
    c = [pts[i][0], pts[i][1], 0];
    for (let j = 0; j < i; j++) {
      if (!out(c, pts[j])) continue;
      c = two(pts[i], pts[j]);
      for (let k = 0; k < j; k++) if (out(c, pts[k])) c = three(pts[i], pts[j], pts[k]);
    }
  }
  return c;
}

/** Plan one cell of a band (not the middle). `kind` decides its grid and lots; an open cell is not cut. */
export function planCell(ctx: CellContext, id: number, cell: SkelCell, kind: DistrictKind, open: boolean): CellResult {
  const { level, sk } = ctx;
  // Centred on what it holds: its polygon, and on the Edge Road the strip out to the outline.
  const held: Vec3[] = [];
  for (const s of cell.sides) for (const p of s.pts) held.push(p.dir);
  if (cell.edgeSpan) {
    const [e0, e1] = cell.edgeSpan;
    for (let i = 0; i <= 4; i++) held.push(sk.place(ctx.reach, snapUnit((e0 + ((e1 - e0) * i) / 4) % TAU)));
  }
  let centre = cell.centre;
  if (cell.edgeSpan) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const d of held) {
      sx += d[0];
      sy += d[1];
      sz += d[2];
    }
    const l = Math.hypot(sx, sy, sz) || 1;
    centre = [snapUnit(sx / l), snapUnit(sy / l), snapUnit(sz / l)];
  }
  const [rm, tm] = polarOf(ctx.frame, level, centre);
  // The chart fitted to what can bear blocks: the polygon pulled in by each side's half width (its blocks stand at
  // the back of its pavements; a boulevard's median stands on its middle, so not that one), and on the Edge Road the
  // outline beyond it (sampled finely: it bows out). Pulled straight at the centre, a corner moves no further in than
  // its blocks do.
  const fit: Vec3[] = [];
  for (const s of cell.sides) {
    const cls = ctx.cls[s.road];
    const hw = cls === 'boulevard' ? 0 : (0.9 * halfWidth(ROAD_CLASSES[cls])) / level;
    for (const p of s.pts) {
      const d = p.dir;
      const vx = centre[0] - d[0];
      const vy = centre[1] - d[1];
      const vz = centre[2] - d[2];
      const vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const t = vl > hw ? hw / vl : 0;
      fit.push([d[0] + vx * t, d[1] + vy * t, d[2] + vz * t]);
    }
  }
  if (cell.edgeSpan) for (let i = 1; i <= 5; i++) fit.push(held[held.length - i]);
  if (cell.edgeSpan) {
    const [e0, e1] = cell.edgeSpan;
    for (let i = 1; i < 16; i += 2) fit.push(sk.place(ctx.reach, snapUnit((e0 + ((e1 - e0) * i) / 16) % TAU)));
  }
  const data = fittedChart(fit, level);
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
  const out = at(chart, { rho: 0, theta: 0, dir: sk.place(snap(rm + 10), snapUnit(tm)) });
  const inn = at(chart, { rho: 0, theta: 0, dir: sk.place(snap(Math.max(0, rm - 10)), snapUnit(tm)) });
  const rng = new Rng(mixSeed(ctx.seed, 0xce11 + id * 7919));
  const angle = Math.atan2(out[1] - inn[1], out[0] - inn[0]) + (rng.next() * 2 - 1) * GRID.turn * DEG;
  const draft: CellDraft = { index: id, poly, roads, kind, shore: 0, ax: snapUnit(Math.cos(angle)), az: snapUnit(Math.sin(angle)), gridCls: 'lane', spacing: SKELETON.laneSpacing };
  // Grown lanes: closer in the old town, each turned its own way and bent once.
  const s = sk.strength;
  if (s > 0) {
    const g = Math.min(1, s / 0.66);
    draft.spacing = snap(SKELETON.laneSpacing + (LANES.spacing[kind] - SKELETON.laneSpacing) * g);
    draft.wander = snapUnit(LANES.wander * DEG * s);
    draft.kink = snap(LANES.kink * s * (kind === 'oldtown' ? 1.5 : 1));
    draft.minAngle = LANES.minAngle;
  }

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
    ctx.streets.push({ id: g, cell: id, cls: local[l].cls, a: local[l].line[0], b: local[l].line[local[l].line.length - 1], line: local[l].line });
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
  if (cell.edge) blocks.push(...rim(ctx, chart, cell, id, kind));
  blocks.push(...routeMedians(ctx, chart, cell, id));
  return { chart, data, kind, blocks, keys };
}

/** The middle: the central plaza inside the Ring, and the Ring's medians. */
export function planMiddle(ctx: CellContext): CellResult {
  const { level, sk } = ctx;
  const cell = sk.cells[0];
  // Centred on the middle as it lies (off the city's centre when the town is organic).
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (const side of cell.sides) {
    for (const p of side.pts) {
      sx += p.dir[0];
      sy += p.dir[1];
      sz += p.dir[2];
      count++;
    }
  }
  const sl = Math.hypot(sx, sy, sz) || 1;
  const mid: Vec3 = [snapUnit(sx / sl), snapUnit(sy / sl), snapUnit(sz / sl)];
  let reachMid = 0;
  for (const side of cell.sides) for (const p of side.pts) reachMid = Math.max(reachMid, groundDist(mid, p.dir, level));
  const data = cellChartAt(mid, level, snap(reachMid + 10));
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
  for (const side of cell.sides) {
    const m = medianOf(ctx, chart, side.road, side.pts, 0);
    if (m) blocks.push(m);
  }
  return { chart, data, kind: 'downtown', blocks, keys: new Map() };
}

/**
 * Medians down this cell's sides that are boulevards out from the Ring (each belongs to the cell of lower id beside
 * it), one per stretch between two junctions.
 */
function routeMedians(ctx: CellContext, chart: CityChart, cell: SkelCell, id: number): BlockDraft[] {
  const out: BlockDraft[] = [];
  for (const side of cell.sides) {
    const road = ctx.sk.roads[side.road];
    if (road.cls !== 'boulevard' || road.role === 'ring' || (side.other >= 0 && side.other < id)) continue;
    const m = medianOf(ctx, chart, side.road, side.pts, id);
    if (m) out.push(m);
  }
  return out;
}

/** The half width a median stops short of at a junction: the widest other road's carriageway there, and a gap. */
function clearAt(ctx: CellContext, key: string, road: number): number {
  let w = 0;
  for (const r of ctx.sk.meets.get(key) ?? []) {
    // The Ring's next stretch carries the median on: no gap for it.
    if (r === road || (ctx.sk.roads[r].role === 'ring' && ctx.sk.roads[road].role === 'ring')) continue;
    const c = ROAD_CLASSES[ctx.cls[r]];
    w = Math.max(w, c.carriageway / 2 + c.median / 2);
  }
  return w + BLOCKS.medianGap;
}

/** A boulevard's median along a stretch of its line (junction to junction), short of the roads crossing at either end. */
function medianOf(ctx: CellContext, chart: CityChart, road: number, pts: SkelPoint[], cell: number): BlockDraft | null {
  const { level, sk } = ctx;
  const keyAt = (p: SkelPoint) => sk.roads[road].junctions.find((j) => sk.roads[road].pts[j.at].dir === p.dir)?.key ?? '';
  const ca = clearAt(ctx, keyAt(pts[0]), road);
  const cz = clearAt(ctx, keyAt(pts[pts.length - 1]), road);
  // Distances along the stretch.
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + groundDist(pts[i - 1].dir, pts[i].dir, level));
  const total = along[along.length - 1];
  if (total - ca - cz < 3) return null;
  const pointAt = (d: number): P => {
    let i = 1;
    while (i < along.length - 1 && along[i] < d) i++;
    const t = (d - along[i - 1]) / Math.max(1e-9, along[i] - along[i - 1]);
    const a = chart.toChart(pts[i - 1].dir);
    const b = chart.toChart(pts[i].dir);
    return snapP(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
  };
  const m = Math.max(1, Math.ceil((total - ca - cz) / (SKELETON.step * SKELETON.stride)));
  const line: P[] = [];
  for (let i = 0; i <= m; i++) line.push(pointAt(ca + ((total - ca - cz) * i) / m));
  return medianBlock(chart, offsetStrip(chart, line, ROAD_CLASSES.boulevard.median / 2), road, cell, 'downtown');
}

function medianBlock(chart: CityChart, poly: P[], road: number, cell: number, kind: DistrictKind): BlockDraft {
  if (area(poly) < 0) poly.reverse();
  return { poly, roads: poly.map(() => road), pavements: poly.map(() => 0), use: 'median', kind, cell, square: false, pocket: false, area: trueArea(chart, poly), ring: true };
}

/** Points between two distances by bearing, as a closed strip from t0 to t1 (inner edge out, outer edge back). */
function band(ctx: CellContext, chart: CityChart, inner: (t: number) => number, outer: (t: number) => number, t0: number, t1: number): P[] {
  const { level } = ctx;
  const rm = (inner(t0) + outer(t0)) / 2;
  const m = Math.max(1, Math.ceil(((t1 - t0) * level * Math.sin(rm / level)) / (SKELETON.step * SKELETON.stride)));
  const a: P[] = [];
  const b: P[] = [];
  for (let i = 0; i <= m; i++) {
    const t = snapUnit((t0 + ((t1 - t0) * i) / m) % TAU);
    a.push(at(chart, { rho: 0, theta: 0, dir: ctx.sk.place(snap(inner(t)), t) }));
    b.push(at(chart, { rho: 0, theta: 0, dir: ctx.sk.place(snap(outer(t)), t) }));
  }
  return [...a, ...b.reverse()];
}

/**
 * The strips outside the Edge Road along this cell, out to the outline: a quay where the shore eases past half, a
 * verge elsewhere, cut where it changes.
 */
function rim(ctx: CellContext, chart: CityChart, cell: SkelCell, id: number, kind: DistrictKind): BlockDraft[] {
  const { sk, reach } = ctx;
  const side = cell.sides.find((x) => x.other < 0);
  if (!side || !cell.edgeSpan) return [];
  const road = side.road;
  const avenue = ROAD_CLASSES.avenue;
  const hw = halfWidth(avenue);
  const [t0, t1] = cell.edgeSpan;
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

/** A closed strip `half` true metres either side of a chart line: out along its right, back along its left. */
function offsetStrip(chart: CityChart, line: P[], half: number): P[] {
  const left: P[] = [];
  const right: P[] = [];
  for (let i = 0; i < line.length; i++) {
    const a = line[Math.max(0, i - 1)];
    const b = line[Math.min(line.length - 1, i + 1)];
    const tx = b[0] - a[0];
    const tz = b[1] - a[1];
    const l = Math.hypot(tx, tz) || 1;
    const k = half / chart.scaleAt(line[i][0], line[i][1]) / l;
    left.push(snapP(line[i][0] - tz * k, line[i][1] + tx * k));
    right.push(snapP(line[i][0] + tz * k, line[i][1] - tx * k));
  }
  return [...right, ...left.reverse()];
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
