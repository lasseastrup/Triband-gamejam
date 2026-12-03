import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GROUND_GROUPS } from '../skate/chassis.js';
import type { Frame } from '../shared/frame';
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
      RAPIER.ColliderDesc.trimesh(verts, mesh.indices!).setCollisionGroups(GROUND_GROUPS).setFriction(0.6),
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
    this.landforms = buildLandforms(RAPIER, this.physics, this.planetBody, world.landforms, this.park);
    this.visuals.add(this.landforms.group);
    this.buildMs = { terrain: terrainMs, props: propsMs, spots: spotsMs, landforms: performance.now() - t0 };
    this.setFrame(this.frame);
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
