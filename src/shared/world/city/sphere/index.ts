/**
 * The planet's city (round three): three quarters of the planet, planned on the sphere. See types.ts for the contract.
 *
 * Stages: the site (where the centre goes, so the wild quarter is right), the skeleton (Ring, ring roads, radials, the
 * Edge Road, the main street), the cells (each cut into blocks in its own chart, in order, each handing the street
 * ends it makes on a shared road to the cells after it), then uses, lots, the network, gates and the numbers.
 */
import { mixSeed } from '../../../../core/rng';
import type { Vec3 } from '../../../math';
import type { Lot } from '../../lots';
import { squareOff, type BlockDraft } from '../blocks';
import { cityChart } from '../chart';
import { centroid, flat, snap, snapUnit, type P } from '../geom';
import { landmarkLot, squaredFacing } from '../landmark';
import { lotBlock, type LotContext } from '../lotting';
import { frontCover } from '../measure';
import { Namer } from '../names';
import { BLOCKS, ROAD_CLASSES } from '../params';
import type { CityChart, CitySite, DistrictKind, RoadClass } from '../types';
import { at, planCell, planMiddle, type CellContext, type CellResult } from './cells';
import { TAU, frameAt, groundDist, headingTo, polarDir } from './frame';
import { OPEN_CELLS, SITE } from './params';
import { pickSite } from './site';
import { planSkeleton, type Skeleton } from './skeleton';
import type { CityBlock, CityCell, CityDistrict, CityFrame, CityGate, CityJunction, CityPlan, CityRoad, CityStats, JunctionArm } from './types';

export * from './types';
export { CityIndex, REACH, newHit, type CityHit } from './query';

const OPEN = new Set(['plaza', 'park', 'quay']);

/** Milliseconds per stage, when asked for. */
export type CityTiming = Record<'site' | 'skeleton' | 'cells' | 'lots' | 'network' | 'fingerprint' | 'total', number>;

