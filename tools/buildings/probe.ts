/**
 * The buildings of many planets, without a browser: `npx tsx tools/buildings/probe.ts [from] [to] [--quality=low|medium]
 * [--terraform=0|1] [--times]` (seeds 1 to 40 on the shared world's default by default). Per seed:
 *
 * - **rays**: the buildings page's `rays()` (dev/buildings.ts) cast at the bake's colliders by hand instead of Rapier:
 *   a ray at each front wall's left end and one down at each roof, how far off the wanted distance it hits; and, at the
 *   same rays, how far the collider's hit is from the drawn mesh's (the drawn shell itself).
 * - **row**: `checkRow` on the planet's lots, as the page: shared walls with gaps or doubled faces, corners apart.
 * - **reach**: how far a building's footprint (its collider without the gap walls, below FOOT metres) stands outside
 *   its own lot, and into another lot, beyond 2 cm. Outside its own lot: only to the sides and back count (a front may
 *   stand on the pavement with a step or a plinth). Higher up (eaves, a landmark's crown) a building may overhang its
 *   lot: `aloft` says how far into another lot, for the look, without a budget.
 * - **--times**: designing and meshing the planet's buildings, the least of five bakes (ms).
 *
 * Exits 1 when any seed is over a budget (the page's: rays 5 cm, corners 2 cm; reach 2 cm).
 */
import { performance } from 'node:perf_hooks';
import { buildGameWorld } from '../../src/shared/world';
import { lotAxes, lotLocal, lotPoint, type LotAxes } from '../../src/shared/world/lots';
import { bakeBuildings, worldLots } from '../../src/buildings/Buildings';
import { checkRow } from '../../src/buildings/checks';
import { findEaveRoom } from '../../src/buildings/row';
import { worldPlan } from '../../src/buildings/city';
import { roofAt, buildInto, type BuildQuality } from '../../src/buildings/geometry';
import { Mesher } from '../../src/buildings/mesher';

type V = [number, number, number];

/** Metres above the lot's level: below is the footprint, above may overhang (the lowest eaves stand at 2.5 m). */
const FOOT = 2;
const BUDGET = { rayOff: 0.05, drawn: 0.05, cornerGap: 0.02, reach: 0.02 };

const argv = process.argv.slice(2);
const nums = argv.filter((a) => /^\d+$/.test(a)).map(Number);
const opt = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const from = nums[0] ?? 1;
const to = nums[1] ?? (nums.length ? from : 40);
const quality = (opt('quality') ?? 'medium') as BuildQuality;
const terraform = opt('terraform');
const times = argv.includes('--times');

// ---- Ray casting against a triangle soup ------------------------------------------------------------------------

interface Soup {
  pos: ArrayLike<number>;
  idx: ArrayLike<number>;
  hash: Map<string, number[]>;
}

const CELL = 6;
const cellKey = (i: number, j: number, k: number) => `${i},${j},${k}`;

function soup(pos: ArrayLike<number>, idx: ArrayLike<number>): Soup {
  const hash = new Map<string, number[]>();
  for (let t = 0; t < idx.length / 3; t++) {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 3; k++) {
      const v = idx[t * 3 + k] * 3;
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], pos[v + a]);
        hi[a] = Math.max(hi[a], pos[v + a]);
      }
    }
    for (let i = Math.floor(lo[0] / CELL); i <= Math.floor(hi[0] / CELL); i++)
      for (let j = Math.floor(lo[1] / CELL); j <= Math.floor(hi[1] / CELL); j++)
        for (let k = Math.floor(lo[2] / CELL); k <= Math.floor(hi[2] / CELL); k++) {
          const key = cellKey(i, j, k);
          let l = hash.get(key);
          if (!l) hash.set(key, (l = []));
          l.push(t);
        }
  }
  return { pos, idx, hash };
}

