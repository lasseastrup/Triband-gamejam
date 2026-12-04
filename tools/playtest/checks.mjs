// A played round's record, judged: every rule the bot can check is a line that passes or fails (with the time and the
// place when it fails), and what cannot pass or fail is numbers. The rule numbers come from src/shared/rules.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mmss } from './lib.mjs';

const at = (t) => (t == null ? '?' : mmss(t));
const longest = (runs) => runs.reduce((m, [a, b]) => Math.max(m, b - a), 0);

/** Stretches (in seconds) where `on(sample)` holds, from the quarter-second samples. */
function stretches(samples, on) {
  const out = [];
  let from = null, prev = null;
  for (const s of samples) {
    if (on(s)) { if (from == null) from = s.t; prev = s.t; }
    else if (from != null) { out.push([from, s.t]); from = null; }
  }
  if (from != null) out.push([from, prev + 0.25]);
  return out;
}

export function judge(rec, rules) {
  const L = rec.L ?? {};
  // Round 1's samples (a whole run goes on into round 2 for a few seconds, its clock from 0 again).
  const all = rec.samples ?? [];
  const cut = all.findIndex((s) => s.ri != null ? s.ri > 1 : s.phase === 'results');
  const S = (cut < 0 ? all : all.slice(0, cut)).filter((s) => s.phase === 'playing' && (s.ri == null || s.ri === 1));
  const lines = [];
  const line = (rule, bad, show = 6) => lines.push({ rule, pass: bad.length === 0, n: bad.length, evidence: bad.slice(0, show) });
  const { GRIND_MAX_SECONDS, HEALTH, ORBS, SPAWNING, COMBO, ROUND, enemyMix, enemyTarget, waveSize, xpToNext, trickDef } = rules;
  const PLAY = ROUND.playSeconds;
  // The first second of a round a kind can come, by the rule's odds.
  const comesFrom = (kind) => {
    for (let t = 0; t <= PLAY; t++) if (enemyMix(t / 60)[kind] > 0) return t;
    return Infinity;
  };

  // ---- Page and console ----
  line('No page error, console error or failed request', [...(rec.problems ?? []), ...(rec.fail ? [`the run failed: ${rec.fail.split('\n')[0]}`] : [])]);

  // ---- The round ----
  const end = rec.ended;
  const endBad = [];
  if (!end) endBad.push(`round 1 never reached its results (last sample ${at(S.at(-1)?.t)})`);
  else if (Math.abs(end.at - PLAY) > 1) endBad.push(`the results came at ${at(end.at)} of the round`);
  const nx = rec.next;
  if (!nx) endBad.push('round 2 never started');
  else {
    if (nx.level !== 1 || nx.score !== 0 || (nx.upgrades ?? []).length) endBad.push(`round 2 starts at level ${nx.level}, score ${nx.score}, upgrades ${JSON.stringify(nx.upgrades)}`);
    if (nx.roomOrbs > 0) endBad.push(`round 2 starts with ${nx.roomOrbs} orbs`);
    if (nx.roomEnemies > enemyTarget(0, 1)) endBad.push(`round 2 starts with ${nx.roomEnemies} enemies`);
    if (nx.errors?.length) endBad.push(`round 2 errors: ${nx.errors.join('; ')}`);
  }
  line('A round ends at 0:00 and the next planet starts clean (level 1, score 0, no cards, no orbs)', endBad);
  // A short run has no end of round to judge.
  if (rec.short) Object.assign(lines.at(-1), { pass: null, n: 0, evidence: [`not run (--minutes ${rec.minutes})`] });

  // ---- Enemies alive follow the rule ----
  const C = (L.counts ?? []).filter((c) => c.t <= PLAY);
  const over = C.filter((c) => c.n > enemyTarget(c.minute, c.players)).map((c) => `${at(c.t)}: ${c.n} alive, the rule's aim ${enemyTarget(c.minute, c.players)}`);
  line(`Enemies alive never above the rule's aim (8, and 6 more a minute, at most ${SPAWNING.cap})`, over);
  const spawnT = (L.spawned ?? []).map((x) => x[0]);
  const starved = [];
  const span = 2 * SPAWNING.interval + 2;
  for (let i = 0; i < C.length; i++) {
    const c = C[i];
    if (c.t < 15) continue;
    // Below the aim for two waves and more (12 s) and no enemy came meanwhile: the waves stopped.
    const j = C.findIndex((x) => x.t >= c.t + span);
    if (j < 0) break;
    const window = C.slice(i, j + 1);
    if (window.every((x) => x.n < enemyTarget(x.minute, x.players)) && !spawnT.some((s) => s > c.t && s <= c.t + span)) {
      const near = (rec.samples ?? []).find((s) => s.t >= c.t);
      starved.push(`${at(c.t)} to ${at(c.t + span)}: ${c.n} alive against ${enemyTarget(c.minute, c.players)} and no wave (the bot at ${near?.here ?? '?'})`);
      i = j;
    }
  }
  line(`Waves keep coming while enemies are under the aim (a wave every ${SPAWNING.interval} s)`, starved);

  // ---- Wall test (bug A) ----
  const W = L.wall;
  const wallBad = [];
  let wallSkip = null;
  if (!W) { if (rec.wallAt == null) wallSkip = 'not run (--wall off)'; else wallBad.push('the bot never got to stand by a wall'); }
  else if (W.none) wallBad.push(`no pavement by a wall within 80 m at ${at(W.t0)}`);
  else if (!W.rows?.length || W.rows.at(-1).t - W.t0 < 2 * SPAWNING.interval) wallSkip = (`stood only ${((W.rows?.at(-1)?.t ?? W.t0) - W.t0).toFixed(0)} s at ${W.place} (${W.ended?.why}): too short to judge`);
  else if (W.rows.some((r) => r.alive && r.here && r.here !== W.here)) {
    const off = W.rows.find((r) => r.alive && r.here && r.here !== W.here);
    wallSkip = `the board rolled off the spot at ${W.place} onto the ${off.here} ${(off.t - W.t0).toFixed(0)} s in: not judged (then ${W.rows.at(-1).moved} of ${W.rows.at(-1).old} enemies had moved)`;
  }
  else {
    const rows = W.rows ?? [];
    const first = rows[0], last = rows.at(-1);
    const stood = last ? last.t - W.t0 : 0;
    const spawnedIn = spawnT.filter((s) => s > W.t0 && s <= (W.ended?.t ?? W.t0)).length;
    const under = rows.filter((r) => r.n < enemyTarget(r.minute, 1) - waveSize(1));
    if (stood >= 2 * SPAWNING.interval && under.length > rows.length / 2 && spawnedIn === 0)
      wallBad.push(`${at(W.t0)} at ${W.place}: ${spawnedIn} enemies came in ${stood.toFixed(0)} s with ${last.n} alive against ${enemyTarget(last.minute, 1)}`);
    if (last && first && first.old > 0 && stood >= 8 && last.moved < Math.ceil(0.5 * last.old) && !(last.near != null && last.near < 2.5))
      wallBad.push(`${at(W.t0)} at ${W.place}: ${last.moved} of ${last.old} enemies moved a metre in ${stood.toFixed(0)} s; nearest ${last.near} m`);
  }
  line('Standing still by a wall (a pavement 0.3 m from a lot): the waves keep coming and the enemies keep moving', wallBad);
  if (wallSkip) Object.assign(lines.at(-1), { pass: null, evidence: [wallSkip] });

  // ---- Mercy ----
  const mercyBad = (L.hurts ?? []).filter((h) => h.gap < HEALTH.mercy - 0.01).map((h) => `${at(h.t)}: hurt ${h.gap} s after the last hurt (${h.src})`);
  line(`After a hurt the rider is spared ${HEALTH.mercy} s (mercy)`, mercyBad);

  // ---- Levels and cards ----
  const lvBad = [];
  for (const o of L.offers ?? []) {
    let need = 0;
    for (let l = 1; l < o.level; l++) need += xpToNext(l);
    const off = o.xpGained - need - o.xp;
    if (Math.abs(off) > 1) lvBad.push(`${at(o.t)}: level ${o.level} after ${o.xpGained.toFixed(0)} XP, the rule says ${need} and ${o.xp} into the next (${off.toFixed(1)} off)`);
  }
  line('A level costs 400 + 250n XP (n the level left)', lvBad);
  const cardBad = [];
  for (const o of L.offers ?? []) if (!o.distinct || o.cards.length !== 3) cardBad.push(`${at(o.t)}: offer ${o.cards.join(', ')}`);
  for (const p of L.picks ?? []) if (p.rose !== 1 || !Object.keys(p.changed).length) cardBad.push(`${at(p.t)}: ${p.card} rose ${p.rose}, changed ${Object.keys(p.changed).join('/') || 'nothing'}`);
  line('A level-up offers three different cards and each card picked changes what it says', cardBad);

  // ---- Respawns ----
  const spBad = (L.spawns ?? []).filter((s) => s.phase === 'playing' && s.t > 1).flatMap((s) => {
    const b = [];
    if (s.where !== 'ground') b.push(`${at(s.t)}: respawn ${s.where} at ${s.place}`);
    if (s.nearestEnemy != null && s.nearestEnemy < HEALTH.respawnClear) b.push(`${at(s.t)}: respawn ${s.nearestEnemy} m from an enemy at ${s.place}`);
    if (Math.abs(s.shield - HEALTH.respawnShield) > 0.06) b.push(`${at(s.t)}: respawn shield ${s.shield} s`);
    return b;
  });
  line(`A respawn is on the ground, ${HEALTH.respawnClear} m or more from enemies, with a ${HEALTH.respawnShield} s shield`, spBad);

  // ---- Enemies' ground ----
  const spawned = (L.spawned ?? []).filter((x) => x[0] <= PLAY);
  const kindBad = [];
  const first = (k) => spawned.find((x) => x[1] === k)?.[0];
  if (first('s') != null && first('s') < comesFrom('spitter')) kindBad.push(`${at(first('s'))}: the first spitter`);
  if (first('b') != null && first('b') < comesFrom('brute')) kindBad.push(`${at(first('b'))}: the first brute`);
  line(`Spitters come from ${at(comesFrom('spitter'))}, brutes from ${at(comesFrom('brute'))}`, kindBad);
  line(`Enemies spawn over the horizon (${SPAWNING.outOfSight} m or more from every skater)`,
    spawned.filter((x) => x[2] != null && x[2] < SPAWNING.outOfSight - 2).map((x) => `${at(x[0])}: a ${({ g: 'grub', s: 'spitter', b: 'brute' })[x[1]]} came in ${x[2]} m from the rider at ${x[3]}`));
  line('No enemy on a lot or in the sea', (L.enemyBad ?? []).map((e) => `${at(e.t)}: a ${e.kind} ${e.where} at ${e.place}`));

  // ---- Orbs (bug B) ----
  line(`Every orb lies where a board can get it, ${ORBS.lotClear} m clear of every lot (not on a lot, not in the sea)`,
    (L.orbBad ?? []).map((o) => `${at(o.t)}: an orb ${o.bad} at ${o.place} (dropped from ${o.from})`));

  // ---- Water (bug C) ----
  const water = (L.bails ?? []).filter((b) => b.reason === 'water' && b.dir);
  const loops = [];
  const R = rec.world?.radiusMetres ?? 100;
  const arc = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * R;
  for (let i = 0; i < water.length; i++) {
    const same = water.filter((b) => b.t >= water[i].t && b.t <= water[i].t + 20 && arc(b.dir, water[i].dir) < 30);
    if (same.length > 2) { loops.push(`${at(water[i].t)}: ${same.length} water bails in 20 s within 30 m of ${water[i].place}`); i += same.length - 1; }
  }
  line('No more than two water bails within 20 s at one shore', loops);
  const back = [];
  for (const b of water) {
    const x = b.after;
    if (!x) continue;
    if (x.here.startsWith('lot') || x.here === 'sea') back.push(`${at(b.t)}: put back from the sea onto ${x.here} at ${x.place}`);
    else if (x.seaWithin3m > 0) back.push(`${at(b.t)}: put back at ${x.place} with the sea within 3 m on ${x.seaWithin3m} of 12 sides`);
  }
  line('A water bail puts the rider back on a shore off every lot, 3 m from the water all round', back);
  line('No bail is counted for a dead rider', (L.deadBails ?? []).map((b) => `${at(b.t)}: a ${b.reason} bail while dead at ${b.place ?? '?'}`));

  // ---- Grinds and combos (bug D) ----
  // A stretch ends at a death (the page keeps `grinding` set while the rider lies dead, until the respawn).
  const runs = (L.grindRuns ?? []).map(([a, b]) => [a, Math.min(b, ...(L.deaths ?? []).map((x) => x.t).filter((x) => x >= a))]);
  // A grind's seconds as banked (the tracker adds the trick as the grind starts and counts its seconds on).
  const grindTricks = (L.banks ?? []).flatMap((b) => (b.secs ?? []).map(([id, sec]) => ({ t: b.t, id, s: sec }))).filter((x) => trickDef(x.id)?.family === 'grind');
  const gBad = [
    ...runs.filter(([a, b]) => b - a > GRIND_MAX_SECONDS + 0.5).map(([a, b]) => `${at(a)}: grinding ${(b - a).toFixed(2)} s`),
    ...grindTricks.filter((x) => x.s > GRIND_MAX_SECONDS + 0.1).map((x) => `${at(x.t)}: a ${x.id} of ${x.s} s banked`),
  ];
  line(`A grind lasts ${GRIND_MAX_SECONDS} s at most`, gBad);
  // A combo may go on as long as tricks keep coming (a grind may be ground again at once); it never banks when no trick
  // comes for longer than a capped grind and its link window (with room for link-window cards) and it is still open.
  const gapMost = GRIND_MAX_SECONDS + 2 * COMBO.linkWindow + 2;
  const cRuns = [...(L.comboRuns ?? [])];
  if (L.comboOpenAtEnd != null && S.at(-1)) cRuns.push([L.comboOpenAtEnd, S.at(-1).t]);
  const trickT = (L.tricks ?? []).map((x) => x.t);
  const cBad = [];
  for (const [a, b] of cRuns) {
    const ts = [a, ...trickT.filter((x) => x > a && x <= b), b];
    let gap = 0, from = a;
    for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] > gap) { gap = ts[i] - ts[i - 1]; from = ts[i - 1]; }
    if (gap > gapMost) cBad.push(`${at(from)}: a combo open ${gap.toFixed(1)} s with no trick (open ${(b - a).toFixed(1)} s in all)`);
  }
  line(`Every combo banks (no combo stays open ${gapMost.toFixed(0)} s without a trick: a capped grind and its link window)`, cBad);

  // ---- The HUD ----
  line('The HUD shows the state (score, level, fill, health, clock; a mismatch that lasts 4 s)', (rec.hudBad ?? []).map((h) => `${at(h.t)}: ${h.bad.join(', ')}`));

  // ---- Numbers ----
  const cnt = (arr, f) => arr.reduce((m, x) => { const k = f(x); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const waves = L.waves ?? [];
  const orbsOnLot = (L.orbBad ?? []).filter((o) => o.bad === 'on a lot').length;
  const orbsInSea = (L.orbBad ?? []).filter((o) => o.bad === 'in the sea').length;
  const c = end?.state?.counts ?? {};
  const camRows = S.filter((s) => s.cam && s.alive);
  const camStretch = (k) => stretches(camRows, (s) => s.cam[k] > 0.001);
  const camLine = (k) => { const r = camStretch(k); return { share: camRows.length ? +(camRows.filter((s) => s.cam[k] > 0.001).length / camRows.length).toFixed(3) : 0, longest: +longest(r).toFixed(2), stretches: r.length }; };
  const lastCam = camRows.at(-1)?.cam, firstCam = camRows[0]?.cam;
  const fm = (L.frameMs ?? []).filter((x) => x[0] <= PLAY).map((x) => x[1]);
  const sorted = fm.slice().sort((a, b) => a - b);
  const numbers = {
    row: {
      seed: rec.seed, worldSeed: rec.world?.seed, tricks: (L.tricks ?? []).length, banks: c.banks ?? (L.banks ?? []).length,
      waves: waves.length, wavesHit: waves.filter((w) => w.hit > 0).length, kills: L.kills, orbsTaken: L.orbsTaken, orbsDropped: L.orbsDropped,
      orbsExpired: L.orbsExpired, orbsOnLot, orbsInSea, level: end?.state?.level ?? S.at(-1)?.level, deaths: (L.deaths ?? []).length,
      waterBails: water.length, longestGrind: +Math.max(0, ...runs.map(([a, b]) => b - a)).toFixed(2),
    },
    world: rec.world && `${rec.world.label} (world seed ${rec.world.seed}, attempt ${rec.world.attempt}, R ${rec.world.radiusMetres} m)`,
    startedAt: rec.startT,
    bailsBy: end?.state?.bailsBy, deaths: (L.deaths ?? []).map((d) => `${at(d.t)} ${d.here} at ${d.place}${d.wall ? ' (wall test)' : ''}, ${d.enemiesNear} enemies within 10 m`),
    // 2 s of game (100 drawn ticks) took this many ms of this machine: the frames it would draw in 2 s at that pace.
    framesPer2s: fm.length ? { median: Math.round(200000 / sorted[sorted.length >> 1]), worst: Math.round(200000 / sorted.at(-1)), windows: fm.length } : null,
    heapMb: (rec.mem ?? []).map((m) => `${at(m.t)} ${m.heapMb}`).join(', '),
    camera: camRows.length ? {
      pulled: camLine(0), lifted: camLine(1), swung: camLine(2),
      frames: lastCam && firstCam ? { drawn: Math.round((camRows.at(-1).t - camRows[0].t) * 50), pulled: lastCam[3] - firstCam[3], swung: lastCam[4] - firstCam[4] } : null,
      leastMetres: [Math.min(...camRows.map((s) => s.cam[5])), Math.max(...camRows.map((s) => s.cam[5]))],
    } : null,
    stunnedSeconds: S.filter((s) => s.stun).length * 0.25,
    airborneSeconds: S.filter((s) => s.air).length * 0.25,
    grinds: { started: (L.grindStarts ?? []).length, longest: +longest(runs).toFixed(2), overTen: runs.filter(([a, b]) => b - a > 10).length, botPopOffs: (L.popOffs ?? []).length },
    combosLongest: +longest(cRuns).toFixed(2),
    waterReturns: water.map((b) => `${at(b.t)} at ${b.after?.place ?? b.place}: ${b.after?.here ?? '?'}, slope ${b.after?.slopeDeg ?? '?'}°`),
    enemyStills: (L.stills ?? []).length,
    hurtsBy: cnt(L.hurts ?? [], (h) => h.src),
    bot: { modes: cnt(S, (s) => s.mode), stuck: (L.stuck ?? []).length, recovered: (L.recover ?? []).length, shoreTurns: (L.shoreTurns ?? []).length, onLotSamples: S.filter((s) => s.alive && s.here?.startsWith('lot')).length },
    wall: W && !W.none ? { at: at(W.t0), place: W.place, here: W.here, enemyCanStand: W.enemyCan, ended: W.ended, rows: (W.rows ?? []).filter((_, i) => i % 4 === 0).map((r) => `${at(r.t)} ${r.n}/${enemyTarget(r.minute, 1)} moved ${r.moved}/${r.old} near ${r.near} hp ${r.hp}`) } : W,
  };
  return { lines, numbers };
}

export const TABLE_HEAD = '| page seed (world seed) | tricks | banks | waves (hit) | kills | orbs taken / dropped | orbs timed out | orbs on a lot | level | deaths | water bails | longest grind |\n|---|---|---|---|---|---|---|---|---|---|---|---|';
export const tableRow = (r) => `| ${r.seed} (${r.worldSeed ?? '?'}) | ${r.tricks} | ${r.banks} | ${r.waves} (${r.wavesHit}) | ${r.kills} | ${r.orbsTaken} / ${r.orbsDropped} | ${r.orbsExpired} | ${r.orbsOnLot}${r.orbsInSea ? ` (+${r.orbsInSea} in the sea)` : ''} | ${r.level} | ${r.deaths} | ${r.waterBails} | ${r.longestGrind} s |`;

/** The table, every line and the numbers to <out>/summary.md and summary.json, and to stdout; returns the findings. */
export function writeSummary(OUT, results, minutes) {
  const md = [];
  md.push(`# Play-test, ${new Date().toISOString().slice(0, 16)}`, '');
  md.push(`Solo, terraform=1, ${minutes} minute${minutes === 1 ? '' : 's'} a seed. Seeds are page seeds (\`?seed=S\`); round 1 is played on the world mixSeed(S, 1), in brackets.`, '');
  md.push(TABLE_HEAD, ...results.map((r) => tableRow(r.verdict.numbers.row)), '');
  md.push('## Lines', '');
  for (const r of results) {
    md.push(`### Page seed ${r.seed}${r.name !== String(r.seed) ? ` (run ${r.name})` : ''}: ${r.verdict.numbers.world ?? '?'}`, '');
    for (const l of r.verdict.lines) {
      md.push(`- ${l.pass === null ? 'not run' : l.pass ? 'pass' : `**FAIL** (${l.n})`}: ${l.rule}`);
      if (l.pass === false || l.pass === null) for (const e of l.evidence) md.push(`  - ${e}`);
    }
    md.push('', '```json', JSON.stringify({ ...r.verdict.numbers, row: undefined }, null, 1), '```', '');
  }
  const findings = results.flatMap((r) => r.verdict.lines.filter((l) => l.pass === false).map((l) => `page seed ${r.seed}: ${l.rule}: ${l.evidence[0]}${l.n > 1 ? ` (and ${l.n - 1} more)` : ''}`));
  md.push('## Findings', '', ...(findings.length ? findings.map((f) => `- ${f}`) : ['- none: every line passed']), '');
  writeFileSync(join(OUT, 'summary.md'), md.join('\n'));
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify(results.map((r) => ({ seed: r.seed, name: r.name, world: r.world, lines: r.verdict.lines, numbers: r.verdict.numbers })), null, 1));
  console.log('\n' + TABLE_HEAD + '\n' + results.map((r) => tableRow(r.verdict.numbers.row)).join('\n'));
  console.log('\nFindings:\n' + (findings.length ? findings.map((f) => '- ' + f).join('\n') : '- none: every line passed'));
  console.log(`\nSummary: ${join(OUT, 'summary.md')}`);
  return findings;
}
