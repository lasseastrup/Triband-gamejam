/**
 * The city's ground: everything inside the city's outline poured to the plan's level, as one landform. Pavements,
 * plazas, quays and courtyards are one level (the blocks' level); the carriageway lies a kerb (`KERB.height`) below
 * them; the kerb runs along every edge of a block that faces a road, `pavement` metres out from it, and rounds every
 * corner with the pavement's width as its radius. Inland the poured ground ends in the usual feather and a rideable
 * bank back to the natural ground; at the shore it ends in a sea wall down into the water.
 *
 * The height function is sphere-native: block outlines are directions (cityMap.ts, the one file that reads the plan's
 * chart), distances are measured exactly through the gnomonic projection at the asking point (great circles are
 * straight there, and the distance from the asking point is R·atan of the flat one), and a cube-map index of about 2 m
 * cells lists the outline pieces near each cell, so a query looks at a dozen pieces and allocates nothing.
 *
 * The kerb's field: `s`, true metres from the nearest kerb line, positive on the road side. Outside every block it is
 * the least of (distance to a piece minus that piece's pavement) over the pieces facing a road: so the pavement is
 * the union of discs of the pavement's radius round every edge, and its outline (the kerb) is the edge offset by the
 * pavement, rounded at convex corners. Inside a block it is never above minus the distance to its outline. Pieces
 * facing no road (a square beside, the water, the outline) count with a pavement of `GAP`, which closes the hairline
 * gaps between neighbouring blocks.
 *
 * Mesh and rails are built in pieces (`CityGround.pieces`): one per tile of a cube-map grid of about 24 m, so the
 * client culls and collides them one by one and the cost grows with the area. Each tile is a grid of about 1.2 m
 * cells; a cell near a kerb line, the outline or the feather's end is cut into 4 x 4 and its triangles clipped along
 * those lines (crossings found on the true function), so the mesh follows the kerb exactly and stays the function to
 * a few millimetres everywhere but on the kerb's 4 cm face. Coarse cells beside fine ones are fanned from their middle
 * over the fine cells' points, so no T-junction leaves a crack.
 */
import type { Vec3 } from '../../math';
import { cubeCell } from './field';
import { CityMap, type Boundary } from './cityMap';
import { EDGE, PAINT, type EdgeHit, type Landform, type LandformMesh, type RailSpec, type SurfaceTag } from './types';
import type { CityPlan } from '../city/sphere';
import { SPOT_SHAPES, type Spot } from '../spots';
import { PIECE_BLEND } from './squares';

/**
 * The kerb: 8 cm (rolled up or down at speed without a slam, like the Loop's curbs; src/skate/GEOMETRY.md 4) with a
 * 4 cm face, and a rail along its top edge on the pavement side, as the Loop's curbs have.
 */
export const KERB = { height: 0.08, face: 0.04, railRadius: 0.035, railDrop: 0.03, surfaceOffset: 0.07 };

export const CITY_GROUND = {
  /** The bank inland: shaped this wide past the shoulder, never steeper than `bank`. */
  shapeWidth: 6,
  bank: 0.36,
  /** Index cells (metres at a face's middle; smaller toward its corners). */
  indexCell: 2,
  /**
   * Mesh cells: the largest (metres at a face's middle; a 2.4 m square on flat paving sags 1.4 cm under a radius of 80
   * m), `tile` of them per tile edge, and how many times a cell may be halved where a kerb or the outline curves.
   * Six, down to 4 cm: a kerb line with a true corner (a median's square end, whose kerb is its outline with no
   * pavement to round it) is cut by the chord of the finest cell it lies in, and in a 15 cm cell (four halvings) the
   * chord cut a median's nose 3 cm short, the kerb's foot drawn 3 cm into its top (seeds 8 and 36). The halving stops
   * where every line keeps to its chord, so only the cells at such corners go finer (1.6 % more triangles on seed 36).
   */
  meshCell: 2.4,
  tile: 10,
  depth: 6,
  /** A cell is halved while a line crossing it bends more than this off its chord (metres). */
  chordTolerance: 0.01,
  /** How far below the sea the sea wall goes (metres). */
  wallFoot: 1.2,
  /** Rail knots: dropped while the rail stays within this of the kerb line (metres), and never farther apart than `knotMax`. */
  knotTolerance: 0.01,
  knotMax: 4,
};

/**
 * Pavement counted for an edge that faces no road (a square beside, the water, the outline): closes the hairline gaps
 * between neighbouring blocks, and keeps the field a metre under the kerb's there, so no cell is cut finer for it.
 */
const GAP = 1;
/** Cube-map cells per face edge of the pieces' index, and how many times a mesh cell is halved round a piece. */
const PIECE_CELLS = 40;
const PIECE_DEPTH = 3;
const BIG = 1000;
/** Metres past the outline and the feather's end the surface still answers, for points a mesh chord puts there. */
const SLACK = 0.02;
/** Rail tracing: candidate points along an offset outline piece (metres apart), and the gap two traced lines may
 * leave and still be chained (planet metres). */
const RAIL_STEP = 0.75;
const CHAIN_GAP = 1;

/** One drawn and collided piece of the city (a tile): its middle and its mesh, built on demand. */
export interface CityPiece {
  readonly key: number;
  /** Unit direction of its middle, and the angle that holds it. */
  readonly centre: Vec3;
  readonly reach: number;
  mesh(): LandformMesh;
  /** The rail groups with a kerb near it: the client builds `groupRails(g)` for each with the tile. */
  readonly groups: readonly number[];
}

/** The unit direction of cube-map grid point (i, j) of face f, n cells per face edge (i, j may be fractional). */
function gridDir(f: number, i: number, j: number, n: number, out: Vec3): Vec3 {
  const u = (2 * i) / n - 1;
  const v = (2 * j) / n - 1;
  const s = f % 2 === 0 ? 1 : -1;
  let x: number;
  let y: number;
  let z: number;
  if (f < 2) {
    x = s;
    y = u;
    z = v;
  } else if (f < 4) {
    x = u;
    y = s;
    z = v;
  } else {
    x = u;
    y = v;
    z = s;
  }
  const l = Math.sqrt(x * x + y * y + z * z);
  out[0] = x / l;
  out[1] = y / l;
  out[2] = z / l;
  return out;
}

/** The cell id (as cubeCell numbers them) of cell (i, j) of face f, which may lie past the face's edge. */
function cellAcross(f: number, i: number, j: number, n: number): number {
  if (i >= 0 && j >= 0 && i < n && j < n) return (f * n + i) * n + j;
  const u = (2 * (i + 0.5)) / n - 1;
  const v = (2 * (j + 0.5)) / n - 1;
  const s = f % 2 === 0 ? 1 : -1;
  // Past the edge the cube point leaves the face; along it, it lands on the neighbouring one.
  if (f < 2) return cubeCell(s, u, v, n);
  if (f < 4) return cubeCell(u, s, v, n);
  return cubeCell(u, v, s, n);
}

const angle = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));

export class CityGround implements Landform {
  readonly kind = 'city';
  readonly name = 'the City';
  readonly district = -1;
  readonly centre: Vec3;
  readonly reach: number;
  readonly shapeWidth = CITY_GROUND.shapeWidth;
  readonly bank = CITY_GROUND.bank;
  /** The skate pieces standing on the squares (squares.ts), set by the planner: the ground rises to each one's plane. */
  spots: Spot[] = [];
  readonly rim: Vec3[] = [];
  readonly map: CityMap;
  readonly level: number;
  /** The carriageway's radius. */
  readonly road: number;
  /** Radius true metres are measured at. */
  readonly Rm: number;
  /** Outline pieces: endpoints (unit), block, road and pavement. */
  private readonly P: Float64Array;
  private readonly pBlock: Int32Array;
  private readonly pRoad: Int32Array;
  private readonly pPav: Float64Array;
  private readonly blockLevel: Float64Array;
  /** The index: per cell, its pieces; its blocks (block · 2 + 1 when the cell's centre is inside it); its state. */
  private readonly N: number;
  private readonly cStart: Int32Array;
  private readonly cItems: Int32Array;
  private readonly bStart: Int32Array;
  private readonly bItems: Int32Array;
  /** Cells without pieces: the block holding them, -1 for road or outside. */
  private readonly state: Int32Array;
  private readonly flags = new Uint8Array(64);
  private readonly bd: Boundary = { d: 0, shore: false, side: 0 };
  private readonly cc: Vec3 = [0, 0, 0];
  /** The block of the last `field` answer (-1: carriageway). */
  private blk = -1;
  /** The block nearest the last `field` call's point (its own, or the one whose kerb is nearest), and per block its district's colour slot. */
  private nearBlk = -1;
  private blockColour: Int8Array | null = null;
  /** Mesh tiles. */
  private readonly NF: number;
  private readonly NT: number;
  readonly pieces: CityPiece[] = [];
  private builtRails: RailSpec[] | null = null;
  /** Rail groups, their rails as built, and what is poured over the city (see setCover). */
  private groups: { of: Int32Array; count: number; tiles: Map<number, number[]> } | null = null;
  private groupCache: (RailSpec[] | undefined)[] | null = null;
  private cover: Landform[] = [];
  /**
   * The pieces as the ground sees them, 9 numbers each: centre (unit), its forward (unit tangent), half extents across
   * and along (true metres); and a cube-map index of them (cells of PIECE_CELLS per face edge).
   */
  private pc = new Float64Array(0);
  private pStart = new Int32Array(6 * PIECE_CELLS * PIECE_CELLS + 1);
  private pItems = new Int32Array(0);
  private meshes = new Map<number, LandformMesh>();

