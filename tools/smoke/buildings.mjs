// The buildings (dev/buildings.html, src/buildings): every use at every height builds with no NaN; the same lots give
// the same buildings twice; a terrace row's shared walls are covered once (no gap, no two faces in one plane) and its
// corners meet within 2 cm; 150 buildings stay inside the draw call, triangle and build time budget (on medium, and
// half the triangles on low); windows light up on the night side and are dark by day; rays at walls and roofs hit the
// colliders within 5 cm of the drawn shell. Screenshots in tmp/smoke/buildings/: the kit by day and night and its
// terrace row, a street at a skater's eye height by day and by night, the skater's ride, a town from 60 m up, and the
// planet from orbit by day and by night.
//
// TEMPORARY: the planet's lots are the provisional rows round its villages until the world lays out `world.lots`.
//
// The planet runs ask for their planet (`?terraform=1|0`, whatever the shared switch says): the classic planet 1234
// on medium and 7 on low, and poured planets 1234, 22 (mostly sea) and 52 (the big one) on medium. On a poured planet
// the city's own poured ground is under every lot; what must hold is that no footprint reaches a carriageway or a
// pavement (it stays inside its own block, behind the back of the pavement) and none stands under any other poured
// ground (the Loop's wild ribbon, a bowl, a lane). Poured screenshots: poured-<seed>-{street-day,street-night,town,orbit-day,orbit-night}.png.
//
// Run it alone: `node tools/smoke.mjs --only=buildings`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, checks, countPixels, log, open, pixelStats, shoot, waitFor } from './lib.mjs';

const BUDGET = {
  /** Draw calls in the main pass and the sun's shadow pass, for all of a planet's buildings. */
  mainCalls: 4,
  shadowCalls: 4,
  /** Triangles of 150 buildings on medium and on low. */
  triangles: 120000,
  trianglesLow: 60000,
  /** Milliseconds to build 150 (warm: the page prewarmed as the game would). The best of up to three. */
  buildMs: 60,
  /** How far off the drawn shell a ray may hit the colliders (metres). */
  rayOff: 0.05,
  cornerGap: 0.02,
};
const CLASSIC = [
  [1234, 'medium'],
  [7, 'low'],
];
const POURED = [1234, 22, 52];
const DIR = join(OUT, 'buildings');
const st = (page) => page.evaluate(() => window.__buildings.state());
/** A lit window or a glowing sign on screen: bright and warm. */
const warm = (r, g, b) => r > 150 && g > 90 && r > b + 50;

