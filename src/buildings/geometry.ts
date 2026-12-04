/**
 * A building's shell, from its design: walls, the ground floor's openings, parapets and roof decks, pitched roofs,
 * and the details, written through a Mesher (bent onto the planet by the lot's axes) with a collider beside it.
 *
 * Walls are single faces (a shell has no inside to see). Each side of each tier is one wall whose top follows a
 * profile: the tiers standing flush on that side, the roof's slope over a gable, the parapet over a flat roof. On a
 * `joined` side the neighbour's profile (handed in, already in this building's frame) is taken away first, so of two
 * buildings wall to wall each draws only where it stands taller (or deeper): the shared wall is built once, and no two
 * faces lie in one plane. What is left of a joined wall is blank, a party wall, and may carry a mural.
 *
 * The ground floor of a street side is built for real (a skater rolls past it at eye height): a plinth, doors in
 * recesses, a shopfront with its glass set back, an awning and a sign. Upper floors are flat walls with their windows
 * drawn by the facade shader from the wall coordinates every vertex carries (material.ts).
 */
import { lotAxes, type Lot, type LotAxes } from '../shared/world/lots';
import { PAINT } from '../dressing/palette';
import { FOUNDATION, SIDES, STYLE, WINDOW, bayFor, designBuilding, type BuildingDesign, type Detail, type Door, type Side, type Tier } from './design';
import { Mesher, type ColliderArrays, type MeshArrays, type Paint } from './mesher';
import { TRIM, mixColour } from './palette';

export type BuildQuality = 'low' | 'medium' | 'high';

interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

/** A stretch of a wall's top: from u0 to u1 (metres along the side) the top runs from y0 to y1; `tier` stands there. */
export interface Seg {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
  tier: number;
}

/** What stands against one side: a neighbour's wall profile in this building's frame, and the height it starts at. */
export interface NeighbourProfile {
  segs: Seg[];
  bottom: number;
}

export interface BuildOptions {
  quality?: BuildQuality;
  /** The neighbours' profiles on each side (Buildings finds them); a joined side with none gets a whole blank wall. */
  neighbours?: Partial<Record<Side, NeighbourProfile[]>>;
  /** Walls across the gaps beside it that a board could wedge in (city.ts findGaps): ends in its own metres (x, z). */
  gaps?: readonly { a: readonly [number, number]; b: readonly [number, number]; bFront?: readonly [number, number] }[];
  /** How far the roof may reach past the top tier's walls on each side (row.ts findEaveRoom): less than its eave where a neighbour stands close. */
  eaves?: Partial<Record<Side, number>>;
}

/** Parapet thickness; how high a lower tier's terrace parapet stands; where the plinth stops. */
const PARAPET_T = 0.25;
const TERRACE_PARAPET = 1.0;
const PLINTH = 0.35;
const EPS = 1e-6;

// ---- Sides of a rectangle ---------------------------------------------------------------------------------------

export function sideLen(s: Side, r: Rect): number {
  return s === 'front' || s === 'back' ? r.x1 - r.x0 : r.z1 - r.z0;
}

/**
 * The lot point at `u` metres along side `s` of `r` (u runs to the right as seen from outside), `depth` metres in
 * from the side (negative: out from it), `y` up.
 */
export function wallPoint(s: Side, r: Rect, u: number, y: number, depth = 0): [number, number, number] {
  switch (s) {
    case 'front':
      return [r.x0 + u, y, r.z1 - depth];
    case 'right':
      return [r.x1 - depth, y, r.z1 - u];
    case 'back':
      return [r.x1 - u, y, r.z0 + depth];
    default:
      return [r.x0 + depth, y, r.z0 + u];
  }
}

/** Where tier `t` stands flush on side `s` of `r`: its range along the side, or null. */
function flushRange(s: Side, r: Rect, t: Rect): [number, number] | null {
  switch (s) {
    case 'front':
      return Math.abs(t.z1 - r.z1) < EPS ? [t.x0 - r.x0, t.x1 - r.x0] : null;
    case 'right':
      return Math.abs(t.x1 - r.x1) < EPS ? [r.z1 - t.z1, r.z1 - t.z0] : null;
    case 'back':
      return Math.abs(t.z0 - r.z0) < EPS ? [r.x1 - t.x1, r.x1 - t.x0] : null;
    default:
      return Math.abs(t.x0 - r.x0) < EPS ? [t.z0 - r.z0, t.z1 - r.z0] : null;
  }
}

/** The height of the roof's surface (or parapet top) over a point of the top tier. */
export function roofAt(d: BuildingDesign, x: number, z: number): number {
  const t = d.tiers[d.tiers.length - 1];
  const tan = Math.tan(d.roof.pitch);
  switch (d.roof.kind) {
    case 'flat':
      return t.y1 + d.roof.parapet;
    case 'shed':
      return t.y1 + (t.z1 - z) * tan;
    case 'gable':
      return t.y1 + tan * (d.roof.ridge === 'x' ? Math.min(z - t.z0, t.z1 - z) : Math.min(x - t.x0, t.x1 - x));
    case 'hip':
      return t.y1 + tan * Math.min(z - t.z0, t.z1 - z, x - t.x0, t.x1 - x);
  }
}

function tierTop(d: BuildingDesign, j: number, x: number, z: number): number {
  return j === d.tiers.length - 1 ? roofAt(d, x, z) : d.tiers[j].y1 + TERRACE_PARAPET;
}

/** The top of the wall on side `s` of tier `i`'s rectangle: the tiers from `i` up standing flush there. */
export function wallProfile(d: BuildingDesign, i: number, s: Side): Seg[] {
  const R = d.tiers[i];
  const ranges: [number, number, number][] = [];
  const cuts: number[] = [];
  for (let j = i; j < d.tiers.length; j++) {
    const r = flushRange(s, R, d.tiers[j]);
    if (!r) continue;
    ranges.push([j, r[0], r[1]]);
    cuts.push(r[0], r[1], (r[0] + r[1]) / 2);
  }
  cuts.sort((a, b) => a - b);
  const segs: Seg[] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k];
    const b = cuts[k + 1];
    if (b - a < 1e-4) continue;
    const m = (a + b) / 2;
    let j = -1;
    for (const [jj, r0, r1] of ranges) if (m > r0 && m < r1 && jj > j) j = jj;
    if (j < 0) continue;
    const pa = wallPoint(s, R, a, 0);
    const pb = wallPoint(s, R, b, 0);
    segs.push({ u0: a, u1: b, y0: tierTop(d, j, pa[0], pa[2]), y1: tierTop(d, j, pb[0], pb[2]), tier: j });
  }
  return segs;
}

/** The profile of a building's own lot-edge wall on side `s` (what its neighbour on that side takes away). */
export function sideProfile(d: BuildingDesign, s: Side): Seg[] {
  return wallProfile(d, 0, s);
}

/** A stretch of wall to draw: bottom from b0 to b1, top from t0 to t1. */
interface Piece {
  u0: number;
  u1: number;
  b0: number;
  b1: number;
  t0: number;
  t1: number;
  tier: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** The wall pieces left of `segs` (from `bottom` up) once the neighbours' walls are taken away. */
export function exposedPieces(segs: readonly Seg[], bottom: number, nbs: readonly NeighbourProfile[] | undefined): Piece[] {
  const out: Piece[] = [];
  for (const s of segs) {
    const top = (u: number) => lerp(s.y0, s.y1, (u - s.u0) / (s.u1 - s.u0));
    if (!nbs?.length) {
      out.push({ u0: s.u0, u1: s.u1, b0: bottom, b1: bottom, t0: s.y0, t1: s.y1, tier: s.tier });
      continue;
    }
    const cuts = [s.u0, s.u1];
    for (const nb of nbs) for (const n of nb.segs) for (const u of [n.u0, n.u1]) if (u > s.u0 && u < s.u1) cuts.push(u);
    cuts.sort((a, b) => a - b);
    const find = (u: number): { n: Seg; bottom: number } | null => {
      for (const nb of nbs) for (const n of nb.segs) if (u > n.u0 && u < n.u1) return { n, bottom: nb.bottom };
      return null;
    };
    for (let k = 0; k + 1 < cuts.length; k++) {
      const a = cuts[k];
      const b = cuts[k + 1];
      if (b - a < 1e-4) continue;
      const hit = find((a + b) / 2);
      if (!hit) {
        out.push({ u0: a, u1: b, b0: bottom, b1: bottom, t0: top(a), t1: top(b), tier: s.tier });
        continue;
      }
      const n = hit.n;
      const ntop = (u: number) => lerp(n.y0, n.y1, (u - n.u0) / (n.u1 - n.u0));
      // Under the neighbour (its foundation stands higher than this one's).
      if (hit.bottom > bottom + 1e-4) {
        const ta = Math.min(hit.bottom, top(a));
        const tb = Math.min(hit.bottom, top(b));
        if (ta > bottom + 1e-4 || tb > bottom + 1e-4) out.push({ u0: a, u1: b, b0: bottom, b1: bottom, t0: ta, t1: tb, tier: s.tier });
      }
      // Over it: where this wall stands taller, cut where the two tops cross.
      const da = top(a) - ntop(a);
      const db = top(b) - ntop(b);
      const piece = (u0: number, u1: number) => {
        const lo = (u: number) => Math.max(bottom, ntop(u));
        out.push({ u0, u1, b0: lo(u0), b1: lo(u1), t0: top(u0), t1: top(u1), tier: s.tier });
      };
      if (da > 1e-4 && db > 1e-4) piece(a, b);
      else if (da > 1e-4 || db > 1e-4) {
        const c = a + (b - a) * (da / (da - db));
        if (da > 1e-4) piece(a, c);
        else piece(c, b);
      }
    }
  }
  return out;
}

// ---- The builder ------------------------------------------------------------------------------------------------

/** The built mesh and collider of one building, for a test or a page (Buildings writes many into one mesher). */
export interface BuiltBuilding {
  design: BuildingDesign;
  mesh: MeshArrays;
  collider: ColliderArrays;
  triangles: number;
}

/** Builds one lot's building on its own (no neighbours unless given). */
export function buildBuildingGeometry(lot: Lot, opts: BuildOptions = {}): BuiltBuilding {
  const design = designBuilding(lot);
  const mesher = new Mesher();
  const collider = buildInto(mesher, design, lotAxes(lot), opts);
  return { design, mesh: mesher.arrays(), collider, triangles: mesher.triangles };
}

/** Builds a design into a mesher with the lot's axes; returns its collider. */
export function buildInto(mesher: Mesher, d: BuildingDesign, axes: LotAxes, opts: BuildOptions = {}): ColliderArrays {
  mesher.setAxes(axes);
  mesher.beginCollider();
  const b = new Builder(mesher, d, opts.quality ?? 'medium', opts.neighbours ?? {}, opts.eaves ?? {});
  b.build();
  for (const g of opts.gaps ?? []) b.gapWall(g.a, g.b, g.bFront);
  return mesher.endCollider();
}

type P3 = [number, number, number];
const quad = (a: P3, b: P3, c: P3, d: P3): number[] => [a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]];