/** The nearest hit along a unit ray within `max` metres, or null. */
function cast(s: Soup, o: V, d: V, max: number): number | null {
  const seen = new Set<number>();
  let best: number | null = null;
  const P = s.pos;
  for (let step = 0; step <= max + CELL / 3; step += CELL / 6) {
    const x = o[0] + d[0] * step, y = o[1] + d[1] * step, z = o[2] + d[2] * step;
    // The cell and its neighbours: a ray may pass a cell's corner between samples.
    const ci = Math.floor(x / CELL), cj = Math.floor(y / CELL), ck = Math.floor(z / CELL);
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++)
        for (let dk = -1; dk <= 1; dk++) {
          const l = s.hash.get(cellKey(ci + di, cj + dj, ck + dk));
          if (!l) continue;
          for (const t of l) {
            if (seen.has(t)) continue;
            seen.add(t);
            const a = s.idx[t * 3] * 3, b = s.idx[t * 3 + 1] * 3, c = s.idx[t * 3 + 2] * 3;
            const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
            const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
            const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
            const det = e1x * px + e1y * py + e1z * pz;
            if (Math.abs(det) < 1e-12) continue;
            const inv = 1 / det;
            const tx = o[0] - P[a], ty = o[1] - P[a + 1], tz = o[2] - P[a + 2];
            const u = (tx * px + ty * py + tz * pz) * inv;
            if (u < -1e-7 || u > 1 + 1e-7) continue;
            const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
            const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
            if (v < -1e-7 || u + v > 1 + 1e-7) continue;
            const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
            if (tt > 0 && tt <= max && (best === null || tt < best)) best = tt;
          }
        }
  }
  return best;
}

function merged(cs: readonly { position: ArrayLike<number>; index: ArrayLike<number> }[]): Soup {
  let nv = 0, ni = 0;
  for (const c of cs) {
    nv += c.position.length;
    ni += c.index.length;
  }
  const pos = new Float64Array(nv);
  const idx = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const c of cs) {
    pos.set(c.position, vo);
    for (let k = 0; k < c.index.length; k++) idx[io + k] = c.index[k] + vo / 3;
    vo += c.position.length;
    io += c.index.length;
  }
  return soup(pos, idx);
}

// ---- One planet -------------------------------------------------------------------------------------------------

interface SeedReport {
  seed: number;
  buildings: number;
  rays: number;
  misses: number;
  rayWorst: number;
  drawnWorst: number;
  row: { pairs: number; gaps: number; doubles: number; cornerGap: number };
  /** Worst reach out of a building's own lot (sides and back) and into another lot (metres). */
  outside: number;
  into: number;
  aloft: number;
  problems: string[];
  ms?: { design: number; mesh: number; total: number };
}

