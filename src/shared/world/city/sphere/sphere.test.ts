import { afterEach, describe, expect, it } from 'vitest';
import { buildGameWorld } from '../../GameWorld';
import type { Vec3 } from '../../../math';
import { siteOf } from '../index';
import { halfWidth } from '../params';
import type { CitySite } from '../types';
import { groundDist, polarDir } from './frame';
import { CityIndex, REACH, cellChart, newHit, planCity, type CityPlan } from './index';

/**
 * The planet city (round three), checked on real planets. Worlds take half a second each to build, so every seed's
 * site is built once and shared by the tests below.
 */

/** Tiny and small worlds of every environment, and the largest planets of seeds 1 to 40 (14 and 31). */
const SEEDS = [1, 2, 5, 6, 7, 9, 10, 12, 22, 52, 99, 1234];
const LARGEST = 31;

const sites = new Map<number, CitySite>();
function siteFor(seed: number): CitySite {
  let s = sites.get(seed);
  if (!s) {
    s = siteOf(buildGameWorld(seed, { terraform: false }));
    sites.set(seed, s);
  }
  return s;
}
const plans = new Map<number, CityPlan>();
function planFor(seed: number): CityPlan {
  let p = plans.get(seed);
  if (!p) {
    p = planCity(siteFor(seed), seed);
    plans.set(seed, p);
  }
  return p;
}

function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 4294967296;
}

const lineOf = (flat: number[]): Vec3[] => {
  const out: Vec3[] = [];
  for (let i = 0; i < flat.length; i += 3) out.push([flat[i], flat[i + 1], flat[i + 2]]);
  return out;
};
const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** `d` moved `m` metres along the ground toward tangent `t`. */
const step = (d: Vec3, t: Vec3, m: number, level: number): Vec3 => {
  const a = m / level;
  return unit([d[0] * Math.cos(a) + t[0] * Math.sin(a), d[1] * Math.cos(a) + t[1] * Math.sin(a), d[2] * Math.cos(a) + t[2] * Math.sin(a)]);
};

// --- One ulp off, as the round-one tests do. ---

const NAMES = ['sin', 'cos', 'tan', 'atan2', 'atan', 'asin', 'acos', 'pow', 'exp', 'log', 'hypot', 'sqrt', 'cbrt'] as const;
const f64 = new Float64Array(1);
const i64 = new BigInt64Array(f64.buffer);
const bump = (x: number, d: number): number => {
  if (!Number.isFinite(x) || x === 0) return x;
  f64[0] = x;
  i64[0] += BigInt(d);
  return f64[0];
};
const M = Math as unknown as Record<string, (...a: number[]) => number>;
const original = Object.fromEntries(NAMES.map((n) => [n, M[n]]));
const restore = () => NAMES.forEach((n) => (M[n] = original[n]));

function perturbMath(seed: number, p: number): void {
  const rnd = generator(seed);
  for (const n of NAMES) {
    const f = original[n];
    M[n] = (...a: number[]) => {
      const r = f(...a);
      const u = rnd();
      return u < p ? bump(r, u < p / 2 ? 1 : -1) : r;
    };
  }
}

function perturbSite(site: CitySite, seed: number, p: number): CitySite {
  const rnd = generator(seed ^ 0x5bd1e995);
  return {
    radius: site.radius,
    seaRadius: site.seaRadius,
    groundRadius: (d) => {
      const r = site.groundRadius(d);
      const u = rnd();
      return u < p ? bump(r, u < p / 2 ? 1 : -1) : r;
    },
    isLand: (d) => site.isLand(d),
  };
}

