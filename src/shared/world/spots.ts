/**
 * Skate spots: where the rails, ledges, kickers, quarter pipes and funboxes stand. Part of the shared world (every
 * client and the room lay out the same spots from the same seed), so this is pure data: a spot is a direction, a
 * heading and the height of the concrete pad it stands on. The pieces themselves (models, colliders, rails) are the
 * client's (`src/world/spotPieces.ts`), and must fit the pad sizes given here.
 *
 * Spots go on dry, flat enough mainland, clear of trees and houses, with clear ground before and after them along
 * their heading. Big pieces gather in the fields round the villages; the rest come in short lines of one to three
 * pieces along a great circle, so one run links two or three of them.
 */
import { Rng, mixSeed } from '../../core/rng';
import type { PropPlacement } from '../../planet/props';
import { add, cross, dot, moveAlong, normalize, scale, sub, turnTangent, type Vec3 } from '../math';

export type SpotKind =
  | 'rail'
  | 'ledge'
  | 'rainbow'
  | 'curvedLedge'
  | 'manual'
  | 'kicker'
  | 'rollers'
  | 'quarter'
  | 'spine'
  | 'funbox'
  | 'pyramid'
  | 'miniramp'
  | 'bigQuarter';

export interface SpotShape {
  /** Half-extents of the pad's flat top in metres: across the heading (local x) and along it (local z). */
  halfWidth: number;
  halfLength: number;
  /** The most ground relief (metres, top to bottom under the flat top) the pad may stand over. */
  maxRelief: number;
  /** Clear ground wanted before (approach) and after (landing) the pad along the heading, metres. */
  runIn: number;
  runOut: number;
  /** The steepest the pad may lean (radians): ramps and boxes stand nearly level, rails may run downhill. */
  maxTilt: number;
}

/** Pad sizes: each piece's footprint plus about a metre of concrete round it (see spotPieces.ts for the pieces). */
export const SPOT_SHAPES: Readonly<Record<SpotKind, SpotShape>> = {
  rail: { halfWidth: 1.2, halfLength: 3.6, maxRelief: 0.35, runIn: 5, runOut: 4, maxTilt: 0.2 },
  ledge: { halfWidth: 1.4, halfLength: 5.0, maxRelief: 0.35, runIn: 5, runOut: 4, maxTilt: 0.18 },
  rainbow: { halfWidth: 1.2, halfLength: 4.0, maxRelief: 0.35, runIn: 5, runOut: 4, maxTilt: 0.12 },
  curvedLedge: { halfWidth: 2.0, halfLength: 4.2, maxRelief: 0.35, runIn: 5, runOut: 4, maxTilt: 0.15 },
  manual: { halfWidth: 1.8, halfLength: 3.0, maxRelief: 0.35, runIn: 5, runOut: 3, maxTilt: 0.15 },
  kicker: { halfWidth: 1.8, halfLength: 1.8, maxRelief: 0.3, runIn: 6, runOut: 7, maxTilt: 0.13 },
  rollers: { halfWidth: 3.0, halfLength: 2.9, maxRelief: 0.35, runIn: 5, runOut: 4, maxTilt: 0.14 },
  quarter: { halfWidth: 4.0, halfLength: 2.6, maxRelief: 0.4, runIn: 7, runOut: 0.5, maxTilt: 0.12 },
  spine: { halfWidth: 4.0, halfLength: 2.5, maxRelief: 0.4, runIn: 6, runOut: 6, maxTilt: 0.12 },
  funbox: { halfWidth: 2.5, halfLength: 6.4, maxRelief: 0.5, runIn: 5, runOut: 5, maxTilt: 0.12 },
  pyramid: { halfWidth: 4.3, halfLength: 4.3, maxRelief: 0.5, runIn: 5, runOut: 5, maxTilt: 0.12 },
  miniramp: { halfWidth: 4.5, halfLength: 6.5, maxRelief: 0.55, runIn: 1, runOut: 1, maxTilt: 0.08 },
  bigQuarter: { halfWidth: 6.0, halfLength: 3.1, maxRelief: 0.5, runIn: 8, runOut: 0.5, maxTilt: 0.08 },
};

