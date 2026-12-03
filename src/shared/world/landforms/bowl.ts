/**
 * Bowls: sunk into the ground like craters, a level deck round them, coping all the way round as one closed rail,
 * a flat bottom and transitions that pump and air out (src/skate/GEOMETRY.md sections 2 and 3: a 3 m radius to a
 * 75° lip, 2.2 m deep, and lips curved in plan at 8 m or more). Three shapes: round, a peanut (two lobes), a long
 * capsule. On the side facing the Loop the wall eases to a gentler lip to roll in over.
 *
 * Laid out on a tangent plane: the outline is a signed distance field (negative inside); its depth profile follows
 * the distance in from the lip. Outside the lip, the deck and feather are measured along the ray from the bowl's
 * centre, which is what the mesh's rings follow too.
 */
import { Rng, mixSeed } from '../../../core/rng';
import { moveAlong, scale, turnTangent, type Vec3 } from '../../math';
import { anyTangent } from '../../frame';
import { clamp, smoothstep, TangentPlane } from './plane';
import { addLink, planLink, type LinkPlan } from './link';
import { aboveSea, awayFromLoop, clearOfHouses, clearOfLandforms, median } from './sites';
import { EDGE, PAINT, type EdgeHit, type Landform, type LandformKind, type LandformMesh, type Paint, type PlanContext, type RailSpec } from './types';
import type { Spot } from '../spots';

/**
 * 'pool': a round bowl of POOL_LIP for the city's park. 5 m (the tightest lip GEOMETRY.md section 3 allows) left a
 * floor 2.1 m across the middle: ridden from the middle at 7 m/s the first wall threw the board out over the lip.
 */
export const POOL_LIP = 5.5;
export type BowlShape = 'round' | 'peanut' | 'capsule' | 'pool';

export const BOWL = {
  /** The transition: radius and lip angle of the walls (GEOMETRY.md section 2: R 2-4 m, lip 70-80°). */
  radius: 3,
  lip: (75 * Math.PI) / 180,
  /** The roll-in: a wider radius to the same depth (a lip near 56°). */
  rollRadius: 5,
  /** Half-angle of the roll-in, and its blend (radians). */
  rollHalf: 0.32,
  rollBlend: 0.25,
  deck: 3,
  shapeWidth: 4,
  bank: 0.36,
  /**
   * Coping: tube radius, centre under the deck, and how far over it the board rides. The tube lies back on the deck
   * by its radius, its inner face over the lip: centred on the lip it overhung the 75° wall by 4.7 cm just under
   * the deck, a ledge facing down for wheels coming up the wall.
   */
  coping: { radius: 0.05, drop: 0.01, surfaceOffset: 0.08 },
  /** Coarse ground under the bowl sinks this far under its surface, and under the deck too except this near its edge. */
  sink: 0.6,
  shallowBand: 1.4,
  /** Mesh: spacing round the outline, rings across the transition and over the floor. */
  step: 0.3,
  wallRings: 22,
  floorRings: 6,
};

/** Depth of the bowl (metres): the transition's height to its lip. */
export const BOWL_DEPTH = BOWL.radius * (1 - Math.cos(BOWL.lip));

const ANGLES = 720;
const OUTLINES = new Map<BowlShape, Float64Array>();
const LINE = { in: 0.36, out: 0.2 };

export class Bowl implements Landform {
  readonly kind = 'bowl';
  readonly centre: Vec3;
  readonly reach: number;
  readonly shapeWidth = BOWL.shapeWidth;
  readonly bank = BOWL.bank;
  readonly rails: RailSpec[] = [];
  readonly spots: Spot[] = [];
  readonly rim: Vec3[] = [];
  readonly plane: TangentPlane;
  /** The lip's distance from the centre per angle (ANGLES samples round, angle = atan2(x, z)). */
  private readonly rho: Float64Array;
  readonly maxRho: number;
  private readonly loc: [number, number] = [0, 0];

  signature(): number[] {
    const P = this.plane;
    return [...scale(P.up, this.R), ...scale(P.forward, this.R), ['round', 'peanut', 'capsule', 'pool'].indexOf(this.shape), this.level, this.maxRho];
  }

