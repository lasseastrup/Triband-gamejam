/**
 * A round's world as the game sees it: the terrain and props from the planet generator, plus the questions the
 * room and the client ask of them (ground under a direction, land or sea, the main landmass, spawn points, shores,
 * villages). A pure function of the spec, so every client and the room build the same one.
 */
import { Rng, mixSeed } from '../../core/rng';
import { computeNormals, generateTerrain, type TerrainResult } from '../../planet/generator';
import { buildNeighbors } from '../../planet/icosphere';
import { effectiveHeightScale, shapeParamsOf } from '../../planet/params';
import { placeProps, sampleSurface, type PropPlacement, type PropSet, type SurfaceHit } from '../../planet/props';
import { arcMetres, cross, dot, moveAlong, normalize, scale, sub, tangentToward, turnTangent, type Vec3 } from '../math';
import { anyTangent } from '../frame';
import { MAX_PROPS, TERRAFORM, TERRAIN_FREQUENCY } from './constants';
import { CityIndex, planCity, type CityPlan, type CitySite, type RoadClass, type SphereRoadRole } from './city/sphere';
import { CityGround, Fingerprint, KERB, LandformField, planLandforms, type District, type Landform, type PlanWorld, type Ribbon } from './landforms';
import { lotAxes, lotContains, lotPoint, type Lot, type LotAxes } from './lots';
import { cubeCell } from './landforms/field';
import { worldSpec, type WorldSpec } from './spec';
import type { OpenGround } from './landforms/openGround';
import { layoutSpots, SOLID_CLEAR, SPOT_SHAPES, SPOT_SKIRT, type Spot } from './spots';

/** The sea is out of bounds, so play happens on one connected landmass; these say when it is big enough. */
export const LANDMASS = {
  /** The main landmass covers at least this share of the planet... */
  minShare: 0.4,
  /** ...and holds at least this share of all the land (the rest is islands nobody can reach). */
  minOfLand: 0.8,
  /** Worlds tried per seed before the best one is taken anyway. */
  maxAttempts: 6,
};

const BOUNDARY = { d: 0, shore: false, side: 0 };
/** Metres past the city's outline props are cleared to (the feather, the shoulder and the bank's first metres). */
const CITY_PROP_CLEAR = 6;

/** Metres round a lot `lotAt` answers fast for (its index grows every footprint by this much). */
const LOT_MARGIN = 2;

/** Spawn points: on the main landmass, fairly flat, clear of props, spread out. */
const SPAWN = {
  /** Metres a spawn point or dry spot keeps off every lot. */
  clearOfLots: 1,
  count: 48,
  spacing: 12,
  maxSlope: 0.2,
  clearOfProps: 3,
  clearOfHouses: 6,
  /** Metres beyond a spot's pad and skirt. */
  clearOfSpots: 3,
  tries: 1500,
  /** Spawn points face a clear run (facingClearRuns): measured in steps of runStep metres to runMost; under runLeast
   *  either way a point goes. */
  runStep: 1,
  runMost: 60,
  runLeast: 30,
};

/**
 * Where a rider who rode into the sea is put back (nearestShore). A board left alone coasts with the vendored drive's
 * rolling drag (1.5 m/s², none under 0.05 m/s); `drag` is two thirds of it, so a place judged to hold the board
 * holds it.
 */
const SHORE = {
  /** Metres looked through round the coast nearest the entry, in rings this far apart, places this far apart. */
  search: 40,
  ring: 1,
  spacing: 1.5,
  /** The steepest the place itself may be (radians, about 7°). */
  maxSlope: 0.12,
  /** Metres to the water all round, at the least. */
  fromWater: 3,
  /** Metres off every lot, at the place and ahead of it. */
  clearOfLots: 1.5,
  /** Metres clear ahead (ground a board rides, no lot, no solid). */
  ahead: 4,
  /** Turns (radians) off straight away from the sea tried for the heading, in order. */
  turns: [0, 0.5, -0.5, 1, -1],
  /** A board let go there is followed this many seconds... */
  rollSeconds: 6,
  /** ...against this much drag (m/s²)... */
  drag: 1,
  /** ...and must not roll further than this (metres). */
  roam: 2,
  /** Metres beyond a solid's own clearance (spots.ts's SOLID_CLEAR: its trunk or walls; a piece's pad and skirt). */
  clearOfSolids: 0.5,
};
const GRAVITY = 9.81;

/** Something a board put back on the shore must not stand in: a unit direction and metres round it. */
interface ShoreSolid {
  dir: Vec3;
  clear: number;
}

/** Walkers (walkable): natural ground counts as dry this far over the sea (metres). */
const WALK = { dry: 0.05 };

/** Spawn points in town (citySpawns): along each street this far apart, clear of junctions and kerbs, at most. */
const TOWN_SPAWN = { spacing: 30, clearOfJunctions: 12, clearOfKerbs: 0.6, most: 160 };

/** What traffic and street lights will need of a street: plain data from the city's plan. */
export interface Street {
  id: number;
  name: string;
  cls: RoadClass;
  role: SphereRoadRole;
  /** Centre line: unit directions [x0, y0, z0, x1, ...], 2 m apart or less. */
  line: readonly number[];
  /** True metres end to end. */
  length: number;
}

/** Cube-map cells per face edge for the direction-to-vertex lookup. */
const CELLS = 32;

export interface Village {
  dir: Vec3;
  /** Radius of the built-up area in metres. */
  radius: number;
}

export interface Ground {
  /** Distance of the terrain from the planet's centre, in metres. */
  radius: number;
  /** Terrain height in generator units (compare with `seaLevel`). */
  height: number;
  /** Unit surface normal. */
  normal: Vec3;
  /** Above the sea. */
  land: boolean;
}

export interface Shore {
  /** A dry point on the main landmass, a little inland. */
  dir: Vec3;
  /** Unit tangent there pointing inland, away from the water. */
  heading: Vec3;
}

/** Options for `buildGameWorld`; the defaults are the game's. */
export interface WorldOptions {
  /** Pour the landforms (the spec's `terraform`); default: the TERRAFORM switch. */
  terraform?: boolean;
}

/** A spec's untouched terrain and its landmass: what `buildGameWorld` judges an attempt by, before anything is poured. */
interface Untouched {
  terrain: TerrainResult;
  dirs: Float32Array;
  neighbors: Int32Array;
  land: ReturnType<typeof findLand>;
}

/**
 * Untouched terrain `buildGameWorld` already built for a spec while judging it, handed to that spec's GameWorld so the
 * kept attempt does not generate it twice. Keyed by the spec object, so nothing else can reach it.
 */
const UNTOUCHED = new WeakMap<WorldSpec, Untouched>();

