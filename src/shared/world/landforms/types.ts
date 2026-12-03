/**
 * Landforms: the skate terrain the skaters poured and shaped into the planet (the Loop round it, the links to the
 * districts, plazas, bowls). Part of the shared world: decided from the seed as data plus height functions, so the
 * room and every client agree on where the concrete is and how high it stands. The client builds the fine meshes
 * and colliders from the same functions (`Landform.mesh()`, `Landform.rails`); nothing is modelled twice.
 *
 * One kind per file (loop.ts, link.ts, plaza.ts, bowl.ts), each behind the `Landform` interface and planned by a
 * `LandformKind` in the order index.ts lists them. A new kind is a new file and one line there.
 *
 * Heights are radii: metres from the planet's centre. "Level" means a constant radius, since the board's gravity
 * always points at the centre (the flat frame rolls under it).
 */
import type { Rng } from '../../../core/rng';
import type { Vec3 } from '../../math';
import type { Spot } from '../spots';

/**
 * The poured edge: the concrete ends in a feather that slopes into the ground over `width` metres and `drop` metres,
 * so its rim never stands proud of the grass. The graded ground beside it lies `grassDrop` under the edge and stays
 * level for `shoulder` metres (one coarse triangle) before any bank starts, so the coarse mesh can follow it. The board
 * crosses the edge over a 5 mm seam and a 7° feather (src/skate/GEOMETRY.md 8: seams within 20 mm, creases under 10°).
 */
export const EDGE = {
  featherWidth: 1.2,
  featherDrop: 0.15,
  grassDrop: 0.005,
  shoulder: 1.3,
  /** Coarse terrain under poured ground: this far under it near an edge, `sinkDeep` farther in. */
  sink: 0.1,
  sinkDeep: 0.4,
  /** Within this many metres of a poured edge (inside) the coarse ground uses `sink`. */
  sinkBand: 1.4,
};

/** What paints a vertex of a poured mesh (the client turns these and the district into colours). */
export const PAINT = {
  /** Concrete, two tones (slabs alternate). */
  concrete: 0,
  concreteAlt: 1,
  /** The painted line just inside an edge, in the district's colour. */
  line: 2,
  /** The feather and the dark rim. */
  rim: 3,
  /** Coping and curb tops: the district's colour, bright. */
  coping: 4,
  /** A bowl's or a transition's wall (a little darker than the deck). */
  wall: 5,
  /** Hatching on a kicker's table ("the gap"). */
  gap: 6,
} as const;

export type Paint = (typeof PAINT)[keyof typeof PAINT];

/** What the board is told about a surface: plain ground, or a transition (upstream's SPVERT_<name>_<boost>). */
export interface SurfaceTag {
  /** Collider name for debugging and upstream's `surfaceOf().name`. */
  name: string;
  /** Upstream's transition info, or null for plain ground. */
  transition: { name: string; launchBoostScale: number } | null;
  /** The level the transition tops out at (radius, metres): its `topY` is this level under the board. */
  topRadius: number | null;
}

/** A landform's mesh in planet metres: vertices with a paint each, and its triangles grouped by surface. */
export interface LandformMesh {
  positions: Float32Array;
  paint: Uint8Array;
  /** Per vertex: the district whose colours paint it (-1 for none). */
  district: Int8Array;
  parts: { tag: SurfaceTag; indices: Uint32Array }[];
}

/** A grindable rail along a landform (a coping, a curb's edge): upstream's Rail knots in planet metres. */
export interface RailSpec {
  name: string;
  /** Knots of the centre line, in order (planet metres). */
  points: Vec3[];
  closed: boolean;
  /** The tube's radius (metres), drawn and collided. */
  radius: number;
  /** How far over the centre line the board rides (upstream's `surfaceOffset`). */
  surfaceOffset: number;
  district: number;
}

/** Where a direction is relative to a landform's poured edge, for grading the ground round it. */
export interface EdgeHit {
  /** Metres outside the poured edge along the ground (negative inside). */
  d: number;
  /** Radius of the poured surface at the nearest edge point (metres). */
  r: number;
  /** Inside: radius of the poured surface here. */
  surface: number;
  /** Inside: how far under the surface the coarse ground goes (EDGE.sink or sinkDeep, or more under curves). */
  sink: number;
}

