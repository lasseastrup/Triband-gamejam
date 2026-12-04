/**
 * The skaters' park: the park cell's middle raised into a concrete mound with bowls dug into its top. The city's level
 * is a metre over the sea and a bowl is 2.2 m deep, so a bowl dug into the street would hold the sea; on the mound's
 * deck (PARK.rise over the street) every point of a bowl stays PARK.overSea or more over the sea.
 *
 * The mound's top is a stadium (a capsule) round the bowls' decks along the park's long axis; its banks run down all
 * round at PARK.slope at most, eased at the top and the foot, to the street's level; all of it poured concrete, so a
 * line runs up a bank from any mouth, over the deck and through the bowls (each rolls in from the side the line comes
 * from: two bowls share their deck between them), down the far bank and out. The bowls are `Bowl` landforms with the
 * deck at the mound's top; the mound answers nothing inside a bowl's lip. The city's ground is cut away under the
 * mound's upper part (`ParkMound.holeDistance`, through `CityMap.setHoles`), so nothing of the street caps a bowl.
 *
 * Kept off the street: the mound's foot is grass meeting the pavement and stands at least PARK.kerb metres from every
 * kerb, and half a metre inside the park's outline at least (`planPark`). If the park is too small for two bowls it
 * gets one; too small for one, none (the mound is made smaller, never steeper).
 */
import { BOWL, BOWL_DEPTH, Bowl, POOL_LIP } from './bowl';
import { Ground } from './squares';
import type { OpenGround } from './openGround';
import type { CityPlan } from '../city/sphere';
import { clamp, TangentPlane } from './plane';
import { EDGE, PAINT, type EdgeHit, type Landform, type LandformMesh, type RailSpec } from './types';
import type { Spot } from '../spots';
import type { Vec3 } from '../../math';

export const PARK = {
  /** The deck over the street (metres): a bowl's floor then lies `rise - BOWL_DEPTH + aboveSea` over the sea. */
  rise: 1.8,
  /** The steepest a bank gets (rise over run), and the ease at its top and foot (metres). */
  slope: 0.36,
  ease: 1,
  /** Metres the mound's foot keeps off a kerb (the foot is sampled with a quarter metre more). */
  kerb: 1.5,
  /** The least height of any bowl point over the sea (metres). */
  overSea: 0.5,
  /** A bowl's lip radius in the park ('pool' shape) and its deck (narrower than BOWL.deck: room is short). */
  lip: POOL_LIP,
  deck: 1.5,
  /** Mesh step (metres). */
  step: 0.35,
  /** The city's ground is cut where the mound stands this high or more (its feather drops under the bank there). */
  holeAt: 0.6,
  /** The mesh sinks this far under the bowls' decks where it runs under them (they draw over it). */
  under: 0.015,
};

/** The bank's run from the top's edge to the foot. */
export const BANK_RUN = PARK.rise / PARK.slope + PARK.ease;

/** Height over the street `d` metres out from the top's edge (0 at and over the foot), eased at both ends. */
export function bankHeight(d: number): number {
  if (d <= 0) return PARK.rise;
  if (d >= BANK_RUN) return 0;
  const s = PARK.slope;
  const e = PARK.ease;
  // Slope 0 → s over the first `e` metres, s on, s → 0 over the last `e`: the drop over the run is s·(run − e) = rise.
  const drop = (x: number): number => (x < e ? (s * x * x) / (2 * e) : x <= BANK_RUN - e ? s * (x - e / 2) : PARK.rise - (s * (BANK_RUN - x) ** 2) / (2 * e));
  return PARK.rise - drop(d);
}

export class ParkMound implements Landform {
  readonly kind = 'park';
  readonly name: string;
  readonly centre: Vec3;
  readonly reach: number;
  readonly shapeWidth = 2;
  readonly bank = PARK.slope;
  readonly rails: RailSpec[] = [];
  readonly spots: Spot[] = [];
  readonly rim: Vec3[] = [];
  readonly plane: TangentPlane;
  /** The deck's radius (metres from the planet's centre). */
  readonly top: number;
  private readonly loc: [number, number] = [0, 0];

