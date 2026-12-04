/**
 * A ribbon: a poured strip along a centre line (the Loop, a link). Its knots are about half a metre apart; each has
 * a level (radius of the centre line), a cross slope (the bank in turns) and a district. Features ride on top:
 * rollers, a tabletop kicker, a curb along one edge, a bank up one edge.
 *
 * Coordinates: s along the centre line (metres), t across it (metres, + toward `right` = up × forward). A direction
 * maps to (s, t) by projecting onto the nearest segment; a mesh vertex is made at a knot as the great-circle step `t`
 * along that knot's `right`, so it maps back to exactly its own (s, t) and stands at exactly `height(s, t)`.
 */
import { cross, dot, moveAlong, normalize, scale, sub, tangentToward, type Vec3 } from '../../math';
import { carried, EDGE, PAINT, type EdgeHit, type Junction, type Landform, type LandformMesh, type Paint, type RailSpec, type SurfaceTag } from './types';
import type { Spot } from '../spots';
import { clamp, smoothstep } from './plane';

/** Feature shapes (metres). */
export const FEATURE = {
  rollers: { wavelength: 6, height: 0.3 },
  /** A tabletop on one half of the ribbon: up ramp, table (the "gap"), down ramp; the other half stays flat. */
  table: { up: 2.6, top: 3.5, down: 3.4, height: 0.6, power: 2.5, inner: -0.2, sideWidth: 1.0 },
  /**
   * A curb along one edge: its inner face, height (8 cm: rolled onto or into a grind without an ollie, and never a
   * slam across a fast line; src/skate/GEOMETRY.md 4), and the end tapers.
   */
  curb: { width: 0.5, face: 0.04, height: 0.08, taper: 0.9, railRadius: 0.035, railDrop: 0.03, surfaceOffset: 0.07 },
  /** A bank rising to one edge (a concave quarter bank you can carve or pop off). */
  bank: { width: 2.4, height: 0.9, power: 1.5, taper: 2.5 },
};

/** Painted lines on a ribbon: the edge lines (distance in from the edge) and the dashed centre line. */
const LINES = { edgeIn: 0.36, edgeOut: 0.2, centre: 0.08, dash: 3, slab: 4 };

export type FeatureKind = 'rollers' | 'table' | 'curb' | 'bank';

export interface RibbonFeature {
  kind: FeatureKind;
  /** Range along the ribbon (metres), s0 < s1, not across the closed ribbon's start. */
  s0: number;
  s1: number;
  /** The side it stands on: +1 toward `right`, -1 the other way (ignored by rollers). */
  side: 1 | -1;
}

export interface RibbonOptions {
  id: number;
  kind: string;
  name: string;
  district: number;
  R: number;
  closed: boolean;
  halfWidth: number;
  /** Knot centre directions (unit), about `spacing` apart. */
  dirs: Vec3[];
  /** Level of the centre line per knot (radius, metres). */
  levels: number[];
  /** Cross slope per knot (rise per metre toward +t). */
  slopes: number[];
  /** District per knot (-1 for none). */
  districts: number[];
  features: RibbonFeature[];
  shapeWidth: number;
  bank: number;
  /** A landform this ribbon starts on (a link on the Loop): its first metres blend from that surface into its own. */
  joinStart?: Landform;
}

/** Where a direction projects onto a ribbon. */
export interface RibbonPoint {
  /** Knot before the segment, and how far along it (0..1). */
  i: number;
  u: number;
  s: number;
  t: number;
  /** Metres beyond an open ribbon's start or end (0 inside). */
  overrun: number;
}

const BLOCK = 24;
/** How far a joined ribbon blends from the surface it starts on (metres). */
const JOIN = 3;
/**
 * Metres past the edge of what a joined ribbon starts on over which it keeps that one's level (the level the grading
 * carries on from its edge) before it eases into its own: the host's feather. Where a lane
 * left the Loop downhill and blended from the Loop's edge on, its feather and the ground graded under it lay below the
 * Loop's feather beside the mouth, whose foot stood as a step over them (12 cm on seed 22's Loop at 134.5 m along,
 * 22 cm by a link on seed 9: a 12° to 23° notch for a board crossing the Loop's edge there at 8 m/s). Held at the
 * host's level until it is a feather's width clear, the two feathers fall alike from the same level and their feet
 * meet. (Held through the shoulder too, the lanes leaving downhill ran steeper after it, at up to 59 %.)
 */
const JOIN_HOLD = EDGE.featherWidth;
/**
 * The steepest the ease from a host's level adds to a joined ribbon's own grade (a smoothstep over L metres climbs 1.5
 * times its rise over L at most), and the longest ease: kept at the host's level through the feather and eased over
 * JOIN alone, lanes leaving the Loop downhill ran steeper than they did easing from its edge (34 %; 40 % so).
 */
const JOIN_GRADE = 0.15;
const JOIN_EASE_MAX = 10;
/** Strips across a joined ribbon's feather in its mesh (see `columns`). */
const JOIN_FEATHER = 4;
/** Slack (metres) at the poured ground's outer lines, for points a chord of the mesh puts a hair outside them. */
const SLACK = 0.01;

/** A ribbon's mesh: per triangle of its one part, 1 on the feather (drawn as the ground beside, not as concrete). */
export type RibbonMesh = LandformMesh & { feather: Uint8Array };

export class Ribbon implements Landform {
  readonly id: number;
  readonly kind: string;
  readonly name: string;
  readonly district: number;
  readonly centre: Vec3;
  readonly reach: number;
  readonly shapeWidth: number;
  readonly bank: number;
  readonly R: number;
  readonly closed: boolean;
  readonly halfWidth: number;
  /** Knots: centre directions, right vectors, arc length, level, cross slope, district, feature index (-1). */
  readonly n: number;
  readonly dirs: Float64Array;
  readonly rights: Float64Array;
  readonly s: Float64Array;
  readonly levels: Float64Array;
  readonly slopes: Float64Array;
  readonly districts: Int8Array;
  readonly featureAt: Int16Array;
  features: readonly RibbonFeature[] = [];
  /** Total length (a closed ribbon's includes the segment back to the first knot). */
  readonly length: number;
  readonly rails: RailSpec[] = [];
  readonly spots: readonly Spot[] = [];
  readonly rim: readonly Vec3[] = [];
  /** Blocks of knots with a bounding cap, for searches without an index hint. */
  private readonly blocks: { lo: number; hi: number; c: Vec3; cos: number }[] = [];
  /** The landform it starts on (a link or lane leaves the Loop, a plaza, ...), or null. */
  readonly joinStart: Landform | null;
  private limits = new Float64Array(0);
  private limitsFor = NaN;
  private readonly joinHit: EdgeHit = { d: 0, r: 0, surface: 0, sink: 0, slope: 0 };
  /** Where the join reads the surface it starts on (scratch, so heightAt allocates nothing). */
  private readonly joinDir: Vec3 = [0, 0, 0];
  /** The knot range of `joinStart` (a ribbon) its first metres lie over, as an index hint; -1 for none. */
  private joinLo = -1;
  private joinHi = -1;
  /** Arc length past which a joined ribbon is its own (its concrete JOIN_HOLD + joinEase past its host's edge). */
  private joinReach = 0;
  /** Per knot within the join, how far its concrete's nearest point lies past the host's edge (metres). */
  private joinNear = new Float64Array(0);
  /** Metres past JOIN_HOLD over which it eases from its host's level into its own (JOIN or more). */
  private joinEase = JOIN;
  private readonly pt: RibbonPoint = { i: 0, u: 0, s: 0, t: 0, overrun: 0 };
  /** Where `stepAlong` landed (scratch). */
  private readonly seg = { i: 0, u: 0 };
  /** The level and cross slope `base` found (fields, not a pair: it runs on every groundRadius near concrete). */
  private lv = 0;
  private sl = 0;