  constructor(
    readonly id: number,
    plan: CityPlan,
    /** The planet's radius. */
    readonly R: number,
    /** The sea's radius: the sea wall's foot stands under it. */
    readonly seaRadius: number,
  ) {
    const map = (this.map = new CityMap(plan));
    this.level = plan.level;
    this.road = plan.level - KERB.height;
    this.Rm = map.metresRadius;
    this.centre = map.centre;
    this.reach = Math.min(Math.PI, map.reach + (EDGE.shoulder + this.shapeWidth + 25) / R);
    this.blockLevel = Float64Array.from(map.blocks.map((b) => b.level));

    // The pieces.
    let total = 0;
    for (const b of map.blocks) total += b.ring.length;
    this.P = new Float64Array(total * 6);
    this.pBlock = new Int32Array(total);
    this.pRoad = new Int32Array(total);
    this.pPav = new Float64Array(total);
    let k = 0;
    let maxPav = GAP;
    map.blocks.forEach((b, bi) => {
      const n = b.ring.length;
      for (let q = 0; q < n; q++) {
        const a = b.ring[q];
        const c = b.ring[(q + 1) % n];
        this.P.set(a, k * 6);
        this.P.set(c, k * 6 + 3);
        this.pBlock[k] = bi;
        const e = b.pieceEdge[q];
        this.pRoad[k] = b.roads[e];
        this.pPav[k] = b.roads[e] >= 0 ? b.pavements[e] : GAP;
        maxPav = Math.max(maxPav, this.pPav[k]);
        k++;
      }
    });

    // The index: every cell within `list` metres of a piece lists it (a lattice of points round each piece, finer
    // than the smallest cell, marks the cells it falls in).
    const N = (this.N = Math.max(48, Math.ceil((2 * this.Rm) / CITY_GROUND.indexCell)));
    const cellMax = (2 * this.Rm) / N;
    const halfDiag = cellMax * 0.7072;
    const list = maxPav + KERB.face + halfDiag + 0.3;
    const cells = 6 * N * N;
    const lists: (number[] | undefined)[] = new Array(cells);
    const mark = new Int32Array(cells).fill(-1);
    const t1: Vec3 = [0, 0, 0];
    const t2: Vec3 = [0, 0, 0];
    for (let p = 0; p < total; p++) {
      const a: Vec3 = [this.P[p * 6], this.P[p * 6 + 1], this.P[p * 6 + 2]];
      const b: Vec3 = [this.P[p * 6 + 3], this.P[p * 6 + 4], this.P[p * 6 + 5]];
      const len = angle(a, b) * this.Rm;
      // Along the piece and across it (a tangent basis at its middle).
      const m: Vec3 = [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
      const ml = Math.hypot(m[0], m[1], m[2]);
      for (let i = 0; i < 3; i++) m[i] /= ml;
      let ex = b[0] - a[0];
      let ey = b[1] - a[1];
      let ez = b[2] - a[2];
      const ed = ex * m[0] + ey * m[1] + ez * m[2];
      ex -= m[0] * ed;
      ey -= m[1] * ed;
      ez -= m[2] * ed;
      const el = Math.hypot(ex, ey, ez) || 1;
      t1[0] = ex / el;
      t1[1] = ey / el;
      t1[2] = ez / el;
      t2[0] = m[1] * t1[2] - m[2] * t1[1];
      t2[1] = m[2] * t1[0] - m[0] * t1[2];
      t2[2] = m[0] * t1[1] - m[1] * t1[0];
      const W = list + 0.5;
      const step = Math.min(0.5, cellMax * 0.25);
      for (let x = -len / 2 - W; x <= len / 2 + W + 1e-9; x += step) {
        for (let y = -W; y <= W + 1e-9; y += step) {
          const gx = x / this.Rm;
          const gy = y / this.Rm;
          const c = cubeCell(m[0] + t1[0] * gx + t2[0] * gy, m[1] + t1[1] * gx + t2[1] * gy, m[2] + t1[2] * gx + t2[2] * gy, N);
          if (mark[c] === p) continue;
          mark[c] = p;
          (lists[c] ?? (lists[c] = [])).push(p);
        }
      }
    }
    this.cStart = new Int32Array(cells + 1);
    let items = 0;
    for (let c = 0; c < cells; c++) {
      this.cStart[c] = items;
      items += lists[c]?.length ?? 0;
    }
    this.cStart[cells] = items;
    this.cItems = new Int32Array(items);
    items = 0;
    for (const l of lists) if (l) for (const v of l) this.cItems[items++] = v;

    // Per cell: the blocks of its pieces and whether its centre is inside each; cells without pieces: their block.
    this.state = new Int32Array(cells).fill(-1);
    const bLists: (number[] | undefined)[] = new Array(cells);
    const capCos = Math.cos(Math.min(Math.PI, map.reach + 25 / this.Rm));
    const hit = map.hit(this.centre);
    const cc: Vec3 = [0, 0, 0];
    for (let c = 0; c < cells; c++) {
      const f = Math.floor(c / (N * N));
      const i = Math.floor(c / N) % N;
      const j = c % N;
      gridDir(f, i + 0.5, j + 0.5, N, cc);
      if (cc[0] * this.centre[0] + cc[1] * this.centre[1] + cc[2] * this.centre[2] < capCos) continue;
      const l = lists[c];
      let inside = -1;
      if (l) {
        const blocks = [...new Set(l.map((p) => this.pBlock[p]))].sort((x, y) => x - y);
        for (const bi of blocks) if (this.ringContains(bi, cc)) inside = bi;
        if (inside < 0) {
          map.hit(cc, hit);
          // (Only a block whose ring is not listed here: a listed one was decided by its ring, which the plan's chart
          // polygon differs from by millimetres.)
          if (hit.block >= 0 && hit.distance < 0 && !blocks.includes(hit.block)) inside = hit.block;
        }
        if (inside >= 0 && !blocks.includes(inside)) blocks.push(inside);
        bLists[c] = blocks.map((bi) => bi * 2 + (bi === inside ? 1 : 0));
      } else {
        map.hit(cc, hit);
        this.state[c] = hit.block >= 0 && hit.distance < 0 ? hit.block : -1;
      }
    }
    this.bStart = new Int32Array(cells + 1);
    items = 0;
    for (let c = 0; c < cells; c++) {
      this.bStart[c] = items;
      items += bLists[c]?.length ?? 0;
    }
    this.bStart[cells] = items;
    this.bItems = new Int32Array(items);
    items = 0;
    for (const l of bLists) if (l) for (const v of l) this.bItems[items++] = v;

    // Mesh tiles: the cube-map grid of tiles over the city, kept where any point lies within the poured ground.
    this.NT = Math.max(1, Math.ceil((2 * this.Rm) / (CITY_GROUND.meshCell * CITY_GROUND.tile)));
    this.NF = this.NT * CITY_GROUND.tile;
    const tileAngle = (2 / this.NT) * 1.5;
    const d: Vec3 = [0, 0, 0];
    for (let f = 0; f < 6; f++) {
      for (let ti = 0; ti < this.NT; ti++) {
        for (let tj = 0; tj < this.NT; tj++) {
          const mid = gridDir(f, (ti + 0.5) * CITY_GROUND.tile, (tj + 0.5) * CITY_GROUND.tile, this.NF, [0, 0, 0]);
          if (angle(mid, this.centre) > map.reach + tileAngle) continue;
          let keep = false;
          for (let i = 0; i <= CITY_GROUND.tile && !keep; i++) {
            for (let j = 0; j <= CITY_GROUND.tile && !keep; j++) {
              gridDir(f, ti * CITY_GROUND.tile + i, tj * CITY_GROUND.tile + j, this.NF, d);
              if (map.boundary(d, this.bd).d <= EDGE.featherWidth + 2 * CITY_GROUND.meshCell) keep = true;
            }
          }
          if (!keep) continue;
          let far = 0;
          for (const [ci, cj] of [
            [0, 0],
            [1, 0],
            [0, 1],
            [1, 1],
          ])
            far = Math.max(far, angle(mid, gridDir(f, (ti + ci) * CITY_GROUND.tile, (tj + cj) * CITY_GROUND.tile, this.NF, d)));
          const key = (f * this.NT + ti) * this.NT + tj;
          const self = this;
          this.pieces.push({ key, centre: mid, reach: far, mesh: () => this.tileMesh(key), get groups() { return self.tileGroups(key); } });
        }
      }
    }
  }

  /** Whether block bi's outline holds `p` (parity in the gnomonic plane at p; build time only). */
  private ringContains(bi: number, p: Vec3): boolean {
    const ring = this.map.blocks[bi].ring;
    // A tangent basis at p.
    const ax = Math.abs(p[0]) < 0.9 ? 1 : 0;
    const ay = ax ? 0 : 1;
    let u0 = ay * p[2] - 0 * p[1];
    let u1 = 0 * p[0] - ax * p[2];
    let u2 = ax * p[1] - ay * p[0];
    const ul = Math.hypot(u0, u1, u2);
    u0 /= ul;
    u1 /= ul;
    u2 /= ul;
    const w0 = p[1] * u2 - p[2] * u1;
    const w1 = p[2] * u0 - p[0] * u2;
    const w2 = p[0] * u1 - p[1] * u0;
    let inside = false;
    const n = ring.length;
    for (let k = 0; k < n; k++) {
      const a = ring[k];
      const b = ring[(k + 1) % n];
      const ca = a[0] * p[0] + a[1] * p[1] + a[2] * p[2];
      const cb = b[0] * p[0] + b[1] * p[1] + b[2] * p[2];
      if (ca <= 0 || cb <= 0) continue;
      const xa = (a[0] * u0 + a[1] * u1 + a[2] * u2) / ca;
      const za = (a[0] * w0 + a[1] * w1 + a[2] * w2) / ca;
      const xb = (b[0] * u0 + b[1] * u1 + b[2] * u2) / cb;
      const zb = (b[0] * w0 + b[1] * w1 + b[2] * w2) / cb;
      if (za > 0 !== zb > 0 && 0 < ((xb - xa) * (0 - za)) / (zb - za) + xa) inside = !inside;
    }
    return inside;
  }

  /**
   * The kerb field at `dir` (unit): true metres from the kerb line, positive on the carriageway side; sets `blk` to
   * the block whose ground it is (-1 on the carriageway). Allocation-free.
   */
  field(dir: Vec3): number {
    const N = this.N;
    const c = cubeCell(dir[0], dir[1], dir[2], N);
    const a0 = this.cStart[c];
    const a1 = this.cStart[c + 1];
    if (a0 === a1) {
      const st = this.state[c];
      this.blk = st;
      this.nearBlk = st;
      return st >= 0 ? -BIG : BIG;
    }
    const px = dir[0];
    const py = dir[1];
    const pz = dir[2];
    // The cell's centre in the gnomonic plane at p (inside/outside is known there; crossings on the way change it).
    const f = Math.floor(c / (N * N));
    const ci = Math.floor(c / N) % N;
    const cj = c % N;
    const cc = gridDir(f, ci + 0.5, cj + 0.5, N, this.cc);
    let k = 1 / (cc[0] * px + cc[1] * py + cc[2] * pz);
    const Cx = cc[0] * k - px;
    const Cy = cc[1] * k - py;
    const Cz = cc[2] * k - pz;
    const b0 = this.bStart[c];
    const nb = this.bStart[c + 1] - b0;
    const flags = this.flags;
    for (let q = 0; q < nb; q++) flags[q] = this.bItems[b0 + q] & 1;
    const P = this.P;
    let best = BIG;
    let bestBlk = -1;
    let near = BIG;
    let nearPav = 0;
    for (let it = a0; it < a1; it++) {
      const p = this.cItems[it];
      const o = p * 6;
      k = 1 / (P[o] * px + P[o + 1] * py + P[o + 2] * pz);
      const Ax = P[o] * k - px;
      const Ay = P[o + 1] * k - py;
      const Az = P[o + 2] * k - pz;
      k = 1 / (P[o + 3] * px + P[o + 4] * py + P[o + 5] * pz);
      const Bx = P[o + 3] * k - px;
      const By = P[o + 4] * k - py;
      const Bz = P[o + 5] * k - pz;
      const Ex = Bx - Ax;
      const Ey = By - Ay;
      const Ez = Bz - Az;
      const l2 = Ex * Ex + Ey * Ey + Ez * Ez;
      let t = l2 > 0 ? -(Ax * Ex + Ay * Ey + Az * Ez) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const Dx = Ax + Ex * t;
      const Dy = Ay + Ey * t;
      const Dz = Az + Ez * t;
      const m = Math.atan(Math.sqrt(Dx * Dx + Dy * Dy + Dz * Dz)) * this.Rm;
      if (m < near) {
        near = m;
        nearPav = this.pPav[p];
      }
      const v = m - this.pPav[p];
      if (v < best) {
        best = v;
        bestBlk = this.pBlock[p];
      }
      // Does the way from p to the cell's centre cross this piece? (Signs of p · (X × Y) in the plane at p.)
      const oA = px * (Ay * Ez - Az * Ey) + py * (Az * Ex - Ax * Ez) + pz * (Ax * Ey - Ay * Ex);
      const oC = px * ((Ay - Cy) * Ez - (Az - Cz) * Ey) + py * ((Az - Cz) * Ex - (Ax - Cx) * Ez) + pz * ((Ax - Cx) * Ey - (Ay - Cy) * Ex);
      if (oA > 0 !== oC > 0) {
        const o1 = px * (Cy * Az - Cz * Ay) + py * (Cz * Ax - Cx * Az) + pz * (Cx * Ay - Cy * Ax);
        const o2 = px * (Cy * Bz - Cz * By) + py * (Cz * Bx - Cx * Bz) + pz * (Cx * By - Cy * Bx);
        if (o1 > 0 !== o2 > 0) {
          const bb = this.pBlock[p];
          for (let q = 0; q < nb; q++) if (this.bItems[b0 + q] >> 1 === bb) flags[q] ^= 1;
        }
      }
    }
    for (let q = 0; q < nb; q++) {
      if (flags[q]) {
        this.blk = this.bItems[b0 + q] >> 1;
        this.nearBlk = this.blk;
        // Inside, the kerb line lies the nearest edge's pavement beyond it: the field keeps falling inward.
        return -near - nearPav;
      }
    }
    this.blk = best <= 0 ? bestBlk : -1;
    this.nearBlk = bestBlk;
    return best;
  }

  /**
   * The colour slot (DISTRICT_COLOURS) of the district whose block is nearest the last `field` call's point: kerbs,
   * kerb rails and the pavement's paint take it, so the ground says which district you are in. -1: none.
   */
  nearColour(): number {
    if (!this.blockColour) {
      const plan = this.map.plan;
      this.blockColour = Int8Array.from(plan.blocks.map((b) => plan.districts[b.district]?.colour ?? -1));
    }
    return this.nearBlk >= 0 ? this.blockColour[this.nearBlk] : -1;
  }

  /** The colour slot of the district nearest `p` (any length). */
  colourAt(p: Vec3): number {
    const l = Math.hypot(p[0], p[1], p[2]) || 1;
    this.field([p[0] / l, p[1] / l, p[2] / l]);
    return this.nearColour();
  }

  /** The height of the street surface for kerb field `s` (`blk` set by `field`). */
  /**
   * How far the ground at `dir` rises over the level to meet a piece standing near it: to the piece's flat plane (its
   * centre at the level) under its footprint grown by half a metre, blending back to 0 over PIECE_BLEND; where two
   * blends meet they add (squares.ts keeps pieces far enough apart that no blend reaches another footprint). Allocation-free.
   */
  lift(dir: Vec3): number {
    const c = cubeCell(dir[0], dir[1], dir[2], PIECE_CELLS);
    const a = this.pStart[c];
    const b = this.pStart[c + 1];
    if (a === b) return 0;
    const P = this.pc;
    let best = 0;
    for (let k = a; k < b; k++) {
      const o = this.pItems[k] * 9;
      // Only on the piece's own block: the blend ends at its outline (squares.ts keeps it inside).
      if (P[o + 8] !== this.blk) continue;
      const cx = P[o];
      const cy = P[o + 1];
      const cz = P[o + 2];
      const cd = dir[0] * cx + dir[1] * cy + dir[2] * cz;
      if (cd <= 0.5) continue;
      // Gnomonic: the point on the piece's tangent plane under dir, in metres from its centre.
      const gx = (dir[0] / cd - cx) * this.Rm;
      const gy = (dir[1] / cd - cy) * this.Rm;
      const gz = (dir[2] / cd - cz) * this.Rm;
      const fx = P[o + 3];
      const fy = P[o + 4];
      const fz = P[o + 5];
      const along = gx * fx + gy * fy + gz * fz;
      // Across: the forward turned a quarter about the centre (c × f).
      const across = gx * (cy * fz - cz * fy) + gy * (cz * fx - cx * fz) + gz * (cx * fy - cy * fx);
      const ox = Math.max(0, Math.abs(across) - P[o + 6] - 0.5);
      const oz = Math.max(0, Math.abs(along) - P[o + 7] - 0.5);
      const out = Math.sqrt(ox * ox + oz * oz);
      // On its own (grown) footprint a piece's plane is the ground: a neighbour's blend never lifts it.
      if (out === 0) return this.level / cd - this.level;
      if (out >= PIECE_BLEND) continue;
      const u = out / PIECE_BLEND;
      const w = 1 - u * u * (3 - 2 * u);
      // Summed, not the larger: the larger of two blends is a crease where they cross, which a mesh cuts 2 cm under.
      best += w * (this.level / cd - this.level);
    }
    return best;
  }

  /** True when the blend round a piece (where the ground curves) comes within `metres` of `dir` (mesh refinement). */
  nearPiece(dir: Vec3, metres: number): boolean {
    const c = cubeCell(dir[0], dir[1], dir[2], PIECE_CELLS);
    const P = this.pc;
    for (let k = this.pStart[c]; k < this.pStart[c + 1]; k++) {
      const o = this.pItems[k] * 9;
      const cd = dir[0] * P[o] + dir[1] * P[o + 1] + dir[2] * P[o + 2];
      if (cd <= 0.5) continue;
      const gx = (dir[0] / cd - P[o]) * this.Rm;
      const gy = (dir[1] / cd - P[o + 1]) * this.Rm;
      const gz = (dir[2] / cd - P[o + 2]) * this.Rm;
      const along = gx * P[o + 3] + gy * P[o + 4] + gz * P[o + 5];
      const across = gx * (P[o + 1] * P[o + 5] - P[o + 2] * P[o + 4]) + gy * (P[o + 2] * P[o + 3] - P[o] * P[o + 5]) + gz * (P[o] * P[o + 4] - P[o + 1] * P[o + 3]);
      const ox = Math.abs(across) - P[o + 6] - 0.5;
      const oz = Math.abs(along) - P[o + 7] - 0.5;
      // Signed distance off the grown footprint (negative inside it).
      const out = ox > 0 || oz > 0 ? Math.hypot(Math.max(0, ox), Math.max(0, oz)) : Math.max(ox, oz);
      if (out > -metres && out < PIECE_BLEND + metres) return true;
    }
    return false;
  }

  /** The pieces standing on the city's ground (the planner's, from squares.ts): indexed for `lift`. */
  setPieces(spots: Spot[], blocks: readonly number[]): void {
    this.spots = spots;
    const n = spots.length;
    const pc = new Float64Array(n * 9);
    const lists: number[][] = Array.from({ length: 6 * PIECE_CELLS * PIECE_CELLS }, () => []);
    spots.forEach((sp, i) => {
      const sh = SPOT_SHAPES[sp.kind];
      pc.set([...sp.dir, ...sp.heading, sh.halfWidth, sh.halfLength, blocks[i]], i * 9);
      const reach = Math.hypot(sh.halfWidth, sh.halfLength) + 0.5 + PIECE_BLEND;
      // Every index cell whose centre is within the reach plus a cell's half diagonal.
      const cellMax = (2 * this.Rm) / PIECE_CELLS;
      const cos = Math.cos((reach + cellMax) / this.Rm);
      const d: Vec3 = [0, 0, 0];
      for (let f = 0; f < 6; f++) {
        for (let a = 0; a < PIECE_CELLS; a++) {
          for (let b = 0; b < PIECE_CELLS; b++) {
            gridDir(f, a + 0.5, b + 0.5, PIECE_CELLS, d);
            if (d[0] * sp.dir[0] + d[1] * sp.dir[1] + d[2] * sp.dir[2] > cos) lists[(f * PIECE_CELLS + a) * PIECE_CELLS + b].push(i);
          }
        }
      }
    });
    const start = new Int32Array(lists.length + 1);
    for (let c = 0; c < lists.length; c++) start[c + 1] = start[c] + lists[c].length;
    const items = new Int32Array(start[lists.length]);
    for (let c = 0; c < lists.length; c++) items.set(lists[c], start[c]);
    this.pc = pc;
    this.pStart = start;
    this.pItems = items;
  }

  private zone(s: number): number {
    if (s >= KERB.face) return this.road;
    const top = this.blk >= 0 ? this.blockLevel[this.blk] : this.level;
    if (s <= 0) return top;
    return top + (this.road - top) * (s / KERB.face);
  }

  /** The height a mesh vertex gets: the function, with a vertex made on the outline at the shore counted inside. */
  vertexHeight(d: Vec3, bd: number, shore: boolean, s: number): number {
    if (bd > SLACK && !shore) return this.level - EDGE.featherDrop * Math.min(1, bd / EDGE.featherWidth);
    this.field(d);
    return this.zone(s) + (s < 0 && this.blk >= 0 ? this.lift(d) : 0);
  }

  /** The poured radius at `dir` given its boundary distance `bd` (inland feather beyond it; shore: none). */
  private heightAt(dir: Vec3, bd: number, shore: boolean): number {
    // (Slack: a mesh's chord along the curved outline or feather's end strays up to a centimetre past it.)
    if (bd > SLACK) {
      if (shore || bd > EDGE.featherWidth + SLACK) return NaN;
      return this.level - EDGE.featherDrop * Math.min(1, bd / EDGE.featherWidth);
    }
    const s = this.streetS(dir, bd);
    return this.zone(s) + (s < 0 && this.blk >= 0 ? this.lift(dir) : 0);
  }

  /**
   * The kerb field as the street is poured: never above minus the distance to the outline, so beyond the outline it is
   * pavement (the feather starts at the pavement's level) and no kerb line runs out there.
   */
  streetS(dir: Vec3, bd: number): number {
    const s = this.field(dir);
    return s < -bd ? s : -bd;
  }

  /** Inside the outline: the city's ground is all the ground there is. */
  covers(dir: Vec3): boolean {
    return this.map.boundary(dir, this.bd).d < 0;
  }

  surface(dir: Vec3): number {
    const b = this.map.boundary(dir, this.bd);
    return this.heightAt(dir, b.d, b.side > SLACK);
  }

  edge(dir: Vec3, out: EdgeHit): boolean {
    const b = this.map.boundary(dir, this.bd);
    out.slope = 0;
    out.dip = 0;
    if (b.d > EDGE.shoulder + this.shapeWidth + 25) return false;
    out.d = b.d;
    out.r = this.level;
    // Beyond the sea wall the ground lies at its foot under the water and banks on from there (a knoll of natural
    // ground left standing by the wall would poke up through the quay in the coarse triangles across the outline).
    if (b.d > 0 && b.shore) out.dip = this.level - EDGE.grassDrop - (this.seaRadius - CITY_GROUND.wallFoot);
    if (b.d < 0) {
      const s = this.streetS(dir, b.d);
      out.surface = this.zone(s) + (s < 0 && this.blk >= 0 ? this.lift(dir) : 0);
      out.sink = -b.d < EDGE.sinkBand ? EDGE.sink : EDGE.sinkDeep;
    }
    return true;
  }

  footprint(step: number, visit: (dir: Vec3, knot: number) => void, wants?: (dir: Vec3) => boolean): void {
    const T = CITY_GROUND.tile;
    // Grid points at most `step` apart (a cube grid's cells are widest at a face's middle).
    const per = Math.ceil((T * (2 * this.Rm)) / this.NF / step);
    const d: Vec3 = [0, 0, 0];
    for (const pc of this.pieces) {
      const f = Math.floor(pc.key / (this.NT * this.NT));
      const ti = Math.floor(pc.key / this.NT) % this.NT;
      const tj = pc.key % this.NT;
      for (let i = 0; i <= per; i++) {
        for (let j = 0; j <= per; j++) {
          gridDir(f, ti * T + (i * T) / per, tj * T + (j * T) / per, this.NF, d);
          // (The outline test is most of the cost: the index has a point in this cell already, it is not made.)
          if (wants && !wants(d)) continue;
          const b = this.map.boundary(d, this.bd);
          if (b.d > (b.side > SLACK ? 0.6 : EDGE.featherWidth + 0.6)) continue;
          visit([d[0], d[1], d[2]], -1);
        }
      }
    }
  }

  /**
   * The city's ground for a planet seen from orbit (the title), drawn only: the mesh cells (`CITY_GROUND.meshCell`
   * across, `cells` of them per triangle pair) cut once along the kerb line and the outline, with no finer cells.
   * Pavements, squares, quays and medians lie at their level in their district's colour, carriageways a kerb lower;
   * the kerb's face and the sea wall stand as plain walls between them. No pieces' feather, no rails. One pass over
   * every tile, about 3 field queries per grid point: a tenth of the full tiles' cost. Normals are the direction out.
   */
  coarseMesh(cells = 1): { positions: Float32Array; paint: Uint8Array; district: Int8Array; indices: Uint32Array } {
    const T = CITY_GROUND.tile;
    const N = Math.max(1, Math.round(T / cells));
    const step = T / N;
    const pos: number[] = [];
    const paint: number[] = [];
    const district: number[] = [];
    const idx: number[] = [];
    const foot = this.seaRadius - CITY_GROUND.wallFoot;
    const d: Vec3 = [0, 0, 0];
    /**
     * A point: its kerb field `s`, `q` (at most 0 on the poured ground: the outline at the shore, the feather's end
     * inland), its radius on the pavement and on the carriageway, its colour slot, and its vertices once made
     * (pavement side, carriageway side, the sea wall's foot).
     */
    type P = { d: Vec3; s: number; q: number; shore: boolean; bd: number; pave: number; road: number; colour: number; v: [number, number, number] };
    const sample = (dir: Vec3): P => {
      const b = this.map.boundary(dir, this.bd);
      const shore = b.side > SLACK;
      const s = this.streetS(dir, b.d);
      const pave = b.d > SLACK && !shore ? this.level - EDGE.featherDrop * Math.min(1, b.d / EDGE.featherWidth) : this.zone(Math.min(s, 0)) + (this.blk >= 0 ? this.lift(dir) : 0);
      const road = b.d > SLACK && !shore ? pave : this.zone(Math.max(s, KERB.face));
      return { d: [dir[0], dir[1], dir[2]], s, q: shore ? b.d : b.d - EDGE.featherWidth, shore, bd: b.d, pave, road, colour: this.nearColour(), v: [-1, -1, -1] };
    };
    /** `p`'s vertex on the pavement side (0), the carriageway side (1) or at the sea wall's foot (2), made once. */
    const vertex = (p: P, k: 0 | 1 | 2): number => {
      if (p.v[k] >= 0) return p.v[k];
      const r = k === 0 ? p.pave : k === 1 ? p.road : foot;
      pos.push(p.d[0] * r, p.d[1] * r, p.d[2] * r);
      paint.push(k === 2 || p.bd > 1e-3 ? PAINT.rim : k === 0 ? PAINT.concrete : PAINT.gap);
      district.push(p.colour);
      return (p.v[k] = pos.length / 3 - 1);
    };
    /** Where the linear `f` crosses 0 between a and b, sampled afresh (and the field left set there). */
    const cross = (a: P, b: P, fa: number, fb: number): P => {
      const t = fa / (fa - fb);
      const x = a.d[0] + (b.d[0] - a.d[0]) * t;
      const y = a.d[1] + (b.d[1] - a.d[1]) * t;
      const z = a.d[2] + (b.d[2] - a.d[2]) * t;
      const l = Math.sqrt(x * x + y * y + z * z);
      d[0] = x / l;
      d[1] = y / l;
      d[2] = z / l;
      return sample(d);
    };
    /** The part of a polygon where `f` is at most 0, and the crossings made (in order round it). */
    const clip = (poly: P[], f: (p: P) => number): { poly: P[]; cuts: P[] } => {
      const out: P[] = [];
      const cuts: P[] = [];
      for (let k = 0; k < poly.length; k++) {
        const a = poly[k];
        const b = poly[(k + 1) % poly.length];
        const fa = f(a);
        const fb = f(b);
        if (fa <= 0) out.push(a);
        if ((fa <= 0) !== (fb <= 0)) {
          const c = cross(a, b, fa, fb);
          out.push(c);
          cuts.push(c);
        }
      }
      return { poly: out, cuts };
    };
    const fan = (ids: number[]) => {
      for (let k = 1; k + 1 < ids.length; k++) idx.push(ids[0], ids[k], ids[k + 1]);
    };
    /** A wall between two edges (top a-b, bottom c-d). */
    const wall = (a: number, b: number, c: number, e: number) => idx.push(a, b, e, a, e, c);
    const tri = (poly: P[]) => {
      // Off the poured ground (past the sea wall, or the feather's end): nothing.
      const inside = clip(poly, (p) => p.q);
      if (inside.poly.length < 3) return;
      // The sea wall: down from the quay's edge to its foot.
      if (inside.cuts.length === 2 && inside.cuts[0].shore && inside.cuts[1].shore) {
        const [a, b] = inside.cuts;
        wall(vertex(a, 0), vertex(b, 0), vertex(a, 2), vertex(b, 2));
      }
      // Pavement (s at most 0) and carriageway (the rest), with the kerb's face between.
      const walk = clip(inside.poly, (p) => p.s);
      const road = clip(inside.poly, (p) => -p.s);
      if (walk.poly.length >= 3) fan(walk.poly.map((p) => vertex(p, 0)));
      if (road.poly.length >= 3) fan(road.poly.map((p) => vertex(p, 1)));
      if (walk.cuts.length === 2) {
        const [a, b] = walk.cuts;
        wall(vertex(a, 0), vertex(b, 0), vertex(a, 1), vertex(b, 1));
      }
    };
    const grid: P[] = new Array((N + 1) * (N + 1));
    for (const pc of this.pieces) {
      const f = Math.floor(pc.key / (this.NT * this.NT));
      const i0 = (Math.floor(pc.key / this.NT) % this.NT) * T;
      const j0 = (pc.key % this.NT) * T;
      for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) grid[i * (N + 1) + j] = sample(gridDir(f, i0 + i * step, j0 + j * step, this.NF, d));
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          const a = grid[i * (N + 1) + j];
          const b = grid[(i + 1) * (N + 1) + j];
          const c = grid[(i + 1) * (N + 1) + j + 1];
          const e = grid[i * (N + 1) + j + 1];
          // Skip a cell wholly off the poured ground.
          if (a.q > 0 && b.q > 0 && c.q > 0 && e.q > 0) continue;
          tri([a, b, c]);
          tri([a, c, e]);
        }
      }
    }
    return { positions: Float32Array.from(pos), paint: Uint8Array.from(paint), district: Int8Array.from(district), indices: Uint32Array.from(idx) };
  }

  signature(): number[] {
    const out = [this.level, this.map.blocks.length, ...this.centre.map((v) => v * this.R)];
    for (const b of this.map.blocks) {
      out.push(b.level, b.ring.length);
      for (const p of b.ring) out.push(p[0] * this.R, p[1] * this.R, p[2] * this.R);
      for (let e = 0; e < b.roads.length; e++) out.push(b.roads[e], b.pavements[e]);
    }
    out.push(this.spots.length);
    for (const sp of this.spots) out.push(...sp.dir.map((v) => v * this.R), ...sp.heading);
    return out;
  }

  /** The kerb rails: one along each kerb line, closed round a block where the kerb goes all the way round. */
  get rails(): readonly RailSpec[] {
    if (!this.builtRails) this.builtRails = this.buildRails();
    return this.builtRails;
  }

  /** Every tile merged (tests and tools; the client draws `pieces` one by one). */
  mesh(): LandformMesh {
    const ms = this.pieces.map((p) => p.mesh());
    let V = 0;
    let I = 0;
    for (const m of ms) {
      V += m.paint.length;
      I += m.parts[0].indices.length;
    }
    const positions = new Float32Array(V * 3);
    const paint = new Uint8Array(V);
    const district = new Int8Array(V);
    const indices = new Uint32Array(I);
    let v = 0;
    let i = 0;
    for (const m of ms) {
      positions.set(m.positions, v * 3);
      paint.set(m.paint, v);
      district.set(m.district, v);
      const idx = m.parts[0].indices;
      for (let k = 0; k < idx.length; k++) indices[i + k] = idx[k] + v;
      v += m.paint.length;
      i += idx.length;
    }
    return { positions, paint, district, parts: [{ tag: { name: 'city', transition: null, topRadius: null }, indices }] };
  }

  /** A tile's mesh (cached). */
  private tileMesh(key: number): LandformMesh {
    let m = this.meshes.get(key);
    if (!m) {
      m = new TileBuilder(this, key).build();
      this.meshes.set(key, m);
    }
    return m;
  }

  /** @internal Grid geometry for the tile builder. */
  get grid(): { NF: number; NT: number; map: CityMap } {
    return { NF: this.NF, NT: this.NT, map: this.map };
  }

  /**
   * The kerb rails, traced per block from its outline (no mesh): each road-facing outline piece offset out by its
   * pavement, an arc round each convex corner, every point moved onto the rail's line by the kerb field (whose
   * gradient there is the offset's normal), and cut where there is no kerb (the outline, a square beside, poured
   * ground over it). Blocks whose kerbs run into each other form a group, and a group's pieces are chained into
   * rails, so a grind carries on from one block's kerb to the next.
   */
  private buildRails(): RailSpec[] {
    const out: RailSpec[] = [];
    for (let g = 0; g < this.groupCount; g++) for (const r of this.groupRails(g)) out.push(r);
    return out;
  }

  /** Number of rail groups (blocks whose kerb lines may join). */
  get groupCount(): number {
    return this.groupsOf().count;
  }

  /** The rails of one group (built once, cached): the client builds them with the first tile that lists the group. */
  groupRails(g: number): readonly RailSpec[] {
    const cache = this.groupCache ?? (this.groupCache = new Array<RailSpec[] | undefined>(this.groupCount));
    let r = cache[g];
    if (!r) {
      r = this.traceGroup(g);
      cache[g] = r;
    }
    return r;
  }

  /**
   * Poured ground of other landforms laid over the city (the Loop's ends at the gates): no kerb rail runs under it.
   * Set by the planner once everything is planned; rails already built are traced again.
   */
  setCover(landforms: readonly Landform[]): void {
    this.cover = landforms.slice();
    this.groupCache = null;
    this.builtRails = null;
  }

  /** Union of blocks whose kerb capsules overlap (no road between them), and per tile the groups near it. */
  private groupsOf(): { of: Int32Array; count: number; tiles: Map<number, number[]> } {
    if (this.groups) return this.groups;
    const B = this.map.blocks.length;
    const parent = Int32Array.from({ length: B }, (_, i) => i);
    const find = (x: number): number => {
      while (parent[x] !== x) x = parent[x] = parent[parent[x]];
      return x;
    };
    const P = this.P;
    const cells = this.cStart.length - 1;
    // Least of the endpoint-to-segment chord distances (metres): enough to tell whether two capsules overlap.
    const segDist = (p: number, q: number) => {
      let best = Infinity;
      for (let pass = 0; pass < 2; pass++) {
        const s = pass === 0 ? p : q;
        const t = pass === 0 ? q : p;
        for (let e = 0; e <= 3; e += 3) {
          const x = P[s * 6 + e];
          const y = P[s * 6 + e + 1];
          const z = P[s * 6 + e + 2];
          const ax = P[t * 6];
          const ay = P[t * 6 + 1];
          const az = P[t * 6 + 2];
          const ex = P[t * 6 + 3] - ax;
          const ey = P[t * 6 + 4] - ay;
          const ez = P[t * 6 + 5] - az;
          const l2 = ex * ex + ey * ey + ez * ez;
          let u = l2 > 0 ? ((x - ax) * ex + (y - ay) * ey + (z - az) * ez) / l2 : 0;
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          best = Math.min(best, Math.hypot(ax + ex * u - x, ay + ey * u - y, az + ez * u - z));
        }
      }
      return best * this.Rm;
    };
    for (let c = 0; c < cells; c++) {
      const a0 = this.cStart[c];
      const a1 = this.cStart[c + 1];
      for (let i = a0; i < a1; i++) {
        const p = this.cItems[i];
        for (let j = i + 1; j < a1; j++) {
          const q = this.cItems[j];
          const bp = this.pBlock[p];
          const bq = this.pBlock[q];
          if (bp === bq || find(bp) === find(bq)) continue;
          if (segDist(p, q) < this.pPav[p] + this.pPav[q] + 0.05) parent[find(bp)] = find(bq);
        }
      }
    }
    const of = new Int32Array(B);
    const ids = new Map<number, number>();
    for (let b = 0; b < B; b++) {
      const r = find(b);
      let id = ids.get(r);
      if (id === undefined) ids.set(r, (id = ids.size));
      of[b] = id;
    }
    // Per tile, the groups with a kerb near it (an outline point within 4 m of the tile: the kerb lies a pavement off).
    const tiles = new Map<number, number[]>();
    const NT = this.NT;
    const q: Vec3 = [0, 0, 0];
    const k = 4 / this.Rm;
    this.map.blocks.forEach((b, bi) => {
      for (const d of b.ring) {
        const u: Vec3 = Math.abs(d[0]) < 0.9 ? norm([0, d[2], -d[1]]) : norm([d[2], 0, -d[0]]);
        const w: Vec3 = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
        for (let s = 0; s < 5; s++) {
          const dx = s === 1 ? 1 : s === 2 ? -1 : 0;
          const dy = s === 3 ? 1 : s === 4 ? -1 : 0;
          for (let i = 0; i < 3; i++) q[i] = d[i] + (u[i] * dx + w[i] * dy) * k;
          const t = cubeCell(q[0], q[1], q[2], NT);
          const l = tiles.get(t);
          if (!l) tiles.set(t, [of[bi]]);
          else if (!l.includes(of[bi])) l.push(of[bi]);
        }
      }
    });
    for (const l of tiles.values()) l.sort((x, y) => x - y);
    this.groups = { of, count: ids.size, tiles };
    return this.groups;
  }

  /** The rail groups with a kerb near tile `key` (the client builds their rails with the tile). */
  tileGroups(key: number): readonly number[] {
    return this.groupsOf().tiles.get(key) ?? [];
  }

  /**
   * The kerb field of block bi's own edges at `dir` (unit): the least of distance minus pavement over its pieces
   * listed in the index cell (as `field` measures them outside every block). Build time only.
   */
  private blockField(dir: Vec3, bi: number): number {
    const c = cubeCell(dir[0], dir[1], dir[2], this.N);
    const P = this.P;
    const px = dir[0];
    const py = dir[1];
    const pz = dir[2];
    let best = BIG;
    for (let it = this.cStart[c]; it < this.cStart[c + 1]; it++) {
      const p = this.cItems[it];
      if (this.pBlock[p] !== bi) continue;
      const o = p * 6;
      let k = 1 / (P[o] * px + P[o + 1] * py + P[o + 2] * pz);
      const Ax = P[o] * k - px;
      const Ay = P[o + 1] * k - py;
      const Az = P[o + 2] * k - pz;
      k = 1 / (P[o + 3] * px + P[o + 4] * py + P[o + 5] * pz);
      const Ex = P[o + 3] * k - px - Ax;
      const Ey = P[o + 4] * k - py - Ay;
      const Ez = P[o + 5] * k - pz - Az;
      const l2 = Ex * Ex + Ey * Ey + Ez * Ez;
      let t = l2 > 0 ? -(Ax * Ex + Ay * Ey + Az * Ez) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const Dx = Ax + Ex * t;
      const Dy = Ay + Ey * t;
      const Dz = Az + Ez * t;
      best = Math.min(best, Math.atan(Math.sqrt(Dx * Dx + Dy * Dy + Dz * Dz)) * this.Rm - this.pPav[p]);
    }
    return best;
  }

  /** One group's rails: per block, the offset outline cut where there is no kerb, then the pieces chained. */
  private traceGroup(g: number): RailSpec[] {
    const { of } = this.groupsOf();
    const lines: { pts: Vec3[]; closed: boolean }[] = [];
    this.map.blocks.forEach((_, bi) => {
      if (of[bi] !== g) return;
      for (const l of this.traceBlock(bi)) lines.push(l);
    });
    // Chain open lines end to start (every outline runs the same way round, so the union's boundary does too).
    const open = lines.filter((l) => !l.closed);
    const done = lines.filter((l) => l.closed);
    const near = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < CHAIN_GAP;
    const used = new Uint8Array(open.length);
    for (let i = 0; i < open.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      let pts = open[i].pts.slice();
      for (let grown = true; grown; ) {
        grown = false;
        for (let j = 0; j < open.length; j++) {
          if (used[j]) continue;
          const o = open[j].pts;
          if (near(pts[pts.length - 1], o[0])) {
            pts = pts.concat(o);
            used[j] = 1;
            grown = true;
          } else if (near(o[o.length - 1], pts[0])) {
            pts = o.concat(pts);
            used[j] = 1;
            grown = true;
          }
        }
      }
      const closed = pts.length > 3 && near(pts[0], pts[pts.length - 1]);
      done.push({ pts, closed });
    }
    const rails: RailSpec[] = [];
    for (const ch of done) {
      const pts = unspike(dropRepeats(ch.pts, ch.closed), ch.closed);
      if (pts.length < 2) continue;
      let len = 0;
      for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
      if (len < 1.5) continue;
      const knots = simplify(pts, ch.closed, CITY_GROUND.knotTolerance, CITY_GROUND.knotMax);
      if (knots.length < (ch.closed ? 3 : 2)) continue;
      rails.push({ name: `kerb ${g}.${rails.length}`, points: knots, closed: ch.closed, radius: KERB.railRadius, surfaceOffset: KERB.surfaceOffset, district: this.colourAt(knots[knots.length >> 1]), kerb: true });
    }
    return rails;
  }

  /**
   * One block's rail lines (planet metres): candidates on the offset outline and its corner arcs, each moved along
   * its normal onto the rail's line (where the kerb field is minus a rail's radius), kept where the kerb is real.
   */
  private traceBlock(bi: number): { pts: Vec3[]; closed: boolean }[] {
    const b = this.map.blocks[bi];
    const ring = b.ring;
    const n = ring.length;
    const Rm = this.Rm;
    const pav = (k: number) => {
      const e = b.pieceEdge[k];
      return b.roads[e] >= 0 ? b.pavements[e] : 0;
    };
    // Per piece: its unit tangent and its normal (in the tangent plane at its middle), the normal out of the block.
    const tang: Vec3[] = [];
    const nrm: Vec3[] = [];
    for (let k = 0; k < n; k++) {
      const a = ring[k];
      const c = ring[(k + 1) % n];
      const m = norm([a[0] + c[0], a[1] + c[1], a[2] + c[2]]);
      const t = norm([c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      tang.push(t);
      nrm.push(norm([t[1] * m[2] - t[2] * m[1], t[2] * m[0] - t[0] * m[2], t[0] * m[1] - t[1] * m[0]]));
    }
    // Which way is out: from the outline's own turning (every outline runs the same way round, a positive area in its
    // chart), never from the kerb field, which reads the same either side of an edge shared with a neighbouring block
    // and so left the choice to rounding.
    {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const p of ring) {
        cx += p[0];
        cy += p[1];
        cz += p[2];
      }
      let area = 0;
      for (let k = 0; k < n; k++) {
        const a = ring[k];
        const c = ring[(k + 1) % n];
        area += (a[1] * c[2] - a[2] * c[1]) * cx + (a[2] * c[0] - a[0] * c[2]) * cy + (a[0] * c[1] - a[1] * c[0]) * cz;
      }
      if (area < 0) for (const v of nrm) for (let i = 0; i < 3; i++) v[i] = -v[i];
    }
    const lines: { pts: Vec3[]; closed: boolean }[] = [];
    let cur: Vec3[] = [];
    let broke = false;
    const flush = () => {
      if (cur.length >= 2) lines.push({ pts: cur, closed: false });
      cur = [];
    };
    /** Moves `base` + normal · `off` onto the rail's line along the normal; keeps it where the kerb is real. */
    const put = (base: Vec3, o: Vec3, off: number) => {
      let x = off - KERB.railRadius;
      let d: Vec3 = base;
      let ok = false;
      for (let it = 0; it < 5; it++) {
        const k = x / Rm;
        d = norm([base[0] + o[0] * k, base[1] + o[1] * k, base[2] + o[2] * k]);
        const s = this.field(d);
        const err = s + KERB.railRadius;
        if (Math.abs(err) < 0.002) {
          ok = true;
          break;
        }
        x -= err;
        if (x < -0.5 || x > off + 1) break;
      }
      // This block's kerb, or as near as another's (two blocks' kerbs running on in one line along a road read the
      // same there, and which `field` names is rounding's choice).
      if (ok && this.blk !== bi && this.blockField(d, bi) > this.field(d) + 1e-6) ok = false;
      // Moved well out: another piece of this kerb lies farther out here (a wider pavement round the corner), and the
      // line goes on there; nothing to add, and no break.
      else if (ok && x - (off - KERB.railRadius) > 0.02) return;
      if (ok) {
        const top = this.blockLevel[bi] - KERB.railDrop;
        // The kerb's foot must lie inside the outline (beyond it the street is pavement: no kerb), and nothing poured
        // over it.
        if (this.map.boundary(d, this.bd).d > -0.2) ok = false;
        for (const lf of this.cover) if (ok && lf.surface(d) > top - 0.02) ok = false;
        if (ok) {
          cur.push([d[0] * top, d[1] * top, d[2] * top]);
          return;
        }
      }
      broke = true;
      flush();
    };
    // Start at a piece that follows a piece facing no road (anywhere when every piece faces a road).
    let k0 = 0;
    for (let k = 0; k < n; k++) {
      if (pav(k) > 0 && pav((k + n - 1) % n) <= 0) {
        k0 = k;
        break;
      }
    }
    for (let step = 0; step < n; step++) {
      const k = (k0 + step) % n;
      const p = pav(k);
      if (p <= 0) {
        broke = true;
        flush();
        continue;
      }
      const a = ring[k];
      const c = ring[(k + 1) % n];
      const len = angle(a, c) * Rm;
      const m = Math.max(1, Math.ceil(len / RAIL_STEP));
      for (let j = 0; j < m; j++) {
        const u = j / m;
        put(norm([a[0] + (c[0] - a[0]) * u, a[1] + (c[1] - a[1]) * u, a[2] + (c[2] - a[2]) * u]), nrm[k], p);
      }
      // The corner at c: where the outline turns away from the street (convex), an arc sweeping to the next normal.
      const kn = (k + 1) % n;
      const pn = pav(kn);
      if (pn <= 0) {
        // The kerb ends with this piece: its last point too (the next piece puts it only when it faces a road, so a
        // rail stopped up to a step short, and a kerb shorter than two steps beside another block's lost its rail).
        put(c, nrm[k], p);
        continue;
      }
      const turn = nrm[k][0] * tang[kn][0] + nrm[k][1] * tang[kn][1] + nrm[k][2] * tang[kn][2];
      const ang = Math.acos(Math.max(-1, Math.min(1, nrm[k][0] * nrm[kn][0] + nrm[k][1] * nrm[kn][1] + nrm[k][2] * nrm[kn][2])));
      if (turn > 0 && ang > 1e-3 && Math.abs(p - pn) < 1e-6) {
        // A concave corner: the two offset lines meet in a point on the bisector (a rail knot there, not a chord).
        const o = norm([nrm[k][0] + nrm[kn][0], nrm[k][1] + nrm[kn][1], nrm[k][2] + nrm[kn][2]]);
        put(c, o, p / Math.cos(ang / 2));
      } else if (turn < 0 && ang > 1e-3) {
        // The arc has the wider pavement's radius, and runs on past the narrower side's normal until it meets that
        // side's offset line.
        const rr = Math.max(p, pn);
        const a0 = p < pn ? -Math.acos(p / pn) : 0;
        const a1 = ang + (pn < p ? Math.acos(pn / p) : 0);
        const e1 = nrm[k];
        const dn = e1[0] * nrm[kn][0] + e1[1] * nrm[kn][1] + e1[2] * nrm[kn][2];
        const e2 = norm([nrm[kn][0] - e1[0] * dn, nrm[kn][1] - e1[1] * dn, nrm[kn][2] - e1[2] * dn]);
        const steps = Math.max(2, Math.ceil(((a1 - a0) * rr) / 0.3));
        for (let j = 0; j <= steps; j++) {
          const th = a0 + ((a1 - a0) * j) / steps;
          if (th <= 0 || th >= ang) {
            // Past either normal only while that side is the narrower (its own candidates are moved out there).
            if ((th <= 0 && p >= pn) || (th >= ang && pn >= p)) continue;
          }
          const cs = Math.cos(th);
          const sn = Math.sin(th);
          put(c, norm([e1[0] * cs + e2[0] * sn, e1[1] * cs + e2[1] * sn, e1[2] * cs + e2[2] * sn]), rr);
        }
      }
    }
    if (!broke && cur.length >= 3) {
      lines.push({ pts: cur, closed: true });
      cur = [];
    }
    flush();
    return lines;
  }
}

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Drops points where the line doubles back (a turn of more than 90 degrees): where two traced pieces meet a few
 * centimetres apart, or where a corner's arc and the next offset line overlap.
 */