/** The pad's sloped edge round its flat top, metres: it meets the ground a little under the surface. */
export const SPOT_SKIRT = 1.2;
/** The flat top stands this far above the highest ground under it, so no grass pokes through. */
const PAD_CLEARANCE = 0.05;

export interface Spot {
  id: number;
  kind: SpotKind;
  /** Unit direction (planet space) through the pad's centre. */
  dir: Vec3;
  /** The centre of the pad's flat top, planet metres. Pieces stand on it. */
  origin: Vec3;
  /** Unit normal of the pad's top (the piece's local +Y): close to `dir`, leaning with the land. */
  up: Vec3;
  /** Unit vector along the pad's top, perpendicular to `up`: the piece's forward, its local +Z. */
  heading: Vec3;
  /** Index into the world's villages, or -1. */
  village: number;
  /** Spots laid out as one line share this number; -1 for none. */
  line: number;
  /**
   * False for a piece standing on poured ground (a plaza's), which needs no pad of its own; true (or absent) for a
   * free-standing spot on its pad.
   */
  pad?: boolean;
  /** The landform it stands on (index into `world.landforms`), when it stands on one. */
  landform?: number;
}

/** What the layout asks of the world (GameWorld answers it). */
export interface SpotWorld {
  readonly radius: number;
  readonly waterRadius: number;
  readonly props: PropPlacement;
  readonly villages: readonly { dir: Vec3; radius: number }[];
  readonly mainlandShare: number;
  groundRadius(dir: Vec3): number;
  onMainland(dir: Vec3): boolean;
  randomDrySpot(rng: Rng, avoid: readonly Vec3[], minMetres: number): Vec3;
}

const LAYOUT = {
  /** Mainland square metres per spot: one about every 25 m. */
  areaPerSpot: 650,
  minSpots: 10,
  maxSpots: 70,
  lineTries: 1500,
  /** Free ground between two pads' outer edges, metres. */
  spacing: 2.5,
  /** Grid step of the ground samples under a pad, metres. */
  sampleStep: 0.9,
  /** The skirt is at most this steep (rise over its width). */
  maxSkirtRise: 0.6,
  /** Trees and rocks one spot may clear from its pad and lane. */
  maxCleared: 14,
  /** The whole pad stands at least this far above the water. */
  aboveWater: 0.25,
};

/** Lines: small pieces, then sometimes a quarter pipe or spine to turn round at. */
const LINE_KINDS: readonly SpotKind[] = ['rail', 'ledge', 'rainbow', 'curvedLedge', 'manual', 'kicker', 'rollers'];
const LINE_ENDS: readonly SpotKind[] = ['quarter', 'spine'];
/** The most of the spots one kind may be (easy kinds would otherwise fill every hillside). */
const MAX_SHARE: Readonly<Record<SpotKind, number>> = {
  rail: 0.22, ledge: 0.15, rainbow: 0.12, curvedLedge: 0.12, manual: 0.12, kicker: 0.2, rollers: 0.1,
  quarter: 0.15, spine: 0.1, funbox: 0.15, pyramid: 0.1, miniramp: 0.1, bigQuarter: 0.1,
};
const VILLAGE_KINDS: readonly SpotKind[] = ['pyramid', 'miniramp', 'bigQuarter'];

/** Clearance radius of each solid prop kind, in model units (times the prop's scale): trunk plus crown, walls. */
export const SOLID_CLEAR: Partial<Record<string, number>> = {
  conifer: 0.45,
  broadleaf: 0.4,
  jungle: 0.42,
  palm: 0.35,
  cactus: 0.35,
  rock: 0.6,
  house: 0.8,
  tower: 0.75,
};

interface Solid {
  dir: Vec3;
  clear: number;
  /** Trees and rocks may be cleared to make room for a spot; houses stay. */
  movable: boolean;
  set: number;
  index: number;
  cleared: boolean;
}

/** Spots and the props cleared for them: per prop set (index into `props.sets`), the instances to remove. */
export interface SpotLayout {
  spots: Spot[];
  cleared: Map<number, number[]>;
}