function untouched(spec: WorldSpec): Untouched {
  const terrain = generateTerrain(shapeParamsOf(spec.params, TERRAIN_FREQUENCY));
  const mesh = terrain.mesh;
  if (!mesh.indices) throw new Error('GameWorld needs an indexed terrain mesh (lowPoly is off for Pocket worlds)');
  const V = mesh.positions.length / 3;
  const dirs = new Float32Array(V * 3);
  for (let v = 0; v < V; v++) {
    const x = mesh.positions[v * 3];
    const y = mesh.positions[v * 3 + 1];
    const z = mesh.positions[v * 3 + 2];
    const l = Math.hypot(x, y, z);
    dirs[v * 3] = x / l;
    dirs[v * 3 + 1] = y / l;
    dirs[v * 3 + 2] = z / l;
  }
  const neighbors = buildNeighbors(V, mesh.indices);
  return { terrain, dirs, neighbors, land: findLand(mesh.data, neighbors, spec.params.seaLevel) };
}

/** Props that stand back from poured ground (metres from its edge): a trunk next to concrete is a slam. */
const CLEAR_OF_POURED: Partial<Record<string, number>> = {
  conifer: 2.5,
  broadleaf: 2.5,
  jungle: 2.5,
  palm: 2.5,
  cactus: 2,
  rock: 2,
  bush: 1,
};

/** The site a GameWorld offers before anything is poured: its natural ground, and dry means the main landmass. */
export function siteOf(world: {
  radius: number;
  waterRadius: number;
  groundRadius(dir: Vec3): number;
  isLand(dir: Vec3): boolean;
  onMainland(dir: Vec3): boolean;
}): CitySite {
  return {
    radius: world.radius,
    seaRadius: world.waterRadius,
    groundRadius: (d) => world.groundRadius(d),
    isLand: (d) => world.isLand(d) && world.onMainland(d),
  };
}

export class GameWorld {
  readonly spec: WorldSpec;
  /** Planet radius in metres (R in "Frames"). */
  readonly radius: number;
  readonly terrain: TerrainResult;
  readonly props: PropPlacement;
  readonly seaLevel: number;
  /** Per terrain vertex: 1 on the main landmass. */
  readonly mainland: Uint8Array;
  /** Shares of the planet's vertices: all land, and the main landmass. */
  readonly landShare: number;
  readonly mainlandShare: number;
  readonly spawnPoints: readonly Vec3[];
  /** The villages (none on a planet with a city: the city replaces them). */
  readonly villages: readonly Village[];
  /** The skate spots (spots.ts); spawn points keep clear of them. */
  readonly spots: readonly Spot[];
  /** The sea's surface: its distance from the centre in metres (where the renderer draws the ocean). */
  readonly waterRadius: number;
  /** Milliseconds the terrain and props took to build. */
  readonly buildMs: number;
  /** Shred Planet's terraforming: the landforms poured into this world (empty when it is off). */
  readonly landforms: readonly Landform[] = [];
  /** The districts (villages and fields) the landforms are painted and linked by (empty when off). */
  readonly districts: readonly District[] = [];
  /**
   * The Loop: the closed line round the planet (its centre line is `loop.knot(i)` for i < `loop.n`), or null. On a
   * planet with a city its first `loopTown` knots run down the main street's right-hand carriageway (the city's own
   * ground: nothing is poured there, and only |t| up to `LOOP_TOWN_HALF` of `pointAt(i, t)` is carriageway); the rest is
   * the poured Loop round the wild quarter (the landform named "The Loop"), knot for knot.
   */
  readonly loop: Ribbon | null = null;
  readonly loopTown: number = 0;
  /** The city's streets (empty without a city): per road its centre line, class, role and name. */
  readonly streets: readonly Street[] = [];
  /** Per spawn point: a heading along the concrete it stands on (unit tangent), when terraformed. */
  readonly spawnHeadings: readonly Vec3[] = [];
  /** Share of the main landmass's vertices that are poured over or shaped (0 when not terraformed). */
  readonly shapedShare: number = 0;
  /** Milliseconds planning and grading the landforms took (0 when off), and notes from the planning. */
  readonly terraformMs: number = 0;
  readonly terraformNotes: readonly string[] = [];
  /** The landforms' spatial index (null when off). */
  readonly field: LandformField | null = null;
  /** The city's plan (null: no city, or not terraformed), and its point query. */
  readonly city: CityPlan | null = null;
  readonly cityIndex: CityIndex | null = null;
  /** The city's poured ground (one of `landforms`), or null. */
  readonly cityGround: CityGround | null = null;
  /** The plots buildings stand on (the city's), and milliseconds the city's plan took. */
  readonly lots: readonly Lot[] = [];
  readonly cityMs: number = 0;
  /**
   * The city's open paved ground (landforms/openGround.ts): every square, pocket plaza and open cell (the middle plaza,
   * the big plaza, the market, the park, the quays), with its centre, largest circle, area, kind, block, cell,
   * district, long axis and mouths. Empty without a city.
   */
  readonly openGround: readonly OpenGround[] = [];
  /** Per lot, its axes; and a cube-map index of the lots (cells of LOT_CELLS per face edge). */
  private lotAxesList: LotAxes[] = [];
  private lotStart: Int32Array = new Int32Array(1);
  private lotItems: Int32Array = new Int32Array(0);

  private readonly dirs: Float32Array;
  private readonly neighbors: Int32Array;
  private mainlandVerts: Int32Array;
  private coastVerts: Int32Array;
  private readonly relief: number;
  private readonly unitDir: Vec3 = [0, 0, 0];
  /** The last sample stood on poured ground: its normal (left as the coarse one) is worked out when asked for. */
  private pouredHit = false;
  private readonly cellVertex: Int32Array;
  private readonly hit: SurfaceHit = { radius: 0, height: 0, nx: 0, ny: 1, nz: 0 };
  private fingerprintValue: number | null = null;
  private shoreSolidList: ShoreSolid[] | null = null;

