import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { App } from '../app/App';
import { Buildings } from '../buildings/Buildings';
import type { QualityLevel } from '../render/quality';
import type { GameWorld } from '../shared/world';
import { buildLandforms, type BuiltLandforms } from '../world/landformMeshes';
import type { PlanetPark } from '../world/PlanetPark';

/** Milliseconds of the city's ground tiles built per title frame (nearest the camera first). */
const TILE_BUDGET_MS = 3;

const _inv = new THREE.Matrix4();
const _cam = new THREE.Vector3();
const _dir: [number, number, number] = [0, 0, 0];

/**
 * The title's planet's city: its poured ground (`buildLandforms`, as the round's PlanetWorld draws it) and its
 * buildings on `world.lots`, drawn only. The title has no physics of its own, so the landforms' colliders go into a
 * throwaway Rapier world (and a park that keeps nothing), freed with it.
 *
 * The city's ground comes in tiles (`lazyCity`): none at first, then a few each frame, those facing the camera first,
 * so the title never stalls on the whole city at once (0.4 to 0.9 s on the largest planet). The buildings bake at
 * boot in slices of about 12 ms (`Buildings.create`), behind "Forming a tiny planet…".
 *
 * The App draws only the open terrain of such a world (`openTerrainIndices`): the tiles fill the streets in.
 */
export class TitleCity {
  /** In planet units, under the planet's spin. */
  readonly group = new THREE.Group();
  readonly buildings: Buildings;
  /** Milliseconds: the landforms (all but the city's tiles), the buildings. */
  readonly ms: { ground: number; buildings: number };
  private readonly landforms: BuiltLandforms;
  private readonly physics: RAPIER.World;

  private constructor(world: GameWorld, buildings: Buildings, buildingsMs: number) {
    const t0 = performance.now();
    this.physics = new RAPIER.World({ x: 0, y: 0, z: 0 });
    const body = this.physics.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.landforms = buildLandforms(RAPIER, this.physics, body, world.landforms, NO_PARK, { lazyCity: true });
    const ground = performance.now() - t0;
    this.buildings = buildings;
    this.ms = { ground, buildings: buildingsMs };
    this.group.name = 'TitleCity';
    this.group.scale.setScalar(1 / world.radius);
    this.group.add(this.landforms.group, this.buildings.group);
  }

  /** The city of a world with one (null for a world without poured ground or lots), once the physics engine is up. */
  static async create(world: GameWorld, app: App, quality: QualityLevel): Promise<TitleCity | null> {
    if (world.landforms.length === 0 && world.lots.length === 0) return null;
    await RAPIER.init();
    // The buildings bake in slices of about 12 ms (the title's line drawn between), then the GPU objects.
    const t0 = performance.now();
    const buildings = await Buildings.create({ world, quality, light: app.planet.uniforms }, { sliceMs: 12 });
    return new TitleCity(world, buildings, performance.now() - t0);
  }

  /** The city's ground tiles built so far, of all. */
  get tiles(): { built: number; total: number; ms: number } {
    const c = this.landforms.city;
    return c ? { built: c.built, total: c.total, ms: Math.round(c.ms) } : { built: 0, total: 0, ms: 0 };
  }

  show(app: App, on: boolean): void {
    if (on) app.planet.spin.add(this.group);
    else this.group.removeFromParent();
  }

  /** Per frame while shown: the buildings stand in the planet's light; more ground tiles, those facing the camera first. */
  update(app: App, time: number): void {
    this.buildings.update(time, app.planet.uniforms.uSunDir.value);
    const city = this.landforms.city;
    if (!city || city.complete) return;
    app.planet.spin.updateWorldMatrix(true, false);
    _cam.copy(app.camera.position).applyMatrix4(_inv.copy(app.planet.spin.matrixWorld).invert()).normalize();
    _dir[0] = _cam.x;
    _dir[1] = _cam.y;
    _dir[2] = _cam.z;
    city.ensure(_dir, 0, TILE_BUDGET_MS);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.buildings.dispose();
    this.landforms.dispose();
    this.physics.free();
  }
}

/** A park for draw-only landforms: the title rides nothing. */
const NO_PARK = {
  addGround: () => {},
  addLevelSurface: () => {},
  // A rail record of its own each (the landforms mark it, e.g. `kerb`), kept by nobody.
  addRail: () => ({ colliders: [] }),
} as unknown as PlanetPark;
