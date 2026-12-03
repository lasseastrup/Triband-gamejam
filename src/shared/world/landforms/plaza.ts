/**
 * Plazas: a level concrete square by every district (20 to 35 m across), its door toward the Loop, with skatepark
 * pieces set out in lines that work: a run-in from the door, a street piece or two, and a quarter pipe at the far
 * end to turn round at.
 *
 * Level means one radius; the pieces are flat, so under each piece the plaza rises to the piece's own plane (a few
 * centimetres at its ends on these small planets) and blends back over a metre and a half.
 */
import { Rng, mixSeed } from '../../../core/rng';
import { dot, moveAlong, normalize, scale, sub, turnTangent, type Vec3 } from '../../math';
import { anyTangent } from '../../frame';
import { SPOT_SHAPES, type Spot, type SpotKind } from '../spots';
import { clamp, smoothstep, TangentPlane } from './plane';
import { addLink, noWhy, planLink, type LinkPlan } from './link';
import { aboveSea, awayFromLoop, clearOfHouses, clearOfLandforms, median } from './sites';
import { EDGE, PAINT, type EdgeHit, type Landform, type LandformKind, type LandformMesh, type Paint, type PlanContext, type District } from './types';

export const PLAZA = {
  /** Across (x) and along (z, from the door) in metres. */
  width: [22, 28] as const,
  length: [26, 34] as const,
  shapeWidth: 5,
  bank: 0.36,
  /** Grid step of the mesh (metres). */
  step: 0.75,
  /** Pieces keep this far from the plaza's edge and from each other (metres). */
  margin: 1.2,
  /** How far the ground under a piece blends back to the plaza's level (metres). */
  blend: 1.5,
  /** A link to the Loop: shortest and longest wanted (metres from door to the Loop's edge). */
  link: [4, 70] as const,
};

const LINES = { in: 0.36, out: 0.2, slab: 4 };

interface Piece {
  spot: Spot;
  /** The piece's rectangle in plaza coordinates (centre, half extents along x and z). */
  x: number;
  z: number;
  hx: number;
  hz: number;
}

export class Plaza implements Landform {
  readonly kind = 'plaza';
  readonly centre: Vec3;
  readonly reach: number;
  readonly shapeWidth = PLAZA.shapeWidth;
  readonly bank = PLAZA.bank;
  readonly rails = [];
  readonly spots: Spot[] = [];
  readonly rim: Vec3[] = [];
  readonly plane: TangentPlane;
  private readonly pieces: Piece[] = [];
  private readonly loc: [number, number] = [0, 0];
  /** Scratch for the edge point under a feather (surface and edge run for every ground query near it). */
  private readonly ed: Vec3 = [0, 0, 0];

  signature(): number[] {
    const P = this.plane;
    return [...scale(P.up, P.R), ...scale(P.forward, P.R), this.hw, this.hl, this.level, this.spots.length];
  }