  /** Builds the world a spec describes: poured exactly when `spec.terraform` says so. */
  constructor(spec: WorldSpec) {
    const t0 = performance.now();
    this.spec = spec;
    this.radius = spec.radius;
    this.seaLevel = spec.params.seaLevel;
    const base = UNTOUCHED.get(spec) ?? untouched(spec);
    UNTOUCHED.delete(spec);
    this.terrain = base.terrain;
    this.dirs = base.dirs;
    this.neighbors = base.neighbors;
    this.props = placeProps(this.terrain.mesh, spec.params, MAX_PROPS);
    this.buildMs = performance.now() - t0;

    const mesh = this.terrain.mesh;
    const V = mesh.positions.length / 3;
    const land = base.land;
    this.mainland = land.mainland;
    this.landShare = land.landShare;
    this.mainlandShare = land.mainlandShare;
    this.mainlandVerts = land.mainVerts;
    this.coastVerts = land.coast;

    this.cellVertex = new Int32Array(6 * CELLS * CELLS).fill(-1);
    for (let v = 0; v < V; v++) {
      const c = cellOf(this.dirs[v * 3], this.dirs[v * 3 + 1], this.dirs[v * 3 + 2]);
      if (this.cellVertex[c] < 0) this.cellVertex[c] = v;
    }

    this.villages = this.props.villages.map((v) => ({ dir: normalize(v.dir), radius: v.radius * this.radius }));
    // The mesh's radius is 1 + height · relief (generator.ts); the renderer draws the sea at the sea level's radius.
    const relief = effectiveHeightScale(shapeParamsOf(spec.params, TERRAIN_FREQUENCY));
    this.relief = relief;
    this.waterRadius = this.radius * (1 + this.seaLevel * relief);

    if (spec.terraform) {
      const t1 = performance.now();
      // The city is planned first, on the natural ground; the landforms pour it and keep out of it.
      const tc = performance.now();
      const city = planCity(siteOf(this), spec.params.seed);
      this.cityMs = performance.now() - tc;
      if (city) {
        this.city = city;
        this.cityIndex = new CityIndex(city);
        this.lots = city.lots;
        this.indexLots();
      }
      const plan = planLandforms({ ...this.planWorld(), city }, spec.params.seed);
      this.landforms = plan.landforms;
      this.cityGround = (plan.landforms.find((lf) => lf instanceof CityGround) as CityGround | undefined) ?? null;
      this.districts = plan.districts;
      this.loop = plan.loop;
      this.loopTown = plan.loopTown;
      this.openGround = plan.openGround;
      // The city replaces the villages: their houses and towers go with them (grade() takes them out of the props).
      if (city) this.villages = [];
      this.terraformNotes = plan.notes;
      this.field = new LandformField(plan.landforms, this.radius);
      this.shapedShare = this.grade(this.field);
      this.terraformMs = performance.now() - t1;
    }

    const field = this.field;
    const layout = layoutSpots(
      this,
      spec.params.seed,
      field ? { maxSpots: 6, villagePieces: false, avoid: (d, metres) => field.distance(d, metres + 2) < metres + 2 } : {},
    );
    // Pieces standing on landforms (the plazas') join the spots.
    for (const lf of this.landforms) for (const sp of lf.spots) layout.spots.push({ ...sp, id: layout.spots.length });
    this.spots = layout.spots;
    // The trees and rocks that stood where the spots are go, before anyone draws or collides with them.
    for (const [si, gone] of layout.cleared) removeProps(this.props.sets[si], gone);
    if (this.loop) {
      // With a city: on the carriageways all over town, and on the Loop round the wild quarter.
      const town = this.city && this.cityGround ? this.citySpawns(this.city, this.cityGround) : { points: [], headings: [] };
      const sp = this.loopSpawns(this.loop, this.loopTown);
      const runs = this.facingClearRuns([...town.points, ...sp.points], [...town.headings, ...sp.headings], [
        ...town.points.map((d) => (this.city ? this.cityDistrictAt(this.city, d) : -1)),
        ...sp.points.map(() => -2),
      ]);
      this.spawnPoints = runs.points;
      this.spawnHeadings = runs.headings;
    } else this.spawnPoints = this.findSpawnPoints();
    if (this.city) {
      this.streets = this.city.roads.map((r) => ({ id: r.id, name: r.name, cls: r.cls, role: r.role, line: r.line, length: r.length }));
    }
  }

  /**
   * Spawn points in town: down the middle of the right-hand lane of every street about `TOWN_SPAWN.spacing` apart,
   * heading along it, clear of junction mouths, of the kerbs, of the lots and of the Loop where it leaves town.
   */
  private citySpawns(plan: CityPlan, city: CityGround): { points: Vec3[]; headings: Vec3[] } {
    const points: Vec3[] = [];
    const headings: Vec3[] = [];
    const R = plan.level;
    for (const road of plan.roads) {
      const cls = plan.classes[road.cls];
      // The right-hand lane's middle: halfway between the median's edge (or the centre line) and the kerb.
      const off = (cls.median / 2 + cls.carriageway / 2) / 2;
      const L = road.line;
      const n = L.length / 3;
      if (n < 2) continue;
      const ends = road.junctions.map((j) => plan.junctions[j].dir);
      let along = TOWN_SPAWN.spacing / 2;
      let walked = 0;
      for (let i = 0; i + 1 < n && points.length < TOWN_SPAWN.most; i++) {
        const a: Vec3 = [L[i * 3], L[i * 3 + 1], L[i * 3 + 2]];
        const b: Vec3 = [L[i * 3 + 3], L[i * 3 + 4], L[i * 3 + 5]];
        walked += arcMetres(a, b, R);
        if (walked < along) continue;
        along += TOWN_SPAWN.spacing;
        if (ends.some((e) => arcMetres(e, a, R) < TOWN_SPAWN.clearOfJunctions)) continue;
        const fwd = tangentToward(a, b);
        if (!fwd) continue;
        const right = normalize(cross(fwd, a));
        const k = off / R;
        const d = normalize([a[0] + right[0] * k, a[1] + right[1] * k, a[2] + right[2] * k]);
        // On the carriageway, well off the kerb, the city on top, no lot near.
        if (city.field(d) < KERB.face + TOWN_SPAWN.clearOfKerbs) continue;
        if (this.landformAt(d) !== city) continue;
        if (this.lotAt(d, SPAWN.clearOfLots)) continue;
        points.push(d);
        headings.push(tangentToward(d, normalize([d[0] + fwd[0] * 1e-4, d[1] + fwd[1] * 1e-4, d[2] + fwd[2] * 1e-4])) ?? fwd);
      }
    }
    return { points, headings };
  }

  /**
   * Metres a board rolls straight (along the great circle) from `p` along `h` before it meets a kerb (the city's
   * kerb field under `KERB.face`), a lot or the sea, in steps of `SPAWN.runStep`, at most `SPAWN.runMost`.
   */
  private clearRun(p: Vec3, h: Vec3): number {
    const city = this.cityGround;
    const R = this.radius;
    for (let m = SPAWN.runStep; m <= SPAWN.runMost; m += SPAWN.runStep) {
      const a = m / R;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const d = normalize([p[0] * c + h[0] * s, p[1] * c + h[1] * s, p[2] * c + h[2] * s]);
      if (city && city.covers(d) && city.field(d) < KERB.face) return m - SPAWN.runStep;
      if (this.lotAt(d, 0) || !this.isLand(d)) return m - SPAWN.runStep;
    }
    return SPAWN.runMost;
  }