  constructor(
    readonly id: number,
    readonly district: number,
    centre: Vec3,
    axis: Vec3,
    /** Half the top's straight run (metres) and its radius round it. */
    readonly half: number,
    readonly radius: number,
    /** The street's radius at its foot. */
    readonly foot: number,
    readonly R: number,
    readonly bowls: readonly Bowl[],
    districtName: string,
  ) {
    this.name = `the Park, ${districtName}`;
    this.plane = new TangentPlane(centre, axis, R);
    this.centre = this.plane.up;
    this.top = foot + PARK.rise;
    this.reach = (half + radius + BANK_RUN + EDGE.shoulder + this.shapeWidth + 25) / R;
    for (let k = 0; k < 8; k++) {
      const phi = ((k + 0.5) / 8) * Math.PI * 2;
      this.rim.push(this.plane.toDir(Math.sin(phi) * (radius + BANK_RUN + 1), Math.cos(phi) * (half + radius + BANK_RUN + 1)));
    }
  }

  /** Signed metres out from the top's edge at local (x, z). */
  private out(x: number, z: number): number {
    return Math.hypot(x, z - clamp(z, -this.half, this.half)) - this.radius;
  }

/**
   * Metres out from the nearest bowl's lip (negative inside it; Infinity with no bowl near): inside a lip the bowl
   * answers, and on a bowl's deck the mound lies PARK.under beneath it, so the deck is what is drawn and ridden.
   */
  private fromLip(dir: Vec3): number {
    let best = Infinity;
    for (const b of this.bowls) {
      const l = b.plane.toLocal(dir, this.loc);
      if (l) best = Math.min(best, Math.hypot(l[0], l[1]) - b.lipAt(Math.atan2(l[0], l[1])));
    }
    return best;
  }

  /** The mound's own radius `d` metres out from the top's edge and `e` from the nearest lip (NaN in a bowl or past its end). */
  private height(d: number, e: number): number {
    if (d > FOOT_END + 1e-3) return NaN;
    if (d > BANK_RUN) return this.foot - 0.01;
    if (e < 0) return NaN;
    if (e <= PARK.deck) return this.top - PARK.under;
    return this.foot + bankHeight(d);
  }

  surface(dir: Vec3): number {
    const l = this.plane.toLocal(dir, this.loc);
    if (!l) return NaN;
    const d = this.out(l[0], l[1]);
    // (Past the foot a centimetre under the street, for the mesh's last ring: the street draws over it.)
    return this.height(d, d > 0 ? Infinity : this.fromLip(dir));
  }

  /**
   * Where the city's ground is cut away (metres out of the cut, negative inside): where the mound stands PARK.holeAt
   * or more over the street. Allocation-free.
   */
  holeDistance(dir: Vec3): number {
    const l = this.plane.toLocal(dir, this.loc);
    if (!l) return 1000;
    return this.out(l[0], l[1]) - HOLE_EDGE;
  }

  edge(dir: Vec3, out: EdgeHit): boolean {
    const l = this.plane.toLocal(dir, this.loc);
    if (!l) return false;
    const d = this.out(l[0], l[1]) - BANK_RUN;
    out.d = d;
    out.r = this.foot;
    out.slope = 0;
    out.dip = 0;
    if (d > EDGE.shoulder + this.shapeWidth + 25) return false;
    if (d < 0) {
      // The coarse ground under the whole mound lies under the bowls' floors (and their sink): it never shows.
      out.surface = this.foot;
      out.sink = this.foot - (this.top - BOWL_DEPTH - BOWL.sink);
    }
    return true;
  }

  footprint(step: number, visit: (dir: Vec3, knot: number) => void): void {
    const ex = this.radius + BANK_RUN + 0.6;
    const ez = this.half + ex;
    for (let x = -ex; x <= ex + 1e-6; x += step) {
      for (let z = -ez; z <= ez + 1e-6; z += step) {
        if (this.out(x, z) > BANK_RUN + 0.6) continue;
        visit(this.plane.toDir(x, z), -1);
      }
    }
  }

  signature(): number[] {
    const P = this.plane;
    return [...P.up.map((v) => v * this.R), ...P.forward, this.half, this.radius, this.foot, this.bowls.length];
  }

