/**
 * The landforms as one field: a spatial index answering "how high is the poured ground here" fast enough for every
 * `groundRadius` call, "how far is the nearest poured edge" for checks and placement, and the grading that shapes
 * the coarse terrain to fit under and round the concrete.
 */
import type { Vec3 } from '../../math';
import { smoothstep, clamp } from './plane';
import { besideLevel, EDGE, type EdgeHit, type Landform } from './types';

/**
 * How far past a landform's shaped band (shoulder + shapeWidth) its bank may still cut or fill the ground (metres): a
 * bank of 0.36 reaches about 6 m of cut or fill there. Where a bank has not met the natural ground by then, the ground
 * steps back to it: at 10 m that left a few cliffs (slopes over 40°) beside lanes on hillsides; 16 leaves none.
 */
const GRADE_REACH = 16;

/**
 * Metres over which a bank turns from the level shoulder to its full slope. A 20° bank starting at once is a 20°
 * crease, and src/skate/GEOMETRY.md 8 asks creases under 10°: eased over 3 m (two or three coarse triangles), each
 * coarse edge turns under 10°.
 */
const BANK_EASE = 3;

/** Cube-map cells per face edge of the index (about 2.5 to 3.6 m on these planets). */
const CELLS = 48;

/**
 * Metres the grading index floods past a landform's band: a cell's centre lies up to 2.6 m from anything in it, a
 * footprint cell's point up to 5 m from the footprint in it, and a cell labelled by a footprint cell other than the
 * nearest (the flood takes the label it reaches first) a few metres more.
 */
const FLOOD_MARGIN = 12;

/** The widest a cell gets (metres, with room to spare). */
const CELL_SPAN = 4;

let graph: { centres: Float64Array; near: Int32Array } | null = null;

/** Every cell's centre (unit) and its eight neighbours, across face edges too (built once). */
function cellGraph(): { centres: Float64Array; near: Int32Array } {
  if (graph) return graph;
  const n = 6 * CELLS * CELLS;
  const centres = new Float64Array(n * 3);
  const near = new Int32Array(n * 8);
  /** The cube point of face f at cell coordinates (i, j) (may lie past the face: cubeCell finds the face it is on). */
  const at = (f: number, i: number, j: number): Vec3 => {
    const u = ((i + 0.5) / CELLS) * 2 - 1;
    const v = ((j + 0.5) / CELLS) * 2 - 1;
    const s = f % 2 === 0 ? 1 : -1;
    return f < 2 ? [s, u, v] : f < 4 ? [u, s, v] : [u, v, s];
  };
  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < CELLS; i++) {
      for (let j = 0; j < CELLS; j++) {
        const c = (f * CELLS + i) * CELLS + j;
        const p = at(f, i, j);
        const l = Math.hypot(p[0], p[1], p[2]);
        centres[c * 3] = p[0] / l;
        centres[c * 3 + 1] = p[1] / l;
        centres[c * 3 + 2] = p[2] / l;
        let k = 0;
        for (let di = -1; di <= 1; di++) {
          for (let dj = -1; dj <= 1; dj++) {
            if (di === 0 && dj === 0) continue;
            const q = at(f, i + di, j + dj);
            // Past a face's edge the point leaves the cube's surface; along it, it lands on the neighbouring face.
            near[c * 8 + k++] = cubeCell(q[0], q[1], q[2]);
          }
        }
      }
    }
  }
  return (graph = { centres, near });
}

export function cubeCell(x: number, y: number, z: number, cells = CELLS): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  let face: number;
  let u: number;
  let v: number;
  if (ax >= ay && ax >= az) {
    face = x > 0 ? 0 : 1;
    u = y / ax;
    v = z / ax;
  } else if (ay >= az) {
    face = y > 0 ? 2 : 3;
    u = x / ay;
    v = z / ay;
  } else {
    face = z > 0 ? 4 : 5;
    u = x / az;
    v = y / az;
  }
  const i = Math.min(cells - 1, Math.floor(((u + 1) / 2) * cells));
  const j = Math.min(cells - 1, Math.floor(((v + 1) / 2) * cells));
  return (face * cells + i) * cells + j;
}

