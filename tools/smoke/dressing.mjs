// The set dressing (dev/dressing.html, src/dressing): every kind on the turntable builds and holds no NaN; on three
// seeds nothing stands in a spot's lane, near a rail (the real pieces' rails), on a spawn point or in the sea; the
// draw calls and triangles stay inside the budget; it builds in time; the same seed gives the same items twice; low
// quality draws about half. Screenshots in tmp/smoke/dressing/: the turntable by day and night, a village by day, a spot
// by night, the planet from orbit on its day and its night side, and the monument.
//
// Run it alone: `node tools/smoke.mjs --only=dressing`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, checks, countPixels, log, open, pixelStats, shoot, waitFor } from './lib.mjs';

const BUDGET = {
  /** Triangles of the whole dressing on medium quality. */
  triangles: 60000,
  /** Draw calls in the main pass (solid, cloth, light) and in the sun's shadow pass (solid, cloth). */
  mainCalls: 3,
  shadowCalls: 2,
  /** Milliseconds to lay out and build it (the best of up to three builds: four agents share this machine). */
  buildMs: 30,
};
const SEEDS = [1234, 7, 99];
const DIR = join(OUT, 'dressing');
const st = (page) => page.evaluate(() => window.__dressing.state());
/** A lamp's light on screen: bright and warm. */
const warm = (r, g, b) => r > 190 && g > 150 && r > b + 25;

