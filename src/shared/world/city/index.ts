/**
 * The planet's city, planned from its seed and its natural ground, as plain data (see types.ts for the contract).
 *
 * A round town grown from its middle: the Ring round a central plaza where the landmark stands, radial avenues out to
 * the Edge Road along the outline and its quays, and between the radials neighbourhoods with street grids of their
 * own. Where a city of towers would build, this one leaves room to skate: the middle is a plaza, every neighbourhood
 * has a square, leftover corners are pocket plazas, the park is the skate park, and the buildings stay low.
 */
import { mixSeed } from '../../../core/rng';
import type { Vec3 } from '../../math';
import type { Lot } from '../lots';
import { buildBlocks, squareOff, type BlockDraft } from './blocks';
import { bearing, centroid, dist, flat, segDist2, snap, snapUnit, type P } from './geom';
import { landmarkLot, squaredFacing } from './landmark';
import { lotBlock, type LotContext } from './lotting';
import { frontCover } from './measure';
import { Namer } from './names';
import { BLOCKS, ROAD_CLASSES } from './params';
import { pickSite } from './site';
import { planStreets, type StreetPlan } from './streets';
import type { CityBlock, CityChart, CityDistrict, CityGate, CityJunction, CityPlan, CityRoad, CitySite, DistrictKind, RoadClass } from './types';

export { cityChart } from './chart';
export { CityIndex, REACH, newHit, type CityHit } from './query';
export * from './types';

const KINDS: DistrictKind[] = ['downtown', 'midtown', 'oldtown', 'park', 'harbour', 'residential'];
const OPEN = new Set(['plaza', 'park', 'quay']);