/** Per-cell triplet lists packed as a start per cell (in triplets) and one flat array. */
function pack(lists: (number[] | undefined)[]): [Int32Array, Int32Array] {
  const start = new Int32Array(lists.length + 1);
  let total = 0;
  for (let c = 0; c < lists.length; c++) {
    start[c] = total / 3;
    total += lists[c]?.length ?? 0;
  }
  start[lists.length] = total / 3;
  const items = new Int32Array(total);
  let at = 0;
  for (const list of lists) {
    if (!list) continue;
    items.set(list, at);
    at += list.length;
  }
  return [start, items];
}

/**
 * The one knot range a cell needs of a line-like landform: every knot whose footprint falls in the cell, two more
 * either way (a projection looks at the neighbouring segments). One range per landform and cell, never one per run:
 * two runs of the same ribbon each projected on their own fall back to a wrong knot and the highest wrong answer
 * wins. A closed ribbon's range may wrap (lo > hi: lo..n-1 then 0..hi), so the cells over its first knot see its last
 * ones too. A range wider than half the ribbon (a hairpin through one cell) is the whole ribbon.
 */
function knotRange(sorted: number[], lf: { n?: number; closed?: boolean }, pad = 2): [number, number] {
  const n = lf.n ?? 0;
  if (!lf.closed) {
    const lo = Math.max(0, sorted[0] - pad);
    const hi = Math.min(n - 1, sorted[sorted.length - 1] + pad);
    return hi - lo > n / 2 ? [-1, -1] : [lo, hi];
  }
  // The shortest circular arc holding them all: it starts after the widest gap between neighbours.
  let gap = sorted[0] + n - sorted[sorted.length - 1];
  let first = 0;
  for (let k = 1; k < sorted.length; k++) {
    if (sorted[k] - sorted[k - 1] > gap) {
      gap = sorted[k] - sorted[k - 1];
      first = k;
    }
  }
  const span = n - gap + 2 * pad;
  if (span > n / 2) return [-1, -1];
  const lo = (sorted[first] - pad + n) % n;
  const hi = (sorted[(first + sorted.length - 1) % sorted.length] + pad) % n;
  return [lo, hi];
}

export class LandformField {
  /**
   * Per cell, a range into `items`: triplets of (landform index, knot lo, knot hi), one per landform (lo > hi wraps
   * round a closed ribbon; -1, -1 for no hint).
   */
  private readonly start: Int32Array;
  private readonly items: Int32Array;
  private readonly hit: EdgeHit = { d: 0, r: 0, surface: 0, sink: 0, slope: 0, dip: 0, feather: 0 };
  private readonly caps: Float64Array;
  /**
   * The grading index: per cell, triplets as in `items` for every landform whose shaped ground (shoulder, shape width
   * and GRADE_REACH past its edge) may reach into the cell, in landform order. Grading a vertex asks only these, each
   * with its knot hint, instead of every landform with a projection over all its knots.
   */
  private readonly gStart: Int32Array;
  private readonly gItems: Int32Array;
  /** The metres past every landform's edge the grading index is complete for (the narrowest landform's band). */
  private readonly band: number;
  private readonly gdir: Vec3 = [0, 0, 0];
  /** Per landform, the cos of its cap grown by `grownFor` metres (distance queries past the band). */
  private grown: Float64Array;
  private grownFor = NaN;