  /**
   * Each spawn point faces the way with the longer clear run (`clearRun`; the way it was given on a tie), and a
   * point with under `SPAWN.runLeast` either way goes, but a group (a town district, or the Loop's points: `group`)
   * never loses all of its: the one with the longest run stays. Facing along its lane whatever lay ahead, a board
   * rolling from about half of all spawn points met a kerb or a lot within 36 m.
   */
  private facingClearRuns(points: Vec3[], headings: Vec3[], group: number[]): { points: Vec3[]; headings: Vec3[] } {
    const n = points.length;
    const best = new Float64Array(n);
    const hs = headings.slice();
    for (let i = 0; i < n; i++) {
      const h = headings[i];
      const ahead = this.clearRun(points[i], h);
      const back = ahead >= SPAWN.runMost ? 0 : this.clearRun(points[i], [-h[0], -h[1], -h[2]]);
      if (back > ahead) hs[i] = [-h[0], -h[1], -h[2]];
      best[i] = Math.max(ahead, back);
    }
    // Per group: its longest run (kept whatever it is), or none when one of its points clears the bar.
    const longest = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const k = longest.get(group[i]);
      if (k === undefined || best[i] > best[k]) longest.set(group[i], i);
    }
    const out: { points: Vec3[]; headings: Vec3[] } = { points: [], headings: [] };
    for (let i = 0; i < n; i++) {
      if (best[i] < SPAWN.runLeast && longest.get(group[i]) !== i) continue;
      out.points.push(points[i]);
      out.headings.push(hs[i]);
    }
    return out;
  }

  /** The district of the city's cell nearest `d` among those whose cap holds it (-1 outside every cap). */
  private cityDistrictAt(plan: CityPlan, d: Vec3): number {
    let best = -1;
    let bestDot = -Infinity;
    for (const c of plan.cells) {
      const k = c.cap.dir[0] * d[0] + c.cap.dir[1] * d[1] + c.cap.dir[2] * d[2];
      if (k > c.cap.cos && k > bestDot) {
        bestDot = k;
        best = c.district;
      }
    }
    return best;
  }

  /** What the planners see: the natural ground, before anything is poured. */
  private planWorld(): PlanWorld {
    const houses: { dir: Vec3; clear: number }[] = [];
    for (const set of this.props.sets) {
      if (set.kind !== 'house' && set.kind !== 'tower') continue;
      for (let i = 0; i < set.count; i++) {
        const p = set.positions;
        // A house's walls reach about 0.8 of its scale from its centre (spots.ts keeps the same clearance).
        houses.push({ dir: normalize([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]), clear: 0.8 * set.scales[i] * this.radius });
      }
    }
    return {
      radius: this.radius,
      waterRadius: this.waterRadius,
      villages: this.villages,
      houses,
      naturalRadius: (d) => this.groundRadius(d),
      onMainland: (d) => this.onMainland(d),
      randomDry: (rng) => this.vertexDir(this.mainlandVerts[Math.floor(rng.next() * this.mainlandVerts.length)]),
    };
  }

  /**
   * Shapes the coarse terrain round the landforms (LandformField.grade) into a new mesh, finds the land again
   * (causeways join land), and re-seats the props: trees and rocks too close to poured ground go, the rest stand on
   * the shaped ground. Returns the share of the main landmass poured over or shaped.
   */
  private grade(field: LandformField): number {
    const old = this.terrain.mesh;
    const V = old.positions.length / 3;
    const R = this.radius;
    const natural = new Float64Array(V);
    for (let v = 0; v < V; v++) natural[v] = Math.hypot(old.positions[v * 3], old.positions[v * 3 + 1], old.positions[v * 3 + 2]) * R;
    const shaped = new Uint8Array(V);
    const graded = field.grade(this.dirs, natural, shaped);
    const positions = new Float32Array(V * 3);
    const data = old.data.slice();
    for (let v = 0; v < V; v++) {
      const r = graded[v] / R;
      positions[v * 3] = this.dirs[v * 3] * r;
      positions[v * 3 + 1] = this.dirs[v * 3 + 1] * r;
      positions[v * 3 + 2] = this.dirs[v * 3 + 2] * r;
      data[v * 4] = (r - 1) / this.relief;
    }
    const mesh = { positions, normals: computeNormals(positions, old.indices!, V), data, ao: old.ao, indices: old.indices };
    // Props: the natural ground under each, read before the mesh is swapped, and the ones too near poured ground.
    const before = this.props.sets.map((set) => {
      const ground = new Float64Array(set.count);
      const gone: number[] = [];
      const clear = CLEAR_OF_POURED[set.kind];
      for (let i = 0; i < set.count; i++) {
        const d = normalize([set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]]);
        if (clear !== undefined && field.distance(d, clear + 1) < clear) gone.push(i);
        // Inside the city (and on its bank) nothing of the countryside stands: the village houses and towers go too.
        else if (this.cityGround && this.cityGround.map.boundary(d, BOUNDARY).d < CITY_PROP_CLEAR) gone.push(i);
        // No villages on a city planet: their houses and towers go wherever they stood.
        else if (this.cityGround && (set.kind === 'house' || set.kind === 'tower')) gone.push(i);
        ground[i] = this.coarseRadius(d);
      }
      return { ground, gone };
    });
    (this as { terrain: TerrainResult }).terrain = { ...this.terrain, mesh };
    this.props.sets.forEach((set, si) => {
      const { ground, gone } = before[si];
      for (let i = 0; i < set.count; i++) {
        const d = normalize([set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]]);
        const k = this.coarseRadius(d) / ground[i];
        for (let a = 0; a < 3; a++) set.positions[i * 3 + a] *= k;
      }
      removeProps(set, gone);
    });
    const land = findLand(data, this.neighbors, this.seaLevel);
    (this as { mainland: Uint8Array }).mainland = land.mainland;
    (this as { landShare: number }).landShare = land.landShare;
    (this as { mainlandShare: number }).mainlandShare = land.mainlandShare;
    this.mainlandVerts = land.mainVerts;
    this.coastVerts = land.coast;
    let shapedMain = 0;
    for (const v of land.mainVerts) shapedMain += shaped[v];
    return shapedMain / Math.max(1, land.mainVerts.length);
  }

  /** Spawn points on the Loop's centre line about 12 m apart, clear of its features and junctions, heading along it. */
  private loopSpawns(loop: Ribbon, fromKnot = 0): { points: Vec3[]; headings: Vec3[] } {
    const points: Vec3[] = [];
    const headings: Vec3[] = [];
    // (From `fromKnot` on: with a city, the Loop's town knots are the main street, whose lane has its own.)
    const s0 = fromKnot > 0 ? loop.s[fromKnot] + 20 : 3;
    const s1 = fromKnot > 0 ? loop.length - 20 : loop.length - 3;
    const step = Math.max(SPAWN.spacing, (s1 - s0) / SPAWN.count);
    // Every free metre is a candidate, the first one at least `step` past the last point taken: a point that
    // falls on a feature moves on to the first free metre after it rather than being lost (on a short wild Loop a
    // fixed grid dropped most of its room on the curbs).
    let last = -Infinity;
    for (let s = s0; s < s1 && points.length < SPAWN.count; s += 1) {
      if (s < last + step) continue;
      // Not on a feature or just before one: a clear run ahead.
      if (loop.features.some((f) => s > f.s0 - 4 && s < f.s1 + 1)) continue;
      const i = loop.knotAtS(s);
      const d = loop.knot(i);
      if (this.landforms.some((lf) => lf.kind === 'link' && !Number.isNaN(lf.surface(d)))) continue;
      if (this.lotAt(d, SPAWN.clearOfLots)) continue;
      points.push(d);
      headings.push(tangentToward(d, loop.knot((i + 1) % loop.n)) ?? anyTangent(d));
      last = s;
    }
    if (points.length === 0) {
      points.push(loop.knot(0));
      headings.push(anyTangent(loop.knot(0)));
    }
    return { points, headings };
  }

  /**
   * A 32-bit hash of what this world planned, rounded to the millimetre (landforms/fingerprint.ts): the spec (seed,
   * attempt, the switch, the radius), every landform (kind, name, district, knots, levels, cross slopes, features; a
   * plaza's or bowl's centre, axes, size and level), every spot (kind, centre, heading), every spawn point and
   * heading, and the Loop's closed line (its knots and how many of them run through town). Two machines that built
   * the same world agree on it; one that built anything else almost surely does not.
   */
  get fingerprint(): number {
    if (this.fingerprintValue === null) {
      const f = new Fingerprint().int(this.spec.seed).int(this.spec.attempt).int(this.spec.terraform ? 1 : 0).mm(this.radius);
      f.landforms(this.landforms);
      const R = this.radius;
      // The city's plan (its own hash of every road, block and lot) and the lots as the world hands them out.
      f.text(this.city?.fingerprint ?? '');
      f.int(this.lots.length);
      for (const l of this.lots) f.int(l.id).mms([l.dir[0] * R, l.dir[1] * R, l.dir[2] * R, l.level, l.width, l.depth, ...l.front]);
      f.int(this.spots.length);
      for (const s of this.spots) f.text(s.kind).mms([s.dir[0] * R, s.dir[1] * R, s.dir[2] * R, ...s.heading]);
      f.int(this.spawnPoints.length);
      this.spawnPoints.forEach((p, i) => {
        f.mms([p[0] * R, p[1] * R, p[2] * R]);
        const h = this.spawnHeadings[i];
        if (h) f.mms(h);
      });
      // The Loop's closed line (with a city, its town knots are the main street, never poured: no landform hashes them).
      f.int(this.loopTown);
      const loop = this.loop;
      f.int(loop ? loop.n : 0);
      if (loop) {
        for (let i = 0; i < loop.n; i++) {
          const k = loop.knot(i);
          f.mms([k[0] * R, k[1] * R, k[2] * R]);
        }
      }
      this.fingerprintValue = f.value;
    }
    return this.fingerprintValue;
  }

  /**
   * The heading along the concrete for one of `spawnPoints` (the very array element, as `farthestSpawn` returns it, or
   * the same direction): a unit tangent along the Loop there. Null on a world that is not poured, or for any other
   * direction.
   */
  spawnHeading(dir: Vec3): Vec3 | null {
    if (!this.spawnHeadings.length) return null;
    let i = this.spawnPoints.indexOf(dir);
    if (i < 0) i = this.spawnPoints.findIndex((p) => p[0] === dir[0] && p[1] === dir[1] && p[2] === dir[2]);
    return i >= 0 ? this.spawnHeadings[i] : null;
  }

  /** Metres from a direction to the nearest poured edge (negative on poured ground; Infinity beyond `max` or when off). */
  pouredDistance(dir: Vec3, max = 30): number {
    return this.field ? this.field.distance(normalize(dir), max) : Infinity;
  }

  /** Is this direction on poured ground, or within `metres` of it? Cheap when nothing poured is near. */
  nearPoured(dir: Vec3, metres = 0): boolean {
    if (!this.field) return false;
    const d = normalize(dir);
    if (metres <= 0) return !Number.isNaN(this.field.surface(d));
    return this.field.distance(d, metres + 1) <= metres;
  }

  /** The landform whose poured ground is under a direction, or null. */
  landformAt(dir: Vec3): Landform | null {
    return this.field ? this.field.landformAt(normalize(dir)) : null;
  }

  /** The ground under a direction (any length). */
  ground(dir: Vec3): Ground {
    const h = this.sampleWithNormal(dir);
    return {
      radius: h.radius * this.radius,
      height: h.height,
      normal: [h.nx, h.ny, h.nz],
      land: h.height > this.seaLevel,
    };
  }

  /** Distance of the terrain from the centre under a direction, in metres. */
  groundRadius(dir: Vec3): number {
    return this.sample(dir).radius * this.radius;
  }

  /**
   * Where a walker (a player on foot, an enemy) may stand: the one rule of the world. Never on a lot (a building
   * stands there). On poured ground anywhere (the city's streets, the Loop and its causeways, bowls, even a bowl's floor
   * dug below the sea, links and lanes: all of it joins the Loop). Elsewhere on natural ground that is dry (over the sea
   * by WALK.dry) and on the landmass the city stands on (the largest: islands are out of reach). Allocation-free.
   */
  walkable(dir: Vec3): boolean {
    const u = this.unitDir;
    const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    u[0] = dir[0] / l;
    u[1] = dir[1] / l;
    u[2] = dir[2] / l;
    const h = this.sample(u);
    if (this.lots.length && this.lotAt(u, 0)) return false;
    if (this.pouredHit) return true;
    if (h.radius * this.radius <= this.waterRadius + WALK.dry) return false;
    return this.onMainland(u);
  }

  isLand(dir: Vec3): boolean {
    return this.sample(dir).height > this.seaLevel;
  }

  /** The ground's tilt under a direction, in radians from level. */
  slope(dir: Vec3): number {
    const h = this.sampleWithNormal(dir);
    const d = normalize(dir);
    return Math.acos(Math.min(1, h.nx * d[0] + h.ny * d[1] + h.nz * d[2]));
  }

  /**
   * The terrain vertex nearest a direction. `hint` (a vertex near the answer, such as last tick's) makes it a step
   * or two; without one it starts from a cube-map cell and walks downhill on the mesh.
   */
  nearestVertex(dir: Vec3, hint = -1): number {
    let v = hint >= 0 ? hint : this.cellVertex[cellOf(dir[0], dir[1], dir[2])];
    if (v < 0) v = 0;
    const D = this.dirs;
    const nb = this.neighbors;
    let best = D[v * 3] * dir[0] + D[v * 3 + 1] * dir[1] + D[v * 3 + 2] * dir[2];
    for (;;) {
      let next = -1;
      for (let k = 0; k < 6; k++) {
        const n = nb[v * 6 + k];
        if (n < 0) continue;
        const d = D[n * 3] * dir[0] + D[n * 3 + 1] * dir[1] + D[n * 3 + 2] * dir[2];
        if (d > best) {
          best = d;
          next = n;
        }
      }
      if (next < 0) return v;
      v = next;
    }
  }

  /** Is the direction on the main landmass (judged by its nearest vertex)? */
  onMainland(dir: Vec3, hint = -1): boolean {
    return this.mainland[this.nearestVertex(dir, hint)] === 1;
  }

  vertexDir(v: number): Vec3 {
    return [this.dirs[v * 3], this.dirs[v * 3 + 1], this.dirs[v * 3 + 2]];
  }

  /**
   * A random point on the main landmass at least `minMetres` (along the ground) from every direction in `avoid`.
   * When no try is far enough, the try farthest from them all.
   */
  randomDrySpot(rng: Rng, avoid: readonly Vec3[], minMetres: number, tries = 48): Vec3 {
    let best: Vec3 = this.vertexDir(this.mainlandVerts[0]);
    let bestDist = -1;
    for (let i = 0; i < tries; i++) {
      const d = this.vertexDir(this.mainlandVerts[Math.floor(rng.next() * this.mainlandVerts.length)]);
      // Never inside a building: a lot (and a metre round it) is no dry spot.
      if (this.lotAt(d, SPAWN.clearOfLots)) continue;
      const m = this.minDistance(d, avoid);
      if (m >= minMetres) return d;
      if (m > bestDist) {
        bestDist = m;
        best = d;
      }
    }
    return best;
  }

  /** The spawn point farthest from everything in `avoid`, ties broken by `rng` so players do not stack. */
  farthestSpawn(rng: Rng, avoid: readonly Vec3[], goodEnough: number): Vec3 {
    const start = Math.floor(rng.next() * this.spawnPoints.length);
    let best = this.spawnPoints[start];
    let bestDist = -1;
    for (let i = 0; i < this.spawnPoints.length; i++) {
      const p = this.spawnPoints[(start + i) % this.spawnPoints.length];
      const m = this.minDistance(p, avoid);
      if (m >= goodEnough) return p;
      if (m > bestDist) {
        bestDist = m;
        best = p;
      }
    }
    return best;
  }

  /**
   * Where someone who rode into the sea at `dir` is put back: the nearest place to the coast there where a board left
   * alone stays out of the water. A pure function of the world and `dir` (no randomness): the same entry, the same
   * place. Looked for in rings round the coast nearest `dir`, out to SHORE.search metres, nearest first; a place is
   * - ground a board rides (`walkable`: dry main landmass or poured, never a lot), SHORE.clearOfLots off every lot and
   *   clear of every skate piece, tree, rock and house (`shoreSolids`);
   * - nearly level (SHORE.maxSlope) and SHORE.fromWater metres from the water all round;
   * - facing away from the sea (turned up to a radian either way) with SHORE.ahead metres clear ahead;
   * - one a board let go there, facing that way, stays at (`staysPut`: rolled downhill along its heading against its
   *   wheels' drag for SHORE.rollSeconds, it neither reaches the water nor goes more than SHORE.roam metres).
   * Where the coast has none (a cliff, a quay wall, a narrow beach under the city's edge): the spawn point nearest
   * `dir`, facing its clear run (spawn points are always sound).
   */
  nearestShore(dir: Vec3): Shore {
    const d = normalize(dir);
    const R = this.radius;
    let c: Vec3 = d;
    if (this.coastVerts.length) {
      let coast = this.coastVerts[0];
      let best = -2;
      for (let i = 0; i < this.coastVerts.length; i++) {
        const v = this.coastVerts[i];
        const x = this.dirs[v * 3] * d[0] + this.dirs[v * 3 + 1] * d[1] + this.dirs[v * 3 + 2] * d[2];
        if (x > best) {
          best = x;
          coast = v;
        }
      }
      c = this.vertexDir(coast);
    }
    const reach = (SHORE.search + SHORE.ahead + 8) / R;
    const solids = this.shoreSolids().filter((s) => dot(s.dir, c) > Math.cos(reach));
    const t0 = anyTangent(c);
    for (let m = 0; m <= SHORE.search; m += SHORE.ring) {
      const n = m === 0 ? 1 : Math.ceil((2 * Math.PI * m) / SHORE.spacing);
      for (let k = 0; k < n; k++) {
        const p = m === 0 ? c : moveAlong(c, turnTangent(c, t0, (2 * Math.PI * k) / n), m / R);
        const heading = this.shoreAt(p, d, solids);
        if (heading) return { dir: p, heading };
      }
    }
    let spawn = this.spawnPoints[0];
    for (const s of this.spawnPoints) if (dot(s, d) > dot(spawn, d)) spawn = s;
    const away = tangentToward(spawn, d);
    return { dir: spawn, heading: this.spawnHeading(spawn) ?? (away ? [-away[0], -away[1], -away[2]] : anyTangent(spawn)) };
  }

  /** The heading a rider put back at `p` (out of the sea at `entry`) faces, or null when `p` is no such place. */
  private shoreAt(p: Vec3, entry: Vec3, solids: readonly ShoreSolid[]): Vec3 | null {
    if (!this.walkable(p) || this.slope(p) > SHORE.maxSlope || this.lotAt(p, SHORE.clearOfLots)) return null;
    if (this.inSolid(p, solids)) return null;
    const R = this.radius;
    const t0 = anyTangent(p);
    for (let m = 1; m <= SHORE.fromWater; m += 1) {
      for (let k = 0; k < 16; k++) if (this.wet(moveAlong(p, turnTangent(p, t0, (k * Math.PI) / 8), m / R))) return null;
    }
    const toSea = tangentToward(p, entry);
    const away: Vec3 = toSea ? [-toSea[0], -toSea[1], -toSea[2]] : t0;
    for (const turn of SHORE.turns) {
      const h = turnTangent(p, away, turn);
      if (this.clearAhead(p, h, solids) && this.staysPut(p, h)) return h;
    }
    return null;
  }

  /** Sea (or anything else a board cannot ride that is not a building): where a rolling board would bail. */
  private wet(d: Vec3): boolean {
    return !this.walkable(d) && !this.lotAt(d, 0);
  }

  /** SHORE.ahead metres along `h` from `p`: ground a board rides, off the lots, clear of the solids. */
  private clearAhead(p: Vec3, h: Vec3, solids: readonly ShoreSolid[]): boolean {
    const R = this.radius;
    for (let m = 0.5; m <= SHORE.ahead; m += 0.5) {
      const a = moveAlong(p, h, m / R);
      if (!this.walkable(a) || this.lotAt(a, SHORE.clearOfLots) || this.inSolid(a, solids)) return false;
    }
    return true;
  }

  /**
   * A board let go at rest at `p` facing `h`: it rolls along its heading (its wheels hold it sideways) with gravity's
   * pull along the ground and its wheels' drag, for SHORE.rollSeconds. False when it reaches the water or rolls more
   * than SHORE.roam metres (off down a slope inland it would run on, and a rider wants to start where they were put).
   */
  private staysPut(p: Vec3, h: Vec3): boolean {
    const R = this.radius;
    const dt = 0.05;
    const e = 0.25;
    let s = 0;
    let v = 0;
    for (let t = 0; t < SHORE.rollSeconds; t += dt) {
      const ahead = this.groundRadius(moveAlong(p, h, (s + e) / R));
      const behind = this.groundRadius(moveAlong(p, h, (s - e) / R));
      const rise = (ahead - behind) / (2 * e);
      const pull = -GRAVITY * rise / Math.sqrt(1 + rise * rise);
      // Drag holds a board at rest on a grade it cannot overcome, and slows one rolling.
      if (v === 0 && Math.abs(pull) <= SHORE.drag) return true;
      v += (pull - Math.sign(v || pull) * SHORE.drag) * dt;
      s += v * dt;
      if (Math.abs(s) > SHORE.roam || this.wet(moveAlong(p, h, s / R))) return false;
      if (Math.abs(v) < 0.02 && Math.abs(pull) <= SHORE.drag) return true;
    }
    return true;
  }

  private inSolid(d: Vec3, solids: readonly ShoreSolid[]): boolean {
    for (const s of solids) if ((1 - dot(s.dir, d)) * 2 * this.radius * this.radius < s.clear * s.clear) return true;
    return false;
  }

  /** What a board put back on the shore must not stand in: every skate piece (its pad and skirt), tree, rock, house. */
  private shoreSolids(): readonly ShoreSolid[] {
    if (this.shoreSolidList) return this.shoreSolidList;
    const R = this.radius;
    const out: ShoreSolid[] = [];
    for (const set of this.props.sets) {
      const k = SOLID_CLEAR[set.kind];
      if (k === undefined) continue;
      for (let i = 0; i < set.count; i++) {
        out.push({ dir: normalize([set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]]), clear: k * set.scales[i] * R + SHORE.clearOfSolids });
      }
    }
    for (const s of this.spots) {
      const shape = SPOT_SHAPES[s.kind];
      out.push({ dir: s.dir, clear: Math.hypot(shape.halfWidth, shape.halfLength) + SPOT_SKIRT + SHORE.clearOfSolids });
    }
    this.shoreSolidList = out;
    return out;
  }

  private minDistance(d: Vec3, avoid: readonly Vec3[]): number {
    let m = Infinity;
    for (const a of avoid) m = Math.min(m, arcMetres(d, a, this.radius));
    return m;
  }

  /** The coarse (shaped) terrain's radius in metres under a direction, without the poured ground. */
  coarseRadius(dir: Vec3): number {
    this.coarse(dir);
    return this.hit.radius * this.radius;
  }

  /** The ground under a direction: the coarse terrain, or the poured ground where that stands higher. */
  private sample(dir: Vec3): SurfaceHit {
    this.pouredHit = false;
    const field = this.field;
    if (field) {
      const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
      const u = this.unitDir;
      u[0] = dir[0] / l;
      u[1] = dir[1] / l;
      u[2] = dir[2] / l;
      // Inside the city's outline the natural terrain is gone: the street is the ground, and the coarse mesh is not read.
      const city = this.cityGround;
      if (city && city.covers(u)) {
        const r = field.surface(u) / this.radius;
        const h = this.hit;
        h.radius = r;
        h.height = (r - 1) / this.relief;
        h.nx = u[0];
        h.ny = u[1];
        h.nz = u[2];
        this.pouredHit = true;
        return h;
      }
      this.coarse(dir);
      if (field.mayBePoured(u)) {
        const r = field.surface(u) / this.radius;
        if (r > this.hit.radius) {
          this.hit.radius = r;
          this.hit.height = (r - 1) / this.relief;
          this.pouredHit = true;
        }
      }
      return this.hit;
    }
    this.coarse(dir);
    return this.hit;
  }

  /** A sample whose normal is the poured ground's where it is poured. */
  private sampleWithNormal(dir: Vec3): SurfaceHit {
    const h = this.sample(dir);
    if (this.pouredHit) {
      const n = this.pouredNormal(normalize(dir));
      h.nx = n[0];
      h.ny = n[1];
      h.nz = n[2];
    }
    return h;
  }

  /** The poured ground's normal under a unit direction, from its height 10 cm either way. */
  private pouredNormal(d: Vec3): Vec3 {
    const field = this.field!;
    const R = this.radius;
    const e = 0.1;
    const t1 = anyTangent(d);
    const t2 = cross(d, t1);
    const at = (a: Vec3, k: number): Vec3 => {
      const q = normalize([d[0] + (a[0] * k) / R, d[1] + (a[1] * k) / R, d[2] + (a[2] * k) / R]);
      const r = field.surface(q);
      return scale(q, Number.isNaN(r) ? this.coarseRadius(q) : r);
    };
    const n = normalize(cross(sub(at(t1, e), at(t1, -e)), sub(at(t2, e), at(t2, -e))));
    return dot(n, d) < 0 ? scale(n, -1) : n;
  }

  private coarse(dir: Vec3): SurfaceHit {
    if (!sampleSurface(this.terrain.mesh, dir[0], dir[1], dir[2], this.hit)) {
      // The locator misses only on a degenerate direction; read the nearest vertex instead.
      const v = this.nearestVertex(normalize(dir));
      const P = this.terrain.mesh.positions;
      this.hit.radius = Math.hypot(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
      this.hit.height = this.terrain.mesh.data[v * 4];
      [this.hit.nx, this.hit.ny, this.hit.nz] = this.vertexDir(v);
    }
    return this.hit;
  }

  /**
   * The terrain mesh's triangles that are not wholly under the city (all of them when there is none): inside the
   * outline the street is the ground, and the coarse terrain sunk under it is neither drawn nor collided. A triangle
   * with a vertex within half a metre of the outline stays, so the bank and the sea wall's foot keep their ground.
   */
  openTerrainIndices(): Uint32Array {
    const idx = this.terrain.mesh.indices!;
    const city = this.cityGround;
    if (!city) return idx as Uint32Array;
    if (this.openIndices) return this.openIndices;
    const V = this.dirs.length / 3;
    const under = new Uint8Array(V);
    const d: Vec3 = [0, 0, 0];
    const cosCap = Math.cos(Math.min(Math.PI, city.map.reach));
    for (let v = 0; v < V; v++) {
      d[0] = this.dirs[v * 3];
      d[1] = this.dirs[v * 3 + 1];
      d[2] = this.dirs[v * 3 + 2];
      if (dot(d, city.centre) < cosCap) continue;
      under[v] = city.map.boundary(d, BOUNDARY).d < -0.5 ? 1 : 0;
    }
    const out: number[] = [];
    for (let k = 0; k < idx.length; k += 3) if (!(under[idx[k]] && under[idx[k + 1]] && under[idx[k + 2]])) out.push(idx[k], idx[k + 1], idx[k + 2]);
    return (this.openIndices = Uint32Array.from(out));
  }

  private openIndices: Uint32Array | null = null;

  /** Builds the lots' index: each lot listed in every cell its footprint, grown by LOT_MARGIN, reaches into. */
  private indexLots(): void {
    this.lotAxesList = this.lots.map((l) => lotAxes(l));
    const N = this.lotCells();
    const lists = new Map<number, number[]>();
    const p: Vec3 = [0, 0, 0];
    this.lots.forEach((lot, li) => {
      const ax = this.lotAxesList[li];
      // A lattice finer than the smallest cell (cells shrink to about half toward a face's corners), over the footprint
      // grown by LOT_MARGIN and a step and a half more: a cell that only just reaches over the grown footprint's
      // corner holds none of its own lattice points, but one of the wider lattice's.
      const step = Math.min(1, (this.radius / N) * 0.9);
      const hx = lot.width / 2 + LOT_MARGIN + 1.5 * step;
      const hz = lot.depth / 2 + LOT_MARGIN + 1.5 * step;
      const kx = Math.ceil((2 * hx) / step);
      const kz = Math.ceil((2 * hz) / step);
      for (let a = 0; a <= kx; a++) {
        for (let b = 0; b <= kz; b++) {
          lotPoint(ax, -hx + (2 * hx * a) / kx, 0, -hz + (2 * hz * b) / kz, p);
          const c = cubeCell(p[0], p[1], p[2], N);
          const l = lists.get(c) ?? [];
          if (l[l.length - 1] !== li) l.push(li);
          lists.set(c, l);
        }
      }
    });
    const cells = 6 * N * N;
    this.lotStart = new Int32Array(cells + 1);
    let n = 0;
    for (let c = 0; c < cells; c++) {
      this.lotStart[c] = n;
      n += lists.get(c)?.length ?? 0;
    }
    this.lotStart[cells] = n;
    this.lotItems = new Int32Array(n);
    n = 0;
    for (let c = 0; c < cells; c++) for (const li of lists.get(c) ?? []) this.lotItems[n++] = li;
  }

  /** Cells per face edge of the lots' index: about 4 m at a face's middle. */
  private lotCells(): number {
    return Math.max(8, Math.ceil((2 * this.radius) / 4));
  }

  /**
   * The lot whose footprint, grown by `margin` metres, holds the ground under `dir` (any length), or null. Fast and
   * allocation-free for margins up to LOT_MARGIN (2 m); larger ones look at every lot.
   */
  lotAt(dir: Vec3, margin = 0): Lot | null {
    if (!this.lots.length) return null;
    if (margin > LOT_MARGIN) {
      for (let i = 0; i < this.lots.length; i++) if (lotContains(this.lots[i], this.lotAxesList[i], dir, margin)) return this.lots[i];
      return null;
    }
    const c = cubeCell(dir[0], dir[1], dir[2], this.lotCells());
    for (let k = this.lotStart[c]; k < this.lotStart[c + 1]; k++) {
      const i = this.lotItems[k];
      if (lotContains(this.lots[i], this.lotAxesList[i], dir, margin)) return this.lots[i];
    }
    return null;
  }

  private findSpawnPoints(): Vec3[] {
    const rng = new Rng(mixSeed(this.spec.params.seed, 0x5ba7));
    const R = this.radius;
    const solid: Array<{ dir: Vec3; clear: number }> = [];
    for (const set of this.props.sets) {
      const clear = set.kind === 'house' || set.kind === 'tower' ? SPAWN.clearOfHouses : SPAWN.clearOfProps;
      for (let i = 0; i < set.count; i++) {
        solid.push({ dir: normalize([set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]]), clear });
      }
    }
    // Nobody spawns on a pad or in front of a ramp.
    for (const s of this.spots) {
      const shape = SPOT_SHAPES[s.kind];
      solid.push({ dir: s.dir, clear: Math.hypot(shape.halfWidth, shape.halfLength) + SPOT_SKIRT + SPAWN.clearOfSpots });
    }
    const points: Vec3[] = [];
    for (let i = 0; i < SPAWN.tries && points.length < SPAWN.count; i++) {
      const d = this.vertexDir(this.mainlandVerts[Math.floor(rng.next() * this.mainlandVerts.length)]);
      if (this.slope(d) > SPAWN.maxSlope) continue;
      if (this.lotAt(d, SPAWN.clearOfLots)) continue;
      if (points.some((p) => arcMetres(p, d, R) < SPAWN.spacing)) continue;
      // Chord distance is close enough at these few metres.
      if (solid.some((s) => (1 - dot(s.dir, d)) * 2 * R * R < s.clear * s.clear)) continue;
      points.push(d);
    }
    if (points.length === 0) points.push(this.vertexDir(this.mainlandVerts[0]));
    return points;
  }
}

