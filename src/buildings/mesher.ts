/**
 * The buildings' mesher: quads given in a lot's own flat metres, bent onto the planet through `lotPoint`, cut so no
 * piece is longer than `MAX_EDGE` along the ground (a 3 m chord on the smallest planet sags 1.4 cm; walls stand along
 * radii, so their vertical edges are straight and are never cut), and written into one set of growing typed arrays
 * that a whole planet's buildings share. Colliders go through the same bending into a plain position and index list.
 *
 * A vertex carries: its position (planet metres), its normal, a colour (gamma-encoded bytes; alpha is how much it
 * glows at night), and for a facade the wall coordinates the facade shader draws windows with: `aWall` (metres along
 * the wall, metres above the lot's level, the bay, and the window top with the building's hash packed in) and
 * `aStyle` (the window kind with flags, the window width, the storey and the ground floor heights).
 */
import { lotPoint, type LotAxes } from '../shared/world/lots';
import type { Vec3 } from '../shared/math';

/** Longest piece along the ground (metres). */
export const MAX_EDGE = 3;
/** A face lying along the ground both ways is cut finer, so the diagonals of its cells stay near MAX_EDGE too. */
const MAX_CELL = 2.2;

/** How many pieces a quad is cut into each way: by the longer of the two opposite edges' runs over the ground. */
function cuts(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): [number, number] {
  const su = Math.max(Math.hypot(bx - ax, bz - az), Math.hypot(cx - dx, cz - dz));
  const sv = Math.max(Math.hypot(dx - ax, dz - az), Math.hypot(cx - bx, cz - bz));
  const lim = su > 0.3 && sv > 0.3 ? MAX_CELL : MAX_EDGE;
  return [Math.max(1, Math.ceil(su / lim - 1e-6)), Math.max(1, Math.ceil(sv / lim - 1e-6))];
}

/** How a face is painted. `kind` 0 is plain paint; above 0 the facade shader draws windows, glass or doors on it. */
export interface Paint {
  colour: number;
  /** 0..1: how much it glows on the night side (signs, lamps, painted logos a little). */
  emit?: number;
  kind?: number;
  /** Bit flags added to the kind: windows on the ground floor too, and the like (see material.ts STYLE). */
  flags?: number;
  winW?: number;
  bay?: number;
  storeyH?: number;
  groundH?: number;
  /** Windows stop under this height (metres above the level): the tier's top. */
  winTop?: number;
  /** 0..1, the building's hash for which windows are lit. */
  hash?: number;
}

class Grow<T extends Float32Array | Uint8Array | Uint32Array> {
  data: T;
  length = 0;
  constructor(private readonly make: (n: number) => T, capacity: number) {
    this.data = make(capacity);
  }
  reserve(n: number): void {
    if (this.length + n <= this.data.length) return;
    let cap = this.data.length * 2;
    while (cap < this.length + n) cap *= 2;
    const next = this.make(cap);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  view(): T {
    return this.data.subarray(0, this.length) as T;
  }
  copy(): T {
    return this.data.slice(0, this.length) as T;
  }
}

/** The geometry a mesher has gathered, as typed arrays ready for a BufferGeometry. */
export interface MeshArrays {
  position: Float32Array;
  normal: Float32Array;
  color: Uint8Array;
  wall: Float32Array;
  style: Uint8Array;
  index: Uint32Array;
}

export interface ColliderArrays {
  position: Float32Array;
  index: Uint32Array;
}

const P: Vec3 = [0, 0, 0];
const PX: Vec3 = [0, 0, 0];
const PZ: Vec3 = [0, 0, 0];
const grid: number[] = [];

export class Mesher {
  axes!: LotAxes;
  readonly pos = new Grow((n) => new Float32Array(n), 3 * 4096);
  readonly nrm = new Grow((n) => new Float32Array(n), 3 * 4096);
  readonly col = new Grow((n) => new Uint8Array(n), 4 * 4096);
  readonly wall = new Grow((n) => new Float32Array(n), 4 * 4096);
  readonly sty = new Grow((n) => new Uint8Array(n), 4 * 4096);
  readonly idx = new Grow((n) => new Uint32Array(n), 6 * 4096);
  /** Colliders: positions and triangles of the current run (see `beginCollider`). */
  readonly cpos = new Grow((n) => new Float32Array(n), 3 * 1024);
  readonly cidx = new Grow((n) => new Uint32Array(n), 3 * 1024);
  private cstart = 0;
  private cistart = 0;

  get vertices(): number {
    return this.pos.length / 3;
  }

  get triangles(): number {
    return this.idx.length / 3;
  }

  setAxes(axes: LotAxes): void {
    this.axes = axes;
  }

