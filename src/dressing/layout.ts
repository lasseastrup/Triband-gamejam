/**
 * Where the set dressing stands: floodlights and flags round the skate spots, a shop shack by every village, one
 * monument per planet, and the small things that say skaters live here. A pure function of the shared world and the
 * seed, so every client puts the same mast in the same place (a mast is solid: it must be where everyone's board hits
 * it). No three.js here: items are plain data in planet metres (PM), drawn by `Dressing` (Dressing.ts).
 *
 * It asks the world only what will survive the terraforming: the spots (with their pad sizes and lanes), the
 * villages, the props (houses to paint, trees to keep off), the spawn points and the ground. `keepClear` lets the
 * terraformed planet keep the dressing off its concrete.
 *
 * The rules every item keeps (checked by layout.test.ts and tools/smoke/dressing.mjs):
 * - never in a spot's lane: its pad, its skirt and the run-in and run-out along its heading;
 * - never within RAIL_CLEAR of a pad's flat top, which holds every rail and coping of the piece;
 * - never on a spawn point (SPAWN_CLEAR beyond the item's footprint);
 * - never in the sea: the footprint is on land and above the water.
 */
import { Rng, mixSeed } from '../core/rng';
import { add, arcMetres, cross, dot, length, normalize, scale, sub, tangentToward, turnTangent, type Vec3 } from '../shared/math';
import { SPOT_SHAPES, SPOT_SKIRT, spotAxes, type Spot, type SpotKind } from '../shared/world/spots';
import { PAINT, TEAM_PAIRS } from './palette';

export type DressingKind =
  | 'floodlight'
  | 'flagpole'
  | 'bunting'
  | 'shop'
  | 'monument'
  | 'bleachers'
  | 'barrier'
  | 'speaker'
  | 'bench'
  | 'picnicTable'
  | 'cone'
  | 'barrel'
  | 'deckLean'
  | 'arrowSign'
  | 'wallBoard';

export const DRESSING_KINDS: readonly DressingKind[] = [
  'floodlight', 'flagpole', 'bunting', 'shop', 'monument', 'bleachers', 'barrier', 'speaker',
  'bench', 'picnicTable', 'cone', 'barrel', 'deckLean', 'arrowSign', 'wallBoard',
];

export interface KindInfo {
  /** Footprint radius in metres at scale 1: what the rules keep clear. */
  radius: number;
  /** Has a collider (Dressing.addColliders). Cones, barrels, benches and the like are not solid. */
  solid: boolean;
  /** Steepest ground it stands on (radians). */
  maxSlope: number;
  /** Small stuff: the low quality tier draws only some of it (never anything solid, so physics is the same). */
  detail: boolean;
  /** Variants the model has. */
  variants: number;
}

export const KIND_INFO: Readonly<Record<DressingKind, KindInfo>> = {
  floodlight: { radius: 0.6, solid: true, maxSlope: 0.45, detail: false, variants: 1 },
  flagpole: { radius: 0.35, solid: true, maxSlope: 0.45, detail: false, variants: 2 },
  bunting: { radius: 0, solid: false, maxSlope: Math.PI, detail: true, variants: 1 },
  shop: { radius: 3.3, solid: true, maxSlope: 0.22, detail: false, variants: 2 },
  monument: { radius: 4.4, solid: true, maxSlope: 0.2, detail: false, variants: 1 },
  bleachers: { radius: 3.5, solid: true, maxSlope: 0.22, detail: false, variants: 1 },
  barrier: { radius: 1.15, solid: true, maxSlope: 0.3, detail: false, variants: 1 },
  speaker: { radius: 0.8, solid: true, maxSlope: 0.3, detail: false, variants: 1 },
  bench: { radius: 1.0, solid: false, maxSlope: 0.3, detail: true, variants: 1 },
  picnicTable: { radius: 1.3, solid: false, maxSlope: 0.25, detail: true, variants: 1 },
  cone: { radius: 0.25, solid: false, maxSlope: 0.5, detail: true, variants: 1 },
  barrel: { radius: 0.35, solid: false, maxSlope: 0.45, detail: true, variants: 1 },
  deckLean: { radius: 0.6, solid: false, maxSlope: 0.6, detail: true, variants: 1 },
  arrowSign: { radius: 1.0, solid: false, maxSlope: 0.45, detail: false, variants: 2 },
  wallBoard: { radius: 0.3, solid: false, maxSlope: Math.PI, detail: true, variants: 3 },
};

/** Floodlight and flagpole heights (metres): bunting is strung at BUNTING_HEIGHT on both. */
export const FLOODLIGHT_HEIGHT = 9;
export const BUNTING_HEIGHT = 4.2;
/** Where the shop shack's bunting posts stand (model x, z: the front corners of its roof), for strings from the flags. */
export const SHOP_BUNTING_POSTS: readonly (readonly [number, number])[] = [[-2.7, 2.05], [2.7, 2.05]];

