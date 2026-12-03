import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GROUND_GROUPS } from '../skate/chassis.js';
import type { Frame } from '../shared/frame';
import { quatConj, rotate, type Vec3 } from '../shared/math';
import type { GameWorld } from '../shared/world';
import { PlanetPark } from './PlanetPark';
import { addPropColliders } from './propColliders';
import { buildLandforms, type BuiltLandforms } from './landformMeshes';
import { buildSpots, type BuiltSpots, type PieceTemplates } from './spotPieces';

type Rapier = typeof RAPIER_NS;

/**
 * Rapier's timestep: one fixed tick of the board (upstream's TUNING.dt, 0.02 s, Featherless's 50 Hz). Featherless
 * steps its physics at the tick and every tuning number is its 50 Hz value; upstream's web port never set Rapier's
 * timestep, so its board integrated 1/60 s per 0.02 s tick and travelled 5/6 of what its speed says. Set here and
 * nowhere else in the planet's code.
 */
export const PHYSICS_DT = 0.02;

export { liveLandformResources } from './landformMeshes';

/**
 * The city is built round the board (CityTiles): every tile within `near` metres at once whenever the frame is set
 * (a spawn builds the streets round it before the first tick), then the rest nearest first, `perTick` of them a
 * tick (a count, not a clock). A tile built within `query` metres (a spawn, a respawn far off) is made known to the
 * scene queries at once (`ensureCity`).
 */
export const CITY_BUILD = { near: 40, perTick: 1, query: 20 };

/**
 * The round's world on the client, for one local skater: the shared GameWorld (terrain, props, spots, all from the
 * seed) as a Rapier world in that skater's flat frame F, and the spots' pieces to draw.
 *
 * The Rapier world IS the skater's flat frame ("Frames" in docs/ARCHITECTURE.md). It holds one fixed planet body
 * carrying every static collider (the terrain trimesh, the props, the spots and their pads), defined in planet metres
 * as that body's local coordinates and posed at the frame (q, c); the skater's board joins it. Nothing else simulates.
 *
 * Disposable: a new round is a new PlanetWorld.
 */
export class PlanetWorld {
  readonly R: number;
  readonly physics: RAPIER_NS.World;
  /**
   * The body every static collider hangs on. Fixed, not kinematic: it is moved by setTranslation / setRotation each
   * tick, and a fixed body always reports zero velocity, which is what the board's contacts and impact events
   * (`collider.parent().linvel()`) must see: the ground under the board is at rest in the frame. (A kinematic body
   * posed the same way still read up to 0.016.)
   */
  readonly planetBody: RAPIER_NS.RigidBody;
  readonly park: PlanetPark;
  /** The frame the planet body is posed at (read by the park's rails and surfaces). */
  frame: Frame = { q: [0, 0, 0, 1], c: [0, 0, 0] };
  /** The spots' pieces and pads, in PM: add `visuals` (scaled to planet units) under the planet's spin. */
  readonly visuals = new THREE.Group();
  readonly spots: BuiltSpots;
  /** The landforms' surfaces and rails (empty on a world that is not terraformed). */
  readonly landforms: BuiltLandforms;
  readonly terrainCollider: RAPIER_NS.Collider;
  /** The props' colliders (trees, rocks, houses, towers, cacti; bushes have none). */
  readonly propColliders: RAPIER_NS.Collider[];
  /** Milliseconds the colliders took to build. */
  readonly buildMs: { terrain: number; props: number; spots: number; landforms: number };

