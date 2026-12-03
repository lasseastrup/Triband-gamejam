#!/usr/bin/env node
/**
 * Draws the planet city (round three) of one or more seeds as PNGs in tmp/city/: the hemisphere over the city's
 * centre and the one over the wild quarter (orthographic, as from space), and two cells each in its own chart. Prints
 * a table row per seed.
 *
 *   node tools/city/planet.mjs 1234 22 52 7 99
 *   node tools/city/planet.mjs --scan 1-40     (gates and causeways per seed; no images)
 *   node tools/city/planet.mjs --time 1234     (least of five runs, with the split by stage)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { Canvas } from './raster.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const load = (p) => tsImport(pathToFileURL(resolve(root, p)).href, import.meta.url);
const { buildGameWorld } = await load('src/shared/world/GameWorld.ts');
const { siteOf } = await load('src/shared/world/city/index.ts');
const city = await load('src/shared/world/city/sphere/index.ts');
const { lotAxes, lotPoint } = await load('src/shared/world/lots.ts');

const args = process.argv.slice(2);
const outDir = resolve(root, 'tmp/city');
mkdirSync(outDir, { recursive: true });

const hex = (h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255];
const PAINT = [0xff3d8b, 0x22c3ff, 0xffd21e, 0x9b6bff, 0xff7a1a, 0x21e6a8].map(hex);
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const C = {
  space: hex(0x10131a),
  sea: hex(0x2f6f9f),
  land: hex(0x7d9a5c),
  ink: hex(0x1d2330),
  asphalt: hex(0x4a4f5a),
  plaza: hex(0xe9dcc0),
  pocket: hex(0xf0e4c8),
  park: hex(0x6fbf5a),
  quay: hex(0xb9c4cc),
  median: hex(0x8fbf72),
  verge: hex(0xa7cf8a),
  built: hex(0xd8d2c4),
  gate: hex(0xe0242f),
  causeway: hex(0xff9a1a),
  white: hex(0xffffff),
  panel: hex(0x20242c),
};
const LOT = { home: hex(0xe8a25b), shop: hex(0xd8574a), flats: hex(0x8c6bb1), works: hex(0x6e7f8f), landmark: hex(0xffd21e) };
const USE = { built: C.built, plaza: C.plaza, park: C.park, quay: C.quay, median: C.median, verge: C.verge };

const norm = (d) => {
  const l = Math.hypot(d[0], d[1], d[2]) || 1;
  return [d[0] / l, d[1] / l, d[2] / l];
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function timePlan(site, seed, runs = 1) {
  let best = null;
  let plan = null;
  for (let i = 0; i < runs; i++) {
    const timing = {};
    plan = city.planCity(site, seed, timing);
    if (!best || timing.total < best.total) best = timing;
  }
  return { plan, timing: best };
}

/** A view: a projection from unit directions to pixels, and whether a direction is on the near side. */
function orthoView(f, level, size) {
  const half = size / 2;
  const scale = (half - 20) / level;
  return {
    size,
    mpp: 1 / scale,
    px(d) {
      const n = norm(d);
      return [half + dot(n, f.east) * level * scale, half + dot(n, f.south) * level * scale];
    },
    seen: (d) => dot(norm(d), f.centre) > 0.03,
    dirAt(x, y) {
      const u = (x - half) / (level * scale);
      const v = (y - half) / (level * scale);
      const q = u * u + v * v;
      if (q >= 1) return null;
      const w = Math.sqrt(1 - q);
      return [f.east[0] * u + f.south[0] * v + f.centre[0] * w, f.east[1] * u + f.south[1] * v + f.centre[1] * w, f.east[2] * u + f.south[2] * v + f.centre[2] * w];
    },
  };
}

