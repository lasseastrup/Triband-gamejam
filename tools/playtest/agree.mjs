#!/usr/bin/env node
// How nearly two runs of one seed agree: node tools/playtest/agree.mjs tmp/playtest/1234.json tmp/playtest/1234-2.json
// Prints the round time each run started at, the first sample where the bot's position parts by more than 1 m, the
// first where what it did (mode, score, level) differs, and the table rows side by side.
import { readFileSync } from 'node:fs';
import { tableRow } from './checks.mjs';

const [a, b] = process.argv.slice(2).map((p) => JSON.parse(readFileSync(p, 'utf8')));
const R = a.world?.radiusMetres ?? 100;
const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const arc = (p, q) => { const u = unit(p), v = unit(q); return Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]))) * R; };
console.log(`in play at round time ${a.spawnedAt} s and ${b.spawnedAt} s, the bot started at ${a.startT} s and ${b.startT} s; worlds ${a.world?.seed} and ${b.world?.seed}`);
const q = (t) => String(Math.round(t * 4));
if (a.start?.dir && b.start?.dir) console.log(`when the bot took over: ${arc(a.start.dir, b.start.dir).toFixed(2)} m apart, headings ${(Math.acos(Math.min(1, a.start.heading.reduce((x, v, i) => x + v * b.start.heading[i], 0))) * 180 / Math.PI).toFixed(2)}° apart, speeds ${a.start.speed} and ${b.start.speed}`);
const bt = new Map(b.samples.map((s) => [q(s.t), s]));
let parted = null, differs = null, pairs = 0;
for (const s of a.samples) {
  const o = bt.get(q(s.t));
  if (!o) continue;
  pairs++;
  if (!parted && s.dir && o.dir && arc(s.dir, o.dir) > 1) parted = `${s.t} s: ${arc(s.dir, o.dir).toFixed(1)} m apart (${s.mode} / ${o.mode})`;
  if (!differs && (s.mode !== o.mode || s.score !== o.score || s.level !== o.level)) differs = `${s.t} s: ${s.mode} score ${s.score} level ${s.level} / ${o.mode} score ${o.score} level ${o.level}`;
}
console.log(`${pairs} samples at the same round time (to the quarter second); first parted by 1 m: ${parted ?? 'never'}; first did differently: ${differs ?? 'never'}`);
console.log(tableRow(a.verdict.numbers.row));
console.log(tableRow(b.verdict.numbers.row));
