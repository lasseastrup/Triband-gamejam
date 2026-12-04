#!/usr/bin/env node
/**
 * Draws the city plan of one or more seeds as PNGs in tmp/city/: the natural ground round the city, the outline and
 * its shore, roads by class with their names, blocks by use, lots by use and storeys, districts, gates, a scale bar
 * and the numbers. Also writes tmp/city/<seed>.json (the numbers) and prints a table row per seed.
 *
 *   node tools/city/plan.mjs 1234 22 52 7 99
 *   node tools/city/plan.mjs --scan 1-60     (site climate per seed, to find snowy and sandy planets; no images)
 *
 * This is the round-one plan (`city/index.ts`), not the game's. A seed is the game's world seed, planned on the site
 * the game plans its town on (`gameSite.mjs`); a page's `?seed=S` plays round 1 on world `mixSeed(S, 1)`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { gameSiteOf } from './gameSite.mjs';
import { Canvas } from './raster.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const load = (p) => tsImport(pathToFileURL(resolve(root, p)).href, import.meta.url);
const worldMod = await load('src/shared/world/GameWorld.ts');
const city = await load('src/shared/world/city/index.ts');
const gameSite = (seed) => gameSiteOf({ ...worldMod, siteOf: city.siteOf }, seed);
const { lotAxes, lotPoint } = await load('src/shared/world/lots.ts');
const { colorContext, terrainAlbedo } = await load('src/planet/colors.ts');

const args = process.argv.slice(2);
const outDir = resolve(root, 'tmp/city');
mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------------------------------------------------------
// Colours

const hex = (h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255];
const lin2srgb = (c) => Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
/** The world's district paint (src/dressing/palette.ts DISTRICT_PAINT), by colour slot. */
const PAINT = [0xff3d8b, 0x22c3ff, 0xffd21e, 0x9b6bff, 0xff7a1a, 0x21e6a8].map(hex);
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const C = {
  sea: hex(0x2f6f9f),
  ink: hex(0x1d2330),
  paper: hex(0xf4f1ea),
  asphalt: hex(0x4a4f5a),
  pavement: hex(0xc9c6bd),
  plaza: hex(0xe9dcc0),
  pocket: hex(0xf0e4c8),
  park: hex(0x6fbf5a),
  quay: hex(0xb9c4cc),
  median: hex(0x8fbf72),
  verge: hex(0xa7cf8a),
  built: hex(0xd8d2c4),
  shore: hex(0x1a5fd0),
  gate: hex(0xe0242f),
  outline: hex(0x2a2a2a),
  panel: hex(0x20242c),
  white: hex(0xffffff),
};
const LOT = { home: hex(0xe8a25b), shop: hex(0xd8574a), flats: hex(0x8c6bb1), works: hex(0x6e7f8f), landmark: hex(0xffd21e) };

// ---------------------------------------------------------------------------------------------------------------

function siteClimate(world, plan) {
  // Share of the city's ground that is snowy (colder than the snow line) and sandy (beach or desert).
  const p = world.spec.params;
  const ch = city.cityChart(plan.chart);
  const data = world.terrain.mesh.data;
  let snow = 0;
  let sand = 0;
  let n = 0;
  for (let b = 0; b < 32; b++) {
    const a = (b / 32) * Math.PI * 2;
    for (let t = 0.1; t <= 1; t += 0.15) {
      const r = plan.outline.radius[Math.floor((b / 32) * plan.outline.radius.length)] * t;
      const v = world.nearestVertex(ch.toDir(r * Math.cos(a), r * Math.sin(a)));
      const h = data[v * 4];
      const elev = h - p.seaLevel;
      if (elev < 0) continue;
      const temp = data[v * 4 + 1] + p.temperature - Math.max(elev, 0) * 0.45;
      const moist = Math.min(1, Math.max(0, data[v * 4 + 2] + p.humidity));
      if (temp < p.snowLine) snow++;
      if (elev < 0.03 || (temp > 0.6 && moist < 0.3)) sand++;
      n++;
    }
  }
  return { snow: n ? snow / n : 0, sand: n ? sand / n : 0 };
}

function timePlan(site, seed) {
  city.planCity(site, seed);
  const times = [];
  let plan = null;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    plan = city.planCity(site, seed);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return { plan, ms: times[2] };
}

