/**
 * Where enemies may walk, and the way to the nearest player round the buildings.
 *
 * `WalkGrid`: the planet's surface in cells of about `CELL_METRES` (an equiangular cube-sphere: six faces of n × n
 * cells, near-square everywhere), each walkable or not, and its eight neighbours (across the cube's edges too). A cell
 * is walkable when its middle is: dry ground of the main landmass or poured concrete (the room's rule), and no lot
 * within the grid's margin. The room keeps two per world, one per walker size (a grub's margin and a brute's): a
 * brute is never led down an alley it does not fit. Built once per world, as the room makes it or during the results.
 * Its last stage labels the parts walkers can walk between: the largest is the town's streets and the land round them,
 * and enemies spawn on it (or wherever the field reaches someone), not in a closed yard, wherever the skaters are.
 *
 * `WalkField`: the path distance from every walkable cell to the nearest player, over walkable cells (8-connected,
 * costs 2 and 3: a cell straight, a cell diagonally), by Dial's bucket queue from all players at once. One field
 * serves every enemy: each steps toward its lowest neighbour, so it walks round a row of buildings to whoever is
 * nearest by the streets. Rebuilt when a player has moved `WALK.rebuildMetres` from where the field last saw them (or
 * one came or went), at most every `WALK.rebuildSeconds`. Cells no player can reach keep `UNREACHED`.
 *
 * A player on a cell no walker stands on (a pavement by a wall, a lot's forecourt, the shallows, the air over a roof)
 * seeds the field from the walkable cells nearest them instead: a search out through unwalkable cells, at most
 * `WALK.seekMetres`, takes every walkable cell within `WALK.seekSlack` of the nearest one (and of the nearest on the
 * largest part, when the nearest is a closed yard), each at its distance from the player. So every enemy walks to the
 * edge of where it can stand, as near as it can get. A player with no walkable cell that near seeds nothing.
 *
 * No allocation per tick: the queue and the distances are typed arrays kept between builds.
 */
import { tangentToward, type Vec3 } from '../math';

export const WALK = {
  /** Metres: the grid's cell, about (the cube-sphere's cells vary by a few per cent). */
  cellMetres: 1.5,
  /** Metres: a cell is not walkable with a lot this close to its middle (a grub's radius and a little). */
  margin: 0.6,
  /** Metres a player moves before the field is rebuilt. */
  rebuildMetres: 3,
  /** Seconds: the field is rebuilt at most this often. */
  rebuildSeconds: 0.25,
  /** Path metres: past this the field stops (enemies farther off walk straight at the nearest player). */
  reach: 300,
  /** Metres: how far from a player on an unwalkable cell the field looks for walkable ones to start from. */
  seekMetres: 30,
  /** Metres: walkable cells this much farther than the nearest also start the field (round a small building). */
  seekSlack: 3,
};

/** A cell's distance before any player reaches it. */
export const UNREACHED = 0xffff;

/** What the grid asks of the world. */
export interface WalkWorld {
  readonly radius: number;
  /** The room's rule for where a walker may stand, lots aside. */
  standable(dir: Vec3): boolean;
  lotAt(dir: Vec3, margin?: number): unknown;
}

/** The cube's faces: the axis each faces along (0 x, 1 y, 2 z), its sign, and the axes of its u and v. */
const FACES: ReadonlyArray<{ axis: number; sign: number; u: number; v: number }> = [
  { axis: 0, sign: 1, u: 1, v: 2 },
  { axis: 0, sign: -1, u: 1, v: 2 },
  { axis: 1, sign: 1, u: 2, v: 0 },
  { axis: 1, sign: -1, u: 2, v: 0 },
  { axis: 2, sign: 1, u: 0, v: 1 },
  { axis: 2, sign: -1, u: 0, v: 1 },
];
const STEPS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
/** Neighbour slots 0-3 are straight steps (cost 2), 4-7 diagonal (cost 3: √2 ≈ 1.5). */
const QUARTER = Math.PI / 4;

