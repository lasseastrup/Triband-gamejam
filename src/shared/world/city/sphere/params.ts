/**
 * The numbers the planet city is planned with. Lengths are true metres along the ground at the city's level; a
 * skater, a house and a street are the same size on every planet, and only how many bands and cells there are grows
 * with the planet.
 */
import { LOT_STYLE, type LotStyle } from '../params';
import type { DistrictKind } from '../types';

export const PLANET_CITY = {
  /** The share of the planet's surface inside the outline: everything within acos(1 − 2·share) radians of the centre. */
  share: 0.75,
  /** The city's ground: this far above the sea. */
  aboveSea: 1,
};

export const SITE = {
  /** Candidate centres spread evenly over the planet, the best few judged again in full. */
  candidates: 160,
  finalists: 6,
  /** Bearings the outline is judged at (and kept at). */
  bearings: 64,
  /** The wild quarter is sampled on rings this far apart (metres), and the way home is looked for on them. */
  wildStep: 6,
  /** Beyond the outline: the shore is sea within this many metres, a gate's way out is dry from 4 to this far. */
  shoreReach: 5,
  gateReach: 14,
  /** The two main-street gates at least this far apart in bearing (degrees); 120 is the aim. */
  gateApart: 100,
  gateAim: 120,
  /** Cut and fill are sampled on a polar grid this many metres apart. */
  fillStep: 5,
};

export const SKELETON = {
  /** The Ring's centre line: this far from the centre. */
  ring: 28,
  /** Ring roads this far apart (the aim; 40 to 55 m is allowed). */
  band: 47,
  bandMin: 40,
  bandMax: 55,
  /** Primary radials from the Ring: their count (about `side` metres apart on the Ring, within these). */
  side: 34,
  minRadials: 5,
  maxRadials: 7,
  /** A cell no wider than this at its widest, and a sector split to keep it so (metres along the ring road). */
  cellMax: 75,
  /** Skeleton lines are kept as directions this far apart (metres); a cell's polygon takes every `stride`-th. */
  step: 2,
  stride: 3,
  /** The Edge Road's outer pavement this far in from the outline: a verge inland, a quay at the shore. */
  verge: 2,
  quay: 9,
  /** The shore eases from verge to quay over this many bearings (deviation, of SITE.bearings). */
  ease: 2,
  /** Lanes cut a cell this far apart (true metres): a cell under about 1.45 of it across is one block. */
  laneSpacing: 46,
};

/**
 * How grown the town looks (see organic.ts). `strength` is the one dial: 0 is the compass-and-ruler plan, 1 wild; the
 * rest are its parts at full strength (metres).
 */
export const ORGANIC = {
  strength: 0.66,
  /** The middle's move off the centre. */
  offCentre: 22,
  /** Long waves' amplitude and wavelength, and the short waves'. */
  long: 12,
  longWave: [150, 260] as [number, number],
  short: 3,
  shortWave: [55, 85] as [number, number],
  /** Middle waves: rings move apart and together band by band. */
  mid: 6,
  midWave: [90, 130] as [number, number],
  /** How far the rings follow the Edge Road's departure from its mean distance (a share, at two thirds out). */
  coast: 0.5,
  /** Primary radials' bearings off even, as a share of half their sector; splits' off even, of their part. */
  primaryJitter: 0.35,
  splitJitter: 0.3,
  /** The chance a side radial ends at a ring road instead of crossing it (a T), and the least gap (metres along the
   * ring road) between two radials meeting it from either side; nearer, the new one lines up with the old. */
  stop: 0.6,
  /** The chance a ring road's stretch is left out, two cells made one (see skeleton.ts). */
  merge: 0.7,
  /** No merged cell reaches farther than this from its middle (true metres): its chart must stay true to 4 %. */
  mergeReach: 46,
  stagger: 14,
  /** The least a patch of ground may be squeezed by the bend (real area over nominal); below, the bend is turned down. */
  squeeze: 0.3,
  /** The most it may be stretched (real area over nominal). */
  stretch: 2.2,
  /** Planets this big (level, metres) and up get the full bend; smaller ones less, by (level / fullAt)^1.5. */
  fullAt: 105,
  /** The share of side stretches (ring roads, side radials, between two junctions) laid straight, at medium and up. */
  pieces: 0.65,
};

/**
 * The neighbourhood mesh (mesh.ts): one site per neighbourhood on rings round the middle, each moved by a seeded amount
 * (scaled by ORGANIC.strength), the cells their Voronoi cells on the sphere, the streets the edges the cells share.
 * Lengths in true metres along the ground.
 */