function chartView(chart, size, extent) {
  const half = size / 2;
  const scale = (half - 20) / extent;
  return {
    size,
    mpp: 1 / scale,
    px(d) {
      const c = chart.toChart(norm(d));
      return [half + c[0] * scale, half + c[1] * scale];
    },
    seen: (d) => {
      const c = chart.toChart(norm(d));
      return Math.abs(c[0]) < extent * 1.6 && Math.abs(c[1]) < extent * 1.6 && dot(norm(d), chart.centre) > 0;
    },
    dirAt(x, y) {
      return chart.toDir((x - half) / scale, (y - half) / scale);
    },
  };
}

function draw(world, plan, view, title, focus) {
  const cv = new Canvas(view.size, view.size, 2);
  cv.clear(C.space);
  // Ground: land and sea, every few pixels.
  const step = 3;
  for (let y = 0; y < view.size; y += step) {
    for (let x = 0; x < view.size; x += step) {
      const d = view.dirAt(x + step / 2, y + step / 2);
      if (!d) continue;
      cv.poly([[x, y], [x + step, y], [x + step, y + step], [x, y + step]], world.isLand(norm(d)) ? C.land : C.sea);
    }
  }
  const charts = plan.cells.map((c) => city.cellChart(plan, c.id));
  const blockPts = (b) => {
    const ch = charts[b.cell];
    const out = [];
    for (let i = 0; i < b.outline.length; i += 2) out.push(ch.toDir(b.outline[i], b.outline[i + 1]));
    return out;
  };
  // Outline: the reach per bearing.
  const ring = [];
  const n = plan.outline.reach.length;
  for (let i = 0; i <= 256; i++) {
    const t = (2 * Math.PI * i) / 256;
    const k = Math.floor((i / 256) * n) % n;
    const a = plan.outline.reach[k] / plan.level;
    const e = plan.frame;
    ring.push({ d: [0, 1, 2].map((j) => e.centre[j] * Math.cos(a) + (e.east[j] * Math.cos(t) + e.south[j] * Math.sin(t)) * Math.sin(a)), shore: plan.outline.shore[k] });
  }
  // Road beds first, blocks over them.
  for (const r of plan.roads) {
    const pts = [];
    for (let i = 0; i < r.line.length; i += 3) pts.push([r.line[i], r.line[i + 1], r.line[i + 2]]);
    for (let i = 0; i + 1 < pts.length; i++) {
      if (!view.seen(pts[i]) || !view.seen(pts[i + 1])) continue;
      const a = view.px(pts[i]);
      const b = view.px(pts[i + 1]);
      cv.line(a[0], a[1], b[0], b[1], Math.max(1, (plan.classes[r.cls].carriageway + 2 * plan.classes[r.cls].pavement) / view.mpp), C.asphalt);
    }
  }
  for (const b of plan.blocks) {
    const pts = blockPts(b);
    if (!pts.every(view.seen)) continue;
    const px = pts.map(view.px);
    let col = USE[b.use] ?? C.built;
    if (b.use === 'plaza' && b.pocket) col = C.pocket;
    if (b.use === 'built') col = mix(col, PAINT[plan.districts[b.district].colour], 0.25);
    cv.poly(px, col);
    if (b.square) cv.outline(px, 2, C.ink, 0.7);
    if (focus !== undefined && b.cell === focus) cv.outline(px, 1.5, C.gate, 0.9);
  }
  // Lots.
  for (const lot of plan.lots) {
    const ax = lotAxes(lot);
    const corners = [
      [-lot.width / 2, -lot.depth / 2],
      [lot.width / 2, -lot.depth / 2],
      [lot.width / 2, lot.depth / 2],
      [-lot.width / 2, lot.depth / 2],
    ].map(([x, z]) => lotPoint(ax, x, 0, z));
    if (!corners.every(view.seen)) continue;
    const px = corners.map(view.px);
    cv.poly(px, mix(LOT[lot.use], C.ink, Math.min(0.55, (lot.storeys - 1) * 0.1)));
    if (view.mpp < 0.4) cv.outline(px, 1, C.ink, 0.6);
  }
  // The outline, shore in blue.
  for (let i = 0; i + 1 < ring.length; i++) {
    if (!view.seen(ring[i].d) || !view.seen(ring[i + 1].d)) continue;
    const a = view.px(ring[i].d);
    const b = view.px(ring[i + 1].d);
    cv.line(a[0], a[1], b[0], b[1], 3, ring[i].shore ? hex(0x1a5fd0) : C.ink, 0.9);
  }
  // Junctions and gates.
  if (view.mpp < 0.4) for (const j of plan.junctions) if (view.seen(j.dir)) cv.circle(...view.px(j.dir), 2, C.ink, 0.6);
  for (const g of plan.gates) {
    if (!view.seen(g.dir)) continue;
    const a = view.px(g.dir);
    const far = norm([g.dir[0] + g.heading[0] * (20 / plan.level), g.dir[1] + g.heading[1] * (20 / plan.level), g.dir[2] + g.heading[2] * (20 / plan.level)]);
    const b = view.px(far);
    const col = g.causeway ? C.causeway : C.gate;
    cv.line(a[0], a[1], b[0], b[1], 6, col);
    cv.circle(b[0], b[1], 7, col);
  }
  // Main street marked.
  for (const id of plan.mainStreet) {
    const r = plan.roads[id];
    const pts = [];
    for (let i = 0; i < r.line.length; i += 3) pts.push([r.line[i], r.line[i + 1], r.line[i + 2]]);
    for (let i = 0; i + 1 < pts.length; i++) {
      if (!view.seen(pts[i]) || !view.seen(pts[i + 1])) continue;
      const a = view.px(pts[i]);
      const b = view.px(pts[i + 1]);
      cv.line(a[0], a[1], b[0], b[1], 2, C.gate, 0.8);
    }
  }
  cv.text(title, 16, 16, 3, C.white, { halo: C.panel });
  // Scale bar: 50 m.
  const bar = 50 / view.mpp;
  cv.line(16, view.size - 24, 16 + bar, view.size - 24, 4, C.white);
  cv.text('50 M', 20 + bar, view.size - 32, 2, C.white, { halo: C.panel });
  return cv.png();
}

