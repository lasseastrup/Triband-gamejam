/**
 * Lots: the plots buildings stand on. The shared world lays them out along its streets, the same on the server and
 * on every client; the client generates a building on each (src/buildings). This file is the contract between the
 * two: what a lot is, and where a point given in a lot's own flat coordinates lands on the planet.
 *
 * A lot's ground is level: one radius. A building is designed flat, in metres, and bent onto the planet by
 * `lotPoint`: its floors become shells of constant radius and its walls stand along the planet's radii. So two lots
 * side by side share a wall all the way up (as rigid boxes 8 m apart on a planet of 80 m they would lean 6° away from
 * each other), a door meets the ground wherever it is along the front, and a footprint may be any size.
 *
 * A lot on its own is bent from its middle: x and z are distance and bearing from it along the ground, at its level.
 *
 * A terrace row shares one frame instead (`Lot.place`): an origin (unit direction), the way the fronts face there (a
 * tangent) and one radius at which ground metres turn into angles. Frame x runs along the great circle through the
 * origin (the street's line: metres along it are true), frame z straight off it along great circles (true too), so
 * the fronts run along a line parallel to the street however long the row, and a row is the same anywhere along it.
 * Then the wall two neighbours share is one set of directions for both, whatever their levels, and their fronts line
 * up, with nothing to solve. (Across the row, x shrinks by cos(z / radius) behind the fronts, as it must on a sphere:
 * a back 11 m behind its front on a planet of 78 m is 1% shorter.) Build rows with `lotRow`.
 *
 * A lot's axes: x along the street, to the right as seen from the street; y up; z out of the front door. Right-handed,
 * like three.js with the camera in the street looking at the building.
 */
import { mixSeed } from '../../core/rng';
import { type Vec3 } from '../math';

export type LotUse = 'home' | 'shop' | 'flats' | 'works' | 'landmark';

/** What a side of a lot faces: a street or a square, a neighbour built wall to wall, or open ground behind and between. */
export type LotSide = 'street' | 'joined' | 'yard';

/** Where ground metres are measured from: an origin, the way fronts face there, and the radius angles are taken at. */
export interface LotFrame {
  /** Unit direction. */
  dir: Vec3;
  /** Unit tangent at `dir`: frame z, out of the fronts. */
  front: Vec3;
  /** Metres from the planet's centre at which frame metres are turned into angles. */
  radius: number;
}

/** A row's frame and where in it a lot's middle lies (frame metres). */
export interface LotPlace extends LotFrame {
  x: number;
  z: number;
}

export interface Lot {
  id: number;
  /** Index into the world's districts, or -1. */
  district: number;
  /** The middle of the footprint (unit direction). Derived from `place` when the lot has one (`lotMiddle`). */
  dir: Vec3;
  /** The radius its ground is graded to: metres from the planet's centre. */
  level: number;
  /** Unit tangent at `dir` pointing out of the front door, at the street. Derived from `place` when it has one. */
  front: Vec3;
  /**
   * The frame it was laid out in (a terrace row's, shared by every lot of the row) and its middle in that frame. Left
   * out, the lot is its own frame: origin `dir`, fronts `front`, radius `level`, middle at (0, 0).
   */
  place?: LotPlace;
  /** Which street its front is on (the world's street id), when the world knows. */
  street?: number;
  /** Metres along the street (x) and away from it (z), measured on the ground. The ground floor fills this rectangle. */
  width: number;
  depth: number;
  /** 1 or more. */
  storeys: number;
  use: LotUse;
  /** What the other three sides face, in the order left (−x), right (+x), back (−z). The front always faces a street. */
  sides: [LotSide, LotSide, LotSide];
  /** For the look only: the same lot looks the same on every client. */
  seed: number;
}

/** A lot's frame with its axes worked out once: hand it to `lotPoint` and `lotLocal`. */
export interface LotAxes {
  /** The frame's origin (unit). For a lot on its own, its middle. */
  dir: Vec3;
  /** The lot's ground radius: y counts from here. */
  level: number;
  /** The frame's radius: x and z turn into angles here. For a lot on its own, its level. */
  radius: number;
  /** Unit tangents at `dir`: x to the right as seen from the street, z out of the fronts. */
  x: Vec3;
  z: Vec3;
  /** The lot's middle in the frame (metres): lot x and z are measured from here. */
  ox: number;
  oz: number;
  /** A row's frame (along the street and off it), or a lot on its own (distance and bearing from its middle). */
  row: boolean;
}

