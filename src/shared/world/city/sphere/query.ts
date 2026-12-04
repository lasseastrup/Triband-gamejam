/**
 * The point query by direction: the nearest block, its nearest edge, and the signed distance to its outline in true
 * metres (negative inside), measured in that block's own cell chart. Same answer shape as round one's.
 *
 * A grid over the city in polar places (rows REACH-free 4 m apart in distance from the centre, each row cut into
 * columns about 4 m wide) lists, per grid cell, the blocks within REACH of it. A query finds its grid cell from the
 * direction, maps the direction into each listed block's chart (plain arithmetic) and checks its edges. It allocates
 * nothing. Beyond REACH of every block the answer is block -1, +Infinity.
 */
import type { Vec3 } from '../../../math';
import { cityChart } from '../chart';
import { pointIn, type P } from '../geom';
import { TAU, polarDir, polarOf } from './frame';
import type { CityPlan } from './types';

/** True metres: farther than this from every block is not in town (wider than any road and junction). */
export const REACH = 16;
const ROW = 4;
/**
 * The query's own handles on Math, taken when the module loads. Calls through `Math.sqrt` compile to the machine's
 * square root only while Math's properties have never been reassigned; once anything in the process has swapped one
 * (the determinism tests do, and put it back), every call returns a boxed number and a hundred thousand queries grow
 * the heap by megabytes. A const handle stays a known builtin. The planner does not use the query, so a swapped Math
 * still reaches everything that decides the plan.
 */
const sqrt = Math.sqrt;
const acos = Math.acos;
const atan2 = Math.atan2;
const floor = Math.floor;
const COL = 4;

export interface CityHit {
  /** The nearest block (index into plan.blocks), or -1 beyond REACH of all of them. */
  block: number;
  /** Its nearest edge (edge i runs from point i to point i + 1). */
  edge: number;
  /** True metres to the block's outline: negative inside. */
  distance: number;
  /** The road that edge faces (-1: none), and the pavement between the edge and that road's kerb (true metres). */
  road: number;
  pavement: number;
}

export function newHit(): CityHit {
  return { block: -1, edge: -1, distance: Infinity, road: -1, pavement: 0 };
}

export class CityIndex {
  private readonly frame: CityPlan['frame'];
  private readonly level: number;
  /** Per cell chart: centre, east, south (9), D, k. */
  private readonly charts: Float64Array;
  private readonly blockCell: Int32Array;
  /** Per edge: ax, az, bx, bz (in its block's cell chart). */
  private readonly edges: Float64Array;
  private readonly first: Int32Array;
  private readonly count: Int32Array;
  private readonly roads: Int32Array;
  private readonly pavements: Float64Array;
  /** Per row: its first grid cell and its column count. */
  private readonly rowStart: Int32Array;
  private readonly rowCols: Int32Array;
  private readonly cellStart: Int32Array;
  private readonly cellItems: Int32Array;
  private readonly polar: [number, number] = [0, 0];

