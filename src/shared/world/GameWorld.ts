/**
 * A round's world as the game sees it: the terrain and props from the planet generator, plus the questions the
 * room and the client ask of them (ground under a direction, land or sea, the main landmass, spawn points, shores,
 * villages). A pure function of the spec, so every client and the room build the same one.
 */
import { Rng, mixSeed } from '../../core/rng';
import { generateTerrain, type TerrainResult } from '../../planet/generator';
import { buildNeighbors } from '../../planet/icosphere';
import { effectiveHeightScale, shapeParamsOf } from '../../planet/params';
import { placeProps, sampleSurface, type PropPlacement, type PropSet, type SurfaceHit } from '../../planet/props';
import { arcMetres, dot, normalize, tangentToward, type Vec3 } from '../math';
import { anyTangent } from '../frame';
import { MAX_PROPS, TERRAIN_FREQUENCY } from './constants';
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

  private readonly dirs: Float32Array;
  private readonly neighbors: Int32Array;
  private readonly mainlandVerts: Int32Array;
  private readonly coastVerts: Int32Array;
  private readonly cellVertex: Int32Array;
  private readonly hit: SurfaceHit = { radius: 0, height: 0, nx: 0, ny: 1, nz: 0 };

  constructor(spec: WorldSpec) {
    const t0 = performance.now();
    this.spec = spec;
    this.radius = spec.radius;
    this.seaLevel = spec.params.seaLevel;
    this.terrain = generateTerrain(shapeParamsOf(spec.params, TERRAIN_FREQUENCY));
    this.props = placeProps(this.terrain.mesh, spec.params, MAX_PROPS);
    this.buildMs = performance.now() - t0;

    const mesh = this.terrain.mesh;
    if (!mesh.indices) throw new Error('GameWorld needs an indexed terrain mesh (lowPoly is off for Pocket worlds)');
    const V = mesh.positions.length / 3;
    this.dirs = new Float32Array(V * 3);
    for (let v = 0; v < V; v++) {
      const x = mesh.positions[v * 3];
      const y = mesh.positions[v * 3 + 1];
      const z = mesh.positions[v * 3 + 2];
      const l = Math.hypot(x, y, z);
      this.dirs[v * 3] = x / l;
      this.dirs[v * 3 + 1] = y / l;
      this.dirs[v * 3 + 2] = z / l;
    }
    this.neighbors = buildNeighbors(V, mesh.indices);

    const { mainland, landCount, mainCount } = largestLandmass(V, this.neighbors, mesh.data, this.seaLevel);
    this.mainland = mainland;
    this.landShare = landCount / V;
    this.mainlandShare = mainCount / V;
    const mainVerts: number[] = [];
    const coast: number[] = [];
    for (let v = 0; v < V; v++) {
      if (!mainland[v]) continue;
      mainVerts.push(v);
      for (let k = 0; k < 6; k++) {
        const n = this.neighbors[v * 6 + k];
        if (n >= 0 && !mainland[n]) {
          coast.push(v);
          break;
        }
      }
    }
    this.mainlandVerts = Int32Array.from(mainVerts);
    this.coastVerts = Int32Array.from(coast);

    this.cellVertex = new Int32Array(6 * CELLS * CELLS).fill(-1);
    for (let v = 0; v < V; v++) {
      const c = cellOf(this.dirs[v * 3], this.dirs[v * 3 + 1], this.dirs[v * 3 + 2]);
      if (this.cellVertex[c] < 0) this.cellVertex[c] = v;
    }

    this.villages = this.props.villages.map((v) => ({ dir: normalize(v.dir), radius: v.radius * this.radius }));
    // The mesh's radius is 1 + height · relief (generator.ts); the renderer draws the sea at the sea level's radius.
    const relief = effectiveHeightScale(shapeParamsOf(spec.params, TERRAIN_FREQUENCY));
    this.waterRadius = this.radius * (1 + this.seaLevel * relief);
    const layout = layoutSpots(this, spec.params.seed);
    this.spots = layout.spots;
    // The trees and rocks that stood where the spots are go, before anyone draws or collides with them.
    for (const [si, gone] of layout.cleared) removeProps(this.props.sets[si], gone);
    this.spawnPoints = this.findSpawnPoints();
  }

  /** The ground under a direction (any length). */
  ground(dir: Vec3): Ground {
    const h = this.sample(dir);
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
    const h = this.sample(dir);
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

  private sample(dir: Vec3): SurfaceHit {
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

/** Builds the round's world from its seed, re-rolling (deterministically) while the main landmass is too poor. */
export function buildGameWorld(seed: number): GameWorld {
  let best: GameWorld | null = null;
  for (let attempt = 0; attempt < LANDMASS.maxAttempts; attempt++) {
    const w = new GameWorld(worldSpec(seed, attempt));
    if (w.mainlandShare >= LANDMASS.minShare && w.mainlandShare >= LANDMASS.minOfLand * w.landShare) return w;
    if (!best || w.mainlandShare > best.mainlandShare) best = w;
  }
  return best!;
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
