/**
 * The landforms as one field: a spatial index answering "how high is the poured ground here" fast enough for every
 * `groundRadius` call, "how far is the nearest poured edge" for checks and placement, and the grading that shapes
 * the coarse terrain to fit under and round the concrete.
 */
import type { Vec3 } from '../../math';
import { smoothstep, clamp } from './plane';
import { EDGE, type EdgeHit, type Landform } from './types';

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

export class LandformField {
  /** Per cell, a range into `items`: triplets of (landform index, knot lo, knot hi). */
  private readonly start: Int32Array;
  private readonly items: Int32Array;
  private readonly hit: EdgeHit = { d: 0, r: 0, surface: 0, sink: 0 };
  private readonly caps: Float64Array;
  /** Per landform, the cap within which it shapes the ground (cos). */
  private readonly gradeCaps: Float64Array;

  constructor(
    readonly landforms: readonly Landform[],
    readonly R: number,
  ) {
    const per = new Map<number, Map<number, Set<number>>>();
    landforms.forEach((lf, li) => {
      lf.footprint(0.6, (d, knot) => {
        const c = cubeCell(d[0], d[1], d[2]);
        let m = per.get(c);
        if (!m) per.set(c, (m = new Map()));
        let s = m.get(li);
        if (!s) m.set(li, (s = new Set()));
        s.add(knot);
      });
    });
    const cells = 6 * CELLS * CELLS;
    const start = new Int32Array(cells + 1);
    const items: number[] = [];
    for (let c = 0; c < cells; c++) {
      start[c] = items.length / 3;
      const m = per.get(c);
      if (!m) continue;
      for (const [li, knots] of m) {
        const list = [...knots].sort((a, b) => a - b);
        if (list[0] < 0) {
          items.push(li, -1, -1);
          continue;
        }
        // Contiguous runs (small gaps bridged) become one item each.
        let lo = list[0];
        let prev = lo;
        for (let k = 1; k <= list.length; k++) {
          const v = k < list.length ? list[k] : Infinity;
          if (v - prev > 3) {
            items.push(li, Math.max(0, lo - 2), prev + 2);
            lo = v;
          }
          prev = v;
        }
      }
    }
    start[cells] = items.length / 3;
    this.start = start;
    this.items = Int32Array.from(items);
    this.caps = new Float64Array(landforms.length * 4);
    this.gradeCaps = new Float64Array(landforms.length);
    landforms.forEach((lf, i) => {
      this.caps.set(lf.centre, i * 4);
      this.caps[i * 4 + 3] = Math.cos(Math.min(Math.PI, lf.reach));
      this.gradeCaps[i] = Math.cos(Math.min(Math.PI, lf.reach - (25 - GRADE_REACH) / R));
    });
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
    const reach = max / this.R;
    for (let i = 0; i < L.length; i++) {
      const cd = this.caps[i * 4] * dir[0] + this.caps[i * 4 + 1] * dir[1] + this.caps[i * 4 + 2] * dir[2];
      if (cd < Math.cos(Math.min(Math.PI, Math.acos(this.caps[i * 4 + 3]) + reach))) continue;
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
    const hits: { d: number; r: number; lf: Landform }[] = [];
    const h = this.hit;
    for (let v = 0; v < V; v++) {
      const dir: Vec3 = [dirs[v * 3], dirs[v * 3 + 1], dirs[v * 3 + 2]];
      const N = natural[v];
      hits.length = 0;
      let inside = -Infinity;
      for (let i = 0; i < L.length; i++) {
        const cd = this.caps[i * 4] * dir[0] + this.caps[i * 4 + 1] * dir[1] + this.caps[i * 4 + 2] * dir[2];
        // The caps reach 25 m past the shaped ground (for distance queries); grading needs GRADE_REACH past it.
        if (cd < this.gradeCaps[i]) continue;
        if (!L[i].edge(dir, h)) continue;
        if (h.d > EDGE.shoulder + L[i].shapeWidth + GRADE_REACH) continue;
        if (h.d < 0) inside = Math.max(inside, h.surface - h.sink);
        else hits.push({ d: h.d, r: h.r, lf: L[i] });
      }
      let T = N;
      if (inside > -Infinity) T = inside;
      else if (hits.length) {
        // Farthest first, so the nearest landform has the last word.
        hits.sort((a, b) => b.d - a.d);
        for (const x of hits) {
          const level = x.r - EDGE.grassDrop;
          const dd = Math.max(0, x.d - EDGE.shoulder);
          const pulled = level + (T - level) * smoothstep(0, x.lf.shapeWidth, dd);
          const lim = x.lf.bank * (dd < BANK_EASE ? (dd * dd) / (2 * BANK_EASE) : dd - BANK_EASE / 2);
          T = clamp(pulled, level - lim, level + lim);
        }
      }
      out[v] = T;
      shaped[v] = inside > -Infinity || Math.abs(T - N) > 0.05 ? 1 : 0;
    }
    return out;
  }
}