  constructor(plan: Pick<CityPlan, 'frame' | 'level' | 'cells' | 'blocks'>) {
    this.frame = plan.frame;
    const level = (this.level = plan.level);
    const cells = plan.cells;
    this.charts = new Float64Array(cells.length * 11);
    cells.forEach((c, i) => {
      const d = c.chart;
      this.charts.set([...d.centre, ...d.east, ...d.south, 2 * d.radius * d.k, d.k], i * 11);
    });
    const blocks = plan.blocks;
    let total = 0;
    for (const b of blocks) total += b.outline.length / 2;
    this.edges = new Float64Array(total * 4);
    this.roads = new Int32Array(total);
    this.pavements = new Float64Array(total);
    this.first = new Int32Array(blocks.length);
    this.count = new Int32Array(blocks.length);
    this.blockCell = new Int32Array(blocks.length);
    let e = 0;
    blocks.forEach((b, i) => {
      const n = b.outline.length / 2;
      this.first[i] = e;
      this.count[i] = n;
      this.blockCell[i] = b.cell;
      for (let k = 0; k < n; k++) {
        const j = (k + 1) % n;
        this.edges[e * 4] = b.outline[k * 2];
        this.edges[e * 4 + 1] = b.outline[k * 2 + 1];
        this.edges[e * 4 + 2] = b.outline[j * 2];
        this.edges[e * 4 + 3] = b.outline[j * 2 + 1];
        this.roads[e] = b.roads[k];
        this.pavements[e] = b.pavements[k];
        e++;
      }
    });

    // Each block's extent in polar places.
    const charts = cells.map((c) => cityChart(c.chart));
    const ext: { r0: number; r1: number; t0: number; t1: number; all: boolean }[] = [];
    let maxRho = 0;
    const probe: Vec3 = [0, 0, 0];
    const centreAt: P = [0, 0];
    for (const b of blocks) {
      const chart = charts[b.cell];
      const n = b.outline.length / 2;
      let r0 = Infinity;
      let r1 = 0;
      let t0 = 0;
      let t1 = 0;
      let ref = 0;
      for (let k = 0; k < n; k++) {
        polarOf(this.frame, level, chart.toDir(b.outline[k * 2], b.outline[k * 2 + 1], probe), this.polar);
        const [rho, theta] = this.polar;
        r0 = Math.min(r0, rho);
        r1 = Math.max(r1, rho);
        if (k === 0) {
          ref = theta;
          t0 = t1 = theta;
        } else {
          let t = theta;
          while (t - ref > Math.PI) t -= TAU;
          while (t - ref < -Math.PI) t += TAU;
          t0 = Math.min(t0, t);
          t1 = Math.max(t1, t);
        }
      }
      chart.toChart(this.frame.centre, centreAt);
      const poly: P[] = [];
      for (let k = 0; k < n; k++) poly.push([b.outline[k * 2], b.outline[k * 2 + 1]]);
      const all = pointIn(poly, centreAt[0], centreAt[1]) || t1 - t0 > Math.PI;
      if (all) r0 = 0;
      ext.push({ r0, r1, t0, t1, all });
      maxRho = Math.max(maxRho, r1);
    }

    // The grid: rows of distance, each cut into columns about COL wide at its inner edge.
    const rows = Math.max(1, Math.ceil((maxRho + REACH) / ROW) + 1);
    this.rowStart = new Int32Array(rows + 1);
    this.rowCols = new Int32Array(rows);
    let cellsN = 0;
    for (let r = 0; r < rows; r++) {
      // Columns no wider than COL anywhere in the row: count them at its widest circle.
      const a = Math.min(Math.PI, (r * ROW) / level);
      const b = Math.min(Math.PI, ((r + 1) * ROW) / level);
      const widest = a <= Math.PI / 2 && b >= Math.PI / 2 ? 1 : Math.max(Math.sin(a), Math.sin(b));
      const m = Math.max(1, Math.ceil((TAU * level * widest) / COL));
      this.rowStart[r] = cellsN;
      this.rowCols[r] = m;
      cellsN += m;
    }
    this.rowStart[rows] = cellsN;
    const lists: number[][] = [];
    for (let c = 0; c < cellsN; c++) lists.push([]);
    const mid: Vec3 = [0, 0, 0];
    const at: [number, number] = [0, 0];
    blocks.forEach((b, i) => {
      const x = ext[i];
      const chart = charts[b.cell];
      const ra = Math.max(0, Math.floor((x.r0 - REACH) / ROW));
      const rb = Math.min(rows - 1, Math.floor((x.r1 + REACH) / ROW));
      for (let r = ra; r <= rb; r++) {
        const m = this.rowCols[r];
        const inner = Math.max(0.5, r * ROW);
        const pad = (REACH + COL) / (level * Math.sin(Math.min(Math.PI / 2, inner / level)));
        let c0 = 0;
        let c1 = m - 1;
        if (!x.all && x.t1 - x.t0 + 2 * pad < TAU) {
          c0 = Math.floor(((x.t0 - pad) / TAU) * m);
          c1 = Math.floor(((x.t1 + pad) / TAU) * m);
          if (c1 - c0 >= m) {
            c0 = 0;
            c1 = m - 1;
          }
        }
        for (let cc = c0; cc <= c1; cc++) {
          const col = ((cc % m) + m) % m;
          const rho = (r + 0.5) * ROW;
          const theta = ((col + 0.5) / m) * TAU;
          polarDir(this.frame, level, rho, theta, mid);
          chart.toChart(mid, at);
          const d = this.signed(i, at[0], at[1]) * chart.scaleAt(at[0], at[1]);
          // The grid cell's middle within REACH plus half its diagonal (rows and columns are at most ROW and COL·π/2).
          if (d <= REACH + 0.5 * Math.hypot(ROW, COL * 1.6)) {
            const list = lists[this.rowStart[r] + col];
            if (list[list.length - 1] !== i) list.push(i);
          }
        }
      }
    });
    this.cellStart = new Int32Array(cellsN + 1);
    let items = 0;
    for (let c = 0; c < cellsN; c++) {
      this.cellStart[c] = items;
      items += lists[c].length;
    }
    this.cellStart[cellsN] = items;
    this.cellItems = new Int32Array(items);
    let k = 0;
    for (const l of lists) for (const v of l) this.cellItems[k++] = v;
  }

  /** How many blocks the grid lists per cell, at most and on average (for tuning). */
  get load(): { max: number; mean: number } {
    let max = 0;
    let nonEmpty = 0;
    for (let c = 0; c + 1 < this.cellStart.length; c++) {
      const n = this.cellStart[c + 1] - this.cellStart[c];
      max = Math.max(max, n);
      if (n) nonEmpty++;
    }
    return { max, mean: nonEmpty ? this.cellItems.length / nonEmpty : 0 };
  }