  constructor(
    readonly id: number,
    readonly name: string,
    readonly district: number,
    readonly shape: BowlShape,
    centre: Vec3,
    forward: Vec3,
    /** The deck's level (radius, metres). */
    readonly level: number,
    readonly R: number,
    /** The level deck round the lip (metres): BOWL.deck, less in the city's park where room is short. */
    readonly deck: number = BOWL.deck,
    /** The feather past the deck (0: none, the deck ends where something else takes over: the park's mound). */
    readonly feather: number = EDGE.featherWidth,
  ) {
    this.plane = new TangentPlane(centre, forward, R);
    this.centre = this.plane.up;
    // The outline depends on the shape alone: worked out once per shape.
    let rho = OUTLINES.get(shape);
    if (!rho) {
      rho = new Float64Array(ANGLES + 1);
      for (let a = 0; a <= ANGLES; a++) {
        const phi = (a / ANGLES) * Math.PI * 2;
        const sx = Math.sin(phi);
        const cz = Math.cos(phi);
        // Bisection along the ray for the lip (the field is negative inside, the ray starts at the centre).
        let lo = 0;
        let hi = 30;
        for (let k = 0; k < 32; k++) {
          const m = (lo + hi) / 2;
          if (this.sdf(sx * m, cz * m) < 0) lo = m;
          else hi = m;
        }
        rho[a] = (lo + hi) / 2;
      }
      OUTLINES.set(shape, rho);
    }
    this.rho = rho;
    this.maxRho = Math.max(...rho);
    this.reach = (this.maxRho + this.deck + EDGE.shoulder + this.shapeWidth + 25) / R;
    for (let k = 0; k < 8; k++) {
      const phi = ((k + 0.5) / 8) * Math.PI * 2;
      const r = this.lipAt(phi) + this.deck + 1.2;
      this.rim.push(this.plane.toDir(Math.sin(phi) * r, Math.cos(phi) * r));
    }
    if (id >= 0) this.buildCoping();
  }

  /** The outline's signed distance (metres, negative inside). */
  sdf(x: number, z: number): number {
    switch (this.shape) {
      case 'pool':
        return Math.hypot(x, z) - POOL_LIP;
      case 'round':
        return Math.hypot(x, z) - 8.5;
      case 'capsule': {
        const a = 5;
        const zz = clamp(z, -a, a);
        return Math.hypot(x, z - zz) - 8;
      }
      case 'peanut': {
        const d1 = Math.hypot(x, z - 5.5) - 8.5;
        const d2 = Math.hypot(x, z + 5.5) - 8;
        // Smooth union: the waist eases instead of meeting in a sharp hip.
        const k = 6;
        const h = clamp(0.5 + (0.5 * (d2 - d1)) / k, 0, 1);
        return d2 + (d1 - d2) * h - k * h * (1 - h);
      }
    }
  }

  /** The lip's distance from the centre at angle phi. */
  lipAt(phi: number): number {
    let f = (phi / (Math.PI * 2)) * ANGLES;
    f = ((f % ANGLES) + ANGLES) % ANGLES;
    const i = Math.floor(f);
    const u = f - i;
    return this.rho[i] * (1 - u) + this.rho[i + 1] * u;
  }

  /** The transition's radius at angle phi: the roll-in (toward -z, the door) is wider. */
  private transitionRadius(phi: number): number {
    const off = Math.abs(Math.atan2(Math.sin(phi - Math.PI), Math.cos(phi - Math.PI)));
    const w = 1 - smoothstep(BOWL.rollHalf, BOWL.rollHalf + BOWL.rollBlend, off);
    return BOWL.radius + (BOWL.rollRadius - BOWL.radius) * w;
  }

  /** How far the transition reaches in from the lip at angle phi. */
  private reachIn(phi: number): number {
    const rt = this.transitionRadius(phi);
    const lip = Math.acos(1 - BOWL_DEPTH / rt);
    return rt * Math.sin(lip);
  }

  /** Depth under the deck at u metres in from the lip, angle phi. */
  depth(u: number, phi: number): number {
    const rt = this.transitionRadius(phi);
    const ext = this.reachIn(phi);
    if (u >= ext) return BOWL_DEPTH;
    const x = ext - Math.max(0, u);
    return BOWL_DEPTH - (rt - Math.sqrt(Math.max(0, rt * rt - x * x)));
  }

