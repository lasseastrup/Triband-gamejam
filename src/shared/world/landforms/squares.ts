/**
 * Skate pieces on the city's open ground: a line on every square and pocket plaza big enough, a street course on the
 * big plaza (and the other open plaza cells), ledges and manual pads down the market's aisles, and a pinwheel of
 * lines round the central landmark. Each piece is a `Spot` standing on the city's ground (`pad: false`): the ground
 * under it rises to the piece's own flat plane and blends back (`CityGround.setPieces`), so a flat piece sits flush
 * on a curved planet.
 *
 * Worked out flat in each block's own cell chart (true metres through `scaleAt`). A piece (its footprint, SPOT_SHAPES'
 * half extents) keeps `FRONT` metres off building fronts, lots and the water, `MOUTH` metres off every edge that opens
 * onto a pavement (so off every kerb by that plus the pavement), and `GAP` metres off the next piece; the ground's
 * blend round it (`PIECE_BLEND`) stays on the block.
 *
 * Lines by district kind: the old town tight and technical (manual pads, curved ledges, rails), downtown big (boxes,
 * kickers, big quarters), the harbour long (ledges and rails), the rest a mix; two squares in a row never get the
 * same line. Every choice is by index or by snapped numbers, never by a float landing on a boundary.
 */
import type { Vec3 } from '../../math';
import { cellChart, type CityChart, type CityPlan, type DistrictKind } from '../city/sphere';
import { lotQuad } from '../city/measure';
import { SPOT_SHAPES, type Spot, type SpotKind } from '../spots';
import { inside, segDistance, type OpenGround } from './openGround';

export const SQUARES = {
  /** Metres a piece keeps off building fronts, lots and the water (the dressing's band), and off a mouth's edge. */
  front: 2.5,
  mouth: 3,
  /** Free ground between two pieces' footprints (metres): no less than the lift's reach (0.5 + PIECE_BLEND) plus its
   * half metre, so a piece's blend never reaches the next one's footprint and every piece stands flush. */
  gap: 2.6,
  /** Line ids of the city's pieces start here (the free spots' lines count from 0). */
  firstLine: 1000,
  /**
   * A quarter pipe that ends a line stands turned this far (radians) off the line: a board sent straight in comes
   * straight back out, into the back of the piece before it (a kicker's back is a wall at 5 m/s). Turned, it sends a
   * board back out beside the line, 2 · sin(2 · turn) metres off it per 2 metres back. Tried one way, then the other,
   * then square on where the square is too tight for either.
   */
  endTurn: (20 * Math.PI) / 180,
};
/** The quarter pipe kinds that end a line (turned by SQUARES.endTurn). */
const END_TURNED: ReadonlySet<SpotKind> = new Set(['quarter', 'bigQuarter']);
const TURN_C = Math.cos(SQUARES.endTurn);
const TURN_S = Math.sin(SQUARES.endTurn);

/** How far round a piece the ground blends back from the piece's plane to the city's level (metres). */
/** (With the half metre the footprint grows by, it ends at the front margin: the lift never leaves the block.) */
export const PIECE_BLEND = 1.6;

type Recipe = readonly SpotKind[];

/** Lines for a square, ridden from the street end to the far end (the last kind is what you turn round at). */
const SQUARE_LINES: Readonly<Record<DistrictKind, readonly Recipe[]>> = {
  oldtown: [
    ['manual', 'rail', 'quarter'],
    ['curvedLedge', 'manual', 'quarter'],
    ['rail', 'curvedLedge', 'spine'],
    ['manual', 'rainbow', 'quarter'],
  ],
  downtown: [
    ['kicker', 'ledge', 'bigQuarter'],
    ['rollers', 'funbox'],
    ['ledge', 'kicker', 'quarter'],
  ],
  harbour: [
    ['ledge', 'rail', 'quarter'],
    ['rail', 'ledge', 'quarter'],
    ['ledge', 'ledge', 'quarter'],
  ],
  midtown: [
    ['kicker', 'rail', 'quarter'],
    ['manual', 'ledge', 'quarter'],
    ['rollers', 'rainbow', 'quarter'],
    ['ledge', 'kicker', 'spine'],
  ],
  residential: [
    ['manual', 'kicker', 'quarter'],
    ['rail', 'manual', 'quarter'],
    ['curvedLedge', 'rollers', 'quarter'],
  ],
  park: [
    ['rollers', 'manual', 'quarter'],
    ['rail', 'kicker', 'quarter'],
  ],
};

