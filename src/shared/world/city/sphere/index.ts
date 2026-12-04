/**
 * The planet's city (round three): three quarters of the planet, planned on the sphere. See types.ts for the contract.
 *
 * Stages: the site (where the centre goes, so the wild quarter is right), the skeleton (the neighbourhood mesh, the
 * Ring round its middle cell, the streets between cells, the Edge Road, the routes: main street, avenues), the cells (each cut into blocks in its own chart, in order, each handing the street
 * ends it makes on a shared road to the cells after it), then uses, lots, the network, gates and the numbers.
 */
import { mixSeed } from '../../../../core/rng';
import type { Vec3 } from '../../../math';
import type { Lot } from '../../lots';
import type { BlockDraft } from '../blocks';
import { cityChart } from '../chart';
import { area, centroid, flat, pointIn, snap, snapUnit, type P } from '../geom';
import { landmarkLot, squaredFacing, widestPoint } from '../landmark';
import { lotBlock, type LotContext } from '../lotting';
import { frontCover, lotQuad } from '../measure';
import { Namer } from '../names';
import { BLOCKS, ROAD_CLASSES } from '../params';
import type { CityChart, CitySite, DistrictKind, RoadClass } from '../types';
import { planCell, planMiddle, type CellContext, type CellResult } from './cells';
import { TAU, frameAt, groundDist, headingTo, polarOf } from './frame';
import { MAX_LOTS, OPEN_CELLS, ORGANIC, PLANET_LOTS, SITE } from './params';
import { pickSite } from './site';
import { mainLineOf, planSkeleton, type Skeleton } from './skeleton';
import { SQUARE_SHARE, cornerSquare } from './uses';
import type { CityBlock, CityCell, CityDistrict, CityFrame, CityGate, CityJunction, CityPlan, CityRoad, CityStats, JunctionArm } from './types';

export * from './types';
export { CityIndex, REACH, newHit, type CityHit } from './query';
export { ORGANIC } from './params';

const OPEN = new Set(['plaza', 'park', 'quay']);

/** Milliseconds per stage, when asked for. */
export type CityTiming = Record<'site' | 'skeleton' | 'cells' | 'lots' | 'network' | 'fingerprint' | 'total', number>;

