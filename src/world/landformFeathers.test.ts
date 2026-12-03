import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildGameWorld, SPOT_SHAPES, type SpotKind } from '../shared/world';
import { Ribbon } from '../shared/world/landforms';
import type { EdgeHit } from '../shared/world/landforms';
import { liveLandformResources, PlanetWorld } from './PlanetWorld';
import type { PieceTemplates } from './spotPieces';

function boxTemplates(): PieceTemplates {
  const out: PieceTemplates = new Map();
  for (const kind of Object.keys(SPOT_SHAPES) as SpotKind[]) {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 0.3, 2), new THREE.MeshBasicMaterial()));
    out.set(kind, { kind, root, half: new THREE.Vector3(0.5, 0.3, 1) });
  }
  return out;
}

/**
 * A ribbon's feather (beside its edges and past its free ends) is drawn as the ground it lies on (landformMeshes.ts
 * FeatherGround), the rest as concrete; both are collided as before.
 */
describe('ribbon feathers drawn as ground', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it('flags exactly the triangles outside the concrete', () => {
    const world = buildGameWorld(22, { terraform: true });
    const ribbons = world.landforms.filter((lf): lf is Ribbon => lf instanceof Ribbon);
    expect(ribbons.length).toBeGreaterThan(3);
    const hit: EdgeHit = { d: 0, r: 0, surface: 0, sink: 0, slope: 0, dip: 0 };
    let feathers = 0;
    let concrete = 0;
    for (const lf of ribbons) {
      const m = lf.mesh();
      const idx = m.parts[0].indices;
      expect(m.parts.length).toBe(1);
      expect(m.feather.length * 3).toBe(idx.length);
      for (let t = 0; t < m.feather.length; t++) {
        // The triangle's centre, as a direction.
        const c = [0, 1, 2].map((k) => (m.positions[idx[t * 3] * 3 + k] + m.positions[idx[t * 3 + 1] * 3 + k] + m.positions[idx[t * 3 + 2] * 3 + k]) / 3);
        const l = Math.hypot(c[0], c[1], c[2]);
        if (!lf.edge([c[0] / l, c[1] / l, c[2] / l], hit)) continue;
        if (m.feather[t]) {
          feathers++;
          expect(hit.d).toBeGreaterThan(-0.02);
        } else {
          concrete++;
          expect(hit.d).toBeLessThan(0.02);
        }
      }
    }
    expect(feathers).toBeGreaterThan(1000);
    expect(concrete).toBeGreaterThan(feathers);
  }, 120000);

  it('draws every landform triangle once, the feathers where they are collided, and disposes them', () => {
    const world = buildGameWorld(52, { terraform: true });
    const pw = new PlanetWorld(RAPIER, world, boxTemplates());
    try {
      const group = pw.landforms.group;
      const surfaces = group.getObjectByName('LandformSurfaces') as THREE.Mesh;
      const feathers = group.getObjectByName('LandformFeathers') as THREE.Mesh;
      expect(feathers).toBeTruthy();
      const tris = (o: THREE.Mesh) => o.geometry.index!.count / 3;
      // Every non-city landform triangle is drawn in one of the two (none twice, none lost).
      let all = 0;
      let flagged = 0;
      for (const lf of world.landforms) {
        if (lf.kind === 'city') continue;
        const m = lf.mesh();
        for (const p of m.parts) all += p.indices.length / 3;
        if (lf instanceof Ribbon) flagged += lf.mesh().feather.reduce((a, b) => a + b, 0);
      }
      expect(tris(surfaces) + tris(feathers)).toBe(all);
      expect(tris(feathers)).toBe(flagged);
      // In planet units like the terrain, scaled back to metres; the terrain's attributes on every vertex.
      const g = feathers.geometry;
      expect(feathers.scale.x).toBeCloseTo(world.radius, 9);
      expect(g.getAttribute('aData').itemSize).toBe(4);
      expect(g.getAttribute('aAO').count).toBe(g.getAttribute('position').count);
      // Drawn where collided (the ribbon's own vertices): no feather vertex stands over the ground the world answers
      // with by more than 2 cm. (About a fifth lie more than 2 cm under it: near the feather's foot, where the coarse
      // ground's chords rise through the strip, and under other concrete at a junction; the ground drawn there is the
      // terrain's or that concrete.)
      const p = g.getAttribute('position');
      let over = 0;

      for (let v = 0; v < p.count; v += 3) {
        const d: [number, number, number] = [p.getX(v), p.getY(v), p.getZ(v)];
        const dr = Math.hypot(...d) * world.radius - world.groundRadius(d);
        over = Math.max(over, dr);
      }
      expect(over).toBeLessThan(0.02);
      expect(liveLandformResources()).toBeGreaterThan(0);
    } finally {
      pw.dispose();
    }
    expect(liveLandformResources()).toBe(0);
  }, 120000);
});