  constructor(o: RibbonOptions) {
    this.id = o.id;
    this.kind = o.kind;
    this.name = o.name;
    this.district = o.district;
    this.R = o.R;
    this.closed = o.closed;
    this.halfWidth = o.halfWidth;
    this.shapeWidth = o.shapeWidth;
    this.joinStart = o.joinStart ?? null;
    this.bank = o.bank;
    const n = (this.n = o.dirs.length);
    this.dirs = new Float64Array(n * 3);
    this.rights = new Float64Array(n * 3);
    this.s = new Float64Array(n);
    this.levels = Float64Array.from(o.levels);
    this.slopes = Float64Array.from(o.slopes);
    this.districts = Int8Array.from(o.districts);
    for (let i = 0; i < n; i++) this.dirs.set(normalize(o.dirs[i]), i * 3);
    let len = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) len += this.chord(i - 1, i) * this.R;
      this.s[i] = len;
      const a = this.knot(this.prev(i));
      const b = this.knot(this.next(i));
      const c = this.knot(i);
      const fwd = sub(b, a);
      const flat = sub(fwd, scale(c, dot(fwd, c)));
      // Knots that coincide have no direction between them: keep the last knot's right (normalize would quietly
      // make one up). The planners never make such knots; a ribbon of one knot has none to keep and says so.
      if (dot(flat, flat) < 1e-24) {
        if (i === 0) throw new Error(`ribbon ${o.name}: its first knots coincide`);
        this.rights.copyWithin(i * 3, (i - 1) * 3, i * 3);
        continue;
      }
      this.rights.set(normalize(cross(c, normalize(flat))), i * 3);
    }
    this.length = this.closed ? len + this.chord(n - 1, 0) * this.R : len;
    this.featureAt = new Int16Array(n).fill(-1);
    for (let lo = 0; lo < n; lo += BLOCK) {
      const hi = Math.min(n - 1, lo + BLOCK);
      let c: Vec3 = [0, 0, 0];
      for (let i = lo; i <= hi; i++) c = [c[0] + this.dirs[i * 3], c[1] + this.dirs[i * 3 + 1], c[2] + this.dirs[i * 3 + 2]];
      c = normalize(c);
      let cos = 1;
      for (let i = lo; i <= hi; i++) cos = Math.min(cos, dot(c, this.knot(i)));
      this.blocks.push({ lo, hi, c, cos });
      this.limits = new Float64Array(this.blocks.length);
    }
    // The cap: the knots' mean direction and the farthest knot, plus the widest grading.
    let c: Vec3 = [0, 0, 0];
    for (let i = 0; i < n; i++) c = [c[0] + this.dirs[i * 3], c[1] + this.dirs[i * 3 + 1], c[2] + this.dirs[i * 3 + 2]];
    const mean = Math.hypot(c[0], c[1], c[2]);
    this.centre = mean > 1e-6 * n ? normalize(c) : this.knot(0);
    let far = 0;
    for (let i = 0; i < n; i++) far = Math.max(far, Math.acos(clamp(dot(this.centre, this.knot(i)), -1, 1)));
    this.reach = Math.min(Math.PI, far + (this.halfWidth + EDGE.shoulder + this.shapeWidth + 25) / this.R);
    if (this.joinStart) {
      // How far along it the join reaches: to the first knot whose whole width is past the hold and the blend.
      const host = this.joinStart;
      const e = this.joinHit;
      const near = new Float64Array(n).fill(Infinity);
      let gap = 0;
      for (let i = 0; i < n; i++) {
        for (const t of [-this.halfWidth, 0, this.halfWidth]) {
          const at = this.pointAt(i, t);
          if (host instanceof Ribbon ? host.edgeLevel(at, e) !== null : host.edge(at, e)) near[i] = Math.min(near[i], e.d);
        }
        if (near[i] >= JOIN_HOLD + JOIN_EASE_MAX) break;
        // How far its own level lies from its host's where it may ease: the ease is as long as that needs.
        if (near[i] >= JOIN_HOLD) gap = Math.max(gap, Math.abs(this.levels[i] - this.joinLevel(this.knot(i))) || 0);
      }
      // (A short lane eased over most of its length came out at its end steeper than it went in, and one going on from
      // that end steeper still: no more than three fifths of it.)
      this.joinEase = clamp((1.5 * gap) / JOIN_GRADE, JOIN, Math.max(JOIN, Math.min(JOIN_EASE_MAX, this.length * 0.6)));
      this.joinNear = new Float64Array(n).fill(Infinity);
      for (let i = 0; i < n; i++) {
        this.joinReach = this.s[i];
        // (Its last knot too, past the ease: the weight between the two runs on to 1, not to a jump.)
        this.joinNear[i] = Number.isFinite(near[i]) ? near[i] : JOIN_HOLD + this.joinEase;
        if (near[i] >= JOIN_HOLD + this.joinEase) break;
      }
    }
    if (this.joinStart instanceof Ribbon) {
      // The join's first metres, sides included, lie within a few metres of where it leaves: hint those knots.
      const host = this.joinStart;
      const p = host.project(this.knot(0), -1, -1, host.halfWidth + EDGE.featherWidth + 4);
      const span = p ? Math.ceil((this.joinReach + this.halfWidth + 4) / (host.length / host.n)) + 2 : 0;
      if (p && 2 * span + 1 < host.n) {
        if (host.closed) {
          this.joinLo = (p.i - span + host.n) % host.n;
          this.joinHi = (p.i + span) % host.n;
        } else {
          this.joinLo = Math.max(0, p.i - span);
          this.joinHi = Math.min(host.n - 1, p.i + span);
        }
      }
    }
    this.setFeatures(o.features);
  }

  /** Sets the features (the Loop gets its own once the links have joined it) and their rails. */
  setFeatures(features: readonly RibbonFeature[]): void {
    this.features = features.slice().sort((a, b) => a.s0 - b.s0);
    this.featureAt.fill(-1);
    this.features.forEach((f, k) => {
      for (let i = 0; i < this.n; i++) if (this.s[i] >= f.s0 - 1 && this.s[i] <= f.s1 + 1) this.featureAt[i] = k;
    });
    this.rails.length = 0;
    this.buildRails();
  }

  knot(i: number): Vec3 {
    return [this.dirs[i * 3], this.dirs[i * 3 + 1], this.dirs[i * 3 + 2]];
  }

  right(i: number): Vec3 {
    return [this.rights[i * 3], this.rights[i * 3 + 1], this.rights[i * 3 + 2]];
  }

  private prev(i: number): number {
    return i > 0 ? i - 1 : this.closed ? this.n - 1 : 0;
  }

  private next(i: number): number {
    return i < this.n - 1 ? i + 1 : this.closed ? 0 : this.n - 1;
  }

  /**
   * From (segment i, fraction u), `metres` along the centre line (back when negative), into `out`: on into the
   * segments either side, held at an open ribbon's ends.
   */
  private stepAlong(i: number, u: number, metres: number, out: { i: number; u: number }): void {
    const len = (k: number) => {
      const j = this.next(k);
      return Math.max(1e-9, (j === 0 && this.closed ? this.length : this.s[j]) - this.s[k]);
    };
    const last = this.closed ? -1 : this.n - 2;
    let x = u * len(i) + metres;
    for (let guard = 0; guard < this.n; guard++) {
      if (x < 0) {
        if (!this.closed && i === 0) {
          x = 0;
          break;
        }
        i = this.prev(i);
        x += len(i);
      } else if (x > len(i)) {
        if (i === last) {
          x = len(i);
          break;
        }
        x -= len(i);
        i = this.next(i);
      } else break;
    }
    out.i = i;
    out.u = clamp(x / len(i), 0, 1);
  }

  private chord(a: number, b: number): number {
    const D = this.dirs;
    return Math.hypot(D[a * 3] - D[b * 3], D[a * 3 + 1] - D[b * 3 + 1], D[a * 3 + 2] - D[b * 3 + 2]);
  }

  /**
   * Cuts the features on the side of each junction short of its mouth (with room for their end tapers): a curb or a
   * bank goes on either side of it if a useful length is left, a kicker goes. Rollers span the ribbon and stay.
   */
  cutAt(junctions: readonly Junction[]): void {
    if (!junctions.length) return;
    let list = this.features.slice();
    for (const j of junctions) {
      const next: RibbonFeature[] = [];
      for (const f of list) {
        const taper = f.kind === 'curb' ? FEATURE.curb.taper : f.kind === 'bank' ? FEATURE.bank.taper : 0;
        const lo = j.s - j.halfWidth - taper - 0.5;
        const hi = j.s + j.halfWidth + taper + 0.5;
        if (f.kind === 'rollers' || f.side !== j.side || f.s1 <= lo || f.s0 >= hi) {
          next.push(f);
          continue;
        }
        if (f.kind === 'table') continue;
        const least = 2 * taper + 2;
        if (lo - f.s0 >= least) next.push({ ...f, s1: lo });
        if (f.s1 - hi >= least) next.push({ ...f, s0: hi });
      }
      list = next;
    }
    if (list.length !== this.features.length || list.some((f, k) => f !== this.features[k])) this.setFeatures(list);
  }

  /** The direction at (knot i, t). */
  pointAt(i: number, t: number): Vec3 {
    return moveAlong(this.knot(i), this.right(i), t / this.R);
  }

  /** The direction at (segment i, fraction u, t), into `out` (a new one when none is given). */
  pointAtSU(i: number, u: number, t: number, out: Vec3 = [0, 0, 0]): Vec3 {
    const j = this.next(i);
    const D = this.dirs;
    const Q = this.rights;
    const cx = D[i * 3] + (D[j * 3] - D[i * 3]) * u;
    const cy = D[i * 3 + 1] + (D[j * 3 + 1] - D[i * 3 + 1]) * u;
    const cz = D[i * 3 + 2] + (D[j * 3 + 2] - D[i * 3 + 2]) * u;
    const rx = Q[i * 3] + (Q[j * 3] - Q[i * 3]) * u;
    const ry = Q[i * 3 + 1] + (Q[j * 3 + 1] - Q[i * 3 + 1]) * u;
    const rz = Q[i * 3 + 2] + (Q[j * 3 + 2] - Q[i * 3 + 2]) * u;
    // moveAlong(normalize(c), normalize(r), t / R), written out so the join's every call allocates nothing.
    const a = t / this.R;
    const kc = Math.cos(a) / (Math.hypot(cx, cy, cz) || 1);
    const kr = Math.sin(a) / (Math.hypot(rx, ry, rz) || 1);
    const x = cx * kc + rx * kr;
    const y = cy * kc + ry * kr;
    const z = cz * kc + rz * kr;
    const l = Math.hypot(x, y, z) || 1;
    out[0] = x / l;
    out[1] = y / l;
    out[2] = z / l;
    return out;
  }

  /**
   * Projects a direction onto the centre line: the nearest knot in lo..hi (all knots by blocks when no hint), then
   * the nearer of its two segments. Null when no knot is within `maxMetres`.
   */
  project(dir: Vec3, lo = -1, hi = -1, maxMetres = 8): RibbonPoint | null {
    const D = this.dirs;
    let best = -1;
    let bestDot = Math.cos(maxMetres / this.R);
    let a0 = lo;
    let a1 = hi;
    const blocks = this.blocks;
    const lim = lo >= 0 ? null : this.blockLimits(maxMetres);
    // A hint with lo > hi wraps round a closed ribbon's start: lo..n-1, then 0..hi.
    const wraps = !lim && a0 > a1;
    for (let k = 0; k < (lim ? blocks.length : wraps ? 2 : 1); k++) {
      if (lim) {
        // Inside the block's cap grown by the reach.
        const b = blocks[k];
        if (b.c[0] * dir[0] + b.c[1] * dir[1] + b.c[2] * dir[2] < lim[k]) continue;
        a0 = b.lo;
        a1 = b.hi;
      } else if (wraps) {
        a0 = k === 0 ? lo : 0;
        a1 = k === 0 ? this.n - 1 : hi;
      }
      for (let i = a0; i <= a1; i++) {
        const d = D[i * 3] * dir[0] + D[i * 3 + 1] * dir[1] + D[i * 3 + 2] * dir[2];
        if (d > bestDot) {
          bestDot = d;
          best = i;
        }
      }
    }
    if (best < 0) return null;
    // The nearer segment: (best-1, best) or (best, best+1).
    const p = this.pt;
    p.overrun = 0;
    let found = false;
    let bestD = Infinity;
    // (No pair arrays: this runs for every groundRadius and grading call near a ribbon.)
    for (let side = 0; side < 2; side++) {
      const a = side ? best : this.prev(best);
      const b = side ? this.next(best) : best;
      if (a === b) continue;
      const abx = D[b * 3] - D[a * 3], aby = D[b * 3 + 1] - D[a * 3 + 1], abz = D[b * 3 + 2] - D[a * 3 + 2];
      const l2 = abx * abx + aby * aby + abz * abz || 1e-18;
      let u = ((dir[0] - D[a * 3]) * abx + (dir[1] - D[a * 3 + 1]) * aby + (dir[2] - D[a * 3 + 2]) * abz) / l2;
      let over = 0;
      if (!this.closed && a === 0 && u < 0) over = -u * Math.sqrt(l2) * this.R;
      else if (!this.closed && b === this.n - 1 && u > 1) over = (u - 1) * Math.sqrt(l2) * this.R;
      else if (u < 0 || u > 1) continue;
      if (over > 0) u = Math.min(1, Math.max(0, u));
      const px = D[a * 3] + abx * u, py = D[a * 3 + 1] + aby * u, pz = D[a * 3 + 2] + abz * u;
      const dd = (dir[0] - px) ** 2 + (dir[1] - py) ** 2 + (dir[2] - pz) ** 2;
      if (dd < bestD) {
        bestD = dd;
        p.i = a;
        p.u = u;
        p.overrun = over;
        found = true;
      }
    }
    if (!found) {
      p.i = best;
      p.u = 0;
    }
    const a = p.i;
    const b = this.next(a);
    const u = p.u;
    const sb = b === 0 && this.closed ? this.length : this.s[b];
    p.s = this.s[a] + (sb - this.s[a]) * u;
    const R_ = this.rights;
    const rx = R_[a * 3] + (R_[b * 3] - R_[a * 3]) * u;
    const ry = R_[a * 3 + 1] + (R_[b * 3 + 1] - R_[a * 3 + 1]) * u;
    const rz = R_[a * 3 + 2] + (R_[b * 3 + 2] - R_[a * 3 + 2]) * u;
    const rl = Math.hypot(rx, ry, rz) || 1;
    p.t = this.R * Math.asin(clamp((dir[0] * rx + dir[1] * ry + dir[2] * rz) / rl, -1, 1));
    return p;
  }

  /** The level and cross slope at a projected point, into `lv` and `sl`. */
  private base(i: number, u: number): void {
    const j = this.next(i);
    this.lv = this.levels[i] + (this.levels[j] - this.levels[i]) * u;
    this.sl = this.slopes[i] + (this.slopes[j] - this.slopes[i]) * u;
  }

  /** The rise per metre past the far end, going on along the ribbon (its last segment's grade). */
  private endGrade(): number {
    const n = this.n;
    const ds = this.s[n - 1] - this.s[n - 2];
    return ds > 1e-6 ? (this.levels[n - 1] - this.levels[n - 2]) / ds : 0;
  }

  /** The rise per metre back past the start, going away from the ribbon. */
  private startGrade(): number {
    const ds = this.s[1] - this.s[0];
    return ds > 1e-6 ? (this.levels[0] - this.levels[1]) / ds : 0;
  }

  /** True for a projected point beyond an open ribbon's start (rather than its far end). */
  private pastStart(p: RibbonPoint): boolean {
    return p.overrun > 0 && p.i === 0 && p.u === 0;
  }

  /** The blocks' caps grown by a reach (cosines), for the last reach asked: searches mostly ask the same one. */
  private blockLimits(maxMetres: number): Float64Array {
    if (maxMetres !== this.limitsFor) {
      const reach = maxMetres / this.R;
      for (let k = 0; k < this.blocks.length; k++) this.limits[k] = Math.cos(Math.min(Math.PI, Math.acos(Math.min(1, this.blocks[k].cos)) + reach));
      this.limitsFor = maxMetres;
    }
    return this.limits;
  }

  /** Height (radius) of the poured top at (s, t) with |t| <= halfWidth, from the knot segment (i, u). */
  heightAt(i: number, u: number, s: number, t: number): number {
    this.base(i, u);
    let h = this.lv + t * this.sl;
    const fi = this.featureAt[i] >= 0 ? this.featureAt[i] : this.featureAt[this.next(i)];
    if (fi >= 0) h += this.featureHeight(this.features[fi], s, t);
    if (this.joinStart && s < this.joinReach) {
      // Meet the surface it starts on exactly, whatever that one's grade and bank, then ease into its own.
      const r = this.joinLevel(this.pointAtSU(i, u, t, this.joinDir));
      if (!Number.isNaN(r)) h = r + (h - r) * this.joinBlend(i, u);
    }
    return h;
  }

  /**
   * The level of what a joined ribbon starts on under `at`: its surface where it is poured; beyond its edge, the ground
   * the grading carries on from it (a banked turn's slope carried over the edge, not the edge's level: that made a
   * crest between two mesh rows, 3 cm off the mesh). NaN where the host does not reach.
   */
  private joinLevel(at: Vec3): number {
    const e = this.joinHit;
    const host = this.joinStart!;
    // (Only the host's level is wanted here, not the sinks and dips its grading works out.)
    if (!(host instanceof Ribbon ? host.edgeLevel(at, e, this.joinLo, this.joinHi) !== null : host.edge(at, e, this.joinLo, this.joinHi))) return NaN;
    return e.d < 0 ? e.surface : e.r + carried(e.slope ?? 0, e.d);
  }

  /**
   * Beside a joined ribbon's edge at a projected point (its feather, the ground beyond): the edge's level `edge` and
   * what its own cross slope adds out there (`rise`), where it has eased into its own level; where it still keeps
   * its host's level, the host's level where the point lies (the host's grade along its length, carried square across
   * from the edge instead, stood a feather 8 to 14 cm off the host's beside a mouth on seed 9). Equal to `edge` at
   * the edge itself.
   */
  private joinBeside(p: RibbonPoint, edge: number, rise: number): number {
    if (!this.joinStart || p.s >= this.joinReach) return edge + rise;
    const k = this.joinBlend(p.i, p.u);
    if (k >= 1) return edge + rise;
    const hw = this.halfWidth;
    const here = this.joinLevel(this.pointAtSU(p.i, p.u, p.t, this.joinDir));
    const side = this.joinLevel(this.pointAtSU(p.i, p.u, Math.sign(p.t || 1) * Math.min(hw, Math.abs(p.t)), this.joinDir));
    if (Number.isNaN(here) || Number.isNaN(side)) return edge + rise;
    return edge + rise * k + (here - side) * (1 - k);
  }

  /**
   * How far a joined ribbon has eased from its host's level into its own at segment (i, u): 0 until its concrete's
   * nearest point is JOIN_HOLD past the host's edge, 1 after `joinEase` more. One weight for the whole cross-section, so the
   * concrete, its feather and the ground beside it ease together.
   */
  private joinBlend(i: number, u: number): number {
    const N = this.joinNear;
    const a = N[i];
    const b = i + 1 < this.n ? N[i + 1] : a;
    return smoothstep(JOIN_HOLD, JOIN_HOLD + this.joinEase, a + (b - a) * u);
  }

  /**
   * The surface (feather included) at a projected point, or NaN beyond the feather or before a joined start (the
   * concrete it joins goes on there). The feather goes on at the concrete's own cross slope (past an end, its grade)
   * and drops `featherDrop` over `featherWidth` from there: a feather falling away level from the high edge of a
   * banked turn made a crease of the bank plus 7° (22° on the Loop; GEOMETRY.md 8 asks under 10°). Past an end it is
   * square, like a plaza's corners, so the mesh's corner triangles hold it exactly.
   */
  surfaceAt(p: RibbonPoint): number {
    const hw = this.halfWidth;
    const fw = EDGE.featherWidth;
    const at = Math.abs(p.t);
    const across = at - hw;
    const start = this.pastStart(p);
    // (A centimetre of slack, here and at the feather's outer edge: the mesh's first and outer rows lie on those
    // lines, and a chord between two of their vertices projects a hair outside, 2 mm on the outside of the Loop's turns.)
    if (start && this.joinStart && p.overrun > SLACK) return NaN;
    const over = start && this.joinStart ? 0 : p.overrun;
    if (over <= 0 && across <= 0) return this.heightAt(p.i, p.u, p.s, p.t);
    const out = Math.max(over, across);
    if (out > fw + SLACK) return NaN;
    const side = p.t >= 0 ? 1 : -1;
    const edge = this.heightAt(p.i, p.u, p.s, side * Math.min(hw, at));
    let rise = across > 0 ? side * this.sl * across : 0;
    if (over > 0) rise += (start ? this.startGrade() : this.endGrade()) * over;
    return this.joinBeside(p, edge, rise) - EDGE.featherDrop * Math.min(1, out / fw);
  }

  surface(dir: Vec3, lo = -1, hi = -1): number {
    const p = this.project(dir, lo, hi, this.halfWidth + EDGE.featherWidth + 1.5);
    return p ? this.surfaceAt(p) : NaN;
  }

  edge(dir: Vec3, out: EdgeHit, lo = -1, hi = -1): boolean {
    const p = this.edgeLevel(dir, out, lo, hi);
    if (!p) return false;
    if (out.d < 0) {
      // An open end is an edge from inside too: the ground under a lane's last metres sinks only as near an edge (it
      // sank deep, and the coarse chord from there to past the end left the end standing 33 cm over the ground). A
      // joined start is no edge: the concrete it joins goes on. (`d` stays the distance to the sides: the planners
      // lay lanes by it, and lanes leaving others' ends instead gave up a fifth more far samples on seed 2.)
      let inside = -out.d;
      if (!this.closed) {
        inside = Math.min(inside, this.length - p.s);
        if (!this.joinStart) inside = Math.min(inside, p.s);
      }
      out.sink = (inside < EDGE.sinkBand ? EDGE.sink : EDGE.sinkDeep) + Math.max(this.featureDip(p), this.curveDip(p));
      out.dip = 0;
    } else {
      out.dip = Math.min(EDGE.featherDrop - EDGE.grassDrop - 0.01, Math.max(this.featureDip(p), this.curveDip(p)));
      // The ground beside lies under the feather (types.ts besideLevel); before a joined start there is none (the
      // concrete it joins goes on, with its own).
      out.feather = this.joinStart && p.overrun > 0 && this.pastStart(p) ? 0 : EDGE.featherWidth;
    }
    return true;
  }

  /**
   * What `edge` fills but the sink and the dip (`d`, `r`, `slope`, and `surface` inside): the projected point, or
   * null beyond what it grades. A ribbon joining this one reads its level here for every height in its first metres.
   */
  edgeLevel(dir: Vec3, out: EdgeHit, lo = -1, hi = -1): RibbonPoint | null {
    const reach = this.halfWidth + EDGE.shoulder + this.shapeWidth + 20;
    const p = this.project(dir, lo, hi, reach);
    if (!p) return null;
    const hw = this.halfWidth;
    const side = p.t >= 0 ? 1 : -1;
    const across = Math.abs(p.t) - hw;
    const start = this.pastStart(p);
    out.d = p.overrun > 0 ? Math.hypot(p.overrun, Math.max(0, across)) : across;
    out.r = this.heightAt(p.i, p.u, p.s, side * Math.min(hw, Math.abs(p.t)));
    // Which way the ground goes on from the nearest edge point: the cross slope beside it, the grade past an end.
    // (Round the corner past an end the two blend by how far out each way, so the ground and a join reading it have
    // no step where one gives way to the other.)
    const grade = start ? this.startGrade() : this.endGrade();
    const aside = Math.max(0, across);
    out.slope = p.overrun > 0 ? (p.overrun * grade + aside * side * this.sl) / (p.overrun + aside) : side * this.sl;
    if (out.d < 0) out.surface = this.heightAt(p.i, p.u, p.s, p.t);
    else if (this.joinStart && p.s < this.joinReach && p.overrun <= 0) {
      // Beside the mouth the ground goes on from the host's level where it lies, as the feather does: the level
      // carried in `r` (slope 0), so the ground beside both edges is one, under both feathers.
      out.r = this.joinBeside(p, out.r, carried(out.slope, out.d));
      out.slope = 0;
    }
    return p;
  }

  /**
   * How far a coarse chord through a projected point stands over the surface where it curves up (a join climbing off
   * the Loop, the foot of a kicker): the mean of the heights 1.5 m either way, along and across, less the height
   * here. A chord between two coarse vertices each sunk by this much passes under the surface between them (a link
   * starting up off the Loop had the coarse ground 1.7 cm through it). Only over a join: elsewhere a ribbon's own
   * gentle profile curves too little to poke through, and sinking the ground by it steepened the climb out of the
   * feather past 10° on lanes graded at 10 %.
   */
  private curveDip(p: RibbonPoint): number {
    // Where it joins what it starts on, and anywhere along an open ribbon (a lane's grade turning up out of a dip: a
    // coarse chord across the dip stood 1.9 cm over a lane's edge). The Loop's own curves are its features'.
    if (this.closed) return 0;
    const a = 1.5;
    const hw = this.halfWidth;
    const t = clamp(p.t, -hw, hw);
    const i0 = p.i;
    const u0 = p.u;
    const s0 = p.s;
    const h = this.heightAt(i0, u0, s0, t);
    // (Symmetric steps, shortened by the sides and an open end: a lopsided pair reads a plain cross slope as a curve.)
    const as = this.closed ? a : Math.min(a, s0, this.length - s0);
    const at = Math.min(a, hw - Math.abs(t));
    const along = as > 0.05 ? (this.heightAtS(s0 - as, t) + this.heightAtS(s0 + as, t)) / 2 - h : 0;
    const across = at > 0.05 ? (this.heightAt(i0, u0, s0, t - at) + this.heightAt(i0, u0, s0, t + at)) / 2 - h : 0;
    return Math.max(0, along, across);
  }

  /** Height at arc length `s` (wrapped round a closed ribbon, held at an open one's ends) and `t`. */
  private heightAtS(s: number, t: number): number {
    if (this.closed) s = ((s % this.length) + this.length) % this.length;
    else s = clamp(s, 0, this.length);
    const i = this.knotAtS(s);
    const j = this.next(i);
    const sj = j === 0 && this.closed ? this.length : this.s[j];
    const u = sj > this.s[i] ? clamp((s - this.s[i]) / (sj - this.s[i]), 0, 1) : 0;
    return this.heightAt(i, u, s, t);
  }

  /**
   * How far the surface near a projected point dips below it within a coarse triangle's reach (1.5 m along and
   * across): a coarse chord across rollers' troughs or under a bank's concave face would stand above a sink measured
   * here alone (7 cm through the rollers on seed 1234).
   */
  private featureDip(p: RibbonPoint): number {
    const fi = this.featureAt[p.i] >= 0 ? this.featureAt[p.i] : this.featureAt[this.next(p.i)];
    if (fi < 0) return 0;
    const f = this.features[fi];
    const here = this.featureHeight(f, p.s, p.t);
    const hw = this.halfWidth;
    let low = here;
    for (let a = -2; a <= 2; a++) {
      for (let b = -2; b <= 2; b++) {
        low = Math.min(low, this.featureHeight(f, p.s + a * 0.75, clamp(p.t + b * 0.75, -hw, hw)));
      }
    }
    return here - low;
  }

  footprint(step: number, visit: (dir: Vec3, knot: number) => void): void {
    const w = this.halfWidth + EDGE.featherWidth + 0.6;
    const k = Math.max(1, Math.ceil((2 * w) / step));
    for (let i = 0; i < this.n; i++) for (let j = 0; j <= k; j++) visit(this.pointAt(i, -w + (2 * w * j) / k), i);
    // Past a free end, its feather.
    if (this.closed) return;
    const n = this.n;
    const ends: [number, number][] = [[n - 1, n - 2]];
    if (!this.joinStart) ends.push([0, 1]);
    const reach = EDGE.featherWidth + 0.6;
    const m = Math.max(1, Math.ceil(reach / step));
    for (const [e, f] of ends) {
      const away = tangentToward(this.knot(e), this.knot(f));
      if (!away) continue;
      const out = scale(away, -1);
      for (let a = 1; a <= m; a++) {
        const tip = moveAlong(this.knot(e), out, (reach * a) / m / this.R);
        for (let j = 0; j <= k; j++) visit(moveAlong(tip, this.right(e), (-w + (2 * w * j) / k) / this.R), e);
      }
    }
  }

  /** Columns across the ribbon: every paint band and feature face gets its own, the rest about half a metre apart. */
  private columns(): number[] {
    const hw = this.halfWidth;
    const F = FEATURE;
    const cols = new Set<number>();
    const add = (t: number) => cols.add(Math.round(t * 1000) / 1000);
    for (const sg of [-1, 1]) {
      for (const t of [
        hw + EDGE.featherWidth,
        hw,
        hw - LINES.edgeOut,
        hw - LINES.edgeIn,
        hw - F.curb.width,
        hw - F.curb.width - F.curb.face,
        hw - F.bank.width,
        -F.table.inner,
        -F.table.inner - F.table.sideWidth,
        LINES.centre,
      ])
        add(sg * t);
    }
    for (let t = -hw + 0.5; t < hw - 0.25; t += 0.5) add(t);
    // A joined ribbon's feather beside its mouth falls from its host's level where it lies, which bends where it
    // crosses the host's edge: columns every 0.3 m across it (one strip cut the bend 2.5 cm on seed 2's Lane 5).
    if (this.joinStart) for (const sg of [-1, 1]) for (let k = 1; k < JOIN_FEATHER; k++) add(sg * (hw + (EDGE.featherWidth * k) / JOIN_FEATHER));
    // A kicker's table eases down to the flat half across a metre (a smoothstep of 0.6 m): columns every 20 cm there,
    // or the half-metre chords cut 4 cm under it.
    if (this.features.some((f) => f.kind === 'table')) {
      for (let k = 1; k < 5; k++) for (const sg of [-1, 1]) add(sg * (-F.table.inner + (F.table.sideWidth * k) / 5));
    }
    const sorted = [...cols].sort((a, b) => a - b);
    return sorted.filter((t, i) => i === 0 || t - sorted[i - 1] > 0.02);
  }

  /**
   * The mesh's rows along the ribbon: one at every knot, one more at every kink a feature puts between knots (a
   * kicker's lip: its 0.58 slope meeting the table between two knot rows was cut by the chord, 6.5 cm under the
   * height function), and a feather row past each free end.
   */
  private rows(): { i: number; u: number; s: number; over: number }[] {
    const rows: { i: number; u: number; s: number; over: number }[] = [];
    const n = this.n;
    const extra: number[] = [];
    const T = FEATURE.table;
    // Between knot rows, every quarter metre where a feature bends fast along the ribbon: a kicker's ramps (with its
    // side easing, a bend both ways), a bank's and a curb's end tapers (a smoothstep of 0.9 m over 2.5 m cut 2.7 cm).
    const fill = (a: number, b: number) => {
      for (let x = a + 0.25; x < b - 0.05; x += 0.25) extra.push(x);
    };
    // The join reads the surface it starts on, which kinks where it crosses that one's edge (a plaza's ground lifted
    // toward a piece, a bank): quarter-metre rows there too (half-metre ones cut the kink 3 cm).
    if (this.joinStart) fill(-0.25, this.joinReach);
    for (const f of this.features) {
      if (f.kind === 'table') {
        extra.push(f.s0 + T.up, f.s0 + T.up + T.top);
        fill(f.s0, f.s0 + T.up);
        fill(f.s0 + T.up + T.top, f.s0 + T.up + T.top + T.down);
      } else if (f.kind === 'bank' || f.kind === 'curb') {
        const taper = f.kind === 'bank' ? FEATURE.bank.taper : FEATURE.curb.taper;
        fill(f.s0, f.s0 + taper);
        fill(f.s1 - taper, f.s1);
      }
    }
    extra.sort((a, b) => a - b);
    if (!this.closed && !this.joinStart) rows.push({ i: 0, u: 0, s: 0, over: -EDGE.featherWidth });
    let e = 0;
    for (let i = 0; i < n; i++) {
      rows.push({ i, u: 0, s: this.s[i], over: 0 });
      const j = this.next(i);
      if (j === i || (j === 0 && !this.closed)) continue;
      const sj = j === 0 ? this.length : this.s[j];
      while (e < extra.length && extra[e] < sj) {
        const s = extra[e++];
        // Not within a centimetre of a knot row (a sliver; 3 cm off it, a kicker's lip still cut 2 cm under the function).
        if (s > this.s[i] + 0.01 && s < sj - 0.01) rows.push({ i, u: (s - this.s[i]) / (sj - this.s[i]), s, over: 0 });
      }
    }
    // (A joined ribbon's feather has JOIN_FEATHER columns a side, so the square corners past its end get as many rows.)
    const endRows = this.closed ? 0 : this.joinStart ? JOIN_FEATHER : 1;
    for (let k = 1; k <= endRows; k++) rows.push({ i: n - 2, u: 1, s: this.length, over: (EDGE.featherWidth * k) / endRows });
    return rows;
  }

  /**
   * The mesh, and per triangle (in the order of its one part) 1 where the triangle is the feather (beside the edges,
   * past a free end): drawn as the ground it lies on (landformMeshes.ts), collided like the rest.
   */
  mesh(): RibbonMesh {
    const cols = this.columns();
    const C = cols.length;
    const rowList = this.rows();
    const rows = rowList.length;
    const positions = new Float32Array(rows * C * 3);
    const paint = new Uint8Array(rows * C);
    const district = new Int8Array(rows * C);
    const d: Vec3 = [0, 0, 0];
    const n = this.n;
    for (let k = 0; k < rows; k++) {
      const row = rowList[k];
      const end = row.over > 0 ? n - 1 : 0;
      // Past an end: along the ribbon's own heading there, then across by `t` (`right` stays square to that walk).
      const away = row.over === 0 ? null : row.over > 0 ? tangentToward(this.knot(n - 2), this.knot(n - 1)) : tangentToward(this.knot(1), this.knot(0));
      const tip = away ? moveAlong(this.knot(end), tangentAt(this.knot(end), away), Math.abs(row.over) / this.R) : null;
      for (let j = 0; j < C; j++) {
        const t = cols[j];
        let r: number;
        if (tip) {
          const q = moveAlong(tip, this.right(end), t / this.R);
          d[0] = q[0];
          d[1] = q[1];
          d[2] = q[2];
          // Read back through the projection the board's ground uses, so vertex and function agree exactly.
          r = this.surface(d);
          if (Number.isNaN(r)) r = this.surfaceAt({ i: row.over > 0 ? n - 2 : 0, u: row.over > 0 ? 1 : 0, s: row.s, t, overrun: Math.abs(row.over) });
        } else {
          this.pointAtSU(row.i, row.u, t, d);
          r = this.surfaceAt({ i: row.i, u: row.u, s: row.s, t, overrun: 0 });
          // Every row, a knot's as well as one between knots, is read back through the projection the board's ground
          // uses: off the centre line, on a turn, the segment's chord and the knots' rights disagree by half the turn,
          // a few centimetres of s at the feather's edge. Where the surface changes fast along the ribbon (a bank's
          // taper on a turn) the vertex then stood centimetres off its own function (6 cm on seed 19). Two Newton
          // steps put the vertex where it projects back to the row's own s (so a kink there, a kicker's lip or a
          // knot's change of grade, stays in the mesh), stepping into the next segment when it must, then the
          // function is read there. (The steps project among the knots near the row, which is cheap; the function is
          // read once at the end through the whole search `surface` makes, which is what the board's ground answers.)
          const reach = this.halfWidth + EDGE.featherWidth + 1.5;
          const lo = n < 20 ? -1 : this.closed ? (row.i - 8 + n) % n : Math.max(0, row.i - 8);
          const hi = n < 20 ? -1 : this.closed ? (row.i + 9) % n : Math.min(n - 1, row.i + 9);
          let i = row.i;
          let u = row.u;
          for (let it = 0; it < 2; it++) {
            const p = this.project(d, lo, hi, reach);
            if (!p) break;
            let miss = row.s - p.s;
            if (this.closed && Math.abs(miss) > this.length / 2) miss -= Math.sign(miss) * this.length;
            if (Math.abs(miss) < 1e-4) break;
            this.stepAlong(i, u, miss, this.seg);
            i = this.seg.i;
            u = this.seg.u;
            this.pointAtSU(i, u, t, d);
          }
          const back = this.surface(d);
          if (!Number.isNaN(back)) r = back;
        }
        const v = k * C + j;
        positions[v * 3] = d[0] * r;
        positions[v * 3 + 1] = d[1] * r;
        positions[v * 3 + 2] = d[2] * r;
        paint[v] = tip ? PAINT.rim : this.paintAt(row.i, row.s, t);
        district[v] = this.districts[row.u > 0.5 ? this.next(row.i) : tip ? end : row.i];
      }
    }
    const hw = this.halfWidth;
    const segs = this.closed ? rows : rows - 1;
    const idx = new Uint32Array(segs * (C - 1) * 6);
    const feather = new Uint8Array(segs * (C - 1) * 2);
    let k = 0;
    for (let i = 0; i < segs; i++) {
      const a = i * C;
      const b = ((i + 1) % rows) * C;
      // The feather's square corners past an end: split along the diagonal out from the concrete's corner, so each
      // triangle is one plane of the feather (the other diagonal folds it 4 cm off).
      const endStrip = !this.closed && i >= rows - 1 - (this.joinStart ? JOIN_FEATHER : 1);
      const startStrip = !this.closed && !this.joinStart && i === 0;
      for (let j = 0; j < C - 1; j++) {
        const plus = cols[j] >= hw - 1e-6;
        const minus = cols[j + 1] <= -hw + 1e-6;
        if (endStrip || startStrip || plus || minus) feather[k / 3] = feather[k / 3 + 1] = 1;
        if ((endStrip && plus) || (startStrip && minus)) {
          idx[k++] = a + j;
          idx[k++] = a + j + 1;
          idx[k++] = b + j + 1;
          idx[k++] = a + j;
          idx[k++] = b + j + 1;
          idx[k++] = b + j;
          continue;
        }
        // Faces up (out of the planet): along s then across +t is clockwise seen from above, so wind the other way.
        idx[k++] = a + j;
        idx[k++] = a + j + 1;
        idx[k++] = b + j;
        idx[k++] = b + j;
        idx[k++] = a + j + 1;
        idx[k++] = b + j + 1;
      }
    }
    const tag: SurfaceTag = { name: `${this.kind} ${this.id}`, transition: null, topRadius: null };
    return { positions, paint, district, parts: [{ tag, indices: idx }], feather };
  }

  private paintAt(i: number, s: number, t: number): Paint {
    const hw = this.halfWidth;
    const at = Math.abs(t);
    if (at > hw + 1e-3) return PAINT.rim;
    const fi = this.featureAt[i];
    if (fi >= 0) {
      const f = this.features[fi];
      const tt = t * f.side;
      if (f.kind === 'curb' && s >= f.s0 && s <= f.s1 && tt >= hw - FEATURE.curb.width - FEATURE.curb.face - 1e-3) {
        return tt >= hw - FEATURE.curb.width - 1e-3 ? PAINT.coping : PAINT.rim;
      }
      if (f.kind === 'bank' && s >= f.s0 && s <= f.s1 && tt > hw - FEATURE.bank.width + 0.1) return PAINT.wall;
      if (f.kind === 'table' && tt > -FEATURE.table.inner - FEATURE.table.sideWidth + 0.1) {
        const x = s - f.s0;
        const T = FEATURE.table;
        if (x > 0 && x < T.up) return PAINT.wall;
        if (x >= T.up && x <= T.up + T.top) return Math.floor((x - T.up) / 0.5) % 2 === 0 ? PAINT.gap : PAINT.concreteAlt;
        if (x > T.up + T.top && x < T.up + T.top + T.down) return PAINT.wall;
      }
    }
    if (at >= hw - LINES.edgeIn - 1e-3 && at <= hw - LINES.edgeOut + 1e-3) return PAINT.line;
    if (at <= LINES.centre + 1e-3 && Math.floor(s / LINES.dash) % 2 === 0) return PAINT.line;
    return Math.floor(s / LINES.slab) % 2 === 0 ? PAINT.concrete : PAINT.concreteAlt;
  }

  /** A feature's height over the plain ribbon at (s, t). */
  private featureHeight(f: RibbonFeature, s: number, t: number): number {
    const hw = this.halfWidth;
    const tt = t * f.side;
    switch (f.kind) {
      case 'rollers': {
        if (s < f.s0 || s > f.s1) return 0;
        const R_ = FEATURE.rollers;
        return R_.height * 0.5 * (1 - Math.cos((2 * Math.PI * (s - f.s0)) / R_.wavelength));
      }
      case 'table': {
        const T = FEATURE.table;
        const x = s - f.s0;
        let h = 0;
        if (x <= 0 || x >= T.up + T.top + T.down) return 0;
        if (x < T.up) h = T.height * Math.pow(x / T.up, T.power);
        else if (x <= T.up + T.top) h = T.height;
        else h = T.height * (1 - smoothstep(0, 1, (x - T.up - T.top) / T.down));
        return h * smoothstep(-T.inner - T.sideWidth, -T.inner, tt);
      }
      case 'curb': {
        const C = FEATURE.curb;
        if (s < f.s0 || s > f.s1) return 0;
        const along = smoothstep(f.s0, f.s0 + C.taper, s) * (1 - smoothstep(f.s1 - C.taper, f.s1, s));
        const inner = hw - C.width;
        const across = clamp((tt - (inner - C.face)) / C.face, 0, 1);
        return C.height * along * across;
      }
      case 'bank': {
        const B = FEATURE.bank;
        if (s < f.s0 || s > f.s1) return 0;
        const along = smoothstep(f.s0, f.s0 + B.taper, s) * (1 - smoothstep(f.s1 - B.taper, f.s1, s));
        const x = clamp((tt - (hw - B.width)) / B.width, 0, 1);
        return B.height * along * Math.pow(x, B.power);
      }
    }
  }

  /** Curbs carry a rail along their inner top edge. */
  private buildRails(): void {
    const C = FEATURE.curb;
    for (const f of this.features) {
      if (f.kind !== 'curb') continue;
      const points: Vec3[] = [];
      const t = f.side * (this.halfWidth - C.width + C.railRadius);
      const a = f.s0 + C.taper;
      const b = f.s1 - C.taper;
      const count = Math.max(2, Math.round((b - a) / 1.0) + 1);
      let district = -1;
      for (let k = 0; k < count; k++) {
        const s = a + ((b - a) * k) / (count - 1);
        const i = this.knotAtS(s);
        const u = (s - this.s[i]) / Math.max(1e-6, this.s[this.next(i)] - this.s[i] || 1e-6);
        const j = this.next(i);
        const c = normalize([
          this.dirs[i * 3] + (this.dirs[j * 3] - this.dirs[i * 3]) * u,
          this.dirs[i * 3 + 1] + (this.dirs[j * 3 + 1] - this.dirs[i * 3 + 1]) * u,
          this.dirs[i * 3 + 2] + (this.dirs[j * 3 + 2] - this.dirs[i * 3 + 2]) * u,
        ]);
        const rt = normalize(sub(this.right(i), scale(c, dot(this.right(i), c))));
        const d = moveAlong(c, rt, t / this.R);
        const r = this.heightAt(i, clamp(u, 0, 1), s, t) - C.railDrop;
        points.push(scale(d, r));
        district = this.districts[i];
      }
      this.rails.push({
        name: `curb ${this.id}.${this.rails.length}`,
        points,
        closed: false,
        radius: C.railRadius,
        surfaceOffset: C.surfaceOffset,
        district,
      });
    }
  }

  signature(): number[] {
    const out = [this.n, this.closed ? 1 : 0, this.halfWidth];
    for (let i = 0; i < this.n; i++) out.push(this.dirs[i * 3] * this.R, this.dirs[i * 3 + 1] * this.R, this.dirs[i * 3 + 2] * this.R, this.levels[i], this.slopes[i]);
    const kinds: FeatureKind[] = ['rollers', 'table', 'curb', 'bank'];
    for (const f of this.features) out.push(kinds.indexOf(f.kind), f.s0, f.s1, f.side);
    return out;
  }

  /** The knot at or before arc length s. */
  knotAtS(s: number): number {
    let lo = 0;
    let hi = this.n - 1;
    if (s >= this.s[hi]) return hi;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (this.s[m] <= s) lo = m;
      else hi = m;
    }
    return lo;
  }
}

