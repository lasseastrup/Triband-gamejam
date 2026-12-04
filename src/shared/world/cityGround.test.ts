import { afterEach, describe, expect, it } from 'vitest';
import { Rng } from '../../core/rng';
import { normalize, type Vec3 } from '../math';
import { buildGameWorld, type GameWorld } from './index';
import { CITY_GROUND, CityGround, KERB, PAINT, type RailSpec } from './landforms';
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
  it('has a coarse draw-only mesh for the title on the ground it stands for', () => {
    const w = world(seed);
    const m = ground(w).coarseMesh(2);
    const V = m.paint.length;
    expect(m.indices.length).toBeGreaterThan(3000);
    for (const i of m.indices) expect(i).toBeLessThan(V);
    // Pavement and carriageway vertices on the city's own ground: never more than a kerb off the function (where the
    // coarse kerb line, cut straight across a 4.8 m cell, strays from the true one, or a piece's blend is cut
    // coarsely), and on it within a centimetre at most vertices.
    let checked = 0;
    let kerbOff = 0;
    for (let v = 0; v < V; v++) {
      const p: Vec3 = [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]];
      expect(Number.isFinite(p[0] + p[1] + p[2])).toBe(true);
      if (m.paint[v] !== PAINT.concrete && m.paint[v] !== PAINT.gap) continue;
      const d = normalize(p);
      if (w.landformAt(d)?.kind !== 'city') continue;
      checked++;
      const off = Math.abs(Math.hypot(...p) - w.groundRadius(d));
      if (off > 0.01) {
        kerbOff++;
        expect(off).toBeLessThan(KERB.height + 0.02);
      }
    }
    expect(checked).toBeGreaterThan(1000);
    // The strays are the kerb line's own vertices (a pair at each crossing, one a kerb off): under half of them.
    expect(kerbOff / checked).toBeLessThan(0.5);
  });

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
      // (Under and round a skate piece the pavement rises to the piece's plane: `lift`.)
      if (s <= -0.01 && Math.abs(g - c.level - c.lift(d)) > 1e-3 && !w.lotAt(d)) bad.push(`pavement ${(g - c.level).toFixed(3)} m off at s ${s.toFixed(2)}`);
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

/**
 * Two machines differ in the last bit of Math.sin, atan, hypot and friends (plan.test.ts): every Math function nudged
 * by one unit in the last place, at random, on `p` of its calls.
 */
const NUDGED = ['sin', 'cos', 'tan', 'atan2', 'atan', 'asin', 'acos', 'pow', 'exp', 'log', 'hypot', 'sqrt', 'cbrt'] as const;
const M = Math as unknown as Record<string, (...a: number[]) => number>;
const plainMath = Object.fromEntries(NUDGED.map((n) => [n, M[n]]));
const f64 = new Float64Array(1);
const i64 = new BigInt64Array(f64.buffer);
function nudgeMath(seed: number, p: number): void {
  let state = seed >>> 0;
  const rnd = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 4294967296;
  for (const n of NUDGED) {
    const f = plainMath[n];
    M[n] = (...a: number[]) => {
      const r = f(...a);
      const u = rnd();
      if (u >= p || !Number.isFinite(r) || r === 0) return r;
      f64[0] = r;
      i64[0] += u < p / 2 ? 1n : -1n;
      return f64[0];
    };
  }
}
const plainAgain = () => NUDGED.forEach((n) => (M[n] = plainMath[n]));

/**
 * Metres of a block's kerb with some rail along it: the outline's pieces that face a road across a pavement, sampled
 * every 0.25 m, a sample railed where a rail knot (any block's) lies within the pavement's width and 0.25 m of it.
 */
function railedAlong(b: CityGround['map']['blocks'][number], Rm: number, knots: readonly Vec3[]): number {
  const dirs = knots.map((p) => normalize(p));
  let railed = 0;
  for (let k = 0; k < b.ring.length; k++) {
    const e = b.pieceEdge[k];
    if (b.roads[e] < 0 || b.pavements[e] <= 0) continue;
    const p = b.ring[k];
    const q = b.ring[(k + 1) % b.ring.length];
    const len = Math.acos(Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])) * Rm;
    const m = Math.max(1, Math.ceil(len / 0.25));
    const reach = Math.cos((b.pavements[e] + 0.25) / Rm);
    for (let j = 0; j < m; j++) {
      const d = normalize([p[0] + ((q[0] - p[0]) * (j + 0.5)) / m, p[1] + ((q[1] - p[1]) * (j + 0.5)) / m, p[2] + ((q[2] - p[2]) * (j + 0.5)) / m]);
      if (dirs.some((r) => r[0] * d[0] + r[1] * d[1] + r[2] * d[2] > reach)) railed += len / m;
    }
  }
  return railed;
}