function summarise(world, plan, ms) {
  const count = (list, key) => {
    const out = {};
    for (const x of list) out[key(x)] = (out[key(x)] ?? 0) + 1;
    return out;
  };
  const classes = count(plan.roads, (r) => r.cls);
  const storeys = count(plan.lots, (l) => l.storeys);
  return {
    seed: plan.seed,
    planet: world.spec.label,
    R: +world.radius.toFixed(1),
    outline: plan.stats.outlineMean,
    shore: plan.stats.shoreShare,
    level: +(plan.level - world.waterRadius).toFixed(2),
    cut: plan.stats.cut,
    fill: plan.stats.fill,
    roads: classes,
    roadMetres: plan.stats.roadMetres,
    junctions: plan.junctions.length,
    blocks: count(plan.blocks, (b) => (b.pocket ? 'pocket' : b.square ? 'square' : b.use)),
    open: plan.stats.openShare,
    cover: plan.stats.frontCover,
    gates: plan.gates.length,
    lots: plan.lots.length,
    lotUses: count(plan.lots, (l) => l.use),
    storeys,
    gates: plan.gates.length,
    ms: +ms.toFixed(1),
    fingerprint: plan.fingerprint,
  };
}

function draw(world, plan, sum, climate) {
  const MAP = 1400;
  const PANEL = 460;
  const cv = new Canvas(MAP + PANEL, MAP, 2);
  cv.clear(C.sea);
  const ch = city.cityChart(plan.chart);
  let reach = 0;
  for (const r of plan.outline.radius) reach = Math.max(reach, r);
  const half = reach + 22;
  const k = MAP / (2 * half);
  const X = (x) => (x + half) * k;
  const Z = (z) => (z + half) * k;
  const pt = (x, z) => [X(x), Z(z)];
  const ring = (flat) => {
    const out = [];
    for (let i = 0; i < flat.length; i += 2) out.push(pt(flat[i], flat[i + 1]));
    return out;
  };

  // The natural ground: the planet's own colours, a little faded.
  const p = world.spec.params;
  const cctx = colorContext(p);
  const col = [0, 0, 0];
  const data = world.terrain.mesh.data;
  const STEP = 4;
  for (let py = 0; py < MAP; py += STEP) {
    for (let px = 0; px < MAP; px += STEP) {
      const x = (px + STEP / 2) / k - half;
      const z = (py + STEP / 2) / k - half;
      const v = world.nearestVertex(ch.toDir(x, z));
      terrainAlbedo(cctx, data[v * 4], data[v * 4 + 1], data[v * 4 + 2], data[v * 4 + 3], 0, col);
      let c = [lin2srgb(col[0]), lin2srgb(col[1]), lin2srgb(col[2])];
      const wet = data[v * 4] <= p.seaLevel;
      c = wet ? mix(c, C.sea, 0.55) : mix(c, C.paper, 0.35);
      cv.poly(
        [
          [px, py],
          [px + STEP, py],
          [px + STEP, py + STEP],
          [px, py + STEP],
        ],
        c,
      );
    }
  }

  // The outline: city ground, with its shore drawn heavy.
  const n = plan.outline.radius.length;
  const opts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = plan.outline.radius[i];
    opts.push(pt(r * Math.cos(a), r * Math.sin(a)));
  }
  cv.poly(opts, C.pavement);
  for (let i = 0; i < n; i++) {
    const a = opts[i];
    const b = opts[(i + 1) % n];
    const shore = plan.outline.shore[i] && plan.outline.shore[(i + 1) % n];
    cv.line(a[0], a[1], b[0], b[1], shore ? 5 : 1.5, shore ? C.shore : C.outline);
  }

  // Roads: the whole width in pavement grey, the carriageway in asphalt.
  for (const r of plan.roads) {
    const prof = plan.classes[r.cls];
    const pts = ring(r.line);
    const sc = ch.scaleAt(r.line[0], r.line[1]);
    cv.polyline(pts, ((prof.carriageway + 2 * prof.pavement) / sc) * k, C.pavement);
  }
  for (const r of plan.roads) {
    const prof = plan.classes[r.cls];
    const pts = ring(r.line);
    const sc = ch.scaleAt(r.line[0], r.line[1]);
    cv.polyline(pts, (prof.carriageway / sc) * k, C.asphalt);
  }

  // Blocks by use, built ones tinted with their district's paint.
  for (const b of plan.blocks) {
    const d = plan.districts[b.district];
    let c;
    if (b.use === 'built') c = mix(C.built, PAINT[d.colour], 0.22);
    else if (b.use === 'plaza') c = b.pocket ? C.pocket : C.plaza;
    else c = C[b.use];
    cv.poly(ring(b.outline), c);
    cv.outline(ring(b.outline), 1, mix(c, C.ink, 0.45));
    if (b.square || (b.use === 'plaza' && b.cell === 0)) {
      // Squares get a paving pattern: a dotted grid.
      const pts = ring(b.outline);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of pts) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      for (let y = y0 + 6; y < y1; y += 12) for (let x = x0 + 6; x < x1; x += 12) if (inside(pts, x, y)) cv.circle(x, y, 1.3, mix(c, C.ink, 0.3));
    }
    if (b.use === 'park') {
      const pts = ring(b.outline);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of pts) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      for (let y = y0 + 10; y < y1; y += 22) for (let x = x0 + 10 + ((y / 22) % 2) * 11; x < x1; x += 22) if (inside(pts, x, y)) cv.circle(x, y, 4, hex(0x3f8f3a));
    }
  }

  // Lots: by use, darker the taller, outlined.
  plan.lots.forEach((lot) => {
    const ax = lotAxes(lot);
    const corners = [
      [-lot.width / 2, -lot.depth / 2],
      [lot.width / 2, -lot.depth / 2],
      [lot.width / 2, lot.depth / 2],
      [-lot.width / 2, lot.depth / 2],
    ].map(([x, z]) => {
      const q = lotPoint(ax, x, 0, z);
      const c = ch.toChart(q);
      return pt(c[0], c[1]);
    });
    const base = LOT[lot.use];
    const t = Math.min(0.55, (lot.storeys - 1) * 0.1);
    cv.poly(corners, mix(base, C.ink, t));
    cv.outline(corners, 1, C.ink, 0.8);
    // The front: a light line on the street side.
    cv.line(corners[2][0], corners[2][1], corners[3][0], corners[3][1], 2, C.white, 0.85);
    const m = ch.toChart(lot.dir);
    const s = Math.max(1, Math.min(2, Math.floor(k / 4)));
    cv.text(String(lot.storeys), X(m[0]), Z(m[1]), s, C.white, { align: 'center' });
  });

  // Junctions.
  for (const j of plan.junctions) cv.circle(X(j.x), Z(j.z), 2.2, C.ink, 0.6);

  // Gates: an arrow out.
  for (const g of plan.gates) {
    const len = 34;
    const gx = X(g.x);
    const gy = Z(g.z);
    const ex = gx + Math.cos(g.bearing) * len;
    const ey = gy + Math.sin(g.bearing) * len;
    cv.line(gx, gy, ex, ey, 6, C.gate);
    const a = g.bearing;
    cv.poly(
      [
        [ex + Math.cos(a) * 14, ey + Math.sin(a) * 14],
        [ex + Math.cos(a + 2.4) * 12, ey + Math.sin(a + 2.4) * 12],
        [ex + Math.cos(a - 2.4) * 12, ey + Math.sin(a - 2.4) * 12],
      ],
      C.gate,
    );
    cv.text('GATE', ex + Math.cos(a) * 30, ey + Math.sin(a) * 30, 2, C.white, { align: 'center', halo: C.gate });
  }

  // Road names, along the road, upright. The Ring once; every other road once, at its longest run.
  let ringDone = false;
  for (const r of plan.roads) {
    if (r.role === 'ring') {
      if (ringDone) continue;
      ringDone = true;
    }
    const pts = ring(r.line);
    let best = 0;
    let bestL = -1;
    for (let i = 0; i + 1 < pts.length; i++) {
      const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      if (l > bestL) {
        bestL = l;
        best = i;
      }
    }
    const [a, b] = [pts[best], pts[best + 1]];
    let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (ang > Math.PI / 2) ang -= Math.PI;
    if (ang < -Math.PI / 2) ang += Math.PI;
    const size = r.cls === 'boulevard' || r.cls === 'avenue' ? 2 : 1.5;
    // The whole name, or its short form (AVE, RD, ST); if neither fits the longest straight, no label at all.
    const full = r.name.toUpperCase();
    const short = full.replace(/ AVENUE$/, ' AVE').replace(/ ROAD$/, ' RD').replace(/ STREET$/, ' ST').replace(/ LANE$/, ' LN');
    const label = [full, short].find((l) => cv.textWidth(l, size) <= bestL * 0.95);
    if (!label) continue;
    cv.text(label, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, size, C.white, { angle: ang, halo: C.ink, align: 'center' });
  }

  // District names on each district's biggest block: a district's average point can land on another's block.
  for (const d of plan.districts) {
    let best = null;
    for (const b of plan.blocks) {
      if (b.district !== d.id || b.use === 'median' || b.use === 'verge' || b.use === 'quay') continue;
      if (!best || b.area > best.area) best = b;
    }
    if (!best) continue;
    let sx = 0, sz = 0;
    const n = best.outline.length / 2;
    for (let i = 0; i < best.outline.length; i += 2) {
      sx += best.outline[i];
      sz += best.outline[i + 1];
    }
    cv.text(d.name.toUpperCase(), X(sx / n), Z(sz / n) - 22, 2.5, PAINT[d.colour], { align: 'center', halo: C.ink });
  }

  // Scale bar: 10 m and 20 m, true at the city's middle.
  {
    const sc = ch.scaleAt(0, 0);
    const m10 = (10 / sc) * k;
    const x0 = 30;
    const y0 = MAP - 40;
    cv.poly([[x0 - 8, y0 - 26], [x0 + 2 * m10 + 50, y0 - 26], [x0 + 2 * m10 + 50, y0 + 16], [x0 - 8, y0 + 16]], C.paper, 0.85);
    cv.poly([[x0, y0], [x0 + m10, y0], [x0 + m10, y0 + 8], [x0, y0 + 8]], C.ink);
    cv.poly([[x0 + m10, y0], [x0 + 2 * m10, y0], [x0 + 2 * m10, y0 + 8], [x0 + m10, y0 + 8]], C.white);
    cv.outline([[x0, y0], [x0 + 2 * m10, y0], [x0 + 2 * m10, y0 + 8], [x0, y0 + 8]], 1.5, C.ink);
    cv.text('0', x0, y0 - 12, 2, C.ink, { align: 'center' });
    cv.text('10', x0 + m10, y0 - 12, 2, C.ink, { align: 'center' });
    cv.text('20 M', x0 + 2 * m10 + 10, y0 - 12, 2, C.ink, { align: 'center' });
    cv.text('N', MAP - 40, 40, 3, C.ink, { align: 'center', halo: C.paper });
    cv.line(MAP - 40, 60, MAP - 40, 90, 3, C.ink);
  }

  // The panel.
  cv.poly([[MAP, 0], [MAP + PANEL, 0], [MAP + PANEL, MAP], [MAP, MAP]], C.panel);
  let y = 34;
  const L = MAP + 22;
  const line = (s, size = 2, c = C.paper) => {
    cv.text(s, L, y, size, c);
    y += size * 9 + 4;
  };
  line(`SEED ${plan.seed}`, 4, C.white);
  line(`${world.spec.label}`.replace('·', '-'), 2);
  line(`PLANET R ${sum.R} M, CITY ${Math.round(sum.outline)} M ROUND`, 2);
  line(`SHORE ${Math.round(sum.shore * 100)}% OF THE EDGE`, 2);
  line(`LEVEL ${sum.level} M ABOVE THE SEA`, 2);
  line(`CUT ${sum.cut} M3, FILL ${sum.fill} M3`, 2);
  line(`SNOW ${Math.round(climate.snow * 100)}%, SAND ${Math.round(climate.sand * 100)}%`, 2);
  y += 8;
  line('ROADS', 3, C.white);
  for (const cls of ['boulevard', 'avenue', 'street', 'lane']) line(`${cls} ${sum.roads[cls] ?? 0}  ${sum.roadMetres[cls]} M`, 2);
  line(`JUNCTIONS ${sum.junctions}`, 2);
  y += 8;
  line('BLOCKS', 3, C.white);
  const swatch = (c, s) => {
    cv.poly([[L, y - 7], [L + 16, y - 7], [L + 16, y + 7], [L, y + 7]], c);
    cv.text(s, L + 26, y, 2, C.paper);
    y += 22;
  };
  const bl = sum.blocks;
  swatch(mix(C.built, PAINT[0], 0.22), `BUILT ${bl.built ?? 0}`);
  swatch(C.plaza, `PLAZA ${bl.plaza ?? 0} + SQUARE ${bl.square ?? 0}`);
  swatch(C.pocket, `POCKET PLAZA ${bl.pocket ?? 0}`);
  swatch(C.park, `PARK ${bl.park ?? 0}`);
  swatch(C.quay, `QUAY ${bl.quay ?? 0}`);
  swatch(C.median, `MEDIAN ${bl.median ?? 0}`);
  swatch(C.verge, `VERGE ${bl.verge ?? 0}`);
  line(`OPEN ${Math.round(sum.open * 100)}% OF BLOCK AREA`, 2);
  y += 8;
  line(`LOTS ${sum.lots}`, 3, C.white);
  for (const u of ['home', 'shop', 'flats', 'works', 'landmark']) swatch(LOT[u], `${u} ${sum.lotUses[u] ?? 0}`);
  line(`STOREYS ${Object.entries(sum.storeys).map(([s, c]) => `${s}:${c}`).join(' ')}`, 2);
  y += 8;
  line('DISTRICTS', 3, C.white);
  for (const d of plan.districts) swatch(PAINT[d.colour], `${d.name} (${d.kind})`);
  y += 8;
  line(`GATES ${sum.gates}`, 2);
  line(`PLAN ${sum.ms} MS`, 2);
  line(`FINGERPRINT ${sum.fingerprint}`, 2);
  return cv.png();
}

