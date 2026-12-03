import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildGameWorld, SPOT_SHAPES, type SpotKind } from '../shared/world';
import { spawnFrame } from '../shared/frame';
import { liveLandformResources, PlanetWorld } from './PlanetWorld';
import type { PieceTemplates } from './spotPieces';

/** Stand-in pieces (a box each, nothing grindable): what a disposed world leaves does not depend on the model. */
function boxTemplates(): PieceTemplates {
  const out: PieceTemplates = new Map();
  for (const kind of Object.keys(SPOT_SHAPES) as SpotKind[]) {
    const root = new THREE.Group();
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 0.3, 2), new THREE.MeshBasicMaterial());
    m.name = 'Box';
    root.add(m);
    out.set(kind, { kind, root, half: new THREE.Vector3(0.5, 0.3, 1) });
  }
  return out;
}

describe('PlanetWorld', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it('leaves no landform resources behind after twenty worlds built and disposed', () => {
    const templates = boxTemplates();
    const seeds = [1234, 22, 52, 18, 207, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    let most = 0;
    for (const seed of seeds) {
      const world = buildGameWorld(seed, { terraform: true });
      const pw = new PlanetWorld(RAPIER, world, templates);
      // Build some of the city round a spawn point, as a round's first ticks do.
      if (world.spawnPoints.length) pw.ensureCity(world.spawnPoints[0], 40, 4);
      most = Math.max(most, liveLandformResources());
      pw.dispose();
      expect(liveLandformResources()).toBe(0);
    }
    // The count did see something to dispose.
    expect(most).toBeGreaterThan(0);
  }, 600000);

  it('finds the city under a far spawn point with a ray before any step (the new tiles are known to the queries)', () => {
    const world = buildGameWorld(22, { terraform: true });
    const pw = new PlanetWorld(RAPIER, world, boxTemplates());
    try {
      // A spawn point on a fresh world: nothing of the city is built until the frame is set there.
      const dir = world.spawnPoints.reduce((a, b) => (b[1] < a[1] ? b : a));
      expect(pw.landforms.city!.built).toBe(0);
      pw.setFrame(spawnFrame(dir, world.spawnHeading(dir), pw.R));
      expect(pw.landforms.city!.built).toBeGreaterThan(0);
      const y = world.groundRadius(dir) - pw.R;
      const hit = pw.physics.castRay(new RAPIER.Ray({ x: 0, y: y + 2, z: 0 }, { x: 0, y: -1, z: 0 }), 10, true);
      expect(hit).not.toBeNull();
      expect(Math.abs(hit!.timeOfImpact - 2)).toBeLessThan(0.02);
      // The city's own collider: the terrain under the city is not collided.
      expect(hit!.collider.handle).not.toBe(pw.terrainCollider.handle);
    } finally {
      pw.dispose();
    }
  }, 120000);

  it('refreshes the queries without moving a body or changing the steps that follow', () => {
    const world = buildGameWorld(22, { terraform: true });
    const dir = world.spawnPoints[0];
    const y = world.groundRadius(dir) - world.radius;
    const run = (refreshAt: number) => {
      const pw = new PlanetWorld(RAPIER, world, boxTemplates());
      pw.setFrame(spawnFrame(dir, world.spawnHeading(dir), pw.R));
      const body = pw.physics.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, y + 0.3, 0).setLinvel(4, 0, 1).setAngvel({ x: 0.2, y: 1, z: 0 }));
      pw.physics.createCollider(RAPIER.ColliderDesc.cuboid(0.3, 0.06, 0.8).setFriction(0.6).setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS), body);
      const events = new RAPIER.EventQueue(true);
      let n = 0;
      let still = true;
      for (let i = 0; i < 40; i++) {
        if (i === refreshAt) {
          const before = JSON.stringify([body.translation(), body.linvel(), body.rotation(), body.angvel()]);
          pw.refreshQueries();
          still = before === JSON.stringify([body.translation(), body.linvel(), body.rotation(), body.angvel()]);
        }
        pw.physics.step(events);
        events.drainCollisionEvents(() => n++);
      }
      const out = { at: body.translation(), v: body.linvel(), events: n, still };
      pw.dispose();
      return out;
    };
    const plain = run(-1);
    for (const at of [0, 12]) {
      const r = run(at);
      expect(r.still).toBe(true);
      expect(r.at).toEqual(plain.at);
      expect(r.v).toEqual(plain.v);
      expect(r.events).toBe(plain.events);
    }
  }, 300000);
});