  constructor(
    readonly landforms: readonly Landform[],
    readonly R: number,
  ) {
    const cells = 6 * CELLS * CELLS;
    // Per landform, its footprint cells: a point in each (where the grading index measures from) and its knots there.
    const seedsOf = landforms.map((lf) => {
      const at = new Map<number, number>();
      const seeds: { c: number; d: Vec3; knots: number[] }[] = [];
      lf.footprint(0.6, (d, knot) => {
        const c = cubeCell(d[0], d[1], d[2]);
        let k = at.get(c);
        if (k === undefined) {
          at.set(c, (k = seeds.length));
          seeds.push({ c, d: [d[0], d[1], d[2]], knots: [] });
        }
        const knots = seeds[k].knots;
        if (!knots.includes(knot)) knots.push(knot);
        // Wanted: a point in a cell with none yet (a landform may skip the rest only where it gives -1, see footprint).
      }, (d) => !at.has(cubeCell(d[0], d[1], d[2])));
      for (const sd of seeds) sd.knots.sort((x, y) => x - y);
      return seeds;
    });
    const lists: (number[] | undefined)[] = new Array(cells);
    landforms.forEach((lf, li) => {
      for (const { c, knots } of seedsOf[li]) {
        const list = lists[c] ?? (lists[c] = []);
        if (knots[0] < 0) list.push(li, -1, -1);
        else list.push(li, ...knotRange(knots, lf as { n?: number; closed?: boolean }));
      }
    });
    [this.start, this.items] = pack(lists);
    this.caps = new Float64Array(landforms.length * 4);
    this.grown = new Float64Array(landforms.length);
    landforms.forEach((lf, i) => {
      this.caps.set(lf.centre, i * 4);
      this.caps[i * 4 + 3] = Math.cos(Math.min(Math.PI, lf.reach));
    });

    // The grading index: each landform's footprint cells flooded outward over neighbouring cells, every cell
    // labelled with the nearest footprint cell found (its point and knots), as far as the landform's band reaches plus
    // margin for cells reached by a roundabout label (`FLOOD_MARGIN`). A cell then takes the knots of its own label and
    // its neighbours' labels: the edge nearest anything in it is among those knots, and the range stays a few knots
    // wide however far out the cell lies (a disc of every footprint cell in reach made ranges of 80 knots out there).
    const { centres, near } = cellGraph();
    const gLists: (number[] | undefined)[] = new Array(cells);
    const label = new Int32Array(cells);
    const dist = new Float64Array(cells);
    const stamp = new Int32Array(cells).fill(-1);
    const done = new Int32Array(cells).fill(-1);
    let band = Infinity;
    landforms.forEach((lf, li) => {
      const own = EDGE.shoulder + lf.shapeWidth + GRADE_REACH;
      band = Math.min(band, own);
      const cosRad = Math.cos((own + FLOOD_MARGIN) / R);
      const seeds = seedsOf[li];
      const queue: number[] = [];
      seeds.forEach(({ c }, k) => {
        label[c] = k;
        dist[c] = 1;
        stamp[c] = li;
        queue.push(c);
      });
      // Label-correcting flood (dist holds the cos to the label's point: larger is nearer).
      for (let qi = 0; qi < queue.length; qi++) {
        const c = queue[qi];
        const sd = seeds[label[c]].d;
        for (let k = 0; k < 8; k++) {
          const g = near[c * 8 + k];
          const cs = centres[g * 3] * sd[0] + centres[g * 3 + 1] * sd[1] + centres[g * 3 + 2] * sd[2];
          if (cs < cosRad || (stamp[g] === li && dist[g] >= cs)) continue;
          stamp[g] = li;
          dist[g] = cs;
          label[g] = label[c];
          queue.push(g);
        }
      }
      const rb = lf as { n?: number; closed?: boolean; length?: number };
      // Padded by a cell's width in knots too: the edge nearest a corner of a cell (past a ribbon's end, say) may lie
      // a cell's width along from the knots of the footprint cells labelling it, and inside a bend 15 m out knots metres
      // apart are within millimetres as near (a pad of 1 or 2.5 m changed the answer at a few dozen vertices a seed).
      const spacing = (rb.length ?? 1) / Math.max(1, rb.n ?? 1);
      const pad = 2 + Math.ceil(CELL_SPAN / spacing);
      // Each footprint cell's own knots as one range (unpadded; -1 where it holds a free end or the whole ribbon).
      const n = rb.n ?? 0;
      const lo0 = new Int32Array(seeds.length);
      const hi0 = new Int32Array(seeds.length);
      seeds.forEach(({ knots }, k) => {
        [lo0[k], hi0[k]] = knots[0] < 0 ? [-1, -1] : knotRange(knots, rb, 0);
      });
      for (const c of queue) {
        if (done[c] === li) continue;
        done[c] = li;
        // The labels' ranges joined: on a closed ribbon each is unwrapped next to the first (they are all short).
        let lo = Infinity;
        let hi = -Infinity;
        let base = -1;
        let free = false;
        for (let k = -1; k < 8; k++) {
          const g = k < 0 ? c : near[c * 8 + k];
          if (stamp[g] !== li) continue;
          const sl = lo0[label[g]];
          if (sl < 0) {
            free = true;
            break;
          }
          const len = rb.closed ? (((hi0[label[g]] - sl) % n) + n) % n : hi0[label[g]] - sl;
          let u = sl;
          if (rb.closed) {
            if (base < 0) base = sl;
            u = base + ((((sl - base) % n) + n + Math.floor(n / 2)) % n) - Math.floor(n / 2);
          }
          lo = Math.min(lo, u);
          hi = Math.max(hi, u + len);
        }
        const list = gLists[c] ?? (gLists[c] = []);
        if (free) list.push(li, -1, -1);
        else if (!rb.closed) {
          lo = Math.max(0, lo - pad);
          // (However wide: an open ribbon's range never wraps, and a short lane's whole length is still cheaper
          // through a hint than through its blocks.)
          list.push(li, lo, Math.min(n - 1, hi + pad));
        } else {
          lo -= pad;
          hi += pad;
          if (hi - lo > n / 2) list.push(li, -1, -1);
          else list.push(li, ((lo % n) + n) % n, ((hi % n) + n) % n);
        }
      }
    });
    this.band = band;
    [this.gStart, this.gItems] = pack(gLists);
  }