/**
 * Drops a point within a centimetre of the one kept before it (and a closed line's last within one of its first):
 * where two blocks' kerbs meet, or a corner's arc ends on the next piece's first point, both put one there.
 */
function dropRepeats(pts: Vec3[], closed: boolean): Vec3[] {
  const out: Vec3[] = [];
  const far = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) >= 0.01;
  for (const p of pts) if (!out.length || far(out[out.length - 1], p)) out.push(p);
  while (closed && out.length > 1 && !far(out[out.length - 1], out[0])) out.pop();
  return out;
}

function unspike(pts: Vec3[], closed: boolean): Vec3[] {
  let out = pts.slice();
  for (let pass = 0; pass < 4; pass++) {
    const n = out.length;
    if (n < 3) return out;
    const keep: Vec3[] = [];
    let dropped = false;
    for (let i = 0; i < n; i++) {
      if ((!closed && (i === 0 || i === n - 1)) || dropped) {
        keep.push(out[i]);
        dropped = false;
        continue;
      }
      const a = out[(i - 1 + n) % n];
      const b = out[i];
      const c = out[(i + 1) % n];
      const d = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) + (b[2] - a[2]) * (c[2] - b[2]);
      if (d < 0) dropped = true;
      else keep.push(b);
    }
    if (keep.length === n) return out;
    out = keep;
  }
  return out;
}