  constructor(
    readonly id: number,
    readonly name: string,
    readonly district: number,
    centre: Vec3,
    forward: Vec3,
    /** Half extents across and along (metres). */
    readonly hw: number,
    readonly hl: number,
    /** Its level (radius, metres). */
    readonly level: number,
    R: number,
  ) {
    this.plane = new TangentPlane(centre, forward, R);
    this.centre = this.plane.up;
    this.reach = (Math.hypot(hw, hl) + EDGE.shoulder + this.shapeWidth + 25) / R;
    for (const [x, z] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
      [-1, 0],
      [1, 0],
    ])
      this.rim.push(this.plane.toDir(x * (hw + 1.5), z * (hl + 1.5)));
  }

  /** Adds a piece at plaza (x, z), ridden along +z (`along` = 1) or -z (-1); false when it does not fit. */
  addPiece(kind: SpotKind, x: number, z: number, along: 1 | -1, village: number, line: number): boolean {
    const s = SPOT_SHAPES[kind];
    const hx = s.halfWidth;
    const hz = s.halfLength;
    const m = PLAZA.margin;
    if (Math.abs(x) + hx > this.hw - m || Math.abs(z) + hz > this.hl - m) return false;
    for (const p of this.pieces) {
      if (Math.abs(p.x - x) < p.hx + hx + m && Math.abs(p.z - z) < p.hz + hz + m) return false;
    }
    const dir = this.plane.toDir(x, z);
    const fwd = scale(this.plane.forward, along);
    const heading = normalize(sub(fwd, scale(dir, dot(fwd, dir))));
    const spot: Spot = { id: -1, kind, dir, origin: scale(dir, this.level), up: dir, heading, village, line, pad: false, landform: this.id };
    this.pieces.push({ spot, x, z, hx, hz });
    this.spots.push(spot);
    return true;
  }

  /** The top (no feather) at local (x, z) and direction `dir`: the level, raised to the pieces' planes under them. */
  private top(dir: Vec3, x: number, z: number): number {
    let lift = 0;
    for (const p of this.pieces) {
      const ox = Math.max(0, Math.abs(x - p.x) - p.hx - 0.5);
      const oz = Math.max(0, Math.abs(z - p.z) - p.hz - 0.5);
      const out = Math.hypot(ox, oz);
      if (out >= PLAZA.blend) continue;
      const w = 1 - smoothstep(0, PLAZA.blend, out);
      const c = dot(dir, p.spot.dir);
      lift = Math.max(lift, w * (this.level / c - this.level));
    }
    return this.level + lift;
  }

  surface(dir: Vec3): number {
    const l = this.plane.toLocal(dir, this.loc);
    if (!l) return NaN;
    const x = l[0];
    const z = l[1];
    const ax = Math.abs(x) - this.hw;
    const az = Math.abs(z) - this.hl;
    const out = Math.max(ax, az);
    // (A millimetre of slack: the mesh puts its last row on the feather's outer edge exactly.)
    if (out > EDGE.featherWidth + 1e-3) return NaN;
    if (out <= 0) return this.top(dir, x, z);
    const ex = clamp(x, -this.hw, this.hw);
    const ez = clamp(z, -this.hl, this.hl);
    return this.top(this.plane.toDir(ex, ez, this.ed), ex, ez) - EDGE.featherDrop * Math.min(1, out / EDGE.featherWidth);
  }

  edge(dir: Vec3, out: EdgeHit): boolean {
    const l = this.plane.toLocal(dir, this.loc);
    if (!l) return false;
    const x = l[0];
    const z = l[1];
    const ax = Math.abs(x) - this.hw;
    const az = Math.abs(z) - this.hl;
    out.d = ax > 0 || az > 0 ? Math.hypot(Math.max(0, ax), Math.max(0, az)) : Math.max(ax, az);
    out.slope = 0;
    out.dip = 0;
    if (out.d > EDGE.shoulder + this.shapeWidth + 25) return false;
    const ex = clamp(x, -this.hw, this.hw);
    const ez = clamp(z, -this.hl, this.hl);
    out.r = this.top(this.plane.toDir(ex, ez, this.ed), ex, ez);
    if (out.d < 0) {
      out.surface = this.top(dir, x, z);
      out.sink = -out.d < EDGE.sinkBand ? EDGE.sink : EDGE.sinkDeep;
    }
    return true;
  }

  footprint(step: number, visit: (dir: Vec3, knot: number) => void): void {
    const ex = this.hw + EDGE.featherWidth + 0.6;
    const ez = this.hl + EDGE.featherWidth + 0.6;
    for (let x = -ex; x <= ex + 1e-6; x += step) for (let z = -ez; z <= ez + 1e-6; z += step) visit(this.plane.toDir(x, z), -1);
    for (let x = -ex; x <= ex + 1e-6; x += step) {
      visit(this.plane.toDir(x, ez), -1);
      visit(this.plane.toDir(x, -ez), -1);
    }
    for (let z = -ez; z <= ez + 1e-6; z += step) {
      visit(this.plane.toDir(ex, z), -1);
      visit(this.plane.toDir(-ex, z), -1);
    }
  }

  mesh(): LandformMesh {
    // Where the ground under a piece blends back to the plaza's level (a tangent plane up to 0.4 m over it, eased over
    // PLAZA.blend), lines every 12.5 cm: the 0.75 m grid cut that bend 10 cm under the function, a 25 cm one 3 cm.
    const bands = (c: number, h: number) => {
      const out: number[] = [];
      for (const sg of [-1, 1]) for (let k = 0; k <= PLAZA.blend / 0.125; k++) out.push(c + sg * (h + 0.5 + k * 0.125));
      return out;
    };
    const xs = gridLine(this.hw, this.pieces.flatMap((p) => bands(p.x, p.hx)));
    const zs = gridLine(this.hl, this.pieces.flatMap((p) => bands(p.z, p.hz)));
    const X = xs.length;
    const Z = zs.length;
    const positions = new Float32Array(X * Z * 3);
    const paint = new Uint8Array(X * Z);
    const district = new Int8Array(X * Z).fill(this.district);
    for (let j = 0; j < Z; j++) {
      for (let i = 0; i < X; i++) {
        const d = this.plane.toDir(xs[i], zs[j]);
        const r = this.surface(d);
        const v = j * X + i;
        positions.set([d[0] * r, d[1] * r, d[2] * r], v * 3);
        paint[v] = this.paintAt(xs[i], zs[j]);
      }
    }
    return { positions, paint, district, parts: [{ tag: { name: `plaza ${this.id}`, transition: null, topRadius: null }, indices: gridIndices(X, Z, (i, j) => (i === 0 && j === 0) || (i === X - 2 && j === Z - 2)) }] };
  }

  private paintAt(x: number, z: number): Paint {
    const inX = this.hw - Math.abs(x);
    const inZ = this.hl - Math.abs(z);
    const inside = Math.min(inX, inZ);
    if (inside < -1e-3) return PAINT.rim;
    if (inside >= LINES.out - 1e-3 && inside <= LINES.in + 1e-3) return PAINT.line;
    return (Math.floor((x + 100) / LINES.slab) + Math.floor((z + 100) / LINES.slab)) % 2 === 0 ? PAINT.concrete : PAINT.concreteAlt;
  }
}