/** The city on this planet. Every planet gets one: a poor site gets the best there is and causeway gates. */
export function planCity(site: CitySite, seed: number, timing?: Partial<CityTiming>): CityPlan {
  const clock = timing ? () => performance.now() : () => 0;
  const t0 = clock();
  const pick = pickSite(site);
  const t1 = clock();
  const sk = planSkeleton(pick, seed);
  const t2 = clock();
  const { frame, level, reach } = pick;

  // Who borders whom: cells that share a skeleton road.
  const byRoad = new Map<number, number[]>();
  sk.cells.forEach((c, i) => {
    for (const s of c.sides) {
      const l = byRoad.get(s.road) ?? [];
      if (!l.includes(i)) l.push(i);
      byRoad.set(s.road, l);
    }
  });
  const neighbours: number[][] = sk.cells.map(() => []);
  for (const l of byRoad.values()) for (const a of l) for (const b of l) if (a !== b && !neighbours[a].includes(b)) neighbours[a].push(b);
  for (const n of neighbours) n.sort((a, b) => a - b);

  const kinds = sk.cells.map((c, i) => kindOf(sk, i, c.band));
  const open = pickOpen(sk, neighbours, seed);
  const park = open.length ? open[0] : -1;
  if (park >= 0) kinds[park] = 'park';

  // The cells, in order: the middle, then band by band round the town.
  const ctx: CellContext = {
    frame,
    level,
    reach,
    seed,
    sk,
    cls: sk.roads.map((r) => r.cls),
    tees: new Map(),
    streets: [],
    dirs: new Map(),
  };
  const results: CellResult[] = [planMiddle(ctx)];
  for (let i = 1; i < sk.cells.length; i++) results.push(planCell(ctx, i, sk.cells[i], kinds[i], open.includes(i)));
  results.forEach((r, i) => assignSquare(sk, r, i, seed, frame, level));
  const t3 = clock();

  // Districts: one per cell (the middle is downtown's heart), coloured unlike their neighbours.
  const namer = new Namer(seed);
  const districts: CityDistrict[] = [];
  let h = mixSeed(seed, 0xc0105);
  for (let i = 0; i < sk.cells.length; i++) {
    const kind = i === 0 ? 'downtown' : kinds[i];
    const taken = new Set(neighbours[i].filter((n) => n < i).map((n) => districts[n].colour));
    h = mixSeed(h, i);
    let colour = h % 6;
    for (let k = 0; k < 6 && taken.has(colour); k++) colour = (colour + 1) % 6;
    districts.push({ id: i, name: namer.district(kind), kind, colour });
  }

  // Blocks, in cell order.
  const drafts: BlockDraft[] = [];
  const cellBlocks: number[][] = [];
  for (const r of results) {
    cellBlocks.push(r.blocks.map((_, k) => drafts.length + k));
    drafts.push(...r.blocks);
  }

  // Lots, each cell's blocks in its own chart.
  const harbourRoads = new Set<number>();
  for (const b of drafts) if (b.use === 'quay') for (const r of b.roads) if (r >= 0) harbourRoads.add(r);
  const ringRoads = new Set(sk.roads.filter((r) => r.role === 'ring').map((r) => r.id));
  const lots: Lot[] = [];
  const lotBlocks: number[] = [];
  for (let c = 0; c < results.length; c++) {
    const band = sk.cells[c].band;
    const lctx: LotContext = {
      chart: results[c].chart,
      level,
      seed,
      classes: ctx.cls,
      districtOf: () => c,
      ringR: 0,
      mean: 1,
      harbourRoads,
      ringRoads,
      fallOf: () => snap(Math.min(1, Math.max(0, (band - 1) / Math.max(1, sk.bands - 1)))),
    };
    for (const i of cellBlocks[c]) {
      const b = drafts[i];
      if (b.use !== 'built') continue;
      const row = lotBlock(lctx, b, i, lots.length);
      if (row.length === 0) {
        b.use = 'plaza';
        b.pocket = true;
      }
      for (const l of row) {
        lots.push(l);
        lotBlocks.push(i);
      }
    }
  }
  const t4 = clock();

  // The network: skeleton roads, then the grid streets; junctions by key.
  const { roads, junctions } = network(ctx, sk, results, namer, level);

  // Gates: the main street's two radials' ends first, then every other primary radial whose way out is dry.
  const gates = pickGates(sk, pick, roads, junctions, level);
  const mainStreet = sk.main.filter((r) => r >= 0);

  // The landmark on the central plaza, facing down the main street.
  const middle = results[0];
  const plazaIndex = cellBlocks[0].find((i) => drafts[i].use === 'plaza') ?? -1;
  const landmarks: number[] = [];
  if (plazaIndex >= 0) {
    const theta = sk.roads[sk.main[0]].theta;
    const l = landmarkLot(middle.chart, level, seed, drafts[plazaIndex], squaredFacing(drafts[plazaIndex].poly, theta), lots.length, 0);
    landmarks.push(l.id);
    lots.push(l);
    lotBlocks.push(plazaIndex);
  }

  const blocks: CityBlock[] = drafts.map((b, id) => ({
    id,
    district: b.cell,
    use: b.use,
    cell: b.cell,
    square: b.square,
    pocket: b.pocket,
    outline: flat(b.poly),
    roads: b.roads,
    pavements: b.pavements,
    level,
    area: b.area,
  }));

  const cells: CityCell[] = sk.cells.map((c, i) => ({
    id: i,
    band: c.band,
    district: i,
    kind: i === 0 ? 'downtown' : kinds[i],
    chart: results[i].data,
    cap: capOf(results[i], sk, i, level),
    blocks: cellBlocks[i],
    neighbours: neighbours[i],
    bearing0: c.theta0,
    bearing1: c.theta1,
    inner: c.inner,
    outer: c.outer,
  }));

  const stats = statsOf(pick, sk, results, drafts, cellBlocks, roads, lots, lotBlocks, level);
  const t5 = clock();
  const plan: Omit<CityPlan, 'fingerprint'> = {
    seed,
    frame,
    share: snap((1 - Math.cos(reach / level)) / 2),
    level,
    outline: { reach: pick.shore.map(() => reach), shore: pick.shore.slice() },
    classes: ROAD_CLASSES,
    cells,
    roads,
    junctions,
    blocks,
    lots,
    lotBlocks,
    landmarks,
    districts,
    gates,
    mainStreet,
    stats,
  };
  const out = { ...plan, fingerprint: fingerprint(plan) };
  if (timing) {
    const t6 = clock();
    timing.site = t1 - t0;
    timing.skeleton = t2 - t1;
    timing.cells = t3 - t2;
    timing.lots = t4 - t3;
    timing.network = t5 - t4;
    timing.fingerprint = t6 - t5;
    timing.total = t6 - t0;
  }
  return out;
}

/** The chart a cell's blocks are drawn in. */
export function cellChart(plan: Pick<CityPlan, 'cells'>, cell: number): CityChart {
  return cityChart(plan.cells[cell].chart);
}

