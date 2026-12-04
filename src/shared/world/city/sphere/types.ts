/**
 * The planet city's contract (round three): the city covers three quarters of the planet, so it lives on the sphere.
 * Plain data (it survives structured cloning to a worker and JSON to the room).
 *
 * - Where a thing is on the planet is a unit direction (`Vec3`), and a road is a line of directions.
 * - The skeleton (the Ring, the streets between neighbourhoods, roles `band` and `radial`, the Edge Road) is laid out
 *   round the city's centre by distance along the ground (metres at the city's level) and bearing (radians about the
 *   centre, from `frame.east` toward `frame.south`).
 * - Every neighbourhood (a cell) is planned flat in a chart of its own, centred on it: its blocks' outlines are in
 *   that chart's metres (`cellChart(plan, cell)` gives the maps). A block is measured only in its own cell's chart,
 *   so the query and a mesh built from the outline agree.
 *
 * Shared with round one (same meaning): RoadClass, RoadProfile, BlockUse, DistrictKind, CityDistrict, CitySite,
 * CityChartData, CityChart; and Lot from lots.ts.
 */
import type { Vec3 } from '../../../math';
import type { Lot } from '../../lots';
import type { BlockUse, CityChartData, CityDistrict, DistrictKind, RoadClass, RoadProfile } from '../types';

export type { BlockUse, CityChart, CityChartData, CityDistrict, CitySite, DistrictKind, RoadClass, RoadProfile } from '../types';

/** The city's centre and the axes its bearings are measured from (unit, snapped to 1e-9). */
export interface CityFrame {
  centre: Vec3;
  east: Vec3;
  south: Vec3;
}

/**
 * What a road is: the Ring round the central plaza, a ring road further out, a radial, a stretch of the Edge Road
 * (the outermost ring road, on the outline), or a street of a cell's own grid.
 */
export type SphereRoadRole = 'ring' | 'band' | 'radial' | 'edge' | 'grid';

export interface CityCell {
  id: number;
  /** 0: the middle (the central plaza inside the Ring, and the Ring's medians); 1 the band just outside the Ring... */
  band: number;
  /** Index into the plan's districts. */
  district: number;
  kind: DistrictKind;
  /** Its own map: every block of the cell is drawn in it. */
  chart: CityChartData;
  /** A cap that holds the whole cell and its roads' near halves: for culling and for finding cells near a point. */
  cap: { dir: Vec3; cos: number };
  /** Its blocks (ids into plan.blocks), and the cells that share a road with it. */
  blocks: number[];
  neighbours: number[];
  /** Bearings and distances from the centre (true metres along the ground) it spans, for drawing and lookup. */
  bearing0: number;
  bearing1: number;
  inner: number;
  outer: number;
}

export interface CityRoad {
  id: number;
  name: string;
  role: SphereRoadRole;
  cls: RoadClass;
  /** Centre line: unit directions [x0, y0, z0, x1, ...], 2 m apart or less on the ground, first junction to last. */
  line: number[];
  /** True metres along the ground, end to end. */
  length: number;
  /** Every junction on it, in order from its start; the first and the last are its ends. */
  junctions: number[];
  /** A grid street's cell, or -1 (skeleton roads are shared by the cells on either side). */
  cell: number;
  /** The district it runs through (a grid street), or -1. */
  district: number;
}

export interface JunctionArm {
  road: number;
  /** Unit tangent at the junction along the arm, leaving it. */
  heading: Vec3;
}

export interface CityJunction {
  id: number;
  dir: Vec3;
  /** Arms counter-clockwise seen from above (from outside the planet). A road through the junction has two. */
  arms: JunctionArm[];
}

export interface CityBlock {
  id: number;
  /** Index into the plan's districts. */
  district: number;
  use: BlockUse;
  /** The cell whose chart `outline` is in. Every block has one: medians, quays and verges too. */
  cell: number;
  /** A neighbourhood's square, or a pocket plaza (a leftover piece no row fits on). */
  square: boolean;
  pocket: boolean;
  /** Outline at the back of the pavements, in its cell's chart metres (flat [x0, z0, ...], positive shoelace area). */
  outline: number[];
  /** Per edge: the road it faces, or -1 (the outline, or a square beside it). */
  roads: number[];
  /** Per edge: true metres of pavement between it and that road's kerb (0: none). */
  pavements: number[];
  /** The ground's radius (metres from the planet's centre). One level today; per block so terraces can come. */
  level: number;
  /** True square metres. */
  area: number;
}

/** Where a main road leaves town: the end of a primary radial on the Edge Road, and the way out. */
export interface CityGate {
  junction: number;
  /** The radial that ends there. */
  road: number;
  dir: Vec3;
  /** Unit tangent at `dir`: the way out of town. */
  heading: Vec3;
  /** No dry way from here round the wild quarter to the other main-street gate: the pour must build one. */
  causeway: boolean;
}

export interface CityOutline {
  /** True metres along the ground from the centre to the outline at bearing 2π·i / n. */
  reach: number[];
  /** 1 where the sea lies just beyond the outline (the shore), 0 inland. */
  shore: number[];
}

export interface CityStats {
  /** Ring roads round the Ring (the Edge Road included) and cells (the middle included). */
  bands: number;
  cells: number;
  roadMetres: Record<RoadClass, number>;
  /** Plaza, park and quay area over all block area but medians and verges (true m²). */
  openShare: number;
  /** The share of the built blocks' street-front length with a lot on it. */
  frontCover: number;
  /** The share of the outline that is shore, and of the wild quarter (beyond the outline) that is land. */
  shoreShare: number;
  wildLand: number;
  /** Cubic metres of natural ground above the level inside the outline (cut), and of sea and hollows below (fill). */
  cut: number;
  fill: number;
  /** The worst departure of any cell chart's scale from true, over its blocks (0.04: 4 %). */
  chartError: number;
  /** The share of the city's area (inside the outline) that is roads with their pavements and medians. */
  roadShare: number;
}

export interface CityPlan {
  seed: number;
  frame: CityFrame;
  /** The share of the planet's surface inside the outline (about PLANET_CITY.share). */
  share: number;
  /** The city ground's radius (metres from the planet's centre): distances along the ground are measured here. */
  level: number;
  outline: CityOutline;
  classes: Record<RoadClass, RoadProfile>;
  cells: CityCell[];
  roads: CityRoad[];
  junctions: CityJunction[];
  blocks: CityBlock[];
  /** Lots on the built blocks, and the landmarks. `district` indexes the plan's districts. */
  lots: Lot[];
  /** Per lot: the block it stands on. */
  lotBlocks: number[];
  /** Ids of the landmark lots: the first is the central plaza's. */
  landmarks: number[];
  districts: CityDistrict[];
  gates: CityGate[];
  /** The main street's roads, gate to Ring to gate (the two primary radials that end in the first two gates). */
  mainStreet: number[];
  /**
   * The Loop's way through town, first gate to second: unit directions [x0, y0, z0, x1, ...] 2 m apart or less, in
   * along the first main-street boulevard, round the Ring the shorter way, out along the second. It runs down the
   * middle of the right-hand carriageway in the direction of travel (a boulevard's centre line is its median) and
   * straight across junctions; so it also says which way round the Loop goes.
   */
  mainLine: number[];
  stats: CityStats;
  /** A hash of all of the above (centimetres, and 1e-6 of unit vectors). */
  fingerprint: string;
}
