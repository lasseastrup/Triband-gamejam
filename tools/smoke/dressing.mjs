// The set dressing (dev/dressing.html, src/dressing): every kind on the turntable builds and holds no NaN; on three
// seeds nothing stands in a spot's lane, near a rail (the real pieces' rails), on a spawn point or in the sea; the
// draw calls and triangles stay inside the budget; it builds in time; the same seed gives the same items twice; low
// quality draws about half. The first build in a page (the kit prewarmed while loading, as the game would) is inside
// the bound too. The lamps' point lights: lit under a mast at night, dark by day, always the same number; what they
// cost a frame. Screenshots in tmp/smoke/dressing/: the turntable by day and night, a village by day, a spot by night,
// toon stand-ins under a mast at night, the planet from orbit on its day and its night side, and the monument.
//
// The planet runs ask for their planet (`?terraform=1|0`, whatever the shared switch says): one classic planet, and
// poured planets for seeds 1234, 22 (mostly sea) and 52 (the big one). On those, nothing stands on the concrete, by a
// landform's rail or in a spawn point's run, and the plazas and bowls have their furniture; screenshots
// poured-<seed>-{orbit-day,orbit-night,plaza,bowl,loop-night}.png.
//
// Run it alone: `node tools/smoke.mjs --only=dressing`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, checks, countPixels, log, open, pixelStats, shoot, waitFor } from './lib.mjs';

const BUDGET = {
  /**
   * Triangles of the whole dressing on medium quality. A city planet carries its street lamps and its squares', park's,
   * market's, quay's and medians' furniture (65k on the largest, seed 53); with its buildings (112k) that is well inside the
   * 400k a planet may draw at medium.
   */
  triangles: 90000,
  /** Draw calls in the main pass (solid, cloth, light) and in the sun's shadow pass (solid, cloth). */
  mainCalls: 3,
  shadowCalls: 2,
  /**
   * Milliseconds the round's start may hold a frame making the dressing, the layout and bake already done while
   * loading (Dressing.prewarm with the round's quality): the best of up to three builds (agents share this machine).
   */
  buildMs: 30,
  /**
   * Milliseconds for that prewarm (layout and bake, in one piece behind the loading screen): a guard against a gross
   * slip only, the least of three; the number is printed and RoundView's own build times watch it in the game.
   */
  loadingMs: 150,
};
/** The classic planet's seed, and the poured planets'. */
const CLASSIC = 1234;
const POURED = [1234, 22, 52];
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

/** The first build in a fresh page, the kit prewarmed: opened again (up to twice) while over the bound. */
async function coldBuild(browser, base, seed, first, poured) {
  const tries = [first];
  for (let k = 0; k < 2 && Math.min(...tries) > BUDGET.buildMs; k++) {
    const { context, page } = await open(browser, `${base}dev/dressing.html?seed=${seed}&quality=medium&terraform=${poured ? 1 : 0}`, `dressing: seed ${seed}, a fresh page`);
    try {
      if (await waitFor(page, () => window.__dressing?.ready, null, 120000)) tries.push((await st(page)).ms.first.total);
    } finally {
      await context.close();
    }
  }
  return tries;
}

