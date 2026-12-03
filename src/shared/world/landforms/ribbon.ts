/**
 * A ribbon: a poured strip along a centre line (the Loop, a link). Its knots are about half a metre apart; each has
 * a level (radius of the centre line), a cross slope (the bank in turns) and a district. Features ride on top:
 * rollers, a tabletop kicker, a curb along one edge, a bank up one edge.
 *
 * Coordinates: s along the centre line (metres), t across it (metres, + toward `right` = up × forward). A direction
 * maps to (s, t) by projecting onto the nearest segment; a mesh vertex is made at a knot as the great-circle step `t`
 * along that knot's `right`, so it maps back to exactly its own (s, t) and stands at exactly `height(s, t)`.
 */
import { cross, dot, moveAlong, normalize, scale, sub, type Vec3 } from '../../math';
import { EDGE, PAINT, type EdgeHit, type Landform, type LandformMesh, type Paint, type RailSpec, type SurfaceTag } from './types';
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
  private readonly joinHit: EdgeHit = { d: 0, r: 0, surface: 0, sink: 0 };
  private readonly pt: RibbonPoint = { i: 0, u: 0, s: 0, t: 0, overrun: 0 };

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
      const along = normalize(sub(fwd, scale(c, dot(fwd, c))));
      this.rights.set(normalize(cross(c, along)), i * 3);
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

  private chord(a: number, b: number): number {
    const D = this.dirs;
    return Math.hypot(D[a * 3] - D[b * 3], D[a * 3 + 1] - D[b * 3 + 1], D[a * 3 + 2] - D[b * 3 + 2]);
  }

  /** The direction at (knot i, t). */
  pointAt(i: number, t: number): Vec3 {
    return moveAlong(this.knot(i), this.right(i), t / this.R);
  }

  /** The direction at (segment i, fraction u, t). */
  pointAtSU(i: number, u: number, t: number): Vec3 {
    const j = this.next(i);
    const D = this.dirs;
    const c = normalize([D[i * 3] + (D[j * 3] - D[i * 3]) * u, D[i * 3 + 1] + (D[j * 3 + 1] - D[i * 3 + 1]) * u, D[i * 3 + 2] + (D[j * 3 + 2] - D[i * 3 + 2]) * u]);
    const r = this.right(i);
    const r2 = this.right(j);
    const rt = normalize([r[0] + (r2[0] - r[0]) * u, r[1] + (r2[1] - r[1]) * u, r[2] + (r2[2] - r[2]) * u]);
    return moveAlong(c, rt, t / this.R);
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
    for (let k = 0; k < (lim ? blocks.length : 1); k++) {
      if (lim) {
        // Inside the block's cap grown by the reach.
        const b = blocks[k];
        if (b.c[0] * dir[0] + b.c[1] * dir[1] + b.c[2] * dir[2] < lim[k]) continue;
        a0 = b.lo;
        a1 = b.hi;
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

  /** The level and cross slope at a projected point. */
  private base(i: number, u: number): [number, number] {
    const j = this.next(i);
    return [this.levels[i] + (this.levels[j] - this.levels[i]) * u, this.slopes[i] + (this.slopes[j] - this.slopes[i]) * u];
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
    const [level, slope] = this.base(i, u);
    let h = level + t * slope;
    const fi = this.featureAt[i] >= 0 ? this.featureAt[i] : this.featureAt[this.next(i)];
    if (fi >= 0) h += this.featureHeight(this.features[fi], s, t);
    if (this.joinStart && s < JOIN) {
      // Meet the surface it starts on exactly, whatever that one's grade and bank, then ease into its own.
      // Its surface where it is poured, its edge's level beyond (the feather is not meant to be met).
      const e = this.joinHit;
      if (this.joinStart.edge(this.pointAtSU(i, u, t), e)) {
        const r = e.d < 0 ? e.surface : e.r;
        h = r + (h - r) * smoothstep(0, JOIN, s);
      }
    }
    return h;
  }

  /** The surface (feather included) at a projected point, or NaN beyond the feather or an end. */
  surfaceAt(p: RibbonPoint): number {
    if (p.overrun > 0) return NaN;
    const hw = this.halfWidth;
    const at = Math.abs(p.t);
    if (at <= hw) return this.heightAt(p.i, p.u, p.s, p.t);
    if (at > hw + EDGE.featherWidth) return NaN;
    const edge = this.heightAt(p.i, p.u, p.s, Math.sign(p.t) * hw);
    return edge - EDGE.featherDrop * ((at - hw) / EDGE.featherWidth);
  }

  surface(dir: Vec3, lo = -1, hi = -1): number {
    const p = this.project(dir, lo, hi, this.halfWidth + EDGE.featherWidth + 1.5);
    return p ? this.surfaceAt(p) : NaN;
  }

  edge(dir: Vec3, out: EdgeHit): boolean {
    const reach = this.halfWidth + EDGE.shoulder + this.shapeWidth + 20;
    const p = this.project(dir, -1, -1, reach);
    if (!p) return false;
    const hw = this.halfWidth;
    const side = p.t >= 0 ? 1 : -1;
    const across = Math.abs(p.t) - hw;
    out.d = p.overrun > 0 ? Math.hypot(p.overrun, Math.max(0, across)) : across;
    out.r = this.heightAt(p.i, p.u, p.s, across > 0 || p.overrun > 0 ? side * Math.min(hw, Math.abs(p.t)) : p.t);
    if (across > 0) out.r = this.heightAt(p.i, p.u, p.s, side * hw);
    if (out.d < 0) {
      out.surface = this.heightAt(p.i, p.u, p.s, p.t);
      out.sink = -out.d < EDGE.sinkBand ? EDGE.sink : EDGE.sinkDeep;
    }
    return true;
  }

  footprint(step: number, visit: (dir: Vec3, knot: number) => void): void {
    const w = this.halfWidth + EDGE.featherWidth + 0.6;
    const k = Math.max(1, Math.ceil((2 * w) / step));
    for (let i = 0; i < this.n; i++) for (let j = 0; j <= k; j++) visit(this.pointAt(i, -w + (2 * w * j) / k), i);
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
    const sorted = [...cols].sort((a, b) => a - b);
    return sorted.filter((t, i) => i === 0 || t - sorted[i - 1] > 0.02);
  }

  mesh(): LandformMesh {
    const cols = this.columns();
    const C = cols.length;
    const rows = this.n;
    const positions = new Float32Array(rows * C * 3);
    const paint = new Uint8Array(rows * C);
    const district = new Int8Array(rows * C);
    for (let i = 0; i < rows; i++) {
      const c = this.knot(i);
      const rt = this.right(i);
      for (let j = 0; j < C; j++) {
        const t = cols[j];
        const d = moveAlong(c, rt, t / this.R);
        const p = { i, u: 0, s: this.s[i], t, overrun: 0 };
        const r = this.surfaceAt(p);
        const v = i * C + j;
        positions[v * 3] = d[0] * r;
        positions[v * 3 + 1] = d[1] * r;
        positions[v * 3 + 2] = d[2] * r;
        paint[v] = this.paintAt(i, this.s[i], t);
        district[v] = this.districts[i];
      }
    }
    const segs = this.closed ? rows : rows - 1;
    const idx = new Uint32Array(segs * (C - 1) * 6);
    let k = 0;
    for (let i = 0; i < segs; i++) {
      const a = i * C;
      const b = ((i + 1) % rows) * C;
      for (let j = 0; j < C - 1; j++) {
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
    return { positions, paint, district, parts: [{ tag, indices: idx }] };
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