/** A piece placed in a chart: centre, along-unit, half extents (chart metres), for overlap tests. */
interface Placed {
  x: number;
  z: number;
  ux: number;
  uz: number;
  hx: number;
  hz: number;
}

/** The open ground as the placer sees it: one block in its chart. */
export class Ground {
  readonly ch: CityChart;
  readonly poly: number[];
  readonly roads: number[];
  readonly holes: number[][];
  readonly k: number;
  readonly cx: number;
  readonly cz: number;
  /** The long axis in the chart (unit). */
  readonly ax: number;
  readonly az: number;
  readonly half: number;
  readonly placed: Placed[] = [];

  constructor(plan: CityPlan, o: OpenGround, charts: Map<number, CityChart>) {
    let ch = charts.get(o.cell);
    if (!ch) charts.set(o.cell, (ch = cellChart(plan, o.cell)));
    this.ch = ch;
    const b = plan.blocks[o.block];
    this.poly = b.outline;
    this.roads = b.roads;
    this.holes = o.lots.map((li) => lotQuad(ch!, plan.lots[li]).flat());
    const c = ch.toChart(o.centre);
    this.k = ch.scaleAt(c[0], c[1]);
    // The free ground (room for a piece's edge) as a shape of its own, by its moments weighted by the room at each
    // grid point: a continuous function of the outline, so a last bit moves nothing. Its long axis is the way the
    // lines run (a wedge of a cell's polygon is long one way and roomy another), its middle where they cross.
    const P = this.poly;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < P.length; i += 2) {
      x0 = Math.min(x0, P[i]);
      x1 = Math.max(x1, P[i]);
      z0 = Math.min(z0, P[i + 1]);
      z1 = Math.max(z1, P[i + 1]);
    }
    const G = 24;
    let sw = 0;
    let sx = 0;
    let sz = 0;
    const pts: number[] = [];
    for (let i = 0; i < G; i++) {
      for (let j = 0; j < G; j++) {
        const x = x0 + ((i + 0.5) / G) * (x1 - x0);
        const z = z0 + ((j + 0.5) / G) * (z1 - z0);
        const w = this.room(x, z);
        if (w <= 0) continue;
        pts.push(x, z, w);
        sw += w;
        sx += x * w;
        sz += z * w;
      }
    }
    let cx = c[0];
    let cz = c[1];
    let th = 0;
    if (sw > 0) {
      const mx = sx / sw;
      const mz = sz / sw;
      let cxx = 0;
      let czz = 0;
      let cxz = 0;
      for (let q = 0; q < pts.length; q += 3) {
        const dx = pts[q] - mx;
        const dz = pts[q + 1] - mz;
        cxx += dx * dx * pts[q + 2];
        czz += dz * dz * pts[q + 2];
        cxz += dx * dz * pts[q + 2];
      }
      th = 0.5 * Math.atan2(2 * cxz, cxx - czz);
      // The middle of the free ground when it has room there (a ring round a tower has none: the widest place then).
      if (this.room(mx, mz) > 1) {
        cx = mx;
        cz = mz;
      }
    } else {
      const e = 1e-4;
      const a = ch.toChart([o.centre[0] + o.axis[0] * e, o.centre[1] + o.axis[1] * e, o.centre[2] + o.axis[2] * e]);
      th = Math.atan2(a[1] - c[1], a[0] - c[0]);
    }
    this.cx = cx;
    this.cz = cz;
    this.ax = Math.cos(th);
    this.az = Math.sin(th);
    // How far the free ground reaches along the axis either way (the runs search within it).
    let half = 0;
    for (let q = 0; q < pts.length; q += 3) half = Math.max(half, Math.abs((pts[q] - cx) * this.ax + (pts[q + 1] - cz) * this.az));
    this.half = half + 2 / this.k;
  }

  /** True metres of room at chart (x, z): the least of the distances to each edge less what that edge asks. */
  room(x: number, z: number): number {
    if (!inside(this.poly, x, z)) return -1;
    const P = this.poly;
    const n = P.length / 2;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const want = this.roads[i] >= 0 ? SQUARES.mouth : SQUARES.front;
      best = Math.min(best, segDistance(x, z, P[i * 2], P[i * 2 + 1], P[j * 2], P[j * 2 + 1]) * this.k - want);
    }
    for (const h of this.holes) {
      if (inside(h, x, z)) return -1;
      const m = h.length / 2;
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        best = Math.min(best, segDistance(x, z, h[i * 2], h[i * 2 + 1], h[j * 2], h[j * 2 + 1]) * this.k - SQUARES.front);
      }
    }
    return best;
  }

  /** A piece of `kind` at chart (x, z) ridden along chart unit (ux, uz) fits: room all round and off the others. */
  fits(kind: SpotKind, x: number, z: number, ux: number, uz: number): Placed | null {
    const s = SPOT_SHAPES[kind];
    const hx = s.halfWidth / this.k;
    const hz = s.halfLength / this.k;
    const p: Placed = { x, z, ux, uz, hx, hz };
    for (const o of this.placed) if (overlaps(p, o, SQUARES.gap / this.k)) return null;
    // Its corners exactly, then its outline every metre with half a metre to spare (room changes by at most a metre
    // a metre, so between two samples it dips by no more than half the spacing).
    for (const [lx, lz] of [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]]) if (this.room(x - uz * lx + ux * lz, z + ux * lx + uz * lz) < 0) return null;
    const per = Math.max(4, Math.ceil(4 * (s.halfWidth + s.halfLength)));
    for (let q = 0; q < per; q++) {
      const [lx, lz] = rectAt(hx, hz, q / per);
      if (this.room(x - uz * lx + ux * lz, z + ux * lx + uz * lz) < 0.5) return null;
    }
    return p;
  }

  /**
   * A run along chart unit (ux, uz) through the line at lateral offset `v` (chart metres): the last kind at the
   * farthest place that fits (t from `tMax` back to `tMin`), then the others before it, each as far on as fits.
   * Returns the pieces placed, in riding order (the first kind first); the run is kept only when its last kind fits.
   */
  run(kinds: Recipe, ux: number, uz: number, v: number, tMin: number, tMax: number, ox = this.cx, oz = this.cz): Placed[] | null {
    const bx = ox - uz * v;
    const bz = oz + ux * v;
    const at = (t: number): [number, number] => [bx + ux * t, bz + uz * t];
    const step = 0.5 / this.k;
    const out: { kind: SpotKind; p: Placed; t: number }[] = [];
    let limit = tMax;
    for (let i = kinds.length - 1; i >= 0; i--) {
      const kind = kinds[i];
      const hz = SPOT_SHAPES[kind].halfLength / this.k;
      let got: Placed | null = null;
      let tt = 0;
      // The end's quarter pipe turned one way, the other, then square on (the first that fits anywhere wins).
      const turns: readonly number[] = i === kinds.length - 1 && END_TURNED.has(kind) ? [TURN_S, -TURN_S, 0] : [0];
      for (const sn of turns) {
        const cs = sn === 0 ? 1 : TURN_C;
        const vx = ux * cs - uz * sn;
        const vz = uz * cs + ux * sn;
        for (let t = limit - hz; t - hz >= tMin; t -= step) {
          const [x, z] = at(t);
          got = this.fits(kind, x, z, vx, vz);
          if (got) {
            tt = t;
            break;
          }
        }
        if (got) break;
      }
      if (!got) {
        if (i === kinds.length - 1) return null;
        continue;
      }
      this.placed.push(got);
      out.push({ kind, p: got, t: tt });
      // (A centimetre more than the gap: exactly the gap is a tie in the overlap test that a last bit decides.)
      limit = tt - hz - (SQUARES.gap + 0.01) / this.k;
    }
    if (!out.length) return null;
    out.reverse();
    return out.map((e) => Object.assign(e.p, { kind: e.kind }) as Placed & { kind: SpotKind });
  }

  /** Undo the last `n` placements (a trial run that is not kept). */
  drop(n: number): void {
    this.placed.length = Math.max(0, this.placed.length - n);
  }
}

