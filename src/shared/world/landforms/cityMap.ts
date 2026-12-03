/**
 * The city plan as the poured ground needs it, sphere-native: block outlines as unit directions, the city's outer
 * boundary as a signed distance for a direction, and the plan's point query for a direction. This is the only file of
 * the landforms that reads the plan's chart (x, z): when the plan's contract changes (a chart per neighbourhood, a
 * query taking a direction), this adapter changes and nothing else.
 */
import type { Vec3 } from '../../math';
import { CityIndex, cellChart, newHit, type BlockUse, type CityFrame, type CityHit, type CityPlan } from '../city/sphere';
import { polarDir, polarOf } from '../city/sphere/frame';

/** A block as directions: its outline densified so great-circle pieces follow the plan's edges within millimetres. */
export interface CityMapBlock {
  use: BlockUse;
  /** Index into the plan's districts. */
  district: number;
  /** Ground radius (metres from the planet's centre). */
  level: number;
  /** Points of the outline (unit directions), in order; piece k runs from point k to point k + 1 (closed). */
  ring: Vec3[];
  /** Per piece: the plan edge it belongs to. */
  pieceEdge: number[];
  /** Per plan edge: the road it faces (-1 none) and its pavement (true metres). */
  roads: number[];
  pavements: number[];
}

/** Where a direction is against the city's outer boundary. */
export interface Boundary {
  /** True metres outside the boundary along the ground (negative inside). */
  d: number;
  /** The sea lies beyond the boundary there (a sea wall), rather than natural ground (a bank). */
  shore: boolean;
  /**
   * Metres (along the ground, round the centre) from the nearest place the outline turns from shore to inland, positive
   * on the shore's side: `shore` is `side > 0`, and a mesh cuts along `side = 0`.
   */
  side: number;
}

/**
 * Longest great-circle piece of an outline (true metres): a straight chart edge is a slightly curved line on the
 * planet (about 0.6 m off a 40 m chord at the city's rim on these planets); pieces of 3 m stay within 4 mm of it.
 */
const PIECE = 3;

export class CityMap {
  readonly plan: CityPlan;
  /** The city ground's level and the radius its true metres are measured at. */
  readonly level: number;
  readonly metresRadius: number;
  /** A cap holding the city: its centre (unit) and the angle to the farthest outline point. */
  readonly centre: Vec3;
  readonly reach: number;
  readonly blocks: CityMapBlock[];
  private readonly frame: CityFrame;
  private readonly index: CityIndex;
  private readonly polar: [number, number] = [0, 0];
  /** True metres from the centre to the outline per bearing sample. */
  private readonly radii: Float64Array;
  private readonly shore: Uint8Array;
  /** Holes cut in the city's ground (the park's mound), each a signed distance out of it. */
  private holes: readonly { holeDistance(dir: Vec3): number }[] = [];

  constructor(plan: CityPlan) {
    this.plan = plan;
    this.frame = plan.frame;
    this.index = new CityIndex(plan);
    this.level = plan.level;
    this.metresRadius = plan.level;
    this.centre = [plan.frame.centre[0], plan.frame.centre[1], plan.frame.centre[2]];
    this.radii = Float64Array.from(plan.outline.reach);
    this.shore = Uint8Array.from(plan.outline.shore);
    let far = 0;
    for (let i = 0; i < this.radii.length; i++) far = Math.max(far, this.radii[i]);
    this.reach = Math.min(Math.PI, far / this.level);
    const charts = new Map<number, ReturnType<typeof cellChart>>();
    this.blocks = plan.blocks.map((b) => {
      let ch = charts.get(b.cell);
      if (!ch) charts.set(b.cell, (ch = cellChart(plan, b.cell)));
      const ring: Vec3[] = [];
      const pieceEdge: number[] = [];
      const n = b.outline.length / 2;
      for (let k = 0; k < n; k++) {
        const ax = b.outline[k * 2];
        const az = b.outline[k * 2 + 1];
        const bx = b.outline[((k + 1) % n) * 2];
        const bz = b.outline[((k + 1) % n) * 2 + 1];
        const len = Math.hypot(bx - ax, bz - az) * ch.scaleAt((ax + bx) / 2, (az + bz) / 2);
        const m = Math.max(1, Math.ceil(len / PIECE));
        for (let j = 0; j < m; j++) {
          ring.push(ch.toDir(ax + ((bx - ax) * j) / m, az + ((bz - az) * j) / m));
          pieceEdge.push(k);
        }
      }
      return { use: b.use, district: b.district, level: b.level, ring, pieceEdge, roads: b.roads.slice(), pavements: b.pavements.slice() };
    });
  }