/** The city on this planet. Every planet gets one: a poor site gets the best there is and causeway gates. */
export function planCity(site: CitySite, seed: number, timing?: Partial<CityTiming>, organic: number = ORGANIC.strength): CityPlan {
  const clock = timing ? () => performance.now() : () => 0;
  const t0 = clock();
  const pick = pickSite(site);
  const t1 = clock();
  const sk = planSkeleton(pick, seed, organic);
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
  // Side by side: sharing an edge of the mesh. Open cells and districts go by this.
  const touching = sk.touch;

  const kinds = sk.cells.map((c, i) => kindOf(sk, i, c.band));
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
  // Cells too small to build on (less than BLOCKS.restMin of built ground once their lanes are cut) are open by the
  // plan, and counted with the open cells: planned once as built cells on the side to find them.
  const trial: CellContext = { ...ctx, cls: ctx.cls.slice(), tees: new Map(), streets: [], dirs: new Map() };
  const small: number[] = [];
  for (let i = 1; i < sk.cells.length; i++) {
    let built = 0;
    for (const b of planCell(trial, i, sk.cells[i], kinds[i], false).blocks) if (b.use === 'built') built += b.area;
    if (snap(built) < BLOCKS.restMin) small.push(i);
  }
  const open = pickOpen(sk, touching, seed, small);
  const park = open.find((i) => !small.includes(i)) ?? -1;
  if (park >= 0) kinds[park] = 'park';

  // The cells, in order: the middle, then band by band round the town.
  const results: CellResult[] = [planMiddle(ctx)];
  for (let i = 1; i < sk.cells.length; i++) results.push(planCell(ctx, i, sk.cells[i], kinds[i], open.includes(i)));
  results.forEach((r, i) => assignSquare(sk, r, i, seed));
  const t3 = clock();

  // Districts: a few neighbouring cells of one kind each, named and coloured unlike their neighbours.
  const namer = new Namer(seed);
  const { districts, districtOf } = groupDistricts(kinds, touching, namer, seed);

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
  // Lot widths grow on a planet that would have more than MAX_LOTS (only the largest), and it is lotted again.
  const lotAll = (widen: number): { lots: Lot[]; lotBlocks: number[] } => {
    const styles = widen === 1 ? PLANET_LOTS : widened(widen);
    const lots: Lot[] = [];
    const lotBlocks: number[] = [];
    for (let c = 0; c < results.length; c++) {
      const band = sk.cells[c].band;
      const lctx: LotContext = {
        chart: results[c].chart,
        level,
        seed,
        classes: ctx.cls,
        districtOf: () => districtOf[c],
        ringR: 0,
        mean: 1,
        harbourRoads,
        ringRoads,
        fallOf: () => snap(Math.min(1, Math.max(0, (band - 1) / Math.max(1, sk.bands - 1)))),
        // Rows on arcs keep their fronts within half a metre of the pavement: shorter rows, each on its own chord.
        bow: 0.4,
        styles,
      };
      for (const i of cellBlocks[c]) {
        if (drafts[i].use !== 'built') continue;
        for (const l of lotBlock(lctx, drafts[i], i, lots.length)) {
          lots.push(l);
          lotBlocks.push(i);
        }
      }
    }
    return { lots, lotBlocks };
  };
  // How many lots the fronts would take at the planet's widths (about 0.68 of front length over mean width, measured on
  // seeds 1 to 40), so the largest planets start wide enough and are seldom lotted twice.
  let fronts = 0;
  for (const b of drafts) {
    if (b.use !== 'built') continue;
    const st = PLANET_LOTS[b.kind];
    const sc = results[b.cell].chart.scaleAt(b.poly[0][0], b.poly[0][1]);
    for (let k = 0; k < b.poly.length; k++) {
      if (b.roads[k] < 0 || b.pavements[k] <= 0) continue;
      const p = b.poly[k];
      const q = b.poly[(k + 1) % b.poly.length];
      fronts += (Math.hypot(q[0] - p[0], q[1] - p[1]) * sc) / ((st.width[0] + st.width[1]) / 2);
    }
  }
  const predicted = 0.68 * fronts;
  // The rows' share of MAX_LOTS: the landmarks come on top.
  const most = MAX_LOTS - 1 - LANDMARKS.most - 2;
  let widen = predicted > 0.95 * most ? snap(predicted / (0.95 * most)) : 1;
  let lotted = lotAll(widen);
  for (let k = 0; k < 4 && lotted.lots.length > most; k++) {
    widen = snap(widen * ((lotted.lots.length + 12) / most) * (1 + k * 0.05));
    lotted = lotAll(widen);
  }
  const { lots, lotBlocks } = lotted;
  // A block no row fits on (a thin wedge, a scrap) is a pocket plaza.
  const hasLots = new Set(lotBlocks);
  for (let i = 0; i < drafts.length; i++) {
    if (drafts[i].use === 'built' && !hasLots.has(i)) {
      drafts[i].use = 'plaza';
      drafts[i].pocket = true;
    }
  }
  const t4 = clock();

  // The network: skeleton roads, then the grid streets; junctions by key.
  const { roads, junctions } = network(ctx, sk, results, namer, level, districtOf);

  // Gates: the main street's two radials' ends first, then every other primary radial whose way out is dry.
  const gates = pickGates(sk, pick, roads, junctions, level);
  const mainStreet = sk.main.filter((r) => r >= 0);

  // The landmark on the central plaza, facing down the main street.
  const middle = results[0];
  const plazaIndex = cellBlocks[0].find((i) => drafts[i].use === 'plaza') ?? -1;
  const landmarks: number[] = [];
  if (plazaIndex >= 0) {
    const theta = sk.roads[sk.main[0]].theta;
    const l = landmarkLot(middle.chart, level, seed, drafts[plazaIndex], squaredFacing(drafts[plazaIndex].poly, theta), lots.length, districtOf[0]);
    landmarks.push(l.id);
    lots.push(l);
    lotBlocks.push(plazaIndex);
  }
  // More landmarks, 6 to 9 storeys: one on the harbour's quay, the rest on squares of the outer bands, far apart.
  for (const m of outerLandmarks(sk, results, drafts, cellBlocks, level, seed, lots.length, districtOf, lots[landmarks[0]]?.dir ?? frame.centre)) {
    landmarks.push(m.lot.id);
    lots.push(m.lot);
    lotBlocks.push(m.block);
  }

  const blocks: CityBlock[] = drafts.map((b, id) => ({
    id,
    district: districtOf[b.cell],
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
    district: districtOf[i],
    kind: kinds[i],
    chart: results[i].data,
    cap: capOf(results[i], sk, i, level),
    blocks: cellBlocks[i],
    neighbours: neighbours[i],
    ...spanOf(c, frame, level, sk.bands, reach),
  }));

  const stats = statsOf(pick, sk, results, drafts, cellBlocks, roads, lots, lotBlocks, level, reach);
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
    mainLine: mainLineOf(sk),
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
export function kindOf(sk: Skeleton, i: number, band: number): DistrictKind {
  if (i === 0 || band === 1) return 'downtown';
  if (band === 2) return 'midtown';
  const c = sk.cells[i];
  if (c.edge) {
    const t1 = c.theta1 > c.theta0 ? c.theta1 : c.theta1 + TAU;
    if (sk.ease(((c.theta0 + t1) / 2) % TAU) >= 0.5) return 'harbour';
  }
  return band === 3 && sk.bands >= 4 ? 'oldtown' : 'residential';
}

/**
 * About one cell in OPEN_CELLS open as a whole, never two side by side, at least one in every band. The first is the
 * park (in the second band when there is one, so it is near the middle without taking the downtown).
 */
export function pickOpen(sk: Skeleton, neighbours: number[][], seed: number, small: readonly number[] = []): number[] {
  const want = Math.max(sk.bands, Math.round((sk.cells.length - 1) / OPEN_CELLS));
  const chosen: number[] = [];
  const blocked = new Set<number>([0]);
  const take = (i: number) => {
    chosen.push(i);
    blocked.add(i);
    for (const n of neighbours[i]) blocked.add(n);
  };
  // Cells too small to build on are open whatever happens, and count.
  const forced = small.filter((i) => i > 0);
  for (const i of forced) blocked.add(i);
  for (const i of forced) for (const n of neighbours[i]) blocked.add(n);
  const order = (band: number) => {
    const ids = sk.cells.map((c, i) => ({ c, i })).filter((e) => e.c.band === band).map((e) => e.i);
    // A seeded turn of the band, so the choice is not always at bearing 0.
    const k = ids.length ? mixSeed(seed, 0x0be7 + band) % ids.length : 0;
    return [...ids.slice(k), ...ids.slice(0, k)];
  };
  const bands = [2, 1, ...Array.from({ length: Math.max(0, sk.bands - 2) }, (_, b) => b + 3)].filter((b) => b <= sk.bands);
  for (const b of bands) {
    if (forced.some((i) => sk.cells[i].band === b)) continue;
    const free = order(b).find((i) => !blocked.has(i));
    if (free !== undefined) take(free);
  }
  // Then more, a band at a time from the outside in, round and round while any are free.
  for (let added = true; chosen.length + forced.length < want && added; ) {
    added = false;
    for (let b = sk.bands; b >= 1 && chosen.length + forced.length < want; b--) {
      // In each band the free cell farthest round from those already open in it.
      const ids = order(b).filter((i) => !blocked.has(i));
      if (!ids.length) continue;
      const mine = [...forced, ...chosen].filter((i) => sk.cells[i].band === b).map((i) => sk.cells[i].theta0);
      const apart = (i: number) => {
        let d = Math.PI;
        for (const t of mine) {
          const x = Math.abs(sk.cells[i].theta0 - t) % TAU;
          d = Math.min(d, x > Math.PI ? TAU - x : x);
        }
        return snap(d);
      };
      const best = ids.slice().sort((x, y) => apart(y) - apart(x) || ids.indexOf(x) - ids.indexOf(y))[0];
      take(best);
      added = true;
    }
  }
  return [...chosen, ...forced.filter((i) => !chosen.includes(i))];
}

/**
 * A square in every built cell that can spare one: set into a corner of a block on the cell's inner side in every other
 * cell and on its outer one in the rest, SQUARE_SHARE of the built area in a large cell and less in a small one
 * (squareShare). A cell too small to keep a square and still build on is left without one: lots only.
 */
function assignSquare(sk: Skeleton, r: CellResult, i: number, _seed: number): void {
  if (i === 0) return;
  const built = r.blocks.map((b, k) => ({ b, k })).filter((e) => e.b.use === 'built');
  if (!built.length) return;
  let total = 0;
  for (const e of built) total += e.b.area;
  const target = squareShare(total) * total;
  // Every corner where a front on a skeleton road starts or ends, sharpest first: a square set into a sharp corner
  // takes the ground no row can wall (a lot cannot reach into the tip), and leaves the rows round it square ends.
  const cands: { k: number; rd: number; atEnd: boolean; angle: number }[] = [];
  for (const e of built) {
    const poly = e.b.poly;
    const n = poly.length;
    for (const rd of new Set(e.b.roads)) {
      if (rd < 0 || rd >= sk.roads.length) continue;
      const run = longestRun(e.b.roads, rd);
      if (!run) continue;
      cands.push({ k: e.k, rd, atEnd: false, angle: cornerAngle(poly, run[0]) });
      cands.push({ k: e.k, rd, atEnd: true, angle: cornerAngle(poly, (run[1] + 1) % n) });
    }
  }
  cands.sort((x, y) => Math.round(x.angle) - Math.round(y.angle) || x.k - y.k || x.rd - y.rd || Number(x.atEnd) - Number(y.atEnd));
  for (const c of cands) {
    const b = r.blocks[c.k];
    // A sharp corner is ground the cell can spare even when it is small: its tip is a square at least.
    const want = Math.max(target, c.angle < SQUARE_TIP ? 1.5 * BLOCKS.squareMin : 0);
    if (want <= 0) continue;
    const parts = cornerSquare(r.chart, b, c.rd, c.atEnd, Math.min(want, b.area * 0.45));
    if (!parts) continue;
    const [sq, rest] = parts;
    sq.use = 'plaza';
    sq.square = true;
    r.blocks.splice(c.k, 1, sq, rest);
    return;
  }
}

/** The longest run of edges along a road (first edge, last edge), as cornerSquare picks it; null when none. */
function longestRun(roads: readonly number[], road: number): [number, number] | null {
  const n = roads.length;
  let best: [number, number] | null = null;
  let bestLen = 0;
  for (let i = 0; i < n; i++) {
    if (roads[i] !== road || roads[(i + n - 1) % n] === road) continue;
    let j = i;
    while (j + 1 < i + n && roads[(j + 1) % n] === road) j++;
    if (j - i + 1 > bestLen) {
      bestLen = j - i + 1;
      best = [i, j % n];
    }
  }
  return best;
}

/** The interior angle (degrees) of a polygon at vertex v, between points 3 m either side so a wiggle does not decide it. */
function cornerAngle(poly: readonly P[], v: number): number {
  const n = poly.length;
  const walk = (dir: 1 | -1): P => {
    let k = v;
    let left = 3;
    for (let m = 0; m < n; m++) {
      const k2 = (k + dir + n) % n;
      const l = Math.hypot(poly[k2][0] - poly[k][0], poly[k2][1] - poly[k][1]);
      if (l >= left && l > 0) return [poly[k][0] + ((poly[k2][0] - poly[k][0]) * left) / l, poly[k][1] + ((poly[k2][1] - poly[k][1]) * left) / l];
      left -= l;
      k = k2;
    }
    return poly[v];
  };
  const p = walk(-1);
  const q = walk(1);
  const c = poly[v];
  const ux = c[0] - p[0];
  const uz = c[1] - p[1];
  const vx = q[0] - c[0];
  const vz = q[1] - c[1];
  return snap(180 - (Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz) * 180) / Math.PI);
}