/** Grid coordinates from -h - feather to h + feather: the edge, the painted line and the feather get their own. */
function gridLine(h: number, extra: readonly number[] = []): number[] {
  const set = new Set<number>();
  const add = (v: number) => set.add(Math.round(v * 1000) / 1000);
  for (const v of extra) if (Math.abs(v) < h) add(v);
  for (const sg of [-1, 1]) for (const v of [h + EDGE.featherWidth, h, h - LINES.out, h - LINES.in]) add(sg * v);
  for (let v = -h + PLAZA.step; v < h - LINES.in - 0.2; v += PLAZA.step) add(v);
  const out = [...set].sort((a, b) => a - b);
  return out.filter((v, i) => i === 0 || v - out[i - 1] > 0.02);
}

/**
 * Triangles of an X by Z grid (row-major, rows along z), facing up. Cells `flip` says split along the other diagonal:
 * a plaza's feather corners, whose square feather (the edge's height less the drop times the larger of the two
 * distances out) is two planes meeting on the diagonal out from the concrete's corner, held exactly only when the
 * triangles split there (the other diagonal folded it 7.8 cm under the function). Its default diagonal already runs
 * that way in two corners and not in the other two.
 */
export function gridIndices(X: number, Z: number, flip: (i: number, j: number) => boolean = () => false): Uint32Array {
  const idx = new Uint32Array((X - 1) * (Z - 1) * 6);
  let k = 0;
  for (let j = 0; j < Z - 1; j++) {
    for (let i = 0; i < X - 1; i++) {
      const a = j * X + i;
      const b = a + X;
      if (flip(i, j)) {
        idx[k++] = a;
        idx[k++] = b + 1;
        idx[k++] = a + 1;
        idx[k++] = a;
        idx[k++] = b;
        idx[k++] = b + 1;
        continue;
      }
      idx[k++] = a;
      idx[k++] = b;
      idx[k++] = a + 1;
      idx[k++] = a + 1;
      idx[k++] = b;
      idx[k++] = b + 1;
    }
  }
  return idx;
}

/** The pieces' lines: far end quarters to turn round at, street pieces in the lanes, a clear run-in from the door. */
const SLOTS: { x: number; z: number; kinds: SpotKind[] }[] = [
  { x: -0.5, z: 1, kinds: ['bigQuarter', 'quarter'] },
  { x: 0.5, z: 1, kinds: ['quarter', 'spine', 'miniramp'] },
  { x: -0.5, z: 0, kinds: ['funbox', 'pyramid', 'kicker'] },
  { x: 0.5, z: -0.1, kinds: ['ledge', 'rail', 'rainbow', 'curvedLedge'] },
  { x: -0.5, z: -0.6, kinds: ['manual', 'kicker', 'rail'] },
  { x: 0.5, z: -0.65, kinds: ['rail', 'manual', 'ledge'] },
];

export const plazaKind: LandformKind = {
  kind: 'plaza',
  plan(ctx: PlanContext): void {
    const w = ctx.world;
    const R = w.radius;
    const rng = new Rng(mixSeed(ctx.seed, 0x91a2));
    for (const district of ctx.districts) {
      const size = rng.next();
      const turn = rng.next();
      // A full-size plaza on ground needing little fill first; then a smaller one on more fill (low, small islands).
      let found: { hw: number; hl: number; best: { c: Vec3; f: Vec3; level: number }; link: LinkPlan } | null = null;
      for (const pass of PASSES) {
        found = findSite(ctx, district, PLAZA.width[0] + (PLAZA.width[1] - PLAZA.width[0]) * size, PLAZA.length[0] + (PLAZA.length[1] - PLAZA.length[0]) * size, pass, turn);
        if (found) break;
      }
      if (!found) continue;
      const { hw, hl, best, link } = found;
      const plaza = new Plaza(ctx.nextId(), `${district.name} Plaza`, district.id, best.c, best.f, hw, hl, best.level, R);
      for (const slot of SLOTS) {
        const kinds = slot.kinds;
        const start = Math.floor(rng.next() * kinds.length);
        for (let k = 0; k < kinds.length; k++) {
          const kind = kinds[(start + k) % kinds.length];
          const sh = SPOT_SHAPES[kind];
          const x = slot.x * (hw - PLAZA.margin - sh.halfWidth);
          const z = slot.z === 1 ? hl - PLAZA.margin - sh.halfLength : slot.z * hl;
          if (plaza.addPiece(kind, x, z, 1, district.village, -1)) break;
        }
      }
      ctx.landforms.push(plaza);
      addLink(ctx, link);
    }
  },
};