export class WalkGrid {
  /** Cells along a face's edge. */
  readonly n: number;
  readonly count: number;
  /** 1: a walker may stand on the cell's middle, lots aside (the world's rule); shared with grids made from this one. */
  readonly land: Uint8Array;
  /** 1: walkable (land, and no lot within `margin` metres of the middle). */
  readonly walk: Uint8Array;
  /** 8 per cell: the neighbours' indices (straight ones first, then diagonals), -1 for none. */
  readonly nb: Int32Array;
  /** Per cell: bit k set when a walker may step to neighbour k (it is walkable and, diagonally, no corner is cut). */
  readonly open: Uint8Array;
  /** Metres per distance unit (half a cell). */
  readonly unit: number;
  /** Per walkable cell: which part it is in (cells a walker can walk between), -1 for none; `main` is the largest. */
  readonly part: Int32Array;
  main = -1;
  /** Milliseconds the build has taken so far, summed over its slices, and the slices it took. */
  ms = 0;
  slices = 0;
  private readonly dirs: Float32Array;
  /** The build's place: its stage (0 the cells, 1 the neighbours, 2 the open steps, 3 the parts, 4 done) and the next cell. */
  private stage = 0;
  private next = 0;
  /** The parts' flood (stage 3): its queue, the part it fills and the largest so far. */
  private readonly queue: Int32Array;
  private head = 0;
  private tail = 0;
  private parts = 0;
  private mainSize = 0;
  private readonly tmp: Vec3 = [0, 0, 0];

  /**
   * Only allocates: `build` does the work, in slices if asked. `margin`: metres a cell's middle stays off the lots (the
   * walker's radius and a little). `base`: a grid of the same world to take the cells, the neighbours and the land from
   * (only the lots are looked at again); it must be ready before this one builds.
   */
  constructor(
    readonly world: WalkWorld,
    readonly margin = WALK.margin,
    private readonly base: WalkGrid | null = null,
  ) {
    const R = world.radius;
    this.n = base ? base.n : Math.max(8, Math.ceil(((Math.PI / 2) * R) / WALK.cellMetres));
    this.unit = ((Math.PI / 2) * R) / this.n / 2;
    this.count = 6 * this.n * this.n;
    this.walk = new Uint8Array(this.count);
    this.nb = base ? base.nb : new Int32Array(this.count * 8);
    this.dirs = base ? base.dirs : new Float32Array(this.count * 3);
    this.land = base ? base.land : new Uint8Array(this.count);
    this.open = new Uint8Array(this.count);
    this.part = new Int32Array(this.count).fill(-1);
    this.queue = new Int32Array(this.count);
  }

  get ready(): boolean {
    return this.stage === 4;
  }

  /** Whether a cell is walkable and on the largest part (the town's streets and the land round them). */
  joined(c: number): boolean {
    return this.walk[c] === 1 && this.part[c] === this.main;
  }

  /** Whether a walker at `dir` is on the largest part: its cell is, or (a cell by a wall) a neighbour is. Once `ready`. */
  reaches(dir: Vec3): boolean {
    const c = this.cellOf(dir);
    if (this.joined(c)) return true;
    if (this.walk[c]) return false;
    for (let k = 0; k < 8; k++) {
      const m = this.nb[c * 8 + k];
      if (m >= 0 && this.joined(m)) return true;
    }
    return false;
  }