function probe(seed: number): SeedReport {
  const world = buildGameWorld(seed, terraform === undefined ? {} : { terraform: terraform !== '0' });
  const lots = worldLots(world);
  const plan = worldPlan(world);
  const b = bakeBuildings(lots, quality, plan);
  const rep: SeedReport = {
    seed,
    buildings: b.lots.length,
    rays: 0,
    misses: 0,
    rayWorst: 0,
    drawnWorst: 0,
    row: { pairs: 0, gaps: 0, doubles: 0, cornerGap: 0 },
    outside: 0,
    into: 0,
    aloft: 0,
    problems: [],
  };
  const note = (s: string) => {
    if (rep.problems.length < 12) rep.problems.push(s);
  };

  // Rays, as the page's rays().
  const C = merged(b.colliders);
  const M = soup(b.mesh.position, b.mesh.index);
  const ray = (axes: LotAxes, a: V, z: V, what: string) => {
    const p = lotPoint(axes, a[0], a[1], a[2]) as V;
    const q = lotPoint(axes, z[0], z[1], z[2]) as V;
    const want = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    const d: V = [(q[0] - p[0]) / want, (q[1] - p[1]) / want, (q[2] - p[2]) / want];
    rep.rays++;
    const hc = cast(C, p, d, want + 3);
    if (hc === null) {
      rep.misses++;
      note(`${what}: no hit`);
      return;
    }
    const off = Math.abs(hc - want);
    rep.rayWorst = Math.max(rep.rayWorst, off);
    if (off > BUDGET.rayOff) note(`${what}: ${off.toFixed(3)} m off`);
    const hm = cast(M, p, d, want + 3);
    const drawn = hm === null ? Infinity : Math.abs(hm - hc);
    rep.drawnWorst = Math.max(rep.drawnWorst, drawn);
    if (drawn > BUDGET.drawn) note(`${what}: collider ${drawn.toFixed(3)} m from the drawn shell`);
  };
  b.designs.forEach((d, i) => {
    const lot = b.lots[i];
    const axes = lotAxes(lot);
    const t0 = d.tiers[0];
    ray(axes, [t0.x0 + 0.2, 1.5, t0.z1 + 3], [t0.x0 + 0.2, 1.5, t0.z1], `building ${lot.id} front`);
    const top = d.tiers[d.tiers.length - 1];
    const x = (top.x0 + top.x1) / 2 + (top.x1 - top.x0) * 0.2;
    const zr = top.z1 - 1.3;
    const cx = (top.x0 + top.x1) / 2;
    const cz = (top.z0 + top.z1) / 2;
    const blocked = d.details.some((it) => (it.kind === 'chimney' || it.kind === 'bulkhead') && Math.abs(cx + it.u - x) < 1.6 && Math.abs(cz + it.y - zr) < 1.8);
    if (blocked || d.crown) return;
    const yr = d.roof.kind === 'flat' ? top.y1 : roofAt(d, x, zr);
    ray(axes, [x, yr + 4, zr], [x, yr, zr], `building ${lot.id} roof (${d.roof.kind})`);
  });

  // Shared walls, as the page's check().row.
  const row = checkRow(b.lots, quality === 'low' ? 'low' : 'medium');
  rep.row = { pairs: row.pairs, gaps: row.gaps, doubles: row.doubles, cornerGap: row.cornerGap };
  if (row.gaps || row.doubles || row.cornerGap > BUDGET.cornerGap) note(`row: ${row.gaps} gaps, ${row.doubles} doubled, corners ${row.cornerGap.toFixed(4)} m: ${row.problems.slice(0, 3).join('; ')}`);

  // Reach: each building's solid shell without its gap walls, against its own lot and the lots near it.
  const axes = b.lots.map((l) => lotAxes(l));
  const reach = b.lots.map((l) => Math.hypot(l.width, l.depth) / 2);
  // The eaves as the bake cuts them back beside a close neighbour.
  const eaves = findEaveRoom(b.lots.map((lot, k) => ({ lot, axes: axes[k], design: b.designs[k] })));
  const loc: V = [0, 0, 0];
  const pt: V = [0, 0, 0];
  b.designs.forEach((d, i) => {
    const lot = b.lots[i];
    const shell = buildInto(new Mesher(), d, axes[i], { quality, eaves: eaves[i] });
    const near: number[] = [];
    for (let j = 0; j < b.lots.length; j++) {
      if (j === i) continue;
      const o = b.lots[j];
      const cos = lot.dir[0] * o.dir[0] + lot.dir[1] * o.dir[1] + lot.dir[2] * o.dir[2];
      if (cos > Math.cos((reach[i] + reach[j] + 1) / lot.level)) near.push(j);
    }
    let out = 0;
    let into = 0;
    let intoWho = -1;
    let aloft = 0;
    const p = shell.position;
    for (let v = 0; v < p.length; v += 3) {
      pt[0] = p[v];
      pt[1] = p[v + 1];
      pt[2] = p[v + 2];
      const l = Math.hypot(pt[0], pt[1], pt[2]);
      // At the ground: a point's place on the planet (its height does not matter here).
      const foot = l - lot.level < FOOT;
      lotLocal(axes[i], [pt[0] / l, pt[1] / l, pt[2] / l], loc);
      const ox = Math.abs(loc[0]) - lot.width / 2;
      const oz = -loc[2] - lot.depth / 2;
      if (foot) out = Math.max(out, ox, oz);
      for (const j of near) {
        const o = b.lots[j];
        lotLocal(axes[j], [pt[0] / l, pt[1] / l, pt[2] / l], loc);
        const depth = Math.min(o.width / 2 - Math.abs(loc[0]), o.depth / 2 - Math.abs(loc[2]));
        if (!foot) aloft = Math.max(aloft, depth);
        else if (depth > into) {
          into = depth;
          intoWho = o.id;
        }
      }
    }
    rep.outside = Math.max(rep.outside, out);
    rep.into = Math.max(rep.into, into);
    rep.aloft = Math.max(rep.aloft, aloft);
    if (out > BUDGET.reach) note(`building ${lot.id} stands ${out.toFixed(3)} m out of its lot`);
    if (into > BUDGET.reach) note(`building ${lot.id} reaches ${into.toFixed(3)} m into lot ${intoWho}`);
  });

  if (times) {
    let best = { design: Infinity, mesh: Infinity, total: Infinity };
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      const again = bakeBuildings(lots, quality, plan);
      const total = performance.now() - t0;
      if (total < best.total) best = { design: again.ms.design, mesh: again.ms.mesh, total };
    }
    rep.ms = best;
  }
  return rep;
}

