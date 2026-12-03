import { describe, expect, it } from 'vitest';
import { arcMetres, length, normalize, type Vec3 } from '../shared/math';
import { buildGameWorld, type GameWorld } from '../shared/world';
import { bakeItems, itemsToDraw } from './Dressing';
import { DRESSING_KINDS, KIND_INFO, RAIL_CLEAR, SPAWN_CLEAR, inSpotLane, layoutDressing, padDistance, type DressingItem } from './layout';
import { template } from './models';

const SEEDS = [1234, 7, 99];
const worlds = new Map<number, GameWorld>(SEEDS.map((s) => [s, buildGameWorld(s)]));

/** The points of an item the rules are checked at: its foot, or for bunting the string's ground track. */
function checkPoints(it: DressingItem): { p: Vec3; r: number }[] {
  if (it.kind !== 'bunting' || !it.to) return [{ p: it.pos, r: it.radius }];
  const out: { p: Vec3; r: number }[] = [];
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    out.push({ p: [it.pos[0] * (1 - t) + it.to[0] * t, it.pos[1] * (1 - t) + it.to[1] * t, it.pos[2] * (1 - t) + it.to[2] * t], r: 0.2 });
  }
  return out;
}

describe('the dressing layout', () => {
  for (const seed of SEEDS) {
    const world = worlds.get(seed)!;
    const layout = layoutDressing(world, seed);
    const R = world.radius;

    it(`seed ${seed}: is laid out, the same every time`, () => {
      const byKind: Record<string, number> = {};
      for (const it of layout.items) byKind[it.kind] = (byKind[it.kind] ?? 0) + 1;
      console.log(`seed ${seed}: ${layout.items.length} items in ${layout.ms.toFixed(1)} ms ${JSON.stringify(byKind)}`);
      expect(layoutDressing(world, seed).items).toEqual(layout.items);
      expect(layout.items.length).toBeGreaterThan(100);
      expect(byKind.monument).toBe(1);
      expect(byKind.shop).toBeGreaterThanOrEqual(1);
      expect(byKind.floodlight).toBeGreaterThan(10);
      expect(byKind.bunting).toBeGreaterThan(3);
    });

    it(`seed ${seed}: nothing in a lane, near a rail, on a spawn point or in the sea`, () => {
      for (const it of layout.items) {
        expect([...it.pos, ...it.up, ...it.forward, it.scale].every(Number.isFinite)).toBe(true);
        expect(Math.abs(length(it.up) - 1)).toBeLessThan(1e-6);
        expect(Math.abs(length(it.forward) - 1)).toBeLessThan(1e-6);
        for (const { p, r } of checkPoints(it)) {
          const dir = normalize(p);
          for (const spot of world.spots) {
            if (arcMetres(spot.dir, dir, R) > 40) continue;
            if (inSpotLane(spot, p, r)) throw new Error(`${it.kind} ${it.id} (${it.at}) stands in the lane of spot ${spot.id} (${spot.kind})`);
            expect(padDistance(spot, p)).toBeGreaterThanOrEqual(RAIL_CLEAR + r - 1e-6);
          }
          for (const sp of world.spawnPoints) expect(arcMetres(sp, dir, R)).toBeGreaterThanOrEqual(r + SPAWN_CLEAR - 1e-6);
          expect(world.isLand(dir)).toBe(true);
          expect(world.groundRadius(dir)).toBeGreaterThan(world.waterRadius);
        }
      }
    });

    it(`seed ${seed}: items stand on the ground and do not overlap`, () => {
      const footed = layout.items.filter((it) => it.kind !== 'bunting' && it.kind !== 'wallBoard');
      for (const it of footed) {
        const g = world.groundRadius(normalize(it.pos));
        // Seated at the lowest ground under the footprint: at or a little under the ground at its middle.
        expect(length(it.pos)).toBeLessThanOrEqual(g + 1e-6);
        expect(length(it.pos)).toBeGreaterThan(g - 1.1);
      }
      for (let i = 0; i < footed.length; i++) {
        for (let j = i + 1; j < footed.length; j++) {
          const a = footed[i];
          const b = footed[j];
          expect(arcMetres(normalize(a.pos), normalize(b.pos), R)).toBeGreaterThan(a.radius + b.radius);
        }
      }
    });

    it(`seed ${seed}: low quality draws about half, and every solid`, () => {
      const low = itemsToDraw(layout.items, 'low');
      const kept = layout.items.filter((it) => !KIND_INFO[it.kind].detail).length;
      expect(low.length).toBeLessThanOrEqual(Math.max(Math.ceil(layout.items.length / 2), kept));
      for (const it of layout.items) if (KIND_INFO[it.kind].solid) expect(low).toContain(it);
      expect(itemsToDraw(layout.items, 'medium').length).toBe(layout.items.length);
    });
  }

  it('keeps off what keepClear forbids', () => {
    const world = worlds.get(1234)!;
    // Forbid one half of the planet.
    const layout = layoutDressing(world, 1234, { keepClear: (pm, r) => pm[0] > -r });
    expect(layout.items.length).toBeGreaterThan(20);
    for (const it of layout.items) {
      if (it.kind === 'bunting') continue;
      expect(it.pos[0]).toBeLessThan(0);
    }
  });

  it('bunting hangs between two poles', () => {
    const world = worlds.get(1234)!;
    const layout = layoutDressing(world, 1234);
    const poles = layout.items.filter((it) => it.kind === 'floodlight' || it.kind === 'flagpole');
    for (const b of layout.items.filter((it) => it.kind === 'bunting')) {
      expect(poles.some((p) => p.pos === b.pos)).toBe(true);
      expect(poles.some((p) => p.pos === b.to)).toBe(true);
    }
  });
});

describe('the dressing models', () => {
  it('every kind and variant builds, without a NaN', () => {
    for (const kind of DRESSING_KINDS) {
      for (let v = 0; v < KIND_INFO[kind].variants; v++) {
        const t = template(kind, v);
        if (kind !== 'bunting') expect(t.solid.pos.length).toBeGreaterThan(0);
        for (const part of [t.solid, t.cloth]) {
          if (!part) continue;
          expect(part.pos.every(Number.isFinite)).toBe(true);
          expect(part.nor.every(Number.isFinite)).toBe(true);
          expect(part.shade.every(Number.isFinite)).toBe(true);
        }
        if (KIND_INFO[kind].solid) expect(t.colliders.length).toBeGreaterThan(0);
      }
    }
  });

  it('bakes a planet with no NaN, inside the triangle budget', () => {
    const world = worlds.get(1234)!;
    const layout = layoutDressing(world, 1234);
    const t0 = performance.now();
    const baked = bakeItems(layout.items, world);
    const ms = performance.now() - t0;
    const tris = (['solid', 'cloth', 'glow'] as const).map((k) => baked[k].getAttribute('position').count / 3);
    console.log(`bake: ${tris.join(' + ')} triangles in ${ms.toFixed(1)} ms`);
    expect(tris[0] + tris[1] + tris[2]).toBeLessThan(60000);
    for (const k of ['solid', 'cloth', 'glow'] as const) {
      const a = baked[k].getAttribute('position').array as Float32Array;
      expect(a.every(Number.isFinite)).toBe(true);
    }
  });
});
