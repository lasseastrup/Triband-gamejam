/**
 * The numbers the planet city is planned with. Lengths are true metres along the ground at the city's level; a
 * skater, a house and a street are the same size on every planet, and only how many bands and cells there are grows
 * with the planet.
 */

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
};

/** Cells: about one in this many is open as a whole (the park among them). */
export const OPEN_CELLS = 6;