/** Douglas-Peucker on a polyline (closed: split at the farthest pair), with knots never more than `max` apart. */
function simplify(pts: Vec3[], closed: boolean, tol: number, max: number): Vec3[] {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const keep = new Uint8Array(n);
  const dist = (p: Vec3, a: Vec3, b: Vec3) => {
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const ez = b[2] - a[2];
    const l2 = ex * ex + ey * ey + ez * ez;
    let t = l2 > 0 ? ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey + (p[2] - a[2]) * ez) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(a[0] + ex * t - p[0], a[1] + ey * t - p[1], a[2] + ez * t - p[2]);
  };
  const span = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const rec = (i: number, j: number) => {
    keep[i] = 1;
    keep[j % n] = 1;
    if (j - i < 2) return;
    let worst = -1;
    let wi = -1;
    for (let k = i + 1; k < j; k++) {
      const d = dist(pts[k], pts[i], pts[j % n]);
      if (d > worst) {
        worst = d;
        wi = k;
      }
    }
    if (worst > tol || span(pts[i], pts[j % n]) > max) {
      const m = worst > tol ? wi : (i + j) >> 1;
      rec(i, m);
      rec(m, j);
    }
  };
  if (closed) {
    let far = 0;
    let fi = 1;
    for (let k = 1; k < n; k++) {
      const d = span(pts[0], pts[k]);
      if (d > far) {
        far = d;
        fi = k;
      }
    }
    rec(0, fi);
    rec(fi, n);
  } else rec(0, n - 1);
  const out: Vec3[] = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(pts[k]);
  return out;
}