export interface DressingItem {
  /** Index in the layout's list. */
  id: number;
  kind: DressingKind;
  /** The model's foot (its y = 0) in PM: on the ground, sunk to the lowest ground under its footprint. */
  pos: Vec3;
  /** Unit vector: the model's +Y. Radial (plumb), so masts stand straight on a slope. */
  up: Vec3;
  /** Unit vector perpendicular to `up`: the model's +Z (where a lamp shines, a sign points, a shack opens). */
  forward: Vec3;
  /** Uniform scale. */
  scale: number;
  /** Two paint colours (sRGB hex), the model's "team" parts. */
  colours: [number, number];
  variant: number;
  /** Bunting only: the far pole's foot in PM (`pos` is the near pole's). */
  to?: Vec3;
  /** Footprint radius in metres (KIND_INFO radius times scale; bunting: 0). */
  radius: number;
  /** What it was put there for, for debugging: `spot 12`, `village 2`, `house 31`, `spawn 6`, `monument`. */
  at: string;
}

/** What the layout asks of the world (GameWorld answers it). */
export interface DressingWorld {
  readonly radius: number;
  readonly waterRadius: number;
  readonly spots: readonly Spot[];
  readonly villages: readonly { dir: Vec3; radius: number }[];
  readonly props: {
    readonly sets: readonly {
      readonly kind: string;
      readonly count: number;
      readonly positions: ArrayLike<number>;
      readonly ups: ArrayLike<number>;
      readonly forwards: ArrayLike<number>;
      readonly scales: ArrayLike<number>;
      readonly variants: ArrayLike<number>;
    }[];
  };
  readonly spawnPoints: readonly Vec3[];
  ground(dir: Vec3): { radius: number; land: boolean; normal: Vec3 };
  isLand(dir: Vec3): boolean;
  slope(dir: Vec3): number;
  /** The terraformed planet's landforms: their rails are kept clear of, their rim points carry masts. */
  readonly landforms?: readonly { readonly id: number; readonly centre: Vec3; readonly rim: readonly Vec3[]; readonly rails: readonly { points: Vec3[]; closed: boolean }[] }[];
  /** Where ground is poured (NaN where not). */
  readonly field?: { mayBePoured(dir: Vec3): boolean; surface(dir: Vec3): number } | null;
}

export interface DressingOptions {
  /**
   * Return true where the dressing must not stand: a circle of `radius` metres round `pm` (a PM point on the ground).
   * For the terraformed planet's concrete (the Loop, plazas, bowls), which the spots do not describe.
   */
  keepClear?: (pm: Vec3, radius: number) => boolean;
}

export interface DressingLayout {
  items: DressingItem[];
  /** The monument's foot (PM), or null when the planet had no place for it. */
  monument: Vec3 | null;
  /** Milliseconds the layout took. */
  ms: number;
}

/** Metres every item keeps from a pad's flat top (rails, coping and boxes all stand on it). */
export const RAIL_CLEAR = 2;
/** Metres an item's footprint keeps from a spawn point. */
export const SPAWN_CLEAR = 3;
/** Metres between two items' footprints. */
const ITEM_GAP = 0.4;
/** The lane is the pad and skirt widened to this on each side (at least RAIL_CLEAR off the flat top). */
const SIDE = Math.max(SPOT_SKIRT, RAIL_CLEAR);
/** The most a footprint's ground may rise across it (metres): the models reach about this far below their foot. */
const MAX_BURY = 0.6;
/** The monument's plinth reaches deeper. */
const MONUMENT_BURY = 1.2;
/** The whole footprint stands this far above the sea's surface. */
const ABOVE_WATER = 0.2;

/** Kinds that get the full treatment: two masts, corner flags, bunting, often bleachers. */
const ARENA: ReadonlySet<SpotKind> = new Set(['quarter', 'spine', 'funbox', 'pyramid', 'miniramp', 'bigQuarter']);
/** The big ones: bleachers and a speaker stack too. */
const BIG: ReadonlySet<SpotKind> = new Set(['funbox', 'pyramid', 'miniramp', 'bigQuarter']);

/** Clearance radius of solid props in model units (times the prop's scale): a mast never stands in a crown. */
const PROP_CLEAR: Readonly<Record<string, number>> = {
  conifer: 0.42,
  broadleaf: 0.4,
  jungle: 0.42,
  palm: 0.3,
  cactus: 0.3,
  rock: 0.55,
  bush: 0.3,
  house: 0.75,
  tower: 0.75,
};

/**
 * Half-widths of the house models' walls in model units, by variant (cottage, long house, town house: the `w` of
 * houseVariant in src/render/propGeometry.ts). Boards are hung on, and decks leant against, the side walls (±x).
 */
const HOUSE_HALF_WIDTH = [0.36, 0.56, 0.33];

interface Obstacle {
  p: Vec3;
  r: number;
  /** Low enough to string bunting over (bushes, rocks). */
  low: boolean;
}

/** Where a point is in a spot's frame: across (x) and along (z) its heading, metres. */
export function spotLocal(spot: Spot, p: Vec3): { x: number; z: number } {
  const { right, forward } = spotAxes(spot);
  // The point carried to the pad's height along its direction: the tangent plane is close enough at these distances.
  const q = scale(normalize(p), length(spot.origin));
  const d = sub(q, spot.origin);
  return { x: dot(d, right), z: dot(d, forward) };
}