  /**
   * Builds on for `budget` cells of work (a cell of the first stage counts five) (Infinity: to the end); returns whether it is done. Spread over ticks this
   * keeps a room's tick short (the whole of the largest planet's grid is a tenth of a second or more). Counted in
   * cells, not milliseconds, so a room plays the same on a busy machine as on an idle one.
   */
  build(budget = Infinity): boolean {
    if (this.stage === 4) return true;
    if (this.base && !this.base.build(budget)) return false;
    const t0 = performance.now();
    let left = budget;
    const n = this.n;
    const d = this.tmp;
    const CHUNK = 512;
    while (this.stage < 4 && left > 0) {
      if (this.stage === 3) {
        left = this.flood(left);
        continue;
      }
      // A cell of the first stage asks the world where a walker may stand: about five times the work of the others.
      const weight = this.stage === 0 && !this.base ? 5 : 1;
      const stop = Math.min(this.count, this.next + Math.min(CHUNK, Math.ceil(left / weight)));
      left -= (stop - this.next) * weight;
      if (this.stage === 0) {
        for (let c = this.next; c < stop; c++) {
          if (this.base) {
            if (this.land[c]) this.walk[c] = this.world.lotAt(this.centre(c, d), this.margin) ? 0 : 1;
            continue;
          }
          const f = Math.floor(c / (n * n));
          const r = c - f * n * n;
          const i = Math.floor(r / n);
          this.faceDir(f, i, r - i * n, d);
          this.dirs[c * 3] = d[0];
          this.dirs[c * 3 + 1] = d[1];
          this.dirs[c * 3 + 2] = d[2];
          this.land[c] = this.world.standable(d) ? 1 : 0;
          this.walk[c] = this.land[c] && !this.world.lotAt(d, this.margin) ? 1 : 0;
        }
      } else if (this.stage === 1) {
        for (let c = this.next; c < stop && !this.base; c++) {
          const f = Math.floor(c / (n * n));
          const r = c - f * n * n;
          const i = Math.floor(r / n);
          const j = r - i * n;
          for (let k = 0; k < 8; k++) {
            const a = i + STEPS[k][0];
            const b = j + STEPS[k][1];
            let m: number;
            if (a >= 0 && a < n && b >= 0 && b < n) m = f * n * n + a * n + b;
            else {
              // Over the face's edge: the point a cell on, on the next face.
              this.faceDir(f, a, b, d);
              m = this.cellOf(d);
              if (m === c) m = -1;
            }
            this.nb[c * 8 + k] = m;
          }
        }
      } else {
        const nb = this.nb;
        const walk = this.walk;
        for (let c = this.next; c < stop; c++) {
          let mask = 0;
          for (let k = 0; k < 8; k++) {
            const m = nb[c * 8 + k];
            if (m < 0 || !walk[m]) continue;
            // No cutting a corner between two blocked cells.
            if (k >= 4) {
              const a = nb[c * 8 + (k === 4 || k === 5 ? 0 : 1)];
              const b = nb[c * 8 + (k === 4 || k === 6 ? 2 : 3)];
              if (a < 0 || b < 0 || !walk[a] || !walk[b]) continue;
            }
            mask |= 1 << k;
          }
          this.open[c] = mask;
        }
      }
      this.next = stop;
      if (stop === this.count) {
        this.stage++;
        this.next = 0;
      }
    }
    this.ms += performance.now() - t0;
    this.slices++;
    return this.stage === 4;
  }

  /**
   * Stage 3: labels the parts, a flood over the open steps from each walkable cell not yet labelled, for `left` cells of
   * work (a cell looked at or a cell filled); returns the work left. Resumes where it stopped.
   */
  private flood(left: number): number {
    const { walk, part, open, nb, queue } = this;
    while (left > 0) {
      if (this.head < this.tail) {
        const c = queue[this.head++];
        left--;
        const mask = open[c];
        for (let k = 0; k < 8; k++) {
          if (!(mask & (1 << k))) continue;
          const m = nb[c * 8 + k];
          if (part[m] !== -1) continue;
          part[m] = part[c];
          queue[this.tail++] = m;
        }
        continue;
      }
      // A part is filled: the largest so far?
      if (this.tail > this.mainSize) {
        this.mainSize = this.tail;
        this.main = part[queue[0]];
      }
      this.head = this.tail = 0;
      while (this.next < this.count && left > 0 && (!walk[this.next] || part[this.next] !== -1)) {
        this.next++;
        left--;
      }
      if (this.next === this.count) {
        this.stage = 4;
        this.next = 0;
        return left;
      }
      if (left <= 0) return left;
      part[this.next] = this.parts++;
      queue[this.tail++] = this.next;
    }
    return left;
  }