  /** The surface at local (x, z), or NaN beyond the feather. */
  private at(x: number, z: number): number {
    const dist = Math.hypot(x, z);
    if (dist > this.maxRho + this.deck + this.feather + 0.01) return NaN;
    const phi = Math.atan2(x, z);
    const e = dist - this.lipAt(phi);
    // (A millimetre of slack: the mesh puts its last ring on the feather's outer edge exactly.)
    if (e > this.deck + this.feather + 1e-3) return NaN;
    if (e > this.deck) return this.feather > 0 ? this.level - EDGE.featherDrop * Math.min(1, (e - this.deck) / this.feather) : this.level;
    if (e >= 0) return this.level;
    return this.level - this.depth(Math.max(0, -this.sdf(x, z)), phi);
  }

  surface(dir: Vec3): number {
    const l = this.plane.toLocal(dir, this.loc);
    return l ? this.at(l[0], l[1]) : NaN;
  }

  edge(dir: Vec3, out: EdgeHit): boolean {
    const l = this.plane.toLocal(dir, this.loc);
    if (!l) return false;
    const [x, z] = l;
    const dist = Math.hypot(x, z);
    const e = dist - this.lipAt(Math.atan2(x, z));
    out.d = e - this.deck;
    out.slope = 0;
    out.dip = 0;
    if (out.d > EDGE.shoulder + this.shapeWidth + 25) return false;
    out.r = this.level;
    if (out.d < 0) {
      out.surface = e >= 0 ? this.level : this.at(x, z);
      // The coarse ground under the hole lies below the floor, and under the deck near the lip deep too: a coarse
      // triangle's straight chord across the concave wall would otherwise stand above it.
      out.sink = e >= 0 ? (e < this.deck - BOWL.shallowBand ? BOWL.sink : EDGE.sink) : out.surface - (this.level - BOWL_DEPTH - BOWL.sink);
    }
    return true;
  }

  footprint(step: number, visit: (dir: Vec3, knot: number) => void): void {
    const ext = this.maxRho + this.deck + this.feather + 0.6;
    for (let x = -ext; x <= ext + 1e-6; x += step) {
      for (let z = -ext; z <= ext + 1e-6; z += step) {
        const dist = Math.hypot(x, z);
        if (dist - this.lipAt(Math.atan2(x, z)) > this.deck + this.feather + 0.6) continue;
        visit(this.plane.toDir(x, z), -1);
      }
    }
  }

  /** The outline resampled by arc length: angles of points about BOWL.step apart. */
  private outlineAngles(step: number): number[] {
    const pts: [number, number, number][] = [];
    for (let a = 0; a < ANGLES; a++) {
      const phi = (a / ANGLES) * Math.PI * 2;
      pts.push([phi, Math.sin(phi) * this.rho[a], Math.cos(phi) * this.rho[a]]);
    }
    const cum = [0];
    for (let i = 1; i <= ANGLES; i++) {
      const a = pts[i - 1];
      const b = pts[i % ANGLES];
      cum.push(cum[i - 1] + Math.hypot(b[1] - a[1], b[2] - a[2]));
    }
    const total = cum[ANGLES];
    const count = Math.max(24, Math.round(total / step));
    const out: number[] = [];
    let seg = 0;
    for (let k = 0; k < count; k++) {
      const s = (total * k) / count;
      while (cum[seg + 1] < s) seg++;
      const u = (s - cum[seg]) / Math.max(1e-9, cum[seg + 1] - cum[seg]);
      out.push(((seg + u) / ANGLES) * Math.PI * 2);
    }
    return out;
  }