/** The share of a cell's built area its square takes: SQUARE_SHARE from SQUARE_FULL m² up, falling to nothing at a third of it. */
export function squareShare(builtArea: number): number {
  const t = (builtArea - SQUARE_FULL / 3) / (SQUARE_FULL - SQUARE_FULL / 3);
  return snap(SQUARE_SHARE * Math.min(1, Math.max(0, t)));
}

/** A corner sharper than this (degrees) is a square's even in a small cell. */
const SQUARE_TIP = 72;

/** A cell with this much built area (true m²) or more gets a square of the full share. */
const SQUARE_FULL = 800;

/**
 * Districts: cells grown into groups of one kind, a few neighbours each, so a planet has 8 to 12 (the group size is
 * picked for that). A cell left on its own joins a neighbouring group of its kind. Colours differ from neighbours'.
 */
const SIDES = ['Upper', 'Lower', 'East', 'West', 'North', 'South'];

function groupDistricts(kinds: DistrictKind[], neighbours: number[][], namer: Namer, seed: number): { districts: CityDistrict[]; districtOf: number[] } {
  const n = kinds.length;
  const group = (size: number): number[] => {
    const of = new Array<number>(n).fill(-1);
    const members: number[][] = [];
    for (let i = 0; i < n; i++) {
      if (of[i] >= 0) continue;
      const g = members.length;
      const mine = [i];
      of[i] = g;
      for (let q = 0; q < mine.length && mine.length < size; q++) {
        for (const nb of neighbours[mine[q]]) {
          if (mine.length >= size) break;
          if (of[nb] < 0 && kinds[nb] === kinds[i]) {
            of[nb] = g;
            mine.push(nb);
          }
        }
      }
      members.push(mine);
    }
    // A lone cell joins the smallest neighbouring group of its kind.
    for (let g = 0; g < members.length; g++) {
      if (members[g].length !== 1) continue;
      const i = members[g][0];
      const into = neighbours[i]
        .map((nb) => of[nb])
        .filter((h) => h !== g && kinds[members[h][0]] === kinds[i])
        .sort((a, b) => members[a].length - members[b].length || a - b)[0];
      if (into === undefined) continue;
      members[into].push(i);
      members[g] = [];
      of[i] = into;
    }
    // Too many: the smallest group with a neighbouring group of its kind joins the smallest such (ties: the first).
    for (;;) {
      const live = members.map((m, g) => ({ m, g })).filter((e) => e.m.length > 0);
      if (live.length <= 12) break;
      let done = false;
      for (const { g } of live.sort((x, y) => x.m.length - y.m.length || x.g - y.g)) {
        const kind = kinds[members[g][0]];
        const into = [...new Set(members[g].flatMap((c) => neighbours[c].map((nb) => of[nb])))]
          .filter((h) => h !== g && members[h].length > 0 && kinds[members[h][0]] === kind)
          .sort((a, b) => members[a].length - members[b].length || a - b)[0];
        if (into === undefined) continue;
        for (const c of members[g]) of[c] = into;
        members[into].push(...members[g]);
        members[g] = [];
        done = true;
        break;
      }
      if (!done) break;
    }
    // Renumber in order of first cell.
    const ids = new Map<number, number>();
    return of.map((g) => {
      if (!ids.has(g)) ids.set(g, ids.size);
      return ids.get(g)!;
    });
  };
  let best: number[] = [];
  let bestOff = Infinity;
  for (let size = 2; size <= 8; size++) {
    const of = group(size);
    const count = Math.max(...of) + 1;
    const off = count < 8 ? 8 - count : count > 12 ? count - 12 : 0;
    if (off < bestOff || (off === bestOff && Math.abs(count - 10) < Math.abs(Math.max(...best) + 1 - 10))) {
      best = of;
      bestOff = off;
    }
  }
  const count = Math.max(...best) + 1;
  const districts: CityDistrict[] = [];
  const used = new Set<string>();
  let h = mixSeed(seed, 0xc0105);
  for (let d = 0; d < count; d++) {
    const cells = best.map((g, i) => (g === d ? i : -1)).filter((i) => i >= 0);
    const kind = kinds[cells[0]];
    const taken = new Set<number>();
    for (const c of cells) for (const nb of neighbours[c]) if (best[nb] < d) taken.add(districts[best[nb]].colour);
    h = mixSeed(h, d);
    let colour = h % 6;
    for (let k = 0; k < 6 && taken.has(colour); k++) colour = (colour + 1) % 6;
    let name = namer.district(kind);
    for (let k = 0; k < 8 && used.has(name); k++) name = namer.district(kind);
    // More districts of a kind than it has names: the next one is told apart by where it lies.
    const bare = name.replace(/^The /, '');
    for (let k = 0; k < SIDES.length && used.has(name); k++) if (!used.has(`${SIDES[k]} ${bare}`)) name = `${SIDES[k]} ${bare}`;
    used.add(name);
    districts.push({ id: d, name, kind, colour });
  }
  return { districts, districtOf: best };
}