/** Resamples a polyline of unit directions (closed or open) to knots about `spacing` metres apart. */
export function resample(dirs: readonly Vec3[], closed: boolean, spacing: number, R: number): Vec3[] {
  const pts = closed ? [...dirs, dirs[0]] : dirs.slice();
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const d = pts[i];
    const p = pts[i - 1];
    cum.push(cum[i - 1] + Math.hypot(d[0] - p[0], d[1] - p[1], d[2] - p[2]) * R);
  }
  const total = cum[cum.length - 1];
  const count = Math.max(2, Math.round(total / spacing));
  const out: Vec3[] = [];
  let seg = 0;
  const last = closed ? count : count + 1;
  for (let k = 0; k < last; k++) {
    const s = (total * k) / count;
    while (seg < cum.length - 2 && cum[seg + 1] < s) seg++;
    const u = (s - cum[seg]) / Math.max(1e-9, cum[seg + 1] - cum[seg]);
    const a = pts[seg];
    const b = pts[seg + 1];
    out.push(normalize([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]));
  }
  return out;
}

/** Smooths a per-knot series with a Gaussian of `sigma` knots (wrapping when closed). */
export function smoothSeries(v: readonly number[], sigma: number, closed: boolean): number[] {
  const n = v.length;
  const k = Math.max(1, Math.ceil(sigma * 3));
  const w: number[] = [];
  for (let j = -k; j <= k; j++) w.push(Math.exp(-(j * j) / (2 * sigma * sigma)));
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let ws = 0;
    for (let j = -k; j <= k; j++) {
      let m = i + j;
      if (closed) m = ((m % n) + n) % n;
      else if (m < 0 || m >= n) continue;
      sum += v[m] * w[j + k];
      ws += w[j + k];
    }
    out[i] = sum / ws;
  }
  return out;
}

