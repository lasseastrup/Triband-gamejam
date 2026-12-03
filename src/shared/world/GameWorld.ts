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
import { arcMetres, cross, dot, normalize, scale, sub, tangentToward, type Vec3 } from '../math';
import { anyTangent } from '../frame';
import { MAX_PROPS, TERRAFORM, TERRAIN_FREQUENCY } from './constants';
import { Fingerprint, LandformField, planLandforms, type District, type Landform, type PlanWorld, type Ribbon } from './landforms';
import { worldSpec, type WorldSpec } from './spec';
import { layoutSpots, SPOT_SHAPES, SPOT_SKIRT, type Spot } from './spots';

/** The sea is out of bounds, so play happens on one connected landmass; these say when it is big enough. */
export const LANDMASS = {
  /** The main landmass covers at least this share of the planet... */
  minShare: 0.4,
  /** ...and holds at least this share of all the land (the rest is islands nobody can reach). */
  minOfLand: 0.8,
  /** Worlds tried per seed before the best one is taken anyway. */
  maxAttempts: 6,
};

/** Spawn points: on the main landmass, fairly flat, clear of props, spread out. */
const SPAWN = {
  count: 48,
  spacing: 12,
  maxSlope: 0.2,
  clearOfProps: 3,
  clearOfHouses: 6,
  /** Metres beyond a spot's pad and skirt. */
  clearOfSpots: 3,
  tries: 1500,
};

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
  /** The Loop: the closed line round the planet (its centre line is `loop.knot(i)` for i < `loop.n`), or null. */
  readonly loop: Ribbon | null = null;
  /** Per spawn point: a heading along the concrete it stands on (unit tangent), when terraformed. */
  readonly spawnHeadings: readonly Vec3[] = [];
  /** Share of the main landmass's vertices that are poured over or shaped (0 when not terraformed). */
  readonly shapedShare: number = 0;
  /** Milliseconds planning and grading the landforms took (0 when off), and notes from the planning. */
  readonly terraformMs: number = 0;
  readonly terraformNotes: readonly string[] = [];
  /** The landforms' spatial index (null when off). */
  readonly field: LandformField | null = null;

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
      const plan = planLandforms(this.planWorld(), spec.params.seed);
      this.landforms = plan.landforms;
      this.districts = plan.districts;
      this.loop = plan.loop;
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
      const sp = this.loopSpawns(this.loop);
      this.spawnPoints = sp.points;
      this.spawnHeadings = sp.headings;
    } else this.spawnPoints = this.findSpawnPoints();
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
  private loopSpawns(loop: Ribbon): { points: Vec3[]; headings: Vec3[] } {
    const points: Vec3[] = [];
    const headings: Vec3[] = [];
    const step = Math.max(SPAWN.spacing, loop.length / SPAWN.count);
    for (let s = 3; s < loop.length - 3 && points.length < SPAWN.count; s += step) {
      // Not on a feature or just before one: a clear run ahead.
      if (loop.features.some((f) => s > f.s0 - 4 && s < f.s1 + 1)) continue;
      const i = loop.knotAtS(s);
      const d = loop.knot(i);
      if (this.landforms.some((lf) => lf.kind === 'link' && !Number.isNaN(lf.surface(d)))) continue;
      points.push(d);
      headings.push(tangentToward(d, loop.knot((i + 1) % loop.n)) ?? anyTangent(d));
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
   * plaza's or bowl's centre, axes, size and level), every spot (kind, centre, heading) and every spawn point and
   * heading. Two machines that built the same world agree on it; one that built anything else almost surely does not.
   */
  get fingerprint(): number {
    if (this.fingerprintValue === null) {
      const f = new Fingerprint().int(this.spec.seed).int(this.spec.attempt).int(this.spec.terraform ? 1 : 0).mm(this.radius);
      f.landforms(this.landforms);
      const R = this.radius;
      f.int(this.spots.length);
      for (const s of this.spots) f.text(s.kind).mms([s.dir[0] * R, s.dir[1] * R, s.dir[2] * R, ...s.heading]);
      f.int(this.spawnPoints.length);
      this.spawnPoints.forEach((p, i) => {
        f.mms([p[0] * R, p[1] * R, p[2] * R]);
        const h = this.spawnHeadings[i];
        if (h) f.mms(h);
      });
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

  /** Where someone who rode into the sea at `dir` is put back: the nearest shore, a little inland. */
  nearestShore(dir: Vec3): Shore {
    const d = normalize(dir);
    if (this.coastVerts.length === 0) return { dir: d, heading: anyTangent(d) };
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
    // A few steps inland, each to the mainland neighbour farthest from the water.
    let v = coast;
    for (let step = 0; step < 3; step++) {
      let next = -1;
      let far = this.dot(v, d);
      for (let k = 0; k < 6; k++) {
        const n = this.neighbors[v * 6 + k];
        if (n < 0 || !this.mainland[n]) continue;
        const x = this.dot(n, d);
        if (x < far) {
          far = x;
          next = n;
        }
      }
      if (next < 0) break;
      v = next;
    }
    const at = this.vertexDir(v);
    const toWater = tangentToward(at, d);
    const heading: Vec3 = toWater ? [-toWater[0], -toWater[1], -toWater[2]] : anyTangent(at);
    return { dir: at, heading };
  }

  private minDistance(d: Vec3, avoid: readonly Vec3[]): number {
    let m = Infinity;
    for (const a of avoid) m = Math.min(m, arcMetres(d, a, this.radius));
    return m;
  }

  private dot(v: number, d: Vec3): number {
    return this.dirs[v * 3] * d[0] + this.dirs[v * 3 + 1] * d[1] + this.dirs[v * 3 + 2] * d[2];
  }

  /** The coarse (shaped) terrain's radius in metres under a direction, without the poured ground. */
  coarseRadius(dir: Vec3): number {
    this.coarse(dir);
    return this.hit.radius * this.radius;
  }

  /** The ground under a direction: the coarse terrain, or the poured ground where that stands higher. */
  private sample(dir: Vec3): SurfaceHit {
    this.coarse(dir);
    this.pouredHit = false;
    const field = this.field;
    if (field) {
      const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
      const u = this.unitDir;
      u[0] = dir[0] / l;
      u[1] = dir[1] / l;
      u[2] = dir[2] / l;
      if (field.mayBePoured(u)) {
        const r = field.surface(u) / this.radius;
        if (r > this.hit.radius) {
          this.hit.radius = r;
          this.hit.height = (r - 1) / this.relief;
          this.pouredHit = true;
        }
      }
    }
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