  /** The poured surface's radius (metres) under a unit direction, or NaN where nothing is poured. */
  surface(dir: Vec3): number {
    const c = cubeCell(dir[0], dir[1], dir[2]);
    const a = this.start[c];
    const b = this.start[c + 1];
    if (a === b) return NaN;
    let best = NaN;
    for (let k = a; k < b; k++) {
      const lf = this.landforms[this.items[k * 3]];
      const r = lf.surface(dir, this.items[k * 3 + 1], this.items[k * 3 + 2]);
      // NaN never compares, so the first number found wins over NaN and a higher one over that.
      if (r > best || (Number.isNaN(best) && !Number.isNaN(r))) best = r;
    }
    return best;
  }

  /** True when the cell under `dir` holds any poured ground (a cheap first look). */
  mayBePoured(dir: Vec3): boolean {
    const c = cubeCell(dir[0], dir[1], dir[2]);
    return this.start[c] !== this.start[c + 1];
  }

  /**
   * Metres from `dir` to the nearest poured edge along the ground: negative on poured ground, Infinity when nothing
   * poured is within `max` metres (the search stops there).
   */
  distance(dir: Vec3, max = 30): number {
    let best = Infinity;
    const L = this.landforms;
    if (max <= this.band) {
      // Every edge within the band is in the grading index of the cell, with its knot hint.
      const c = cubeCell(dir[0], dir[1], dir[2]);
      const G = this.gItems;
      for (let k = this.gStart[c]; k < this.gStart[c + 1]; k++) {
        if (!L[G[k * 3]].edge(dir, this.hit, G[k * 3 + 1], G[k * 3 + 2])) continue;
        if (this.hit.d < best) best = this.hit.d;
      }
      return best <= max ? best : Infinity;
    }
    if (this.grownFor !== max) {
      // Callers ask with the same few reaches over and over: the grown caps are worked out once per reach.
      for (let i = 0; i < L.length; i++) this.grown[i] = Math.cos(Math.min(Math.PI, L[i].reach + max / this.R));
      this.grownFor = max;
    }
    for (let i = 0; i < L.length; i++) {
      const cd = this.caps[i * 4] * dir[0] + this.caps[i * 4 + 1] * dir[1] + this.caps[i * 4 + 2] * dir[2];
      if (cd < this.grown[i]) continue;
      if (!L[i].edge(dir, this.hit)) continue;
      if (this.hit.d < best) best = this.hit.d;
    }
    return best <= max ? best : Infinity;
  }

