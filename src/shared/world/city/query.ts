/**
 * The point query: for a chart point, the nearest block, its nearest edge, and the signed distance to the block's
 * outline in true metres (negative inside). With that edge's pavement width it is enough to pour a street: inside a
 * block is pavement level (or the median's, the quay's...), from 0 to `pavement` metres out is pavement, then the
 * kerb, then carriageway. Corners round themselves, because the distance to a corner is round.
 *
 * A grid index over the chart lists, per cell, the blocks within `REACH` of it; a query checks those and nothing else,
 * and allocates nothing. Beyond `REACH` of every block (out in the countryside) the answer is block -1, +Infinity.
 */
import { cityChart } from './chart';
import type { CityChart, CityPlan } from './types';

/** Chart metres: farther than this from every block is not in town (wider than any road and junction). */
export const REACH = 16;
const CELL = 4;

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
  private readonly chart: CityChart;
  /** Per edge: ax, az, bx, bz. */
  private readonly edges: Float64Array;
  /** Per block: its first edge and edge count. */
  private readonly first: Int32Array;
  private readonly count: Int32Array;
  private readonly roads: Int32Array;
  private readonly pavements: Float64Array;
  private readonly x0: number;
  private readonly z0: number;
  private readonly nx: number;
  private readonly nz: number;
  private readonly cellStart: Int32Array;
  private readonly cellItems: Int32Array;

  constructor(plan: Pick<CityPlan, 'chart' | 'blocks'>) {
    this.chart = cityChart(plan.chart);
    const blocks = plan.blocks;
    let total = 0;
    for (const b of blocks) total += b.outline.length / 2;
    this.edges = new Float64Array(total * 4);
    this.roads = new Int32Array(total);
    this.pavements = new Float64Array(total);
    this.first = new Int32Array(blocks.length);
    this.count = new Int32Array(blocks.length);
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    const boxes: number[] = [];
    let e = 0;
    blocks.forEach((b, i) => {
      const n = b.outline.length / 2;
      this.first[i] = e;
      this.count[i] = n;
      let bx0 = Infinity;
      let bz0 = Infinity;
      let bx1 = -Infinity;
      let bz1 = -Infinity;
      for (let k = 0; k < n; k++) {
        const j = (k + 1) % n;
        const ax = b.outline[k * 2];
        const az = b.outline[k * 2 + 1];
        this.edges[e * 4] = ax;
        this.edges[e * 4 + 1] = az;
        this.edges[e * 4 + 2] = b.outline[j * 2];
        this.edges[e * 4 + 3] = b.outline[j * 2 + 1];
        this.roads[e] = b.roads[k];
        this.pavements[e] = b.pavements[k];
        e++;
        bx0 = Math.min(bx0, ax);
        bz0 = Math.min(bz0, az);
        bx1 = Math.max(bx1, ax);
        bz1 = Math.max(bz1, az);
      }
      boxes.push(bx0, bz0, bx1, bz1);
      minX = Math.min(minX, bx0);
      minZ = Math.min(minZ, bz0);
      maxX = Math.max(maxX, bx1);
      maxZ = Math.max(maxZ, bz1);
    });
    this.x0 = Math.floor((minX - REACH) / CELL) * CELL;
    this.z0 = Math.floor((minZ - REACH) / CELL) * CELL;
    this.nx = Math.max(1, Math.ceil((maxX + REACH - this.x0) / CELL));
    this.nz = Math.max(1, Math.ceil((maxZ + REACH - this.z0) / CELL));
    // Per cell, the blocks whose outline comes within REACH of the cell (box test, then the outline itself).
    const lists: number[][] = [];
    for (let c = 0; c < this.nx * this.nz; c++) lists.push([]);
    blocks.forEach((_b, i) => {
      const [bx0, bz0, bx1, bz1] = boxes.slice(i * 4, i * 4 + 4);
      const cx0 = Math.max(0, Math.floor((bx0 - REACH - this.x0) / CELL));
      const cz0 = Math.max(0, Math.floor((bz0 - REACH - this.z0) / CELL));
      const cx1 = Math.min(this.nx - 1, Math.floor((bx1 + REACH - this.x0) / CELL));
      const cz1 = Math.min(this.nz - 1, Math.floor((bz1 + REACH - this.z0) / CELL));
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          // The cell's middle within REACH plus half its diagonal of the outline (or inside it).
          const mx = this.x0 + (cx + 0.5) * CELL;
          const mz = this.z0 + (cz + 0.5) * CELL;
          const d = this.signed(i, mx, mz);
          if (d <= REACH + CELL * 0.7072) lists[cz * this.nx + cx].push(i);
        }
      }
    });
    this.cellStart = new Int32Array(lists.length + 1);
    let items = 0;
    for (let c = 0; c < lists.length; c++) {
      this.cellStart[c] = items;
      items += lists[c].length;
    }
    this.cellStart[lists.length] = items;
    this.cellItems = new Int32Array(items);
    let k = 0;
    for (const l of lists) for (const v of l) this.cellItems[k++] = v;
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

  /** The nearest block to chart (x, z), written into `out`. */
  query(x: number, z: number, out: CityHit): CityHit {
    out.block = -1;
    out.edge = -1;
    out.distance = Infinity;
    out.road = -1;
    out.pavement = 0;
    const cx = Math.floor((x - this.x0) / CELL);
    const cz = Math.floor((z - this.z0) / CELL);
    if (cx < 0 || cz < 0 || cx >= this.nx || cz >= this.nz) return out;
    const c = cz * this.nx + cx;
    const E = this.edges;
    let bestD = Infinity;
    let bestBlock = -1;
    let bestEdge = -1;
    for (let k = this.cellStart[c]; k < this.cellStart[c + 1]; k++) {
      const i = this.cellItems[k];
      const f = this.first[i];
      const n = this.count[i];
      let near = Infinity;
      let nearEdge = -1;
      let inside = false;
      for (let e = f; e < f + n; e++) {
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
      const s = inside ? -Math.sqrt(near) : Math.sqrt(near);
      if (s < bestD) {
        bestD = s;
        bestBlock = i;
        bestEdge = nearEdge;
      }
    }
    if (bestBlock < 0 || bestD > REACH) return out;
    out.block = bestBlock;
    out.edge = bestEdge - this.first[bestBlock];
    out.distance = bestD * this.chart.scaleAt(x, z);
    out.road = this.roads[bestEdge];
    out.pavement = this.pavements[bestEdge];
    return out;
  }
}
