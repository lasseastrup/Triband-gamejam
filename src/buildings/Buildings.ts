import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GROUND_GROUPS } from '../skate/chassis.js';
import { SHADOW_LAYER } from '../render/SunShadow';
import type { QualityLevel } from '../render/quality';
import type { Vec3 } from '../shared/math';
import { lotAxes, type Lot } from '../shared/world/lots';
import type { DressingLight } from '../dressing/material';
import { designBuilding, type BuildingDesign, type DesignContext, type Side } from './design';
import { buildInto, type BuildQuality, type NeighbourProfile } from './geometry';
import { cityContexts, findGaps, worldPlan, type BuildingsPlan, type GapWall } from './city';
import { createBuildingMaterial, type BuildingUniforms } from './material';
import { Mesher, type ColliderArrays, type MeshArrays } from './mesher';
import { findEaveRoom, findNeighbours, nearLots, type Placed } from './row';

type Rapier = typeof RAPIER_NS;

/**
 * The buildings that stand on a planet's lots, drawn: one merged mesh for all of them (one draw call, and one more in
 * the sun's shadow pass), one trimesh collider per building. `update` sets two uniforms: nothing is allocated per
 * frame. The group is in planet metres, like the dressing's: hang it under PlanetWorld.visuals.
 */

export interface BuildingsParams {
  /** The round's world: its `lots` when it has them. */
  world: object;
  quality: QualityLevel;
  /** The planet's light uniforms (PlanetView.uniforms), shared so the buildings stand in the planet's light. */
  light?: DressingLight;
  /** Lots to build instead of the world's (the dev page's provisional ones). */
  lots?: readonly Lot[];
}

export interface BuildingsStats {
  lots: number;
  /** Landmarks the lots asked for beyond the first (built as flats instead): only lots without a plan (a dev page's). */
  demoted: number;
  byUse: Record<string, number>;
  /** Lot id to landmark style. */
  landmarks: Record<number, string>;
  /** Gaps between buildings closed by a wall (city.ts findGaps). */
  gaps: number;
  /** The longest slice of the bake (ms; 0 when prewarmed): the most it held a frame. */
  longestSlice: number;
  /** Shared walls found (joined sides with a neighbour on them). */
  joins: number;
  triangles: number;
  vertices: number;
  drawCalls: number;
  /** Milliseconds: designs and neighbours, meshing, and the whole constructor. */
  ms: { design: number; mesh: number; total: number };
}

/** What a planet's buildings bake into, before any GPU object exists. */
export interface BakedBuildings {
  lots: Lot[];
  designs: BuildingDesign[];
  /** What the plan told each lot (empty without a plan). */
  contexts: DesignContext[];
  /** The gaps closed by a wall. */
  gaps: GapWall[];
  /** The longest slice of the bake and how many there were (one for a bake in one go). */
  longest: number;
  slices: number;
  mesh: MeshArrays;
  colliders: ColliderArrays[];
  joins: number;
  demoted: number;
  ms: { design: number; mesh: number };
}

/** The lots a world hands over (none yet: the streets are still to come). */
export function worldLots(world: object): readonly Lot[] {
  return (world as { lots?: readonly Lot[] }).lots ?? [];
}

/** One landmark a planet, the tallest asked for: the others are built as flats (lots without a plan only). */
function oneLandmark(lots: readonly Lot[]): { lots: Lot[]; demoted: number } {
  let keep = -1;
  for (let i = 0; i < lots.length; i++) {
    if (lots[i].use !== 'landmark') continue;
    if (keep < 0 || lots[i].storeys > lots[keep].storeys || (lots[i].storeys === lots[keep].storeys && lots[i].id < lots[keep].id)) keep = i;
  }
  let demoted = 0;
  const out = lots.map((l, i) => {
    if (l.use !== 'landmark' || i === keep) return l;
    demoted++;
    return { ...l, use: 'flats' as const, storeys: Math.min(l.storeys, 6) };
  });
  return { lots: out, demoted };
}

/** Lots designed per slice, and buildings meshed per slice, before the clock is looked at again. */
const DESIGN_SLICE = 40;
const NEIGHBOUR_SLICE = 60;
const MESH_SLICE = 6;

/**
 * A bake in slices: `step(ms)` works for about that long and says whether it is done, so a loading screen can bake a
 * planet's buildings over several frames without holding any of them (`Buildings.prewarmAsync`, `Buildings.create`).
 * Stages: the designs (with the plan's contexts), the neighbours on joined sides and the room each eave has, the gaps
 * to close, the meshes (one
 * mesher kept between slices), the arrays. The result is the same, to the byte, however it is sliced.
 */