/**
 * What a cell is by where it is: the business districts at the centre, then the old town and homes, the harbour on
 * the shore.
 */
function kindOf(sk: Skeleton, i: number, band: number): DistrictKind {
  if (i === 0 || band === 1) return 'downtown';
  if (band === 2) return 'midtown';
  const c = sk.cells[i];
  if (band === sk.bands) {
    const t1 = c.theta1 > c.theta0 ? c.theta1 : c.theta1 + TAU;
    if (sk.ease(((c.theta0 + t1) / 2) % TAU) >= 0.5) return 'harbour';
  }
  return band === 3 && sk.bands >= 4 ? 'oldtown' : 'residential';
}

/**
 * About one cell in OPEN_CELLS open as a whole, never two side by side, at least one in every band. The first is the
 * park (in the second band when there is one, so it is near the middle without taking the downtown).
 */
function pickOpen(sk: Skeleton, neighbours: number[][], seed: number): number[] {
  const want = Math.max(sk.bands, Math.round((sk.cells.length - 1) / OPEN_CELLS));
  const chosen: number[] = [];
  const blocked = new Set<number>([0]);
  const take = (i: number) => {
    chosen.push(i);
    blocked.add(i);
    for (const n of neighbours[i]) blocked.add(n);
  };
  const order = (band: number) => {
    const ids = sk.cells.map((c, i) => ({ c, i })).filter((e) => e.c.band === band).map((e) => e.i);
    // A seeded turn of the band, so the choice is not always at bearing 0.
    const k = ids.length ? mixSeed(seed, 0x0be7 + band) % ids.length : 0;
    return [...ids.slice(k), ...ids.slice(0, k)];
  };
  const bands = [2, 1, ...Array.from({ length: Math.max(0, sk.bands - 2) }, (_, b) => b + 3)].filter((b) => b <= sk.bands);
  for (const b of bands) {
    const free = order(b).find((i) => !blocked.has(i));
    if (free !== undefined) take(free);
  }
  // Then more, spread round the outer bands, while any are free.
  for (let b = sk.bands; chosen.length < want && b >= 1; b--) {
    const ids = order(b);
    for (let s = 0; s < ids.length && chosen.length < want; s += 2) {
      const i = ids[s];
      if (!blocked.has(i)) take(i);
    }
  }
  return chosen;
}

/**
 * A square in every built cell: about a third of a block, on the cell's inner ring road in every other cell and on
 * its outer one in the rest; a block too small for that is the square whole.
 */
function assignSquare(sk: Skeleton, r: CellResult, i: number, seed: number, frame: CityFrame, level: number): void {
  if (i === 0) return;
  const built = r.blocks.map((b, k) => ({ b, k })).filter((e) => e.b.use === 'built');
  if (!built.length) return;
  const c = sk.cells[i];
  const inner = ((mixSeed(seed, 0x5a) + i) & 1) === 0;
  const t1 = c.theta1 > c.theta0 ? c.theta1 : c.theta1 + TAU;
  const tm = snapUnit(((c.theta0 + t1) / 2) % TAU);
  const toward = at(r.chart, { rho: 0, theta: 0, dir: polarDir(frame, level, inner ? c.inner - 20 : c.outer + 20, tm) });
  const ranked = built
    .map((e) => {
      const [cx, cz] = centroid(e.b.poly);
      return { ...e, d: snap(Math.hypot(cx - toward[0], cz - toward[1])) };
    })
    .sort((x, y) => x.d - y.d || x.k - y.k);
  const pick = ranked[0];
  const share = Math.min(BLOCKS.squareShare, (pick.b.area - BLOCKS.restMin) / pick.b.area);
  const parts = share * pick.b.area >= BLOCKS.squareMin ? squareOff(r.chart, pick.b, snap(share * 1000) / 1000, toward) : null;
  if (parts) {
    const [sq, rest] = parts;
    sq.use = 'plaza';
    sq.square = true;
    r.blocks.splice(pick.k, 1, sq, rest);
  } else {
    pick.b.use = 'plaza';
    pick.b.square = true;
  }
}

