#!/usr/bin/env node
/**
 * Draws the planet city (round three) of one or more seeds as PNGs in tmp/city/: the hemisphere over the city's
 * centre and the one over the wild quarter (orthographic, as from space), and two cells each in its own chart. Prints
 * a table row per seed.
 *
 *   node tools/city/planet.mjs 1234 22 52 7 99
 *   node tools/city/planet.mjs --scan 1-40     (gates and causeways per seed; no images)
 *   node tools/city/planet.mjs --time 1234     (least of five runs, with the split by stage)
 *
 * A seed is the game's world seed, and the plan is the game's own town on that world (`gameSite.mjs`); a page's
 * `?seed=S` plays round 1 on world `mixSeed(S, 1)`. The first plan of a run is checked against the game's.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { checkGameTown, gameSiteOf } from './gameSite.mjs';
import { Canvas } from './raster.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const load = (p) => tsImport(pathToFileURL(resolve(root, p)).href, import.meta.url);
const worldMod = await load('src/shared/world/GameWorld.ts');
const { siteOf } = await load('src/shared/world/city/index.ts');
const gameSite = (seed) => gameSiteOf({ ...worldMod, siteOf }, seed);
const city = await load('src/shared/world/city/sphere/index.ts');
const { lotAxes, lotPoint } = await load('src/shared/world/lots.ts');

const argv = process.argv.slice(2);
// --organic <0..1>: the plan's organic strength (default: the planner's own).
const oi = argv.indexOf('--organic');
const organic = oi >= 0 ? Number(argv[oi + 1]) : undefined;
let args = oi >= 0 ? [...argv.slice(0, oi), ...argv.slice(oi + 2)] : argv;
// --levels 0,0.66: the strengths a sheet shows (default today, mild, medium, wild).
const li = args.indexOf('--levels');
const sheetLevels = li >= 0 ? args[li + 1].split(',').map(Number) : null;
if (li >= 0) args = [...args.slice(0, li), ...args.slice(li + 2)];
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
    plan = city.planCity(site, seed, timing, organic ?? city.ORGANIC.strength);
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

function draw(world, plan, view, title, focus, keep = false, across = -1) {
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
    // Drawn whole if any of it is in view (a block over the horizon or the frame's edge is not left out).
    if (!pts.some(view.seen)) continue;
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
  // The avenue across town (cyan), and the Loop's own line (yellow, thin).
  const strokes = [];
  if (across >= 0) strokes.push([plan.roads[across].line, 3, PAINT[1]]);
  strokes.push([plan.mainLine, 1.5, PAINT[2]]);
  for (const [line, w, col] of strokes) {
    for (let i = 0; i + 5 < line.length; i += 3) {
      const p = [line[i], line[i + 1], line[i + 2]];
      const q = [line[i + 3], line[i + 4], line[i + 5]];
      if (!view.seen(p) || !view.seen(q)) continue;
      const a = view.px(p);
      const b = view.px(q);
      cv.line(a[0], a[1], b[0], b[1], w, col, 0.95);
    }
  }
  cv.text(title, 16, 16, 3, C.white, { halo: C.panel });
  // Scale bar: 50 m.
  const bar = 50 / view.mpp;
  cv.line(16, view.size - 24, 16 + bar, view.size - 24, 4, C.white);
  cv.text('50 M', 20 + bar, view.size - 32, 2, C.white, { halo: C.panel });
  return keep ? cv : cv.png();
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

/** Cell tints by district kind for the skeleton drawing. */
const KIND = { downtown: hex(0xd9a0b0), midtown: hex(0xb7a6d6), oldtown: hex(0xe2c98f), residential: hex(0xe9d9b8), harbour: hex(0xa9cdd6), park: C.park };

/**
 * The skeleton only, as the planner builds it at strength `s`: cells tinted by kind (open cells hatched dark, the
 * park green), the middle plaza, roads at their real widths by class, medians on the Ring and the boulevards, the
 * Loop's line, the gates' ends.
 */