// ---- All of them ------------------------------------------------------------------------------------------------

const f = (m: number) => (m * 1000).toFixed(1).padStart(6);
let bad = 0;
const sum = { design: 0, mesh: 0, total: 0 };
console.log(`buildings probe: seeds ${from} to ${to}, ${quality}${terraform === undefined ? '' : `, terraform ${terraform}`} (mm unless said)`);
console.log('seed  bldgs  rays miss  rayWorst  drawn  pairs gaps dbl corner  outside   into  aloft' + (times ? '   design   mesh  total ms' : ''));
for (let s = from; s <= to; s++) {
  const r = probe(s);
  const over = r.misses > 0 || r.rayWorst > BUDGET.rayOff || r.drawnWorst > BUDGET.drawn || r.row.gaps > 0 || r.row.doubles > 0 || r.row.cornerGap > BUDGET.cornerGap || r.outside > BUDGET.reach || r.into > BUDGET.reach;
  if (over) bad++;
  if (r.ms) {
    sum.design += r.ms.design;
    sum.mesh += r.ms.mesh;
    sum.total += r.ms.total;
  }
  console.log(
    `${String(s).padStart(4)} ${String(r.buildings).padStart(6)} ${String(r.rays).padStart(5)} ${String(r.misses).padStart(4)}  ${f(r.rayWorst)}  ${f(r.drawnWorst)} ${String(r.row.pairs).padStart(6)} ${String(r.row.gaps).padStart(4)} ${String(r.row.doubles).padStart(3)} ${f(r.row.cornerGap)}  ${f(r.outside)} ${f(r.into)} ${f(r.aloft)}` +
      (r.ms ? `  ${r.ms.design.toFixed(1).padStart(7)} ${r.ms.mesh.toFixed(1).padStart(6)} ${r.ms.total.toFixed(1).padStart(6)}` : '') +
      (over ? '  OVER' : ''),
  );
  for (const p of r.problems) console.log(`        ${p}`);
}
const n = to - from + 1;
if (times) console.log(`mean of the least of five: design ${(sum.design / n).toFixed(1)} ms, mesh ${(sum.mesh / n).toFixed(1)} ms, total ${(sum.total / n).toFixed(1)} ms`);
console.log(bad ? `${bad} of ${n} seeds over a budget` : `all ${n} seeds within budgets`);
process.exitCode = bad ? 1 : 0;