  mesh(): LandformMesh {
    // (A pool's lip turns faster: a finer step round it keeps the wall's chords on the function.)
    const angles = this.outlineAngles(this.shape === 'pool' ? BOWL.step / 2 : BOWL.step);
    const K = angles.length;
    const outer = [...new Set([0, 0.12, 0.5, 1.2, 2, this.deck - LINE.in, this.deck - LINE.out, this.deck, this.deck + this.feather].filter((v) => v <= this.deck + this.feather))].sort((a, b) => a - b);
    const inner = BOWL.wallRings + 1 + BOWL.floorRings;
    const positions: number[] = [];
    const paint: number[] = [];
    // Inner rings: lip (j = 0) inward to the floor's last ring, then a centre vertex.
    for (let k = 0; k < K; k++) {
      const phi = angles[k];
      const sx = Math.sin(phi);
      const cz = Math.cos(phi);
      const rho = this.lipAt(phi);
      const ext = this.reachIn(phi) + 0.4;
      const rt = this.transitionRadius(phi);
      const lip = Math.asin(Math.min(1, this.reachIn(phi) / rt));
      for (let j = 0; j < inner; j++) {
        let dist: number;
        // The wall's rings evenly spaced in angle round the transition (then one on the floor 0.4 m past it): spaced
        // evenly across, one step near the lip covered 0.6 m of the 75° wall and its chord stood 3.9 cm off it.
        if (j < BOWL.wallRings) dist = rho - (this.reachIn(phi) - rt * Math.sin(lip * (1 - j / (BOWL.wallRings - 1))));
        else if (j === BOWL.wallRings) dist = rho - ext;
        else dist = (rho - ext) * (1 - (j - BOWL.wallRings) / (BOWL.floorRings + 1));
        const x = sx * dist;
        const z = cz * dist;
        const r = j === 0 ? this.level : this.at(x, z);
        positions.push(...this.plane.point(x, z, r));
        const u = rho - dist;
        paint.push(u < ext - 0.4 ? PAINT.wall : this.slab(x, z));
      }
    }
    const centre = positions.length / 3;
    positions.push(...this.plane.point(0, 0, this.level - BOWL_DEPTH));
    paint.push(PAINT.concrete);
    const deckStart = positions.length / 3;
    const O = outer.length;
    for (let k = 0; k < K; k++) {
      const phi = angles[k];
      const sx = Math.sin(phi);
      const cz = Math.cos(phi);
      const rho = this.lipAt(phi);
      for (const e of outer) {
        const x = sx * (rho + e);
        const z = cz * (rho + e);
        positions.push(...this.plane.point(x, z, e > this.deck ? this.at(x, z) : this.level));
        paint.push(e > this.deck + 1e-3 ? PAINT.rim : e >= this.deck - LINE.in - 1e-3 && e <= this.deck - LINE.out + 1e-3 ? PAINT.line : PAINT.concrete);
      }
    }
    const bowlIdx: number[] = [];
    for (let k = 0; k < K; k++) {
      const a = k * inner;
      const b = ((k + 1) % K) * inner;
      for (let j = 0; j < inner - 1; j++) {
        bowlIdx.push(a + j, a + j + 1, b + j, b + j, a + j + 1, b + j + 1);
      }
      bowlIdx.push(a + inner - 1, centre, b + inner - 1);
    }
    const deckIdx: number[] = [];
    for (let k = 0; k < K; k++) {
      const a = deckStart + k * O;
      const b = deckStart + ((k + 1) % K) * O;
      for (let j = 0; j < O - 1; j++) deckIdx.push(a + j, b + j, a + j + 1, a + j + 1, b + j, b + j + 1);
    }
    const V = positions.length / 3;
    return {
      positions: Float32Array.from(positions),
      paint: Uint8Array.from(paint),
      district: new Int8Array(V).fill(this.district),
      parts: [
        { tag: { name: `bowl ${this.id}`, transition: { name: 'Bowl', launchBoostScale: 1 }, topRadius: this.level }, indices: Uint32Array.from(bowlIdx) },
        { tag: { name: `bowl deck ${this.id}`, transition: null, topRadius: null }, indices: Uint32Array.from(deckIdx) },
      ],
    };
  }

  private slab(x: number, z: number): Paint {
    return (Math.floor((x + 100) / 4) + Math.floor((z + 100) / 4)) % 2 === 0 ? PAINT.concrete : PAINT.concreteAlt;
  }

  /** The coping: one closed rail round the lip, a knot about every metre. */
  private buildCoping(): void {
    const C = BOWL.coping;
    const angles = this.outlineAngles(1);
    const points = angles.map((phi) => {
      const rho = this.lipAt(phi);
      return this.plane.point(Math.sin(phi) * (rho + C.radius), Math.cos(phi) * (rho + C.radius), this.level - C.drop);
    });
    this.rails.push({ name: `coping ${this.id}`, points, closed: true, radius: C.radius, surfaceOffset: C.surfaceOffset, district: this.district });
  }
}

const SHAPES: BowlShape[] = ['round', 'peanut', 'capsule'];
const SHAPE_NAMES: Record<BowlShape, string> = { round: 'Round Bowl', peanut: 'Peanut Bowl', capsule: 'Capsule Bowl', pool: 'Pool' };