export class BuildingBake {
  private stage = 0;
  private i = 0;
  private readonly lots: Lot[];
  private readonly demoted: number;
  private readonly contexts: DesignContext[];
  private readonly placed: Placed[] = [];
  private neighbours: Partial<Record<Side, NeighbourProfile[]>>[] = [];
  private gaps: GapWall[] = [];
  private gapsBy: { a: [number, number]; b: [number, number]; bFront: [number, number] }[][] = [];
  private eaves: Partial<Record<Side, number>>[] = [];
  private near: number[][] = [];
  private readonly colliders: ColliderArrays[] = [];
  private readonly mesher = new Mesher();
  private mesh: MeshArrays | null = null;
  private readonly ms = { design: 0, mesh: 0 };
  /** The longest slice (milliseconds). */
  longest = 0;
  slices = 0;

  constructor(
    lots: readonly Lot[],
    private readonly quality: BuildQuality,
    private readonly plan: BuildingsPlan | null = null,
  ) {
    // With a plan every landmark is built as one; without (a dev page's lots), one a planet as before.
    const one = plan ? { lots: lots.slice(), demoted: 0 } : oneLandmark(lots);
    this.lots = one.lots;
    this.demoted = one.demoted;
    this.contexts = cityContexts(plan, this.lots);
  }

  get done(): boolean {
    return this.stage >= 5;
  }

  /** Works for about `budget` milliseconds (at least one unit of work); true when the bake is done. */
  step(budget = Infinity): boolean {
    const t0 = performance.now();
    while (!this.done) {
      const s0 = performance.now();
      this.unit();
      const dt = performance.now() - s0;
      if (this.stage <= 2) this.ms.design += dt;
      else this.ms.mesh += dt;
      if (performance.now() - t0 >= budget) break;
    }
    const took = performance.now() - t0;
    this.longest = Math.max(this.longest, took);
    this.slices++;
    return this.done;
  }

  private unit(): void {
    const n = this.lots.length;
    switch (this.stage) {
      case 0: {
        const end = Math.min(n, this.i + DESIGN_SLICE);
        for (; this.i < end; this.i++) {
          const lot = this.lots[this.i];
          this.placed.push({ lot, axes: lotAxes(lot), design: designBuilding(lot, this.contexts[this.i]) });
        }
        if (this.i >= n) this.next();
        break;
      }
      case 1: {
        if (this.i === 0) {
          this.neighbours = this.placed.map(() => ({}));
          this.eaves = this.placed.map(() => ({}));
          this.near = nearLots(this.placed);
        }
        const end = Math.min(n, this.i + NEIGHBOUR_SLICE);
        findNeighbours(this.placed, this.i, end, this.neighbours, this.near);
        findEaveRoom(this.placed, this.i, end, this.eaves, this.near);
        this.i = end;
        if (this.i >= n) this.next();
        break;
      }
      case 2:
        this.gaps = findGaps(this.lots, this.placed.map((p) => p.axes), this.plan);
        this.gapsBy = this.lots.map(() => []);
        for (const g of this.gaps) this.gapsBy[g.owner].push({ a: g.a, b: g.b, bFront: g.bFront });
        this.mesher.reset();
        this.next();
        break;
      case 3: {
        const end = Math.min(n, this.i + MESH_SLICE);
        for (; this.i < end; this.i++) {
          const p = this.placed[this.i];
          this.colliders.push(buildInto(this.mesher, p.design, p.axes, { quality: this.quality, neighbours: this.neighbours[this.i], gaps: this.gapsBy[this.i], eaves: this.eaves[this.i] }));
        }
        if (this.i >= n) this.next();
        break;
      }
      case 4:
        this.mesh = this.mesher.arrays();
        this.next();
        break;
    }
  }

  private next(): void {
    this.stage++;
    this.i = 0;
  }

  /** The bake, once done (it finishes it first if not). */
  result(): BakedBuildings {
    if (!this.done) this.step();
    let joins = 0;
    for (const nb of this.neighbours) for (const list of Object.values(nb)) joins += list?.length ?? 0;
    return {
      lots: this.lots,
      designs: this.placed.map((p) => p.design),
      contexts: this.contexts,
      mesh: this.mesh!,
      colliders: this.colliders,
      joins,
      demoted: this.demoted,
      gaps: this.gaps,
      ms: { design: this.ms.design, mesh: this.ms.mesh },
      longest: this.longest,
      slices: this.slices,
    };
  }
}