describe('the planet city on another machine', () => {
  afterEach(restore);

  it.each(SEEDS)('seed %i: the same fingerprint with Math and the site a last bit off', (seed) => {
    const expected = planFor(seed).fingerprint;
    const got: string[] = [];
    for (let trial = 0; trial < 2; trial++) {
      const site = perturbSite(siteFor(seed), 77 + trial * 31 + seed, 0.3);
      perturbMath(1000 + trial * 7919 + seed, 0.3);
      try {
        got.push(planCity(site, seed).fingerprint);
      } finally {
        restore();
      }
    }
    expect(got).toEqual(got.map(() => expected));
  }, 120000);

  it('plans the same city twice, and the plan survives cloning', () => {
    const a = planFor(22);
    const b = planCity(siteFor(22), 22);
    expect(b.fingerprint).toBe(a.fingerprint);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(structuredClone(a)).toEqual(a);
    expect(planFor(52).fingerprint).not.toBe(a.fingerprint);
  }, 60000);
});

describe('the shape', () => {
  it.each(SEEDS)('seed %i: three quarters of the planet, ring roads 40 to 55 m apart, a main street gate to gate', (seed) => {
    const plan = planFor(seed);
    expect(plan.share).toBeCloseTo(0.75, 2);
    const reach = plan.outline.reach[0];
    expect(reach).toBeGreaterThan(160);
    expect(reach).toBeLessThan(240);
    expect(plan.stats.bands).toBeGreaterThanOrEqual(3);
    expect(plan.stats.bands).toBeLessThanOrEqual(5);
    // The main street: two primary radials, boulevards, ending in the first two gates, far apart.
    expect(plan.mainStreet.length).toBe(2);
    expect(plan.gates.length).toBeGreaterThanOrEqual(2);
    for (let k = 0; k < 2; k++) {
      const r = plan.roads[plan.mainStreet[k]];
      expect(r.role).toBe('radial');
      expect(r.cls).toBe('boulevard');
      expect(plan.gates[k].road).toBe(r.id);
      expect(plan.gates[k].junction).toBe(r.junctions[r.junctions.length - 1]);
    }
    const [g0, g1] = plan.gates;
    const c = plan.frame.centre;
    const flat = (d: Vec3) => {
      const k = d[0] * c[0] + d[1] * c[1] + d[2] * c[2];
      return unit([d[0] - c[0] * k, d[1] - c[1] * k, d[2] - c[2] * k]);
    };
    const a = flat(g0.dir);
    const b = flat(g1.dir);
    expect((Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180) / Math.PI).toBeGreaterThanOrEqual(100);
    // Gates face out of town: a step along the heading is farther from the centre.
    for (const g of plan.gates) {
      const out = step(g.dir, g.heading, 5, plan.level);
      expect(groundDist(c, out, plan.level)).toBeGreaterThan(groundDist(c, g.dir, plan.level) + 4);
    }
  }, 60000);

  it('roads are lines of directions 2 m apart or less, ending at their first and last junctions', () => {
    for (const seed of [7, 1234]) {
      const plan = planFor(seed);
      for (const r of plan.roads) {
        const pts = lineOf(r.line);
        let len = 0;
        for (let i = 0; i + 1 < pts.length; i++) {
          const d = groundDist(pts[i], pts[i + 1], plan.level);
          expect(d).toBeLessThanOrEqual(2.001);
          len += d;
        }
        expect(r.length).toBeCloseTo(len, 1);
        const j0 = plan.junctions[r.junctions[0]].dir;
        const j1 = plan.junctions[r.junctions[r.junctions.length - 1]].dir;
        expect(groundDist(j0, pts[0], plan.level)).toBeLessThan(0.05);
        expect(groundDist(j1, pts[pts.length - 1], plan.level)).toBeLessThan(0.05);
        // Every junction on it lies on it.
        for (const j of r.junctions) {
          const d = plan.junctions[j].dir;
          let best = Infinity;
          for (const p of pts) best = Math.min(best, groundDist(d, p, plan.level));
          expect(best).toBeLessThan(1.05);
        }
      }
      // Every junction has an arm for each road through it, and two roads at least meet (or a road ends) there.
      for (const j of plan.junctions) expect(j.arms.length).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('the cells', () => {
  it.each(SEEDS)('seed %i: every block is in its cell, measured in its own chart', (seed) => {
    const plan = planFor(seed);
    let worst = 0;
    for (const cell of plan.cells) {
      const ch = cellChart(plan, cell.id);
      for (const id of cell.blocks) {
        const b = plan.blocks[id];
        expect(b.cell).toBe(cell.id);
        for (let i = 0; i < b.outline.length; i += 2) {
          worst = Math.max(worst, Math.abs(ch.scaleAt(b.outline[i], b.outline[i + 1]) - 1));
          const d = ch.toDir(b.outline[i], b.outline[i + 1]);
          expect(d[0] * cell.cap.dir[0] + d[1] * cell.cap.dir[1] + d[2] * cell.cap.dir[2]).toBeGreaterThanOrEqual(cell.cap.cos);
        }
      }
      for (const n of cell.neighbours) expect(plan.cells[n].neighbours).toContain(cell.id);
    }
    expect(plan.blocks.every((b) => plan.cells[b.cell].blocks.includes(b.id))).toBe(true);
    expect(plan.stats.chartError).toBeCloseTo(worst, 4);
    // A cell chart is true within 4 % over its blocks.
    expect(worst).toBeLessThan(0.04);
  }, 60000);

  it('across a road, the blocks on either side are a road width apart, whichever charts they are in', () => {
    let worst = 0;
    let samples = 0;
    for (const seed of [7, 22, 1234]) {
      const plan = planFor(seed);
      const index = new CityIndex(plan);
      const hit = newHit();
      for (const r of plan.roads) {
        const hw = halfWidth(plan.classes[r.cls]);
        const width = 2 * hw;
        const pts = lineOf(r.line);
        const ends = r.junctions.map((j) => plan.junctions[j].dir);
        for (let i = 1; i + 1 < pts.length; i++) {
          const p = pts[i];
          // Clear of junctions: the corners there are another shape.
          if (ends.some((e) => groundDist(e, p, plan.level) < hw * 2 + 6)) continue;
          const along = unit([pts[i + 1][0] - pts[i - 1][0], pts[i + 1][1] - pts[i - 1][1], pts[i + 1][2] - pts[i - 1][2]]);
          const side = unit(cross(p, along));
          const blocks: number[] = [];
          for (const s of [1, -1]) {
            const q = step(p, s > 0 ? side : (side.map((v) => -v) as Vec3), hw - 0.6, plan.level);
            index.query(q, hit);
            if (hit.block < 0 || hit.road !== r.id || plan.blocks[hit.block].use === 'median') break;
            blocks.push(hit.block);
          }
          if (blocks.length < 2) continue;
          // From one block's edge to the other's: their distances from the centre line add up to the road's width.
          const sum = index.distanceTo(blocks[0], p) + index.distanceTo(blocks[1], p);
          worst = Math.max(worst, Math.abs(sum - width) / width);
          samples++;
        }
      }
    }
    console.log(`across roads: ${samples} samples, worst ${(worst * 100).toFixed(2)} % of the road's width`);
    expect(samples).toBeGreaterThan(500);
    expect(worst).toBeLessThan(0.03);
  }, 60000);

  it('nothing inside the outline is unclaimed: every point is in a block or on a road', () => {
    for (const seed of [7, 1234]) {
      const plan = planFor(seed);
      const index = new CityIndex(plan);
      const hit = newHit();
      const rnd = generator(seed);
      const roads = plan.roads.map((r) => ({ pts: lineOf(r.line), hw: halfWidth(plan.classes[r.cls]) }));
      const reach = plan.outline.reach[0];
      let lost = 0;
      const n = 3000;
      for (let s = 0; s < n; s++) {
        // Even over the area: the distance from the centre by the share of the cap inside it.
        const u = rnd();
        const rho = Math.acos(1 - u * (1 - Math.cos(reach / plan.level))) * plan.level;
        const d = polarDir(plan.frame, plan.level, Math.min(reach - 0.05, rho), rnd() * 2 * Math.PI);
        index.query(d, hit);
        if (hit.block >= 0 && hit.distance <= 0.02) continue;
        let near = false;
        for (const r of roads) {
          for (const p of r.pts) {
            if (groundDist(p, d, plan.level) <= r.hw + 1.1) {
              near = true;
              break;
            }
          }
          if (near) break;
        }
        if (!near) lost++;
      }
      expect(lost).toBe(0);
    }
  }, 120000);
});

describe('the point query', () => {
  it('agrees with a search of every block in its own chart, allocates nothing, and is fast', () => {
    const plan = planFor(1234);
    const index = new CityIndex(plan);
    const hit = newHit();
    const rnd = generator(9);
    const charts = plan.cells.map((c) => cellChart(plan, c.id));
    const signed = (outline: number[], x: number, z: number): number => {
      let best = Infinity;
      let inside = false;
      const n = outline.length / 2;
      for (let k = 0; k < n; k++) {
        const ax = outline[k * 2];
        const az = outline[k * 2 + 1];
        const bx = outline[((k + 1) % n) * 2];
        const bz = outline[((k + 1) % n) * 2 + 1];
        const ex = bx - ax;
        const ez = bz - az;
        const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
        best = Math.min(best, Math.hypot(ax + ex * t - x, az + ez * t - z));
        if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
      }
      return inside ? -best : best;
    };
    const reach = plan.outline.reach[0];
    const dirs: Vec3[] = [];
    for (let s = 0; s < 4096; s++) dirs.push(polarDir(plan.frame, plan.level, rnd() * (reach + 25), rnd() * 2 * Math.PI));
    for (const d of dirs.slice(0, 2500)) {
      let best = Infinity;
      for (const b of plan.blocks) {
        const ch = charts[b.cell];
        const c = ch.toChart(d);
        // A block's chart only means something near the block.
        if (d[0] * plan.cells[b.cell].cap.dir[0] + d[1] * plan.cells[b.cell].cap.dir[1] + d[2] * plan.cells[b.cell].cap.dir[2] < 0.5) continue;
        best = Math.min(best, signed(b.outline, c[0], c[1]) * ch.scaleAt(c[0], c[1]));
      }
      index.query(d, hit);
      if (best > REACH) {
        if (hit.block >= 0) expect(hit.distance).toBeLessThanOrEqual(best + 1e-9);
        continue;
      }
      expect(hit.block).toBeGreaterThanOrEqual(0);
      expect(hit.distance).toBeCloseTo(best, 9);
      expect(index.distanceTo(hit.block, d)).toBeCloseTo(hit.distance, 9);
    }
    // Allocation: a hundred thousand queries leave the heap where it was (a query that allocated even one small
    // object would grow it by megabytes before a collection).
    for (let i = 0; i < 20000; i++) index.query(dirs[i & 4095], hit);
    const heap0 = process.memoryUsage().heapUsed;
    let sink = 0;
    for (let i = 0; i < 100000; i++) {
      index.query(dirs[i & 4095], hit);
      sink += hit.block;
    }
    const grown = process.memoryUsage().heapUsed - heap0;
    expect(sink).not.toBeNaN();
    expect(grown).toBeLessThan(1 << 20);
    // Timing: the best of three runs of 250 000 queries.
    let bestNs = Infinity;
    for (let run = 0; run < 3; run++) {
      const t0 = performance.now();
      for (let i = 0; i < 250000; i++) {
        index.query(dirs[i & 4095], hit);
        sink += hit.block;
      }
      bestNs = Math.min(bestNs, ((performance.now() - t0) * 1e6) / 250000);
    }
    console.log(`planet city query: ${bestNs.toFixed(0)} ns, heap ${grown} bytes over 100 000 queries`);
    expect(bestNs).toBeLessThan(3000);
  }, 60000);
});

describe('the time it takes', () => {
  it('plans the largest planet in 300 ms or less', () => {
    const site = siteFor(LARGEST);
    planCity(site, LARGEST);
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      planCity(site, LARGEST);
      best = Math.min(best, performance.now() - t0);
    }
    console.log(`planet city, seed ${LARGEST}: ${best.toFixed(0)} ms`);
    expect(best).toBeLessThan(300);
  }, 60000);
});