class Builder {
  private readonly hi: boolean;
  private readonly R0: Tier;
  private muralDone = false;

  constructor(
    private readonly m: Mesher,
    private readonly d: BuildingDesign,
    quality: BuildQuality,
    private readonly nbs: Partial<Record<Side, NeighbourProfile[]>>,
    private readonly room: Partial<Record<Side, number>> = {},
  ) {
    this.hi = quality !== 'low';
    this.R0 = d.tiers[0];
  }

  build(): void {
    const d = this.d;
    for (let i = 0; i < d.tiers.length; i++) {
      for (const s of SIDES) {
        if (i > 0 && flushRange(s, d.tiers[i - 1], d.tiers[i])) continue;
        this.wall(i, s);
      }
      if (i < d.tiers.length - 1 || d.roof.kind === 'flat') this.deck(i);
    }
    if (d.roof.kind !== 'flat') this.pitched();
    for (const s of SIDES) if (d.sides[s] === 'street' && d.ground[s]) this.groundFloor(s);
    this.details();
  }

  // ---- Paint ----

  private plain(colour: number, emit = 0): Paint {
    return { colour, emit };
  }

  private facade(s: Side, tier: Tier, bay: number, ground: boolean, colour = this.d.wall): Paint {
    const d = this.d;
    const blank = d.sides[s] === 'joined';
    return {
      colour,
      kind: blank ? 0 : tier.windows,
      flags: ground && !blank ? STYLE.ground : 0,
      winW: tier.winWidth,
      bay,
      storeyH: d.storeyHeight,
      groundH: d.groundHeight,
      winTop: tier.y1,
      hash: d.hash,
    };
  }

  /** Whether the ground floor of an open, non-street side has windows. */
  private groundWindows(s: Side): boolean {
    const g = this.d.ground[s];
    if (this.d.sides[s] === 'street') return g === 'plain' || (g === 'solid' && this.d.tiers[0].windows === WINDOW.industrial);
    return this.d.use !== 'shop' || this.d.sides[s] === 'yard';
  }

  // ---- Walls ----

  private wall(i: number, s: Side): void {
    const d = this.d;
    const R = d.tiers[i];
    const L = sideLen(s, R);
    const segs = wallProfile(d, i, s);
    const bottom = i === 0 ? -FOUNDATION : R.y0;
    // The collider: the whole wall, the openings closed (a board does not go through a door).
    for (const g of segs) this.m.colliderQuad(quad(wallPoint(s, R, g.u0, bottom), wallPoint(s, R, g.u1, bottom), wallPoint(s, R, g.u1, g.y1), wallPoint(s, R, g.u0, g.y0)));
    const street = i === 0 && d.sides[s] === 'street' && !!d.ground[s];
    // A street side's ground floor is built by groundFloor: here the wall starts over it.
    const from = street ? d.groundHeight : bottom;
    const pieces = exposedPieces(
      segs.map((g) => ({ ...g })),
      from,
      i === 0 && d.sides[s] === 'joined' ? this.nbs[s] : undefined,
    );
    const bay = bayFor(i === 0 ? L : L, d.tiers[i].bay);
    const ground = this.groundWindows(s);
    for (const p of pieces) {
      const paint = this.facade(s, d.tiers[p.tier], bay, ground);
      this.wallQuad(s, R, p.u0, p.u1, p.b0, p.b1, p.t0, p.t1, paint, !street && i === 0);
    }
    if (i === 0 && d.sides[s] === 'joined' && d.mural && !this.muralDone) this.mural(s, pieces);
  }

  /** A vertical piece of wall on side `s`, with a plinth at its foot when it reaches the ground. */
  private wallQuad(s: Side, R: Rect, u0: number, u1: number, b0: number, b1: number, t0: number, t1: number, paint: Paint, plinth: boolean, depth = 0): void {
    if (plinth && this.hi && b0 < PLINTH - 0.05 && b1 < PLINTH - 0.05 && t0 > PLINTH + 0.05 && t1 > PLINTH + 0.05) {
      this.wallQuad(s, R, u0, u1, b0, b1, PLINTH, PLINTH, { ...paint, colour: TRIM.plinth, kind: 0, flags: 0 }, false, depth);
      b0 = b1 = PLINTH;
    }
    const q = quad(wallPoint(s, R, u0, b0, depth), wallPoint(s, R, u1, b1, depth), wallPoint(s, R, u1, t1, depth), wallPoint(s, R, u0, t0, depth));
    this.m.quad(q, paint, [u0, u1, u1, u0]);
  }

  /** A box standing out of side `s`: across u0..u1, from y0 to y1, from p0 to p1 metres out. `faces`: which to draw. */
  private wallBox(s: Side, R: Rect, u0: number, u1: number, y0: number, y1: number, p0: number, p1: number, paint: Paint, faces = 'ftbse', solid = false): void {
    const w = (u: number, y: number, p: number) => wallPoint(s, R, u, y, -p);
    const m = this.m;
    if (faces.includes('f')) m.quad(quad(w(u0, y0, p1), w(u1, y0, p1), w(u1, y1, p1), w(u0, y1, p1)), paint, [u0, u1, u1, u0], solid);
    if (faces.includes('t')) m.quad(quad(w(u0, y1, p1), w(u1, y1, p1), w(u1, y1, p0), w(u0, y1, p0)), paint, null, solid);
    if (faces.includes('b')) m.quad(quad(w(u0, y0, p0), w(u1, y0, p0), w(u1, y0, p1), w(u0, y0, p1)), paint, null, solid);
    if (faces.includes('s')) m.quad(quad(w(u0, y0, p0), w(u0, y0, p1), w(u0, y1, p1), w(u0, y1, p0)), paint, null, solid);
    if (faces.includes('e')) m.quad(quad(w(u1, y0, p1), w(u1, y0, p0), w(u1, y1, p0), w(u1, y1, p1)), paint, null, solid);
  }

