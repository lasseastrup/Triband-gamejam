import { describe, expect, it } from 'vitest';
import { Rng, mixSeed } from '../../core/rng';
import { propScale } from '../../planet/params';
import { anyTangent } from '../frame';
import { arcMetres, dot, moveAlong, normalize, tangentToward, turnTangent, type Vec3 } from '../math';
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

describe('GameWorld.nearestShore on a poured world', () => {
  // Seed 53's first round (the room builds round 1 from mixSeed(seed, 1)): a bot riding it bailed into the sea 15
  // times a round, put back on beaches that rolled the board straight back in.
  const world = buildGameWorld(mixSeed(53, 1));
  const R = world.radius;
  const wet = (d: Vec3) => !world.walkable(d) && !world.lotAt(d, 0);

  /** Entries into the sea along the whole coast, about 4 m apart: out from each coast vertex until 0.3 m deep. */
  function coastEntries(): Vec3[] {
    const w = world as unknown as { coastVerts: Int32Array; neighbors: Int32Array };
    const picked: Vec3[] = [];
    const out: Vec3[] = [];
    for (const v of w.coastVerts) {
      const c = world.vertexDir(v);
      if (picked.some((p) => arcMetres(p, c, R) < 4)) continue;
      picked.push(c);
      let sea: Vec3 | null = null;
      for (let k = 0; k < 6; k++) {
        const n = w.neighbors[v * 6 + k];
        if (n >= 0 && !world.isLand(world.vertexDir(n))) sea = world.vertexDir(n);
      }
      const t = sea && tangentToward(c, sea);
      if (!t) continue;
      for (let m = 0.25; m < 12; m += 0.25) {
        const d = moveAlong(c, t, m / R);
        if (!world.nearPoured(d) && !world.isLand(d) && world.groundRadius(d) < world.waterRadius - 0.3) {
          out.push(d);
          break;
        }
      }
    }
    return out;
  }

  it('puts a rider back where a board can stand: off the lots and pieces, level, dry all round, a clear run ahead', () => {
    // Two shores the bot bailed at again and again, and the whole coast.
    const entries = [normalize([0.0, -0.957, -0.289]), normalize([0.786, -0.2, 0.585]), ...coastEntries()];
    expect(entries.length).toBeGreaterThan(100);
    const bad: string[] = [];
    for (const e of entries) {
      const s = world.nearestShore(e);
      const at = `entry ${e.map((x) => x.toFixed(4))}`;
      if (!world.walkable(s.dir)) bad.push(`${at}: not ground a board rides`);
      if (world.lotAt(s.dir, 1.5)) bad.push(`${at}: within 1.5 m of a lot`);
      if (world.slope(s.dir) > 0.12) bad.push(`${at}: slope ${world.slope(s.dir).toFixed(2)}`);
      if (Math.abs(dot(s.heading, s.dir)) > 1e-6) bad.push(`${at}: heading not a tangent`);
      for (const sp of world.spots) if (arcMetres(sp.dir, s.dir, R) < 2) bad.push(`${at}: on a skate piece`);
      for (let m = 0.5; m <= 4; m += 0.5) {
        const a = moveAlong(s.dir, s.heading, m / R);
        if (!world.walkable(a) || world.lotAt(a, 1)) bad.push(`${at}: blocked ${m} m ahead`);
      }
      // Dry all round to 3 m, and facing away from the sea.
      for (let k = 0; k < 16; k++) {
        const t = turnTangent(s.dir, anyTangent(s.dir), (k * Math.PI) / 8);
        for (let m = 1; m <= 3; m++) if (wet(moveAlong(s.dir, t, m / R))) bad.push(`${at}: water ${m} m away`);
      }
      const ahead = moveAlong(s.dir, s.heading, 2 / R);
      if (arcMetres(ahead, e, R) < arcMetres(s.dir, e, R)) bad.push(`${at}: facing the sea`);
      // A pure function of the world and the entry.
      expect(world.nearestShore(e)).toEqual(s);
    }
    expect([...new Set(bad)]).toEqual([]);
  });
});