/** The planet's lot styles with every width grown by a factor. */
function widened(k: number): typeof PLANET_LOTS {
  const out = { ...PLANET_LOTS };
  for (const kind of Object.keys(out) as DistrictKind[]) {
    const st = out[kind];
    out[kind] = { ...st, width: [snap(st.width[0] * k), snap(st.width[1] * k)] };
  }
  return out;
}

/** How many landmarks the outer bands get at most, how far apart they stand (true metres), and their storeys. */
const LANDMARKS = { most: 5, apart: 80, storeys: [6, 9] };

/**
 * Landmarks beyond the central one: first on the harbour's quay (its longest quay strip, a slim tower that fits the
 * quay), then on squares of the outer bands, each the square farthest from those already standing, 80 m apart or
 * more, up to five.
 */
function outerLandmarks(
  sk: Skeleton,
  results: CellResult[],
  drafts: BlockDraft[],
  cellBlocks: number[][],
  level: number,
  seed: number,
  firstId: number,
  districtOf: number[],
  centre: Vec3,
): { lot: Lot; block: number }[] {
  const out: { lot: Lot; block: number }[] = [];
  const stand: Vec3[] = [centre];
  const far = (d: Vec3) => {
    let m = Infinity;
    for (const s of stand) m = Math.min(m, groundDist(s, d, level));
    return m;
  };
  const rng = mixSeed(seed, 0x1a4e);
  const storeys = (k: number) => LANDMARKS.storeys[0] + (mixSeed(rng, k) % (LANDMARKS.storeys[1] - LANDMARKS.storeys[0] + 1));
  const place = (block: number, poly: P[], side: number | null): boolean => {
    const b = drafts[block];
    const chart = results[b.cell].chart;
    // At the middle of the widest circle the square holds: a corner square is often a wedge.
    const [cx, cz] = widestPoint(poly).at;
    // Facing the street: toward the nearest edge of the block that has a road.
    let best = Infinity;
    let toward = 0;
    for (let i = 0; i < b.poly.length; i++) {
      if (b.roads[i] < 0) continue;
      const p = b.poly[i];
      const q = b.poly[(i + 1) % b.poly.length];
      const mx = (p[0] + q[0]) / 2;
      const mz = (p[1] + q[1]) / 2;
      const d = Math.hypot(mx - cx, mz - cz);
      if (d < best - 1e-9) {
        best = d;
        toward = Math.atan2(mz - cz, mx - cx);
        if (toward < 0) toward += TAU;
      }
    }
    const id = firstId + out.length;
    const lot = landmarkLot(chart, level, seed, { ...b, poly }, squaredFacing(poly, snapUnit(toward)), id, districtOf[b.cell], [cx, cz]);
    lot.storeys = storeys(out.length);
    lot.seed = mixSeed(seed, 0x1a4d + id);
    if (side !== null && side < lot.width) {
      lot.width = side;
      lot.depth = side;
    }
    // As laid on the sphere, every corner on its block (a hair inside); smaller until it is, and none under 6 m.
    const on = (): boolean => lotQuad(chart, lot).every((c) => pointIn(b.poly, c[0], c[1]));
    while (lot.width > 6 && !on()) {
      lot.width = snap(lot.width - 0.25);
      lot.depth = lot.width;
    }
    if (!on()) return false;
    out.push({ lot, block });
    stand.push(lot.dir);
    return true;
  };
  // The quay: its longest strip, at the middle of its length; if that strip is too thin there, or a tower on it would
  // keep more squares from a landmark than one on another strip, the strip that leaves the most landmarks standing.
  const quays = drafts.map((b, i) => ({ b, i })).filter((e) => e.b.use === 'quay').sort((x, y) => y.b.area - x.b.area || x.i - y.i);
  const quayAt = (b: BlockDraft, i: number): boolean => {
    const n = b.poly.length;
    // A strip runs out along its inner edge and back along its outer one: a quad across its middle.
    const k = Math.max(0, Math.floor(n / 4) - 1);
    const quad: P[] = [b.poly[k], b.poly[k + 1], b.poly[n - 2 - k], b.poly[n - 1 - k]];
    const across = Math.hypot(b.poly[k][0] - b.poly[n - 1 - k][0], b.poly[k][1] - b.poly[n - 1 - k][1]);
    const sc = results[b.cell].chart.scaleAt(b.poly[k][0], b.poly[k][1]);
    return area(quad) > 0 && across * sc > 5 && place(i, quad, snap(Math.min(9, across * sc - 1.5)));
  };
  // Squares of the outer bands (band 2 and out), the farthest first.
  const squares: { i: number; dir: Vec3 }[] = [];
  for (let c = 1; c < results.length; c++) {
    if (sk.cells[c].band < 2) continue;
    for (const i of cellBlocks[c]) {
      const b = drafts[i];
      if (!b.square || b.use !== 'plaza' || b.area < 120) continue;
      // Room for a landmark 9 m square turned any way, at the least.
      const wide = widestPoint(b.poly);
      if (wide.r * results[c].chart.scaleAt(wide.at[0], wide.at[1]) < 9 / Math.SQRT2 + 0.1) continue;
      const [cx, cz] = centroid(b.poly);
      const d = results[c].chart.toDir(cx, cz);
      squares.push({ i, dir: [d[0], d[1], d[2]] });
    }
  }
  const fill = (left: { i: number; dir: Vec3 }[]): void => {
    while (out.length < LANDMARKS.most + 1) {
      let pick = -1;
      let pickD = LANDMARKS.apart;
      for (let s = 0; s < left.length; s++) {
        const d = snap(far(left[s].dir));
        if (d > pickD) {
          pickD = d;
          pick = s;
        }
      }
      if (pick < 0) break;
      const sq = left.splice(pick, 1)[0];
      place(sq.i, drafts[sq.i].poly, null);
    }
  };
  let best: { lot: Lot; block: number }[] = [];
  let bestQuay = false;
  for (const { b, i } of quays) {
    out.length = 0;
    stand.length = 1;
    if (!quayAt(b, i)) continue;
    fill(squares.slice());
    if (!bestQuay || out.length > best.length) best = out.slice();
    bestQuay = true;
  }
  if (!bestQuay) {
    out.length = 0;
    stand.length = 1;
    fill(squares.slice());
    best = out.slice();
  }
  return best;
}

