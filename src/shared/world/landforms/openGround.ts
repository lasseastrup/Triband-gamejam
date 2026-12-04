/**
 * The city's open paved ground: every square, pocket plaza and open cell, with what the pieces, the dressing and the
 * game need to know about it (where, how big, what kind, the long axis, the mouths onto the pavements). A pure
 * function of the plan, worked out in each block's own cell chart (true metres through `scaleAt`).
 *
 * Kinds:
 * - `middle`: the central plaza round the central landmark (cell 0).
 * - `square`: a neighbourhood's square (one in every built cell, at a corner of the cell's street front).
 * - `pocket`: a pocket plaza (a built block no row fitted on).
 * - `park`: the park cell (the first open cell).
 * - `bigPlaza`: the open plaza cell nearest the middle (lowest band, then lowest cell id) with a circle of
 *   ROOMY_RADIUS in it (an irregular cell can be a thin wedge), else simply the nearest: the street course.
 * - `market`: the next such (the same order and the same rule): ledges and manual pads along lanes the stalls stand on.
 * - `plaza`: any further open plaza cell.
 * - `quay`: a quay along the water.
 */
import type { Vec3 } from '../../math';
import { cellChart, type CityChart, type CityPlan } from '../city/sphere';
import { lotQuad } from '../city/measure';

export type OpenKind = 'middle' | 'square' | 'pocket' | 'park' | 'bigPlaza' | 'market' | 'plaza' | 'quay';

export interface OpenGround {
  /** Index in `world.openGround`. */
  id: number;
  kind: OpenKind;
  /** The plan's block, its cell and its district (index into `plan.districts`). */
  block: number;
  cell: number;
  district: number;
  /** True square metres. */
  area: number;
  /** The centre (unit) and true radius of the largest circle that fits inside the outline. */
  centre: Vec3;
  radius: number;
  /** The outline at the back of the pavements (unit directions, counter-clockwise seen from outside the planet). */
  outline: Vec3[];
  /** Unit tangent at `centre` along the long axis, and the true extents along it and across it. */
  axis: Vec3;
  length: number;
  width: number;
  /**
   * Where it opens onto a pavement (an edge that faces a road): per mouth its middle (unit) and true length. A square's
   * other edges are building fronts (or the water, or a neighbouring block).
   */
  mouths: { dir: Vec3; length: number }[];
  /** Lots standing on it (a landmark), ids into `plan.lots`: the circle keeps clear of them. */
  lots: number[];
  /** How many skate pieces stand on it (squares.ts). */
  pieces: number;
  /** The market only: where its stalls stand, as lines end to end (unit directions); keep pieces 1.2 m off them. */
  rows?: [Vec3, Vec3][];
}

/** Every open block of the plan, in block order. */
export function openGroundOf(plan: CityPlan): OpenGround[] {
  const out: OpenGround[] = [];
  const charts = new Map<number, CityChart>();
  // The open plaza cells (one block that is the whole cell), nearest the middle first: big plaza, market, plazas.
  const openCells = plan.cells
    .filter((c) => c.id > 0 && c.blocks.length >= 1 && c.blocks.every((b) => plan.blocks[b].use !== 'built') && c.blocks.some((b) => plan.blocks[b].use === 'plaza' && !plan.blocks[b].square && !plan.blocks[b].pocket))
    .sort((a, b) => a.band - b.band || a.id - b.id)
    .map((c) => c.id);
  for (const b of plan.blocks) {
    if (b.use !== 'plaza' && b.use !== 'park' && b.use !== 'quay') continue;
    let kind: OpenKind;
    if (b.use === 'park') kind = 'park';
    else if (b.use === 'quay') kind = 'quay';
    else if (b.cell === 0) kind = 'middle';
    else if (b.square) kind = 'square';
    else if (b.pocket) kind = 'pocket';
    else {
      const k = openCells.indexOf(b.cell);
      kind = k === 0 ? 'bigPlaza' : k === 1 ? 'market' : 'plaza';
    }
    let ch = charts.get(b.cell);
    if (!ch) charts.set(b.cell, (ch = cellChart(plan, b.cell)));
    const lots: number[] = [];
    plan.lotBlocks.forEach((lb, li) => {
      if (lb === b.id) lots.push(li);
    });
    const holes = lots.map((li) => lotQuad(ch!, plan.lots[li]).flat());
    out.push({ ...measure(out.length, kind, b.id, b.cell, b.district, b.area, b.outline, b.roads, ch, holes), lots, pieces: 0 });
  }
  // The big plaza, then the market: each the first open plaza cell left (nearest the middle first) roomy enough for it.
  const rest = openCells.map((c) => out.find((o) => o.cell === c && (o.kind === 'bigPlaza' || o.kind === 'market' || o.kind === 'plaza')));
  for (const o of rest) if (o) o.kind = 'plaza';
  for (const kind of ['bigPlaza', 'market'] as const) {
    const left = rest.filter((o) => o && o.kind === 'plaza');
    const got = left.find((o) => o!.radius >= ROOMY_RADIUS) ?? left[0];
    if (got) got.kind = kind;
  }
  return out;
}

