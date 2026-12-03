import { describe, expect, it } from 'vitest';
import { Rng } from '../../core/rng';
import { propScale } from '../../planet/params';
import { arcMetres, dot, normalize, type Vec3 } from '../math';
import { GameWorld, LANDMASS, buildGameWorld, worldSpec } from './index';

describe('worldSpec', () => {
  it('is a tiny-to-small Pocket world with no spin, sized in metres', () => {
    for (let seed = 1; seed < 60; seed++) {
      const s = worldSpec(seed);
      expect(s.params.preset).toBe('pocket');
      expect(s.params.spinSpeed).toBe(0);
      expect(s.params.size).toBeLessThanOrEqual(0.42);
      expect(s.radius).toBeCloseTo(4.5 / propScale(s.params.size), 9);
      expect(s.radius).toBeGreaterThan(75);
      expect(s.radius).toBeLessThan(115);
      expect(s.label).toMatch(/^(Meadow|Autumn|Highland) pocket world · (tiny|small)$/);
    }
    expect(worldSpec(42)).toEqual(worldSpec(42));
    expect(worldSpec(42, 1).params.seed).not.toBe(worldSpec(42).params.seed);
  });
});

describe('GameWorld', () => {
  const t0 = performance.now();
  const world = buildGameWorld(1234, { terraform: false });
  const buildMs = performance.now() - t0;

  it('builds in reasonable time', () => {
    console.log(`world 1234 (${world.spec.label}, R ${world.radius.toFixed(1)} m, attempt ${world.spec.attempt}): `
      + `terrain + props ${world.buildMs.toFixed(0)} ms, whole build ${buildMs.toFixed(0)} ms`);
    expect(buildMs).toBeLessThan(5000);
  });

  it('is deterministic', () => {
    const again = buildGameWorld(1234, { terraform: false });
    expect(again.spec).toEqual(world.spec);
    expect(again.spawnPoints).toEqual(world.spawnPoints);
    expect(again.mainlandShare).toBe(world.mainlandShare);
    expect(again.props.sets.map((s) => s.count)).toEqual(world.props.sets.map((s) => s.count));
    expect(Array.from(again.props.sets[0].positions)).toEqual(Array.from(world.props.sets[0].positions));
  });

  it('plays on one big landmass', () => {
    expect(world.mainlandShare).toBeGreaterThanOrEqual(LANDMASS.minShare);
    expect(world.mainlandShare).toBeGreaterThanOrEqual(LANDMASS.minOfLand * world.landShare);
  });

  it('re-rolls a world whose landmass is too poor', () => {
    // Seed 23 (attempt 0) is mostly islands: its main landmass is a fifth of the planet.
    // (The first planet's sea: the terraformed one drains it a little, which makes seed 23 big enough.)
    const poor = new GameWorld(worldSpec(23, 0, false));
    expect(poor.mainlandShare).toBeLessThan(LANDMASS.minShare);
    const w = buildGameWorld(23, { terraform: false });
    expect(w.spec.attempt).toBeGreaterThan(0);
    expect(w.mainlandShare).toBeGreaterThanOrEqual(LANDMASS.minShare);
  });

  it('has spawn points on flat mainland, spread out', () => {
    // The first planet's spawns (the terraformed planet spawns on concrete: landforms.test.ts).
    const world = buildGameWorld(1234, { terraform: false });
    expect(world.spawnPoints.length).toBeGreaterThan(20);
    for (const p of world.spawnPoints) {
      expect(world.onMainland(p)).toBe(true);
      expect(world.isLand(p)).toBe(true);
      expect(world.slope(p)).toBeLessThan(0.21);
      for (const q of world.spawnPoints) if (q !== p) expect(arcMetres(p, q, world.radius)).toBeGreaterThan(11.9);
    }
  });

  it('finds the nearest vertex like a brute-force search', () => {
    const rng = new Rng(4);
    const V = world.terrain.mesh.positions.length / 3;
    for (let i = 0; i < 200; i++) {
      const d = rng.unitVector();
      let best = -2;
      for (let v = 0; v < V; v++) best = Math.max(best, dot(world.vertexDir(v), d));
      expect(dot(world.vertexDir(world.nearestVertex(d)), d)).toBeCloseTo(best, 6);
    }
  });

  it('answers ground queries', () => {
    const p = world.spawnPoints[0];
    const g = world.ground(p);
    expect(g.land).toBe(true);
    expect(Math.abs(g.radius - world.radius)).toBeLessThan(world.radius * 0.2);
    expect(world.groundRadius(p)).toBe(g.radius);
    expect(dot(g.normal, p)).toBeGreaterThan(0.9);
  });

  it('puts someone in the sea back on the nearest shore', () => {
    const rng = new Rng(8);
    let tested = 0;
    for (let i = 0; i < 400 && tested < 20; i++) {
      const d = rng.unitVector();
      if (world.isLand(d)) continue;
      tested++;
      const shore = world.nearestShore(d);
      expect(world.onMainland(shore.dir)).toBe(true);
      expect(Math.abs(dot(shore.heading, shore.dir))).toBeLessThan(1e-6);
      // Heading inland: a step along it moves away from the water.
      const ahead = normalize(shore.dir.map((x, k) => x + shore.heading[k] * 0.01) as Vec3);
      expect(dot(ahead, d)).toBeLessThan(dot(shore.dir, d) + 1e-9);
    }
    expect(tested).toBeGreaterThan(5);
  });

  it('finds dry spots away from things', () => {
    const rng = new Rng(2);
    const avoid = world.spawnPoints.slice(0, 3);
    for (let i = 0; i < 20; i++) {
      const s = world.randomDrySpot(rng, avoid, 40);
      expect(world.onMainland(s)).toBe(true);
      for (const a of avoid) expect(arcMetres(s, a, world.radius)).toBeGreaterThanOrEqual(40);
    }
  });

  it('lists the villages in metres', () => {
    expect(world.villages.length).toBeGreaterThan(0);
    for (const v of world.villages) {
      expect(v.radius).toBeGreaterThan(5);
      expect(world.isLand(v.dir)).toBe(true);
    }
  });
});
