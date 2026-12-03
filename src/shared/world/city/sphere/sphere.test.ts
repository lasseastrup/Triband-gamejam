import { afterEach, describe, expect, it } from 'vitest';
import { buildGameWorld } from '../../GameWorld';
import type { Vec3 } from '../../../math';
import { siteOf } from '../index';
import { lotQuad } from '../measure';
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

// --- Part two: what the town is made of. ---

const outlineOf = (flat: number[]): [number, number][] => {
  const out: [number, number][] = [];
  for (let i = 0; i < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
};
/** Signed distance to an outline (negative inside), chart metres. */
const signedTo = (poly: [number, number][], x: number, z: number): number => {
  let best = Infinity;
  let inside = false;
  for (let k = 0; k < poly.length; k++) {
    const [ax, az] = poly[k];
    const [bx, bz] = poly[(k + 1) % poly.length];
    const ex = bx - ax;
    const ez = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
    best = Math.min(best, Math.hypot(ax + ex * t - x, az + ez * t - z));
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside ? -best : best;
};
const TINY = [1, 7, 9, 10, 22, 52, 99];

describe('the town', () => {
  it.each(SEEDS)('seed %i: roads take 37 to 46 % of the city; open share, front cover and lots as the brief asks', (seed) => {
    const plan = planFor(seed);
    const s = plan.stats;
    expect(s.roadShare).toBeGreaterThanOrEqual(0.37);
    expect(s.roadShare).toBeLessThanOrEqual(0.46);
    expect(s.openShare).toBeGreaterThanOrEqual(0.35);
    expect(s.openShare).toBeLessThanOrEqual(0.5);
    expect(s.frontCover).toBeGreaterThanOrEqual(0.8);
    expect(plan.lots.length).toBeLessThanOrEqual(450);
    if (TINY.includes(seed)) expect(plan.lots.length).toBeGreaterThanOrEqual(175);
    // The classes as a hierarchy: boulevards only for the Ring and the main street, lanes only inside cells.
    for (const r of plan.roads) {
      if (r.cls === 'boulevard') expect(r.role === 'ring' || plan.mainStreet.includes(r.id)).toBe(true);
      if (r.role === 'grid') expect(r.cls).toBe('lane');
      if (r.role === 'edge') expect(r.cls).toBe('avenue');
    }
  }, 60000);

  it.each(SEEDS)('seed %i: a square set into a corner on a ring road of every built cell, a quarter or so of it', (seed) => {
    const plan = planFor(seed);
    let inner = 0;
    let built = 0;
    for (const cell of plan.cells) {
      if (cell.id === 0) continue;
      const blocks = cell.blocks.map((i) => plan.blocks[i]);
      if (!blocks.some((b) => b.use === 'built')) continue;
      built++;
      const squares = blocks.filter((b) => b.square);
      expect(squares.length).toBe(1);
      const sq = squares[0];
      let area = 0;
      for (const b of blocks) if (b.use === 'built' || b.square || (b.pocket && b.use === 'plaza')) area += b.area;
      expect(sq.area / area).toBeLessThanOrEqual(1 / 3 + 0.02);
      // On a ring road (the Ring, a ring road or the Edge Road) and along it, not across the block: its other street
      // side is a radial or a lane, and none of its edges is cut askew through the block.
      const roles = new Set(sq.roads.filter((r) => r >= 0).map((r) => plan.roads[r].role));
      expect(roles.has('ring') || roles.has('band') || roles.has('edge')).toBe(true);
      const ringRoads = sq.roads.filter((r) => r >= 0 && plan.roads[r].role !== 'radial' && plan.roads[r].role !== 'grid');
      if (ringRoads.some((r) => plan.roads[r].junctions.length > 0 && Math.min(...plan.roads[r].junctions) >= 0)) {
        // Inner when its ring road is nearer the centre than the cell's middle.
        const r = ringRoads[0];
        const line = plan.roads[r].line;
        const mid: Vec3 = [line[0], line[1], line[2]];
        if (groundDist(plan.frame.centre, mid, plan.level) < (cell.inner + cell.outer) / 2) inner++;
      }
    }
    // On the inner ring road in about half the cells.
    expect(inner / built).toBeGreaterThan(0.25);
    expect(inner / built).toBeLessThan(0.75);
  }, 60000);

  it.each(SEEDS)('seed %i: every front stands within half a metre of the back of the pavement', (seed) => {
    const plan = planFor(seed);
    let worst = 0;
    plan.lots.forEach((lot, i) => {
      if (lot.use === 'landmark' || lot.use === 'works') return;
      const b = plan.blocks[plan.lotBlocks[i]];
      const ch = cellChart(plan, b.cell);
      const q = lotQuad(ch, lot);
      const poly = outlineOf(b.outline);
      // The front: corners 2 and 3, and the middle between them.
      for (const p of [q[2], q[3], [(q[2][0] + q[3][0]) / 2, (q[2][1] + q[3][1]) / 2]] as [number, number][]) {
        worst = Math.max(worst, -signedTo(poly, p[0], p[1]) * ch.scaleAt(p[0], p[1]));
      }
    });
    expect(worst).toBeLessThanOrEqual(0.5);
  }, 60000);

  it.each(SEEDS)('seed %i: one cell in six open, never two side by side, one in every band', (seed) => {
    const plan = planFor(seed);
    const open = plan.cells.filter((c) => c.id > 0 && c.blocks.every((i) => ['plaza', 'park', 'median', 'verge', 'quay'].includes(plan.blocks[i].use)) && c.blocks.every((i) => !plan.blocks[i].square));
    expect(open.length).toBe(Math.max(plan.stats.bands, Math.round((plan.cells.length - 1) / 6)));
    expect(open.filter((c) => c.kind === 'park').length).toBe(1);
    for (let b = 1; b <= plan.stats.bands; b++) expect(open.some((c) => c.band === b)).toBe(true);
    const span = (c: (typeof open)[number]): [number, number] => [c.bearing0, c.bearing1 > c.bearing0 ? c.bearing1 : c.bearing1 + 2 * Math.PI];
    for (const a of open) {
      for (const b of open) {
        if (a.id >= b.id || !a.neighbours.includes(b.id)) continue;
        const [a0, a1] = span(a);
        const [b0, b1] = span(b);
        let touch = false;
        if (a.band === b.band) {
          // Across a radial: one ends where the other starts.
          const close = (x: number, y: number) => Math.abs(((x - y + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) < 1e-9;
          touch = close(a1 % (2 * Math.PI), b0) || close(b1 % (2 * Math.PI), a0);
        } else if (Math.abs(a.band - b.band) === 1) {
          // Across the ring road between their bands, where their bearings overlap.
          for (const k of [-2 * Math.PI, 0, 2 * Math.PI]) if (a0 < b1 + k - 1e-9 && b0 + k < a1 - 1e-9) touch = true;
        }
        expect(touch).toBe(false);
      }
    }
  }, 60000);

  it.each(SEEDS)('seed %i: landmarks on squares of the outer bands and on the quay, 6 to 9 storeys, 80 m apart', (seed) => {
    const plan = planFor(seed);
    const [central, ...rest] = plan.landmarks.map((i) => plan.lots[i]);
    expect(central.use).toBe('landmark');
    expect(rest.length).toBeGreaterThanOrEqual(4);
    expect(rest.length).toBeLessThanOrEqual(6);
    const all = [central, ...rest];
    for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length; b++) expect(groundDist(all[a].dir, all[b].dir, plan.level)).toBeGreaterThanOrEqual(80);
    let quay = 0;
    plan.landmarks.slice(1).forEach((id) => {
      const lot = plan.lots[id];
      const b = plan.blocks[plan.lotBlocks[id]];
      expect(lot.use).toBe('landmark');
      expect(lot.storeys).toBeGreaterThanOrEqual(6);
      expect(lot.storeys).toBeLessThanOrEqual(9);
      if (b.use === 'quay') quay++;
      else {
        expect(b.square).toBe(true);
        expect(plan.cells[b.cell].band).toBeGreaterThanOrEqual(2);
      }
      // It stands on its block.
      const ch = cellChart(plan, b.cell);
      const q = lotQuad(ch, lot);
      const poly = outlineOf(b.outline);
      for (const p of q) expect(signedTo(poly, p[0], p[1])).toBeLessThan(0.05);
    });
    if (plan.blocks.some((b) => b.use === 'quay')) expect(quay).toBe(1);
  }, 60000);

  it.each(SEEDS)('seed %i: 8 to 12 districts, each a few neighbouring cells of one kind', (seed) => {
    const plan = planFor(seed);
    expect(plan.districts.length).toBeGreaterThanOrEqual(8);
    expect(plan.districts.length).toBeLessThanOrEqual(12);
    for (const d of plan.districts) {
      const cells = plan.cells.filter((c) => c.district === d.id);
      expect(cells.length).toBeGreaterThan(0);
      for (const c of cells) expect(c.kind).toBe(d.kind);
      // Joined: every cell of a district reaches the others through cells of it.
      const seen = new Set([cells[0].id]);
      for (const id of seen) for (const n of plan.cells[id].neighbours) if (plan.cells[n].district === d.id) seen.add(n);
      expect(seen.size).toBe(cells.length);
    }
    for (const b of plan.blocks) expect(b.district).toBe(plan.cells[b.cell].district);
    expect(new Set(plan.districts.map((d) => d.name)).size).toBeGreaterThanOrEqual(plan.districts.length - 1);
  }, 60000);

  it.each(SEEDS)('seed %i: the main line runs gate to gate down the right-hand carriageway', (seed) => {
    const plan = planFor(seed);
    const pts = lineOf(plan.mainLine);
    expect(pts.length).toBeGreaterThan(10);
    for (let i = 0; i + 1 < pts.length; i++) expect(groundDist(pts[i], pts[i + 1], plan.level)).toBeLessThanOrEqual(2.001);
    const bv = plan.classes.boulevard;
    const off = (bv.median / 2 + bv.carriageway / 2) / 2;
    expect(groundDist(pts[0], plan.gates[0].dir, plan.level)).toBeLessThan(off + 0.1);
    expect(groundDist(pts[pts.length - 1], plan.gates[1].dir, plan.level)).toBeLessThan(off + 0.1);
    // Every point `off` from the centre line of the main street or the Ring, and that line on its left.
    const centre = [...plan.mainStreet, ...plan.roads.filter((r) => r.role === 'ring').map((r) => r.id)].flatMap((id) => lineOf(plan.roads[id].line));
    const corners = plan.mainStreet.map((id) => lineOf(plan.roads[id].line)[0]);
    let checked = 0;
    for (let i = 1; i + 1 < pts.length; i++) {
      const p = pts[i];
      let best = Infinity;
      let near: Vec3 = p;
      for (const c of centre) {
        const d = groundDist(p, c, plan.level);
        if (d < best) {
          best = d;
          near = c;
        }
      }
      // Near a corner the nearest centre point is the crossing road's, and the turn crosses the Ring's far
      // carriageway when it goes round the other way: between corners it is this road's.
      if (best > off + 1.2 || corners.some((c) => groundDist(c, p, plan.level) < 12)) continue;
      expect(best).toBeGreaterThan(off - 1.1);
      const travel = unit([pts[i + 1][0] - pts[i - 1][0], pts[i + 1][1] - pts[i - 1][1], pts[i + 1][2] - pts[i - 1][2]]);
      const right = cross(travel, p);
      const toCentre: Vec3 = [near[0] - p[0], near[1] - p[1], near[2] - p[2]];
      expect(right[0] * toCentre[0] + right[1] * toCentre[1] + right[2] * toCentre[2]).toBeLessThan(0);
      checked++;
    }
    expect(checked).toBeGreaterThan(pts.length / 2);
  }, 60000);
});

describe('the time it takes', () => {
  // The budget is 300 ms on a quiet machine, and `node tools/city/planet.mjs --time <seeds>` is where it is watched.
  // Here only a gross slip fails: the suite runs many files at once beside whatever else the machine is doing, and a
  // limit on the clock that tight fails for no fault of the plan.
  it('plans the largest planet in well under 3 s (300 ms on a quiet machine)', () => {
    const site = siteFor(LARGEST);
    planCity(site, LARGEST);
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      planCity(site, LARGEST);
      best = Math.min(best, performance.now() - t0);
    }
    console.log(`planet city, seed ${LARGEST}: ${best.toFixed(0)} ms`);
    expect(best).toBeLessThan(3000);
  }, 60000);
});
