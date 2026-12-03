import { describe, expect, it } from 'vitest';
import { Rng } from '../../core/rng';
import { normalize, type Vec3 } from '../math';
import { buildGameWorld, type GameWorld } from './index';
import { CityGround, KERB } from './landforms';
import { lotAxes, lotContains, lotPoint } from './lots';

/**
 * The city poured: its street is the height function the board rides, its lots stand level and clear of everything
 * else, and `lotAt` answers what asking every lot would. Nothing here depends on a seed's layout (how many blocks,
 * lots or rails, or which is where), only on what every city must be.
 */

/** 1 is tiny, 1234 small. */
const SEEDS = [1, 1234];

const worlds = new Map<number, GameWorld>();
const world = (seed: number) => {
  let w = worlds.get(seed);
  if (!w) worlds.set(seed, (w = buildGameWorld(seed, { terraform: true })));
  return w;
};
const ground = (w: GameWorld) => w.cityGround as CityGround;

/** Random directions inside the city's cap. */
function inTown(w: GameWorld, n: number, seed: number): Vec3[] {
  const c = ground(w);
  const rng = new Rng(seed);
  const out: Vec3[] = [];
  const bd = { d: 0, shore: false, side: 0 };
  while (out.length < n) {
    const d = normalize([c.centre[0] + (rng.next() - 0.5) * 2 * c.map.reach, c.centre[1] + (rng.next() - 0.5) * 2 * c.map.reach, c.centre[2] + (rng.next() - 0.5) * 2 * c.map.reach]);
    if (c.map.boundary(d, bd).d < -0.1) out.push(d);
  }
  return out;
}