/** Iso-lines a cell's polygon is cut along: the kerb's top and foot, the outline, the feather's end, shore and inland. */
const ISO = 5;

/**
 * The shore/inland cut is made only within this many metres inside the outline (it is what the sea wall and the
 * feather need): deeper in, its line is the bearing of a switch, and all of them meet at the city's centre, where a
 * cell cut along several came out as overlapping slivers. Its value there is lifted to positive, continuously.
 */
const SIDE_DEPTH = 2;

/** The shore/inland cut's value: `side`, lifted to positive deeper than SIDE_DEPTH inside the outline. */
const sideCut = (side: number, bd: number) => Math.max(side, -bd - SIDE_DEPTH);

/** Steps across a cell's sides, in the order the ring runs: bottom, right, top, left. */
const ACROSS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

/**
 * Builds one tile's mesh as a quadtree: a cell is halved (down to `CITY_GROUND.depth` times) while a kerb line, the
 * outline or the feather's end crosses it and bends off its chord by more than `chordTolerance`. Each leaf is one
 * polygon: its corners plus every point its finer neighbours put on its sides (so no T-junction leaves a crack),
 * clipped along the iso-lines that cross it; what lies on poured ground is kept. The decisions are a function of the
 * cell alone, so two tiles (or two faces) sharing a side agree on it.
 */