  mesh(): LandformMesh {
    const ex = this.radius + FOOT_END;
    const ez = this.half + ex;
    const nx = Math.ceil((2 * ex) / PARK.step);
    const nz = Math.ceil((2 * ez) / PARK.step);
    const X = nx + 1;
    const Z = nz + 1;
    const positions = new Float32Array(X * Z * 3);
    const paint = new Uint8Array(X * Z);
    const district = new Int8Array(X * Z).fill(this.district);
    const keep = new Uint8Array(X * Z);
    const d: Vec3 = [0, 0, 0];
    for (let j = 0; j < Z; j++) {
      for (let i = 0; i < X; i++) {
        const x = -ex + (2 * ex * i) / nx;
        const z = -ez + (2 * ez * j) / nz;
        const v = j * X + i;
        const o = this.out(x, z);
        this.plane.toDir(x, z, d);
        const e = o > 0 ? Infinity : this.fromLip(d);
        // Not within 5 cm of a lip (a triangle's chord across a 5 m lip strays 6 mm), nor past the foot's last ring.
        keep[v] = e < 0.05 || o > FOOT_END ? 0 : o > BANK_RUN ? 2 : 1;
        let r = this.height(o, e);
        if (Number.isNaN(r)) r = this.top;
        positions[v * 3] = d[0] * r;
        positions[v * 3 + 1] = d[1] * r;
        positions[v * 3 + 2] = d[2] * r;
        const band = Math.floor(o / 1.5);
        paint[v] = o > -0.3 && o < 0.05 ? PAINT.coping : o > 0 ? PAINT.wall : band % 2 === 0 ? PAINT.concrete : PAINT.concreteAlt;
      }
    }
    const idx: number[] = [];
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = j * X + i;
        const b = a + 1;
        const c = a + X;
        const e = c + 1;
        for (const [p, q, s] of [
          [a, c, b],
          [b, c, e],
        ]) {
          // Not in a bowl's hole, and not wholly past the foot.
          if (!keep[p] || !keep[q] || !keep[s]) continue;
          if (keep[p] === 2 && keep[q] === 2 && keep[s] === 2) continue;
          idx.push(p, q, s);
        }
      }
    }
    return { positions, paint, district, parts: [{ tag: { name: `park ${this.id}`, transition: null, topRadius: null }, indices: Uint32Array.from(idx) }] };
  }
}

/** The mesh's last ring past the foot (a centimetre under the street). */
const FOOT_END = BANK_RUN + PARK.step * 1.5;

/** Out from the top's edge to where the bank stands PARK.holeAt over the street. */
const HOLE_EDGE = (() => {
  let lo = 0;
  let hi = BANK_RUN;
  for (let k = 0; k < 60; k++) {
    const m = (lo + hi) / 2;
    if (bankHeight(m) > PARK.holeAt) lo = m;
    else hi = m;
  }
  return Math.round(((lo + hi) / 2) * 1000) / 1000;
})();

/**
 * The park on the plan's park cell, if it fits: a mound with two bowls end to end, else one. The park is a corner of
 * an irregular neighbourhood, so the mound is tried all over it: at every whole metre along and across its long axis,
 * nearest the middle of its free ground first, turned off the long axis by up to a right angle in 15° steps; the
 * first that fits wins (a fixed order; each is kept off every edge with a quarter metre to spare).
 */