async function kit(browser, base, c) {
  const { context, page, problems } = await open(browser, `${base}dev/buildings.html?kit&still`, 'buildings: the kit');
  try {
    if (!(await waitFor(page, () => window.__buildings?.ready, null, 60000))) return c.fail('the kit page never came up');
    const s = await st(page);
    const broken = s.kinds.filter((k) => k.nan || k.triangles < 50);
    if (broken.length) c.fail(`buildings that do not build or hold a NaN: ${broken.map((k) => k.name).join(', ')}`);
    else c.pass(`${s.kinds.length} kit entries build, no NaN: ${s.kinds.map((k) => `${k.name} ${k.triangles}`).join(', ')}`);
    const r = s.row;
    if (r.gaps || r.doubles || r.pairs !== 5 || r.cornerGap > BUDGET.cornerGap) c.fail(`the kit's terrace row: ${JSON.stringify(r)}`);
    else c.pass(`the kit's terrace row of six: ${r.pairs} shared walls, ${r.samples} points, no gap, no doubled face, corners within ${(r.cornerGap * 1000).toFixed(1)} mm`);
    await page.evaluate(() => window.__buildings.still(0.6));
    await page.waitForTimeout(600);
    const dayPng = await shoot(page, 'buildings/kit-day.png');
    const day = pixelStats(dayPng, [0, 0, 1, 1]);
    const dayWarm = countPixels(dayPng, warm);
    if (day.colours < 80) c.fail(`the kit looks blank (${day.colours} colours)`);
    else c.pass(`the kit by day: tmp/smoke/buildings/kit-day.png (${day.colours} colours, ${dayWarm} warm pixels)`);
    await page.evaluate(() => window.__buildings.night(true));
    await page.waitForTimeout(400);
    const lit = countPixels(await shoot(page, 'buildings/kit-night.png'), warm);
    if (lit < 300) c.fail(`by night the kit's windows barely light (${lit} warm pixels)`);
    else c.pass(`the kit by night: windows, shop glass and signs lit (${lit} warm pixels): kit-night.png`);
    await page.evaluate(() => window.__buildings.night(false));
    const names = await page.evaluate(() => window.__buildings.names());
    for (const name of ['a terrace row of six', 'shop 3', 'flats 6', 'landmark 12', 'home 2', 'works 1']) {
      const i = names.indexOf(name);
      if (i < 0) continue;
      await page.evaluate((n) => window.__buildings.focus(n), i);
      await page.waitForTimeout(300);
      await shoot(page, `buildings/kit-${name.replace(/ /g, '-')}.png`);
    }
    await page.evaluate((n) => window.__buildings.focus(n), names.indexOf('a terrace row of six'));
    await page.evaluate(() => window.__buildings.night(true));
    await page.waitForTimeout(300);
    await shoot(page, 'buildings/kit-row-night.png');
    c.pass('close-ups: kit-<name>.png, kit-row-night.png');
    if (s.errors.length) c.fail(`page errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

async function planet(browser, base, c, seed, quality, shots, poured = false) {
  const url = `${base}dev/buildings.html?seed=${seed}&quality=${quality}&terraform=${poured ? 1 : 0}`;
  const { context, page, problems } = await open(browser, url, `buildings: ${poured ? 'poured' : 'classic'} planet ${seed}, ${quality}`);
  try {
    if (!(await waitFor(page, () => window.__buildings?.ready, null, 120000))) return c.fail('the planet page never came up');
    await page.waitForTimeout(400);
    let s = await st(page);
    log(`  ${s.stats.lots} buildings (${s.provisional ? 'provisional lots' : 'world.lots'}) in rows of ${s.rows.join(', ')}: ${JSON.stringify(s.stats.byUse)}, ${s.stats.joins} shared walls, ${s.stats.triangles} triangles`);
    if (s.stats.lots < 20) c.fail(`only ${s.stats.lots} buildings on the planet`);
    if (s.drawCalls.main > BUDGET.mainCalls || s.drawCalls.shadow > BUDGET.shadowCalls)
      c.fail(`draw calls ${s.drawCalls.main} + ${s.drawCalls.shadow} (budget ${BUDGET.mainCalls} + ${BUDGET.shadowCalls})`);
    else c.pass(`draw calls: ${s.drawCalls.main} in the main pass, ${s.drawCalls.shadow} in the shadow pass`);

    const k = await page.evaluate(() => window.__buildings.check());
    if (k.problems.length) c.fail(`the mesh: ${k.problems.join('; ')}`);
    else c.pass('the mesh holds only numbers');
    if (!k.same || !k.sameDesigns) c.fail(`the same lots built twice differ (mesh ${k.same}, designs ${k.sameDesigns})`);
    else c.pass('the same lots give the same buildings twice (designs and mesh, to the byte)');
    const r = k.row;
    if (r.gaps || r.doubles || r.cornerGap > BUDGET.cornerGap) c.fail(`shared walls: ${r.gaps} gaps, ${r.doubles} doubled, corners ${r.cornerGap.toFixed(4)} m: ${r.problems.join('; ')}`);
    else c.pass(`${r.pairs} shared walls on the planet: ${r.samples} points, no gap, no doubled face, corners within ${(r.cornerGap * 1000).toFixed(1)} mm`);
    const ray = k.rays;
    if (ray.misses || ray.worst > BUDGET.rayOff) c.fail(`rays at the shell: ${ray.misses} missed of ${ray.cast}, worst ${ray.worst} m: ${ray.problems.join('; ')}`);
    else c.pass(`${ray.cast} rays at walls and roofs hit the colliders within ${(ray.worst * 1000).toFixed(1)} mm of the drawn shell`);

    // 150 buildings: triangles, and the build time (the best of up to three: other agents share this machine).
    const tries = [];
    let b = null;
    for (let t = 0; t < 3 && (!tries.length || Math.min(...tries) > BUDGET.buildMs); t++) {
      b = await page.evaluate((q) => window.__buildings.budget150(q), quality);
      tries.push(b.ms);
    }
    const best = Math.min(...tries);
    const triBudget = quality === 'low' ? BUDGET.trianglesLow : BUDGET.triangles;
    if (b.triangles > triBudget) c.fail(`150 buildings: ${b.triangles} triangles (budget ${triBudget})`);
    else c.pass(`150 buildings on ${quality}: ${b.triangles} triangles (budget ${triBudget}), ${b.drawCalls} draw call, ${b.joins} shared walls`);
    if (best > BUDGET.buildMs) c.fail(`150 buildings built in ${tries.join(', ')} ms (budget ${BUDGET.buildMs})`);
    else c.pass(`150 buildings built in ${best} ms warm (tries ${tries.join(', ')}; design ${b.parts.design.toFixed(1)}, mesh ${b.parts.mesh.toFixed(1)}); the planet's own ${s.stats.lots} in ${s.ms.first.total.toFixed(1)} ms, prewarm ${s.ms.prewarm.toFixed(1)} ms`);
    if (quality !== 'low') {
      const low = await page.evaluate(() => window.__buildings.budget150('low'));
      if (low.triangles > BUDGET.trianglesLow) c.fail(`150 buildings on low: ${low.triangles} triangles (budget ${BUDGET.trianglesLow})`);
      else c.pass(`150 buildings on low: ${low.triangles} triangles (budget ${BUDGET.trianglesLow})`);
    }

    // Windows by day and by night: the same street at a skater's eye height.
    const prefix = poured ? `buildings/poured-${seed}-` : shots ? 'buildings/' : `buildings/s${seed}-${quality}-`;
    const counts = {};
    // What the windows add: pixels brighter with the windows' light on than with it off (the same frame).
    for (const v of ['street-day', 'street-night', 'town', 'orbit-day', 'orbit-night']) {
      await page.evaluate((name) => window.__buildings.view(name), v);
      await page.waitForTimeout(v.startsWith('orbit') ? 900 : 600);
      counts[v] = await page.evaluate(() => window.__buildings.windowPixels());
      const png = await shoot(page, `${prefix}${v}.png`);
      log(`  ${v}: ${pixelStats(png, [0, 0, 1, 1]).colours} colours, ${counts[v]} pixels lit by windows`);
    }
    // One street can be all unlit shop glass and dark windows (a share of them is dark on purpose): the first four rows
    // too, each by day and by night, and the best of them counts.
    const rowsDay = [];
    const rowsNight = [];
    for (let i = 0; i < Math.min(4, s.rows.length); i++) {
      for (const [v, list] of [['street-day', rowsDay], ['street-night', rowsNight]]) {
        await page.evaluate(([name, row]) => {
          window.__buildings.view(name);
          window.__buildings.row(row);
        }, [v, i]);
        await page.waitForTimeout(250);
        list.push(await page.evaluate(() => window.__buildings.windowPixels()));
      }
    }
    log(`  rows 1 to ${rowsNight.length}: ${rowsNight.join(', ')} pixels lit by windows at night, ${rowsDay.join(', ')} by day`);
    const night = Math.max(counts['street-night'], ...rowsNight);
    const day = Math.max(counts['street-day'], ...rowsDay);
    if (night < 400) c.fail(`the streets at night: windows barely lit (${night} warm pixels at best)`);
    else if (day > night / 4) c.fail(`by day the windows look lit (${day} warm pixels against ${night} at night)`);
    else c.pass(`windows lit on the night side (${night} warm pixels at best; the street shot ${counts['street-night']}), dark by day (${day} at most)`);
    if (counts['orbit-night'] < 20) c.fail(`from orbit at night the towns do not show (${counts['orbit-night']} warm pixels)`);
    else c.pass(`from orbit by night the towns show by their windows (${counts['orbit-night']} warm pixels, ${counts['orbit-day']} by day)`);
    if (s.poured !== poured) c.fail(`seed ${seed}: asked for a ${poured ? 'poured' : 'classic'} planet, got the other`);
    if (poured) {
      if (s.offBlock) c.fail(`seed ${seed}: ${s.offBlock} lots reach a carriageway or a pavement (lots ${s.offBlockIds.join(', ')})`);
      if (s.onPoured) c.fail(`seed ${seed}: ${s.onPoured} lots stand under poured ground other than the city's (lots ${s.onPouredIds.join(', ')})`);
      if (!s.offBlock && !s.onPoured) c.pass(`seed ${seed}, poured: every lot inside its block behind the pavement, none under the Loop, a bowl or a lane (${s.stats.lots} lots)`);
    }
    if (shots && !poured) {
      await page.evaluate(() => window.__buildings.view('ride'));
      await page.evaluate(() => window.__buildings.along(4));
      await page.waitForTimeout(700);
      await shoot(page, 'buildings/ride.png');
      await page.evaluate(() => window.__buildings.night(true));
      await page.waitForTimeout(500);
      await shoot(page, 'buildings/ride-night.png');
      c.pass('the ride along a street at 1.2 m and 8 m/s: ride.png, ride-night.png');
    }
    s = await st(page);
    log(`  ${s.fps} fps; update ${s.updateMs} ms a frame`);
    if (s.errors.length) c.fail(`page errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

export default {
  name: 'buildings',
  async run({ browser, base }) {
    mkdirSync(DIR, { recursive: true });
    const c = checks('buildings');
    await kit(browser, base, c);
    for (const [seed, quality] of CLASSIC) await planet(browser, base, c, seed, quality, seed === CLASSIC[0][0]);
    for (const seed of POURED) await planet(browser, base, c, seed, 'medium', true, true);
  },
};