  /** The city's outer boundary against `dir` (unit), into `out`. Allocation-free. */
  boundary(dir: Vec3, out: Boundary): Boundary {
    const pl = polarOf(this.frame, this.level, dir, this.polar);
    const r = pl[0];
    const n = this.radii.length;
    const f = (pl[1] / (2 * Math.PI)) * n;
    const i = Math.floor(f) % n;
    const j = (i + 1) % n;
    const u = f - Math.floor(f);
    const R0 = this.radii[i];
    const R1 = this.radii[j];
    const Rb = R0 + (R1 - R0) * u;
    // Distance off a curve r = R(θ) (true metres): the radial gap times the cosine of the curve's slant to the circle
    // (the circle round the centre at r is 2π·level·sin(r / level) long, not 2π·r).
    const circ = this.level * Math.sin(Math.min(Math.PI / 2, r / this.level)) || 1e-6;
    const dR = (R1 - R0) * (n / (2 * Math.PI));
    const slant = Math.sqrt(1 + (dR / circ) ** 2);
    out.d = (r - Rb) / slant;
    // The nearest switch between shore and inland within two samples either way (at a midpoint between samples).
    const fl = Math.floor(f);
    const own = (u < 0.5 ? this.shore[i] : this.shore[j]) === 1;
    let best = Infinity;
    for (let k = fl - 2; k <= fl + 2; k++) {
      const a = ((k % n) + n) % n;
      const b = (a + 1) % n;
      if (this.shore[a] === this.shore[b]) continue;
      const g = Math.abs(f - (k + 0.5));
      if (g < Math.abs(best)) best = g;
    }
    const metres = Number.isFinite(best) ? best * ((2 * Math.PI) / n) * circ : 1000;
    out.side = own ? metres : -metres;
    out.shore = own;
    // A hole counts as outside, inland: its edge is poured like the outline's (a feather down under the mound).
    for (let h = 0; h < this.holes.length; h++) {
      const hd = -this.holes[h].holeDistance(dir);
      if (hd > out.d) {
        out.d = hd;
        out.shore = false;
        out.side = -1000;
      }
    }
    return out;
  }

  /**
   * Cuts holes in the city's ground: where something poured over it stands high (the park's mound), the street ends in
   * its feather under it, and `boundary` counts the hole as outside (inland).
   */
  setHoles(holes: readonly { holeDistance(dir: Vec3): number }[]): void {
    this.holes = holes.slice();
  }

  /**
   * Points along the outer boundary (unit directions) about `spacing` true metres apart, and the true metres from the
   * centre to its nearest point: what the other planners keep clear of.
   */
  outlineDirs(spacing: number): { dirs: Vec3[]; inner: number } {
    const n = this.radii.length;
    const dirs: Vec3[] = [];
    let inner = Infinity;
    for (let i = 0; i < n; i++) {
      const r0 = this.radii[i];
      const r1 = this.radii[(i + 1) % n];
      inner = Math.min(inner, r0);
      const len = this.level * Math.sin(Math.min(Math.PI / 2, Math.max(r0, r1) / this.level)) * ((2 * Math.PI) / n);
      const m = Math.max(1, Math.ceil(len / spacing));
      for (let j = 0; j < m; j++) dirs.push(polarDir(this.frame, this.level, r0 + (r1 - r0) * (j / m), ((2 * Math.PI) / n) * (i + j / m)));
    }
    return { dirs, inner };
  }

  /** The plan's own point query for a direction (block, edge, signed true metres, road, pavement). */
  hit(dir: Vec3, out: CityHit = newHit()): CityHit {
    return this.index.query(dir, out);
  }
}