export function planPark(plan: CityPlan, o: OpenGround, firstId: number, R: number, foot: number): { mound: ParkMound; bowls: Bowl[] } | null {
  // The mound's foot is grass meeting the pavement: it keeps PARK.kerb off the kerb (and half a metre off the block's
  // edge at least), not the squares' margins, which leave room for a pavement's furniture and a piece's run.
  const g = new Ground(plan, o, new Map(), (road, pavement) => (road ? Math.max(PARK.kerb - pavement, 0.5) : 0.5));
  const deck = PARK.lip + PARK.deck;
  const rad = deck + BANK_RUN;
  // Every whole metre of the cell, nearest the middle first (a fixed order), where the mound could stand: its
  // middle needs its radius of room and a quarter metre (a circle of that round it is inside the mound's foot).
  const ra = Math.ceil(o.length / 2);
  const rc = Math.ceil(o.width / 2);
  const tries: [number, number][] = [];
  for (let a = -ra; a <= ra; a++) {
    for (let c = -rc; c <= rc; c++) {
      if (g.room(g.cx + (g.ax * a - g.az * c) / g.k, g.cz + (g.az * a + g.ax * c) / g.k) >= rad + 0.25) tries.push([a, c]);
    }
  }
  tries.sort((p, q) => p[0] * p[0] + p[1] * p[1] - (q[0] * q[0] + q[1] * q[1]) || p[0] - q[0] || p[1] - q[1]);
  // The foot all round a mound at chart (sx, sz) along chart unit (ax, az): a quarter metre of room at every sample
  // half a metre apart, round the capsule's outline (two half circles and two sides).
  const fits = (sx: number, sz: number, ax: number, az: number, half: number): boolean => {
    const len = 2 * Math.PI * rad + 4 * half;
    const per = Math.ceil(2 * len);
    for (let q = 0; q < per; q++) {
      let t = (q / per) * len;
      let lx: number;
      let lz: number;
      if (t < Math.PI * rad) {
        const a = t / rad;
        lx = Math.cos(a) * rad;
        lz = half + Math.sin(a) * rad;
      } else if ((t -= Math.PI * rad) < 2 * half) {
        lx = -rad;
        lz = half - t;
      } else if ((t -= 2 * half) < Math.PI * rad) {
        const a = Math.PI + t / rad;
        lx = Math.cos(a) * rad;
        lz = -half + Math.sin(a) * rad;
      } else {
        t -= Math.PI * rad;
        lx = rad;
        lz = -half + t;
      }
      // Local x across (the axis turned a quarter), z along the axis.
      if (g.room(sx + (-az * lx + ax * lz) / g.k, sz + (ax * lx + az * lz) / g.k) < 0.25) return false;
    }
    return true;
  };
  for (const n of [2, 1]) {
    const half = n === 2 ? (2 * PARK.lip + PARK.deck) / 2 : 0;
    for (const [shift, side] of tries) {
      const sx = g.cx + (g.ax * shift - g.az * side) / g.k;
      const sz = g.cz + (g.az * shift + g.ax * side) / g.k;
      for (const turn of n === 2 ? PARK_TURNS : [0]) {
        const ax = g.ax * Math.cos(turn) - g.az * Math.sin(turn);
        const az = g.az * Math.cos(turn) + g.ax * Math.sin(turn);
        // Both bowls' middles need the mound's room too (a quick no before the outline).
        if (n === 2 && (g.room(sx + (ax * half) / g.k, sz + (az * half) / g.k) < rad + 0.25 || g.room(sx - (ax * half) / g.k, sz - (az * half) / g.k) < rad + 0.25)) continue;
        if (!fits(sx, sz, ax, az, half)) continue;
        const centre = g.ch.toDir(sx, sz);
        const ahead = g.ch.toDir(sx + ax * 0.01, sz + az * 0.01);
        const axis: Vec3 = [ahead[0] - centre[0], ahead[1] - centre[1], ahead[2] - centre[2]];
        const plane = new TangentPlane(centre, axis, R);
        const top = foot + PARK.rise;
        const district = plan.districts[o.district];
        // (Landforms paint by colour slot: the park's district's.)
        const slot = district?.colour ?? -1;
        const bowls: Bowl[] = [];
        const zs = n === 2 ? [-half, half] : [0];
        zs.forEach((z, i) => {
          bowls.push(new Bowl(firstId + 1 + i, `Bowl ${i + 1}, the Park, ${district?.name ?? ''}`, slot, 'pool', plane.toDir(0, z), plane.forward, top, R, PARK.deck, 0));
        });
        const mound = new ParkMound(firstId, slot, centre, plane.forward, half, deck, foot, R, bowls, district?.name ?? '');
        return { mound, bowls };
      }
    }
  }
  return null;
}

/** How far a two-bowl mound is turned off the park's long axis (radians), in the order tried: square on first. */
const PARK_TURNS: readonly number[] = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6].map((k) => (k * 15 * Math.PI) / 180);