/** A point on a centred rectangle's outline (local x across, z along), u in 0..1. */
function rectAt(hx: number, hz: number, u: number): [number, number] {
  const per = 4 * (hx + hz);
  let d = u * per;
  if (d < 2 * hx) return [-hx + d, -hz];
  d -= 2 * hx;
  if (d < 2 * hz) return [hx, -hz + d];
  d -= 2 * hz;
  if (d < 2 * hx) return [hx - d, hz];
  d -= 2 * hx;
  return [-hx, hz - d];
}

/** Do two oriented rectangles, each grown by `gap / 2`, overlap? (Separating axes.) */
function overlaps(a: Placed, b: Placed, gap: number): boolean {
  const axes: [number, number][] = [
    [a.ux, a.uz],
    [-a.uz, a.ux],
    [b.ux, b.uz],
    [-b.uz, b.ux],
  ];
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  for (const [x, z] of axes) {
    const ra = Math.abs(a.hz * (a.ux * x + a.uz * z)) + Math.abs(a.hx * (-a.uz * x + a.ux * z)) + gap / 2;
    const rb = Math.abs(b.hz * (b.ux * x + b.uz * z)) + Math.abs(b.hx * (-b.uz * x + b.ux * z)) + gap / 2;
    if (Math.abs(dx * x + dz * z) > ra + rb) return false;
  }
  return true;
}