function row(world, plan, timing) {
  const s = plan.stats;
  const m = s.roadMetres;
  const opens = plan.cells.filter((c) => c.id > 0 && plan.blocks.filter((b) => b.cell === c.id && b.use !== 'median' && b.use !== 'verge' && b.use !== 'quay').every((b) => b.use === 'park' || (b.use === 'plaza' && !b.square && !b.pocket))).length;
  return {
    seed: plan.seed,
    R: plan.level,
    share: plan.share,
    bands: s.bands,
    cells: s.cells,
    road: `${m.boulevard}/${m.avenue}/${m.street}/${m.lane}`,
    blocks: plan.blocks.length,
    lots: plan.lots.length,
    openCells: opens,
    open: s.openShare,
    cover: s.frontCover,
    shore: s.shoreShare,
    wild: s.wildLand,
    gates: `${plan.gates.length} ${plan.gates.map((g) => (g.causeway ? 'C' : 'd')).join('')}`,
    chartErr: s.chartError,
    roadShare: s.roadShare,
    cutFill: `${Math.round(s.cut)}/${Math.round(s.fill)}`,
    ms: Math.round(timing.total),
    label: world.spec?.label ?? '',
  };
}

if (args[0] === '--scan') {
  const [a, b] = (args[1] ?? '1-40').split('-').map(Number);
  let joined = 0;
  let causeway = 0;
  let worst = 0;
  for (let s = a; s <= b; s++) {
    const world = buildGameWorld(s, { terraform: false });
    const { plan, timing } = timePlan(siteOf(world), s);
    const main = plan.gates.slice(0, 2);
    const ok = main.length === 2 && main.every((g) => !g.causeway);
    if (ok) joined++;
    if (main.some((g) => g.causeway)) causeway++;
    worst = Math.max(worst, timing.total);
    const r = row(world, plan, timing);
    console.log(`${s}\tR ${r.R}\tbands ${r.bands}\tcells ${r.cells}\tlots ${r.lots}\topen ${r.open}\tcover ${r.cover}\troads ${r.roadShare}\tshore ${r.shore}\twild ${r.wild}\tgates ${r.gates}\t${r.ms} ms`);
  }
  console.log(`main gates joined by dry land: ${joined} of ${b - a + 1}; needing a causeway: ${causeway}; slowest ${Math.round(worst)} ms`);
} else if (args[0] === '--time') {
  for (const seed of args.slice(1).map(Number)) {
    const world = buildGameWorld(seed, { terraform: false });
    const { plan, timing } = timePlan(siteOf(world), seed, 5);
    console.log(`${seed} R ${plan.level} cells ${plan.cells.length}: ${Object.entries(timing).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ')} ms`);
  }
} else {
  const rows = [];
  for (const seed of args.map(Number)) {
    const world = buildGameWorld(seed, { terraform: false });
    const { plan, timing } = timePlan(siteOf(world), seed);
    const f = plan.frame;
    const anti = { centre: f.centre.map((v) => -v), east: f.east.map((v) => -v), south: f.south };
    writeFileSync(resolve(outDir, `planet-${seed}-centre.png`), draw(world, plan, orthoView(f, plan.level, 1100), `${seed} OVER THE CENTRE`));
    writeFileSync(resolve(outDir, `planet-${seed}-wild.png`), draw(world, plan, orthoView(anti, plan.level, 1100), `${seed} OVER THE WILD QUARTER`));
    // Three built cells, each in its own chart at 10 pixels a metre: one of the inner band, one further out, and
    // one on the shore (or of the outermost band).
    const built = (c) => c.id > 0 && plan.blocks.some((b) => b.cell === c.id && b.use === 'built');
    const pickCell = (pred) => plan.cells.find((c) => built(c) && pred(c));
    const inner = pickCell((c) => c.band === 1) ?? plan.cells[1];
    const middle = pickCell((c) => c.band === 2 && c.id !== inner.id) ?? inner;
    const outer = pickCell((c) => c.kind === 'harbour') ?? pickCell((c) => c.band === plan.stats.bands) ?? plan.cells[plan.cells.length - 1];
    for (const [name, cell] of [
      ['inner', inner],
      ['middle', middle],
      ['outer', outer],
    ]) {
      const ch = city.cellChart(plan, cell.id);
      let extent = 20;
      for (const id of cell.blocks) {
        const o = plan.blocks[id].outline;
        for (let i = 0; i < o.length; i++) extent = Math.max(extent, Math.abs(o[i]) + 8);
      }
      extent = Math.min(extent, 70);
      const size = Math.round(2 * (extent * 10 + 20));
      writeFileSync(resolve(outDir, `planet-${seed}-${name}.png`), draw(world, plan, chartView(ch, size, extent), `${seed} CELL ${cell.id} BAND ${cell.band} ${cell.kind.toUpperCase()}`, cell.id));
    }
    const r = row(world, plan, timing);
    rows.push(r);
    writeFileSync(resolve(outDir, `planet-${seed}.json`), JSON.stringify({ ...r, timing, fingerprint: plan.fingerprint }, null, 2));
    console.log(`${seed}: tmp/city/planet-${seed}-*.png`);
  }
  console.log('\nseed | R | share | bands | cells | road m b/a/s/l | blocks | lots | open cells | open | cover | shore | wild land | gates | road share | chart err | cut/fill m3 | ms');
  for (const r of rows) console.log([r.seed, r.R, r.share, r.bands, r.cells, r.road, r.blocks, r.lots, r.openCells, r.open, r.cover, r.shore, r.wild, r.gates, r.roadShare, r.chartErr, r.cutFill, r.ms].join(' | '));
}