export const bowlKind: LandformKind = {
  kind: 'bowl',
  plan(ctx: PlanContext): void {
    const w = ctx.world;
    const R = w.radius;
    const rng = new Rng(mixSeed(ctx.seed, 0xb0b1));
    const order = ctx.districts.map((d) => d.id);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    let di = 0;
    for (const shape of SHAPES) {
      let placed = false;
      for (let tries = 0; tries < order.length && !placed; tries++, di++) {
        const district = ctx.districts[order[di % order.length]];
        const vr = district.village >= 0 ? w.villages[district.village].radius : 0;
        const probe = new Bowl(-1, '', district.id, shape, district.dir, anyTangent(district.dir), 0, R);
        const size = probe.maxRho + BOWL.deck;
        const sites: { c: Vec3; f: Vec3; level: number; score: number; doorDist: number }[] = [];
        const base = turnTangent(district.dir, anyTangent(district.dir), rng.next() * Math.PI * 2);
        for (let dist = vr + 6 + size; dist <= vr + 60 + size; dist += 5) {
          for (let a = 0; a < 12; a++) {
            const out = turnTangent(district.dir, base, (a / 12) * Math.PI * 2);
            const c = moveAlong(district.dir, out, dist / R);
            const f = awayFromLoop(ctx, c) ?? out;
            const bowl = new Bowl(-1, '', district.id, shape, c, f, 0, R);
            const samples: Vec3[] = [];
            const rimPts: Vec3[] = [];
            const ext = bowl.maxRho + BOWL.deck;
            for (let x = -ext; x <= ext; x += 3) for (let z = -ext; z <= ext; z += 3) if (Math.hypot(x, z) <= ext + 1) samples.push(bowl.plane.toDir(x, z));
            for (let k = 0; k < 32; k++) {
              const phi = (k / 32) * Math.PI * 2;
              const r = bowl.lipAt(phi) + BOWL.deck;
              rimPts.push(bowl.plane.toDir(Math.sin(phi) * r, Math.cos(phi) * r));
            }
            if (!(aboveSea(ctx, [c], 0.5) && aboveSea(ctx, samples, -0.5))) continue;
            if (!clearOfHouses(ctx, samples, 3)) continue;
            if (!clearOfLandforms(ctx, rimPts, EDGE.shoulder + 2)) continue;
            const door = bowl.plane.toDir(0, -(bowl.lipAt(Math.PI) + BOWL.deck));
            const toLoop = ctx.loop ? ctx.loop.project(door, -1, -1, 80) : null;
            const linkLen = toLoop ? Math.abs(toLoop.t) - ctx.loop!.halfWidth : 40;
            if (linkLen < 4 || linkLen > 60) continue;
            const deck = rimPts.map((p) => w.naturalRadius(p));
            const level0 = median(deck.slice());
            const relief = deck.reduce((s, h) => s + Math.abs(h - level0), 0) / deck.length;
            const score = relief * 3 + Math.abs(linkLen - 10) * 0.08 + dist * 0.01;
            const loopLevel = ctx.loop && toLoop ? ctx.loop.heightAt(toLoop.i, toLoop.u, toLoop.s, Math.sign(toLoop.t) * ctx.loop.halfWidth) : level0;
            const level = Math.max(w.waterRadius + BOWL_DEPTH + 0.4, clamp(level0, loopLevel - 0.08 * linkLen, loopLevel + 0.08 * linkLen));
            sites.push({ c, f, level, score, doorDist: bowl.lipAt(Math.PI) + BOWL.deck - 0.5 });
          }
        }
        // The best site a link can reach.
        sites.sort((a, b) => a.score - b.score);
        const name = `${SHAPE_NAMES[shape]}, ${district.name}`;
        let best: (typeof sites)[number] | null = null;
        let link: LinkPlan | null = null;
        for (const site of sites.slice(0, 12)) {
          const plane = new TangentPlane(site.c, site.f, R);
          link = planLink(ctx, { name, district: district.id, door: plane.toDir(0, -site.doorDist), out: scale(plane.forward, -1), level: site.level, halfWidth: 2 });
          if (link) {
            best = site;
            break;
          }
        }
        if (!best || !link) continue;
        const bowl = new Bowl(ctx.nextId(), name, district.id, shape, best.c, best.f, best.level, R);
        ctx.landforms.push(bowl);
        addLink(ctx, link);
        placed = true;
      }
      if (!placed) ctx.notes.push(`bowl: no site for the ${shape} bowl`);
    }
  },
};