  /** The cell under a direction (any length). */
  cellOf(dir: Vec3): number {
    const ax = Math.abs(dir[0]);
    const ay = Math.abs(dir[1]);
    const az = Math.abs(dir[2]);
    const axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    const sign = dir[axis] >= 0 ? 1 : -1;
    const f = axis * 2 + (sign > 0 ? 0 : 1);
    const F = FACES[f];
    const major = Math.abs(dir[axis]);
    const u = Math.atan(dir[F.u] / major) / QUARTER;
    const v = Math.atan(dir[F.v] / major) / QUARTER;
    const n = this.n;
    const i = Math.min(n - 1, Math.max(0, Math.floor(((u + 1) / 2) * n)));
    const j = Math.min(n - 1, Math.max(0, Math.floor(((v + 1) / 2) * n)));
    return f * n * n + i * n + j;
  }

  /** A cell's middle (unit). */
  centre(c: number, out: Vec3): Vec3 {
    out[0] = this.dirs[c * 3];
    out[1] = this.dirs[c * 3 + 1];
    out[2] = this.dirs[c * 3 + 2];
    return out;
  }

  /** The middle of cell (i, j) of face f, i and j allowed one past the face. */
  private faceDir(f: number, i: number, j: number, out: Vec3): Vec3 {
    const F = FACES[f];
    const n = this.n;
    const u = Math.tan((((i + 0.5) / n) * 2 - 1) * QUARTER);
    const v = Math.tan((((j + 0.5) / n) * 2 - 1) * QUARTER);
    out[F.axis] = F.sign;
    out[F.u] = u;
    out[F.v] = v;
    const l = Math.hypot(out[0], out[1], out[2]);
    out[0] /= l;
    out[1] /= l;
    out[2] /= l;
    return out;
  }
}

export class WalkField {
  /** Per cell: path distance to the nearest player in units (`grid.unit` metres), or UNREACHED. */
  readonly dist: Uint16Array;
  /** Builds so far, and the last one's milliseconds and cells it started from. */
  builds = 0;
  lastMs = 0;
  seeded = 0;
  /** Room seconds of the last build (-Infinity: never). */
  builtAt = -Infinity;
  /** Dial's buckets as a ring of four (the largest step is 3): cells by distance mod 4, and how many each holds. */
  private readonly buckets: Int32Array[];
  private readonly sizes = new Int32Array(4);
  private readonly sources: Vec3[] = [];
  private readonly sourceKeys: string[] = [];
  private readonly tmp: Vec3 = [0, 0, 0];
  /** The cells the build starts from (each once), sorted by their distance before the queue runs. */
  private readonly seeds: Int32Array;
  private seedCount = 0;
  /** The search from a player on an unwalkable cell: cells seen (stamped with the search's number), its queue, their metres. */
  private readonly seen: Uint32Array;
  private seenMark = 0;
  private readonly seekQueue: Int32Array;
  private readonly seekArc: Float32Array;

  /** On a grid that is `ready`. */
  constructor(readonly grid: WalkGrid) {
    this.dist = new Uint16Array(grid.count).fill(UNREACHED);
    this.buckets = [0, 1, 2, 3].map(() => new Int32Array(grid.count * 2));
    this.seeds = new Int32Array(grid.count);
    this.seen = new Uint32Array(grid.count);
    this.seekQueue = new Int32Array(grid.count);
    this.seekArc = new Float32Array(grid.count);
  }

  /** Whether the players (id, unit direction) have moved enough since the last build to want a new one. */
  stale(players: ReadonlyArray<{ id: string; dir: Vec3 }>, time: number): boolean {
    if (time - this.builtAt < WALK.rebuildSeconds) return false;
    if (players.length !== this.sources.length) return true;
    const R = this.grid.world.radius;
    const k = WALK.rebuildMetres / R;
    for (let i = 0; i < players.length; i++) {
      if (players[i].id !== this.sourceKeys[i]) return true;
      const a = players[i].dir;
      const b = this.sources[i];
      const dx = a[0] - b[0];
      const dy = a[1] - b[1];
      const dz = a[2] - b[2];
      if (dx * dx + dy * dy + dz * dz > k * k) return true;
    }
    return false;
  }