/** Rails as numbers to compare: per rail its closure and its knots to the millimetre. */
const railPrint = (rails: readonly RailSpec[]) => rails.map((r) => [r.closed ? 1 : 0, ...r.points.flatMap((p) => p.map((x) => Math.round(x * 1000)))]);

/** What the city keeps to itself, for the checks below. */
interface CityInside {
  N: number;
  bStart: Int32Array;
  bItems: Int32Array;
  ringContains(bi: number, p: Vec3): boolean;
  traceBlock(bi: number): { pts: Vec3[]; closed: boolean }[];
}

/** The unit direction of grid point (i, j) of cube face f, n cells per face edge (as the city's grids number them). */
function faceDir(f: number, i: number, j: number, n: number): Vec3 {
  const u = (2 * i) / n - 1;
  const v = (2 * j) / n - 1;
  const s = f % 2 === 0 ? 1 : -1;
  return normalize(f < 2 ? [s, u, v] : f < 4 ? [u, s, v] : [u, v, s]);
}

/** The city's mesh (every tile) with its vertices merged by position, and how many triangles use each edge. */
function cityEdges(c: CityGround): { pos: Vec3[]; edges: Map<string, number> } {
  const m = c.mesh();
  const P = m.positions;
  const I = m.parts[0].indices;
  const ids = new Map<string, number>();
  const pos: Vec3[] = [];
  const id = (v: number) => {
    const k = `${P[v * 3]},${P[v * 3 + 1]},${P[v * 3 + 2]}`;
    let x = ids.get(k);
    if (x === undefined) {
      ids.set(k, (x = pos.length));
      pos.push([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
    }
    return x;
  };
  const edges = new Map<string, number>();
  for (let t = 0; t < I.length; t += 3) {
    const q = [id(I[t]), id(I[t + 1]), id(I[t + 2])];
    for (let e = 0; e < 3; e++) {
      const a = q[e];
      const b = q[(e + 1) % 3];
      if (a === b) continue;
      const k = a < b ? `${a}-${b}` : `${b}-${a}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }
  return { pos, edges };
}

describe('the city on any machine: its kerb rails, cells, sea wall and middle', () => {
  afterEach(plainAgain);

  it.each([1, 22, 52, 1234])('seed %i: every block with a kerb has its rail along it', (seed) => {
    const w = world(seed);
    const c = ground(w);
    const inside = c as unknown as CityInside;
    const bad: string[] = [];
    let blocks = 0;
    let knots: Vec3[] | undefined;
    c.map.blocks.forEach((b, bi) => {
      // The outline facing a road across a pavement (a median's kerb is its outline: no pavement, no rail).
      let kerb = 0;
      for (let k = 0; k < b.ring.length; k++) {
        const e = b.pieceEdge[k];
        if (b.roads[e] < 0 || b.pavements[e] <= 0) continue;
        const p = b.ring[k];
        const q = b.ring[(k + 1) % b.ring.length];
        kerb += Math.acos(Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])) * c.Rm;
      }
      if (kerb === 0) return;
      blocks++;
      let rail = 0;
      for (const l of inside.traceBlock(bi)) {
        for (let i = 1; i < l.pts.length; i++) rail += Math.hypot(l.pts[i][0] - l.pts[i - 1][0], l.pts[i][1] - l.pts[i - 1][1], l.pts[i][2] - l.pts[i - 1][2]);
      }
      // (Seeds 1, 22, 52, 1234: at least 0.83 of a kerb of 20 m or more, 0.25 of any; a gate's Loop or the outline
      // near a verge cuts the rest. Every block's outward side once tied, and a third of them had no rail at all.)
      const floor = kerb >= 20 ? 0.8 : 0.2;
      // Where two blocks' kerbs run on in one line the rail is one, traced by whichever block the kerb field names
      // there: a sliver between two such blocks (a verge with a metre of front on the street mesh) has its kerb's
      // rail from its neighbours. So short of its own, the kerb counts as railed where any block's rail runs along it.
      if (rail < floor * kerb) rail = Math.max(rail, railedAlong(b, c.Rm, knots ??= c.rails.flatMap((r) => r.points)));
      if (rail < floor * kerb) bad.push(`block ${bi} (${b.use}): ${rail.toFixed(1)} m of rail along ${kerb.toFixed(1)} m of kerb`);
    });
    expect(blocks).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  }, 60000);

  it.each([22, 1234])('seed %i: traces the same kerb rails with every Math call a last bit off', (seed) => {
    const w = world(seed);
    const cover = w.landforms.filter((lf) => lf.kind === 'loop');
    const plain = new CityGround(0, w.city!, w.radius, w.waterRadius);
    plain.setCover(cover);
    const expected = railPrint(plain.rails);
    for (let trial = 0; trial < 2; trial++) {
      nudgeMath(4000 + trial * 7919 + seed, 0.3);
      let got: number[][];
      try {
        const c = new CityGround(0, w.city!, w.radius, w.waterRadius);
        c.setCover(cover);
        got = railPrint(c.rails);
      } finally {
        plainAgain();
      }
      expect(got.length).toBe(expected.length);
      expect(got).toEqual(expected);
    }
  }, 120000);

  it.each([1, 5, 22, 52])('seed %i: flags an index cell inside a block only where that block holds its middle', (seed) => {
    const c = ground(world(seed));
    const inside = c as unknown as CityInside;
    const N = inside.N;
    const bad: string[] = [];
    for (let cell = 0; cell < 6 * N * N; cell++) {
      const b0 = inside.bStart[cell];
      const b1 = inside.bStart[cell + 1];
      if (b0 === b1) continue;
      const f = Math.floor(cell / (N * N));
      const mid = faceDir(f, (Math.floor(cell / N) % N) + 0.5, (cell % N) + 0.5, N);
      for (let q = b0; q < b1; q++) {
        const bi = inside.bItems[q] >> 1;
        // A listed block's ring decides (the plan's own outline differs from it by millimetres).
        if ((inside.bItems[q] & 1) === 1 !== inside.ringContains(bi, mid)) bad.push(`cell ${cell}: block ${bi}`);
      }
    }
    expect(bad).toEqual([]);
  }, 60000);

  it.each([1, 22, 1234])('seed %i: stands the sea wall along the whole shore outline', (seed) => {
    const c = ground(world(seed));
    // The wall's triangles: those with a corner at its foot.
    const foot = c.seaRadius - CITY_GROUND.wallFoot;
    const walls: Vec3[][] = [];
    for (const p of c.pieces) {
      const m = p.mesh();
      const P = m.positions;
      const I = m.parts[0].indices;
      const at = (v: number): Vec3 => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      for (let t = 0; t < I.length; t += 3) {
        const tri = [at(I[t]), at(I[t + 1]), at(I[t + 2])];
        if (tri.some((v) => Math.abs(Math.hypot(v[0], v[1], v[2]) - foot) < 1e-3)) walls.push(tri);
      }
    }
    // Every 10 cm along the outline where the sea lies beyond it: a ray out from under the quay's edge meets the wall.
    const bd = { d: 0, shore: false, side: 0 };
    const C = c.centre;
    let shore = 0;
    const gaps: string[] = [];
    for (const d of c.map.outlineDirs(0.1).dirs) {
      if (c.map.boundary(d, bd).side <= 0.02) continue;
      shore++;
      const k = C[0] * d[0] + C[1] * d[1] + C[2] * d[2];
      const out = normalize([d[0] * k - C[0], d[1] * k - C[1], d[2] * k - C[2]]);
      const r = c.level - 0.4;
      const o: Vec3 = [d[0] * r - out[0] * 0.3, d[1] * r - out[1] * 0.3, d[2] * r - out[2] * 0.3];
      if (!walls.some((t) => Math.hypot(t[0][0] - o[0], t[0][1] - o[1], t[0][2] - o[2]) < 4 && rayHits(o, out, t, 1.5))) gaps.push(`at ${d.map((x) => (x * c.R).toFixed(1)).join(', ')}`);
    }
    expect(shore).toBeGreaterThan(500);
    expect(gaps.slice(0, 5)).toEqual([]);
  }, 120000);

  it.each([1, 5])('seed %i: leaves no edge deep in town, the middle included, with a triangle on one side only', (seed) => {
    const c = ground(world(seed));
    const { pos, edges } = cityEdges(c);
    const bd = { d: 0, shore: false, side: 0 };
    const open: string[] = [];
    for (const [k, n] of edges) {
      if (n !== 1) continue;
      const [a, b] = k.split('-').map(Number);
      const mid = normalize([pos[a][0] + pos[b][0], pos[a][1] + pos[b][1], pos[a][2] + pos[b][2]]);
      // (The poured ground ends at the feather and the sea wall, a little outside the outline.)
      if (c.map.boundary(mid, bd).d < -3) open.push(`${(Math.acos(Math.min(1, mid[0] * c.centre[0] + mid[1] * c.centre[1] + mid[2] * c.centre[2])) * c.Rm).toFixed(1)} m from the middle`);
    }
    expect(open.slice(0, 5)).toEqual([]);
  }, 120000);
});

/** Whether the ray from `o` along unit `d` meets triangle `t` within `far` metres (Möller-Trumbore). */
function rayHits(o: Vec3, d: Vec3, t: Vec3[], far: number): boolean {
  const e1 = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]];
  const e2 = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
  const p = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
  const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
  if (Math.abs(det) < 1e-12) return false;
  const s = [o[0] - t[0][0], o[1] - t[0][1], o[2] - t[0][2]];
  const u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) / det;
  if (u < 0 || u > 1) return false;
  const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
  const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det;
  if (v < 0 || u + v > 1) return false;
  const tt = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
  return tt >= 0 && tt < far;
}
