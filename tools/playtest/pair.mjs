#!/usr/bin/env node
// Two bots in one room on the real Node server, in real time, for --seconds (default 120): every 2 s both pages'
// views are compared (enemies only one side sees, how far the same enemy stands apart, orbs only one side has).
//
//   node tools/playtest/pair.mjs [--seconds 120] [--out tmp/playtest]
//
// Writes <out>/pair.json and prints the worst of the comparisons and both pages' problems. Exits 1 on a page or
// console error, or when the two pages disagree on an enemy by more than 3 m twice running.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT, parseArgs, startAll, openPage, until, install, shot } from './lib.mjs';
import { installBot } from './bot.mjs';

const args = parseArgs(process.argv.slice(2), { seconds: '120', out: 'tmp/playtest' });
const SECONDS = Number(args.seconds);
const OUT = resolve(ROOT, String(args.out));
mkdirSync(OUT, { recursive: true });
const PORT = 8900 + Math.floor(Math.random() * 90);
const srv = spawn(process.execPath, [join(ROOT, 'node_modules/tsx/dist/cli.mjs'), 'server/main.ts'],
  { cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ROOM_THREADS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
let srvLog = '';
srv.stdout.on('data', (d) => (srvLog += d));
srv.stderr.on('data', (d) => (srvLog += d));
const rec = { port: PORT, seconds: SECONDS, samples: [], pages: [] };
const env = await startAll();
let pages = [];
try {
  for (let i = 0; i < 60 && !/listen|8\d\d\d/.test(srvLog); i++) await new Promise((r) => setTimeout(r, 500));
  const url = (n) => `${env.base}?server=${encodeURIComponent(`ws://127.0.0.1:${PORT}/ws`)}&room=playtest&quality=low&autoplay&name=${n}`;
  pages = [await openPage(env.browser, url('Alpha')), await openPage(env.browser, url('Bravo'))];
  const cfg = { lotClear: env.rules.ORBS.lotClear, grindMax: env.rules.GRIND_MAX_SECONDS, popAfter: env.rules.GRIND_MAX_SECONDS + 2, wallAt: null, wallSeconds: 0, bigWalker: 1.2 };
  for (const p of pages) {
    const s = await until(p.page, (x) => x.phase === 'playing' && x.spawned && x.alive, 180000);
    if (!s) throw new Error('a page never played');
    await install(p.page);
    await installBot(p.page, cfg);
    // Real time: the server's room runs on the wall clock, so the pages do too.
    await p.page.evaluate(() => { window.__game.run(); window.__B.adv = (s) => new Promise((r) => setTimeout(r, s * 1000)); });
  }
  rec.world = await pages[0].page.evaluate(() => window.__game.state().world);
  const t0 = Date.now();
  const loops = pages.map((p) => (async () => {
    while (Date.now() - t0 < SECONDS * 1000) {
      const r = await p.page.evaluate(() => window.__B.step()).catch((e) => ({ err: String(e) }));
      if (r?.reinstall) await install(p.page);
    }
  })());
  const watch = (async () => {
    while (Date.now() - t0 < SECONDS * 1000) {
      await new Promise((r) => setTimeout(r, 2000));
      const v = await Promise.all(pages.map((p) => p.page.evaluate(() => {
        const G = window.__game, D = G.debug, s = D.session(), st = G.state();
        const sm = s.sample(s.roomTime() - 0.15);
        return { t: st.roomTime, enemies: sm.enemies.map((e) => [e.id, [...e.dir]]), orbs: [...s.orbs.values()].map((o) => o[0]), score: st.score, level: st.level, R: D.skater()?.world.R ?? 100 };
      })));
      const [a, b] = v;
      const ae = new Map(a.enemies), be = new Map(b.enemies);
      const dist = (p, q) => Math.acos(Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])) * a.R;
      const diffs = [...ae.keys()].filter((k) => be.has(k)).map((k) => dist(ae.get(k), be.get(k)));
      const ao = new Set(a.orbs), bo = new Set(b.orbs);
      rec.samples.push({ wall: Date.now() - t0, enemies: [ae.size, be.size], onlyA: [...ae.keys()].filter((k) => !be.has(k)).length, onlyB: [...be.keys()].filter((k) => !ae.has(k)).length,
        maxDiff: diffs.length ? +Math.max(...diffs).toFixed(2) : 0, orbs: [ao.size, bo.size], orbsOnlyA: [...ao].filter((k) => !bo.has(k)).length, orbsOnlyB: [...bo].filter((k) => !ao.has(k)).length,
        A: { score: a.score, level: a.level }, B: { score: b.score, level: b.level } });
    }
  })();
  await Promise.all([...loops, watch]);
  for (const [i, p] of pages.entries()) {
    rec.pages.push({ problems: p.problems, L: await p.page.evaluate(() => { const L = window.__B.L; return { tricks: L.tricks.length, banks: L.banks.length, bails: L.bails.length, picks: L.taps.length }; }),
      state: await p.page.evaluate(() => { const s = window.__game.state(); return { counts: s.counts, bailsBy: s.bailsBy, errors: s.errors, score: s.score, level: s.level, players: s.players }; }) });
    await shot(p.page, join(OUT, 'shots'), `pair-${i ? 'bravo' : 'alpha'}.png`);
  }
} catch (e) {
  rec.fail = String(e.stack ?? e);
} finally {
  rec.server = srvLog.split('\n').filter((l) => /error|warn|crash/i.test(l)).slice(0, 30);
  for (const p of pages) await p.context.close().catch(() => {});
  await env.close();
  srv.kill();
}
writeFileSync(join(OUT, 'pair.json'), JSON.stringify(rec));
const problems = rec.pages.flatMap((p) => p.problems);
let apart = 0, twice = false;
for (const s of rec.samples) { apart = s.maxDiff > 3 ? apart + 1 : 0; if (apart >= 2) twice = true; }
console.log(`pair: ${rec.fail ? 'RUN FAILED ' + rec.fail.split('\n')[0] : 'ok'}; ${rec.samples.length} comparisons; worst enemy apart ${Math.max(0, ...rec.samples.map((s) => s.maxDiff))} m; enemies only one side sees, most ${Math.max(0, ...rec.samples.map((s) => s.onlyA + s.onlyB))}; orbs only one side has, most ${Math.max(0, ...rec.samples.map((s) => s.orbsOnlyA + s.orbsOnlyB))}`);
for (const [i, p] of rec.pages.entries()) console.log(`${i ? 'Bravo' : 'Alpha'}: score ${p.state.score}, level ${p.state.level}, tricks ${p.L.tricks}, banks ${p.L.banks}, problems ${p.problems.length}`);
if (rec.server.length) console.log('server:', rec.server.slice(0, 5).join(' | '));
process.exit(rec.fail || problems.length || twice ? 1 : 0);