/** The city on this planet, or null when no site on it is good enough. */
export function planCity(site: CitySite, seed: number): CityPlan | null {
  const pick = pickSite(site);
  if (!pick) return null;
  const { chart, level, outline, mean } = pick;
  const streets = planStreets(chart, outline, mean, seed);
  if (!streets) return null;
  const drafts = buildBlocks(chart, outline, streets);
  assignUses(chart, streets, drafts, seed);

  // Districts: one per kind present, in a fixed order, each with its own colour slot.
  const present = new Set(drafts.map((b) => b.kind));
  const namer = new Namer(seed);
  const colours = [0, 1, 2, 3, 4, 5];
  let h = mixSeed(seed, 0xc0105);
  for (let i = colours.length - 1; i > 0; i--) {
    h = mixSeed(h, i);
    const j = h % (i + 1);
    [colours[i], colours[j]] = [colours[j], colours[i]];
  }
  const districts: CityDistrict[] = [];
  for (const kind of KINDS) if (present.has(kind)) districts.push({ id: districts.length, name: namer.district(kind), kind, colour: colours[districts.length % 6] });
  const districtOf = (kind: DistrictKind) => districts.findIndex((d) => d.kind === kind);

  // Roads and junctions.
  const { roads, junctions } = network(streets, namer, (cell) => {
    const c = streets.cells[cell];
    return c ? districtOf(c.kind === 'park' ? 'midtown' : c.kind) : -1;
  });

  // Gates: inland radial ends, as far apart as they can be.
  const gates = pickGates(site, chart, streets, roads, junctions);

  // Lots.
  const ctx: LotContext = {
    chart,
    level,
    seed,
    classes: streets.roads.map((r) => r.cls),
    districtOf,
    ringR: Math.sqrt(streets.ring[0][0] ** 2 + streets.ring[0][1] ** 2),
    mean,
    harbourRoads: new Set(drafts.filter((b) => b.use === 'quay').flatMap((b) => b.roads.filter((r) => r >= 0))),
    ringRoads: new Set(streets.roads.filter((r) => r.role === 'ring').map((r) => r.id)),
  };
  const lots: Lot[] = [];
  const lotBlocks: number[] = [];
  drafts.forEach((b, i) => {
    if (b.use !== 'built') return;
    const row = lotBlock(ctx, b, i, lots.length);
    // A block no row fits on (a thin wedge, a scrap) is a pocket plaza.
    if (row.length === 0) {
      b.use = 'plaza';
      b.pocket = true;
    }
    for (const l of row) {
      lots.push(l);
      lotBlocks.push(i);
    }
  });
  const blocks: CityBlock[] = drafts.map((b, id) => ({
    id,
    district: districtOf(b.kind),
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

  const plazaIndex = drafts.findIndex((b) => b.cell === 0 && b.use === 'plaza');
  const landmark = landmarkLot(chart, level, seed, drafts[plazaIndex], squaredFacing(drafts[plazaIndex].poly, gates[0]?.bearing ?? 0), lots.length, districtOf('downtown'));
  lots.push(landmark);
  lotBlocks.push(plazaIndex);

  const cover = frontCover(
    chart,
    drafts.map((b) => ({ poly: b.poly, roads: b.roads, pavements: b.pavements, built: b.use === 'built' })),
    lots,
    lotBlocks,
  );
  const stats = { ...statsOf(chart, pick, streets, drafts), frontCover: snap(cover.total > 0 ? cover.covered / cover.total : 0) };
  const plan: Omit<CityPlan, 'fingerprint'> = {
    seed,
    chart: { centre: chart.centre, east: chart.east, south: chart.south, radius: chart.radius, k: chart.k },
    level,
    outline,
    classes: ROAD_CLASSES,
    roads,
    junctions,
    blocks,
    lots,
    lotBlocks,
    landmark: landmark.id,
    districts,
    gates,
    stats,
  };
  return { ...plan, fingerprint: fingerprint(plan) };
}

/**
 * The park, and a square in every other neighbourhood: on the Ring in every other one round the town (so the central
 * plaza opens outward there), on the Edge Road in the rest, so the Ring keeps a street wall between them. A square is
 * a share of its block and the rest of the block is built on; a block too small for that is the square whole.
 */
function assignUses(chart: CityChart, streets: StreetPlan, blocks: BlockDraft[], seed: number): void {
  let ordinal = mixSeed(seed, 0x5a) & 1;
  for (const cell of streets.cells.slice(1)) {
    const mine = blocks.map((b, i) => ({ b, i })).filter((e) => e.b.cell === cell.index && e.b.use !== 'median');
    const buildable = mine.filter((e) => e.b.use === 'built');
    if (cell.kind === 'park') {
      // The skate park: the inner part of the cell, its biggest block on the Ring (or its biggest).
      const onRing = buildable.filter((e) => e.b.ring);
      const from = onRing.length ? onRing : buildable;
      const best = from.slice().sort((x, y) => y.b.area - x.b.area || x.i - y.i)[0];
      if (best) best.b.use = 'park';
      continue;
    }
    const ringSide = ordinal++ % 2 === 0;
    // The block for it: on the Ring, or the outermost (the one farthest from the centre, on the Edge Road).
    const [mx, mz] = centroid(cell.poly);
    const ranked = buildable
      .map((e) => {
        const [cx, cz] = centroid(e.b.poly);
        return { ...e, r: snap(Math.sqrt(cx * cx + cz * cz)), d: snap(Math.sqrt((cx - mx) ** 2 + (cz - mz) ** 2)) };
      })
      .sort((x, y) => (ringSide ? x.r - y.r : y.r - x.r) || x.d - y.d || x.i - y.i);
    const pick = ranked[0];
    if (!pick) {
      const pockets = mine.filter((e) => e.b.pocket).sort((x, y) => y.b.area - x.b.area || x.i - y.i);
      if (pockets.length) pockets[0].b.square = true;
      continue;
    }
    const [cx, cz] = centroid(pick.b.poly);
    const toward: P = ringSide ? [0, 0] : [snap(cx * 4), snap(cz * 4)];
    // About a third of the block; on a small block whatever leaves the rest a block worth building on.
    const share = Math.min(BLOCKS.squareShare, (pick.b.area - BLOCKS.restMin) / pick.b.area);
    const parts = share * pick.b.area >= BLOCKS.squareMin ? squareOff(chart, pick.b, snap(share * 1000) / 1000, toward) : null;
    if (parts) {
      const [sq, rest] = parts;
      sq.use = 'plaza';
      sq.square = true;
      blocks.splice(pick.i, 1, sq, rest);
    } else {
      pick.b.use = 'plaza';
      pick.b.square = true;
    }
  }
  // A verge takes the kind of the blocks across its road.
  for (const b of blocks) {
    if (b.use !== 'verge') continue;
    const road = b.roads.find((r) => r >= 0);
    const across = blocks.filter((o) => o.cell > 0 && road !== undefined && o.roads.includes(road)).sort((x, y) => y.area - x.area);
    if (across.length) b.kind = across[0].kind === 'park' ? 'residential' : across[0].kind;
  }
}

/** Roads with names and their junctions in order; junctions with their arms by bearing. */
function network(streets: StreetPlan, namer: Namer, districtOfCell: (cell: number) => number): { roads: CityRoad[]; junctions: CityJunction[] } {
  const keyOf = (p: P) => `${p[0]},${p[1]}`;
  const ids = new Map<string, number>();
  const junctions: CityJunction[] = [];
  const junctionAt = (p: P): number => {
    const k = keyOf(p);
    let id = ids.get(k);
    if (id === undefined) {
      id = junctions.length;
      ids.set(k, id);
      junctions.push({ id, x: p[0], z: p[1], arms: [] });
    }
    return id;
  };
  const roads: CityRoad[] = [];
  const counters: Record<string, number> = { ring: 0, radial: 0, edge: 0 };
  for (const r of streets.roads) {
    const line = r.line;
    // Junction points along the road: its ends and the tees, ordered by distance along it.
    const along: { s: number; p: P; seg: number }[] = [];
    const lens: number[] = [0];
    for (let i = 0; i + 1 < line.length; i++) lens.push(lens[i] + dist(line[i], line[i + 1]));
    along.push({ s: 0, p: line[0], seg: 0 });
    along.push({ s: lens[lens.length - 1], p: line[line.length - 1], seg: line.length - 2 });
    for (const t of streets.tees.get(r.id) ?? []) {
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i + 1 < line.length; i++) {
        const d = segDist2(t[0], t[1], line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]);
        if (d < bestD - 1e-9) {
          bestD = d;
          best = i;
        }
      }
      if (best < 0) continue;
      along.push({ s: snap(lens[best] + dist(line[best], t)), p: t, seg: best });
    }
    along.sort((a, b) => a.s - b.s);
    const js: number[] = [];
    for (const a of along) {
      const id = junctionAt(a.p);
      if (js[js.length - 1] === id) continue;
      js.push(id);
      const j = junctions[id];
      // Arms: toward the next corner along the road, and back toward the previous one.
      const fwd = a.s < lens[lens.length - 1] - 0.005 ? nextCorner(line, a.seg, a.p, 1) : null;
      const back = a.s > 0.005 ? nextCorner(line, a.seg, a.p, -1) : null;
      if (fwd) j.arms.push({ road: r.id, bearing: bearing(fwd[0] - a.p[0], fwd[1] - a.p[1]) });
      if (back) j.arms.push({ road: r.id, bearing: bearing(back[0] - a.p[0], back[1] - a.p[1]) });
    }
    const lane = r.role === 'grid' && r.cls === 'lane';
    const index = r.role === 'grid' ? 0 : counters[r.role]++;
    roads.push({
      id: r.id,
      name: namer.road(r.role, index, lane),
      role: r.role,
      cls: r.cls,
      line: flat(line),
      junctions: js,
      district: r.role === 'grid' ? districtOfCell(r.cell) : -1,
    });
  }
  for (const j of junctions) j.arms.sort((a, b) => a.bearing - b.bearing || a.road - b.road);
  return { roads, junctions };
}

/** The first corner of the line from p (on segment seg) going forward (+1) or back (-1) that is not p itself. */
function nextCorner(line: readonly P[], seg: number, p: P, step: 1 | -1): P | null {
  if (step > 0) {
    for (let i = seg + 1; i < line.length; i++) if (dist(line[i], p) > 0.01) return line[i];
  } else {
    for (let i = seg; i >= 0; i--) if (dist(line[i], p) > 0.01) return line[i];
  }
  return null;
}

/** Two or more inland radial ends, well apart: the pair farthest apart, then a third if it is far from both. */
/** Chart metres past a radial's end that must be dry for it to be a gate: beyond the verge, onto the ramp and off it. */
const GATE_WAY = [8, 12, 16, 20];

function pickGates(site: CitySite, chart: CityChart, streets: StreetPlan, roads: CityRoad[], junctions: CityJunction[]): CityGate[] {
  const n = streets.radialEnds.length;
  const inland: { k: number; b: number }[] = [];
  for (let k = 0; k < n; k++) {
    const i = streets.radialEnds[k];
    // Inland when the way out is dry, past the verge and down the ramp. (The Edge Road's shore flags beside the end
    // say too little: a stretch is shore if any of it is, and the outline may reach over a filled-in cove.)
    const l = roads[streets.radialIds + k].line;
    const e = l.length;
    const b = bearing(l[e - 2] - l[e - 4], l[e - 1] - l[e - 3]);
    const c = Math.cos(b);
    const s = Math.sin(b);
    if (!GATE_WAY.every((t) => site.isLand(chart.toDir(snap(l[e - 2] + c * t), snap(l[e - 1] + s * t))))) continue;
    const p = streets.edge[i];
    inland.push({ k, b: bearing(p[0], p[1]) });
  }
  const sep = (a: number, b: number) => {
    const d = Math.abs(a - b);
    return snap(Math.min(d, 2 * Math.PI - d));
  };
  const chosen: number[] = [];
  let best = -1;
  for (let i = 0; i < inland.length; i++) {
    for (let j = i + 1; j < inland.length; j++) {
      const s = sep(inland[i].b, inland[j].b);
      if (s > best) {
        best = s;
        chosen.length = 0;
        chosen.push(i, j);
      }
    }
  }
  // One way inland is a gate on its own: a town on a headland still has its road out.
  if (inland.length === 1) chosen.push(0);
  if (chosen.length === 2) {
    let third = -1;
    let thirdSep = 0;
    for (let i = 0; i < inland.length; i++) {
      if (chosen.includes(i)) continue;
      const s = Math.min(sep(inland[i].b, inland[chosen[0]].b), sep(inland[i].b, inland[chosen[1]].b));
      if (s > thirdSep) {
        thirdSep = s;
        third = i;
      }
    }
    if (third >= 0 && thirdSep >= snap((70 * Math.PI) / 180)) chosen.push(third);
  }
  return chosen
    .map((i) => inland[i])
    .sort((a, b) => a.k - b.k)
    .map(({ k }) => {
      const road = roads[streets.radialIds + k];
      const js = road.junctions;
      const junction = js[js.length - 1];
      const j = junctions[junction];
      const l = road.line;
      const m = l.length;
      const d = chart.toDir(j.x, j.z);
      return {
        junction,
        road: road.id,
        x: j.x,
        z: j.z,
        bearing: bearing(l[m - 2] - l[m - 4], l[m - 1] - l[m - 3]),
        dir: [snapUnit(d[0]), snapUnit(d[1]), snapUnit(d[2])] as Vec3,
      };
    });
}

function statsOf(chart: CityChart, pick: { mean: number; shoreShare: number; cut: number; fill: number }, streets: StreetPlan, blocks: BlockDraft[]) {
  const roadMetres: Record<RoadClass, number> = { boulevard: 0, avenue: 0, street: 0, lane: 0 };
  for (const r of streets.roads) {
    for (let i = 0; i + 1 < r.line.length; i++) {
      const a = r.line[i];
      const b = r.line[i + 1];
      roadMetres[r.cls] += dist(a, b) * chart.scaleAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    }
  }
  for (const c of Object.keys(roadMetres) as RoadClass[]) roadMetres[c] = Math.round(roadMetres[c]);
  let open = 0;
  let all = 0;
  for (const b of blocks) {
    if (b.use === 'median' || b.use === 'verge') continue;
    all += b.area;
    if (OPEN.has(b.use)) open += b.area;
  }
  return {
    outlineMean: snap(pick.mean * chart.scaleAt(pick.mean, 0)),
    shoreShare: pick.shoreShare,
    roadMetres,
    openShare: snap(all > 0 ? open / all : 0),
    cut: pick.cut,
    fill: pick.fill,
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
  unit(plan.chart.centre);
  unit(plan.chart.east);
  unit(plan.chart.south);
  cm(plan.chart.radius);
  cm(plan.level);
  plan.outline.radius.forEach(cm);
  plan.outline.shore.forEach(int);
  for (const r of plan.roads) {
    int(r.id);
    str(r.name);
    str(r.role);
    str(r.cls);
    r.line.forEach(cm);
    r.junctions.forEach(int);
    int(r.district);
  }
  for (const j of plan.junctions) {
    cm(j.x);
    cm(j.z);
    for (const a of j.arms) {
      int(a.road);
      int(Math.round(a.bearing * 1e4));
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
  int(plan.landmark);
  for (const d of plan.districts) {
    str(d.name);
    str(d.kind);
    int(d.colour);
  }
  for (const g of plan.gates) {
    int(g.junction);
    int(g.road);
    int(Math.round(g.bearing * 1e4));
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The site a GameWorld offers before anything is poured: its natural ground, and dry means the main landmass. */
export function siteOf(world: {
  radius: number;
  waterRadius: number;
  groundRadius(dir: Vec3): number;
  isLand(dir: Vec3): boolean;
  onMainland(dir: Vec3): boolean;
}): CitySite {
  return {
    radius: world.radius,
    seaRadius: world.waterRadius,
    groundRadius: (d) => world.groundRadius(d),
    isLand: (d) => world.isLand(d) && world.onMainland(d),
  };
}