/** The least inscribed radius (metres) of a cell the big plaza or the market goes on when the open cells offer one. */
export const ROOMY_RADIUS = 14;

function measure(id: number, kind: OpenKind, block: number, cell: number, district: number, area: number, poly: number[], roads: number[], ch: CityChart, holes: number[][]): Omit<OpenGround, 'lots' | 'pieces' | 'rows'> {
  const n = poly.length / 2;
  // Area moments of the polygon (chart metres): its centroid and principal axis.
  let A = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    const x0 = poly[i * 2];
    const z0 = poly[i * 2 + 1];
    const x1 = poly[((i + 1) % n) * 2];
    const z1 = poly[((i + 1) % n) * 2 + 1];
    const c = x0 * z1 - x1 * z0;
    A += c;
    cx += (x0 + x1) * c;
    cz += (z0 + z1) * c;
  }
  A /= 2;
  cx /= 6 * A;
  cz /= 6 * A;
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (let i = 0; i < n; i++) {
    const x0 = poly[i * 2] - cx;
    const z0 = poly[i * 2 + 1] - cz;
    const x1 = poly[((i + 1) % n) * 2] - cx;
    const z1 = poly[((i + 1) % n) * 2 + 1] - cz;
    const c = x0 * z1 - x1 * z0;
    sxx += (x0 * x0 + x0 * x1 + x1 * x1) * c;
    szz += (z0 * z0 + z0 * z1 + z1 * z1) * c;
    sxz += (x0 * z1 + 2 * x0 * z0 + 2 * x1 * z1 + x1 * z0) * c;
  }
  // Snapped (1e-4 rad), so a last bit never turns the axis: where the moments tie (a round block) atan2 is still
  // a function of the same snapped numbers on every machine.
  const theta = Math.round(0.5 * Math.atan2(Math.round(sxz * 1e3) / 1e3, Math.round((sxx - szz) * 1e3) / 1e3) * 1e4) / 1e4;
  const ax = Math.cos(theta);
  const az = Math.sin(theta);
  let lo = Infinity;
  let hi = -Infinity;
  let wlo = Infinity;
  let whi = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = poly[i * 2] - cx;
    const z = poly[i * 2 + 1] - cz;
    const u = x * ax + z * az;
    const v = -x * az + z * ax;
    lo = Math.min(lo, u);
    hi = Math.max(hi, u);
    wlo = Math.min(wlo, v);
    whi = Math.max(whi, v);
  }
  const k = ch.scaleAt(cx, cz);
  // The largest circle, as a continuous function of the outline (an argmax over a grid flips between near-equal
  // points on a last bit, and a rectangle's medial axis is a whole ridge of equals): the centroid of the grid points
  // within 15 % of the best clearance, weighted by how far they are over that, so a point crossing in or out moves
  // it by nothing. Its clearance is then measured where it lands.
  const room = (x: number, z: number): number => {
    let d = inside(poly, x, z) ? edgeDistance(poly, x, z) : -1;
    for (const h of holes) d = inside(h, x, z) ? -1 : Math.min(d, edgeDistance(h, x, z));
    return d;
  };
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, poly[i * 2]);
    maxX = Math.max(maxX, poly[i * 2]);
    minZ = Math.min(minZ, poly[i * 2 + 1]);
    maxZ = Math.max(maxZ, poly[i * 2 + 1]);
  }
  const G = 28;
  const pts: number[] = [];
  let top = 0;
  for (let i = 0; i < G; i++) {
    for (let j = 0; j < G; j++) {
      const x = minX + ((i + 0.5) / G) * (maxX - minX);
      const z = minZ + ((j + 0.5) / G) * (maxZ - minZ);
      const d = room(x, z);
      if (d <= 0) continue;
      pts.push(x, z, d);
      if (d > top) top = d;
    }
  }
  let sw = 0;
  let bx = cx;
  let bz = cz;
  let sx = 0;
  let sz = 0;
  for (let q = 0; q < pts.length; q += 3) {
    const w = (pts[q + 2] - 0.85 * top) ** 2;
    if (pts[q + 2] <= 0.85 * top) continue;
    sw += w;
    sx += pts[q] * w;
    sz += pts[q + 1] * w;
  }
  if (sw > 0) {
    bx = sx / sw;
    bz = sz / sw;
  }
  let best = room(bx, bz);
  if (best < 0.5 * top) {
    // A ring (the middle plaza round its landmark): out from the centroid along the long axis to the widest place.
    let bt = 0;
    for (let t = 0; t < maxX - minX + maxZ - minZ; t += 0.1) {
      const d = room(bx + ax * t, bz + az * t);
      if (d > best) {
        best = d;
        bt = t;
      }
    }
    bx += ax * bt;
    bz += az * bt;
  }
  const centre = ch.toDir(bx, bz);
  const ahead = ch.toDir(bx + ax, bz + az);
  const t: Vec3 = [ahead[0] - centre[0], ahead[1] - centre[1], ahead[2] - centre[2]];
  const dt = t[0] * centre[0] + t[1] * centre[1] + t[2] * centre[2];
  t[0] -= centre[0] * dt;
  t[1] -= centre[1] * dt;
  t[2] -= centre[2] * dt;
  const tl = Math.hypot(t[0], t[1], t[2]) || 1;
  const outline: Vec3[] = [];
  for (let i = 0; i < n; i++) outline.push(ch.toDir(poly[i * 2], poly[i * 2 + 1]));
  // Mouths: runs of edges facing a road (all of them: one mouth round the whole block).
  const mouths: { dir: Vec3; length: number }[] = [];
  const allRoad = roads.every((r) => r >= 0);
  for (let i = 0; i < n; i++) {
    if (roads[i] < 0 || (!allRoad && roads[(i + n - 1) % n] >= 0) || (allRoad && i > 0)) continue;
    const run: number[] = [];
    for (let j = i; run.length < n && roads[j % n] >= 0; j++) run.push(j % n);
    const lens = run.map((e) => Math.hypot(poly[((e + 1) % n) * 2] - poly[e * 2], poly[((e + 1) % n) * 2 + 1] - poly[e * 2 + 1]));
    const len = lens.reduce((x, y) => x + y, 0);
    let half = len / 2;
    let q = 0;
    while (q < run.length - 1 && half > lens[q]) half -= lens[q++];
    const e = run[q];
    const f = lens[q] > 0 ? Math.min(1, half / lens[q]) : 0;
    const e1 = (e + 1) % n;
    mouths.push({ dir: ch.toDir(poly[e * 2] + (poly[e1 * 2] - poly[e * 2]) * f, poly[e * 2 + 1] + (poly[e1 * 2 + 1] - poly[e * 2 + 1]) * f), length: len * k });
  }
  return {
    id,
    kind,
    block,
    cell,
    district,
    area,
    centre,
    radius: Math.max(0, best) * ch.scaleAt(bx, bz),
    outline,
    axis: [t[0] / tl, t[1] / tl, t[2] / tl],
    length: (hi - lo) * k,
    width: (whi - wlo) * k,
    mouths,
  };
}


/** Even-odd test of a flat polygon [x0, z0, ...]. */
export function inside(poly: number[], x: number, z: number): boolean {
  const n = poly.length / 2;
  let c = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2];
    const zi = poly[i * 2 + 1];
    const xj = poly[j * 2];
    const zj = poly[j * 2 + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/** Distance (chart metres) from (x, z) to the nearest edge of a flat polygon. */
export function edgeDistance(poly: number[], x: number, z: number): number {
  const n = poly.length / 2;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    best = Math.min(best, segDistance(x, z, poly[i * 2], poly[i * 2 + 1], poly[j * 2], poly[j * 2 + 1]));
  }
  return best;
}

export function segDistance(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax;
  const ez = bz - az;
  const l2 = ex * ex + ez * ez;
  let t = l2 > 0 ? ((x - ax) * ex + (z - az) * ez) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(ax + ex * t - x, az + ez * t - z);
}