describe.each(SEEDS)('the city of seed %i', (seed) => {
  it('is planned and poured first, with its lots and plan on the world', () => {
    const w = world(seed);
    expect(w.city).not.toBeNull();
    expect(w.cityGround).toBe(w.landforms[0]);
    expect(w.lots).toBe(w.city!.lots);
    expect(w.lots.length).toBeGreaterThan(0);
  }, 60000);

  it('is one level of pavement with the carriageway a kerb below it, and a kerb no higher than 10 cm', () => {
    const w = world(seed);
    const c = ground(w);
    const bad: string[] = [];
    for (const d of inTown(w, 4000, seed)) {
      // (Where the Loop leaves town it is poured over the street: its own tests hold it.)
      if (w.landformAt(d) !== c) continue;
      const s = c.field(d);
      const g = w.groundRadius(d);
      if (s <= -0.01 && Math.abs(g - c.level) > 1e-3 && !w.lotAt(d)) bad.push(`pavement ${(g - c.level).toFixed(3)} m off at s ${s.toFixed(2)}`);
      if (s >= KERB.face + 0.01 && Math.abs(g - (c.level - KERB.height)) > 1e-3) bad.push(`carriageway ${(g - c.level).toFixed(3)} m at s ${s.toFixed(2)}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
    expect(KERB.height).toBeLessThanOrEqual(0.1);
  }, 60000);

  it('has kerb rails along the kerb top, closed round blocks, with knots the grind can afford', () => {
    const w = world(seed);
    const c = ground(w);
    const rails = c.rails;
    expect(rails.length).toBeGreaterThan(0);
    expect(rails.some((r) => r.closed)).toBe(true);
    const bad: string[] = [];
    for (const r of rails) {
      for (let k = 0; k < r.points.length; k++) {
        const p = r.points[k];
        const q = r.points[(k + 1) % r.points.length];
        const l = Math.hypot(p[0], p[1], p[2]);
        // On the pavement's side of the kerb line, a rail's radius in, its centre under the pavement's level.
        const s = c.field([p[0] / l, p[1] / l, p[2] / l]);
        if (Math.abs(s + KERB.railRadius) > 0.015) bad.push(`${r.name} knot ${k} at s ${s.toFixed(3)}`);
        if (Math.abs(l - (c.level - KERB.railDrop)) > 2e-3) bad.push(`${r.name} knot ${k} ${(l - c.level).toFixed(3)} m`);
        if ((r.closed || k < r.points.length - 1) && Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) > 4.01) bad.push(`${r.name} knots ${k}: too far apart`);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60000);

  it('stands every lot level, and keeps rails, pieces and spawn points off the lots', () => {
    const w = world(seed);
    const bad: string[] = [];
    for (const lot of w.lots) {
      const ax = lotAxes(lot);
      for (const [x, z] of [
        [0, 0],
        [-0.4, -0.4],
        [0.4, 0.4],
        [-0.4, 0.4],
        [0.4, -0.4],
      ]) {
        const g = w.groundRadius(lotPoint(ax, x * lot.width, 0, z * lot.depth));
        if (Math.abs(g - lot.level) > 1e-3) bad.push(`lot ${lot.id}: ground ${(g - lot.level).toFixed(3)} m off its level`);
      }
      for (const lf of w.landforms) for (const r of lf.rails) for (const p of r.points) if (lotContains(lot, ax, p, -0.05)) bad.push(`lot ${lot.id}: ${r.name} runs over it`);
      for (const sp of w.spots) if (lotContains(lot, ax, sp.dir, 1)) bad.push(`lot ${lot.id}: ${sp.kind} stands on it`);
      for (const p of w.spawnPoints) if (lotContains(lot, ax, p, 0.5)) bad.push(`lot ${lot.id}: a spawn point on it`);
    }
    const rng = new Rng(seed);
    for (let i = 0; i < 200; i++) if (w.lotAt(w.randomDrySpot(rng, [], 0), 0.5)) bad.push('a dry spot on a lot');
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60000);

  it('answers lotAt as asking every lot would', () => {
    const w = world(seed);
    const axes = w.lots.map((l) => lotAxes(l));
    const bad: string[] = [];
    let on = 0;
    for (const d of inTown(w, 4000, seed + 7)) {
      for (const margin of [0, 0.5, 2]) {
        const got = w.lotAt(d, margin);
        const any = w.lots.some((l, i) => lotContains(l, axes[i], d, margin));
        if (!!got !== any || (got && !lotContains(got, lotAxes(got), d, margin))) bad.push(`margin ${margin}: lotAt ${got?.id}, brute force ${any}`);
        if (got) on++;
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
    expect(on).toBeGreaterThan(0);
  }, 60000);
  it('traces its kerb rails per group without a mesh, the same as all at once, and lists each near its tiles', () => {
    const w = world(seed);
    const fresh = new CityGround(0, w.city!, w.radius, w.waterRadius);
    fresh.setCover(w.landforms.filter((lf) => lf.kind === 'loop'));
    const all = ground(w).rails;
    let n = 0;
    for (let g = 0; g < fresh.groupCount; g++) n += fresh.groupRails(g).length;
    expect(n).toBe(all.length);
    // Every group is listed by some tile, and a rail's knots lie in tiles that list its group.
    const listed = new Set<number>();
    for (const p of fresh.pieces) for (const g of p.groups) listed.add(g);
    for (let g = 0; g < fresh.groupCount; g++) if (fresh.groupRails(g).length) expect(listed.has(g)).toBe(true);
    // No mesh was cut for it.
    expect((fresh as unknown as { meshes: Map<number, unknown> }).meshes.size).toBe(0);
  }, 60000);

  it('runs the Loop down the main street and round the wild quarter: closed, continuous, on the carriageway in town', () => {
    const w = world(seed);
    const L = w.loop!;
    const c = ground(w);
    expect(L.closed).toBe(true);
    expect(w.loopTown).toBeGreaterThan(10);
    const bad: string[] = [];
    for (let i = 0; i < L.n; i++) {
      const a = L.knot(i);
      const b = L.knot((i + 1) % L.n);
      const gap = Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * w.radius;
      if (gap > 0.6) bad.push(`knots ${i}-${i + 1} ${gap.toFixed(2)} m apart`);
      if (i < w.loopTown) {
        // In town: on the street (the carriageway, off the kerb), at its level.
        if (c.field(a) < KERB.face + 0.3) bad.push(`town knot ${i} at s ${c.field(a).toFixed(2)}`);
        if (Math.abs(w.groundRadius(a) - (c.level - KERB.height)) > 0.01 && w.landformAt(a) === c) bad.push(`town knot ${i} off the carriageway's level`);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
    // The poured stretch: its ends are the line's ends in town (the two gates), flush with the carriageway.
    const wild = w.landforms.find((lf) => lf.kind === 'loop')!;
    const first = L.knot(0);
    const last = L.knot(w.loopTown - 1);
    expect(Math.abs(wild.surface(last) - (c.level - KERB.height))).toBeLessThan(0.01);
    expect(Math.abs(wild.surface(first) - (c.level - KERB.height))).toBeLessThan(0.01);
    // Out of town it is the poured Loop, the line's levels its own.
    for (let i = w.loopTown + 40; i < L.n - 40; i += 17) expect(wild.surface(L.knot(i))).not.toBeNaN();
  }, 60000);

  it('spawns on carriageways all over town and on the Loop, heading along the road, clear of kerbs and lots', () => {
    const w = world(seed);
    const c = ground(w);
    let town = 0;
    const bad: string[] = [];
    w.spawnPoints.forEach((p, i) => {
      const h = w.spawnHeading(p);
      if (!h) bad.push(`spawn ${i}: no heading`);
      if (w.lotAt(p, 1)) bad.push(`spawn ${i}: on a lot`);
      if (!w.walkable(p)) bad.push(`spawn ${i}: not walkable`);
      if (w.landformAt(p) === c) {
        town++;
        if (c.field(p) < KERB.face + 0.5) bad.push(`spawn ${i}: by a kerb`);
      }
    });
    expect(bad.slice(0, 5)).toEqual([]);
    expect(town).toBeGreaterThan(20);
    expect(w.spawnPoints.length - town).toBeGreaterThan(3);
    // Every ring of town has some.
    const plan = w.city!;
    const bands = new Set<number>();
    for (const p of w.spawnPoints) {
      const cell = plan.cells.find((cl) => cl.cap.dir[0] * p[0] + cl.cap.dir[1] * p[1] + cl.cap.dir[2] * p[2] > cl.cap.cos);
      if (cell) bands.add(cell.band);
    }
    expect(bands.size).toBeGreaterThanOrEqual(Math.min(3, plan.stats.bands));
  }, 60000);

  it('says in one rule where a walker may stand: never on a lot, on any poured ground, dry and reachable elsewhere', () => {
    const w = world(seed);
    let walk = 0;
    for (const d of inTown(w, 2000, seed + 3)) {
      const on = w.walkable(d);
      expect(on).toBe(!w.lotAt(d));
      if (on) walk++;
    }
    expect(walk).toBeGreaterThan(0);
    // Over the whole planet: the sea is never walkable (unless poured), lots never are.
    for (let k = 0; k < 3000; k++) {
      const z = 1 - (2 * (k + 0.5)) / 3000;
      const a = k * 2.399963229728653;
      const s = Math.sqrt(1 - z * z);
      const d: Vec3 = [s * Math.cos(a), z, s * Math.sin(a)];
      if (!w.walkable(d)) continue;
      expect(w.lotAt(d)).toBeNull();
      if (!w.nearPoured(d, 0)) expect(w.groundRadius(d)).toBeGreaterThan(w.waterRadius);
    }
  }, 60000);

  it('lists its streets for traffic and lights: every road with its line, class and name', () => {
    const w = world(seed);
    expect(w.streets.length).toBe(w.city!.roads.length);
    for (const s of w.streets) {
      expect(s.line.length % 3).toBe(0);
      expect(s.line.length).toBeGreaterThanOrEqual(6);
      expect(s.name.length).toBeGreaterThan(0);
    }
  }, 60000);
});
