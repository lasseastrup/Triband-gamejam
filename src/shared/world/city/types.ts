/**
 * The city plan's contract: what `planCity` hands over, as plain data (it survives structured cloning to a worker and
 * JSON to the room). Coordinates are chart metres unless a field says true metres: the chart is a stereographic map
 * centred on the city (x east, z south, so x, y up, z is right-handed like three.js), conformal, with lengths on the
 * ground `scaleAt(x, z)` true metres per chart metre (about 1.03 at the centre, falling to about 0.9 at the edge).
 * Every chart number is snapped to a centimetre. Polygons are flat [x0, z0, x1, z1, ...] arrays with a positive
 * shoelace area in (x, z), and edge i runs from point i to point i + 1.
 */
import type { Vec3 } from '../../math';
import type { Lot } from '../lots';

/** What the plan needs of a planet before anything is poured. */
export interface CitySite {
  /** The planet's radius (metres). */
  readonly radius: number;
  /** The sea's surface: metres from the planet's centre. */
  readonly seaRadius: number;
  /** The natural ground's distance from the centre (metres) under a unit direction. */
  groundRadius(dir: Vec3): number;
  /** Dry ground on the main landmass under a unit direction (islands do not count: nobody can reach them). */
  isLand(dir: Vec3): boolean;
}

/** The chart as data: the city's centre and the chart's east and south there (unit vectors), and its radius and K. */
export interface CityChartData {
  centre: Vec3;
  east: Vec3;
  south: Vec3;
  /** Metres from the planet's centre the chart is true at (scaled by 1 / k): the city's level. */
  radius: number;
  /** True metres per chart metre at the centre is 1 / k. */
  k: number;
}

/** The chart with its maps (`cityChart(data)`); allocation-free when given `out`. */
export interface CityChart extends CityChartData {
  /** Chart (x, z) of a direction (any length) on the city's side of the planet. */
  toChart(dir: Vec3, out?: [number, number]): [number, number];
  /** The unit direction under chart (x, z). */
  toDir(x: number, z: number, out?: Vec3): Vec3;
  /** True metres per chart metre at chart (x, z), along the ground in every direction. */
  scaleAt(x: number, z: number): number;
}

export type RoadClass = 'boulevard' | 'avenue' | 'street' | 'lane';

/** What a road is in the plan: the Ring round the middle, a radial, a stretch of the Edge Road, a street of a grid. */
export type RoadRole = 'ring' | 'radial' | 'edge' | 'grid';

/** A road class across, in true metres. */
export interface RoadProfile {
  /** Kerb to kerb, the median included. */
  carriageway: number;
  /** The raised strip down the middle (0: none). */
  median: number;
  /** Each side, from the kerb to the back of the pavement (where the blocks begin). */
  pavement: number;
}

export interface CityRoad {
  id: number;
  name: string;
  role: RoadRole;
  cls: RoadClass;
  /** Centre line, chart metres: a polyline from its first junction to its last. */
  line: number[];
  /** Every junction on it, in order from its start; the first and the last are its ends. */
  junctions: number[];
  /** The district it runs through (a grid street), or -1. */
  district: number;
}

export interface JunctionArm {
  road: number;
  /** Chart bearing of the arm leaving the junction (radians from +x toward +z, in [0, 2π)), to 1e-4. */
  bearing: number;
}

export interface CityJunction {
  id: number;
  x: number;
  z: number;
  /** Arms by bearing, counter-clockwise from +x toward +z. A road through the junction has two. */
  arms: JunctionArm[];
}

/**
 * What a block is for. `built`: lots round a courtyard. `plaza`: open paved ground (the central plaza, the
 * neighbourhoods' squares, pocket plazas). `park`: the skate park's lawn. `quay`: the paved strip between the Edge
 * Road and the water. `median`: the Ring's raised middle. `verge`: the strip between the Edge Road and the outline
 * inland, where the city's ramp down to the natural ground starts.
 */
export type BlockUse = 'built' | 'plaza' | 'park' | 'quay' | 'median' | 'verge';

export interface CityBlock {
  id: number;
  /** Index into the plan's districts. */
  district: number;
  use: BlockUse;
  /** The neighbourhood it lies in (0 downtown, 1..n the cells counter-clockwise from radial 0), or -1 (edge strips). */
  cell: number;
  /** The neighbourhood's square, or a pocket plaza (a leftover piece too small or sharp to build on). */
  square: boolean;
  pocket: boolean;
  /** Outline at the back of the pavements, chart metres. */
  outline: number[];
  /** Per edge: the road it faces, or -1 (the water, the outline, or a square beside it). */
  roads: number[];
  /** Per edge: true metres of pavement between it and that road's kerb (0: the kerb is the edge, or no road). */
  pavements: number[];
  /** The ground's radius (metres from the planet's centre). One level today. */
  level: number;
  /** True square metres. */
  area: number;
}

export type DistrictKind = 'downtown' | 'midtown' | 'oldtown' | 'park' | 'harbour' | 'residential';

export interface CityDistrict {
  id: number;
  name: string;
  kind: DistrictKind;
  /** The world's colour slot (0 .. DISTRICT_COLOURS - 1) its lines and coping are painted with. */
  colour: number;
}

/** Where a road may leave town: the end of an inland radial on the Edge Road, and the way out. */
export interface CityGate {
  junction: number;
  /** The radial that ends there. */
  road: number;
  x: number;
  z: number;
  /** Chart bearing of the way out (radians from +x toward +z). */
  bearing: number;
  /** The junction's unit direction on the planet. */
  dir: Vec3;
}

export interface CityOutline {
  /**
   * Chart metres from the centre to the outline at bearing 2π·i / n (from +x toward +z). Between two samples the
   * radius goes linearly with the bearing (the rim blocks follow that curve, not the chord).
   */
  radius: number[];
  /** 1 where the sea lies just beyond the outline (the shore), 0 inland. */
  shore: number[];
}

/** A few counts for tools and reports. */
export interface CityStats {
  /** Seconds are not data: milliseconds the plan took is left to the caller. */
  outlineMean: number;
  shoreShare: number;
  roadMetres: Record<RoadClass, number>;
  /** Plaza, park and quay area over all block area (true m²). */
  openShare: number;
  /** Cubic metres of natural ground above the level inside the outline (cut) and of sea and hollows below it (fill). */
  cut: number;
  fill: number;
  /**
   * The share of the length of the built blocks' street fronts that has a lot standing on it (a works lot's loading
   * apron counts): how much of the streets have a wall. Added in round two.
   */
  frontCover: number;
}

export interface CityPlan {
  seed: number;
  chart: CityChartData;
  /** The city ground's radius (metres from the planet's centre). */
  level: number;
  outline: CityOutline;
  classes: Record<RoadClass, RoadProfile>;
  roads: CityRoad[];
  junctions: CityJunction[];
  blocks: CityBlock[];
  /** Lots on the built blocks, and the landmark on the central plaza. `district` indexes the plan's districts. */
  lots: Lot[];
  /** Per lot: the block it stands on. */
  lotBlocks: number[];
  /** Id of the landmark lot. */
  landmark: number;
  districts: CityDistrict[];
  gates: CityGate[];
  stats: CityStats;
  /** A hash of all of the above (centimetres, and 1e-6 of unit vectors). */
  fingerprint: string;
}