/** What the planner hands back: the spots (ids and `landform` filled in by the caller) and the market's stall rows. */
export interface SquarePieces {
  spots: Spot[];
  /** Per open ground id: where the market's stalls stand, as lines (unit directions, end to end). */
  rows: Map<number, [Vec3, Vec3][]>;
  /** Per spot: the plan's block it stands on. */
  blocks: number[];
  /** Per open ground id: how many pieces stand on it. */
  count: Map<number, number>;
}

/** Plans the pieces on every open ground of the plan, standing on ground of radius `level`. */
export function planSquarePieces(plan: CityPlan, open: readonly OpenGround[], landform: number): SquarePieces {
  const charts = new Map<number, CityChart>();
  const spots: Spot[] = [];
  const rows = new Map<number, [Vec3, Vec3][]>();
  const count = new Map<number, number>();
  const blocks: number[] = [];
  let line = SQUARES.firstLine;
  const level = plan.level;
  const emit = (g: Ground, run: (Placed & { kind?: SpotKind })[], o: OpenGround) => {
    for (const p of run) {
      const dir = g.ch.toDir(p.x, p.z);
      const ahead = g.ch.toDir(p.x + p.ux * 0.01, p.z + p.uz * 0.01);
      const h: Vec3 = [ahead[0] - dir[0], ahead[1] - dir[1], ahead[2] - dir[2]];
      const d = h[0] * dir[0] + h[1] * dir[1] + h[2] * dir[2];
      h[0] -= dir[0] * d;
      h[1] -= dir[1] * d;
      h[2] -= dir[2] * d;
      const hl = Math.hypot(h[0], h[1], h[2]);
      spots.push({
        id: -1,
        kind: p.kind!,
        dir,
        origin: [dir[0] * level, dir[1] * level, dir[2] * level],
        up: dir,
        heading: [h[0] / hl, h[1] / hl, h[2] / hl],
        village: -1,
        line,
        pad: false,
        landform,
      });
      blocks.push(o.block);
    }
    count.set(o.id, (count.get(o.id) ?? 0) + run.length);
    line++;
  };

  let lastRecipe: Recipe | null = null;
  const turns = new Map<DistrictKind, number>();
  for (const o of open) {
    const kind = plan.districts[o.district]?.kind ?? 'midtown';
    if (o.kind === 'square' || (o.kind === 'pocket' && o.radius >= 5)) {
      const g = new Ground(plan, o, charts);
      const list = SQUARE_LINES[kind];
      let turn = turns.get(kind) ?? 0;
      if (list[turn % list.length] === lastRecipe) turn++;
      // The line: the first recipe from this square's turn that fits, along the long axis either way, through the
      // middle or a little to either side; the run that places the most pieces wins (the first of equals).
      let best: { recipe: Recipe; sgn: number; v: number; score: number } | null = null;
      // Then, on a narrow square, the street pieces of each without the end (a quarter pipe is 8 m wide).
      const tries = [...list.map((_, r) => list[(turn + r) % list.length]), ...list.map((_, r) => list[(turn + r) % list.length].slice(0, -1))];
      for (let r = 0; r < tries.length && !best; r++) {
        const recipe = tries[r];
        const least = r < list.length ? 2 : 1;
        for (const sgn of [1, -1]) {
          for (const v of [0, -1.5, 1.5, -3, 3]) {
            const run = g.run(recipe, g.ax * sgn, g.az * sgn, v / g.k, -g.half, g.half);
            if (!run) continue;
            g.drop(run.length);
            if (run.length >= least && (!best || run.length > best.score)) best = { recipe, sgn, v, score: run.length };
          }
        }
      }
      if (best) {
        const run = g.run(best.recipe, g.ax * best.sgn, g.az * best.sgn, best.v / g.k, -g.half, g.half)!;
        emit(g, run, o);
        lastRecipe = list.find((l) => l[0] === best!.recipe[0] && l[1] === best!.recipe[1]) ?? null;
        turns.set(kind, turn + 1);
      }
    } else if (o.kind === 'bigPlaza' || o.kind === 'plaza') {
      course(plan, o, charts, emit, o.kind === 'bigPlaza');
    } else if (o.kind === 'market') {
      rows.set(o.id, market(plan, o, charts, emit));
    } else if (o.kind === 'middle') {
      pinwheel(plan, o, charts, emit);
    }
  }
  return { spots, rows, count, blocks };
}