/** Plaza site searches: full size on little fill, then smaller on more. */
const PASSES = [
  { scale: 1, fill: 1.5 },
  { scale: 0.75, fill: 3 },
] as const;

/** The best site for a district's plaza that a link from the Loop can reach, or null. */
function findSite(ctx: PlanContext, district: District, width: number, length: number, pass: (typeof PASSES)[number], turn: number) {
  const w = ctx.world;
  const R = w.radius;
  const hw = (width * pass.scale) / 2;
  const hl = (length * pass.scale) / 2;
  const vr = district.village >= 0 ? w.villages[district.village].radius : 0;
  const sites: { c: Vec3; f: Vec3; level: number; score: number }[] = [];
  const why = { wet: 0, houses: 0, poured: 0, link: 0 };
  const base = turnTangent(district.dir, anyTangent(district.dir), turn * Math.PI * 2);
  for (let dist = vr + 4 + hl; dist <= vr + 45 + hl; dist += 4) {
    for (let a = 0; a < 16; a++) {
      const out = turnTangent(district.dir, base, (a / 16) * Math.PI * 2);
      const c = moveAlong(district.dir, out, dist / R);
      const f = awayFromLoop(ctx, c) ?? out;
      const plane = new TangentPlane(c, f, R);
      // The cheap tests first (the centre, the link's length), then the footprint's samples.
      if (!aboveSea(ctx, [c], 0.3) && ++why.wet) continue;
      const door = plane.toDir(0, -hl);
      const toLoop = ctx.loop ? ctx.loop.project(door, -1, -1, 80) : null;
      const linkLen = toLoop ? Math.abs(toLoop.t) - ctx.loop!.halfWidth : 40;
      if ((linkLen < PLAZA.link[0] || linkLen > PLAZA.link[1]) && ++why.link) continue;
      const samples: Vec3[] = [];
      const rimPts: Vec3[] = [];
      for (let x = -hw - 1; x <= hw + 1; x += 3) for (let z = -hl - 1; z <= hl + 1; z += 3) samples.push(plane.toDir(x, z));
      for (let x = -hw; x <= hw; x += 2) rimPts.push(plane.toDir(x, -hl), plane.toDir(x, hl));
      for (let z = -hl; z <= hl; z += 2) rimPts.push(plane.toDir(-hw, z), plane.toDir(hw, z));
      // Low coast may be filled (up to a metre and a half); an island the Loop reaches will do (its link joins it).
      if (!aboveSea(ctx, samples, -pass.fill) && ++why.wet) continue;
      if (!clearOfHouses(ctx, samples, 3) && ++why.houses) continue;
      if (!clearOfLandforms(ctx, rimPts, EDGE.shoulder + 2) && ++why.poured) continue;
      const heights = samples.map((p) => w.naturalRadius(p));
      const level0 = median(heights.slice());
      const relief = heights.reduce((s2, h) => s2 + Math.abs(h - level0), 0) / heights.length;
      const score = relief * 4 + Math.abs(linkLen - 10) * 0.1 + dist * 0.02;
      // Its level: the ground's, kept within a gentle ramp of the Loop and above the sea.
      const loopLevel = ctx.loop && toLoop ? ctx.loop.heightAt(toLoop.i, toLoop.u, toLoop.s, Math.sign(toLoop.t) * ctx.loop.halfWidth) : level0;
      const level = Math.max(w.waterRadius + 0.6, clamp(level0, loopLevel - 0.08 * linkLen, loopLevel + 0.08 * linkLen));
      sites.push({ c, f, level, score });
    }
  }
  // The best site a link can reach.
  sites.sort((a, b) => a.score - b.score);
  const linkWhy = noWhy();
  let best: (typeof sites)[number] | null = null;
  let link: LinkPlan | null = null;
  for (const site of sites.slice(0, 15)) {
    const plane = new TangentPlane(site.c, site.f, R);
    const door = plane.toDir(0, -hl + 0.5);
    link = planLink(ctx, { name: `${district.name} Plaza`, district: district.id, door, out: scale(plane.forward, -1), level: site.level, halfWidth: hw - 2 }, linkWhy);
    if (link) {
      best = site;
      break;
    }
  }
  if (!best || !link) {
    if (pass === PASSES[PASSES.length - 1]) ctx.notes.push(`plaza: no site for ${district.name} (${sites.length} sites; ${JSON.stringify(why)}, links ${JSON.stringify(linkWhy)})`);
    return null;
  }
  return { hw, hl, best, link };
}
