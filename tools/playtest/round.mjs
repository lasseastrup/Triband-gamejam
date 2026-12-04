#!/usr/bin/env node
// The play-test: a bot plays whole solo rounds in the system's headless Chrome and the rules are checked as it plays.
//
//   node tools/playtest/round.mjs --seeds 1234,7 [--minutes 5] [--out tmp/playtest] [--shots] [--wall 150|off]
//   npm run playtest -- --seeds 1234
//
// Seeds are PAGE seeds (`?seed=S`, the room's seed): round 1 is played on the world mixSeed(S, 1), which the output
// names beside it. Per seed it writes <out>/<seed>.json (everything recorded) and prints one row of the table; at the
// end the table as Markdown, every rule's line (pass / FAIL with the time and the place) and the numbers, also in
// <out>/summary.md. --shots: pictures every 20 s, at each death, water bail and the wall test, in <out>/shots/.
// --wall: the round time (s) the bot stands still by a wall for 20 s (default 150, or 30 s before the end of a short
// run); off: not at all. Exits 1 when a line fails.
//
// Replaying a seed: the page's clock is stopped (`advance(0)`) on the frame the rider is first in play; the bot then
// runs the page on fixed 0.02 s ticks to 4 s into the round, puts the board down at rest where it stands, zeroes the
// room's and the match's tick remainders, and from then on waits for the solo room's message pump (a setTimeout) after
// every tick and reads enemies from the room itself. Two runs of a seed then play the same for the first ten seconds
// or so and part after that (agree.mjs says where), so one run's numbers are one sample.
// Tried and taken out (2026-12-04): setting the session's clock sync to the exact offset after the freeze; two
// one-minute runs of seed 1234 still parted (first different action at 14 s). The rounds differ before the takeover
// (in play at 2.45 s and 2.7 s of real-time frames), which only a page that starts frozen from load could remove.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT, parseArgs, startAll, openPage, until, freezeWhenPlaying, install, shot, mmss } from './lib.mjs';
import { installBot } from './bot.mjs';
import { judge, tableRow, writeSummary } from './checks.mjs';

const args = parseArgs(process.argv.slice(2), { seeds: '1234', minutes: '5', out: 'tmp/playtest', shots: false, wall: null });
const seeds = String(args.seeds).split(',').map((s) => Number(s.trim())).filter((s) => Number.isFinite(s));
const minutes = Math.max(0.25, Math.min(5, Number(args.minutes)));
const OUT = resolve(ROOT, String(args.out));
const SHOTS = join(OUT, 'shots');
const SHOOT = !!args.shots;
const wallAt = args.wall === 'off' ? null : args.wall != null && args.wall !== true ? Number(args.wall) : Math.min(150, minutes * 60 - 30);
const WALL_SECONDS = 20;
mkdirSync(OUT, { recursive: true });

const env = await startAll();
const { rules } = env;
const cfg = { lotClear: rules.ORBS.lotClear, grindMax: rules.GRIND_MAX_SECONDS, popAfter: rules.GRIND_MAX_SECONDS + 2, wallAt: wallAt != null && wallAt > 5 ? wallAt : null,
  wallSeconds: WALL_SECONDS, wallWait: wallAt == null ? 0 : Math.max(0, Math.min(40, minutes * 60 - WALL_SECONDS - 2 - wallAt)), bigWalker: Math.max(...Object.values(rules.ENEMIES).map((d) => d.radius)) };
const results = [];
const names = new Map();