async function kit(browser, base, c) {
  const { context, page, problems } = await open(browser, `${base}dev/dressing.html?kit`, 'dressing: the kit');
  try {
    if (!(await waitFor(page, () => window.__dressing?.ready, null, 60000))) return c.fail('the kit page never came up');
    const s = await st(page);
    const broken = s.kinds.filter((k) => k.nan || k.triangles.solid + k.triangles.cloth === 0);
    if (broken.length) c.fail(`kinds that do not build or hold a NaN: ${broken.map((k) => k.name).join(', ')}`);
    else c.pass(`${s.kinds.length} kinds and variants build, no NaN: ${s.kinds.map((k) => `${k.name} ${k.triangles.solid + k.triangles.cloth}`).join(', ')}`);
    await page.waitForTimeout(800);
    const day = pixelStats(await shoot(page, 'dressing/kit-day.png'), [0, 0, 1, 1]);
    if (day.colours < 60) c.fail(`the turntable looks blank (${day.colours} colours)`);
    else c.pass(`the turntable by day: tmp/smoke/dressing/kit-day.png (${day.colours} colours)`);
    await page.evaluate(() => window.__dressing.night(true));
    await page.waitForTimeout(500);
    const lit = countPixels(await shoot(page, 'dressing/kit-night.png'), warm);
    if (lit < 200) c.fail(`by night the lamps barely glow (${lit} warm pixels)`);
    else c.pass(`the turntable by night: lamps and neon glow (${lit} warm pixels): kit-night.png`);
    await page.evaluate(() => window.__dressing.night(false));
    const names = await page.evaluate(() => window.__dressing.names());
    for (const name of ['shop 0', 'monument', 'floodlight', 'bleachers', 'arrowSign 1', 'deckLean']) {
      const i = names.indexOf(name);
      if (i < 0) continue;
      await page.evaluate((n) => window.__dressing.focus(n), i);
      await page.waitForTimeout(400);
      await shoot(page, `dressing/kit-${name.replace(' ', '')}.png`);
    }
    c.pass('close-ups: kit-<kind>.png');
    if (s.errors.length) c.fail(`page errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

async function planet(browser, base, c, seed, quality, shots) {
  const { context, page, problems } = await open(browser, `${base}dev/dressing.html?seed=${seed}&quality=${quality}`, `dressing: seed ${seed}, ${quality}`);
  try {
    if (!(await waitFor(page, () => window.__dressing?.ready, null, 120000))) return c.fail(`seed ${seed}: the page never came up`);
    await page.waitForTimeout(600);
    let s = await st(page);
    log(`  seed ${seed}: R ${s.radius} m, ${s.items} items (${s.drawn} drawn), ${JSON.stringify(s.byKind)}`);

    const rules = await page.evaluate(() => window.__dressing.check());
    if (rules.count) c.fail(`seed ${seed}: ${rules.count} rule breaks: ${rules.problems.slice(0, 6).join('; ')}`);
    else c.pass(`seed ${seed}: ${rules.checked} points clear of lanes, of ${rules.rails} rail points (nearest ${rules.minRail} m) and spawn points (nearest ${rules.minSpawn} m), all on land, no NaN`);
    if (await page.evaluate(() => window.__dressing.sameTwice())) c.pass(`seed ${seed}: the same items twice`);
    else c.fail(`seed ${seed}: the layout differs between two runs`);
    if (!s.monument) c.fail(`seed ${seed}: no monument`);

    if (quality === 'low') {
      if (s.drawn * 2 <= s.items + 1) c.pass(`low: ${s.drawn} of ${s.items} items drawn`);
      else c.fail(`low draws ${s.drawn} of ${s.items} items (wanted half)`);
    } else {
      if (s.triangles.total <= BUDGET.triangles) c.pass(`seed ${seed}: ${s.triangles.total} triangles (solid ${s.triangles.solid}, cloth ${s.triangles.cloth}, light ${s.triangles.glow})`);
      else c.fail(`seed ${seed}: ${s.triangles.total} triangles (budget ${BUDGET.triangles})`);
    }
    if (s.drawCalls.main <= BUDGET.mainCalls && s.drawCalls.shadow <= BUDGET.shadowCalls && s.drawCalls.main > 0) {
      c.pass(`seed ${seed}: ${s.drawCalls.main} draw calls, ${s.drawCalls.shadow} in the shadow pass`);
    } else c.fail(`seed ${seed}: ${s.drawCalls.main} draw calls + ${s.drawCalls.shadow} in the shadow pass (budget ${BUDGET.mainCalls} + ${BUDGET.shadowCalls})`);
    if (s.colliders < s.solids) c.fail(`seed ${seed}: ${s.colliders} colliders for ${s.solids} solid items`);

    // The build time: the first build, then rebuilt while over the bound (the machine is shared).
    let best = s.ms.first.total;
    const tries = [best];
    for (let k = 0; k < 3 && best > BUDGET.buildMs; k++) {
      const ms = await page.evaluate(() => window.__dressing.rebuild());
      tries.push(ms.total);
      best = Math.min(best, ms.total);
    }
    const line = `seed ${seed}: built in ${best.toFixed(1)} ms (layout ${s.ms.first.layout.toFixed(1)}, bake ${s.ms.first.bake.toFixed(1)}; tries ${tries.map((t) => t.toFixed(1)).join(', ')})`;
    if (best <= BUDGET.buildMs) c.pass(line);
    else c.fail(`${line}: over ${BUDGET.buildMs} ms`);
    s = await st(page);
    log(`  update() ${s.updateMs} ms per frame`);

    if (shots) {
      for (const [view, file] of [['village', 'village-day'], ['spot', 'spot-night'], ['monument', 'monument'], ['orbit-day', 'orbit-day'], ['orbit-night', 'orbit-night']]) {
        await page.evaluate((v) => window.__dressing.view(v), view);
        await page.waitForTimeout(1200);
        const png = await shoot(page, `dressing/${file}.png`);
        const stats = pixelStats(png, [0, 0, 1, 1]);
        const lamps = countPixels(png, warm);
        log(`  ${file}.png: ${(await st(page)).place}, ${stats.colours} colours, ${lamps} warm pixels`);
        if (stats.colours < 40) c.fail(`${file}: the view looks blank`);
        if (file.endsWith('night') && lamps < 30) c.fail(`${file}: hardly any lamplight (${lamps} warm pixels)`);
      }
      c.pass('views: village-day, spot-night, monument, orbit-day, orbit-night (tmp/smoke/dressing/)');
    }
    s = await st(page);
    if (s.errors.length) c.fail(`seed ${seed}: page errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

export default {
  name: 'dressing',
  async run({ browser, base }) {
    mkdirSync(DIR, { recursive: true });
    const c = checks('dressing');
    await kit(browser, base, c);
    for (const seed of SEEDS) await planet(browser, base, c, seed, 'medium', seed === SEEDS[0]);
    await planet(browser, base, c, SEEDS[0], 'low', false);
  },
};