class TileBuilder {
  private readonly g: CityGround;
  private readonly f: number;
  private readonly i0: number;
  private readonly j0: number;
  /** Level-0 cells per face edge, and finest grid points per face edge. */
  private readonly NF: number;
  private readonly NS: number;
  private readonly D = CITY_GROUND.depth;
  private readonly map: CityMap;
  private readonly sv: number[] = [];
  private readonly bv: number[] = [];
  /** Per vertex: `Boundary.side` (shore where positive). */
  private readonly shore: number[] = [];
  /** Per vertex, a bit per iso-line it was made on. */
  private readonly on: number[] = [];
  private readonly dirs: number[] = [];
  private readonly idx: number[] = [];
  private readonly ids = new Map<number | string, number>();
  private readonly refinedMemo = new Map<number, boolean>();
  private readonly bd: Boundary = { d: 0, shore: false, side: 0 };
  private readonly tmp: Vec3 = [0, 0, 0];
  private readonly tmp2: Vec3 = [0, 0, 0];
  /** The sea wall's foot vertices and their radius. */
  private readonly foot = new Map<number, number>();
  private centres = 0;

  constructor(g: CityGround, key: number) {
    this.g = g;
    const { NF, NT, map } = g.grid;
    this.NF = NF;
    this.NS = NF << this.D;
    this.map = map;
    this.f = Math.floor(key / (NT * NT));
    this.i0 = (Math.floor(key / NT) % NT) * CITY_GROUND.tile;
    this.j0 = (key % NT) * CITY_GROUND.tile;
  }