async function playSeed(seed) {
  const name = names.has(seed) ? `${seed}-${names.get(seed) + 1}` : String(seed);
  names.set(seed, (names.get(seed) ?? 0) + 1);
  const rec = { seed, name, minutes, wallAt: cfg.wallAt, worldSeedExpected: env.mixSeed(seed, 1), shots: [], samples: [], hudBad: [], mem: [], flags: [] };
  const { context, page, problems } = await openPage(env.browser, `${env.base}?seed=${seed}&solo&terraform=1&quality=medium&autoplay&name=Play`);
  const T0 = Date.now();
  const snap = async (what, t) => { if (SHOOT) rec.shots.push({ what, t, path: await shot(page, SHOTS, `${name}-${what}${t != null ? '-' + mmss(t).replace(':', 'm') : ''}.png`) }); };
  try {
    const s0 = await freezeWhenPlaying(page, 180000);
    if (!s0) throw new Error('the round never started (3 minutes)');
    rec.world = s0.world;
    rec.round1 = s0.round;
    rec.info = await install(page);
    await installBot(page, cfg);
    // The rider comes into play a little after the round starts, when the page has built the world (real time, so it
    // varies by a few tenths of a second). The bot waits, hands off, until 4 s into the round on the fixed clock, so
    // every run of a seed starts playing at the same round time (before the first wave, at 6 s).
    rec.spawnedAt = await page.evaluate(() => { const r = window.__B.room; return r ? +(r.time - r.roundStart).toFixed(2) : null; });
    rec.start = await page.evaluate(async () => {
      const r = window.__B.room;
      if (!r) return null;
      while (r.time - r.roundStart < 4) await window.__B.adv(0.02);
      const D = window.__game.debug;
      // The board rolled in on real-time frames too: put it down again where it stands, still, so its physics start
      // from rest. Directions to 4 decimals (a few millimetres), so both runs put it on the same spot.
      const r4 = (v) => v.map((x) => Math.round(x * 1e4) / 1e4);
      D.place(r4(D.dir()), r4(D.heading()), 0);
      await window.__B.adv(0.1);
      // The room's and the match's tick accumulators carry a remainder from the real-time frames before the freeze:
      // zeroed, both runs tick the room and the board on the same 0.02 s frames from here.
      if ('acc' in D.room()) D.room().acc = 0;
      if (D.game.match && 'acc' in D.game.match) D.game.match.acc = 0;
      return { t: +(r.time - r.roundStart).toFixed(3), dir: D.dir(), heading: D.heading(), speed: window.__game.state().speed };
    });
    rec.startT = rec.start?.t ?? null;
    await snap('start', null);
    let nextShot = 20, nextMem = 0, wasAlive = true, ended = null, hudRun = 0, nWater = 0, wallState = null;
    for (let guard = 0; guard < 4000; guard++) {
      const r = await page.evaluate(async () => {
        const out = [];
        for (let i = 0; i < 4; i++) {
          const s = await window.__B.step();
          if (s.reinstall) return { reinstall: true };
          out.push(s);
        }
        const st = window.__game.state();
        const hud = window.__game.debug.hudState();
        const L = window.__B.L;
        return { out, water: L.bails.filter((b) => b.reason === 'water').length, wall: L.wall ? (L.wall.ended ? 'ended' : 'on') : null,
          st: { score: st.score, level: st.level, xp: st.xp, hp: st.hp, maxHp: st.maxHp, left: st.round?.left, phase: st.phase, index: st.round?.index, alive: st.alive },
          hud: { board: hud.board, xp: hud.xp, health: hud.health, results: hud.results } };
      });
      if (r.reinstall) { rec.flags.push({ what: 'reinstall', at: rec.samples.at(-1)?.t }); await install(page); continue; }
      rec.samples.push(...r.out);
      const { st, hud } = r;
      const last = r.out.at(-1);
      if (st.phase === 'building' || st.phase === 'joining') {
        await page.evaluate(() => window.__game.run());
        await until(page, (x) => x.phase !== 'building' && x.phase !== 'joining', 120000);
        await page.evaluate(() => window.__game.advance(0));
        continue;
      }
      if (st.phase === 'playing' && st.index === 1) {
        // The HUD against the state; only a mismatch that lasts 4 s (four samples) counts: the HUD may be a message behind,
        // and it counts a big bank up (score, level and bar roll for a second or two).
        const bad = [];
        const hs = Number(String(hud.board?.score ?? '').replace(/[^0-9]/g, ''));
        if (hs !== Math.round(st.score)) bad.push(`score ${hud.board?.score} vs ${st.score}`);
        if (hud.xp?.level !== st.level) bad.push(`level ${hud.xp?.level} vs ${st.level}`);
        if (st.xp && Math.abs((hud.xp?.fill ?? 0) - st.xp.xp / st.xp.next) > 0.03) bad.push(`fill ${hud.xp?.fill} vs ${(st.xp.xp / st.xp.next).toFixed(3)}`);
        if (st.hp != null && Math.abs((hud.health?.hp ?? 0) - st.hp) > 1) bad.push(`hp ${hud.health?.hp} vs ${st.hp}`);
        if (st.maxHp != null && hud.health?.max !== st.maxHp) bad.push(`max ${hud.health?.max} vs ${st.maxHp}`);
        const ck = String(hud.board?.clock ?? ''); const ckS = ck.includes(':') ? +ck.split(':')[0] * 60 + +ck.split(':')[1] : +ck;
        if (st.left != null && Math.abs(ckS - st.left) > 1.2) bad.push(`clock ${hud.board?.clock} vs ${mmss(st.left)}`);
        hudRun = bad.length ? hudRun + 1 : 0;
        if (hudRun === 4) rec.hudBad.push({ t: last.t, bad });
        if (last.t >= nextShot) { await snap('t', nextShot); nextShot += 20; }
        if (last.t >= nextMem) { rec.mem.push({ t: last.t, ...(await page.evaluate(() => window.__game.state().memory)) }); nextMem += 20; }
        if (!st.alive && wasAlive) await snap('death', last.t);
        wasAlive = st.alive;
        if (r.water > nWater) { await snap('water', last.t); nWater = r.water; }
        if (r.wall !== wallState) { await snap(r.wall === 'on' ? 'wall-start' : 'wall-end', last.t); wallState = r.wall; }
        if (minutes < 5 && last.t >= minutes * 60) break;
      }
      if (st.index === 1 && st.phase === 'results' && !ended) {
        ended = { at: last.t, left: st.left, hud: hud.results };
        await snap('results', null);
        ended.state = await page.evaluate(() => { const s = window.__game.state(); return { score: s.score, level: s.level, upgrades: s.upgrades, counts: s.counts, bailsBy: s.bailsBy, errors: s.errors }; });
      }
      if (st.index === 2 && st.phase === 'playing') {
        await page.evaluate(() => window.__game.advance(2));
        rec.next = await page.evaluate(() => { const s = window.__game.state(); return { label: s.round.label, world: s.world, level: s.level, upgrades: s.upgrades, score: s.score, hp: s.hp, maxHp: s.maxHp, enemies: s.enemies, orbs: s.orbs, errors: s.errors, roomEnemies: window.__B.room.enemies.length, roomOrbs: window.__B.room.orbs.length }; });
        await snap('next', null);
        break;
      }
    }
    rec.ended = ended;
  } catch (e) {
    rec.fail = String(e.stack ?? e);
  } finally {
    try {
      Object.assign(rec, await page.evaluate(() => {
        const B = window.__B;
        if (!B) return {};
        const L = { ...B.L, comboOpenAtEnd: B.comboFrom };
        if (B.grindFrom != null) L.grindRuns = [...L.grindRuns, [B.grindFrom, B.sample('end').t]];
        if (L.wall) L.wall = { ...L.wall, start: undefined };
        return { L };
      }));
    } catch {}
    rec.problems = problems;
    rec.wallSeconds = Math.round((Date.now() - T0) / 1000);
    await context.close().catch(() => {});
  }
  if (minutes < 5) rec.short = true;
  const verdict = judge(rec, rules);
  rec.verdict = verdict;
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(rec));
  const failed = verdict.lines.filter((l) => l.pass === false).length;
  console.log(`page seed ${seed} (world seed ${rec.world?.seed ?? '?'}, ${rec.world?.label ?? '?'}): ${rec.fail ? 'RUN FAILED ' + rec.fail.split('\n')[0] + '; ' : ''}${failed} of ${verdict.lines.length} lines fail; ${Math.round(rec.wallSeconds / 60)} min`);
  console.log(tableRow(verdict.numbers.row));
  results.push(rec);
}

try {
  for (const seed of seeds) await playSeed(seed);
} finally {
  await env.close();
}

const findings = writeSummary(OUT, results, minutes);
process.exit(findings.length ? 1 : 0);