/**
 * Builds the round's world from its seed, re-rolling (deterministically) while the main landmass is too poor. Each
 * attempt is judged on its untouched terrain; only the one kept is built in full and poured.
 */
export function buildGameWorld(seed: number, options: WorldOptions = {}): GameWorld {
  const terraform = options.terraform ?? TERRAFORM;
  let best: { spec: WorldSpec; base: Untouched } | null = null;
  for (let attempt = 0; attempt < LANDMASS.maxAttempts; attempt++) {
    const spec = worldSpec(seed, attempt, terraform);
    const base = untouched(spec);
    const { mainlandShare, landShare } = base.land;
    const ok = mainlandShare >= LANDMASS.minShare && mainlandShare >= LANDMASS.minOfLand * landShare;
    if (ok || !best || mainlandShare > best.base.land.mainlandShare) best = { spec, base };
    if (ok) break;
  }
  UNTOUCHED.set(best!.spec, best!.base);
  return new GameWorld(best!.spec);
}

/** The main landmass, its share and its coast, from per-vertex heights. */
function findLand(data: Float32Array, neighbors: Int32Array, seaLevel: number) {
  const V = data.length / 4;
  const { mainland, landCount, mainCount } = largestLandmass(V, neighbors, data, seaLevel);
  const mainVerts: number[] = [];
  const coast: number[] = [];
  for (let v = 0; v < V; v++) {
    if (!mainland[v]) continue;
    mainVerts.push(v);
    for (let k = 0; k < 6; k++) {
      const n = neighbors[v * 6 + k];
      if (n >= 0 && !mainland[n]) {
        coast.push(v);
        break;
      }
    }
  }
  return { mainland, landShare: landCount / V, mainlandShare: mainCount / V, mainVerts: Int32Array.from(mainVerts), coast: Int32Array.from(coast) };
}