/** The spot's local axes in planet space: x across, y up (the pad's normal), z along the heading. */
export function spotAxes(spot: Pick<Spot, 'up' | 'heading'>): { right: Vec3; up: Vec3; forward: Vec3 } {
  const up = spot.up;
  const forward = spot.heading;
  // x = y × z keeps the basis right-handed, as three.js's.
  return { right: normalize(cross(up, forward)), up, forward };
}

/**
 * Lays out the world's spots, and the trees and rocks cleared to make room for them (the world removes those from its
 * props). Deterministic in the world.
 */
/** Options for laying out spots on a terraformed planet: only a few free-standing "DIY" spots, clear of the concrete. */
export interface SpotOptions {
  /** At most this many spots (default: one per `areaPerSpot` of mainland, 10 to 70). */
  maxSpots?: number;
  /** The funbox and big piece by every village (default true). */
  villagePieces?: boolean;
  /** True when a spot reaching `metres` round `dir` would be in the way of something (poured ground). */
  avoid?: (dir: Vec3, metres: number) => boolean;
}

export function layoutSpots(world: SpotWorld, seed: number, options: SpotOptions = {}): SpotLayout {
  const rng = new Rng(mixSeed(seed, 0x5b07));
  const R = world.radius;
  const solids = solidsOf(world.props, R);
  const spots: Spot[] = [];
  const cleared = new Map<number, number[]>();
  const area = world.mainlandShare * 4 * Math.PI * R * R;
  let target = Math.max(LAYOUT.minSpots, Math.min(LAYOUT.maxSpots, Math.round(area / LAYOUT.areaPerSpot)));
  if (options.maxSpots !== undefined) target = Math.min(target, options.maxSpots);

  const count = (kind: SpotKind) => spots.reduce((n, sp) => n + (sp.kind === kind ? 1 : 0), 0);
  const tryPlace = (kind: SpotKind, dir: Vec3, heading: Vec3, village: number, line: number): Spot | null => {
    const sh = SPOT_SHAPES[kind];
    if (options.avoid?.(dir, Math.hypot(sh.halfWidth, sh.halfLength) + SPOT_SKIRT + Math.max(sh.runIn, sh.runOut))) return null;
    const at = seat(world, kind, dir, heading, solids, spots);
    if (!at) return null;
    const spot: Spot = { id: spots.length, kind, dir, origin: at.origin, up: at.up, heading: at.heading, village, line };
    for (const c of at.clear) {
      c.cleared = true;
      if (!cleared.has(c.set)) cleared.set(c.set, []);
      cleared.get(c.set)!.push(c.index);
    }
    spots.push(spot);
    return spot;
  };

  // Village pieces: a funbox in the fields by each village, and one more big piece; nearest the centre first.
  if (options.villagePieces !== false) world.villages.forEach((v, vi) => {
    const kinds: SpotKind[] = ['funbox', VILLAGE_KINDS[Math.floor(rng.next() * VILLAGE_KINDS.length)]];
    const start = rng.next() * Math.PI * 2;
    const toAny = normalize(cross(v.dir, Math.abs(v.dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    for (const kind of kinds) {
      let placed = false;
      for (let ring = 0.4; ring <= 2.2 && !placed; ring += 0.15) {
        const d = v.radius * ring;
        for (let k = 0; k < 16 && !placed; k++) {
          const out = turnTangent(v.dir, toAny, start + (k / 16) * Math.PI * 2);
          const at = moveAlong(v.dir, out, d / R);
          // Along the ring for boxes and ramps, facing the village for a quarter pipe.
          const radial = normalize(sub(v.dir, scale(at, dot(v.dir, at))));
          const heading = kind === 'bigQuarter' ? scale(radial, -1) : normalize(cross(at, radial));
          placed = !!tryPlace(kind, at, heading, vi, -1);
        }
      }
    }
  });

  // Lines across the rest of the land.
  let lines = 0;
  for (let t = 0; t < LAYOUT.lineTries && spots.length < target; t++) {
    const anchor = world.randomDrySpot(rng, [], 0);
    const base = normalize(cross(anchor, Math.abs(anchor[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    let heading = turnTangent(anchor, base, rng.next() * Math.PI * 2);
    const r = rng.next();
    const n = r < 0.25 ? 1 : r < 0.7 ? 2 : 3;
    let dir = anchor;
    let prev: SpotKind | null = null;
    let placedAny = false;
    for (let i = 0; i < n; i++) {
      // The kinds to try here, the rarer ones (they need flatter ground) first; none may swamp the planet.
      const last = i === n - 1 && n > 1;
      const order = shuffled(rng, last ? [...LINE_ENDS, ...LINE_KINDS] : LINE_KINDS).filter(
        (k, j, all) => all.indexOf(k) === j && count(k) <= spots.length * MAX_SHARE[k] + 1,
      );
      if (last) order.sort((x, y) => Number(LINE_ENDS.includes(y)) - Number(LINE_ENDS.includes(x)));
      let placed: SpotKind | null = null;
      for (const kind of order.slice(0, 4)) {
        let at = dir;
        let along = heading;
        if (prev) {
          const ps = SPOT_SHAPES[prev];
          const ks = SPOT_SHAPES[kind];
          const gap = ps.halfLength + SPOT_SKIRT + Math.max(ps.runOut, 2) + Math.max(ks.runIn, 2) + SPOT_SKIRT + ks.halfLength + 1.5;
          const ang = gap / R;
          at = moveAlong(dir, heading, ang);
          // The great circle's tangent at the new point (the heading carried along it).
          along = normalize(sub(scale(heading, Math.cos(ang)), scale(dir, Math.sin(ang))));
        }
        if (tryPlace(kind, at, along, -1, n > 1 ? lines : -1)) {
          placed = kind;
          dir = at;
          heading = along;
          break;
        }
      }
      if (!placed) break;
      prev = placed;
      placedAny = true;
    }
    if (placedAny) lines++;
  }
  return { spots, cleared };
}

function shuffled<T>(rng: Rng, list: readonly T[]): T[] {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function solidsOf(props: PropPlacement, R: number): Solid[] {
  const out: Solid[] = [];
  props.sets.forEach((set, si) => {
    const k = SOLID_CLEAR[set.kind];
    if (k === undefined) return;
    const movable = set.kind !== 'house' && set.kind !== 'tower';
    for (let i = 0; i < set.count; i++) {
      const p = set.positions;
      out.push({ dir: normalize([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]), clear: k * set.scales[i] * R, movable, set: si, index: i, cleared: false });
    }
  });
  return out;
}

/** Where a spot's pad goes: the centre of its top and its axes (all planet metres / unit vectors). */
interface Seat {
  origin: Vec3;
  up: Vec3;
  heading: Vec3;
  /** Trees and rocks standing on the pad or in its lane, to be cleared. */
  clear: Solid[];
}

/**
 * Checks a spot's site and seats its pad, or returns null when it does not fit: on dry mainland, clear of props
 * along its lane and of other spots, over ground that a plane (tilted at most `maxTilt`) fits to within the shape's
 * relief. The planet is hilly (half its land slopes more than 10°), so pads follow the lie of the land a little
 * instead of waiting for flat ground.
 */
function seat(world: SpotWorld, kind: SpotKind, dir: Vec3, along: Vec3, solids: readonly Solid[], spots: readonly Spot[]): Seat | null {
  const R = world.radius;
  // A tangent exactly (rounding drifts it along a line).
  const heading = normalize(sub(along, scale(dir, dot(along, dir))));
  const s = SPOT_SHAPES[kind];
  const hw = s.halfWidth + SPOT_SKIRT;
  const hl = s.halfLength + SPOT_SKIRT;
  const reach = Math.hypot(hw, hl);

  // Other spots: their pads (with skirts) stay apart.
  for (const o of spots) {
    const os = SPOT_SHAPES[o.kind];
    const oreach = Math.hypot(os.halfWidth + SPOT_SKIRT, os.halfLength + SPOT_SKIRT);
    if (dot(o.dir, dir) > Math.cos((reach + oreach + LAYOUT.spacing) / R)) return null;
  }

  const right = normalize(cross(dir, heading));
  // Props: none on the pad or in its lane (the pad's width, from the approach to the landing).
  const laneBack = hl + s.runIn;
  const laneFront = hl + s.runOut;
  const far = Math.cos((Math.hypot(hw, Math.max(laneBack, laneFront)) + 6) / R);
  const clear: Solid[] = [];
  for (const p of solids) {
    if (p.cleared || dot(p.dir, dir) < far) continue;
    const off = scale(sub(p.dir, dir), R);
    const x = dot(off, right);
    const z = dot(off, heading);
    if (Math.abs(x) < hw + p.clear && z > -laneBack - p.clear && z < laneFront + p.clear) {
      if (!p.movable || clear.length >= LAYOUT.maxCleared) return null;
      clear.push(p);
    }
  }

  // The ground, as heights over the tangent plane at the centre: a cheap look at the corners first.
  const r0 = world.groundRadius(dir);
  const o = scale(dir, r0);
  const heightAt = (x: number, z: number): number => {
    const d = normalize(add(o, add(scale(right, x), scale(heading, z))));
    const g = world.groundRadius(d);
    if (g < world.waterRadius + LAYOUT.aboveWater) return NaN;
    return dot(sub(scale(d, g), o), dir);
  };
  for (const [x, z] of [[-hw, -hl], [hw, -hl], [-hw, hl], [hw, hl]] as const) {
    if (Number.isNaN(heightAt(x, z))) return null;
    if (!world.onMainland(normalize(add(o, add(scale(right, x), scale(heading, z)))))) return null;
  }
  // Least squares plane h = a + b x + c z over the flat top's grid (symmetric grid: the sums decouple).
  const step = LAYOUT.sampleStep;
  const nx = Math.max(1, Math.ceil(s.halfWidth / step));
  const nz = Math.max(1, Math.ceil(s.halfLength / step));
  const samples: [number, number, number][] = [];
  let sh = 0, sxh = 0, szh = 0, sxx = 0, szz = 0;
  for (let i = -nx; i <= nx; i++) {
    for (let j = -nz; j <= nz; j++) {
      const x = (i / nx) * s.halfWidth;
      const z = (j / nz) * s.halfLength;
      const h = heightAt(x, z);
      if (Number.isNaN(h)) return null;
      samples.push([x, z, h]);
      sh += h;
      sxh += x * h;
      szh += z * h;
      sxx += x * x;
      szz += z * z;
    }
  }
  const b = sxh / sxx;
  const c = szh / szz;
  if (Math.hypot(b, c) > s.maxTilt) return null;
  const a = sh / samples.length;
  let hi = -Infinity;
  let lo = Infinity;
  for (const [x, z, h] of samples) {
    const res = h - (a + b * x + c * z);
    hi = Math.max(hi, res);
    lo = Math.min(lo, res);
  }
  if (hi - lo > s.maxRelief) return null;
  const top = a + hi + PAD_CLEARANCE;
  // The skirt's outer ring: not too far below (or above) the pad's edge, so the edge stays rideable.
  const ring = Math.ceil((2 * (hw + hl)) / step);
  for (let k = 0; k < ring; k++) {
    const [x, z] = rectPoint(hw, hl, k / ring);
    const h = heightAt(x, z);
    if (Number.isNaN(h) || Math.abs(top + b * x + c * z - h) > LAYOUT.maxSkirtRise) return null;
  }
  // The plane y = top + b x + c z in (right, dir, heading): its normal and its forward along the heading.
  const up = normalize(sub(dir, add(scale(right, b), scale(heading, c))));
  const forward = normalize(add(heading, scale(dir, c)));
  return { origin: add(o, scale(dir, top)), up, heading: forward, clear };
}

/** A point on the outline of a centred rectangle, `u` in 0..1 going round it. */
export function rectPoint(hw: number, hl: number, u: number): [number, number] {
  const per = 4 * (hw + hl);
  let d = (((u % 1) + 1) % 1) * per;
  if (d < 2 * hw) return [-hw + d, -hl];
  d -= 2 * hw;
  if (d < 2 * hl) return [hw, -hl + d];
  d -= 2 * hl;
  if (d < 2 * hw) return [hw - d, hl];
  d -= 2 * hw;
  return [-hw, hl - d];
}