/** A cap round a cell: its chart's centre, out to its farthest block corner and road point (and 2 m more). */
function capOf(r: CellResult, sk: Skeleton, i: number, level: number): { dir: Vec3; cos: number } {
  const C = r.data.centre;
  let worst = 0;
  const probe: Vec3 = [0, 0, 0];
  for (const b of r.blocks) {
    for (const p of b.poly) worst = Math.max(worst, groundDist(C, r.chart.toDir(p[0], p[1], probe), level));
  }
  for (const s of sk.cells[i].sides) for (const p of s.pts) worst = Math.max(worst, groundDist(C, p.dir, level));
  return { dir: [C[0], C[1], C[2]], cos: snapUnit(Math.cos(Math.min(Math.PI, (worst + 2) / level))) };
}

interface Along {
  key: string;
  u: number;
}

/** Roads with names, lines and junctions in order; junctions with their arms counter-clockwise from above. */
function network(
  ctx: CellContext,
  sk: Skeleton,
  results: CellResult[],
  namer: Namer,
  level: number,
): { roads: CityRoad[]; junctions: CityJunction[]; junctionOf: Map<string, number> } {
  const junctionOf = new Map<string, number>();
  const junctions: CityJunction[] = [];
  const dirOf = (key: string): Vec3 => sk.junctions.get(key) ?? ctx.dirs.get(key)!;
  const idOf = (key: string): number => {
    let id = junctionOf.get(key);
    if (id === undefined) {
      id = junctions.length;
      junctionOf.set(key, id);
      const d = dirOf(key);
      junctions.push({ id, dir: [d[0], d[1], d[2]], arms: [] });
    }
    return id;
  };
  const roads: CityRoad[] = [];
  const counters: Record<string, number> = { ring: 0, radial: 0, edge: 0 };
  const lineOf = (pts: Vec3[], alongs: Along[], id: number, base: Omit<CityRoad, 'line' | 'length' | 'junctions'>) => {
    alongs.sort((a, b) => a.u - b.u || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const js: number[] = [];
    for (const a of alongs) {
      const j = idOf(a.key);
      if (js.includes(j)) continue;
      js.push(j);
      const jd = junctions[j].dir;
      // Arms: toward the next line point ahead and the one behind (each at most 2 m off).
      const ahead = Math.floor(a.u + 1e-6) + 1;
      const behind = Math.ceil(a.u - 1e-6) - 1;
      if (ahead < pts.length) junctions[j].arms.push({ road: id, heading: headingTo(jd, pts[ahead]) });
      if (behind >= 0) junctions[j].arms.push({ road: id, heading: headingTo(jd, pts[behind]) });
    }
    let length = 0;
    for (let i = 0; i + 1 < pts.length; i++) length += groundDist(pts[i], pts[i + 1], level);
    roads.push({ ...base, line: pts.flatMap((p) => [p[0], p[1], p[2]]), length: snap(length), junctions: js });
  };

  for (const r of sk.roads) {
    const pts = r.pts.map((p) => p.dir);
    const alongs: Along[] = r.junctions.map((j) => ({ key: j.key, u: j.at }));
    for (const t of ctx.tees.get(r.id) ?? []) alongs.push({ key: t.key, u: project(pts, t.dir) });
    const role = r.role === 'band' ? 'edge' : r.role;
    lineOf(pts, alongs, r.id, {
      id: r.id,
      name: namer.road(role === 'grid' ? 'grid' : role, counters[role]++, false),
      role: r.role,
      cls: r.cls,
      cell: -1,
      district: -1,
    });
  }
  for (const s of ctx.streets) {
    const res = results[s.cell];
    const chart = res.chart;
    const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) * chart.scaleAt((s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2);
    // A little under 2 m: the scale at the middle is not the scale at the ends.
    const n = Math.max(1, Math.ceil(len / 1.9));
    const pts: Vec3[] = [];
    for (let i = 0; i <= n; i++) {
      const d = chart.toDir(s.a[0] + ((s.b[0] - s.a[0]) * i) / n, s.a[1] + ((s.b[1] - s.a[1]) * i) / n);
      pts.push([snapUnit(d[0]), snapUnit(d[1]), snapUnit(d[2])]);
    }
    const endKey = (p: P) => res.keys.get(`${p[0]},${p[1]}`) ?? `c${s.cell}:${p[0]},${p[1]}`;
    const ka = endKey(s.a);
    const kb = endKey(s.b);
    if (!ctx.dirs.has(ka) && !sk.junctions.has(ka)) ctx.dirs.set(ka, pts[0]);
    if (!ctx.dirs.has(kb) && !sk.junctions.has(kb)) ctx.dirs.set(kb, pts[n]);
    const alongs: Along[] = [
      { key: ka, u: 0 },
      { key: kb, u: n },
    ];
    for (const t of ctx.tees.get(s.id) ?? []) if (t.key !== ka && t.key !== kb) alongs.push({ key: t.key, u: project(pts, t.dir) });
    lineOf(pts, alongs, s.id, {
      id: s.id,
      name: namer.road('grid', 0, s.cls === 'lane'),
      role: 'grid',
      cls: s.cls,
      cell: s.cell,
      district: s.cell,
    });
  }
  for (const j of junctions) {
    const f = frameAt(j.dir);
    const angle = (a: JunctionArm) => Math.atan2(-dot(a.heading, f.south), dot(a.heading, f.east));
    j.arms.sort((a, b) => angle(a) - angle(b) || a.road - b.road);
  }
  return { roads, junctions, junctionOf };
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Where along a line of directions a direction lies: the index of the segment it is nearest plus how far along it. */
function project(pts: Vec3[], d: Vec3): number {
  let best = Infinity;
  let bestU = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const ez = b[2] - a[2];
    const l2 = ex * ex + ey * ey + ez * ez;
    let t = l2 > 0 ? ((d[0] - a[0]) * ex + (d[1] - a[1]) * ey + (d[2] - a[2]) * ez) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = a[0] + ex * t - d[0];
    const dy = a[1] + ey * t - d[1];
    const dz = a[2] + ez * t - d[2];
    const q = dx * dx + dy * dy + dz * dz;
    if (q < best - 1e-18) {
      best = q;
      bestU = i + t;
    }
  }
  return Math.round(bestU * 1e6) / 1e6;
}

/**
 * The gates: the main street's two radials where they meet the Edge Road, and any other primary radial whose way out
 * is dry. A gate whose way out is not dry, or not joined through the wild quarter to the first main gate, needs a
 * causeway.
 */
function pickGates(
  sk: Skeleton,
  pick: { frame: CityFrame; dry: boolean[]; comp: number[] },
  roads: CityRoad[],
  junctions: CityJunction[],
  level: number,
): CityGate[] {
  const n = SITE.bearings;
  const bearingIndex = (t: number) => ((Math.round((t / TAU) * n) % n) + n) % n;
  const gateOf = (road: number): CityGate => {
    const r = roads[road];
    const j = r.junctions[r.junctions.length - 1];
    const d = junctions[j].dir;
    const s = sk.roads[road];
    const last = s.pts[s.pts.length - 1];
    const out = polarDir(pick.frame, level, last.rho + 5, s.theta);
    return { junction: j, road, dir: [d[0], d[1], d[2]], heading: headingTo(d, out), causeway: false };
  };
  const first = bearingIndex(sk.roads[sk.main[0]].theta);
  const home = pick.dry[first] ? pick.comp[first] : -1;
  const joined = (road: number) => {
    const b = bearingIndex(sk.roads[road].theta);
    return pick.dry[b] && home >= 0 && pick.comp[b] === home;
  };
  const gates: CityGate[] = [];
  for (const road of sk.main) if (road >= 0) gates.push({ ...gateOf(road), causeway: !joined(road) });
  for (const road of sk.primaries) {
    if (sk.main.includes(road)) continue;
    if (pick.dry[bearingIndex(sk.roads[road].theta)]) gates.push({ ...gateOf(road), causeway: !joined(road) });
  }
  return gates;
}

function statsOf(
  pick: { shoreShare: number; wildLand: number; cut: number; fill: number },
  sk: Skeleton,
  results: CellResult[],
  blocks: BlockDraft[],
  cellBlocks: number[][],
  roads: CityRoad[],
  lots: Lot[],
  lotBlocks: number[],
  level: number,
): CityStats {
  const roadMetres: Record<RoadClass, number> = { boulevard: 0, avenue: 0, street: 0, lane: 0 };
  for (const r of roads) roadMetres[r.cls] += r.length;
  for (const c of Object.keys(roadMetres) as RoadClass[]) roadMetres[c] = Math.round(roadMetres[c]);
  let open = 0;
  let all = 0;
  for (const b of blocks) {
    if (b.use === 'median' || b.use === 'verge') continue;
    all += b.area;
    if (OPEN.has(b.use)) open += b.area;
  }
  // Front cover, cell by cell in its own chart; and the worst chart scale over the blocks.
  let total = 0;
  let covered = 0;
  let chartError = 0;
  const byBlock = new Map<number, number[]>();
  lotBlocks.forEach((b, i) => {
    const l = byBlock.get(b) ?? [];
    l.push(i);
    byBlock.set(b, l);
  });
  for (let c = 0; c < results.length; c++) {
    const chart = results[c].chart;
    const ids = cellBlocks[c];
    const mine: Lot[] = [];
    const mineBlocks: number[] = [];
    ids.forEach((bi, k) => {
      for (const li of byBlock.get(bi) ?? []) {
        mine.push(lots[li]);
        mineBlocks.push(k);
      }
      for (const p of blocks[bi].poly) chartError = Math.max(chartError, Math.abs(chart.scaleAt(p[0], p[1]) - 1));
    });
    const fc = frontCover(
      chart,
      ids.map((bi) => ({ poly: blocks[bi].poly, roads: blocks[bi].roads, pavements: blocks[bi].pavements, built: blocks[bi].use === 'built' })),
      mine,
      mineBlocks,
    );
    total += fc.total;
    covered += fc.covered;
  }
  void level;
  return {
    bands: sk.bands,
    cells: sk.cells.length,
    roadMetres,
    openShare: snap(all > 0 ? open / all : 0),
    frontCover: snap(total > 0 ? covered / total : 0),
    shoreShare: pick.shoreShare,
    wildLand: pick.wildLand,
    cut: pick.cut,
    fill: pick.fill,
    chartError: Math.round(chartError * 1e4) / 1e4,
  };
}

/** FNV-1a over every number of the plan: centimetres, and 1e-6 of unit vectors. */
export function fingerprint(plan: Omit<CityPlan, 'fingerprint'>): string {
  let h = 0x811c9dc5;
  const int = (v: number) => {
    const lo = v | 0;
    const hi = Math.floor(v / 4294967296) | 0;
    h = Math.imul(h ^ lo, 0x01000193);
    h = Math.imul(h ^ hi, 0x01000193);
  };
  const cm = (v: number) => int(Math.round(v * 100));
  const unit = (v: readonly number[]) => v.forEach((x) => int(Math.round(x * 1e6)));
  const str = (s: string) => {
    for (let i = 0; i < s.length; i++) int(s.charCodeAt(i));
    int(-1);
  };
  int(plan.seed);
  unit(plan.frame.centre);
  unit(plan.frame.east);
  unit(plan.frame.south);
  cm(plan.share);
  cm(plan.level);
  plan.outline.reach.forEach(cm);
  plan.outline.shore.forEach(int);
  for (const c of plan.cells) {
    int(c.band);
    int(c.district);
    str(c.kind);
    unit(c.chart.centre);
    int(Math.round(c.chart.k * 1e6));
    unit(c.cap.dir);
    int(Math.round(c.cap.cos * 1e6));
    c.blocks.forEach(int);
    c.neighbours.forEach(int);
  }
  for (const r of plan.roads) {
    int(r.id);
    str(r.name);
    str(r.role);
    str(r.cls);
    unit(r.line);
    cm(r.length);
    r.junctions.forEach(int);
    int(r.cell);
    int(r.district);
  }
  for (const j of plan.junctions) {
    unit(j.dir);
    for (const a of j.arms) {
      int(a.road);
      unit(a.heading);
    }
  }
  for (const b of plan.blocks) {
    int(b.district);
    str(b.use);
    int(b.cell);
    int(b.square ? 1 : 0);
    int(b.pocket ? 1 : 0);
    b.outline.forEach(cm);
    b.roads.forEach(int);
    b.pavements.forEach(cm);
    cm(b.level);
    cm(b.area);
  }
  for (const l of plan.lots) {
    int(l.id);
    int(l.district);
    unit(l.dir);
    unit(l.front);
    cm(l.level);
    cm(l.width);
    cm(l.depth);
    int(l.storeys);
    str(l.use);
    l.sides.forEach(str);
    int(l.seed);
    int(l.street ?? -1);
    if (l.place) {
      unit(l.place.dir);
      unit(l.place.front);
      cm(l.place.x);
      cm(l.place.z);
    }
  }
  plan.lotBlocks.forEach(int);
  plan.landmarks.forEach(int);
  for (const d of plan.districts) {
    str(d.name);
    str(d.kind);
    int(d.colour);
  }
  for (const g of plan.gates) {
    int(g.junction);
    int(g.road);
    unit(g.heading);
    int(g.causeway ? 1 : 0);
  }
  plan.mainStreet.forEach(int);
  return (h >>> 0).toString(16).padStart(8, '0');
}