  /** The field from these players (where they stand now). */
  build(players: ReadonlyArray<{ id: string; dir: Vec3 }>, time: number): void {
    const t0 = performance.now();
    const g = this.grid;
    const dist = this.dist;
    dist.fill(UNREACHED);
    this.sources.length = 0;
    this.sourceKeys.length = 0;
    const buckets = this.buckets;
    const sizes = this.sizes;
    sizes.fill(0);
    let pending = 0;
    this.seedCount = 0;
    for (const p of players) {
      this.sources.push([p.dir[0], p.dir[1], p.dir[2]]);
      this.sourceKeys.push(p.id);
      const c = g.cellOf(p.dir);
      // A player on a cell no walker stands on (a kerb by a wall, a forecourt, the shallows, a roof): the walkable cells
      // nearest them.
      if (g.walk[c]) this.seed(c, 0);
      else this.seek(p.dir, c);
    }
    // The seeds by distance (insertion: a handful, a few hundred at most), let into the queue as it comes to them.
    const seeds = this.seeds;
    const seedCount = this.seedCount;
    for (let i = 1; i < seedCount; i++) {
      const c = seeds[i];
      const v = dist[c];
      let j = i - 1;
      while (j >= 0 && dist[seeds[j]] > v) {
        seeds[j + 1] = seeds[j];
        j--;
      }
      seeds[j + 1] = c;
    }
    this.seeded = seedCount;
    let next = 0;
    const max = Math.min(UNREACHED - 4, Math.ceil(WALK.reach / g.unit));
    const nb = g.nb;
    const open = g.open;
    let d = 0;
    while ((pending > 0 || next < seedCount) && d <= max) {
      const b = d & 3;
      // Seeds at this distance (one already reached for less was queued then).
      while (next < seedCount && dist[seeds[next]] <= d) {
        const c = seeds[next++];
        if (dist[c] === d && sizes[b] < buckets[b].length) {
          buckets[b][sizes[b]++] = c;
          pending++;
        }
      }
      const list = buckets[b];
      // Steps of 2 and 3 land in the other buckets, so this one is not added to while it is read.
      const n = sizes[b];
      for (let x = 0; x < n; x++) {
        const c = list[x];
        pending--;
        if (dist[c] !== d) continue;
        const mask = open[c];
        if (!mask) continue;
        const base = c * 8;
        for (let k = 0; k < 8; k++) {
          if (!(mask & (1 << k))) continue;
          const m = nb[base + k];
          const nd = d + (k < 4 ? 2 : 3);
          if (nd < dist[m]) {
            dist[m] = nd;
            const q = nd & 3;
            if (sizes[q] < buckets[q].length) {
              buckets[q][sizes[q]++] = m;
              pending++;
            }
          }
        }
      }
      sizes[b] = 0;
      d++;
    }
    this.builds++;
    this.builtAt = time;
    this.lastMs = performance.now() - t0;
  }

  /** A cell the build starts from, `v` units from a player (the nearer of two players' seeds holds). */
  private seed(c: number, v: number): void {
    const dist = this.dist;
    if (v >= dist[c]) return;
    if (dist[c] === UNREACHED) this.seeds[this.seedCount++] = c;
    dist[c] = v;
  }