function largestLandmass(V: number, nb: Int32Array, data: Float32Array, seaLevel: number) {
  const comp = new Int32Array(V).fill(-1);
  const stack: number[] = [];
  let landCount = 0;
  let mainCount = 0;
  let mainId = -1;
  for (let v = 0; v < V; v++) {
    if (comp[v] >= 0 || data[v * 4] <= seaLevel) continue;
    let n = 0;
    comp[v] = v;
    stack.push(v);
    while (stack.length) {
      const a = stack.pop()!;
      n++;
      for (let k = 0; k < 6; k++) {
        const b = nb[a * 6 + k];
        if (b >= 0 && comp[b] < 0 && data[b * 4] > seaLevel) {
          comp[b] = v;
          stack.push(b);
        }
      }
    }
    landCount += n;
    if (n > mainCount) {
      mainCount = n;
      mainId = v;
    }
  }
  const mainland = new Uint8Array(V);
  for (let v = 0; v < V; v++) if (comp[v] === mainId && mainId >= 0) mainland[v] = 1;
  return { mainland, landCount, mainCount };
}

function cellOf(x: number, y: number, z: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  let face: number;
  let u: number;
  let v: number;
  if (ax >= ay && ax >= az) {
    face = x > 0 ? 0 : 1;
    u = y / ax;
    v = z / ax;
  } else if (ay >= az) {
    face = y > 0 ? 2 : 3;
    u = x / ay;
    v = z / ay;
  } else {
    face = z > 0 ? 4 : 5;
    u = x / az;
    v = y / az;
  }
  const i = Math.min(CELLS - 1, Math.floor(((u + 1) / 2) * CELLS));
  const j = Math.min(CELLS - 1, Math.floor(((v + 1) / 2) * CELLS));
  return (face * CELLS + i) * CELLS + j;
}

/** Removes instances from a prop set in place (the arrays keep their length; `count` shrinks). */
function removeProps(set: PropSet, indices: readonly number[]): void {
  const gone = new Set(indices);
  const per: Array<[Float32Array | Uint8Array, number]> = [
    [set.positions, 3],
    [set.ups, 3],
    [set.forwards, 3],
    [set.scales, 1],
    [set.colors, 3],
    [set.colors2, 3],
    [set.variants, 1],
  ];
  let n = 0;
  for (let i = 0; i < set.count; i++) {
    if (gone.has(i)) continue;
    if (n !== i) for (const [a, k] of per) a.copyWithin(n * k, i * k, i * k + k);
    n++;
  }
  set.count = n;
}