type Emit = (g: Ground, run: (Placed & { kind?: SpotKind })[], o: OpenGround) => void;

/**
 * A street course: something big in the middle, lines out from it both ways along the long axis to a quarter pipe at
 * each end, and a cross line of street pieces across it. The big plaza gets the biggest pieces.
 */
function course(plan: CityPlan, o: OpenGround, charts: Map<number, CityChart>, emit: Emit, big: boolean): void {
  const g = new Ground(plan, o, charts);
  const middle: SpotKind[] = big ? ['pyramid', 'funbox', 'spine'] : ['funbox', 'spine', 'pyramid'];
  let m: Placed | null = null;
  let mk: SpotKind = middle[0];
  for (const k of middle) {
    m = g.fits(k, g.cx, g.cz, g.ax, g.az);
    if (m) {
      mk = k;
      g.placed.push(m);
      break;
    }
  }
  if (m) emit(g, [Object.assign(m, { kind: mk })], o);
  const from = m ? m.hz + SQUARES.gap / g.k : 0;
  const end: SpotKind = big ? 'bigQuarter' : 'quarter';
  const arms: [Recipe, number][] = big
    ? [
        [['ledge', 'kicker', end], 1],
        [['rail', 'rollers', end], -1],
      ]
    : [
        [['manual', 'ledge', end], 1],
        [['kicker', 'rail', end], -1],
      ];
  for (const [recipe, sgn] of arms) {
    let run: Placed[] | null = null;
    // The big quarter pipe if it fits, else a small one; the street pieces before it as many as fit.
    const small = [...recipe.slice(0, -1), 'quarter'] as Recipe;
    for (const r of [recipe, small, recipe.slice(1), small.slice(1)]) {
      for (const v of [0, -2, 2, -4, 4]) {
        run = g.run(r, g.ax * sgn, g.az * sgn, v / g.k, from, g.half);
        if (run && run.length >= r.length) break;
        if (run) g.drop(run.length);
        run = null;
      }
      if (run) break;
    }
    if (run) emit(g, run, o);
  }
  // Across: street pieces either side of the middle, ridden across the long axis.
  const wide = (o.width / 2) / g.k;
  const fromX = m ? m.hx + SQUARES.gap / g.k : 0;
  const cross: [Recipe, number][] = [
    [big ? ['manual', 'rail'] : ['rail'], 1],
    [big ? ['ledge', 'quarter'] : ['ledge'], -1],
  ];
  for (const [recipe, sgn] of cross) {
    const run = g.run(recipe, -g.az * sgn, g.ax * sgn, 0, fromX, wide);
    if (run) emit(g, run, o);
  }
  // Side lines down the length, a third of the way out each side, ridden opposite ways (laps round the course).
  const side: [Recipe, number, number][] = big
    ? [
        [['manual', 'rail', 'ledge'], 1, o.width / 3],
        [['ledge', 'manual', 'rainbow'], -1, -o.width / 3],
      ]
    : [
        [['rail', 'manual'], 1, o.width / 3],
        [['manual', 'ledge'], -1, -o.width / 3],
      ];
  for (const [recipe, sgn, v] of side) {
    const run = g.run(recipe, g.ax * sgn, g.az * sgn, (sgn * v) / g.k, -g.half, g.half);
    if (run) emit(g, run, o);
  }
}

/**
 * The market: two rows of stalls down its length (the look agent's), and between and beside them three aisles of
 * ledges and manual pads, ridden along the long axis. Returns the stall rows.
 */