/** Smooths a closed or open path of unit directions with a Gaussian of `sigma` points (ends held when open). */
export function smoothPath(dirs: readonly Vec3[], sigma: number, closed: boolean): Vec3[] {
  const xs = smoothSeries(dirs.map((d) => d[0]), sigma, closed);
  const ys = smoothSeries(dirs.map((d) => d[1]), sigma, closed);
  const zs = smoothSeries(dirs.map((d) => d[2]), sigma, closed);
  const out = dirs.map((_, i) => normalize([xs[i], ys[i], zs[i]]));
  if (!closed) {
    out[0] = dirs[0];
    out[out.length - 1] = dirs[dirs.length - 1];
  }
  return out;
}

/**
 * Limits a level profile's grade: every step rises or falls at most `grade` times its length (forward and backward
 * passes pull peaks down and fill dips, the least change that obeys the limit), with fixed knots held.
 */
export function limitGrade(levels: number[], s: ArrayLike<number>, grade: number, closed: boolean, total: number, passes = 6): number[] {
  const v = levels.slice();
  const n = v.length;
  const ds = (a: number, b: number) => (b > a ? s[b] - s[a] : s[b] + total - s[a]);
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 1; i < n + (closed ? 1 : 0); i++) {
      const a = (i - 1) % n;
      const b = i % n;
      const m = grade * ds(a, b);
      v[b] = clamp(v[b], v[a] - m, v[a] + m);
    }
    for (let i = n - 2 + (closed ? 1 : 0); i >= 0; i--) {
      const a = (i + 1) % n;
      const b = i;
      const m = grade * ds(b, a);
      v[b] = clamp(v[b], v[a] - m, v[a] + m);
    }
  }
  return v;
}