function drawSkel(world, site, seed, s, view, title) {
  const { pickSite } = skelMods;
  const pick = pickSite(site);
  const sk = skelMods.planSkeleton(pick, seed, s);
  const cv = new Canvas(view.size, view.size, 2);
  cv.clear(C.space);
  const step = 3;
  for (let y = 0; y < view.size; y += step) {
    for (let x = 0; x < view.size; x += step) {
      const d = view.dirAt(x + step / 2, y + step / 2);
      if (!d) continue;
      cv.poly([[x, y], [x + step, y], [x + step, y + step], [x, y + step]], world.isLand(norm(d)) ? C.land : C.sea);
    }
  }
  const open = new Set(city.pickOpen(sk, sk.touch, seed));
  const park = [...open][0];
  // The ground beyond the Edge Road out to the outline: a quay or a verge.
  const rim = [];
  for (let i = 0; i <= 256; i++) {
    const t = (2 * Math.PI * i) / 256;
    rim.push(view.px(sk.place(pick.reach, t)));
  }
  cv.poly(rim, C.verge);
  sk.cells.forEach((c, i) => {
    const pts = c.sides.flatMap((sd) => sd.pts.map((p) => p.dir));
    if (!pts.some(view.seen)) return;
    const px = pts.map(view.px);
    const kind = i === park ? 'park' : city.kindOf(sk, i, c.band);
    let col = i === 0 ? C.plaza : KIND[kind];
    if (open.has(i) && i !== park) col = C.plaza;
    cv.poly(px, col);
    if (open.has(i)) cv.outline(px, 4, C.ink, 0.8);
  });
  const width = (cls) => {
    const p = city.ROAD_CLASSES?.[cls] ?? { boulevard: { carriageway: 10, pavement: 2.5 }, avenue: { carriageway: 6.5, pavement: 2.5 }, street: { carriageway: 5, pavement: 2 }, lane: { carriageway: 3.5, pavement: 1.5 } }[cls];
    return p.carriageway + 2 * p.pavement;
  };
  const drawLine = (dirs, w, col, alpha = 1) => {
    for (let i = 0; i + 1 < dirs.length; i++) {
      if (!view.seen(dirs[i]) || !view.seen(dirs[i + 1])) continue;
      const a = view.px(dirs[i]);
      const b = view.px(dirs[i + 1]);
      cv.line(a[0], a[1], b[0], b[1], w, col, alpha);
    }
  };
  const shade = { boulevard: hex(0x3a3e47), avenue: hex(0x474c57), street: hex(0x5a606c) };
  for (const cls of ['street', 'avenue', 'boulevard']) {
    for (const r of sk.roads) if (r.cls === cls) drawLine(r.pts.map((p) => p.dir), Math.max(1, width(cls) / view.mpp), shade[cls]);
  }
  for (const r of sk.roads) if (r.cls === 'boulevard') drawLine(r.pts.map((p) => p.dir), Math.max(1, 3 / view.mpp), C.median);
  const ml = skelMods.mainLineOf(sk);
  const loop = [];
  for (let i = 0; i < ml.length; i += 3) loop.push([ml[i], ml[i + 1], ml[i + 2]]);
  drawLine(loop, 2, C.gate, 0.9);
  for (const id of sk.primaries) {
    const r = sk.roads[id];
    const d = r.pts[r.pts.length - 1].dir;
    if (view.seen(d)) cv.circle(...view.px(d), 7, sk.main.includes(id) ? C.gate : C.causeway);
  }
  cv.text(title, 16, 16, 3, C.white, { halo: C.panel });
  const bar = 50 / view.mpp;
  cv.line(16, view.size - 24, 16 + bar, view.size - 24, 4, C.white);
  cv.text('50 M', 20 + bar, view.size - 32, 2, C.white, { halo: C.panel });
  return { cv, sk };
}
const skelMods = {
  ...(await load('src/shared/world/city/sphere/skeleton.ts')),
  ...(await load('src/shared/world/city/sphere/site.ts')),
};