/**
 * Designs, neighbours, gaps, mesh and colliders for a set of lots, in one go: pure arrays (tests and workers can call
 * it). With the world's plan (`world.city`) the buildings know their districts and landmarks.
 */
export function bakeBuildings(lots: readonly Lot[], quality: BuildQuality, plan: BuildingsPlan | null = null): BakedBuildings {
  return new BuildingBake(lots, quality, plan).result();
}

/** The GPU geometry of baked buildings (the attributes material.ts reads). */
export function buildingGeometry(mesh: MeshArrays): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(mesh.normal, 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(mesh.color, 4, true));
  g.setAttribute('aWall', new THREE.BufferAttribute(mesh.wall, 4));
  g.setAttribute('aStyle', new THREE.BufferAttribute(mesh.style, 4, false));
  g.setIndex(new THREE.BufferAttribute(mesh.index, 1));
  g.computeBoundingSphere();
  return g;
}

function qualityOf(q: QualityLevel): BuildQuality {
  return q;
}

/** Baked ahead by `prewarm`, by lot list and quality: the constructor takes it from here. */
const ready = new WeakMap<readonly Lot[], Map<BuildQuality, BakedBuildings>>();

/** A few lots of every use, to run the code once before a round (so its first build runs warm). */
function warmLots(): Lot[] {
  const uses: Lot['use'][] = ['home', 'shop', 'flats', 'works', 'landmark', 'shop'];
  const R = 80;
  return uses.map((use, i) => {
    const a = (i * 9) / R;
    return {
      id: i,
      district: i % 6,
      dir: [Math.sin(a), Math.cos(a), 0] as Vec3,
      level: R,
      front: [0, 0, 1] as Vec3,
      width: 8,
      depth: 10,
      storeys: use === 'landmark' ? 10 : 3,
      use,
      sides: ['joined', 'joined', 'yard'] as Lot['sides'],
      seed: 1000 + i,
    };
  });
}

/**
 * Gets the buildings ready while a round loads: runs the code once (so the real build runs warm) and, when the world
 * has lots, bakes them for `quality` so the constructor only makes the GPU objects. Returns the milliseconds it took.
 * In one go: on a big city it holds the thread for tens of milliseconds; `prewarmAsync` does the same in slices.
 */
export function prewarmBuildings(world?: object, quality: QualityLevel = 'medium'): number {
  const t0 = performance.now();
  bakeBuildings(warmLots(), qualityOf(quality));
  const lots = world ? worldLots(world) : [];
  if (lots.length) keep(lots, qualityOf(quality), bakeBuildings(lots, qualityOf(quality), worldPlan(world!)));
  return performance.now() - t0;
}

function keep(lots: readonly Lot[], q: BuildQuality, baked: BakedBuildings): void {
  let byQ = ready.get(lots);
  if (!byQ) ready.set(lots, (byQ = new Map()));
  byQ.set(q, baked);
}

/** Waits for the next turn of the event loop (a frame on a page that is drawing). */
function nextTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface PrewarmAsyncOptions {
  /** Milliseconds a slice works for before it lets the page draw (default 12). */
  sliceMs?: number;
  /** How to wait between slices (default: a timeout of 0). */
  yieldTo?: () => Promise<void>;
}

/**
 * `prewarm` in slices: bakes the world's buildings for `quality` a slice at a time (about `sliceMs` each), letting the
 * page draw between, and keeps the bake for the next constructor. Resolves to the milliseconds of work and the longest
 * slice.
 */
export async function prewarmBuildingsAsync(world: object, quality: QualityLevel = 'medium', opts: PrewarmAsyncOptions = {}): Promise<{ ms: number; longest: number; slices: number }> {
  const slice = opts.sliceMs ?? 12;
  const wait = opts.yieldTo ?? nextTurn;
  let work = 0;
  let longest = 0;
  let slices = 0;
  const timed = (f: () => void) => {
    const t0 = performance.now();
    f();
    const dt = performance.now() - t0;
    work += dt;
    longest = Math.max(longest, dt);
    slices++;
  };
  timed(() => bakeBuildings(warmLots(), qualityOf(quality)));
  const lots = worldLots(world);
  if (lots.length) {
    let job: BuildingBake | null = null;
    timed(() => (job = new BuildingBake(lots, qualityOf(quality), worldPlan(world))));
    for (;;) {
      await wait();
      let done = false;
      timed(() => (done = job!.step(slice)));
      if (done) break;
    }
    keep(lots, qualityOf(quality), job!.result());
  }
  return { ms: work, longest, slices };
}