/** A frame's axes: the front made exactly tangent and unit, so a frame given with a little error is still square. */
function frameAxes(d: Vec3, f: Vec3): { x: Vec3; z: Vec3 } {
  const k = f[0] * d[0] + f[1] * d[1] + f[2] * d[2];
  let zx = f[0] - d[0] * k;
  let zy = f[1] - d[1] * k;
  let zz = f[2] - d[2] * k;
  const l = Math.sqrt(zx * zx + zy * zy + zz * zz) || 1;
  zx /= l;
  zy /= l;
  zz /= l;
  return { x: [d[1] * zz - d[2] * zy, d[2] * zx - d[0] * zz, d[0] * zy - d[1] * zx], z: [zx, zy, zz] };
}

export function lotAxes(lot: Pick<Lot, 'dir' | 'level' | 'front'> & { place?: LotPlace }): LotAxes {
  const p = lot.place;
  const d = p ? p.dir : lot.dir;
  const { x, z } = frameAxes(d, p ? p.front : lot.front);
  return { dir: [d[0], d[1], d[2]], level: lot.level, radius: p ? p.radius : lot.level, x, z, ox: p ? p.x : 0, oz: p ? p.z : 0, row: !!p };
}

/**
 * The point (planet metres) at a lot's own coordinates: `x` and `z` metres along the ground from its middle, `y`
 * metres above its level. In a row's frame: along the street's line and straight off it, at the frame's radius; on
 * its own: distance and bearing from its middle, at its level.
 */
export function lotPoint(axes: LotAxes, x: number, y: number, z: number, out: Vec3 = [0, 0, 0]): Vec3 {
  const d = axes.dir;
  const r = axes.level + y;
  const fx = axes.ox + x;
  const fz = axes.oz + z;
  const X = axes.x;
  const Z = axes.z;
  if (axes.row) {
    // Along the line (the great circle through the origin along x), then off it toward z.
    const ax = fx / axes.radius;
    const az = fz / axes.radius;
    const ca = Math.cos(ax);
    const sa = Math.sin(ax);
    const cz = Math.cos(az) * r;
    const sz = Math.sin(az) * r;
    out[0] = (d[0] * ca + X[0] * sa) * cz + Z[0] * sz;
    out[1] = (d[1] * ca + X[1] * sa) * cz + Z[1] * sz;
    out[2] = (d[2] * ca + X[2] * sa) * cz + Z[2] * sz;
    return out;
  }
  const m = Math.sqrt(fx * fx + fz * fz);
  if (m < 1e-9) {
    out[0] = d[0] * r;
    out[1] = d[1] * r;
    out[2] = d[2] * r;
    return out;
  }
  const a = m / axes.radius;
  const c = Math.cos(a) * r;
  const s = (Math.sin(a) / m) * r;
  out[0] = d[0] * c + (X[0] * fx + Z[0] * fz) * s;
  out[1] = d[1] * c + (X[1] * fx + Z[1] * fz) * s;
  out[2] = d[2] * c + (X[2] * fx + Z[2] * fz) * s;
  return out;
}

/**
 * The inverse of `lotPoint`: a point's coordinates [x, y, z] in a lot's frame. `p` is in planet metres; give it a unit
 * direction and x and z are those of the ground under it (y is then meaningless).
 */
export function lotLocal(axes: LotAxes, p: Vec3, out: Vec3 = [0, 0, 0]): Vec3 {
  const d = axes.dir;
  const l = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]) || 1;
  const ux = p[0] / l;
  const uy = p[1] / l;
  const uz = p[2] / l;
  out[1] = l - axes.level;
  if (axes.row) {
    const X = axes.x;
    const Z = axes.z;
    const sz = ux * Z[0] + uy * Z[1] + uz * Z[2];
    const ex = ux * X[0] + uy * X[1] + uz * X[2];
    const ed = ux * d[0] + uy * d[1] + uz * d[2];
    out[0] = Math.atan2(ex, ed) * axes.radius - axes.ox;
    out[2] = Math.asin(Math.max(-1, Math.min(1, sz))) * axes.radius - axes.oz;
    return out;
  }
  const c = ux * d[0] + uy * d[1] + uz * d[2];
  const tx = ux - d[0] * c;
  const ty = uy - d[1] * c;
  const tz = uz - d[2] * c;
  const s = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (s < 1e-12) {
    // At the origin, or straight under the planet from it: half a lap away, in no direction in particular.
    out[0] = (c < 0 ? Math.PI * axes.radius : 0) - axes.ox;
    out[2] = -axes.oz;
    return out;
  }
  const k = (Math.atan2(s, c) * axes.radius) / s;
  const X = axes.x;
  const Z = axes.z;
  out[0] = (tx * X[0] + ty * X[1] + tz * X[2]) * k - axes.ox;
  out[2] = (tx * Z[0] + ty * Z[1] + tz * Z[2]) * k - axes.oz;
  return out;
}