if (args[0] === '--compare') {
  // Today's whole plan (4d0cdf8, from tmp/today) beside the mesh's whole plan, over the centre.
  const today = await load('tmp/today/src/shared/world/city/sphere/index.ts');
  const panel = 1000;
  for (const seed of args.slice(1).map(Number)) {
    const { bare: world, site, planSeed } = gameSite(seed);
    const old = today.planCity(site, planSeed);
    const plan = city.planCity(site, planSeed, undefined, organic ?? city.ORGANIC.strength);
    const sheet = new Canvas(panel * 2, panel, 2);
    const view = orthoView(old.frame, old.level, panel);
    sheet.blit(draw(world, old, view, `${seed} TODAY  LOTS ${old.lots.length}  COVER ${old.stats.frontCover}`, undefined, true), 0, 0);
    const sk = skelMods.planSkeleton(skelMods.pickSite(site), planSeed, organic ?? city.ORGANIC.strength);
    sheet.blit(draw(world, plan, view, `${seed} MESH ${organic ?? city.ORGANIC.strength}  LOTS ${plan.lots.length}  COVER ${plan.stats.frontCover}`, undefined, true, sk.across), panel, 0);
    const name = `compare-${seed}.png`;
    writeFileSync(resolve(outDir, name), sheet.png());
    console.log(`tmp/city/${name}`);
  }
} else if (args[0] === '--skel') {
  // Today's plan beside the mesh's skeleton at each strength (default 0.4, 0.7, 1), over the centre.
  const today = await load('tmp/today/src/shared/world/city/sphere/index.ts');
  const shown = sheetLevels ?? [0.4, 0.7, 1];
  const panel = 1000;
  for (const seed of args.slice(1).map(Number)) {
    const { bare: world, site, planSeed } = gameSite(seed);
    const sheet = new Canvas(panel * 2, panel * Math.ceil((shown.length + 1) / 2), 2);
    const old = today.planCity(site, planSeed);
    const view = orthoView(old.frame, old.level, panel);
    sheet.blit(draw(world, old, view, `${seed} TODAY  CELLS ${old.cells.length}`, undefined, true), 0, 0);
    shown.forEach((s, i) => {
      const { cv } = drawSkel(world, site, planSeed, s, view, '');
      const sk = skelMods.planSkeleton(skelMods.pickSite(site), planSeed, s);
      cv.text(`${seed} MESH ${s}  CELLS ${sk.cells.length}  BANDS ${sk.bands}${sk.bad ? `  (${sk.bad} OFF MARGIN)` : ''}`, 16, 16, 3, C.white, { halo: C.panel });
      const k = i + 1;
      sheet.blit(cv, (k % 2) * panel, Math.floor(k / 2) * panel);
    });
    const name = `skel-${seed}-${shown.join('-')}.png`;
    writeFileSync(resolve(outDir, name), sheet.png());
    console.log(`tmp/city/${name}`);
  }
} else if (args[0] === '--sheet') {
  // The same seed at four organic strengths, over the centre, on one sheet.
  const levels = [
    ['TODAY', 0],
    ['MILD', 0.33],
    ['MEDIUM', 0.66],
    ['WILD', 1],
  ];
  const names = { 0: 'TODAY', 0.33: 'MILD', 0.66: 'MEDIUM', 1: 'WILD' };
  const shown = sheetLevels ? sheetLevels.map((v) => [names[v] ?? 'ORGANIC', v]) : levels;
  const panel = 1000;
  const cols = 2;
  const rowsN = Math.ceil(shown.length / cols);
  for (const seed of args.slice(1).map(Number)) {
    const { bare: world, site, planSeed } = gameSite(seed);
    const sheet = new Canvas(panel * cols, panel * rowsN, 2);
    shown.forEach(([name, s], i) => {
      const plan = city.planCity(site, planSeed, undefined, s);
      const f = plan.frame;
      const cv = draw(world, plan, orthoView(f, plan.level, panel), `${seed} ${name} (${s})  LOTS ${plan.lots.length}`, undefined, true);
      sheet.blit(cv, (i % 2) * panel, Math.floor(i / 2) * panel);
    });
    const tag = sheetLevels ? `-${sheetLevels.join('-')}` : '';
    writeFileSync(resolve(outDir, `sheet-${seed}${tag}.png`), sheet.png());
    console.log(`tmp/city/sheet-${seed}${tag}.png`);
  }
} else if (args[0] === '--scan') {
  const [a, b] = (args[1] ?? '1-40').split('-').map(Number);
  let joined = 0;
  let causeway = 0;
  let worst = 0;
  for (let s = a; s <= b; s++) {
    const game = gameSite(s);
    const { plan, timing } = timePlan(game.site, game.planSeed);
    if (organic === undefined) checkGameTown(game, plan);
    const main = plan.gates.slice(0, 2);
    const ok = main.length === 2 && main.every((g) => !g.causeway);
    if (ok) joined++;
    if (main.some((g) => g.causeway)) causeway++;
    worst = Math.max(worst, timing.total);
    const r = row(game.bare, plan, timing);
    console.log(`${s}\tR ${r.R}\tbands ${r.bands}\tcells ${r.cells}\tlots ${r.lots}\topen ${r.open}\tcover ${r.cover}\troads ${r.roadShare}\tshore ${r.shore}\twild ${r.wild}\tgates ${r.gates}\t${r.ms} ms`);
  }
  console.log(`main gates joined by dry land: ${joined} of ${b - a + 1}; needing a causeway: ${causeway}; slowest ${Math.round(worst)} ms`);
} else if (args[0] === '--streets') {
  // How the big streets ride: today's plan (4d0cdf8, tmp/today), the mesh as handed over (tmp/before, if there) and the
  // mesh now. Per seed and kind of street: least centre-line radius (m) / largest change of heading within 10 m /
  // largest change of heading across one junction (degrees). Boulevards and avenues: the worst of them.
  // Today's plan only when its sources are here (tmp/today); --compare and --skel need it, this does not.
  const plans = [];
  try {
    plans.push(['today', await load('tmp/today/src/shared/world/city/sphere/index.ts'), null]);
  } catch {
    // No copy of today's plan.
  }
  try {
    plans.push(['before', await load('tmp/before/src/shared/world/city/sphere/index.ts'), await load('tmp/before/src/shared/world/city/sphere/skeleton.ts')]);
  } catch {
    // No copy of the mesh as handed over.
  }
  plans.push(['now', city, skelMods]);
  const { measureStreets, measureLine, dirsOf, junctionsAlong } = await load('tools/city/measure.ts');
  const [a, b] = (args[1] ?? '1-40').split('-').map(Number);
  const worst = (ms) => (ms.length ? { radius: Math.min(...ms.map((m) => m.radius)), turn10: Math.max(...ms.map((m) => m.turn10)), corner: Math.max(...ms.map((m) => m.corner)) } : null);
  const fmt = (m) => (m ? `${m.radius > 999 ? 'inf' : m.radius}/${m.turn10}/${m.corner}` : '-');
  const kinds = ['main', 'boulevards', 'ring', 'avenues', 'across'];
  const jfmt = (j) => (j ? `${j.angle}°/${j.apart}m` : '-');
  const agg = {};
  console.log(`street: least radius m / most turn in 10 m / most turn at one junction (deg); ${plans.map((p) => p[0]).join(' -> ')}`);
  console.log(`seed R | ${kinds.join(' | ')} | boulevard junctions: least angle / least apart`);
  for (let s = a; s <= b; s++) {
    const { site, planSeed } = gameSite(s);
    const cols = kinds.map(() => []);
    const jcols = [];
    let R = 0;
    for (const [name, mod, sm] of plans) {
      const plan = mod.planCity(site, planSeed);
      R = plan.level;
      const m = measureStreets(plan);
      let across = null;
      let junc = null;
      if (sm) {
        const sk = sm.planSkeleton(skelMods.pickSite(site), planSeed);
        junc = junctionsAlong(sk, sk.main.filter((x) => x >= 0));
        const gj = ((agg[name] ??= {}).junctions ??= { angle: 180, apart: Infinity });
        gj.angle = Math.min(gj.angle, junc.angle);
        gj.apart = Math.min(gj.apart, junc.apart);
        if (sk.across >= 0) {
          const r = plan.roads[sk.across];
          across = measureLine(dirsOf(r.line), plan.level, r.junctions.map((j) => plan.junctions[j].dir), false);
        }
      }
      jcols.push(jfmt(junc));
      const got = { main: m.main, boulevards: worst(m.boulevards), ring: m.ring, avenues: worst(m.avenues), across };
      kinds.forEach((k, i) => {
        cols[i].push(fmt(got[k]));
        if (!got[k]) return;
        const g = ((agg[name] ??= {})[k] ??= { radius: Infinity, turn10: 0, corner: 0, under: 0, n: 0 });
        g.radius = Math.min(g.radius, got[k].radius);
        g.turn10 = Math.max(g.turn10, got[k].turn10);
        g.corner = Math.max(g.corner, got[k].corner);
        g.n++;
        if (got[k].radius < 14) g.under++;
      });
    }
    console.log(`${s} ${R} | ${cols.map((c) => c.join(' > ')).join(' | ')} | ${jcols.join(' > ')}`);
  }
  for (const [name, ks] of Object.entries(agg)) {
    for (const [k, g] of Object.entries(ks)) {
      if (k === 'junctions') {
        console.log(`${name} boulevard junctions: least angle ${g.angle}°, least apart ${g.apart} m`);
        continue;
      }
      console.log(`${name} ${k}: least radius ${g.radius > 999 ? 'inf' : g.radius}, most turn in 10 m ${g.turn10}, most at a junction ${g.corner}; under 14 m on ${g.under} of ${g.n} seeds`);
    }
  }
} else if (args[0] === '--time') {
  for (const seed of args.slice(1).map(Number)) {
    const game = gameSite(seed);
    const { plan, timing } = timePlan(game.site, game.planSeed, 5);
    if (organic === undefined) checkGameTown(game, plan);
    console.log(`${seed} R ${plan.level} cells ${plan.cells.length}: ${Object.entries(timing).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ')} ms`);
  }
} else {
  const rows = [];
  for (const seed of args.map(Number)) {
    const game = gameSite(seed);
    const world = game.bare;
    const { plan, timing } = timePlan(game.site, game.planSeed);
    if (organic === undefined) checkGameTown(game, plan);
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