export class Buildings {
  /** Bakes ahead (see prewarmBuildings), in one go or in slices. */
  static prewarm = prewarmBuildings;
  static prewarmAsync = prewarmBuildingsAsync;

  /** Bakes in slices (unless prewarmed), then builds: no frame held longer than a slice and the GPU objects. */
  static async create(params: BuildingsParams, opts: PrewarmAsyncOptions = {}): Promise<Buildings> {
    const lots = params.lots ?? worldLots(params.world);
    if (!params.lots && lots.length && !ready.get(lots)?.get(qualityOf(params.quality))) await prewarmBuildingsAsync(params.world, params.quality, opts);
    return new Buildings(params);
  }

  /** Everything drawn, in planet metres. */
  readonly group = new THREE.Group();
  readonly mesh: THREE.Mesh;
  readonly lots: readonly Lot[];
  readonly designs: readonly BuildingDesign[];
  /** What the plan told each lot (its district's kind and paint, its landmark style). */
  readonly contexts: readonly DesignContext[];
  /** The gaps between buildings closed by a wall. */
  readonly gaps: readonly GapWall[];
  readonly stats: BuildingsStats;
  readonly uniforms: BuildingUniforms;
  /** Whether the bake came from `prewarm`. */
  readonly prebaked: boolean;
  private readonly colliderArrays: ColliderArrays[];
  private readonly disposables: { dispose(): void }[] = [];

  constructor(params: BuildingsParams) {
    const t0 = performance.now();
    const lots = params.lots ?? worldLots(params.world);
    const q = qualityOf(params.quality);
    const pre = params.lots ? undefined : ready.get(lots)?.get(q);
    if (pre) ready.get(lots)!.delete(q);
    const baked = pre ?? bakeBuildings(lots, q, params.lots ? null : worldPlan(params.world));
    this.prebaked = !!pre;
    this.lots = baked.lots;
    this.designs = baked.designs;
    this.contexts = baked.contexts;
    this.gaps = baked.gaps;
    this.colliderArrays = baked.colliders;

    const g = buildingGeometry(baked.mesh);
    const mat = createBuildingMaterial(params.light);
    this.uniforms = mat.uniforms;
    this.mesh = new THREE.Mesh(g, mat.material);
    this.mesh.name = 'Buildings';
    this.mesh.matrixAutoUpdate = false;
    this.mesh.layers.enable(SHADOW_LAYER);
    this.mesh.visible = baked.mesh.index.length > 0;
    this.group.name = 'Buildings';
    this.group.add(this.mesh);
    this.disposables.push(g, mat.material);

    const byUse: Record<string, number> = {};
    for (const d of baked.designs) byUse[d.use] = (byUse[d.use] ?? 0) + 1;
    this.stats = {
      lots: baked.lots.length,
      demoted: baked.demoted,
      byUse,
      landmarks: Object.fromEntries(baked.designs.filter((d) => d.landmark).map((d) => [d.lotId, d.landmark!])),
      gaps: baked.gaps.length,
      longestSlice: pre ? 0 : baked.longest,
      joins: baked.joins,
      triangles: baked.mesh.index.length / 3,
      vertices: baked.mesh.position.length / 3,
      drawCalls: this.mesh.visible ? 1 : 0,
      ms: { design: pre ? 0 : baked.ms.design, mesh: pre ? 0 : baked.ms.mesh, total: performance.now() - t0 },
    };
  }

  /** Per frame: the sun's direction in world space (PlanetView's uSunDir). Time and nearPM are for later use. */
  update(_time: number, sunDir: THREE.Vector3, _nearPM?: Vec3): void {
    this.uniforms.uSunDir.value.copy(sunDir);
  }

  /** A trimesh collider per building on `body`, in planet metres, registered with the park as plain ground. */
  addColliders(
    RAPIER: Rapier,
    physics: RAPIER_NS.World,
    body: RAPIER_NS.RigidBody,
    park?: { addGround(collider: RAPIER_NS.Collider, name: string): void },
  ): RAPIER_NS.Collider[] {
    const out: RAPIER_NS.Collider[] = [];
    this.colliderArrays.forEach((c, i) => {
      if (!c.index.length) return;
      const desc = RAPIER.ColliderDesc.trimesh(c.position, c.index).setCollisionGroups(GROUND_GROUPS).setFriction(0.6);
      const col = physics.createCollider(desc, body);
      park?.addGround(col, `building ${this.lots[i].id} (${this.designs[i].use})`);
      out.push(col);
    });
    return out;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const d of this.disposables) d.dispose();
  }
}