export const MESH = {
  /** The first ring of sites this far from the middle's: the middle cell (inside the Ring) is about half as wide. */
  first: 50,
  /** Rings of sites about this far apart (allowed 34 to 58), the last about half of it in from the Edge Road. */
  spacing: 50,
  spacingMin: 34,
  spacingMax: 58,
  /** Sites along a ring about this far apart, and no fewer than `ringMin` on the first ring. */
  along: 52,
  ringMin: 5,
  /** How far a site moves at full strength, as a share of the spacing: across its ring and along it. */
  across: 0.3,
  alongJitter: 0.36,
  /** How far the middle's own site moves at full strength (metres). */
  middle: 16,
  /** Sites outside the town (not cells) on a ring this many spacings beyond the Edge Road, and one at the far pole. */
  ghost: 1.4,
  /** A cell edge shorter than this collapses into one junction; none may be within `collapseMargin` of it. */
  collapse: 9,
  collapseMargin: 1.5,
  /** No mesh junction within this of the Edge Road, no two streets meet it nearer than `edgeApart` (metres). */
  edgeGap: 6,
  edgeApart: 14,
  /** No two streets meet at a junction (or a street the Edge Road) at less than this (degrees). */
  minAngle: 55,
  /** A cell reaches no farther than this share of the planet's level from its middle, less `chartMargin` (a close
   * decision). The chart fitted to each cell (cells.ts `fittedChart`) keeps its blocks true within 4 % at this reach. */
  chartReach: 0.64,
  chartMargin: 0.02,
  /** A site too near a decision is moved this far (metres, a seeded way) and the mesh built again, at most `rounds`. */
  nudge: 2.5,
  rounds: 60,
  /** When the rebuilds end with a decision inside its margin, the mesh is planned again at these shares of the
   * strength in turn, then at none (mesh.ts, planMesh). */
  calm: [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1],
  /** A cell smaller than this inside its roads' centre lines (m²) is merged into its neighbours (its site goes), at most
   * `merges` times; none may be within `cellMargin` of it. */
  cellMin: 900,
  cellMargin: 60,
  merges: 4,
  /** The strip beyond the Edge Road out to the outline, about this deep (metres): an edge cell holds it too. */
  rim: 12,
  /** Streets bow (a share of their length) and snake at full strength; the old town more, avenues less. Never more
   * than `bowMax` metres off the straight. */
  bow: 0.03,
  snake: 0.015,
  bowMax: 3.5,
  /** Main roads (the Ring, boulevards, avenues) eased through their junctions; a turn costs this many metres per rad². */
  turnCost: 150,
  /** The avenue across town joins two ends of streets on the Edge Road at least this far apart (degrees round). */
  acrossMin: 60,
  /**
   * The avenue across town keeps its junctions this far (true metres) in from the Edge Road but at its two ends, so it
   * runs across town, not beside the Edge Road with a thin strip of lots between; where no such way is, it is given up.
   */
  acrossOff: 30,
  /** It rides like the other avenues: least radius (metres) and most turn at a junction (degrees, over 3 m). */
  acrossRadius: 10,
  acrossCorner: 12,
  /** Pairs of ends tried again for it when it does not ride; then it is given up. */
  acrossTries: 3,
  /** How many avenues (from the last) may be given up so the avenue across town can be laid. */
  acrossGive: 1,
  /** A junction on the Ring or a route is slid along its side street onto the road's curve, at most this far (metres)
   * and this share of the side street. */
  slide: 20,
  slideShare: 0.55,
  /** No junction slid nearer than this to the next along its line (or than it was, if nearer). */
  apart: 14,
  /**
   * A side street meets the main street's boulevards within this many degrees of square (its last stretch turned):
   * 30 so that over its first 3 m, where the turn eases off, it is within 35.
   */
  meet: 30,
  /** The Ring's oval: the oval fitted to its junctions held to `ringOvalFit` of its radius, plus a seeded one of
   * (a + b × strength) of it, so it is never a circle. */
  ringOvalFit: 0.04,
  ringOval: [0.05, 0.05] as [number, number],
  /** The Ring's least radius, as far as the oval goes (metres). */
  ringRadius: 18,
  /** A route leaves the Ring and meets the Edge Road at most this many degrees off square (its own way, held). */
  square: 25,
  /** The main street's boulevards lean so the Loop turns `lean` to `lean + leanSlack` degrees onto and
   * off the Ring (at least the junction angle), and the Loop's line takes those turns at `loopRadius` (metres). */
  lean: 62,
  leanSlack: 18,
  loopRadius: 15,
};
/** Lanes inside a grown cell (organic strength over 0): spacing by district at medium and up (true metres), how far each
 * cut turns off the cell's grid (degrees at full strength), its bend (a share of its length), its least angle (degrees). */
export const LANES = {
  spacing: { downtown: 60, midtown: 58, oldtown: 48, park: 58, harbour: 58, residential: 58 } as Record<DistrictKind, number>,
  wander: 22,
  kink: 0.12,
  minAngle: 55,
};

/** Cells: about one in this many is open as a whole (the park among them). */
export const OPEN_CELLS = 6;

/**
 * Lots on the planet: round one's styles, the downtown and midtown ones narrower and shallower, because a
 * neighbourhood here is a block or two between ring roads 40 to 55 m apart and a row goes round every front of it.
 */
export const PLANET_LOTS: Record<DistrictKind, LotStyle> = {
  ...LOT_STYLE,
  downtown: { ...LOT_STYLE.downtown, width: [7.5, 9.5], depth: [8, 10] },
  midtown: { ...LOT_STYLE.midtown, width: [6.5, 8.5], depth: [7.5, 9] },
};

/** No planet has more lots than this (the brief: up to 450 on the largest); widths grow to keep under it. */
export const MAX_LOTS = 450;