  /**
   * A quad a→b→c→d, counter-clockwise seen from the side it faces, in the lot's own metres (12 numbers: x y z four
   * times). `u` is the wall coordinate at each corner for a facade (the shader's windows), or null.
   * `solid`: the collider gets it too.
   */
  quad(q: ArrayLike<number>, paint: Paint, u: ArrayLike<number> | null = null, solid = false): void {
    const ax = q[0], ay = q[1], az = q[2];
    const bx = q[3], by = q[4], bz = q[5];
    const cx = q[6], cy = q[7], cz = q[8];
    const dx = q[9], dy = q[10], dz = q[11];
    const [nu, nv] = cuts(ax, az, bx, bz, cx, cz, dx, dz);
    // The face's normal in the lot's frame, turned onto the planet with the frame at the quad's middle.
    let fx = (cy - ay) * (dz - bz) - (cz - az) * (dy - by);
    let fy = (cz - az) * (dx - bx) - (cx - ax) * (dz - bz);
    let fz = (cx - ax) * (dy - by) - (cy - ay) * (dx - bx);
    const fl = Math.hypot(fx, fy, fz);
    if (fl < 1e-12) return;
    fx /= fl;
    fy /= fl;
    fz /= fl;
    const mx = (ax + bx + cx + dx) / 4;
    const mz = (az + bz + cz + dz) / 4;
    const A = this.axes;
    lotPoint(A, mx, 0, mz, P);
    lotPoint(A, mx + 0.05, 0, mz, PX);
    lotPoint(A, mx, 0, mz + 0.05, PZ);
    const pl = Math.hypot(P[0], P[1], P[2]);
    let ex0 = PX[0] - P[0], ex1 = PX[1] - P[1], ex2 = PX[2] - P[2];
    let ez0 = PZ[0] - P[0], ez1 = PZ[1] - P[1], ez2 = PZ[2] - P[2];
    const exl = Math.hypot(ex0, ex1, ex2);
    const ezl = Math.hypot(ez0, ez1, ez2);
    ex0 /= exl; ex1 /= exl; ex2 /= exl;
    ez0 /= ezl; ez1 /= ezl; ez2 /= ezl;
    let n0 = fx * ex0 + fy * (P[0] / pl) + fz * ez0;
    let n1 = fx * ex1 + fy * (P[1] / pl) + fz * ez1;
    let n2 = fx * ex2 + fy * (P[2] / pl) + fz * ez2;
    const nl = Math.hypot(n0, n1, n2);
    n0 /= nl; n1 /= nl; n2 /= nl;

    const count = (nu + 1) * (nv + 1);
    const base = this.vertices;
    this.pos.reserve(count * 3);
    this.nrm.reserve(count * 3);
    this.col.reserve(count * 4);
    this.wall.reserve(count * 4);
    this.sty.reserve(count * 4);
    this.idx.reserve(nu * nv * 6);
    const c = paint.colour;
    const cr = (c >> 16) & 255, cg = (c >> 8) & 255, cb = c & 255;
    const ca = Math.round(Math.min(1, Math.max(0, paint.emit ?? 0)) * 255);
    const kind = paint.kind ?? 0;
    const sx = (kind | (paint.flags ?? 0)) & 255;
    const sy = Math.min(255, Math.round((paint.winW ?? 0) * 40));
    const sz = Math.min(255, Math.round((paint.storeyH ?? 3) * 40));
    const sw = Math.min(255, Math.round((paint.groundH ?? 3) * 40));
    const bay = paint.bay ?? 2.5;
    // The window top to an eighth of a metre and the hash to a thousandth: whole steps the shader can round back
    // (an interpolated varying is off by a little, and a hash of it would turn that into noise).
    const packed = Math.round((paint.winTop ?? 0) * 8) + Math.min(999, Math.max(0, Math.round((paint.hash ?? 0) * 1000))) / 1000;
    const pos = this.pos.data, nrm = this.nrm.data, col = this.col.data, wall = this.wall.data, sty = this.sty.data;
    grid.length = 0;
    for (let j = 0; j <= nv; j++) {
      const t = j / nv;
      for (let i = 0; i <= nu; i++) {
        const s = i / nu;
        // Bilinear over the quad: bottom a→b, top d→c.
        const w0 = (1 - s) * (1 - t), w1 = s * (1 - t), w2 = s * t, w3 = (1 - s) * t;
        const x = ax * w0 + bx * w1 + cx * w2 + dx * w3;
        const y = ay * w0 + by * w1 + cy * w2 + dy * w3;
        const z = az * w0 + bz * w1 + cz * w2 + dz * w3;
        lotPoint(A, x, y, z, P);
        const v = this.pos.length;
        pos[v] = P[0];
        pos[v + 1] = P[1];
        pos[v + 2] = P[2];
        nrm[v] = n0;
        nrm[v + 1] = n1;
        nrm[v + 2] = n2;
        this.pos.length += 3;
        this.nrm.length += 3;
        const k = this.col.length;
        col[k] = cr;
        col[k + 1] = cg;
        col[k + 2] = cb;
        col[k + 3] = ca;
        sty[k] = sx;
        sty[k + 1] = sy;
        sty[k + 2] = sz;
        sty[k + 3] = sw;
        wall[k] = u ? u[0] * w0 + u[1] * w1 + u[2] * w2 + u[3] * w3 : 0;
        wall[k + 1] = y;
        wall[k + 2] = bay;
        wall[k + 3] = packed;
        this.col.length += 4;
        this.sty.length += 4;
        this.wall.length += 4;
      }
    }
    const idx = this.idx.data;
    const row = nu + 1;
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const i0 = base + j * row + i;
        const i1 = i0 + 1;
        const i2 = i0 + row + 1;
        const i3 = i0 + row;
        if (this.area(i0, i1, i2) > 1e-7) {
          const k = this.idx.length;
          idx[k] = i0;
          idx[k + 1] = i1;
          idx[k + 2] = i2;
          this.idx.length += 3;
        }
        if (this.area(i0, i2, i3) > 1e-7) {
          const k = this.idx.length;
          idx[k] = i0;
          idx[k + 1] = i2;
          idx[k + 2] = i3;
          this.idx.length += 3;
        }
      }
    }
    if (solid) this.colliderQuad(q);
  }

  /** A triangle: a quad with its last corner on its third. */
  tri(t: ArrayLike<number>, paint: Paint, u: ArrayLike<number> | null = null, solid = false): void {
    const q = [t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8], t[6], t[7], t[8]];
    this.quad(q, paint, u ? [u[0], u[1], u[2], u[2]] : null, solid);
  }

  private area(i: number, j: number, k: number): number {
    return cellArea(this.pos.data, i, j, k);
  }


  /** Starts a new collider (one per building): `endCollider` hands back its arrays. */
  beginCollider(): void {
    this.cstart = this.cpos.length;
    this.cistart = this.cidx.length;
  }

  /** The current collider's positions and triangles (indices from its own first vertex). */
  endCollider(): ColliderArrays {
    const position = this.cpos.data.slice(this.cstart, this.cpos.length);
    const first = this.cstart / 3;
    const index = this.cidx.data.slice(this.cistart, this.cidx.length);
    for (let i = 0; i < index.length; i++) index[i] -= first;
    this.cpos.length = this.cstart;
    this.cidx.length = this.cistart;
    return { position, index };
  }

  /** A quad for the collider only, bent and cut like the drawn ones. */
  colliderQuad(q: ArrayLike<number>): void {
    const ax = q[0], ay = q[1], az = q[2];
    const bx = q[3], by = q[4], bz = q[5];
    const cx = q[6], cy = q[7], cz = q[8];
    const dx = q[9], dy = q[10], dz = q[11];
    const [nu, nv] = cuts(ax, az, bx, bz, cx, cz, dx, dz);
    const base = this.cpos.length / 3;
    this.cpos.reserve((nu + 1) * (nv + 1) * 3);
    this.cidx.reserve(nu * nv * 6);
    const pos = this.cpos.data;
    for (let j = 0; j <= nv; j++) {
      const t = j / nv;
      for (let i = 0; i <= nu; i++) {
        const s = i / nu;
        const w0 = (1 - s) * (1 - t), w1 = s * (1 - t), w2 = s * t, w3 = (1 - s) * t;
        lotPoint(this.axes, ax * w0 + bx * w1 + cx * w2 + dx * w3, ay * w0 + by * w1 + cy * w2 + dy * w3, az * w0 + bz * w1 + cz * w2 + dz * w3, P);
        const v = this.cpos.length;
        pos[v] = P[0];
        pos[v + 1] = P[1];
        pos[v + 2] = P[2];
        this.cpos.length += 3;
      }
    }
    const idx = this.cidx.data;
    const row = nu + 1;
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const i0 = base + j * row + i;
        // A triangle given as a quad leaves cells of no area at its tip: a trimesh wants none.
        if (cellArea(pos, i0, i0 + 1, i0 + row + 1) > 1e-7) {
          const k = this.cidx.length;
          idx[k] = i0;
          idx[k + 1] = i0 + 1;
          idx[k + 2] = i0 + row + 1;
          this.cidx.length += 3;
        }
        if (cellArea(pos, i0, i0 + row + 1, i0 + row) > 1e-7) {
          const k = this.cidx.length;
          idx[k] = i0;
          idx[k + 1] = i0 + row + 1;
          idx[k + 2] = i0 + row;
          this.cidx.length += 3;
        }
      }
    }
  }

  /** Everything drawn so far, copied out. */
  arrays(): MeshArrays {
    return {
      position: this.pos.copy(),
      normal: this.nrm.copy(),
      color: this.col.copy(),
      wall: this.wall.copy(),
      style: this.sty.copy(),
      index: this.idx.copy(),
    };
  }

  /** Forgets what was drawn (keeps the memory). */
  reset(): void {
    this.pos.length = this.nrm.length = this.col.length = this.wall.length = this.sty.length = this.idx.length = 0;
    this.cpos.length = this.cidx.length = 0;
    this.cstart = this.cistart = 0;
  }
}

/** Twice a triangle's area, squared, from a position array. */
function cellArea(p: Float32Array, i: number, j: number, k: number): number {
  const ax = p[j * 3] - p[i * 3], ay = p[j * 3 + 1] - p[i * 3 + 1], az = p[j * 3 + 2] - p[i * 3 + 2];
  const bx = p[k * 3] - p[i * 3], by = p[k * 3 + 1] - p[i * 3 + 1], bz = p[k * 3 + 2] - p[i * 3 + 2];
  const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx;
  return x * x + y * y + z * z;
}