  /** The landform whose poured ground is under `dir` (the highest one there), or null. */
  landformAt(dir: Vec3): Landform | null {
    const c = cubeCell(dir[0], dir[1], dir[2]);
    let best: Landform | null = null;
    let bestR = -Infinity;
    for (let k = this.start[c]; k < this.start[c + 1]; k++) {
      const lf = this.landforms[this.items[k * 3]];
      const r = lf.surface(dir, this.items[k * 3 + 1], this.items[k * 3 + 2]);
      if (r > bestR) {
        bestR = r;
        best = lf;
      }
    }
    return best;
  }

  /**
   * Grades the coarse terrain: returns new vertex radii (metres) for the mesh's unit directions and natural radii.
   * Under poured ground the coarse ground sinks out of sight; beside it, it lies just under the edge for a shoulder,
   * is shaped toward the edge's level over the landform's shape width, and never banks steeper than its `bank`.
   * `shaped` gets 1 where the ground was poured over or moved by more than 5 cm.
   */
  grade(dirs: Float32Array, natural: Float64Array, shaped: Uint8Array): Float64Array {
    const V = natural.length;
    const out = new Float64Array(V);
    const L = this.landforms;
    // Reused hit records (a fresh one per hit was a tenth of the grading, in the collector).
    const pool: { d: number; r: number; slope: number; dip: number; feather: number; lf: Landform }[] = [];
    const hits: typeof pool = [];
    const h = this.hit;
    const G = this.gItems;
    const dir = this.gdir;
    for (let v = 0; v < V; v++) {
      dir[0] = dirs[v * 3];
      dir[1] = dirs[v * 3 + 1];
      dir[2] = dirs[v * 3 + 2];
      const N = natural[v];
      hits.length = 0;
      let inside = -Infinity;
      const c = cubeCell(dir[0], dir[1], dir[2]);
      for (let k = this.gStart[c]; k < this.gStart[c + 1]; k++) {
        const i = G[k * 3];
        // (Only ribbons set the feather: the record is shared, so no other landform's edge reads the last one's.)
        h.feather = 0;
        if (!L[i].edge(dir, h, G[k * 3 + 1], G[k * 3 + 2])) continue;
        if (h.d > EDGE.shoulder + L[i].shapeWidth + GRADE_REACH) continue;
        if (h.d < 0) inside = Math.max(inside, h.surface - h.sink);
        else {
          const x = pool[hits.length] ?? (pool[hits.length] = { d: 0, r: 0, slope: 0, dip: 0, feather: 0, lf: L[i] });
          x.d = h.d;
          x.r = h.r;
          x.slope = h.slope ?? 0;
          x.dip = h.dip ?? 0;
          x.feather = h.feather ?? 0;
          x.lf = L[i];
          hits.push(x);
        }
      }
      let T = N;
      if (inside > -Infinity) T = inside;
      else if (hits.length) {
        // Farthest first, so the nearest landform has the last word.
        hits.sort((a, b) => b.d - a.d);
        for (const x of hits) {
          const level = besideLevel(x.r, x.slope, x.d, x.dip, x.feather);
          // Past a feather the ground stays level for half a shoulder past its foot before a bank starts: a bank from
          // 1.3 m fell away right at the foot, a convex crease of up to 0.22 per m on 29 stretches of seeds 1-40 (a whole
          // shoulder took seed 1's shaped share to 0.951, past the 0.95 landforms.test.ts allows).
          const dd = Math.max(0, x.d - Math.max(EDGE.shoulder, x.feather + EDGE.shoulder / 2));
          const pulled = level + (T - level) * smoothstep(0, x.lf.shapeWidth, dd);
          const lim = x.lf.bank * (dd < BANK_EASE ? (dd * dd) / (2 * BANK_EASE) : dd - BANK_EASE / 2);
          T = clamp(pulled, level - lim, level + lim);
        }
        // Within any edge's feather and shoulder the ground stays under it, whichever edge had the last word: where two
        // meet (a junction) the nearer one's level stood 2 cm over the other's concrete.
        for (const x of hits) if (x.d < x.feather + EDGE.shoulder) T = Math.min(T, besideLevel(x.r, x.slope, x.d, x.dip, x.feather));
      }
      out[v] = T;
      shaped[v] = inside > -Infinity || Math.abs(T - N) > 0.05 ? 1 : 0;
    }
    return out;
  }
}