function inside(pts, x, y) {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

// ---------------------------------------------------------------------------------------------------------------

if (args[0] === '--scan') {
  const [a, b] = (args[1] ?? '1-30').split('-').map(Number);
  let nulls = 0;
  for (let s = a; s <= b; s++) {
    const { bare: world, site, planSeed } = gameSite(s);
    const { plan, ms } = timePlan(site, planSeed);
    if (!plan) {
      nulls++;
      console.log(`${s}\tnull\t${world.spec.label}`);
      continue;
    }
    const c = siteClimate(world, plan);
    const sum = summarise(world, plan, ms);
    console.log(`${s}\tR ${sum.R}\t${world.spec.label}\tsnow ${c.snow.toFixed(2)}\tsand ${c.sand.toFixed(2)}\tlots ${sum.lots}\topen ${sum.open}\tcover ${sum.cover}\tgates ${sum.gates}\tshore ${sum.shore}\t${sum.ms} ms`);
  }
  console.log(`null plans: ${nulls} of ${b - a + 1}`);
} else {
  const rows = [];
  for (const seed of args.map(Number)) {
    const { bare: world, site, planSeed } = gameSite(seed);
    const { plan, ms } = timePlan(site, planSeed);
    if (!plan) {
      console.log(`${seed}: no city`);
      continue;
    }
    const sum = summarise(world, plan, ms);
    const climate = siteClimate(world, plan);
    sum.climate = { snow: +climate.snow.toFixed(2), sand: +climate.sand.toFixed(2) };
    const file = resolve(outDir, `plan-${seed}.png`);
    writeFileSync(file, draw(world, plan, sum, climate));
    writeFileSync(resolve(outDir, `plan-${seed}.json`), JSON.stringify(sum, null, 2));
    rows.push(sum);
    console.log(`${seed}: ${file}`);
  }
  if (rows.length) {
    console.log('\nseed | R | outline | shore | roads b/a/s/l | junctions | road m | blocks | open | cover | gates | lots | uses | storeys | ms');
    for (const s of rows) {
      const r = s.roads;
      const m = Object.values(s.roadMetres).reduce((a, b) => a + b, 0);
      console.log(
        [s.seed, s.R, s.outline, s.shore, `${r.boulevard ?? 0}/${r.avenue ?? 0}/${r.street ?? 0}/${r.lane ?? 0}`, s.junctions, m, JSON.stringify(s.blocks), s.open, s.cover, s.gates, s.lots, JSON.stringify(s.lotUses), JSON.stringify(s.storeys), s.ms].join(' | '),
      );
    }
  }
}