  /** A level box on the roof (or anywhere): x0..x1, z0..z1, y0..y1; four walls and a lid. */
  private box(x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, paint: Paint, lid: Paint = paint, solid = false): void {
    const m = this.m;
    m.quad(quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]), paint, null, solid);
    m.quad(quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]), paint, null, solid);
    m.quad(quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]), paint, null, solid);
    m.quad(quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]), paint, null, solid);
    m.quad(quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]), lid, null, solid);
  }

  // ---- Roofs ----

  /** A tier's flat roof: the deck, and a parapet round the edges no higher tier stands on. */
  private deck(i: number): void {
    const d = this.d;
    const R = d.tiers[i];
    const I = d.tiers[i + 1] ?? null;
    const top = i === d.tiers.length - 1;
    const p = top ? d.roof.parapet : TERRACE_PARAPET;
    const y = R.y1;
    const T = PARAPET_T;
    const capPaint = this.plain(top ? d.cap : d.trim);
    const innerPaint = this.plain(d.wall);
    const deckPaint = this.plain(top ? d.roof.colour : TRIM.concrete);
    // The ring of roof this tier shows: all of it, or what the tier above leaves.
    const ring: Rect[] = [];
    if (!I) ring.push({ x0: R.x0, x1: R.x1, z0: R.z0, z1: R.z1 });
    else {
      if (I.z1 < R.z1 - EPS) ring.push({ x0: R.x0, x1: R.x1, z0: I.z1, z1: R.z1 });
      if (I.z0 > R.z0 + EPS) ring.push({ x0: R.x0, x1: R.x1, z0: R.z0, z1: I.z0 });
      if (I.x0 > R.x0 + EPS) ring.push({ x0: R.x0, x1: I.x0, z0: I.z0, z1: I.z1 });
      if (I.x1 < R.x1 - EPS) ring.push({ x0: I.x1, x1: R.x1, z0: I.z0, z1: I.z1 });
    }
    for (const r of ring) {
      const x0 = r.x0 + (Math.abs(r.x0 - R.x0) < EPS ? T : 0);
      const x1 = r.x1 - (Math.abs(r.x1 - R.x1) < EPS ? T : 0);
      const z0 = r.z0 + (Math.abs(r.z0 - R.z0) < EPS ? T : 0);
      const z1 = r.z1 - (Math.abs(r.z1 - R.z1) < EPS ? T : 0);
      if (x1 - x0 > 0.01 && z1 - z0 > 0.01) this.m.quad(quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]), deckPaint, null, true);
    }
    // The parapet on each edge: the stretches of the edge the ring borders.
    for (const s of SIDES) {
      const L = sideLen(s, R);
      let spans: [number, number][] = [[0, L]];
      const cover = I ? flushRange(s, R, I) : null;
      if (cover) spans = [[0, cover[0]], [cover[1], L]].filter(([a, b]) => b - a > 1e-4) as [number, number][];
      const across = s === 'left' || s === 'right';
      for (const [a0, b0] of spans) {
        // Front and back parapets take the corners; the side ones stop at them.
        let a = a0;
        let b = b0;
        if (across) {
          if (a < EPS) a = T;
          if (b > L - EPS) b = L - T;
          if (b - a < 1e-4) continue;
        }
        const w = (u: number, yy: number, dd: number) => wallPoint(s, R, u, yy, dd);
        // Cap.
        this.m.quad(quad(w(a, y + p, 0), w(b, y + p, 0), w(b, y + p, T), w(a, y + p, T)), capPaint, null, true);
        // Inner face, facing in: from the inner corners.
        const ia = across ? a : Math.max(a, a < EPS ? T : a);
        const ib = across ? b : Math.min(b, b > L - EPS ? L - T : b);
        if (ib - ia > 1e-4) this.m.quad(quad(w(ib, y, T), w(ia, y, T), w(ia, y + p, T), w(ib, y + p, T)), innerPaint, null, true);
      }
    }
    if (top && d.roofLogo) this.roofLogo(R);
  }

  /** The pitched roofs: gable, hip and shed, with eaves, fascias and soffits on open sides. */
  private pitched(): void {
    const d = this.d;
    const R = d.tiers[d.tiers.length - 1];
    const tan = Math.tan(d.roof.pitch);
    const roofPaint = this.plain(d.roof.colour);
    const trimPaint = this.plain(d.use === 'works' ? TRIM.darkSteel : d.trim);
    const open = (s: Side) => d.sides[s] !== 'joined';
    // A side's overhang: none over a joined side, and no more than the room a close neighbour leaves.
    const over = (s: Side, e: number) => (open(s) ? Math.max(0, Math.min(e, this.room[s] ?? e)) : 0);
    const m = this.m;
    const y1 = R.y1;
    const FT = 0.18;
    if (d.roof.kind === 'shed') {
      const e = d.roof.eave;
      const ef = over('front', e);
      const eb = over('back', e);
      const el = over('left', 0.2);
      const er = over('right', 0.2);
      const yf = y1 - ef * tan;
      const yb = y1 + (R.z1 - R.z0 + eb) * tan;
      const X0 = R.x0 - el, X1 = R.x1 + er, Z0 = R.z0 - eb, Z1 = R.z1 + ef;
      m.quad(quad([X0, yf, Z1], [X1, yf, Z1], [X1, yb, Z0], [X0, yb, Z0]), roofPaint, null, true);
      if (this.hi) {
        // The roof's edge all round, and the underside where it overhangs.
        m.quad(quad([X0, yf - FT, Z1], [X1, yf - FT, Z1], [X1, yf, Z1], [X0, yf, Z1]), trimPaint);
        m.quad(quad([X1, yb - FT, Z0], [X0, yb - FT, Z0], [X0, yb, Z0], [X1, yb, Z0]), trimPaint);
        if (el > 0) m.quad(quad([X0, yb - FT, Z0], [X0, yf - FT, Z1], [X0, yf, Z1], [X0, yb, Z0]), trimPaint);
        if (er > 0) m.quad(quad([X1, yf - FT, Z1], [X1, yb - FT, Z0], [X1, yb, Z0], [X1, yf, Z1]), trimPaint);
        m.quad(quad([X1, yf - FT, Z1], [X0, yf - FT, Z1], [X0, yf - FT, R.z1], [X1, yf - FT, R.z1]), trimPaint);
      }
      return;
    }
    // Gable and hip in the ridge's frame: p along the ridge, q across it (q+ toward the front, or the right).
    const rx = d.roof.ridge === 'x';
    const fp = (p: number, y: number, q: number): P3 => (rx ? [p, y, q] : [q, y, -p]);
    const P0 = rx ? R.x0 : -R.z1;
    const P1 = rx ? R.x1 : -R.z0;
    const Q0 = rx ? R.z0 : R.x0;
    const Q1 = rx ? R.z1 : R.x1;
    const sQ1: Side = rx ? 'front' : 'right';
    const sQ0: Side = rx ? 'back' : 'left';
    const sP0: Side = rx ? 'left' : 'front';
    const sP1: Side = rx ? 'right' : 'back';
    const hip = d.roof.kind === 'hip';
    const e = d.roof.eave;
    const eq1 = over(sQ1, e);
    const eq0 = over(sQ0, e);
    const ep0 = over(sP0, hip ? e : 0.25);
    const ep1 = over(sP1, hip ? e : 0.25);
    const qc = (Q0 + Q1) / 2;
    const yR = y1 + ((Q1 - Q0) / 2) * tan;
    const yq1 = y1 - eq1 * tan;
    const yq0 = y1 - eq0 * tan;
    const EP0 = P0 - ep0, EP1 = P1 + ep1, EQ0 = Q0 - eq0, EQ1 = Q1 + eq1;
    if (hip) {
      const h = (Q1 - Q0) / 2;
      const r0 = Math.min(P0 + h, (P0 + P1) / 2);
      const r1 = Math.max(P1 - h, (P0 + P1) / 2);
      // Faces in turn round the roof (the q1 side, p1, q0, p0), each a plane at the pitch through its wall's top: where
      // two sides overhang differently, the corner past the hip belongs to the face that reaches farther (it is lower
      // there), so every face stays flat and meets its neighbours along the hips.
      const E = [eq1, ep1, eq0, ep0];
      const W: [number, number][] = [
        [P0, Q1],
        [P1, Q1],
        [P1, Q0],
        [P0, Q0],
      ];
      const C: [number, number][] = [
        [EP0, EQ1],
        [EP1, EQ1],
        [EP1, EQ0],
        [EP0, EQ0],
      ];
      const D: [number, number][] = [
        [-1, 1],
        [1, 1],
        [1, -1],
        [-1, -1],
      ];
      const yAt = (k: number, p: number, q: number) => y1 + tan * (k === 0 ? Q1 - q : k === 1 ? P1 - p : k === 2 ? q - Q0 : p - P0);
      const R0: P3 = fp(r0, yR, qc);
      const R1: P3 = fp(r1, yR, qc);
      const tops: P3[][] = [[R1, R0], [R1], [R0, R1], [R0]];
      // A flat convex polygon as quads (and a triangle) fanned from its first corner.
      const fan = (pts: P3[], paint: typeof roofPaint, solid: boolean) => {
        let t = 1;
        for (; t + 2 < pts.length; t += 2) m.quad(quad(pts[0], pts[t], pts[t + 1], pts[t + 2]), paint, null, solid);
        if (t + 1 < pts.length) m.tri([...pts[0], ...pts[t], ...pts[t + 1]], paint, null, solid);
      };
      for (let k = 0; k < 4; k++) {
        const n = (k + 1) % 4;
        const a = Math.min(E[(k + 3) % 4], E[k]);
        const b = Math.min(E[k], E[n]);
        // Along the eave: the hip's foot at this face's first corner, the outer corner if this face owns it, the same at
        // the far corner.
        const edge: [number, number][] = [[W[k][0] + D[k][0] * a, W[k][1] + D[k][1] * a]];
        if (E[k] > E[(k + 3) % 4] + EPS) edge.push(C[k]);
        if (E[k] > E[n] + EPS) edge.push(C[n]);
        edge.push([W[n][0] + D[n][0] * b, W[n][1] + D[n][1] * b]);
        const at = (pq: [number, number], dy = 0): P3 => fp(pq[0], yAt(k, pq[0], pq[1]) + dy, pq[1]);
        const face = [...edge.map((pq) => at(pq)), ...tops[k]];
        fan(face, roofPaint, true);
        if (!this.hi || E[k] < EPS) continue;
        // Fascia along the eave, and the soffit under the overhang (parallel to the face).
        for (let t = 0; t + 1 < edge.length; t++) m.quad(quad(at(edge[t], -FT), at(edge[t + 1], -FT), at(edge[t + 1]), at(edge[t])), trimPaint);
        const under = [at(W[n], -FT), ...edge.slice().reverse().map((pq) => at(pq, -FT)), at(W[k], -FT)];
        fan(under, trimPaint, false);
      }
      return;
    }
    // Gable: two slopes; the gable ends are walls (wallProfile follows the slopes).
    m.quad(quad(fp(EP0, yq1, EQ1), fp(EP1, yq1, EQ1), fp(EP1, yR, qc), fp(EP0, yR, qc)), roofPaint, null, true);
    m.quad(quad(fp(EP1, yq0, EQ0), fp(EP0, yq0, EQ0), fp(EP0, yR, qc), fp(EP1, yR, qc)), roofPaint, null, true);
    if (!this.hi) return;
    // Fascias under the eaves, and soffits.
    if (eq1 > 0) {
      m.quad(quad(fp(EP0, yq1 - FT, EQ1), fp(EP1, yq1 - FT, EQ1), fp(EP1, yq1, EQ1), fp(EP0, yq1, EQ1)), trimPaint);
      m.quad(quad(fp(EP1, yq1 - FT, EQ1), fp(EP0, yq1 - FT, EQ1), fp(EP0, yq1 - FT, Q1), fp(EP1, yq1 - FT, Q1)), trimPaint);
    }
    if (eq0 > 0) {
      m.quad(quad(fp(EP1, yq0 - FT, EQ0), fp(EP0, yq0 - FT, EQ0), fp(EP0, yq0, EQ0), fp(EP1, yq0, EQ0)), trimPaint);
      m.quad(quad(fp(EP0, yq0 - FT, EQ0), fp(EP1, yq0 - FT, EQ0), fp(EP1, yq0 - FT, Q0), fp(EP0, yq0 - FT, Q0)), trimPaint);
    }
    // Barge boards along the open gable ends' slopes.
    const barge = (p: number, outward: number) => {
      const halves: [number, number, number, number][] = [
        [EQ1, yq1, qc, yR],
        [qc, yR, EQ0, yq0],
      ];
      for (const [qa, ya, qb, yb] of halves) {
        const a = fp(p, ya - FT, qa), b = fp(p, yb - FT, qb), c = fp(p, yb, qb), dd = fp(p, ya, qa);
        if (outward > 0) m.quad(quad(a, b, c, dd), trimPaint);
        else m.quad(quad(b, a, dd, c), trimPaint);
      }
    };
    if (ep0 > 0) barge(EP0, -1);
    if (ep1 > 0) barge(EP1, 1);
  }

  // ---- The ground floor of a street side ----

  private groundFloor(s: Side): void {
    const d = this.d;
    const R = this.R0;
    const L = sideLen(s, R);
    const g = d.ground[s]!;
    const gTop = d.groundHeight;
    const bay = bayFor(L, R.bay);
    interface Opening {
      u0: number;
      u1: number;
      yb: number;
      yt: number;
      paint: Paint;
      depth: number;
      door?: Door;
    }
    const openings: Opening[] = [];
    const doors = d.doors.filter((dr) => dr.side === s);
    for (const dr of doors) {
      const kind = dr.kind === 'roller' ? STYLE.roller : dr.kind === 'glass' ? STYLE.glass : STYLE.door;
      openings.push({
        u0: dr.u - dr.width / 2,
        u1: dr.u + dr.width / 2,
        yb: 0,
        yt: dr.height,
        depth: dr.kind === 'roller' ? 0.12 : 0.2,
        door: dr,
        paint: {
          colour: dr.colour,
          kind,
          flags: dr.kind === 'double' ? STYLE.double : 0,
          winW: dr.width,
          bay: dr.kind === 'glass' ? dr.width / 2 : 1.4,
          storeyH: d.storeyHeight,
          groundH: gTop,
          winTop: dr.height,
          hash: d.hash,
        },
      });
    }
    let glass: Opening | null = null;
    if (g === 'shopfront') {
      const pier = 0.45;
      let end = L - pier;
      for (const dr of doors) if (dr.u > L / 2) end = Math.min(end, dr.u - dr.width / 2 - 0.4);
      const yt = Math.min(gTop - 1.0, 3.1);
      if (end - pier > 1.2) {
        glass = {
          u0: pier,
          u1: end,
          yb: 0.55,
          yt,
          depth: 0.18,
          paint: { colour: TRIM.glass, kind: STYLE.glass, winW: end - pier, bay: bayFor(end - pier, 1.5), storeyH: d.storeyHeight, groundH: gTop, winTop: yt, hash: d.hash },
        };
        openings.push(glass);
      }
    }
    openings.sort((a, b) => a.u0 - b.u0);
    // Columns between the openings' edges (and, on a plain front, the door bays: no window there beside the door).
    const cuts = [0, L];
    for (const o of openings) cuts.push(o.u0, o.u1);
    const doorBays: [number, number][] = [];
    if (g === 'plain') {
      for (const dr of doors) {
        const k = Math.floor(dr.u / bay);
        const a = Math.max(0, Math.min(dr.u - dr.width / 2, k * bay));
        const b = Math.min(L, Math.max(dr.u + dr.width / 2, (k + 1) * bay));
        doorBays.push([a, b]);
        cuts.push(a, b);
      }
    }
    cuts.sort((a, b) => a - b);
    const groundWin = this.groundWindows(s);
    const tier = d.tiers[0];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const a = cuts[k];
      const b = cuts[k + 1];
      if (b - a < 1e-4) continue;
      const mid = (a + b) / 2;
      const o = openings.find((op) => mid > op.u0 && mid < op.u1);
      const inDoorBay = doorBays.some(([x, y]) => mid > x && mid < y);
      const paint = this.facade(s, tier, bay, groundWin && !inDoorBay);
      paint.winTop = gTop;
      if (!o) {
        this.wallQuad(s, R, a, b, -FOUNDATION, -FOUNDATION, gTop, gTop, paint, true);
        continue;
      }
      // Under the opening (a stall riser under shop glass), and over it.
      if (o.yb > 0) {
        const riser = o === glass ? { ...paint, colour: TRIM.dark, kind: 0, flags: 0 } : paint;
        this.wallQuad(s, R, a, b, -FOUNDATION, -FOUNDATION, o.yb, o.yb, riser, false);
      } else this.wallQuad(s, R, a, b, -FOUNDATION, -FOUNDATION, 0, 0, { ...paint, colour: TRIM.plinth, kind: 0, flags: 0 }, false);
      this.wallQuad(s, R, a, b, o.yt, o.yt, gTop, gTop, { ...paint, kind: 0, flags: 0 }, false);
    }
    // The openings: reveals and what fills them, set back.
    const reveal = this.plain(d.use === 'works' ? TRIM.concrete : d.trim);
    for (const o of openings) {
      const w = (u: number, y: number, dd: number) => wallPoint(s, R, u, y, dd);
      const m = this.m;
      m.quad(quad(w(o.u0, o.yb, 0), w(o.u0, o.yb, o.depth), w(o.u0, o.yt, o.depth), w(o.u0, o.yt, 0)), reveal);
      m.quad(quad(w(o.u1, o.yb, o.depth), w(o.u1, o.yb, 0), w(o.u1, o.yt, 0), w(o.u1, o.yt, o.depth)), reveal);
      m.quad(quad(w(o.u0, o.yt, 0), w(o.u0, o.yt, o.depth), w(o.u1, o.yt, o.depth), w(o.u1, o.yt, 0)), reveal);
      if (o.yb > 0) m.quad(quad(w(o.u0, o.yb, 0), w(o.u1, o.yb, 0), w(o.u1, o.yb, o.depth), w(o.u0, o.yb, o.depth)), reveal);
      // Wall coordinates from the opening's own edge: the shader draws its panels and mullions from there.
      const ow = o.u1 - o.u0;
      m.quad(quad(w(o.u0, o.yb, o.depth), w(o.u1, o.yb, o.depth), w(o.u1, o.yt, o.depth), w(o.u0, o.yt, o.depth)), o.paint, [0, ow, ow, 0]);
      if (o.door && this.hi && o.door.kind !== 'roller') {
        // A step up to the door, inside the recess (nothing on the pavement).
        m.quad(quad(w(o.u0, 0.12, 0.01), w(o.u1, 0.12, 0.01), w(o.u1, 0.12, o.depth), w(o.u0, 0.12, o.depth)), this.plain(TRIM.stone));
        m.quad(quad(w(o.u0, 0, 0.01), w(o.u1, 0, 0.01), w(o.u1, 0.12, 0.01), w(o.u0, 0.12, 0.01)), this.plain(TRIM.stone));
      }
    }
    if (glass && s === 'front') {
      if (d.awning) this.awning(s, glass.u0 - 0.15, glass.u1 + 0.15, glass.yt + 0.3);
      if (d.sign) this.sign(s, glass.u0, glass.u1, glass.yt + (d.awning ? 0.55 : 0.2), gTop - 0.2);
    }
    if (d.sign?.kind === 'works' && s === 'front') {
      const top = Math.max(...openings.map((o) => o.yt), 2.4);
      if (gTop - top > 0.7) this.sign(s, L * 0.15, L * 0.85, top + 0.25, Math.min(gTop - 0.2, top + 1.1));
    }
  }

  private awning(s: Side, u0: number, u1: number, y: number): void {
    const d = this.d;
    const a = d.awning!;
    const R = this.R0;
    const out = 1.3;
    const drop = 0.45;
    const val = this.hi ? 0.28 : 0;
    const n = this.hi ? a.stripes : 1;
    const w = (u: number, yy: number, p: number) => wallPoint(s, R, u, yy, -p);
    for (let k = 0; k < n; k++) {
      const ua = u0 + ((u1 - u0) * k) / n;
      const ub = u0 + ((u1 - u0) * (k + 1)) / n;
      const paint = this.plain(k % 2 === 0 ? a.colour : PAINT.white);
      this.m.quad(quad(w(ua, y - drop, out), w(ub, y - drop, out), w(ub, y, 0), w(ua, y, 0)), paint);
      // Its underside: the same cloth seen from the pavement.
      this.m.quad(quad(w(ub, y - drop - 0.01, out), w(ua, y - drop - 0.01, out), w(ua, y - 0.01, 0), w(ub, y - 0.01, 0)), paint);
      if (val > 0) this.m.quad(quad(w(ua, y - drop - val, out), w(ub, y - drop - val, out), w(ub, y - drop, out), w(ua, y - drop, out)), paint);
    }
    if (this.hi) {
      const side = this.plain(a.colour);
      this.m.tri([...w(u0, y - drop, out), ...w(u0, y, 0), ...w(u0, y - drop - val, out)], side);
      this.m.tri([...w(u0, y, 0), ...w(u0, y - drop, out), ...w(u0, y - drop - val, out)], side);
      this.m.tri([...w(u1, y, 0), ...w(u1, y - drop, out), ...w(u1, y - drop - val, out)], side);
      this.m.tri([...w(u1, y - drop, out), ...w(u1, y, 0), ...w(u1, y - drop - val, out)], side);
    }
  }

  /** A sign board on the wall between u0..u1, y0..y1: dark board, glowing letters (or the skate shop's deck). */
  private sign(s: Side, u0: number, u1: number, y0: number, y1: number): void {
    const d = this.d;
    const sg = d.sign!;
    const R = this.R0;
    if (y1 - y0 < 0.3) return;
    const width = Math.min(u1 - u0, 6.5);
    const mid = (u0 + u1) / 2;
    const a = mid - width / 2;
    const b = mid + width / 2;
    const board = sg.kind === 'works' ? this.plain(sg.colour, 0.15) : this.plain(TRIM.dark);
    this.wallBox(s, R, a, b, y0, y1, 0, 0.08, board, this.hi ? 'ftbse' : 'f');
    const h = y1 - y0;
    const glow = sg.kind === 'works' ? this.plain(PAINT.white, 0.35) : this.plain(sg.colour, 0.9);
    const rng = mulberry(d.lotId * 31 + 7);
    if (sg.kind === 'skate') {
      // A deck seen from above, nose and tail rounded off as chamfers, glowing yellow; wheels as two dots.
      const dl = Math.min(width * 0.45, 2.6);
      const dh = h * 0.42;
      const cu = a + width * 0.3;
      const cy = y0 + h / 2;
      const c = dh * 0.5;
      const at = (du: number, dy: number) => wallPoint(s, R, cu + du, cy + dy, -0.1);
      this.m.quad(quad(at(-dl / 2 + c, -dh / 2), at(dl / 2 - c, -dh / 2), at(dl / 2 - c, dh / 2), at(-dl / 2 + c, dh / 2)), glow);
      this.m.quad(quad(at(-dl / 2, -dh / 4), at(-dl / 2 + c, -dh / 2), at(-dl / 2 + c, dh / 2), at(-dl / 2, dh / 4)), glow);
      this.m.quad(quad(at(dl / 2 - c, -dh / 2), at(dl / 2, -dh / 4), at(dl / 2, dh / 4), at(dl / 2 - c, dh / 2)), glow);
    }
    // Letters: blocks of a word or two.
    const start = sg.kind === 'skate' ? a + width * 0.6 : a + width * 0.12;
    const end = b - width * 0.1;
    let u = start;
    const lh = h * 0.5;
    const ly = y0 + (h - lh) / 2;
    while (u < end - 0.2) {
      const lw = Math.min(end - u, 0.18 + rng() * 0.3);
      if (rng() < 0.12 && u > start) {
        u += 0.3;
        continue;
      }
      this.m.quad(quad(wallPoint(s, R, u, ly, -0.1), wallPoint(s, R, u + lw, ly, -0.1), wallPoint(s, R, u + lw, ly + lh, -0.1), wallPoint(s, R, u, ly + lh, -0.1)), glow);
      u += lw + 0.08;
      if (!this.hi && u > start + 1.5) break;
    }
  }

  // ---- Details ----

  private details(): void {
    const d = this.d;
    const R = this.R0;
    const top = d.tiers[d.tiers.length - 1];
    const cx = (top.x0 + top.x1) / 2;
    const cz = (top.z0 + top.z1) / 2;
    const roofX = (u: number, half: number) => Math.min(top.x1 - PARAPET_T - half - 0.2, Math.max(top.x0 + PARAPET_T + half + 0.2, cx + u));
    const roofZ = (v: number, half: number) => Math.min(top.z1 - PARAPET_T - half - 0.2, Math.max(top.z0 + PARAPET_T + half + 0.2, cz + v));
    const metal = this.plain(0xc9cdd0);
    const steel = this.plain(TRIM.darkSteel);
    for (const it of d.details) {
      if (!this.hi && it.kind !== 'balcony' && it.kind !== 'fireEscape' && it.kind !== 'chimney' && it.kind !== 'bulkhead') continue;
      switch (it.kind) {
        case 'ac':
          this.wallBox(it.side, R, it.u - 0.42, it.u + 0.42, it.y, it.y + 0.55, 0, 0.45, metal);
          break;
        case 'vent':
          this.wallBox(it.side, R, it.u - 0.22, it.u + 0.22, it.y, it.y + 0.4, 0, 0.12, metal, 'ftbse');
          break;
        case 'balcony':
          this.balcony(it);
          break;
        case 'fireEscape':
          this.fireEscape(it);
          break;
        case 'chimney': {
          const x = roofX(it.u, 0.35);
          const z = roofZ(it.y, 0.35);
          const h = Math.max(roofAt(d, x - 0.35, z - 0.35), roofAt(d, x + 0.35, z + 0.35), roofAt(d, x - 0.35, z + 0.35), roofAt(d, x + 0.35, z - 0.35));
          this.box(x - 0.35, x + 0.35, z - 0.35, z + 0.35, top.y1 - 0.3, h + 0.8, this.plain(0xa8553e), this.plain(0x3a3533), true);
          break;
        }
        case 'roofAc': {
          const x = roofX(it.u, 0.7);
          const z = roofZ(it.y, 0.5);
          this.box(x - 0.7, x + 0.7, z - 0.5, z + 0.5, top.y1, top.y1 + 0.9, metal, this.plain(0x9aa2a8));
          break;
        }
        case 'tank': {
          const x = roofX(it.u, 1.0);
          const z = roofZ(it.y, 1.0);
          this.box(x - 0.7, x + 0.7, z - 0.7, z + 0.7, top.y1, top.y1 + 1.0, steel);
          this.tank(x, z, top.y1 + 1.0);
          break;
        }
        case 'bulkhead': {
          const x = roofX(it.u, 1.1);
          const z = roofZ(it.y, 1.2);
          this.box(x - 1.1, x + 1.1, z - 1.2, z + 1.2, top.y1, top.y1 + 2.4, this.plain(d.wall), this.plain(TRIM.concrete), true);
          this.m.quad(quad([x - 0.45, top.y1, z + 1.22], [x + 0.45, top.y1, z + 1.22], [x + 0.45, top.y1 + 2.0, z + 1.22], [x - 0.45, top.y1 + 2.0, z + 1.22]), this.plain(d.accent));
          break;
        }
        case 'dish': {
          const x = roofX(it.u, 0.5);
          const z = roofZ(it.y, 0.5);
          this.dish(x, z, top.y1);
          break;
        }
        case 'rack':
          this.rack();
          break;
        case 'lamp':
          this.doorLamp();
          break;
      }
    }
    if (d.crown) this.crown(top, cx, cz);
  }

  private railing(s: Side, R: Rect, u0: number, u1: number, y: number, p0: number, p1: number, h: number): void {
    // One panel of bars, both faces (the shader leaves the gaps open).
    const paint: Paint = { colour: TRIM.darkSteel, kind: STYLE.railing, winTop: y + h, hash: this.d.hash, bay: 0.12 };
    const w = (u: number, yy: number, p: number) => wallPoint(s, R, u, yy, -p);
    const m = this.m;
    if (p0 === p1) {
      m.quad(quad(w(u0, y, p0), w(u1, y, p0), w(u1, y + h, p0), w(u0, y + h, p0)), paint, [u0, u1, u1, u0]);
      m.quad(quad(w(u1, y, p0), w(u0, y, p0), w(u0, y + h, p0), w(u1, y + h, p0)), paint, [u1, u0, u0, u1]);
    } else {
      m.quad(quad(w(u0, y, p0), w(u0, y, p1), w(u0, y + h, p1), w(u0, y + h, p0)), paint, [p0, p1, p1, p0]);
      m.quad(quad(w(u0, y, p1), w(u0, y, p0), w(u0, y + h, p0), w(u0, y + h, p1)), paint, [p1, p0, p0, p1]);
    }
  }

  private balcony(it: Detail): void {
    const R = this.R0;
    const w = (it.width ?? 1.8) / 2;
    const slab = this.plain(TRIM.concrete);
    this.wallBox(it.side, R, it.u - w, it.u + w, it.y - 0.15, it.y, 0, 1.1, slab);
    this.railing(it.side, R, it.u - w + 0.03, it.u + w - 0.03, it.y, 1.07, 1.07, 1.0);
    if (this.hi) {
      this.railing(it.side, R, it.u - w + 0.03, it.u - w + 0.03, it.y, 0, 1.07, 1.0);
      this.railing(it.side, R, it.u + w - 0.03, it.u + w - 0.03, it.y, 0, 1.07, 1.0);
    }
  }

  private fireEscape(it: Detail): void {
    const d = this.d;
    const R = this.R0;
    const w = (it.width ?? 2.4) / 2;
    const steel = this.plain(TRIM.darkSteel);
    const n = Math.max(1, it.storeys ?? 1);
    const yAt = (k: number) => d.groundHeight + (k - 1) * d.storeyHeight;
    const pt = (u: number, y: number, p: number) => wallPoint(it.side, R, u, y, -p);
    for (let k = 1; k <= n; k++) {
      const y = yAt(k);
      this.wallBox(it.side, R, it.u - w, it.u + w, y - 0.08, y, 0, 1.0, steel, this.hi ? 'ftbse' : 'ftb');
      this.railing(it.side, R, it.u - w, it.u + w, y, 1.0, 1.0, 0.95);
      if (this.hi) {
        this.railing(it.side, R, it.u - w, it.u - w, y, 0, 1.0, 0.95);
        this.railing(it.side, R, it.u + w, it.u + w, y, 0, 1.0, 0.95);
      }
      if (k < n) {
        // The stair up to the next landing, alternating ends.
        const lo = k % 2 === 1 ? it.u - w + 0.25 : it.u + w - 0.25;
        const hi = k % 2 === 1 ? it.u + w - 0.25 : it.u - w + 0.25;
        const ylo = y;
        const yhi = yAt(k + 1);
        const [ua, ya, ub, yb] = lo < hi ? [lo, ylo, hi, yhi] : [hi, yhi, lo, ylo];
        this.m.quad(quad(pt(ua, ya, 0.95), pt(ub, yb, 0.95), pt(ub, yb, 0.4), pt(ua, ya, 0.4)), steel);
        this.m.quad(quad(pt(ub, yb - 0.06, 0.95), pt(ua, ya - 0.06, 0.95), pt(ua, ya - 0.06, 0.4), pt(ub, yb - 0.06, 0.4)), steel);
      }
    }
  }

  private tank(x: number, z: number, y: number): void {
    const r = 0.85;
    const h = 1.5;
    const wood = this.plain(TRIM.wood);
    const roof = this.plain(0x5b4636);
    const n = 8;
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2;
      const a1 = ((k + 1) / n) * Math.PI * 2;
      const p0: P3 = [x + Math.cos(a0) * r, y, z - Math.sin(a0) * r];
      const p1: P3 = [x + Math.cos(a1) * r, y, z - Math.sin(a1) * r];
      this.m.quad(quad(p0, p1, [p1[0], y + h, p1[2]], [p0[0], y + h, p0[2]]), wood);
      this.m.tri([p0[0], y + h, p0[2], p1[0], y + h, p1[2], x, y + h + 0.55, z], roof);
    }
  }

  private dish(x: number, z: number, y: number): void {
    const grey = this.plain(0xe4e6e8);
    this.box(x - 0.04, x + 0.04, z - 0.04, z + 0.04, y, y + 0.9, this.plain(TRIM.darkSteel));
    // A disc tilted up toward the sky, both faces.
    const n = 8;
    const r = 0.45;
    const c: P3 = [x, y + 1.1, z + 0.05];
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2;
      const a1 = ((k + 1) / n) * Math.PI * 2;
      const pt = (a: number): P3 => [x + Math.cos(a) * r, y + 1.1 + Math.sin(a) * r * 0.7, z + 0.05 + Math.sin(a) * r * 0.7];
      const p0 = pt(a0);
      const p1 = pt(a1);
      this.m.tri([...c, ...p0, ...p1], grey);
      this.m.tri([...c, ...p1, ...p0], grey);
    }
  }

  /** A rack of boards leaning by the front door (or the shop's glass): not solid, on the building's own ground. */
  private rack(): void {
    const d = this.d;
    const R = this.R0;
    const L = sideLen('front', R);
    const door = d.doors.find((dr) => dr.side === 'front' && dr.kind !== 'roller');
    let u = door ? door.u - door.width / 2 - 0.9 : L * 0.25;
    if (u < 0.6) u = door ? door.u + door.width / 2 + 0.9 : L * 0.75;
    if (u > L - 0.6) return;
    const colours = [d.accent, PAINT.yellow, PAINT.cyan, PAINT.pink];
    const pt = (uu: number, y: number, p: number) => wallPoint('front', R, uu, y, -p);
    this.wallBox('front', R, u - 0.6, u + 0.6, 0.1, 0.16, 0.05, 0.3, this.plain(TRIM.darkSteel), 'ft');
    for (let k = 0; k < 3; k++) {
      const uu = u - 0.38 + k * 0.38;
      const c = this.plain(colours[(d.lotId + k) % colours.length]);
      this.m.quad(quad(pt(uu - 0.1, 0.06, 0.3), pt(uu + 0.1, 0.06, 0.3), pt(uu + 0.1, 0.84, 0.06), pt(uu - 0.1, 0.84, 0.06)), c);
      this.m.quad(quad(pt(uu + 0.1, 0.06, 0.28), pt(uu - 0.1, 0.06, 0.28), pt(uu - 0.1, 0.84, 0.04), pt(uu + 0.1, 0.84, 0.04)), this.plain(TRIM.dark));
    }
  }

  private doorLamp(): void {
    const d = this.d;
    const door = d.doors.find((dr) => dr.side === 'front' && dr.kind !== 'roller');
    if (!door) return;
    const L = sideLen('front', this.R0);
    const u = door.u + door.width / 2 + 0.3 > L - 0.2 ? door.u - door.width / 2 - 0.3 : door.u + door.width / 2 + 0.3;
    const y = Math.min(door.height + 0.15, d.groundHeight - 0.4);
    this.wallBox('front', this.R0, u - 0.09, u + 0.09, y, y + 0.26, 0, 0.14, this.plain(0xffe0a8, 1));
  }

  /**
   * A wall across a gap beside the building (a garden wall, 2.3 m, solid): from a to b in the lot's metres, set 15 cm
   * back from the line between the two fronts and run 15 cm into both buildings' walls.
   */
  gapWall(a: readonly [number, number], b: readonly [number, number], bFront: readonly [number, number] = [0, 1]): void {
    const d = this.d;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const L = Math.hypot(dx, dz) || 1;
    const ux = dx / L;
    const uz = dz / L;
    // The wall's outward normal: the side the owner's front faces (+z).
    let nx = -uz;
    let nz = ux;
    if (nz < 0) {
      nx = -nx;
      nz = -nz;
    }
    const ext = 0.15;
    const back = 0.15;
    const t = 0.24;
    const y0 = -FOUNDATION;
    const y1 = 2.3;
    const P = (s: number, o: number, y: number): P3 => [a[0] + ux * s - nx * (back + o), y, a[1] + uz * s - nz * (back + o)];
    // Each end runs on into its building by up to `ext`, but never out past the front it meets: where a row turns,
    // the wall runs steeply back from the owner's corner, and a straight run-on would stand proud of the facade.
    const into = (fx: number, fz: number, sign: number): number => {
      const along = sign * (ux * fx + uz * fz);
      return along > 1e-9 ? Math.max(0, Math.min(ext, (back * (nx * fx + nz * fz)) / along)) : ext;
    };
    const s0 = -into(0, 1, -1);
    const s1 = L + into(bFront[0], bFront[1], 1);
    const wall = this.plain(d.wall);
    const cap = this.plain(d.trim);
    const ccw = ux * nz - uz * nx > 0;
    const q = (p: P3[], paint: Paint) => this.m.quad(quad(...((ccw ? [p[1], p[0], p[3], p[2]] : p) as [P3, P3, P3, P3])), paint, null, true);
    // Front (facing the street), back, top, and the two ends.
    q([P(s1, 0, y0), P(s0, 0, y0), P(s0, 0, y1), P(s1, 0, y1)], wall);
    q([P(s0, t, y0), P(s1, t, y0), P(s1, t, y1), P(s0, t, y1)], wall);
    q([P(s1, 0, y1), P(s0, 0, y1), P(s0, t, y1), P(s1, t, y1)], cap);
  }

  /** The landmark's crown: its mark on the skyline and its light at night (crown kinds in design.ts). */
  private crown(top: Tier, cx: number, cz: number): void {
    const d = this.d;
    const c = d.crown!;
    const y = top.y1;
    switch (c.kind) {
      case 'mast':
        this.mast(cx, cz, y, c.height, 0.45);
        break;
      case 'finial':
        this.mast(cx, cz, roofAt(d, cx, cz) - 0.3, c.height, 0.16);
        break;
      case 'beacon': {
        const s = Math.min(1.3, (top.x1 - top.x0) * 0.3);
        this.box(cx - s, cx + s, cz - s, cz + s, y, y + 1.2, this.plain(d.trim), this.plain(TRIM.darkSteel), true);
        this.box(cx - s * 0.7, cx + s * 0.7, cz - s * 0.7, cz + s * 0.7, y + 1.2, y + c.height, this.plain(0xfff1c8, 1));
        break;
      }
      case 'lantern':
        this.lantern(top, cx, cz, y, c.height);
        break;
      case 'deck':
        this.bigDeck(top, cx, cz, y, c.height);
        break;
      case 'ramp':
        this.roofRamp(top, y, c.height);
        break;
      case 'tank':
        this.waterTower(top, cx, cz, y, c.height);
        break;
      case 'disc':
        this.disc(cx, cz, y, c.height);
        break;
      case 'board':
        this.board(top, cx, cz, y, c.height);
        break;
      case 'drum':
        this.drum(cx, cz, y, c.height);
        break;
      case 'twin':
        this.twin(top, y, c.height);
        break;
    }
  }

  /** A tapering square mast with a red light on top (and one half way up on the tall ones). */
  private mast(cx: number, cz: number, y: number, h: number, b: number): void {
    const steel = this.plain(TRIM.steel);
    const t = Math.min(0.12, b * 0.5);
    const ring: [number, number][] = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
    for (let k = 0; k < 4; k++) {
      const [ax, az] = ring[k];
      const [bx, bz] = ring[(k + 1) % 4];
      this.m.quad(quad([cx + ax * b, y, cz + az * b], [cx + bx * b, y, cz + bz * b], [cx + bx * t, y + h, cz + bz * t], [cx + ax * t, y + h, cz + az * t]), steel);
    }
    const red = this.plain(0xff3a2a, 1);
    this.box(cx - 0.32, cx + 0.32, cz - 0.32, cz + 0.32, y + h, y + h + 0.6, red);
    if (h > 8) {
      const yy = y + h * 0.5;
      const s = b + (t - b) * 0.5 + 0.12;
      this.box(cx - s, cx + s, cz - s, cz + s, yy, yy + 0.35, red);
    }
  }

  /** An upright prism of `n` sides round (x, z), and optionally a cone over it. */
  private prism(x: number, z: number, y0: number, y1: number, r: number, n: number, paint: Paint, lid: Paint | null, apex = 0, solid = false, floor: Paint | null = null): void {
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2;
      const a1 = ((k + 1) / n) * Math.PI * 2;
      const p0: P3 = [x + Math.cos(a0) * r, y0, z - Math.sin(a0) * r];
      const p1: P3 = [x + Math.cos(a1) * r, y0, z - Math.sin(a1) * r];
      this.m.quad(quad(p0, p1, [p1[0], y1, p1[2]], [p0[0], y1, p0[2]]), paint, null, solid);
      if (lid) this.m.tri([p0[0], y1, p0[2], p1[0], y1, p1[2], x, y1 + apex, z], lid, null, solid);
      // The underside (a disc seen from below), wound to face down.
      if (floor) this.m.tri([p1[0], y0, p1[2], p0[0], y0, p0[2], x, y0, z], floor, null, solid);
    }
  }

  /** Lit window bands round an upright prism (4 cm proud), every `step` metres from y0 to y1. */
  private prismBands(x: number, z: number, y0: number, y1: number, r: number, n: number, step: number): void {
    const glass = this.plain(0xfff1c8, 0.7);
    for (let y = y0 + step * 0.45; y + 0.9 < y1; y += step) this.prism(x, z, y, y + 0.9, r + 0.04, n, glass, null);
  }

  /** Lit window bands on a box's four faces (4 cm proud), every `step` metres from y0 to y1. */
  private boxBands(x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, step: number): void {
    const glass = this.plain(0xfff1c8, 0.7);
    const e = 0.04;
    for (let y = y0 + step * 0.45; y + 0.9 < y1; y += step) {
      this.m.quad(quad([x0 + 0.3, y, z1 + e], [x1 - 0.3, y, z1 + e], [x1 - 0.3, y + 0.9, z1 + e], [x0 + 0.3, y + 0.9, z1 + e]), glass);
      this.m.quad(quad([x1 - 0.3, y, z0 - e], [x0 + 0.3, y, z0 - e], [x0 + 0.3, y + 0.9, z0 - e], [x1 - 0.3, y + 0.9, z0 - e]), glass);
      this.m.quad(quad([x1 + e, y, z1 - 0.3], [x1 + e, y, z0 + 0.3], [x1 + e, y + 0.9, z0 + 0.3], [x1 + e, y + 0.9, z1 - 0.3]), glass);
      this.m.quad(quad([x0 - e, y, z0 + 0.3], [x0 - e, y, z1 - 0.3], [x0 - e, y + 0.9, z1 - 0.3], [x0 - e, y + 0.9, z0 + 0.3]), glass);
    }
  }

  /** A red light at (x, y, z). */
  private redLight(x: number, z: number, y: number): void {
    this.box(x - 0.3, x + 0.3, z - 0.3, z + 0.3, y, y + 0.6, this.plain(0xff3a2a, 1));
  }

  /** The `spire` landmark: a wide disc round the shaft near its top, lit beneath, and a short mast over the roof. */
  private disc(cx: number, cz: number, y: number, h: number): void {
    const d = this.d;
    const R0 = this.R0;
    const r = Math.min(R0.x1 - R0.x0, R0.z1 - R0.z0) / 2 + 2.6;
    const yd = y - 4.5;
    const n = this.hi ? 20 : 14;
    this.prism(cx, cz, yd, yd + 0.5, r - 0.6, n, this.plain(TRIM.darkSteel), null, 0, true, this.plain(0xfff1c8, 0.8));
    this.prism(cx, cz, yd + 0.5, yd + 2.6, r, n, this.plain(d.accent), this.plain(mixColour(d.accent, 0xffffff, 0.3)), 0, true, this.plain(d.accent));
    this.prismBands(cx, cz, yd + 0.5, yd + 2.6, r, n, 2.0);
    this.mast(cx, cz, y, h, 0.3);
  }

  /** The `ramp` landmark: a skateboard as tall as a tower, stood on its nose on the lobby, wheels to the back. */
  private board(top: Tier, cx: number, cz: number, y: number, h: number): void {
    const d = this.d;
    const bw = Math.min(6, Math.max(3, (top.x1 - top.x0) * 0.6));
    const t = 0.45;
    const kick = Math.min(3, h * 0.14);
    const deck = this.plain(d.accent);
    const grip = this.plain(0x24262b);
    const x0 = cx - bw / 2;
    const x1 = cx + bw / 2;
    // The flat of the deck, its grip to the street (+z), bent at the ends by the kicks.
    this.box(x0, x1, cz - t, cz + t, y + kick, y + h - kick, deck, deck, true);
    this.m.quad(quad([x0 + 0.15, y + kick, cz + t + 0.02], [x1 - 0.15, y + kick, cz + t + 0.02], [x1 - 0.15, y + h - kick, cz + t + 0.02], [x0 + 0.15, y + h - kick, cz + t + 0.02]), grip);
    // The kicks: the nose toward the street at the foot, the tail at the top.
    const kicks: [number, number][] = [[y + kick, y + 0.2], [y + h - kick, y + h]];
    for (const [ya, yb] of kicks) {
      const zb = kick * 0.55;
      const up = yb > ya;
      const q = (a: P3, b: P3, c: P3, e: P3) => (up ? quad(a, b, c, e) : quad(b, a, e, c));
      this.m.quad(q([x0, ya, cz + t], [x1, ya, cz + t], [x1, yb, cz + t + zb], [x0, yb, cz + t + zb]), grip, null, true);
      this.m.quad(q([x1, ya, cz - t], [x0, ya, cz - t], [x0, yb, cz - t + zb], [x1, yb, cz - t + zb]), deck, null, true);
      this.m.quad(q([x1, ya, cz + t], [x1, ya, cz - t], [x1, yb, cz - t + zb], [x1, yb, cz + t + zb]), deck, null, true);
      this.m.quad(q([x0, ya, cz - t], [x0, ya, cz + t], [x0, yb, cz + t + zb], [x0, yb, cz - t + zb]), deck, null, true);
    }
    // Trucks and wheels behind it, in from each end, and a red light on the tail.
    const steel = this.plain(TRIM.steel);
    const wheel = this.plain(0xf2e6c8);
    for (const yy of [y + kick + h * 0.12, y + h - kick - h * 0.12]) {
      this.box(cx - bw * 0.32, cx + bw * 0.32, cz - t - 0.9, cz - t, yy - 0.35, yy + 0.35, steel, steel, true);
      for (const sx of [-1, 1]) this.box(cx + sx * bw * 0.4 - 0.45, cx + sx * bw * 0.4 + 0.45, cz - t - 1.5, cz - t - 0.6, yy - 0.6, yy + 0.6, wheel, wheel, true);
    }
    this.redLight(cx, cz, y + h);
    // Its edges lit at night: a strip up each side.
    const lit = this.plain(0xfff1c8, 0.8);
    this.m.quad(quad([x1 + 0.03, y + kick, cz + 0.2], [x1 + 0.03, y + kick, cz - 0.2], [x1 + 0.03, y + h - kick, cz - 0.2], [x1 + 0.03, y + h - kick, cz + 0.2]), lit);
    this.m.quad(quad([x0 - 0.03, y + kick, cz - 0.2], [x0 - 0.03, y + kick, cz + 0.2], [x0 - 0.03, y + h - kick, cz + 0.2], [x0 - 0.03, y + h - kick, cz - 0.2]), lit);
  }

  /** The `tank` landmark: a drum wider than it is tall on the lobby, lit in bands, its rim lit and a light on top. */
  private drum(cx: number, cz: number, y: number, h: number): void {
    const d = this.d;
    const R0 = this.R0;
    const r = Math.min(R0.x1 - R0.x0, R0.z1 - R0.z0) / 2 - 0.3;
    const n = this.hi ? 24 : 16;
    this.prism(cx, cz, y, y + h, r, n, this.plain(d.wall), this.plain(mixColour(d.accent, 0x4a4f56, 0.4)), 0.6, true);
    this.prismBands(cx, cz, y, y + h - 0.6, r, n, 2.2);
    this.prism(cx, cz, y + h - 0.5, y + h, r + 0.12, n, this.plain(d.accent, 0.5), null);
    this.redLight(cx, cz, y + h + 0.6);
  }

  /** The `antenna` landmark: twin towers on the podium joined high up by a bridge, red lights on both. */
  private twin(top: Tier, y: number, h: number): void {
    const d = this.d;
    const wAll = top.x1 - top.x0;
    const tw = Math.max(2.4, wAll * 0.32);
    const z0 = top.z0 + 0.6;
    const z1 = top.z1 - 0.6;
    const wall = this.plain(d.wall);
    const lid = this.plain(d.cap);
    const towers: [number, number][] = [[top.x0 + 0.4, top.x0 + 0.4 + tw], [top.x1 - 0.4 - tw, top.x1 - 0.4]];
    towers.forEach(([a, b], i) => {
      const hh = i ? h : h * 0.86;
      this.box(a, b, z0, z1, y, y + hh, wall, lid, true);
      this.boxBands(a, b, z0, z1, y, y + hh, 3.2);
      this.redLight((a + b) / 2, (z0 + z1) / 2, y + hh);
    });
    // The bridge, a storey deep, at two thirds of the lower tower, the sky under it.
    const yb = y + h * 0.86 * 0.62;
    const zc = (z0 + z1) / 2;
    const paint = this.plain(d.accent);
    this.box(towers[0][1], towers[1][0], zc - 1.6, zc + 1.6, yb, yb + 3.4, paint, paint, true);
    this.m.quad(quad([towers[0][1], yb, zc + 1.6], [towers[0][1], yb, zc - 1.6], [towers[1][0], yb, zc - 1.6], [towers[1][0], yb, zc + 1.6]), paint, null, true);
    this.boxBands(towers[0][1] - 0.2, towers[1][0] + 0.2, zc - 1.6, zc + 1.6, yb, yb + 3.4, 3.4);
  }


  /** Paint bands round a tier's walls (4 cm proud), from y0 to y1. */
  private band(t: Tier, y0: number, y1: number, paint: Paint): void {
    const o = 0.04;
    const r = { x0: t.x0 - o, x1: t.x1 + o, z0: t.z0 - o, z1: t.z1 + o };
    for (const s of SIDES) {
      const L = sideLen(s, r);
      this.m.quad(quad(wallPoint(s, r, 0, y0), wallPoint(s, r, L, y0), wallPoint(s, r, L, y1), wallPoint(s, r, 0, y1)), paint, [0, L, L, 0]);
    }
  }

  /** The lighthouse's top: two bands of paint down the shaft, a gallery, a lit glass lantern and a cap. */
  private lantern(top: Tier, cx: number, cz: number, y: number, h: number): void {
    const d = this.d;
    const paint = this.plain(d.accent);
    const span = top.y1 - top.y0;
    for (const f of [0.35, 0.7]) this.band(top, top.y0 + span * f, top.y0 + span * f + 1.2, paint);
    const g = 0.35;
    this.box(top.x0 - g, top.x1 + g, top.z0 - g, top.z1 + g, y + d.roof.parapet, y + d.roof.parapet + 0.18, this.plain(TRIM.darkSteel));
    const r = Math.min(1.35, (top.x1 - top.x0) * 0.33);
    const y0 = y + d.roof.parapet + 0.18;
    this.prism(cx, cz, y0, y0 + 0.5, r, 8, this.plain(TRIM.darkSteel), null);
    this.prism(cx, cz, y0 + 0.5, y + h - 1.2, r, 8, this.plain(0xffe9a8, 1), null);
    this.prism(cx, cz, y + h - 1.2, y + h - 1.0, r + 0.15, 8, paint, this.plain(0x8a2f2a), 1.0);
  }

  /**
   * The central landmark's mark: a skateboard deck the size of a house stood on its tail on the roof, wheels and trucks
   * to the front, its nose lit. The planet's own, seen from every street round the Ring.
   */
  private bigDeck(top: Tier, cx: number, cz: number, y: number, h: number): void {
    const d = this.d;
    const m = this.m;
    const hw = Math.min(2.4, (top.x1 - top.x0) * 0.36);
    const th = 0.35;
    // The outline in (u across, v up): straight sides, rounded nose and tail.
    const outline: [number, number][] = [];
    const n = 5;
    for (let k = 0; k <= n; k++) {
      const a = Math.PI + (k / n) * Math.PI;
      outline.push([Math.cos(a) * hw, hw + Math.sin(a) * hw]);
    }
    for (let k = 0; k <= n; k++) {
      const a = (k / n) * Math.PI;
      outline.push([Math.cos(a) * hw, h - hw + Math.sin(a) * hw]);
    }
    const deck = this.plain(d.accent);
    const grip = this.plain(0x1c1c22);
    const steel = this.plain(TRIM.steel);
    const wheel = this.plain(0xf4f1e8, 0.4);
    // Two decks crossed (a cross from above), so one shows its face from any street round the Ring.
    for (const turn of [Math.PI / 4, -Math.PI / 4]) {
      const ct = Math.cos(turn);
      const st = Math.sin(turn);
      const P = (u: number, v: number, zz: number): P3 => [cx + u * ct + zz * st, y + 0.6 + v, cz - u * st + zz * ct];
      /** A box in the deck's own axes (u across, v up, z out of its face). */
      const rbox = (u0: number, u1: number, v0: number, v1: number, z0: number, z1: number, paint: Paint) => {
        m.quad(quad(P(u0, v0, z1), P(u1, v0, z1), P(u1, v1, z1), P(u0, v1, z1)), paint);
        m.quad(quad(P(u1, v0, z1), P(u1, v0, z0), P(u1, v1, z0), P(u1, v1, z1)), paint);
        m.quad(quad(P(u1, v0, z0), P(u0, v0, z0), P(u0, v1, z0), P(u1, v1, z0)), paint);
        m.quad(quad(P(u0, v0, z0), P(u0, v0, z1), P(u0, v1, z1), P(u0, v1, z0)), paint);
        m.quad(quad(P(u0, v1, z1), P(u1, v1, z1), P(u1, v1, z0), P(u0, v1, z0)), paint);
        m.quad(quad(P(u0, v0, z0), P(u1, v0, z0), P(u1, v0, z1), P(u0, v0, z1)), paint);
      };
      // The faces: a fan from the middle (convex), front painted, back grip tape.
      const mid: [number, number] = [0, h / 2];
      for (let k = 0; k < outline.length; k++) {
        const a = outline[k];
        const b = outline[(k + 1) % outline.length];
        m.tri([...P(a[0], a[1], th), ...P(b[0], b[1], th), ...P(mid[0], mid[1], th)], deck);
        m.tri([...P(b[0], b[1], -th), ...P(a[0], a[1], -th), ...P(mid[0], mid[1], -th)], grip);
        m.quad(quad(P(b[0], b[1], th), P(a[0], a[1], th), P(a[0], a[1], -th), P(b[0], b[1], -th)), this.plain(TRIM.wood));
      }
      // A lit stripe down the graphic, trucks and wheels on the front.
      m.quad(quad(P(-hw * 0.25, hw, th + 0.02), P(hw * 0.25, hw, th + 0.02), P(hw * 0.25, h - hw, th + 0.02), P(-hw * 0.25, h - hw, th + 0.02)), this.plain(0xffffff, 0.7));
      for (const v of [hw * 2.2, h - hw * 2.2]) {
        rbox(-hw * 0.8, hw * 0.8, v - 0.25, v + 0.25, th, th + 0.5, steel);
        for (const sg of [-1, 1]) rbox(sg * hw * 0.95 - 0.35, sg * hw * 0.95 + 0.35, v - 0.4, v + 0.4, th + 0.2, th + 0.9, wheel);
      }
    }
    this.box(cx - hw - 0.4, cx + hw + 0.4, cz - 1.0, cz + 1.0, y, y + 0.7, this.plain(TRIM.concrete), this.plain(TRIM.concrete), true);
    this.box(cx - 0.4, cx + 0.4, cz - 0.4, cz + 0.4, y + 0.6 + h, y + 0.6 + h + 0.8, this.plain(0xfff1c8, 1));
  }

  /** A quarter pipe built on the roof (the skaters built this town), its coping lit along the top. */
  private roofRamp(top: Tier, y: number, h: number): void {
    const d = this.d;
    const m = this.m;
    const x0 = top.x0 + PARAPET_T + 0.3;
    const x1 = top.x1 - PARAPET_T - 0.3;
    const zb = top.z0 + PARAPET_T + 0.9;
    const r = Math.min(h - 0.6, top.z1 - top.z0 - 3);
    const surf = this.plain(mixColour(TRIM.wood, d.accent, 0.35));
    const side = this.plain(TRIM.wood);
    const n = 6;
    // The transition: from flat (z = zb + r, y) curving up to vertical (zb, y + r), then 0.6 m of vert.
    const pt = (k: number): [number, number] => {
      const a = (k / n) * (Math.PI / 2);
      return [zb + r - Math.sin(a) * r, y + r - Math.cos(a) * r];
    };
    for (let k = 0; k < n; k++) {
      const [za, ya] = pt(k);
      const [zb2, yb] = pt(k + 1);
      m.quad(quad([x0, ya, za], [x1, ya, za], [x1, yb, zb2], [x0, yb, zb2]), surf);
      for (const [x, s] of [[x0, -1], [x1, 1]] as const) {
        // The side walls, filled down to the roof.
        const q = s > 0 ? quad([x, y, za], [x, y, zb2], [x, yb, zb2], [x, ya, za]) : quad([x, y, zb2], [x, y, za], [x, ya, za], [x, yb, zb2]);
        m.quad(q, side);
      }
    }
    const yv = y + r + 0.6;
    m.quad(quad([x0, y + r, zb], [x1, y + r, zb], [x1, yv, zb], [x0, yv, zb]), surf);
    // The deck behind the coping, and the coping: a lit bar.
    this.box(x0, x1, top.z0 + PARAPET_T, zb, y, yv, side, this.plain(TRIM.concrete));
    this.box(x0, x1, zb - 0.08, zb + 0.08, yv, yv + 0.16, this.plain(d.accent, 1));
  }

  /** A water tower on legs, its drum in the district's paint and a red light on its cap. */
  private waterTower(top: Tier, cx: number, cz: number, y: number, h: number): void {
    const d = this.d;
    const r = Math.min(2.3, (top.x1 - top.x0) * 0.38);
    const legs = h * 0.4;
    const steel = this.plain(TRIM.darkSteel);
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x = cx + sx * r * 0.62;
      const z = cz + sz * r * 0.62;
      this.box(x - 0.14, x + 0.14, z - 0.14, z + 0.14, y, y + legs, steel);
    }
    this.prism(cx, cz, y + legs, y + legs + 0.25, r + 0.2, 10, steel, steel);
    this.prism(cx, cz, y + legs + 0.25, y + h - 1.4, r, 10, this.plain(d.accent), null);
    this.prism(cx, cz, y + h - 1.4, y + h - 1.2, r + 0.08, 10, this.plain(0xf4f1e8, 0.4), this.plain(0x4a4f56), 1.1);
    this.box(cx - 0.25, cx + 0.25, cz - 0.25, cz + 0.25, y + h - 0.1, y + h + 0.4, this.plain(0xff3a2a, 1));
  }

  private roofLogo(R: Tier): void {
    const d = this.d;
    const logo = d.roofLogo!;
    const y = R.y1 + 0.03;
    const cx = (R.x0 + R.x1) / 2;
    const cz = (R.z0 + R.z1) / 2;
    const w = R.x1 - R.x0 - 2 * PARAPET_T - 0.8;
    const dd = R.z1 - R.z0 - 2 * PARAPET_T - 0.8;
    if (w < 2 || dd < 2) return;
    const paint = this.plain(logo.colour, 0.3);
    const m = this.m;
    if (logo.kind === 'deck') {
      // A deck from above, along the roof's longer side, nose and tail chamfered.
      const along = w >= dd;
      const len = (along ? w : dd) * 0.85;
      const wid = Math.min((along ? dd : w) * 0.42, len * 0.3);
      const c = wid / 2;
      const P = (a: number, b: number): P3 => (along ? [cx + a, y, cz + b] : [cx + b, y, cz - a]);
      m.quad(quad(P(-len / 2 + c, wid / 2), P(len / 2 - c, wid / 2), P(len / 2 - c, -wid / 2), P(-len / 2 + c, -wid / 2)), paint);
      m.quad(quad(P(-len / 2, wid / 4), P(-len / 2 + c, wid / 2), P(-len / 2 + c, -wid / 2), P(-len / 2, -wid / 4)), paint);
      m.quad(quad(P(len / 2 - c, wid / 2), P(len / 2, wid / 4), P(len / 2, -wid / 4), P(len / 2 - c, -wid / 2)), paint);
    } else {
      const r1 = Math.min(w, dd) * 0.45;
      const r0 = r1 * 0.68;
      const n = 16;
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * Math.PI * 2;
        const a1 = ((k + 1) / n) * Math.PI * 2;
        const p = (r: number, a: number): P3 => [cx + Math.cos(a) * r, y, cz - Math.sin(a) * r];
        m.quad(quad(p(r0, a0), p(r1, a0), p(r1, a1), p(r0, a1)), paint);
      }
      // And a hub, so the ring reads as a wheel seen from the side.
      const hub = r0 * 0.3;
      for (let k = 0; k < 8; k++) {
        const a0 = (k / 8) * Math.PI * 2;
        const a1 = ((k + 1) / 8) * Math.PI * 2;
        m.tri([cx, y, cz, cx + Math.cos(a0) * hub, y, cz - Math.sin(a0) * hub, cx + Math.cos(a1) * hub, y, cz - Math.sin(a1) * hub], paint);
      }
    }
  }

  /** Paint on a blank party wall: on the largest piece left showing, if it is big enough. */
  private mural(s: Side, pieces: readonly Piece[]): void {
    const d = this.d;
    const R = this.R0;
    let best: { u0: number; u1: number; y0: number; y1: number } | null = null;
    let bestArea = 0;
    for (const p of pieces) {
      const y0 = Math.max(p.b0, p.b1, 0.4) + 0.3;
      const y1 = Math.min(p.t0, p.t1, y0 + 9) - 0.4;
      const u0 = p.u0 + 0.4;
      const u1 = p.u1 - 0.4;
      const area = (u1 - u0) * (y1 - y0);
      if (u1 - u0 > 2.5 && y1 - y0 > 2.5 && area > bestArea) {
        bestArea = area;
        best = { u0, u1, y0, y1 };
      }
    }
    if (!best) return;
    this.muralDone = true;
    const [c0, c1, c2] = d.mural!.colours;
    const at = (u: number, y: number, p: number) => wallPoint(s, R, u, y, -p);
    const m = this.m;
    const { u0, u1, y0, y1 } = best;
    m.quad(quad(at(u0, y0, 0.04), at(u1, y0, 0.04), at(u1, y1, 0.04), at(u0, y1, 0.04)), this.plain(c0));
    // A big wheel and a slash: shapes a skater would paint.
    const cu = u0 + (u1 - u0) * 0.38;
    const cy = y0 + (y1 - y0) * 0.55;
    const r = Math.min(u1 - u0, y1 - y0) * 0.33;
    const n = this.hi ? 14 : 8;
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2;
      const a1 = ((k + 1) / n) * Math.PI * 2;
      m.tri([...at(cu, cy, 0.07), ...at(cu + Math.cos(a0) * r, cy + Math.sin(a0) * r, 0.07), ...at(cu + Math.cos(a1) * r, cy + Math.sin(a1) * r, 0.07)], this.plain(c1));
    }
    const sw = (u1 - u0) * 0.12;
    m.quad(quad(at(u0 + (u1 - u0) * 0.5, y0, 0.1), at(u0 + (u1 - u0) * 0.5 + sw, y0, 0.1), at(u1 - sw * 0.2, y1, 0.1), at(u1 - sw * 1.2, y1, 0.1)), this.plain(c2));
  }
}

/** A small seeded generator for a builder's own choices (letter widths): the design's rng is not reused here. */
function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