async function planet(browser, base, c, seed, quality, shots, cold = false, poured = false) {
  const url = `${base}dev/dressing.html?seed=${seed}&quality=${quality}&terraform=${poured ? 1 : 0}${cold ? '&cold' : ''}`;
  const { context, page, problems } = await open(browser, url, `dressing: ${poured ? 'poured' : 'classic'} planet ${seed}, ${quality}${cold ? ', cold' : ''}`);
  try {
    if (!(await waitFor(page, () => window.__dressing?.ready, null, 120000))) return c.fail(`seed ${seed}: the page never came up`);
    await page.waitForTimeout(600);
    let s = await st(page);
    log(`  seed ${seed}: R ${s.radius} m, ${s.items} items (${s.drawn} drawn), ${JSON.stringify(s.byKind)}`);
    if (s.poured !== poured) c.fail(`seed ${seed}: asked for a ${poured ? 'poured' : 'classic'} planet, got the other`);
    if (poured) {
      log(`  landforms ${JSON.stringify(s.landforms)}; by them: ${JSON.stringify(s.byLandform)}`);
      const n = (k) => s.byLandform[k] ?? 0;
      const seats = (k) => n(`${k} bench`) + n(`${k} planter`) + n(`${k} bleachers`) + n(`${k} vending`) + n(`${k} shop`);
      const missing = ['plaza', 'bowl'].filter((k) => (s.landforms[k] ?? 0) > 0 && seats(k) < s.landforms[k]);
      if (missing.length) c.fail(`seed ${seed}: too little furniture by the ${missing.join(' and ')}s: ${JSON.stringify(s.byLandform)}`);
      else c.pass(`seed ${seed}: furniture by ${s.landforms.plaza ?? 0} plazas (${seats('plaza')} pieces) and ${s.landforms.bowl ?? 0} bowls (${seats('bowl')}), ${n('loop floodlight')} masts along the Loop`);
    }

    const rules = await page.evaluate(() => window.__dressing.check());
    if (rules.count) c.fail(`seed ${seed}: ${rules.count} rule breaks: ${rules.problems.slice(0, 6).join('; ')}`);
    else c.pass(`seed ${seed}: ${rules.checked} points clear of lanes, of ${rules.rails} rail points (nearest ${rules.minRail} m) and spawn points (nearest ${rules.minSpawn} m), all on land, no NaN`);
    if (await page.evaluate(() => window.__dressing.sameTwice())) c.pass(`seed ${seed}: the same items twice`);
    else c.fail(`seed ${seed}: the layout differs between two runs`);
    // A city planet (every poured one) has its central landmark instead of a monument, and no villages.
    if (poured && s.monument) c.fail(`seed ${seed}: a monument on a city planet`);
    else if (!poured && !s.monument) c.fail(`seed ${seed}: no monument`);

    if (quality === 'low') {
      // Half, or everything that is not detail when that is more (solids are always drawn: physics is the same).
      if (s.drawn * 2 <= s.items + 1 || s.drawn <= s.kept) c.pass(`low: ${s.drawn} of ${s.items} items drawn (${s.kept} not detail)`);
      else c.fail(`low draws ${s.drawn} of ${s.items} items (wanted half)`);
    } else {
      if (s.triangles.total <= BUDGET.triangles) c.pass(`seed ${seed}: ${s.triangles.total} triangles (solid ${s.triangles.solid}, cloth ${s.triangles.cloth}, light ${s.triangles.glow})`);
      else c.fail(`seed ${seed}: ${s.triangles.total} triangles (budget ${BUDGET.triangles})`);
    }
    if (s.drawCalls.main <= BUDGET.mainCalls && s.drawCalls.shadow <= BUDGET.shadowCalls && s.drawCalls.main > 0) {
      c.pass(`seed ${seed}: ${s.drawCalls.main} draw calls, ${s.drawCalls.shadow} in the shadow pass`);
    } else c.fail(`seed ${seed}: ${s.drawCalls.main} draw calls + ${s.drawCalls.shadow} in the shadow pass (budget ${BUDGET.mainCalls} + ${BUDGET.shadowCalls})`);
    if (s.colliders < s.solids) c.fail(`seed ${seed}: ${s.colliders} colliders for ${s.solids} solid items`);

    const wantLights = quality === 'low' ? 1 : 3;
    if (s.lights.length !== wantLights) c.fail(`seed ${seed}: ${s.lights.length} point lights (wanted ${wantLights})`);
    if (cold) {
      // Without the prewarm: what the first build costs when the game does not call it (no bound, for the report).
      log(`  seed ${seed}, cold (no prewarm): first build ${s.ms.first.total.toFixed(1)} ms (layout ${s.ms.first.layout.toFixed(1)}, bake ${s.ms.first.bake.toFixed(1)})`);
    } else {
      const tries = await coldBuild(browser, base, seed, s.ms.first.total, poured);
      const line = `seed ${seed}: the first build in a page, prewarmed (kit and layout, ${s.ms.prewarm.toFixed(1)} ms while loading): ${Math.min(...tries).toFixed(1)} ms (tries ${tries.map((t) => t.toFixed(1)).join(', ')})`;
      if (Math.min(...tries) <= BUDGET.buildMs) c.pass(line);
      else c.fail(`${line}: over ${BUDGET.buildMs} ms`);
    }

    // The build time warm, laid out afresh (the first build took a prewarmed layout): rebuilt while over the bound
    // (the machine is shared).
    let best = Infinity;
    const tries = [];
    const loads = [];
    for (let k = 0; k < 3 && best > BUDGET.buildMs; k++) {
      const ms = await page.evaluate(() => window.__dressing.rebuild());
      tries.push(ms.total);
      best = Math.min(best, ms.total);
      loads.push(ms.loading);
      if (!ms.prebaked) c.fail(`seed ${seed}: the Dressing baked again although the prewarm baked for its quality`);
    }
    while (loads.length < 3) loads.push((await page.evaluate(() => window.__dressing.rebuild())).loading);
    const line = `seed ${seed}: built warm in ${best.toFixed(1)} ms (tries ${tries.map((t) => t.toFixed(1)).join(', ')}), laid out and baked while loading`;
    if (best <= BUDGET.buildMs) c.pass(line);
    else c.fail(`${line}: over ${BUDGET.buildMs} ms`);
    const load = Math.min(...loads);
    const lline = `seed ${seed}: layout and bake behind the loading screen ${load.toFixed(1)} ms (least of ${loads.map((t) => t.toFixed(1)).join(', ')})`;
    if (load <= BUDGET.loadingMs) c.pass(lline);
    else c.fail(`${lline}: over the ${BUDGET.loadingMs} ms guard`);
    s = await st(page);
    log(`  update() ${s.updateMs} ms per frame`);

    if (shots && poured) {
      for (const view of ['orbit-day', 'orbit-night', 'plaza', 'bowl', 'loop-night']) {
        await page.evaluate((v) => window.__dressing.view(v), view);
        await page.waitForTimeout(1400);
        const place = (await st(page)).place;
        const png = await shoot(page, `dressing/poured-${seed}-${view}.png`);
        const stats = pixelStats(png, [0, 0, 1, 1]);
        log(`  poured-${seed}-${view}.png: ${place}, ${stats.colours} colours, ${countPixels(png, warm)} warm pixels`);
        if (stats.colours < 40) c.fail(`poured ${seed} ${view}: the view looks blank`);
      }
      c.pass(`seed ${seed} views: tmp/smoke/dressing/poured-${seed}-{orbit-day,orbit-night,plaza,bowl,loop-night}.png`);
    } else if (shots) {
      for (const [view, file] of [['village', 'village-day'], ['spot', 'spot-night'], ['lamp', 'lamp-night'], ['monument', 'monument'], ['orbit-day', 'orbit-day'], ['orbit-night', 'orbit-night']]) {
        await page.evaluate((v) => window.__dressing.view(v), view);
        await page.waitForTimeout(1600);
        const lights = (await st(page)).lights.filter((l) => l.intensity > 0).length;
        if (file === 'village-day' || file === 'monument' || file.startsWith('orbit')) {
          if (lights) c.fail(`${file}: ${lights} point lights on (by day, or seen from orbit, none should be)`);
        } else if (!lights) c.fail(`${file}: no point light on under the lamps at night`);
        else log(`  ${file}: ${lights} point lights on`);
        if (file === 'lamp-night') {
          // What the lights do: the stand-ins and the pieces in the pool, against the same view with them dark.
          await page.evaluate(() => window.__dressing.lightsOff(true));
          await page.waitForTimeout(300);
          const dark = pixelStats(await shoot(page, 'dressing/lamp-night-off.png'), [0.3, 0.35, 0.7, 0.85]);
          await page.evaluate(() => window.__dressing.lightsOff(false));
          await page.waitForTimeout(300);
          const lit = pixelStats(await shoot(page, `dressing/${file}.png`), [0.3, 0.35, 0.7, 0.85]);
          const line = `lamp-night: the toon stand-ins and pieces under a mast ${lit.mean.toFixed(1)} bright with the point lights, ${dark.mean.toFixed(1)} without (lamp-night-off.png)`;
          // Under the full moon the dark view is far from black, so the lights must add a clear amount of light, not a
          // share of it.
          if (lit.mean > dark.mean + 6) c.pass(line);
          else c.fail(`${line}: hardly lit`);
          const cost = await page.evaluate(() => window.__dressing.lightCost());
          c.pass(`${cost.lights} point lights: a frame drawn in ${cost.on} ms with them, ${cost.off} ms without (${cost.delta >= 0 ? '+' : ''}${cost.delta} ms); update() ${cost.updateMs} ms`);
        }
        const png = await shoot(page, `dressing/${file}.png`);
        const stats = pixelStats(png, [0, 0, 1, 1]);
        const lamps = countPixels(png, warm);
        log(`  ${file}.png: ${(await st(page)).place}, ${stats.colours} colours, ${lamps} warm pixels`);
        if (stats.colours < 40) c.fail(`${file}: the view looks blank`);
        if (file.endsWith('night') && file !== 'lamp-night' && lamps < 30) c.fail(`${file}: hardly any lamplight (${lamps} warm pixels)`);
      }
      c.pass('views: village-day, spot-night, lamp-night, monument, orbit-day, orbit-night (tmp/smoke/dressing/)');
    }
    s = await st(page);
    if (s.errors.length) c.fail(`seed ${seed}: page errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/** The night side under a full moon: before (moon off) and after, the same cameras; brightness against noon. */
const MOON = {
  /**
   * The moonlit ground at midnight against the same ground at noon, as seen on screen (a quarter to a third, roughly).
   * Measured with every lamp dark on the top of the skate piece nearest the lamp place's pool (`probeTop` on the
   * page): concrete lit from above, the same on every planet wherever the layout puts the pieces. Until 2026-12-04 it
   * was measured at the pool's centre, which on world 1234 was such a top until the spots there were laid out anew;
   * it is now on the pad's dark slate, which the night's tone curve takes almost to black (3 % of noon). The pool's
   * centre and open ground beside it are reported but not judged: dark ground reads far less on screen for the same
   * light, and snow at noon is nearly white on screen, which makes its share look larger than it is (47 % beside
   * snow where grass gives 28 %).
   */
  groundRatio: [0.2, 0.45],
  /**
   * The lamps stay the brightest thing at night: the lamp's light on that piece's top at midnight against the same top
   * with every lamp dark (only the moon on it).
   */
  poolRatio: 1.4,
  /** The check is a real one: with the moon this many times as strong the lamps drown, and it must say so. */
  drown: 4,
};

async function moonNight(browser, base, c) {
  const { context, page, problems } = await open(browser, `${base}dev/dressing.html?seed=1234&quality=medium`, 'dressing: the full moon');
  try {
    if (!(await waitFor(page, () => window.__dressing?.ready, null, 120000))) return c.fail('the moon page never came up');
    const around = (png, p, w = 0.012) => pixelStats(png, [p.x - w, p.y - w * 1.6, p.x + w, p.y + w * 1.6]).mean;
    const moon = await page.evaluate(() => window.__dressing.moon());
    const shots = {};
    for (const view of ['noon', 'midnight', 'terminator', 'spot', 'village-night', 'orbit-night', 'orbit-terminator']) {
      await page.evaluate((v) => window.__dressing.view(v), view);
      for (const [label, strength] of [['before', 0], ['after', moon]]) {
        await page.evaluate((m) => window.__dressing.moon(m), strength);
        await page.waitForTimeout(view === 'midnight' || view === 'noon' ? 1500 : 900);
        const png = await shoot(page, `dressing/moon-${label}-${view}.png`);
        shots[`${label} ${view}`] = { png, probe: await page.evaluate(() => window.__dressing.probe()) };
      }
    }
    // Midnight with every lamp dark, under the moon and under a moon strong enough to drown them (lit and dark).
    await page.evaluate((v) => window.__dressing.view(v), 'midnight');
    for (const [label, strength, lit] of [['dark', moon, false], ['drowned', moon * MOON.drown, true], ['drowned-dark', moon * MOON.drown, false]]) {
      await page.evaluate((m) => window.__dressing.moon(m), strength);
      await page.evaluate((on) => window.__dressing.lamps(on), lit);
      await page.waitForTimeout(1500);
      shots[`${label} midnight`] = { png: await shoot(page, `dressing/moon-${label}-midnight.png`) };
    }
    // Where the moon is judged, found in this view (the noon and midnight shots share its camera).
    const top = await page.evaluate(() => window.__dressing.probeTop());
    await page.evaluate((m) => window.__dressing.moon(m), moon);
    await page.evaluate(() => window.__dressing.lamps(true));
    const ground = [0.05, 0.5, 0.95, 0.97];
    const mean = (k) => pixelStats(shots[k].png, ground).mean;
    const { probe } = shots['after midnight'];
    const besideNoon = around(shots['after noon'].png, probe.beside);
    const besideNight = around(shots['after midnight'].png, probe.beside);
    const besideBefore = around(shots['before midnight'].png, probe.beside);
    if (!top || top.x == null) return c.fail(`full moon: no skate piece's top within 5 m of the lamp's pool to measure on (probeTop; heights met over the pad: ${top?.seen?.join(", ") ?? "no lamp place"})`);
    const at = (k, p) => around(shots[k].png, p);
    const topNoon = at('after noon', top);
    const topDark = at('dark midnight', top);
    const topLit = at('after midnight', top);
    const drowned = at('drowned midnight', top) / Math.max(1, at('drowned-dark midnight', top));
    const ratio = topDark / topNoon;
    const centreNoon = at('after noon', probe.pool);
    const centreDark = at('dark midnight', probe.pool);
    const pct = (a, b) => ((a / b) * 100).toFixed(0);
    log(`  ground on screen (lower half): noon ${mean('after noon').toFixed(1)}, midnight ${mean('before midnight').toFixed(1)} before -> ${mean('after midnight').toFixed(1)} with the moon, terminator ${mean('before terminator').toFixed(1)} -> ${mean('after terminator').toFixed(1)}`);
    log(`  orbit, night side (whole frame): ${pixelStats(shots['before orbit-night'].png, [0, 0, 1, 1]).mean.toFixed(1)} -> ${pixelStats(shots['after orbit-night'].png, [0, 0, 1, 1]).mean.toFixed(1)}`);
    const line = `full moon (strength ${moon}): the top of a piece by the lamp (${top.height} m high, ${top.fromPool} m from the pool's centre) at midnight with every lamp dark ${topDark.toFixed(1)} against ${topNoon.toFixed(1)} at noon (${pct(topDark, topNoon)} %); the pool's centre ${centreDark.toFixed(1)} against ${centreNoon.toFixed(1)} (${pct(centreDark, centreNoon)} %, not judged); open ground beside it ${besideNight.toFixed(1)} against ${besideNoon.toFixed(1)} at noon (${pct(besideNight, besideNoon)} %, ${besideBefore.toFixed(1)} before the moon); the lamp on that top ${topLit.toFixed(1)} lit, ${topDark.toFixed(1)} with every lamp dark (${(topLit / Math.max(1, topDark)).toFixed(2)}x); under a moon ${MOON.drown}x as strong ${drowned.toFixed(2)}x`;
    if (ratio < MOON.groundRatio[0] || ratio > MOON.groundRatio[1]) c.fail(`${line}: wanted ${MOON.groundRatio.map((r) => r * 100).join(' to ')} % of noon`);
    else if (topLit < Math.max(1, topDark) * MOON.poolRatio) c.fail(`${line}: the lamps should stay the brightest: the top lit at least ${MOON.poolRatio}x itself dark`);
    else if (drowned >= MOON.poolRatio) c.fail(`${line}: under a moon ${MOON.drown}x as strong the lamps should drown (the check would not see it)`);
    else c.pass(line);
    c.pass('before and after: tmp/smoke/dressing/moon-{before,after}-{noon,midnight,terminator,spot,village-night,orbit-night,orbit-terminator}.png, moon-{dark,drowned,drowned-dark}-midnight.png');
    const s = await st(page);
    if (s.errors.length) c.fail(`the moon: page errors: ${s.errors.join(' | ')}`);
  } finally {
    c.report(problems);
    await context.close();
  }
}

/**
 * The game's own planet page (dev/planet.html, only looked at): its orbit view across the terminator, before and after
 * the moon. Its skate camera keeps the sun over the skater (an always-day neighbourhood), so midnight is only seen there
 * from orbit; the dressing page's ground camera stands in for riding at midnight.
 */
async function planetPageMoon(browser, base, c) {
  const { context, page, problems } = await open(browser, `${base}dev/planet.html?seed=1234&quality=medium`, 'dressing: the moon on dev/planet.html');
  try {
    if (!(await waitFor(page, () => !!window.__game, null, 120000))) return c.fail('dev/planet.html never came up');
    await page.waitForTimeout(2500);
    const moon = await page.evaluate(() => window.__game.debug.app.planet.uniforms.uMoonlightStrength.value);
    await page.evaluate(() => window.__game.orbit('terminator', 3));
    const means = [];
    for (const [label, strength] of [['before', 0], ['after', moon]]) {
      await page.evaluate((m) => (window.__game.debug.app.planet.uniforms.uMoonlightStrength.value = m), strength);
      await page.waitForTimeout(900);
      means.push(pixelStats(await shoot(page, `dressing/moon-${label}-planet-terminator.png`), [0, 0, 1, 1]).mean);
    }
    await page.evaluate(() => window.__game.orbit(null));
    c.pass(`dev/planet.html from orbit across the terminator: ${means[0].toFixed(1)} -> ${means[1].toFixed(1)} (moon-{before,after}-planet-terminator.png)`);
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
    await moonNight(browser, base, c);
    await planetPageMoon(browser, base, c);
    if (process.argv.includes('--moon-only')) return;
    await kit(browser, base, c);
    await planet(browser, base, c, CLASSIC, 'medium', true, false, false);
    for (const seed of POURED) await planet(browser, base, c, seed, 'medium', true, false, true);
    await planet(browser, base, c, POURED[0], 'low', false, true, true);
  },
};
