import { describe, expect, it } from 'vitest';
import { add, arcMetres, cross, dot, length, normalize, scale, sub, type Vec3 } from '../math';
import { buildGameWorld, rectPoint, spotAxes, SPOT_SHAPES, SPOT_SKIRT } from './index';

// The first planet's spots, on pads over the natural ground (the terraformed planet's are on its plazas and Loop:
// landforms.test.ts).
describe('skate spots', () => {
  const world = buildGameWorld(1234, { terraform: false });
  const R = world.radius;

  it('are laid out, the same every time', () => {
    console.log(`world 1234: ${world.spots.length} spots, ${world.spots.filter((s) => s.village >= 0).length} at villages`);
    expect(world.spots.length).toBeGreaterThan(20);
    expect(buildGameWorld(1234, { terraform: false }).spots).toEqual(world.spots);
    expect(new Set(world.spots.map((s) => s.kind)).size).toBeGreaterThan(5);
    expect(world.spots.some((s) => s.kind === 'funbox' && s.village >= 0)).toBe(true);
  });

  it('stand on dry mainland, on a pad that leans little and covers the ground under it', () => {
    for (const s of world.spots) {
      const shape = SPOT_SHAPES[s.kind];
      const { right, up, forward } = spotAxes(s);
      expect(Math.abs(length(up) - 1)).toBeLessThan(1e-9);
      expect(Math.abs(dot(up, forward))).toBeLessThan(1e-6);
      expect(Math.acos(dot(up, s.dir))).toBeLessThanOrEqual(shape.maxTilt + 1e-6);
      expect(world.onMainland(s.dir)).toBe(true);
      expect(length(s.origin)).toBeGreaterThan(world.waterRadius);
      // The flat top is above the ground everywhere under it, and not far above it.
      for (const [u, v] of [[0, 0], [1, 1], [-1, 1], [1, -1], [-1, -1], [0.5, -0.3]]) {
        const p = add(s.origin, add(scale(right, u * shape.halfWidth), scale(forward, v * shape.halfLength)));
        const g = world.groundRadius(normalize(p));
        const above = length(p) - g;
        expect(above).toBeGreaterThan(-0.01);
        expect(above).toBeLessThan(shape.maxRelief + 0.2);
      }
      // The skirt's outer edge meets the ground near the top's height.
      for (let k = 0; k < 8; k++) {
        const [x, z] = rectPoint(shape.halfWidth + SPOT_SKIRT, shape.halfLength + SPOT_SKIRT, k / 8);
        const p = add(s.origin, add(scale(right, x), scale(forward, z)));
        expect(Math.abs(length(p) - world.groundRadius(normalize(p)))).toBeLessThan(0.8);
      }
    }
  });

  it('keep apart, and clear of trees, rocks and houses', () => {
    for (const a of world.spots) {
      for (const b of world.spots) {
        if (a === b) continue;
        const ra = Math.hypot(SPOT_SHAPES[a.kind].halfWidth, SPOT_SHAPES[a.kind].halfLength);
        const rb = Math.hypot(SPOT_SHAPES[b.kind].halfWidth, SPOT_SHAPES[b.kind].halfLength);
        expect(arcMetres(a.dir, b.dir, R)).toBeGreaterThan(ra + rb);
      }
    }
    for (const set of world.props.sets) {
      if (set.kind === 'bush') continue;
      for (let i = 0; i < set.count; i++) {
        const d = normalize([set.positions[i * 3], set.positions[i * 3 + 1], set.positions[i * 3 + 2]]);
        for (const s of world.spots) {
          if (arcMetres(d, s.dir, R) > 20) continue;
          const shape = SPOT_SHAPES[s.kind];
          const { right, forward } = spotAxes(s);
          const off = sub(scale(d, R), scale(s.dir, R));
          const inside = Math.abs(dot(off, right)) < shape.halfWidth + SPOT_SKIRT && Math.abs(dot(off, forward)) < shape.halfLength + SPOT_SKIRT;
          expect(inside, `${set.kind} ${i} on spot ${s.id} (${s.kind})`).toBe(false);
        }
      }
    }
  });

  it('leave spawn points off the pads', () => {
    for (const p of world.spawnPoints) {
      for (const s of world.spots) {
        const shape = SPOT_SHAPES[s.kind];
        expect(arcMetres(p, s.dir, R)).toBeGreaterThan(Math.hypot(shape.halfWidth, shape.halfLength) + SPOT_SKIRT);
      }
    }
  });

  it('come in lines along great circles', () => {
    const lines = new Map<number, typeof world.spots[number][]>();
    for (const s of world.spots) if (s.line >= 0) lines.set(s.line, [...(lines.get(s.line) ?? []), s]);
    const multi = [...lines.values()].filter((l) => l.length > 1);
    expect(multi.length).toBeGreaterThan(3);
    for (const line of multi) {
      for (let i = 1; i < line.length; i++) {
        // The next spot lies ahead along the previous one's heading (on its great circle).
        const a = line[i - 1];
        const b = line[i];
        const normal: Vec3 = normalize(cross(a.dir, a.heading));
        expect(Math.abs(dot(normal, b.dir))).toBeLessThan(0.05);
        expect(dot(sub(b.dir, a.dir), a.heading)).toBeGreaterThan(0);
      }
    }
  });
});