const local: Vec3 = [0, 0, 0];

/** True when the ground under `p` (planet metres or a unit direction) is on the lot, or within `margin` metres of it. */
export function lotContains(lot: Pick<Lot, 'width' | 'depth'>, axes: LotAxes, p: Vec3, margin = 0): boolean {
  lotLocal(axes, p, local);
  return Math.abs(local[0]) <= lot.width / 2 + margin && Math.abs(local[2]) <= lot.depth / 2 + margin;
}

/** A placed lot's middle (unit) and the way out of its front door there (unit tangent): its `dir` and `front`. */
export function lotMiddle(place: LotPlace): { dir: Vec3; front: Vec3 } {
  const axes = lotAxes({ dir: place.dir, front: place.front, level: place.radius, place });
  const p = lotPoint(axes, 0, 0, 0);
  const l = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
  const dir: Vec3 = [p[0] / l, p[1] / l, p[2] / l];
  // Out of the door: toward a point a centimetre in front, made tangent at the middle.
  const q = lotPoint(axes, 0, 0, 0.01);
  let fx = q[0] - p[0];
  let fy = q[1] - p[1];
  let fz = q[2] - p[2];
  const k = fx * dir[0] + fy * dir[1] + fz * dir[2];
  fx -= dir[0] * k;
  fy -= dir[1] * k;
  fz -= dir[2] * k;
  const m = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
  return { dir, front: [fx / m, fy / m, fz / m] };
}

/** One lot of a row, left to right as seen from the street. */
export interface RowLot {
  width: number;
  depth: number;
  /** Its ground radius (metres from the planet's centre): the lots of a row may stand at different levels. */
  level: number;
  storeys: number;
  use: LotUse;
}

export interface RowSpec {
  /** The row's frame: its fronts face `frame.front`. */
  frame: LotFrame;
  /** Frame x (metres) of the first lot's left wall. */
  start: number;
  /** Frame z (metres) of the fronts: every lot's front lies on it, whatever its depth. Default 0. */
  frontZ?: number;
  lots: readonly RowLot[];
  /** What the row's two ends face (left of the first lot, right of the last). Default: yards. */
  ends?: [LotSide, LotSide];
  /** What the backs face. Default: yards. */
  back?: LotSide;
  district: number;
  firstId: number;
  /** Lot i's seed is mixed from this and its id. */
  seed: number;
  /** The street the fronts are on, when the world knows. */
  street?: number;
}

/**
 * A terrace row: lots wall to wall in one frame, left to right as seen from the street, their fronts on one line,
 * `joined` between them and the ends as given. The wall two neighbours share is the same directions for both at any
 * levels, so they meet exactly from the ground to the roof. With the fronts on frame z = 0 (the default) they run
 * along the street's great circle.
 */
export function lotRow(spec: RowSpec): Lot[] {
  const f = spec.frame;
  const frontZ = spec.frontZ ?? 0;
  const out: Lot[] = [];
  const n = spec.lots.length;
  let x = spec.start;
  for (let i = 0; i < n; i++) {
    const l = spec.lots[i];
    const place: LotPlace = { dir: [f.dir[0], f.dir[1], f.dir[2]], front: [f.front[0], f.front[1], f.front[2]], radius: f.radius, x: x + l.width / 2, z: frontZ - l.depth / 2 };
    x += l.width;
    const { dir, front } = lotMiddle(place);
    const lot: Lot = {
      id: spec.firstId + i,
      district: spec.district,
      dir,
      level: l.level,
      front,
      place,
      width: l.width,
      depth: l.depth,
      storeys: l.storeys,
      use: l.use,
      sides: [i === 0 ? (spec.ends?.[0] ?? 'yard') : 'joined', i === n - 1 ? (spec.ends?.[1] ?? 'yard') : 'joined', spec.back ?? 'yard'],
      seed: mixSeed(spec.seed, spec.firstId + i),
    };
    if (spec.street !== undefined) lot.street = spec.street;
    out.push(lot);
  }
  return out;
}
