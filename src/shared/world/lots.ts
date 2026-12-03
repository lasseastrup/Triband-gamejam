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
 * A lot's axes: x along the street, to the right as seen from the street; y up; z out of the front door. Right-handed,
 * like three.js with the camera in the street looking at the building.
 */
import { type Vec3 } from '../math';

export type LotUse = 'home' | 'shop' | 'flats' | 'works' | 'landmark';

/** What a side of a lot faces: a street or a square, a neighbour built wall to wall, or open ground behind and between. */
export type LotSide = 'street' | 'joined' | 'yard';

export interface Lot {
  id: number;
  /** Index into the world's districts, or -1. */
  district: number;
  /** The middle of the footprint (unit direction). */
  dir: Vec3;
  /** The radius its ground is graded to: metres from the planet's centre. */
  level: number;
  /** Unit tangent at `dir` pointing out of the front door, at the street. */
  front: Vec3;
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
  dir: Vec3;
  level: number;
  /** Unit tangents at `dir`: x to the right as seen from the street, z out of the front door. */
  x: Vec3;
  z: Vec3;
}

export function lotAxes(lot: Pick<Lot, 'dir' | 'level' | 'front'>): LotAxes {
  const d = lot.dir;
  const f = lot.front;
  // The front, made exactly tangent and unit, so a lot laid out with a little error still gives square axes.
  const k = f[0] * d[0] + f[1] * d[1] + f[2] * d[2];
  let zx = f[0] - d[0] * k;
  let zy = f[1] - d[1] * k;
  let zz = f[2] - d[2] * k;
  const l = Math.sqrt(zx * zx + zy * zy + zz * zz) || 1;
  zx /= l;
  zy /= l;
  zz /= l;
  return {
    dir: [d[0], d[1], d[2]],
    level: lot.level,
    x: [d[1] * zz - d[2] * zy, d[2] * zx - d[0] * zz, d[0] * zy - d[1] * zx],
    z: [zx, zy, zz],
  };
}

/**
 * The point (planet metres) at a lot's own coordinates: `x` and `z` metres along the ground from its middle (as the
 * crow flies: the distance and the bearing from the middle are true), `y` metres above its level.
 */
export function lotPoint(axes: LotAxes, x: number, y: number, z: number, out: Vec3 = [0, 0, 0]): Vec3 {
  const d = axes.dir;
  const r = axes.level + y;
  const m = Math.sqrt(x * x + z * z);
  if (m < 1e-9) {
    out[0] = d[0] * r;
    out[1] = d[1] * r;
    out[2] = d[2] * r;
    return out;
  }
  const a = m / axes.level;
  const c = Math.cos(a) * r;
  const s = (Math.sin(a) / m) * r;
  const X = axes.x;
  const Z = axes.z;
  out[0] = d[0] * c + (X[0] * x + Z[0] * z) * s;
  out[1] = d[1] * c + (X[1] * x + Z[1] * z) * s;
  out[2] = d[2] * c + (X[2] * x + Z[2] * z) * s;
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
  const c = ux * d[0] + uy * d[1] + uz * d[2];
  const tx = ux - d[0] * c;
  const ty = uy - d[1] * c;
  const tz = uz - d[2] * c;
  const s = Math.sqrt(tx * tx + ty * ty + tz * tz);
  out[1] = l - axes.level;
  if (s < 1e-12) {
    // Straight above the middle, or straight under the planet from it: half a lap away, in no direction in particular.
    out[0] = c < 0 ? Math.PI * axes.level : 0;
    out[2] = 0;
    return out;
  }
  const k = (Math.atan2(s, c) * axes.level) / s;
  const X = axes.x;
  const Z = axes.z;
  out[0] = (tx * X[0] + ty * X[1] + tz * X[2]) * k;
  out[2] = (tx * Z[0] + ty * Z[1] + tz * Z[2]) * k;
  return out;
}

const local: Vec3 = [0, 0, 0];

/** True when the ground under `p` (planet metres or a unit direction) is on the lot, or within `margin` metres of it. */
export function lotContains(lot: Pick<Lot, 'width' | 'depth'>, axes: LotAxes, p: Vec3, margin = 0): boolean {
  lotLocal(axes, p, local);
  return Math.abs(local[0]) <= lot.width / 2 + margin && Math.abs(local[2]) <= lot.depth / 2 + margin;
}

/**
 * The lot next door along the street: its middle and front, for a neighbour `width` wide whose side wall lies on this
 * lot's (`side` +1 to the right, −1 to the left) with `gap` metres between them. Rows laid out with this share their
 * walls within millimetres.
 */
export function lotBeside(
  lot: Pick<Lot, 'dir' | 'level' | 'front' | 'width'>,
  side: 1 | -1,
  width: number,
  gap = 0,
): { dir: Vec3; front: Vec3 } {
  const axes = lotAxes(lot);
  const step = side * (lot.width / 2 + gap + width / 2);
  const p = lotPoint(axes, step, 0, 0);
  const l = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
  // Walking along x keeps z as it is: z is the normal of that great circle.
  return { dir: [p[0] / l, p[1] / l, p[2] / l], front: [axes.z[0], axes.z[1], axes.z[2]] };
}