  /** Whether cell (i, j) of face f at level l exists and is halved. */
  private refined(l: number, f: number, i: number, j: number): boolean {
    const n = this.NF << l;
    const key = ((l * 6 + f) * n + i) * n + j;
    let r = this.refinedMemo.get(key);
    if (r === undefined) {
      r = (l === 0 || this.refined(l - 1, f, i >> 1, j >> 1)) && this.wantsHalving(l, f, i, j);
      this.refinedMemo.set(key, r);
    }
    return r;
  }

  /** `refined` for a cell given in this tile's face coordinates, which may lie past the face's edge. */
  private refinedAt(l: number, i: number, j: number): boolean {
    const n = this.NF << l;
    if (i >= 0 && j >= 0 && i < n && j < n) return this.refined(l, this.f, i, j);
    const id = cellAcross(this.f, i, j, n);
    return this.refined(l, Math.floor(id / (n * n)), Math.floor(id / n) % n, id % n);
  }

  /** The iso-line values at a direction: kerb top, kerb foot, outline, feather's end. */
  private values(d: Vec3, out: number[]): void {
    const b = this.map.boundary(d, this.bd).d;
    const s = this.g.streetS(d, b);
    out[0] = s;
    out[1] = s - KERB.face;
    out[2] = b;
    out[3] = b - EDGE.featherWidth;
    out[4] = sideCut(this.bd.side, b);
  }

  private readonly grid9: number[][] = Array.from({ length: 9 }, () => [0, 0, 0, 0, 0]);

  /** A line crosses the cell (or may: the fields change by no more than a metre a metre) and bends off its chord. */
  private wantsHalving(l: number, f: number, i: number, j: number): boolean {
    if (l >= this.D) return false;
    const n = this.NF << l;
    const mid = gridDir(f, i + 0.5, j + 0.5, n, this.tmp2);
    let hd = 0;
    for (let a = 0; a <= 1; a++) for (let b = 0; b <= 1; b++) hd = Math.max(hd, angle(mid, gridDir(f, i + a, j + b, n, this.tmp)) * this.g.Rm);
    // (The fields change by no more than about a metre a metre: the kerb's exactly, the outline's nearly.)
    const m = hd + 0.1;
    const bc = this.map.boundary(mid, this.bd);
    if (bc.d > m + (bc.shore ? 0 : EDGE.featherWidth)) return false;
    // Round a piece the ground blends up to its plane: cells of 0.6 m or less there keep the mesh on the function.
    if (l < PIECE_DEPTH && this.g.nearPiece(mid, hd)) return true;
    const near = [false, false, Math.abs(bc.d) < m, !bc.shore && Math.abs(bc.d - EDGE.featherWidth) < m, Math.abs(bc.side) < m];
    if (bc.d < m) {
      const s = this.g.streetS(mid, bc.d);
      near[0] = Math.abs(s) < hd + 0.02;
      near[1] = Math.abs(s - KERB.face) < hd + 0.02;
    }
    if (!near.some((x) => x)) return false;
    // The values on a 3 x 3 grid against the bilinear guess from the corners: a line is its chord where they agree.
    const G = this.grid9;
    for (let a = 0; a <= 2; a++) for (let b = 0; b <= 2; b++) this.values(gridDir(f, i + a / 2, j + b / 2, n, this.tmp), G[a * 3 + b]);
    for (let k = 0; k < ISO; k++) {
      if (!near[k]) continue;
      const c00 = G[0][k];
      const c02 = G[2][k];
      const c20 = G[6][k];
      const c22 = G[8][k];
      for (let a = 0; a <= 2; a++) {
        for (let b = 0; b <= 2; b++) {
          const u = a / 2;
          const v = b / 2;
          const guess = c00 * (1 - u) * (1 - v) + c20 * u * (1 - v) + c02 * (1 - u) * v + c22 * u * v;
          if (Math.abs(G[a * 3 + b][k] - guess) > CITY_GROUND.chordTolerance) return true;
        }
      }
      // And the middle against each diagonal's straight guess: a line crossing the cell near two opposite corners is
      // cut along that diagonal's chord, and the bilinear guess, which averages in the other two corners, missed its
      // bend there (seed 17: a triangle reached past a feather's end, off the city's ground).
      const mid = G[4][k];
      if (Math.abs(mid - (c00 + c22) / 2) > CITY_GROUND.chordTolerance || Math.abs(mid - (c02 + c20) / 2) > CITY_GROUND.chordTolerance) return true;
    }
    return false;
  }

  /** The vertex at finest grid point (I, J) of this face. */
  private gridVertex(I: number, J: number): number {
    const key = I * (this.NS + 1) + J;
    const v = this.ids.get(key);
    if (v !== undefined) return v;
    return this.addVertex(key, gridDir(this.f, I, J, this.NS, [0, 0, 0]), 0);
  }

  private addVertex(key: number | string, d: Vec3, on: number): number {
    const b = this.map.boundary(d, this.bd);
    const s = this.g.streetS(d, b.d);
    const id = this.dirs.length / 3;
    this.ids.set(key, id);
    this.dirs.push(d[0], d[1], d[2]);
    this.sv.push(s);
    this.bv.push(b.d);
    this.shore.push(b.side);
    this.on.push(on);
    return id;
  }

  /** The value of iso-line k at vertex v (and at a direction). */
  private iso(k: number, v: number): number {
    return k === 0 ? this.sv[v] : k === 1 ? this.sv[v] - KERB.face : k === 2 ? this.bv[v] : k === 3 ? this.bv[v] - EDGE.featherWidth : sideCut(this.shore[v], this.bv[v]);
  }

  private isoAt(k: number, d: Vec3): number {
    if (k >= 2) {
      const b = this.map.boundary(d, this.bd);
      return k === 2 ? b.d : k === 3 ? b.d - EDGE.featherWidth : sideCut(b.side, b.d);
    }
    const s = this.g.streetS(d, this.map.boundary(d, this.bd).d);
    return k === 0 ? s : s - KERB.face;
  }