/** The unit tangent at `at` continuing the great circle a walk along `t` was on (t a tangent at a nearby point). */
function tangentAt(at: Vec3, t: Vec3): Vec3 {
  return normalize(sub(t, scale(at, dot(t, at))));
}

/**
 * The junction a ribbon `joining` makes on `host` (it starts on it, on `side`): the stretch of `host` its mouth, its
 * first JOIN metres edge to edge, lies beside. Null when none of it projects onto `host`.
 */
export function mouth(host: Ribbon, joining: Ribbon, side: 1 | -1): Junction | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < joining.n && joining.s[i] <= JOIN + 1; i++) {
    for (const t of [-joining.halfWidth, 0, joining.halfWidth]) {
      const p = host.project(joining.pointAt(i, t), -1, -1, host.halfWidth + JOIN + 4);
      if (!p) continue;
      lo = Math.min(lo, p.s);
      hi = Math.max(hi, p.s);
    }
  }
  // (A mouth across a closed ribbon's start would read as nearly its whole length: the Loop's features are clear of
  // its start anyway, and a short mouth is all a junction can be.)
  if (lo > hi || hi - lo > 4 * (joining.halfWidth + JOIN)) return null;
  return { on: host, s: (lo + hi) / 2, side, halfWidth: (hi - lo) / 2 };
}