export interface Landform {
  readonly id: number;
  /** The kind's name: 'loop', 'link', 'plaza', 'bowl'. */
  readonly kind: string;
  /** A readable name ("the Loop", "Bowl (kidney), Riverside"). */
  readonly name: string;
  /** Index into the world's districts, or -1. */
  readonly district: number;
  /** A cap holding everything it pours and grades: its centre (unit) and angular radius. */
  readonly centre: Vec3;
  readonly reach: number;
  /** How wide (metres beyond the shoulder) the ground round it is shaped toward its level. */
  readonly shapeWidth: number;
  /** Steepest bank (rise over run) of the shaped ground round it: a rideable bank, never a cliff. */
  readonly bank: number;
  /**
   * The poured surface's radius (metres) under `dir` (unit), feather included, or NaN where there is none. `lo`..`hi`
   * is a hint from the spatial index (knot range of a line-like landform); others ignore it.
   */
  surface(dir: Vec3, lo?: number, hi?: number): number;
  /** Fills `out` for `dir` and returns true, or false when `dir` is beyond what it grades. */
  edge(dir: Vec3, out: EdgeHit): boolean;
  /**
   * Calls `visit` with points (unit directions) no more than `step` metres apart covering the poured footprint and
   * its feather, with the knot index nearest each (or -1): the spatial index is built from these.
   */
  footprint(step: number, visit: (dir: Vec3, knot: number) => void): void;
  /** The drawable and collidable surface (built on demand; the room never asks). */
  mesh(): LandformMesh;
  readonly rails: readonly RailSpec[];
  /** Skate pieces standing on it (a plaza's), as spots. */
  readonly spots: readonly Spot[];
  /**
   * Points just outside its rim (unit directions) where a mast, a flag or a light may stand without being in anyone's
   * line: a plaza's corners and sides, round a bowl's deck. Empty for lines.
   */
  readonly rim: readonly Vec3[];
}

/** A district: a village (or a field) with its colour; the Loop links to each. */
export interface District {
  id: number;
  name: string;
  dir: Vec3;
  /** Index into the world's villages, or -1 for a district out in the fields. */
  village: number;
  /** The colour slot (0..DISTRICT_COLOURS-1) the client paints its lines and coping with. */
  colour: number;
}

/** What the planners know of the world before any landform is poured. */
export interface PlanWorld {
  readonly radius: number;
  readonly waterRadius: number;
  readonly villages: readonly { dir: Vec3; radius: number }[];
  /** Natural ground radius (metres) under a direction. */
  naturalRadius(dir: Vec3): number;
  /** On the main landmass (natural ground). */
  onMainland(dir: Vec3): boolean;
  /** Houses and towers: the poured ground keeps clear of them. */
  readonly houses: readonly { dir: Vec3; clear: number }[];
  /** A random dry mainland direction. */
  randomDry(rng: Rng): Vec3;
}

/** The shared state of a planning pass: kinds add landforms in turn and see what the earlier kinds placed. */
export interface PlanContext {
  readonly world: PlanWorld;
  readonly seed: number;
  readonly districts: District[];
  readonly landforms: Landform[];
  /** Notes on choices made while planning (for debugging and the dev page). */
  readonly notes: string[];
  /** The Loop, once planned (links join it). */
  loop: import('./ribbon').Ribbon | null;
  /** Where links leave the Loop (its features keep clear of these). */
  readonly junctions: { s: number; side: 1 | -1; halfWidth: number }[];
  nextId(): number;
}

/** A place a link runs to: a point on its edge, the way out of it, and the level there. */
export interface LinkTarget {
  /** Its name and district, for the link's. */
  name: string;
  district: number;
  /** The point on the target's edge where the link arrives (unit). */
  door: Vec3;
  /** Unit tangent pointing out of the target at the door. */
  out: Vec3;
  /** The target's surface radius at the door. */
  level: number;
  /** Half the width the door allows (metres). */
  halfWidth: number;
}

export interface LandformKind {
  readonly kind: string;
  plan(ctx: PlanContext): void;
}
