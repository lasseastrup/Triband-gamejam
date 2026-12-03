import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildGameWorld, SPOT_SHAPES, type SpotKind } from '../shared/world';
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
});