/**
 * Does a circle of `r` metres round `p` (PM) reach into the spot's keep-out: the pad, RAIL_CLEAR round its top, and the
 * run-in and run-out lanes as wide as that?
 */
export function inSpotLane(spot: Spot, p: Vec3, r: number): boolean {
  const s = SPOT_SHAPES[spot.kind];
  const { x, z } = spotLocal(spot, p);
  return Math.abs(x) < s.halfWidth + SIDE + r && z > -(s.halfLength + SIDE + s.runIn + r) && z < s.halfLength + SIDE + s.runOut + r;
}

/** The distance in metres from a point (PM) to a pad's flat top (0 inside it). */
export function padDistance(spot: Spot, p: Vec3): number {
  const s = SPOT_SHAPES[spot.kind];
  const { x, z } = spotLocal(spot, p);
  return Math.hypot(Math.max(0, Math.abs(x) - s.halfWidth), Math.max(0, Math.abs(z) - s.halfLength));
}

/** The world's solid props (and bushes) as circles in PM, for keeping masts out of trees and houses. */
function propObstacles(world: DressingWorld): Obstacle[] {
  const R = world.radius;
  const out: Obstacle[] = [];
  for (const set of world.props.sets) {
    const k = PROP_CLEAR[set.kind];
    if (!k) continue;
    for (let i = 0; i < set.count; i++) {
      const p: Vec3 = [set.positions[i * 3] * R, set.positions[i * 3 + 1] * R, set.positions[i * 3 + 2] * R];
      out.push({ p, r: k * set.scales[i] * R, low: set.kind === 'bush' || set.kind === 'rock' });
    }
  }
  return out;
}

/** The ground's tilt (radians) from its normal and the direction it is under. */
function slopeOf(normal: Vec3, dir: Vec3): number {
  return Math.acos(Math.min(1, dot(normal, dir)));
}

/**
 * Things on the planet bucketed by where they are (cells of GRID_CELL metres in PM), so the layout asks only the
 * neighbourhood of a candidate: a planet has ~900 trees and houses and the layout tries thousands of places.
 */
const GRID_CELL = 10;
class Grid<T> {
  private readonly cells = new Map<number, T[]>();
  private static key(ix: number, iy: number, iz: number): number {
    return ((ix + 512) * 1024 + (iy + 512)) * 1024 + (iz + 512);
  }
  add(p: Vec3, value: T): void {
    const k = Grid.key(Math.floor(p[0] / GRID_CELL), Math.floor(p[1] / GRID_CELL), Math.floor(p[2] / GRID_CELL));
    const list = this.cells.get(k);
    if (list) list.push(value);
    else this.cells.set(k, [value]);
  }
  /** Does any value within one cell of `p` pass `test`? Reaches GRID_CELL metres at least. */
  some(p: Vec3, test: (v: T) => boolean): boolean {
    const ix = Math.floor(p[0] / GRID_CELL);
    const iy = Math.floor(p[1] / GRID_CELL);
    const iz = Math.floor(p[2] / GRID_CELL);
    for (let x = ix - 1; x <= ix + 1; x++) {
      for (let y = iy - 1; y <= iy + 1; y++) {
        for (let z = iz - 1; z <= iz + 1; z++) {
          const list = this.cells.get(Grid.key(x, y, z));
          if (list) for (const v of list) if (test(v)) return true;
        }
      }
    }
    return false;
  }
}

/** Evenly spread directions (a Fibonacci sphere): the monument's candidates. */
function fibonacciDirs(n: number): Vec3[] {
  const out: Vec3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const a = golden * i;
    out.push([Math.cos(a) * r, y, Math.sin(a) * r]);
  }
  return out;
}