const unitV = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [snapUnit(v[0] / l), snapUnit(v[1] / l), snapUnit(v[2] / l)];
};

/** The bearings and distances a cell really spans (its sides as they lie; the outer band out to the outline). */
function spanOf(c: Skeleton['cells'][number], frame: CityFrame, level: number, _bands: number, reach: number): { bearing0: number; bearing1: number; inner: number; outer: number } {
  if (c.band === 0) {
    let r1 = 0;
    for (const s of c.sides) for (const p of s.pts) r1 = Math.max(r1, polarOf(frame, level, p.dir)[0]);
    return { bearing0: 0, bearing1: snapUnit(TAU), inner: 0, outer: snap(r1) };
  }
  const t1n = c.theta1 > c.theta0 ? c.theta1 : c.theta1 + TAU;
  const ref = (c.theta0 + t1n) / 2;
  let r0 = Infinity;
  let r1 = 0;
  let a = Infinity;
  let z = -Infinity;
  for (const s of c.sides) {
    for (const p of s.pts) {
      const [rho, theta] = polarOf(frame, level, p.dir);
      r0 = Math.min(r0, rho);
      r1 = Math.max(r1, rho);
      let t = theta;
      while (t - ref > Math.PI) t -= TAU;
      while (t - ref < -Math.PI) t += TAU;
      a = Math.min(a, t);
      z = Math.max(z, t);
    }
  }
  const wrap = (t: number) => snapUnit(((t % TAU) + TAU) % TAU);
  return { bearing0: wrap(a), bearing1: wrap(z), inner: snap(r0), outer: c.edge ? reach : snap(r1) };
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
  districtOf: number[],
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
    const pts: Vec3[] = [];
    for (let k = 0; k + 1 < s.line.length; k++) {
      const p = s.line[k];
      const q = s.line[k + 1];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]) * chart.scaleAt((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      // A little under 2 m: the scale at the middle is not the scale at the ends.
      const m = Math.max(1, Math.ceil(len / 1.9));
      for (let i = k === 0 ? 0 : 1; i <= m; i++) {
        const d = chart.toDir(p[0] + ((q[0] - p[0]) * i) / m, p[1] + ((q[1] - p[1]) * i) / m);
        pts.push([snapUnit(d[0]), snapUnit(d[1]), snapUnit(d[2])]);
      }
    }
    const n = pts.length - 1;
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
      district: districtOf[s.cell],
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
  _level: number,
): CityGate[] {
  const n = SITE.bearings;
  const bearingIndex = (t: number) => ((Math.round((t / TAU) * n) % n) + n) % n;
  const gateOf = (road: number): CityGate => {
    const r = roads[road];
    const j = r.junctions[r.junctions.length - 1];
    const d = junctions[j].dir;
    const s = sk.roads[road];
    // On along the radial's last stretch.
    const last = s.pts[s.pts.length - 1].dir;
    const prev = s.pts[s.pts.length - 2].dir;
    const out = unitV([last[0] * 2 - prev[0], last[1] * 2 - prev[1], last[2] * 2 - prev[2]]);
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
  reach: number,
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
  // Roads are what the blocks leave of the city (medians count as road).
  let blockArea = 0;
  for (const b of blocks) if (b.use !== 'median') blockArea += b.area;
  const cityArea = TAU * level * level * (1 - Math.cos(reach / level));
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
    roadShare: Math.round((1 - blockArea / cityArea) * 1e4) / 1e4,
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
  unit(plan.mainLine);
  return (h >>> 0).toString(16).padStart(8, '0');
}