  /** Chart distance from (x, z) to block i's outline, negative inside. */
  private signed(i: number, x: number, z: number): number {
    const E = this.edges;
    const f = this.first[i];
    const n = this.count[i];
    let best = Infinity;
    let inside = false;
    for (let k = f; k < f + n; k++) {
      const ax = E[k * 4];
      const az = E[k * 4 + 1];
      const bx = E[k * 4 + 2];
      const bz = E[k * 4 + 3];
      const ex = bx - ax;
      const ez = bz - az;
      const l2 = ex * ex + ez * ez;
      let t = l2 > 0 ? ((x - ax) * ex + (z - az) * ez) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = ax + ex * t - x;
      const dz = az + ez * t - z;
      const d = dx * dx + dz * dz;
      if (d < best) best = d;
      if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
    }
    const d = Math.sqrt(best);
    return inside ? -d : d;
  }

  /** True metres from a direction to block i's outline (negative inside), in the block's own chart. */
  distanceTo(i: number, dir: Vec3): number {
    const C = this.charts;
    const o = this.blockCell[i] * 11;
    const l = Math.sqrt(dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]) || 1;
    const nc = (dir[0] * C[o] + dir[1] * C[o + 1] + dir[2] * C[o + 2]) / l;
    const D = C[o + 9];
    const f = D / (l * (1 + nc));
    const x = (dir[0] * C[o + 3] + dir[1] * C[o + 4] + dir[2] * C[o + 5]) * f;
    const z = (dir[0] * C[o + 6] + dir[1] * C[o + 7] + dir[2] * C[o + 8]) * f;
    const u = x / D;
    const v = z / D;
    return this.signed(i, x, z) / (C[o + 10] * (1 + u * u + v * v));
  }

  /** The nearest block to a direction (any length), written into `out`. */
  query(dir: Vec3, out: CityHit): CityHit {
    out.block = -1;
    out.edge = -1;
    out.distance = Infinity;
    out.road = -1;
    out.pavement = 0;
    // Its polar place, as polarOf works it out.
    const F = this.frame;
    const l = sqrt(dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]) || 1;
    const cc = (dir[0] * F.centre[0] + dir[1] * F.centre[1] + dir[2] * F.centre[2]) / l;
    const rho = acos(cc < -1 ? -1 : cc > 1 ? 1 : cc) * this.level;
    let theta = atan2(dir[0] * F.south[0] + dir[1] * F.south[1] + dir[2] * F.south[2], dir[0] * F.east[0] + dir[1] * F.east[1] + dir[2] * F.east[2]);
    if (theta < 0) theta += TAU;
    const r = floor(rho / ROW);
    if (r >= this.rowCols.length) return out;
    const m = this.rowCols[r];
    let col = floor((theta / TAU) * m);
    if (col >= m) col = m - 1;
    const c = this.rowStart[r] + col;
    const C = this.charts;
    const E = this.edges;
    let bestD = Infinity;
    let bestBlock = -1;
    let bestEdge = -1;
    let lastCell = -1;
    let x = 0;
    let z = 0;
    let scale = 1;
    for (let k = this.cellStart[c]; k < this.cellStart[c + 1]; k++) {
      const i = this.cellItems[k];
      const cell = this.blockCell[i];
      if (cell !== lastCell) {
        // Into this cell's chart (blocks of one cell come together in the list).
        lastCell = cell;
        const o = cell * 11;
        const nc = (dir[0] * C[o] + dir[1] * C[o + 1] + dir[2] * C[o + 2]) / l;
        const D = C[o + 9];
        const f = D / (l * (1 + nc));
        x = (dir[0] * C[o + 3] + dir[1] * C[o + 4] + dir[2] * C[o + 5]) * f;
        z = (dir[0] * C[o + 6] + dir[1] * C[o + 7] + dir[2] * C[o + 8]) * f;
        const u = x / D;
        const v = z / D;
        scale = 1 / (C[o + 10] * (1 + u * u + v * v));
      }
      const f0 = this.first[i];
      const n = this.count[i];
      let near = Infinity;
      let nearEdge = -1;
      let inside = false;
      for (let e = f0; e < f0 + n; e++) {
        const ax = E[e * 4];
        const az = E[e * 4 + 1];
        const bx = E[e * 4 + 2];
        const bz = E[e * 4 + 3];
        const ex = bx - ax;
        const ez = bz - az;
        const l2 = ex * ex + ez * ez;
        let t = l2 > 0 ? ((x - ax) * ex + (z - az) * ez) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = ax + ex * t - x;
        const dz = az + ez * t - z;
        const d = dx * dx + dz * dz;
        if (d < near) {
          near = d;
          nearEdge = e;
        }
        if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
      }
      const s = (inside ? -sqrt(near) : sqrt(near)) * scale;
      if (s < bestD) {
        bestD = s;
        bestBlock = i;
        bestEdge = nearEdge;
      }
    }
    if (bestBlock < 0 || bestD > REACH) return out;
    out.block = bestBlock;
    out.edge = bestEdge - this.first[bestBlock];
    out.distance = bestD;
    out.road = this.roads[bestEdge];
    out.pavement = this.pavements[bestEdge];
    return out;
  }
}