function market(plan: CityPlan, o: OpenGround, charts: Map<number, CityChart>, emit: Emit): [Vec3, Vec3][] {
  const g = new Ground(plan, o, charts);
  const w = o.width / 2;
  // Rows at a third of the way out each side; aisles in the middle and outside the rows.
  const rowsAt = [-w / 3, w / 3];
  const aisles = [0, -(2 * w) / 3, (2 * w) / 3];
  const rows: [Vec3, Vec3][] = [];
  for (const v of rowsAt) {
    const vv = v / g.k;
    const bx = g.cx - g.az * vv;
    const bz = g.cz + g.ax * vv;
    // The row's ends: as far along as the ground leaves 2.5 m to the edge.
    let t0 = 0;
    let t1 = 0;
    const step = 0.5 / g.k;
    while (t1 < g.half && g.room(bx + g.ax * (t1 + step), bz + g.az * (t1 + step)) >= 0) t1 += step;
    while (t0 > -g.half && g.room(bx + g.ax * (t0 - step), bz + g.az * (t0 - step)) >= 0) t0 -= step;
    if (t1 - t0 > 4 / g.k) rows.push([g.ch.toDir(bx + g.ax * t0, bz + g.az * t0), g.ch.toDir(bx + g.ax * t1, bz + g.az * t1)]);
    // Keep the pieces off the row: a stall's width (2 m) either side, as placed rectangles.
    g.placed.push({ x: bx + g.ax * ((t0 + t1) / 2), z: bz + g.az * ((t0 + t1) / 2), ux: g.ax, uz: g.az, hx: 1.2 / g.k, hz: (t1 - t0) / 2 + 0.01 });
  }
  const recipes: Recipe[] = [
    ['ledge', 'manual', 'ledge'],
    ['manual', 'ledge', 'manual'],
    ['manual', 'curvedLedge', 'manual'],
  ];
  aisles.forEach((v, i) => {
    const run = g.run(recipes[i], g.ax, g.az, v / g.k, -g.half, g.half);
    if (run) emit(g, run, o);
  });
  return rows;
}

/**
 * The middle plaza: a carousel round the landmark. Eight street pieces stand round the tower in the ring of paving
 * between it and the Ring, all ridden the same way round, so a skater circles the tower piece after piece and can
 * leave by any mouth. From orbit: a ring of pieces round the tallest tower.
 */
function pinwheel(plan: CityPlan, o: OpenGround, charts: Map<number, CityChart>, emit: Emit): void {
  const g = new Ground(plan, o, charts);
  // The landmark's middle in the chart (the plaza's own middle when it has none).
  let lx = g.cx;
  let lz = g.cz;
  if (g.holes.length) {
    const h = g.holes[0];
    lx = (h[0] + h[2] + h[4] + h[6]) / 4;
    lz = (h[1] + h[3] + h[5] + h[7]) / 4;
  }
  const kinds: SpotKind[] = ['ledge', 'kicker', 'rail', 'manual', 'curvedLedge', 'rollers', 'rainbow', 'manual'];
  const th0 = Math.atan2(g.az, g.ax);
  const step = 0.25 / g.k;
  for (let a = 0; a < kinds.length; a++) {
    const th = th0 + (a * Math.PI * 2) / kinds.length;
    const rx = Math.round(Math.cos(th) * 1e6) / 1e6;
    const rz = Math.round(Math.sin(th) * 1e6) / 1e6;
    // The ring of room along this ray: its middle.
    let t0 = -1;
    let t1 = -1;
    for (let t = 0; t < (o.length / g.k); t += step) {
      const ok = g.room(lx + rx * t, lz + rz * t) >= 0;
      if (ok && t0 < 0) t0 = t;
      if (ok) t1 = t;
      else if (t0 >= 0) break;
    }
    if (t0 < 0) continue;
    const mid = (t0 + t1) / 2;
    // Ridden round the tower (counter-clockwise seen from outside): the tangent is the ray turned a quarter.
    let got: Placed | null = null;
    for (const dt of [0, -0.5, 0.5, -1, 1]) {
      got = g.fits(kinds[a], lx + rx * (mid + dt / g.k), lz + rz * (mid + dt / g.k), -rz, rx);
      if (got) break;
    }
    if (!got) continue;
    g.placed.push(got);
    emit(g, [Object.assign(got, { kind: kinds[a] })], o);
  }
}