/** The tangent at `dir` nearest to `t` (t with its radial part taken out), or any tangent. */
function tangentOf(dir: Vec3, t: Vec3): Vec3 {
  const f = sub(t, scale(dir, dot(t, dir)));
  const l = length(f);
  if (l > 1e-9) return scale(f, 1 / l);
  return normalize(cross(dir, Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
}

/** Lays out the planet's dressing. Deterministic in the world and the seed. */
export function layoutDressing(world: DressingWorld, seed: number, options: DressingOptions = {}): DressingLayout {
  const t0 = performance.now();
  const R = world.radius;
  const rng = new Rng(mixSeed(seed, 0xd2e55));
  const items: DressingItem[] = [];
  const props = propObstacles(world);
  const team = () => TEAM_PAIRS[Math.floor(rng.next() * TEAM_PAIRS.length)];

  /** Is a circle of `r` metres round the direction `dir` free of lanes, spawn points, items, props and keepClear? */
  // Everything `clear` tests against, as points on the sphere of radius R (chords: a chord is never longer than its
  // arc, so a chord test keeps at least the distance asked for along the ground).
  const spawnPts = world.spawnPoints.map((d) => scale(normalize(d), R));
  const spotReach = world.spots.map((spot) => {
    const s = SPOT_SHAPES[spot.kind];
    return Math.hypot(s.halfWidth, s.halfLength) + SIDE + Math.max(s.runIn, s.runOut) + 1;
  });
  const footed = new Grid<{ x: number; y: number; z: number; r: number }>();
  const solidProps = new Grid<Obstacle>();
  for (const o of props) solidProps.add(o.p, o);
  // The landforms' rails, as points no more than half a metre apart.
  const landformRails = new Grid<Vec3>();
  for (const lf of world.landforms ?? []) {
    for (const rail of lf.rails) {
      const n = rail.points.length;
      for (let i = 0; i < (rail.closed ? n : n - 1); i++) {
        const a = rail.points[i];
        const b = rail.points[(i + 1) % n];
        const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 0.5));
        for (let k = 0; k < steps; k++) {
          const q = add(scale(a, 1 - k / steps), scale(b, k / steps));
          landformRails.add(q, q);
        }
      }
      if (!rail.closed && n) landformRails.add(rail.points[n - 1], rail.points[n - 1]);
    }
  }
  const near = (p: Vec3, x: number, y: number, z: number, d: number): boolean => {
    const dx = p[0] - x;
    const dy = p[1] - y;
    const dz = p[2] - z;
    return dx * dx + dy * dy + dz * dz < d * d;
  };

  /** Is a circle of `r` metres round the direction `dir` free of lanes, spawn points, items, props and keepClear? */
  const clear = (dir: Vec3, r: number, opts: { props?: boolean; items?: boolean } = {}): boolean => {
    const p = scale(dir, R);
    for (const q of spawnPts) if (near(p, q[0], q[1], q[2], r + SPAWN_CLEAR)) return false;
    for (let i = 0; i < world.spots.length; i++) {
      const spot = world.spots[i];
      const reach = spotReach[i] + r;
      const dx = dir[0] - spot.dir[0];
      const dy = dir[1] - spot.dir[1];
      const dz = dir[2] - spot.dir[2];
      if ((dx * dx + dy * dy + dz * dz) * R * R > reach * reach) continue;
      if (inSpotLane(spot, dir, r)) return false;
    }
    // Poured ground (the landforms: the Loop, plazas, bowls, links) is skated over; their rails are kept clear of
    // as the pieces' are.
    if (world.field?.mayBePoured(dir) && !Number.isNaN(world.field.surface(dir))) return false;
    if (landformRails.some(p, (q) => near(p, q[0], q[1], q[2], r + RAIL_CLEAR))) return false;
    if (opts.items !== false) {
      if (footed.some(p, (f) => near(p, f.x, f.y, f.z, r + f.r + ITEM_GAP))) return false;
    }
    if (opts.props !== false) {
      if (solidProps.some(p, (o) => near(p, o.p[0], o.p[1], o.p[2], r + o.r))) return false;
    }
    return true;
  };

  /**
   * Seats a footprint of `r` metres at `dir`: the lowest ground under it (so nothing floats on a slope), or null when
   * any of it is in the sea, too steep, or kept clear.
   */
  const seat = (dir: Vec3, r: number, maxSlope: number, maxBury = MAX_BURY): number | null => {
    const g = world.ground(dir);
    if (!g.land || slopeOf(g.normal, dir) > maxSlope) return null;
    let low = g.radius;
    let high = g.radius;
    if (r > 0.3) {
      const t = tangentOf(dir, [0, 1, 0]);
      for (let k = 0; k < 6; k++) {
        const at = add(dir, scale(turnTangent(dir, t, (k / 6) * Math.PI * 2), (r * 0.85) / R));
        const gk = world.ground(at);
        if (!gk.land) return null;
        low = Math.min(low, gk.radius);
        high = Math.max(high, gk.radius);
      }
    }
    // Seated at its lowest ground, the uphill side is buried: no deeper than the models' foundations reach.
    if (high - low > maxBury) return null;
    if (low < world.waterRadius + ABOVE_WATER) return null;
    if (options.keepClear?.(scale(dir, low), r)) return null;
    return low;
  };

  interface Want {
    variant?: number;
    colours?: readonly [number, number];
    scale?: number;
    at: string;
    /** Skip the prop check (a board on a house's wall). */
    props?: boolean;
    /** Sink into the ground (metres) below the seated height. */
    sink?: number;
    /** How much of its foot may be buried uphill (metres; MAX_BURY by default). */
    bury?: number;
  }

  /** Places one item at `p` (any point along the direction), facing the tangent nearest `forward`. */
  const put = (kind: DressingKind, p: Vec3, forward: Vec3, want: Want): DressingItem | null => {
    const info = KIND_INFO[kind];
    const dir = normalize(p);
    const s = want.scale ?? 1;
    const r = info.radius * s;
    if (!clear(dir, r, { props: want.props })) return null;
    const ground = seat(dir, r, info.maxSlope, want.bury);
    if (ground === null) return null;
    const item: DressingItem = {
      id: items.length,
      kind,
      pos: scale(dir, ground - (want.sink ?? 0.02)),
      up: dir,
      forward: tangentOf(dir, forward),
      scale: s,
      colours: [...(want.colours ?? team())] as [number, number],
      variant: want.variant ?? 0,
      radius: r,
      at: want.at,
    };
    items.push(item);
    footed.add(scale(dir, R), { x: dir[0] * R, y: dir[1] * R, z: dir[2] * R, r });
    return item;
  };

  /** What bunting ties between: a foot and its up. */
  type Anchor = { pos: Vec3; up: Vec3 };

  /** Would a string between two feet cross no lane (of `spots`) and no house or tree? */
  const trackClear = (a: Vec3, b: Vec3, spots: readonly Spot[]): boolean => {
    for (let k = 1; k < 8; k++) {
      const q = normalize(add(scale(a, 1 - k / 8), scale(b, k / 8)));
      // Never over water: graded ground can dip a pond between two masts.
      if (!world.isLand(q)) return false;
      for (const spot of spots) {
        // Near enough to matter (a chord of 30 m), then the lane itself.
        const dx = spot.dir[0] - q[0];
        const dy = spot.dir[1] - q[1];
        const dz = spot.dir[2] - q[2];
        if ((dx * dx + dy * dy + dz * dz) * R * R < 900 && inSpotLane(spot, q, 0.3)) return false;
      }
      const qp = scale(q, R);
      if (solidProps.some(qp, (o) => !o.low && near(qp, o.p[0], o.p[1], o.p[2], o.r + 0.3))) return false;
    }
    return true;
  };

  /** Tries the candidates in order; the first that fits wins. */
  const putFirst = (kind: DressingKind, candidates: [Vec3, Vec3][], want: Want): DressingItem | null => {
    for (const [p, f] of candidates) {
      const it = put(kind, p, f, want);
      if (it) return it;
    }
    return null;
  };

  /**
   * Strings bunting between two poles' feet (or any anchor whose foot is BUNTING_HEIGHT under where the string ties
   * on), if nothing (a lane, a house, a tree) stands under the string. Whether it did.
   */
  const string = (a: Anchor | null, b: Anchor | null, at: string): boolean => {
    if (!a || !b) return false;
    const span = length(sub(a.pos, b.pos));
    if (span < 3 || span > 16) return false;
    if (!trackClear(a.pos, b.pos, world.spots)) return false;
    items.push({
      id: items.length,
      kind: 'bunting',
      pos: a.pos,
      up: a.up,
      forward: tangentOf(a.up, sub(b.pos, a.pos)),
      scale: 1,
      colours: [PAINT.pink, PAINT.yellow],
      variant: 0,
      to: b.pos,
      radius: 0,
      at,
    });
    return true;
  };

  // ---- The monument: on the highest flat ground, away from the villages ---------------------------------------
  let monument: Vec3 | null = null;
  {
    const info = KIND_INFO.monument;
    let best: { dir: Vec3; ground: number } | null = null;
    const candidates = fibonacciDirs(1000);
    // Level ground first; on a planet with none, a gentle slope (the plinth goes a metre into the hill).
    for (const maxSlope of [0.12, 0.2]) {
      for (const d of candidates) {
        const gd = world.ground(d);
        if (!gd.land || slopeOf(gd.normal, d) > maxSlope) continue;
        if (world.villages.some((v) => arcMetres(v.dir, d, R) < v.radius + 10)) continue;
        const g = gd.radius;
        if (best && g <= best.ground) continue;
        if (!clear(d, info.radius + 1.5)) continue;
        if (seat(d, info.radius + 1, info.maxSlope, MONUMENT_BURY) === null) continue;
        best = { dir: d, ground: g };
      }
      if (best) break;
    }
    if (best) {
      // It faces the nearest village: that is where most people come from.
      let face: Vec3 | null = null;
      let near = Infinity;
      for (const v of world.villages) {
        const m = arcMetres(v.dir, best.dir, R);
        if (m < near) {
          near = m;
          face = tangentToward(best.dir, v.dir);
        }
      }
      const it = put('monument', best.dir, face ?? [0, 1, 0], { at: 'monument', colours: [PAINT.pink, PAINT.cyan], sink: 0.4, bury: MONUMENT_BURY });
      monument = it ? it.pos : null;
    }
  }

  // ---- Villages: the shop shack, flags round the square, a sign to the monument --------------------------------
  world.villages.forEach((v, vi) => {
    const at = `village ${vi}`;
    const colours = TEAM_PAIRS[(vi * 3 + (seed % 5)) % TEAM_PAIRS.length];
    const toAny = tangentOf(v.dir, [0, 1, 0]);
    const start = rng.next() * Math.PI * 2;
    const ring = (frac: number, angle: number): Vec3 => {
      const out = turnTangent(v.dir, toAny, angle);
      return normalize(add(v.dir, scale(out, (v.radius * frac) / R)));
    };

    // The shack faces the square, on the edge of the built-up area.
    let shop: DressingItem | null = null;
    for (const frac of [0.6, 0.75, 0.9, 1.05, 1.25, 1.45, 1.7]) {
      for (let k = 0; k < 16 && !shop; k++) {
        const p = ring(frac, start + (k / 16) * Math.PI * 2);
        shop = put('shop', p, tangentToward(p, v.dir) ?? toAny, { at, colours, variant: vi % 2, sink: 0.25 });
      }
      if (shop) break;
    }
    if (shop) {
      // Round the shack: a table and a bench out front, barrels and cones by its sides.
      const f = shop.forward;
      const rt = normalize(cross(shop.up, f));
      const off = (x: number, z: number): Vec3 => add(shop!.pos, add(scale(rt, x), scale(f, z)));
      putFirst('picnicTable', [[off(2.2, 5.2), rt], [off(-2.2, 5.2), rt], [off(0, 6.4), rt]], { at });
      putFirst('bench', [[off(-4.6, 2.2), rt], [off(4.6, 2.2), scale(rt, -1)], [off(-3.2, 6.6), f]], { at, colours });
      putFirst('barrel', [[off(4.4, -0.8), f], [off(-4.4, -0.8), f]], { at });
      putFirst('barrel', [[off(4.5, 0.1), f], [off(-4.5, 0.1), f]], { at });
      putFirst('cone', [[off(-4.3, 3.5), f], [off(4.3, 3.6), f]], { at, colours: [PAINT.orange, PAINT.white] });
    }

    // Three tall flags in the village's colours with bunting strung between them. Houses crowd a square, so the flags
    // are chosen with the strings: every spot round the village where a flag could stand (and the posts on the shop's
    // roof), the pairs whose string no house or lane would cut, and of those the triangle (or else the chain of two)
    // nearest the square.
    const fInfo = KIND_INFO.flagpole;
    interface Node {
      p: Vec3;
      frac: number;
      post: Anchor | null;
    }
    const nodes: Node[] = [];
    for (const frac of [0.28, 0.46, 0.64, 0.82, 1.0, 1.18]) {
      for (let k = 0; k < 10; k++) {
        const dir = ring(frac, start + Math.PI / 3 + (k / 10) * Math.PI * 2 + frac * 0.9);
        // The ground under its middle only: `put` seats it properly once chosen.
        if (clear(dir, fInfo.radius) && seat(dir, 0, fInfo.maxSlope) !== null) nodes.push({ p: scale(dir, R), frac, post: null });
      }
    }
    if (shop) {
      const sf = shop.forward;
      const sr = normalize(cross(shop.up, sf));
      for (const [x, z] of SHOP_BUNTING_POSTS) {
        const pos = add(shop.pos, add(scale(sr, x), scale(sf, z)));
        nodes.push({ p: pos, frac: 0.7, post: { pos, up: normalize(pos) } });
      }
    }
    const nearSpots = world.spots.filter((spot) => arcMetres(spot.dir, v.dir, R) < v.radius * 1.4 + 40);
    const n = nodes.length;
    // Edges found as asked (-1: not looked at yet): the inner rings are searched first, and a triangle there ends it.
    const edge = new Int8Array(n * n).fill(-1);
    const span = new Float32Array(n * n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) span[i * n + j] = span[j * n + i] = length(sub(nodes[i].p, nodes[j].p));
    }
    const linked = (i: number, j: number): boolean => {
      const k = i * n + j;
      if (edge[k] < 0) {
        const d = span[k];
        const ok = !(nodes[i].post && nodes[j].post) && d >= 6 && d <= 14 && trackClear(nodes[i].p, nodes[j].p, nearSpots);
        edge[k] = edge[j * n + i] = ok ? 1 : 0;
      }
      return edge[k] === 1;
    };
    // The best: most strings, then nearest the square (posts count as on its edge); flags at least 6 m apart.
    let best: number[] = [];
    for (const limit of [0.7, Infinity]) {
      const inner = nodes.map((_, i) => i).filter((i) => nodes[i].frac <= limit);
      const links = inner.map((i) => inner.filter((j) => j !== i && linked(i, j)));
      let bestScore = -Infinity;
      inner.forEach((b, bi) => {
        for (const a of links[bi]) {
          for (const c of links[bi]) {
            if (c <= a || span[a * n + c] < 6) continue;
            const posts = Number(!!nodes[a].post) + Number(!!nodes[b].post) + Number(!!nodes[c].post);
            if (posts > 1) continue;
            const closed = linked(a, c);
            const score = (closed ? 30 : 20) - (nodes[a].frac + nodes[b].frac + nodes[c].frac);
            if (score > bestScore) {
              bestScore = score;
              best = closed ? [a, b, c, a] : [a, b, c];
            }
          }
        }
      });
      if (best.length === 4) break;
    }
    if (best.length) {
      const anchor = new Map<number, Anchor | null>();
      for (const i of best) {
        if (anchor.has(i)) continue;
        anchor.set(i, nodes[i].post ?? put('flagpole', nodes[i].p, toAny, { at, colours, variant: 0 }));
      }
      // The flag at a string's start: bunting items stand on a pole (a post on the shop is only ever the far end).
      for (let k = 0; k + 1 < best.length; k++) {
        const a = anchor.get(best[k]) ?? null;
        const b = anchor.get(best[k + 1]) ?? null;
        if (nodes[best[k]].post) string(b, a, at);
        else string(a, b, at);
      }
    } else {
      // Nowhere to string: three flags round the square anyway, the village's colours.
      for (let k = 0; k < 3; k++) {
        let placed = false;
        for (const frac of [0.3, 0.5, 0.75, 1.0, 1.2]) {
          for (const da of [0, 0.4, -0.4]) {
            placed = !!put('flagpole', ring(frac, start + Math.PI / 3 + (k / 3) * Math.PI * 2 + da), toAny, { at, colours, variant: 0 });
            if (placed) break;
          }
          if (placed) break;
        }
      }
    }

    // A sign on the way out, pointing at the monument.
    if (monument) {
      const m = normalize(monument);
      const out = tangentToward(v.dir, m) ?? toAny;
      for (const frac of [1.1, 1.3, 1.5, 0.9]) {
        const p = normalize(add(v.dir, scale(out, (v.radius * frac) / R)));
        if (put('arrowSign', p, tangentToward(p, m) ?? out, { at, variant: 1, colours: [PAINT.pink, PAINT.white] })) break;
      }
    }
  });

  // ---- Landforms: floodlights and flags on the rim points a plaza or a bowl leaves for them -------------------
  for (const lf of world.landforms ?? []) {
    const n = lf.rim.length;
    if (!n) continue;
    const at = `landform ${lf.id}`;
    const pair = team();
    // Masts on every other of up to eight points spread round the rim, flags between, bunting from each mast on.
    const picks = Math.min(8, n);
    let last: DressingItem | null = null;
    for (let k = 0; k < picks; k++) {
      const p = scale(lf.rim[Math.floor((k * n) / picks)], R);
      const face = tangentToward(normalize(p), lf.centre) ?? [0, 1, 0];
      const it = k % 2 === 0 ? put('floodlight', p, face, { at }) : put('flagpole', p, face, { at, colours: pair, variant: 1 });
      if (k % 2 === 1) string(last, it, at);
      last = it;
    }
  }

  // ---- Spots: masts, corner flags, bunting, bleachers, the odd cone -------------------------------------------
  for (const spot of world.spots) {
    const s = SPOT_SHAPES[spot.kind];
    const { right, forward } = spotAxes(spot);
    const at = `spot ${spot.id}`;
    const local = (x: number, z: number): Vec3 => add(spot.origin, add(scale(right, x), scale(forward, z)));
    const toSpot = (p: Vec3): Vec3 => tangentToward(normalize(p), spot.dir) ?? forward;
    const edge = s.halfWidth + SIDE;
    const pair = team();

    if (ARENA.has(spot.kind)) {
      const side = rng.next() < 0.5 ? 1 : -1;
      const big = BIG.has(spot.kind) || spot.village >= 0;
      if (big) {
        // Bleachers on one long side, facing the piece.
        const b = KIND_INFO.bleachers.radius;
        for (const sd of [side, -side]) {
          if (put('bleachers', local(sd * (edge + b + 0.2), 0), scale(right, -sd), { at, colours: pair, sink: 0.2 })) break;
        }
      }
      // Two masts on opposite corners, two flags on the others, bunting along each long side.
      const z = s.halfLength * 0.75 + 0.5;
      const mastAt = (sx: number, sz: number): [Vec3, Vec3][] =>
        [0.9, 1.6, 2.6, 4].map((dx) => {
          const p = local(sx * (edge + dx), sz * z);
          return [p, toSpot(p)];
        });
      const m1 = putFirst('floodlight', mastAt(side, 1), { at });
      const m2 = putFirst('floodlight', mastAt(-side, -1), { at });
      const f1 = putFirst('flagpole', mastAt(side, -1), { at, colours: pair, variant: 1 });
      const f2 = putFirst('flagpole', mastAt(-side, 1), { at, colours: pair, variant: 1 });
      string(m1, f1, at);
      string(m2, f2, at);
      if (big) {
        // A speaker stack by the bleachers' end, and barriers along the run-in.
        putFirst('speaker', [[local(side * (edge + 1.2), -s.halfLength - 1.2), forward], [local(-side * (edge + 1.2), s.halfLength + 1.2), forward]], { at });
      }
      if (s.runIn >= 6) {
        for (const sd of [1, -1]) {
          putFirst('barrier', [[local(sd * (edge + 1.4), -(s.halfLength + SIDE + s.runIn * 0.55)), forward]], { at, colours: [PAINT.red, PAINT.white] });
        }
      }
    } else if (rng.next() < 0.6) {
      // A small piece: one mast at its side, now and then a flag down the side with bunting to it, or a bench.
      const side = rng.next() < 0.5 ? 1 : -1;
      const z = Math.max(2.5, s.halfLength * 0.7);
      const at1 = (sd: number, sz: number, dx: number): [Vec3, Vec3] => {
        const p = local(sd * (edge + dx), sz * z);
        return [p, toSpot(p)];
      };
      const mast = putFirst('floodlight', [at1(side, 1, 1), at1(side, 1, 2), at1(-side, 1, 1), at1(-side, 1, 2)], { at });
      if (mast && rng.next() < 0.45) {
        const sd = Math.sign(spotLocal(spot, mast.pos).x) || side;
        string(mast, putFirst('flagpole', [at1(sd, -1, 1), at1(sd, -1, 1.8)], { at, colours: pair, variant: 1 }), at);
      } else if (rng.next() < 0.4) {
        const q = local(-side * (edge + 1.6), s.halfLength * 0.3);
        put('bench', q, scale(right, side), { at, colours: pair });
      }
    }
    // Cones and a barrel off a corner, outside the lane.
    if (rng.next() < 0.45) {
      const sx = rng.next() < 0.5 ? 1 : -1;
      const sz = rng.next() < 0.5 ? 1 : -1;
      const n = 2 + Math.floor(rng.next() * 2);
      for (let k = 0; k < n; k++) {
        put('cone', local(sx * (edge + 0.6 + k * 0.7), sz * (s.halfLength + 0.4 * k)), forward, { at, colours: [PAINT.orange, PAINT.white], scale: 0.9 + rng.next() * 0.25 });
      }
    }
    if (rng.next() < 0.3) {
      const sx = rng.next() < 0.5 ? 1 : -1;
      put('barrel', local(sx * (edge + 1.1), -s.halfLength * 0.4), forward, { at, colours: team() });
    }
  }

  // ---- Houses: a painted board on one side wall, decks leant on the other --------------------------------------
  for (const set of world.props.sets) {
    if (set.kind !== 'house') continue;
    for (let i = 0; i < set.count; i++) {
      const roll = rng.next();
      const which = rng.next() < 0.5 ? 1 : -1;
      if (roll > 0.75) continue;
      const pos: Vec3 = [set.positions[i * 3] * R, set.positions[i * 3 + 1] * R, set.positions[i * 3 + 2] * R];
      const up: Vec3 = [set.ups[i * 3], set.ups[i * 3 + 1], set.ups[i * 3 + 2]];
      const fwd: Vec3 = [set.forwards[i * 3], set.forwards[i * 3 + 1], set.forwards[i * 3 + 2]];
      const rt = normalize(cross(up, fwd));
      const sc = set.scales[i] * R;
      const w = (HOUSE_HALF_WIDTH[set.variants[i]] ?? HOUSE_HALF_WIDTH[0]) * sc;
      const at = `house ${i}`;
      if (roll < 0.5) {
        // Hung on the wall, a little toward the back (the side windows are in the middle).
        const p = add(pos, add(scale(rt, which * (w + 0.03)), scale(fwd, -0.13 * sc)));
        putWallBoard(p, scale(rt, which), at);
      }
      if (roll > 0.3) {
        const p = add(pos, add(scale(rt, -which * (w + 0.35)), scale(fwd, 0.05 * sc)));
        put('deckLean', p, scale(rt, -which), { at, props: false, colours: team() });
      }
    }
  }

  /** A board on a wall: not seated on the ground (it hangs), but kept to the same rules as everything else. */
  function putWallBoard(p: Vec3, facing: Vec3, at: string): void {
    const dir = normalize(p);
    if (!clear(dir, KIND_INFO.wallBoard.radius, { props: false })) return;
    const g = world.ground(dir);
    if (!g.land || g.radius < world.waterRadius + ABOVE_WATER) return;
    if (options.keepClear?.(scale(dir, g.radius), KIND_INFO.wallBoard.radius)) return;
    items.push({
      id: items.length,
      kind: 'wallBoard',
      pos: scale(dir, Math.min(g.radius, length(p))),
      up: dir,
      forward: tangentOf(dir, facing),
      scale: 1,
      colours: [...team()] as [number, number],
      variant: Math.floor(rng.next() * KIND_INFO.wallBoard.variants),
      radius: KIND_INFO.wallBoard.radius,
      at,
    });
  }

  // ---- Signs by the spawn points, pointing at the nearest spot ------------------------------------------------
  world.spawnPoints.forEach((sp, i) => {
    if (i % 3 !== 0 || world.spots.length === 0) return;
    let nearest = world.spots[0];
    let best = Infinity;
    for (const spot of world.spots) {
      const m = arcMetres(sp, spot.dir, R);
      if (m < best) {
        best = m;
        nearest = spot;
      }
    }
    const toward = tangentToward(sp, nearest.dir);
    if (!toward) return;
    // Beside the way to the spot, not on it: off to the left or right of the line.
    for (const a of [Math.PI / 2, -Math.PI / 2, Math.PI / 3, -Math.PI / 3, (2 * Math.PI) / 3, (-2 * Math.PI) / 3]) {
      const p = normalize(add(sp, scale(turnTangent(sp, toward, a), (SPAWN_CLEAR + 1.6) / R)));
      const f = tangentToward(p, nearest.dir) ?? toward;
      if (put('arrowSign', p, f, { at: `spawn ${i}`, variant: 0, colours: [PAINT.cyan, PAINT.ink] })) break;
    }
  });

  return { items, monument, ms: performance.now() - t0 };
}
