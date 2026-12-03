import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GROUND_GROUPS } from '../skate/chassis.js';
import { SHADOW_LAYER } from '../render/SunShadow';
import type { QualityLevel } from '../render/quality';
import type { Vec3 } from '../shared/math';
import { lotAxes, type Lot } from '../shared/world/lots';
import type { DressingLight } from '../dressing/material';
import { designBuilding, type BuildingDesign } from './design';
import { buildInto, type BuildQuality } from './geometry';
import { createBuildingMaterial, type BuildingUniforms } from './material';
import { Mesher, type ColliderArrays, type MeshArrays } from './mesher';
import { findNeighbours, type Placed } from './row';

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
  /** Landmarks the lots asked for beyond the first (built as flats instead). */
  demoted: number;
  byUse: Record<string, number>;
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

/** One landmark a planet, the tallest asked for: the others are built as flats. */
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

const mesher = new Mesher();

/** Designs, neighbours, mesh and colliders for a set of lots: pure arrays (tests and workers can call it). */
export function bakeBuildings(lots: readonly Lot[], quality: BuildQuality): BakedBuildings {
  const t0 = performance.now();
  const one = oneLandmark(lots);
  const placed: Placed[] = one.lots.map((lot) => ({ lot, axes: lotAxes(lot), design: designBuilding(lot) }));
  const neighbours = findNeighbours(placed);
  let joins = 0;
  for (const n of neighbours) for (const list of Object.values(n)) joins += list?.length ?? 0;
  const t1 = performance.now();
  mesher.reset();
  const colliders = placed.map((p, i) => buildInto(mesher, p.design, p.axes, { quality, neighbours: neighbours[i] }));
  const mesh = mesher.arrays();
  const t2 = performance.now();
  return { lots: one.lots, designs: placed.map((p) => p.design), mesh, colliders, joins, demoted: one.demoted, ms: { design: t1 - t0, mesh: t2 - t1 } };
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
 */
export function prewarmBuildings(world?: object, quality: QualityLevel = 'medium'): number {
  const t0 = performance.now();
  bakeBuildings(warmLots(), qualityOf(quality));
  const lots = world ? worldLots(world) : [];
  if (lots.length) {
    let byQ = ready.get(lots);
    if (!byQ) ready.set(lots, (byQ = new Map()));
    byQ.set(qualityOf(quality), bakeBuildings(lots, qualityOf(quality)));
  }
  return performance.now() - t0;
}

export class Buildings {
  /** Bakes ahead (see prewarmBuildings). */
  static prewarm = prewarmBuildings;

  /** Everything drawn, in planet metres. */
  readonly group = new THREE.Group();
  readonly mesh: THREE.Mesh;
  readonly lots: readonly Lot[];
  readonly designs: readonly BuildingDesign[];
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
    const baked = pre ?? bakeBuildings(lots, q);
    this.prebaked = !!pre;
    this.lots = baked.lots;
    this.designs = baked.designs;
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