  /** Where iso-line k crosses the edge from vertex a to b (deduplicated; the same answer from either side). */
  private crossing(a: number, b: number, k: number): number {
    const D = this.dirs;
    // Canonical order by position, so two tiles sharing an edge find the same point to the last bit.
    const la = D[a * 3] < D[b * 3] || (D[a * 3] === D[b * 3] && (D[a * 3 + 1] < D[b * 3 + 1] || (D[a * 3 + 1] === D[b * 3 + 1] && D[a * 3 + 2] < D[b * 3 + 2])));
    const p = la ? a : b;
    const q = la ? b : a;
    const key = `${D[p * 3]},${D[p * 3 + 1]},${D[p * 3 + 2]}|${D[q * 3]},${D[q * 3 + 1]},${D[q * 3 + 2]}|${k}`;
    // A point cut into the outline's chord (where shore turns inland) lies on the outline too: the sea wall runs to it.
    const bits = (1 << k) | (this.on[p] & this.on[q] & 4);
    const known = this.ids.get(key);
    if (known !== undefined) {
      this.on[known] |= bits;
      return known;
    }
    const P: Vec3 = [D[p * 3], D[p * 3 + 1], D[p * 3 + 2]];
    const Q: Vec3 = [D[q * 3], D[q * 3 + 1], D[q * 3 + 2]];
    let lo = 0;
    let hi = 1;
    let gl = this.iso(k, p);
    let gh = this.iso(k, q);
    const d: Vec3 = [0, 0, 0];
    const at = (t: number) => {
      const x = P[0] + (Q[0] - P[0]) * t;
      const y = P[1] + (Q[1] - P[1]) * t;
      const z = P[2] + (Q[2] - P[2]) * t;
      const l = Math.sqrt(x * x + y * y + z * z);
      d[0] = x / l;
      d[1] = y / l;
      d[2] = z / l;
      return d;
    };
    // Regula falsi (Illinois).
    let side = 0;
    for (let it = 0; it < 40; it++) {
      let t = gh !== gl ? lo + ((hi - lo) * gl) / (gl - gh) : (lo + hi) / 2;
      if (!(t > lo && t < hi)) t = (lo + hi) / 2;
      const gt = this.isoAt(k, at(t));
      if (Math.abs(gt) < 1e-5 || hi - lo < 1e-9) break;
      if (gt > 0 === gh > 0) {
        hi = t;
        gh = gt;
        if (side === 1) gl /= 2;
        side = 1;
      } else {
        lo = t;
        gl = gt;
        if (side === -1) gh /= 2;
        side = -1;
      }
    }
    return this.addVertex(key, [d[0], d[1], d[2]], bits);
  }

  /** Points (finest grid) strictly between A and B that the cells across this side, at level l and finer, put there. */
  private sidePoints(l: number, A: [number, number], B: [number, number], across: readonly [number, number], out: number[]): void {
    if (l >= this.D) return;
    const sc = 1 << (this.D - l);
    const mx = (A[0] + B[0]) / 2;
    const my = (A[1] + B[1]) / 2;
    const ci = Math.floor((mx + across[0] * 0.5) / sc);
    const cj = Math.floor((my + across[1] * 0.5) / sc);
    if (!this.refinedAt(l, ci, cj)) return;
    const M: [number, number] = [mx, my];
    this.sidePoints(l + 1, A, M, across, out);
    out.push(this.gridVertex(mx, my));
    this.sidePoints(l + 1, M, B, across, out);
  }

  private visit(l: number, i: number, j: number): void {
    if (this.refined(l, this.f, i, j)) {
      for (let a = 0; a <= 1; a++) for (let b = 0; b <= 1; b++) this.visit(l + 1, i * 2 + a, j * 2 + b);
      return;
    }
    const n = this.NF << l;
    // Nothing poured anywhere in it: skip.
    const mid = gridDir(this.f, i + 0.5, j + 0.5, n, this.tmp2);
    let hd = 0;
    for (let a = 0; a <= 1; a++) for (let b = 0; b <= 1; b++) hd = Math.max(hd, angle(mid, gridDir(this.f, i + a, j + b, n, this.tmp)) * this.g.Rm);
    const bc = this.map.boundary(mid, this.bd);
    if (bc.d > hd + 0.25 + (bc.shore ? 0 : EDGE.featherWidth)) return;
    const sc = 1 << (this.D - l);
    const I0 = i * sc;
    const J0 = j * sc;
    const corners: [number, number][] = [
      [I0, J0],
      [I0 + sc, J0],
      [I0 + sc, J0 + sc],
      [I0, J0 + sc],
    ];
    const ring: number[] = [];
    for (let e = 0; e < 4; e++) {
      ring.push(this.gridVertex(corners[e][0], corners[e][1]));
      this.sidePoints(l, corners[e], corners[(e + 1) % 4], ACROSS[e], ring);
    }
    this.clipped(ring);
  }

  /** A leaf's polygon, clipped along the iso-lines; what lies on poured ground is kept and triangulated. */
  private clipped(ring: number[]): void {
    let polys: number[][] = [ring];
    for (let k = 0; k < ISO; k++) {
      const next: number[][] = [];
      for (const poly of polys) {
        let neg = false;
        let pos = false;
        for (const v of poly) {
          const g = this.iso(k, v);
          if (g < 0) neg = true;
          else if (g > 0) pos = true;
        }
        if (!(neg && pos)) {
          next.push(poly);
          continue;
        }
        const lo: number[] = [];
        const hi: number[] = [];
        for (let e = 0; e < poly.length; e++) {
          const v = poly[e];
          const w = poly[(e + 1) % poly.length];
          const gv = this.iso(k, v);
          const gw = this.iso(k, w);
          if (gv <= 0) lo.push(v);
          if (gv >= 0) hi.push(v);
          if ((gv < 0 && gw > 0) || (gv > 0 && gw < 0)) {
            const x = this.crossing(v, w, k);
            lo.push(x);
            hi.push(x);
          }
        }
        if (lo.length >= 3) next.push(lo);
        if (hi.length >= 3) next.push(hi);
      }
      polys = next;
    }
    for (const poly of polys) {
      let sb = 0;
      let ss = 0;
      let sh = 0;
      for (const v of poly) {
        sb += this.bv[v];
        ss += this.sv[v];
        sh += this.shore[v];
      }
      sb /= poly.length;
      ss /= poly.length;
      const shore = sh > 0;
      if (sb > (shore ? 0 : EDGE.featherWidth)) continue;
      if (poly.length <= 4) {
        for (let e = 1; e < poly.length - 1; e++) this.tri(poly[0], poly[e], poly[e + 1]);
      } else {
        // A fan from the middle: a ring with points along its sides would make slivers fanned from a corner.
        let x = 0;
        let y = 0;
        let z = 0;
        for (const v of poly) {
          x += this.dirs[v * 3];
          y += this.dirs[v * 3 + 1];
          z += this.dirs[v * 3 + 2];
        }
        const l = Math.hypot(x, y, z);
        const c = this.addVertex(`c${this.centres++}`, [x / l, y / l, z / l], 0);
        for (let e = 0; e < poly.length; e++) this.tri(c, poly[e], poly[(e + 1) % poly.length]);
      }
      for (let e = 0; e < poly.length; e++) {
        const v = poly[e];
        const w = poly[(e + 1) % poly.length];
        // The sea wall under the outline at the shore.
        if (shore && this.on[v] & 4 && this.on[w] & 4) this.wall(v, w, poly);
      }
    }
  }

  /** A vertical quad from edge v-w down below the sea, facing away from the polygon. */
  private wall(v: number, w: number, poly: number[]): void {
    const r = this.g.seaRadius - CITY_GROUND.wallFoot;
    const D = this.dirs;
    const a = D.length / 3;
    for (const x of [v, w]) {
      D.push(D[x * 3], D[x * 3 + 1], D[x * 3 + 2]);
      this.sv.push(BIG);
      this.bv.push(0);
      this.shore.push(1);
      this.on.push(0);
      this.foot.set(D.length / 3 - 1, r);
    }
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const p of poly) {
      cx += D[p * 3];
      cy += D[p * 3 + 1];
      cz += D[p * 3 + 2];
    }
    const mx = (D[v * 3] + D[w * 3]) / 2 - cx / poly.length;
    const my = (D[v * 3 + 1] + D[w * 3 + 1]) / 2 - cy / poly.length;
    const mz = (D[v * 3 + 2] + D[w * 3 + 2]) / 2 - cz / poly.length;
    // The normal of (v, w, v's foot) is (w - v) × (-v).
    const ex = D[w * 3] - D[v * 3];
    const ey = D[w * 3 + 1] - D[v * 3 + 1];
    const ez = D[w * 3 + 2] - D[v * 3 + 2];
    const nx = -ey * D[v * 3 + 2] + ez * D[v * 3 + 1];
    const ny = -ez * D[v * 3] + ex * D[v * 3 + 2];
    const nz = -ex * D[v * 3 + 1] + ey * D[v * 3];
    if (nx * mx + ny * my + nz * mz >= 0) this.idx.push(v, w, a, w, a + 1, a);
    else this.idx.push(w, v, a + 1, v, a, a + 1);
  }

  /** A triangle facing away from the planet's centre. */
  private tri(a: number, b: number, c: number): void {
    const D = this.dirs;
    const ux = D[b * 3] - D[a * 3];
    const uy = D[b * 3 + 1] - D[a * 3 + 1];
    const uz = D[b * 3 + 2] - D[a * 3 + 2];
    const vx = D[c * 3] - D[a * 3];
    const vy = D[c * 3 + 1] - D[a * 3 + 1];
    const vz = D[c * 3 + 2] - D[a * 3 + 2];
    const n = (uy * vz - uz * vy) * D[a * 3] + (uz * vx - ux * vz) * D[a * 3 + 1] + (ux * vy - uy * vx) * D[a * 3 + 2];
    if (n >= 0) this.idx.push(a, b, c);
    else this.idx.push(a, c, b);
  }

  build(): LandformMesh {
    const T = CITY_GROUND.tile;
    for (let i = this.i0; i < this.i0 + T; i++) for (let j = this.j0; j < this.j0 + T; j++) this.visit(0, i, j);
    // Positions and paint from the function itself.
    const V = this.dirs.length / 3;
    const positions = new Float32Array(V * 3);
    const paint = new Uint8Array(V);
    const district = new Int8Array(V);
    const d: Vec3 = [0, 0, 0];
    const g = this.g;
    for (let v = 0; v < V; v++) {
      d[0] = this.dirs[v * 3];
      d[1] = this.dirs[v * 3 + 1];
      d[2] = this.dirs[v * 3 + 2];
      let r = this.foot.get(v);
      const bd = this.bv[v];
      if (r === undefined) r = g.vertexHeight(d, bd, this.shore[v] > 1e-3, this.sv[v]);
      // (vertexHeight read the field unless the vertex is on the inland feather or the sea wall's foot.)
      if (this.foot.has(v) || (bd > 1e-6 && this.shore[v] <= 1e-3)) g.field(d);
      district[v] = g.nearColour();
      positions[v * 3] = d[0] * r;
      positions[v * 3 + 1] = d[1] * r;
      positions[v * 3 + 2] = d[2] * r;
      const s = this.sv[v];
      paint[v] = this.foot.has(v) || bd > 1e-3 ? PAINT.rim : s <= 1e-4 ? PAINT.concrete : s >= KERB.face - 1e-4 ? PAINT.gap : PAINT.wall;
    }
    const tag: SurfaceTag = { name: `city ${this.f}.${this.i0}.${this.j0}`, transition: null, topRadius: null };
    return { positions, paint, district, parts: [{ tag, indices: Uint32Array.from(this.idx) }] };
  }
}
