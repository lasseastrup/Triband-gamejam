/**
 * The numbers the city is planned with. Lengths are true metres on the ground unless they say chart metres; a skater,
 * a house and a street are the same size on every planet, so only the outline grows with the planet.
 */
import type { DistrictKind, RoadClass, RoadProfile } from './types';

/** True metres per chart metre at the centre is 1 / CHART_K: below 1, so the scale is 1 about halfway out. */
export const CHART_K = 0.968;

export const SITE = {
  /** Candidate centres spread evenly over the planet (a Fibonacci sphere), and bearings to judge each by. */
  candidates: 160,
  bearings: 12,
  /** The best few are judged again in full, with the outline's own bearings. */
  finalists: 4,
  /** Metres between samples along a bearing: coarse, and in full. */
  coarseStep: 5,
  step: 2,
};

export const OUTLINE = {
  /** Bearings the outline is sampled at. */
  bearings: 64,
  /**
   * How far the city reaches from its centre where nothing stops it: this many true metres, but no more than an arc
   * of `maxArc` planet radii; and never less than an arc of `min`.
   */
  metres: 85,
  maxArc: 1,
  min: 0.55,
  /** Water this many metres along a bearing is the sea; less is a lake or a cove, and filled in. */
  seaRun: 10,
  /** The outline stops this far short of the water, and at the foot of ground this far above the level. */
  shoreMargin: 1,
  hill: 8,
  /** Gaussian smoothing round the circle, in bearings. */
  smooth: 3.5,
  /** A bearing is shore when the sea stopped it within this many metres of where the outline ends. */
  shoreReach: 4,
};

/**
 * The city's ground: one level, this far above the sea, or the natural ground's median inside the city if that is
 * higher (up to the cap), so a town on a raised coast does not dig itself a pit.
 */
export const LEVEL = { aboveSea: 0.8, cap: 2.5 };

/** Road classes across, true metres. */
export const ROAD_CLASSES: Record<RoadClass, RoadProfile> = {
  boulevard: { carriageway: 10, median: 3, pavement: 2.5 },
  avenue: { carriageway: 6.5, median: 0, pavement: 2.5 },
  street: { carriageway: 5, median: 0, pavement: 2 },
  lane: { carriageway: 3.5, median: 0, pavement: 1.5 },
};

/** Half the whole width of a class: centre line to the back of the pavement. */
export function halfWidth(c: RoadProfile): number {
  return c.carriageway / 2 + c.pavement;
}

export const RING = {
  /** The Ring's corners this far out (a share of the outline's mean chart radius), within these chart metres. */
  share: 0.38,
  min: 22,
  max: 34,
  /** Corners jitter by up to this (chart metres). */
  jitter: 1.5,
  /** Radials: as many as fit with the Ring's corners about this far apart (chart metres). */
  side: 34,
  minRadials: 5,
  maxRadials: 7,
  /** A radial turns up to this far off the line through its corner (degrees). */
  radialTurn: 4,
};

export const EDGE = {
  /**
   * The Edge Road's outer pavement ends this far in from the outline (true metres): a verge inland, where the ramp to
   * the natural ground starts, and the quay at the shore. Its centre line is half an avenue further in.
   */
  verge: 2,
  quay: 9,
  /** Its corners about this far apart (chart metres). */
  step: 14,
};

export const GRID = {
  /** Street spacing, centre line to centre line, by district (true metres). */
  spacing: { downtown: 40, midtown: 36, oldtown: 30, park: 40, harbour: 44, residential: 40 } as Record<DistrictKind, number>,
  /** A neighbourhood's grid turns up to this from square to its cell (degrees). */
  turn: 12,
  /** Cuts keep this far from a corner of the piece they cross (true metres). */
  cornerKeep: 10,
  /** Junctions along any road at least this far apart, centre to centre (true metres). */
  junctionGap: 12,
  /** No street shorter than this (true metres). */
  minStreet: 14,
  /** No road meets another at a sharper angle (degrees). */
  minAngle: 38,
  /** A street end this near another street's end across the same road joins it in a crossing (true metres). */
  join: 10,
  /** A cut must leave blocks at least this big on both sides (true m², at the back of the pavements). */
  minBlock: 420,
  /** Pieces are cut until both their extents are under this many spacings. */
  blockSpan: 1.45,
};

export const BLOCKS = {
  /** A piece smaller than this (true m²) or with a corner sharper than this (degrees) is a pocket plaza. */
  pocketArea: 250,
  pocketAngle: 60,
  /**
   * A neighbourhood's square takes about this share of its block, but leaves at least `restMin` to build on and is
   * at least `squareMin` itself (true m²); a block too small for both is the square whole.
   */
  squareShare: 0.35,
  restMin: 260,
  squareMin: 100,
  /** The share of the block area that should be open (plaza, park, quay): what the plans aim at, not a rule. */
  openMin: 0.4,
  openMax: 0.6,
  /** The central plaza aims for this across (true metres). */
  plazaMin: 35,
  plazaMax: 45,
  /** The Ring's median stops this far short of a junction's arms (true metres beyond the crossing road's kerb). */
  medianGap: 2,
};

/** Lots by district: frontage and depth (true metres), what they are and how tall. */
export interface LotStyle {
  width: [number, number];
  depth: [number, number];
  uses: { use: 'home' | 'shop' | 'flats' | 'works'; weight: number }[];
  storeys: [number, number];
}

export const LOT_STYLE: Record<DistrictKind, LotStyle> = {
  downtown: { width: [9, 12], depth: [10, 12], uses: [{ use: 'flats', weight: 1 }], storeys: [4, 6] },
  midtown: { width: [7, 9.5], depth: [8, 10], uses: [{ use: 'flats', weight: 3 }, { use: 'shop', weight: 1 }], storeys: [3, 5] },
  oldtown: { width: [5.5, 7], depth: [7, 9], uses: [{ use: 'home', weight: 2 }, { use: 'shop', weight: 1 }], storeys: [2, 3] },
  park: { width: [7.5, 9.5], depth: [8, 10], uses: [{ use: 'flats', weight: 1 }], storeys: [3, 4] },
  harbour: { width: [9, 12], depth: [9, 11], uses: [{ use: 'works', weight: 1 }], storeys: [1, 2] },
  residential: { width: [6.5, 8.5], depth: [7.5, 9], uses: [{ use: 'home', weight: 1 }], storeys: [1, 2] },
};

/** The landmark: its footprint and storeys (the tallest thing on the planet). */
export const LANDMARK = { width: 14, depth: 14, storeys: 12 };

/**
 * Lots keep this far clear of a block's other edges and of the rows already there (true metres): at a corner the two
 * rows all but touch, so the street sees a wall round it and not a slot into the yard.
 */
export const LOT_CORNER = 0.1;

/** No lot shallower than this (true metres): a front too thin for the style's depth still gets a row this deep. */
export const LOT_MIN_DEPTH = 6.5;

/** No lot narrower than this (true metres): a stretch of front shorter than it is a gap into the yard. */
export const LOT_MIN_WIDTH = 5;