  constructor(
    readonly RAPIER: Rapier,
    readonly world: GameWorld,
    templates: PieceTemplates,
  ) {
    this.R = world.radius;
    this.physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.physics.timestep = PHYSICS_DT;
    this.planetBody = this.physics.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.park = new PlanetPark(this);

    let t0 = performance.now();
    const mesh = world.terrain.mesh;
    const verts = new Float32Array(mesh.positions.length);
    for (let i = 0; i < verts.length; i++) verts[i] = mesh.positions[i] * this.R;
    this.terrainCollider = this.physics.createCollider(
      // Not what lies wholly under the city: the street pieces are the ground there.
      RAPIER.ColliderDesc.trimesh(verts, world.openTerrainIndices()).setCollisionGroups(GROUND_GROUPS).setFriction(0.6),
      this.planetBody,
    );
    this.park.addGround(this.terrainCollider, 'terrain');
    const terrainMs = performance.now() - t0;

    t0 = performance.now();
    this.propColliders = addPropColliders(RAPIER, this.physics, this.planetBody, world.props.sets, this.R);
    for (const c of this.propColliders) this.park.addGround(c, 'prop');
    const propsMs = performance.now() - t0;

    t0 = performance.now();
    this.spots = buildSpots(RAPIER, this.physics, this.planetBody, world, templates, this.park);
    this.visuals.name = 'PlanetWorld';
    this.visuals.scale.setScalar(1 / this.R);
    this.visuals.add(this.spots.group);
    const spotsMs = performance.now() - t0;
    t0 = performance.now();
    this.landforms = buildLandforms(RAPIER, this.physics, this.planetBody, world.landforms, this.park, { lazyCity: true, paint: world, ground: world });
    this.visuals.add(this.landforms.group);
    this.buildMs = { terrain: terrainMs, props: propsMs, spots: spotsMs, landforms: performance.now() - t0 };
    this.setFrame(this.frame);
    this.ready = true;
  }

  /** The constructor's own setFrame (at the identity, not where anyone stands) builds no city. */
  private ready = false;
  private readonly up: Vec3 = [0, 0, 0];

  /**
   * Builds the city's tiles and kerbs within `metres` of a direction at once, then `most` more, nearest first (a
   * count, never a clock: what is solid after a tick is the same on any machine). setFrame calls it for the board
   * every tick; tools call `ensureCity(dir, Infinity, Infinity)`.
   */
  ensureCity(dir: readonly number[], metres = CITY_BUILD.near, most = CITY_BUILD.perTick): number {
    const city = this.landforms.city;
    if (!city) return 0;
    const n = city.ensure(dir, metres, Infinity, most);
    if (city.nearestBuilt <= CITY_BUILD.query) this.refreshQueries();
    return n;
  }

  /**
   * Lets the scene queries (ray and shape casts: the board's probes, grind detection) see colliders made since the
   * last step. Rapier adds a new collider to its broad phase only in a step, and this version has no other way to do
   * it: a step of zero length, without an event queue. It moves no body, changes no velocity, reports no event, and
   * the steps after it come out the same to the last bit (PlanetWorld.test.ts).
   */
  refreshQueries(): void {
    const dt = this.physics.timestep;
    this.physics.timestep = 0;
    this.physics.step();
    this.physics.timestep = dt;
  }

  /**
   * Poses the planet body at a frame: after each tick's roll, and at a spawn. Set directly (not as a next kinematic
   * pose): in F the ground under the board stands still, so the planet must not carry a velocity into the contacts.
   */
  setFrame(frame: Frame): void {
    this.frame = frame;
    const [qx, qy, qz, qw] = frame.q;
    this.planetBody.setTranslation({ x: frame.c[0], y: frame.c[1], z: frame.c[2] }, true);
    this.planetBody.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
    // The board's probes ray-cast before the next step: let them see the planet where it now is.
    this.physics.propagateModifiedBodyPositionsToColliders();
    // The board stands straight above the planet's centre in F: its direction is q's inverse applied to F's up.
    if (this.ready && this.landforms.city && !this.landforms.city.complete) {
      const u = rotate(quatConj(frame.q), [0, 1, 0]);
      this.up[0] = u[0];
      this.up[1] = u[1];
      this.up[2] = u[2];
      this.ensureCity(this.up);
      this.physics.propagateModifiedBodyPositionsToColliders();
    }
  }

  /** Tests and tuning: switch every collider but the terrain off (false) or back on: a bare planet to ride round. */
  setSolids(on: boolean): void {
    for (const c of this.propColliders) c.setEnabled(on);
    for (const c of this.spots.colliders) c.setEnabled(on);
  }

  step(): void {
    this.physics.step();
  }

  dispose(): void {
    this.visuals.removeFromParent();
    this.spots.dispose();
    this.landforms.dispose();
    this.physics.free();
  }
}