  /**
   * Seeds from a player at `dir` on the unwalkable cell `c0`: a search out through unwalkable cells (8-connected), at
   * most `WALK.seekMetres` from the player, finds the walkable cells round them; those within `WALK.seekSlack` of the
   * nearest (and, when that is a closed yard, of the nearest on the grid's largest part) start the field, each at its
   * distance from the player. Bounded: the cells within the search's reach of one player (about 1,300 at 30 m).
   */
  private seek(dir: Vec3, c0: number): void {
    const g = this.grid;
    const R = g.world.radius;
    const seen = this.seen;
    const queue = this.seekQueue;
    const arc = this.seekArc;
    const p = this.tmp;
    if (++this.seenMark === 0xffffffff) {
      seen.fill(0);
      this.seenMark = 1;
    }
    const mark = this.seenMark;
    const reach = WALK.seekMetres;
    const slack = WALK.seekSlack;
    const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    const x = dir[0] / l;
    const y = dir[1] / l;
    const z = dir[2] / l;
    seen[c0] = mark;
    arc[c0] = 0;
    queue[0] = c0;
    let head = 0;
    let tail = 1;
    let nearest = Infinity;
    let nearestMain = Infinity;
    while (head < tail) {
      const c = queue[head++];
      // Found cells are not crossed (the field goes on from them), nor unwalkable ones past where the search has to look.
      if (g.walk[c] || arc[c] > Math.min(reach, nearestMain + slack)) continue;
      for (let k = 0; k < 8; k++) {
        const m = g.nb[c * 8 + k];
        if (m < 0 || seen[m] === mark) continue;
        seen[m] = mark;
        g.centre(m, p);
        const chord = Math.hypot(p[0] - x, p[1] - y, p[2] - z);
        const a = 2 * R * Math.asin(Math.min(1, chord / 2));
        if (a > reach) continue;
        arc[m] = a;
        queue[tail++] = m;
        if (!g.walk[m]) continue;
        if (a < nearest) nearest = a;
        if (a < nearestMain && g.joined(m)) nearestMain = a;
      }
    }
    for (let i = 1; i < tail; i++) {
      const m = queue[i];
      if (!g.walk[m]) continue;
      const a = arc[m];
      if (a <= nearest + slack || (a <= nearestMain + slack && g.joined(m))) this.seed(m, Math.round(a / g.unit));
    }
  }

  /** Path metres to the nearest player from a direction (Infinity where the field does not reach). */
  metres(dir: Vec3): number {
    const v = this.at(this.grid.cellOf(dir));
    return v === UNREACHED ? Infinity : v * this.grid.unit;
  }

  /**
   * A cell's distance; a cell no walker's middle may stand in (a walker by a wall stands on its edge) takes its lowest
   * neighbour's, a diagonal step on.
   */
  private at(c: number): number {
    const v = this.dist[c];
    if (v !== UNREACHED || this.grid.walk[c]) return v;
    const m = this.lowest(c);
    return m < 0 || this.dist[m] === UNREACHED ? UNREACHED : this.dist[m] + 3;
  }

  /**
   * The way down the field from `dir`: a unit tangent toward the lowest of its cell's neighbours, looking two cells
   * ahead so the walk is smooth; null where the field does not reach or the cell is already the lowest.
   */
  downhill(dir: Vec3): Vec3 | null {
    const g = this.grid;
    const c = g.cellOf(dir);
    const here = this.at(c);
    if (here === UNREACHED) return null;
    const a = this.lowest(c);
    if (a < 0 || this.dist[a] >= here) return null;
    const b = this.lowest(a);
    const aim = b >= 0 && this.dist[b] < this.dist[a] ? b : a;
    return tangentToward(dir, g.centre(aim, this.tmp));
  }

  /** A unit tangent toward the middle of the cell under `dir` (a walker pressed against a wall steps back to it). */
  toCentre(dir: Vec3): Vec3 | null {
    return tangentToward(dir, this.grid.centre(this.grid.cellOf(dir), this.tmp));
  }

  private lowest(c: number): number {
    const g = this.grid;
    let best = -1;
    let bd = UNREACHED;
    for (let k = 0; k < 8; k++) {
      const m = g.nb[c * 8 + k];
      if (m < 0) continue;
      const v = this.dist[m];
      if (v < bd) {
        bd = v;
        best = m;
      }
    }
    return best;
  }
}
