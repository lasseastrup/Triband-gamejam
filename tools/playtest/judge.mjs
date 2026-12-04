#!/usr/bin/env node
// Judges recorded rounds again (after a change to the checks, without playing them again):
//   node tools/playtest/judge.mjs [--out tmp/playtest]
// Reads every <out>/<seed>.json a run of round.mjs wrote (in the order played), rewrites its verdict and
// <out>/summary.md. Exits 1 when a line fails.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT, parseArgs } from './lib.mjs';
import { judge, writeSummary } from './checks.mjs';

const args = parseArgs(process.argv.slice(2), { out: 'tmp/playtest' });
const OUT = resolve(ROOT, String(args.out));
const { createServer } = await import('vite');
const server = await createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null } });
const rules = await server.ssrLoadModule('/src/shared/rules/index.ts');
await server.close();
const results = readdirSync(OUT).filter((f) => /^\d+(-\d+)?\.json$/.test(f)).sort((a, b) => statSync(join(OUT, a)).mtimeMs - statSync(join(OUT, b)).mtimeMs).map((f) => {
  const rec = JSON.parse(readFileSync(join(OUT, f), 'utf8'));
  rec.verdict = judge(rec, rules);
  writeFileSync(join(OUT, f), JSON.stringify(rec));
  return rec;
});
const findings = writeSummary(OUT, results, Math.min(...results.map((r) => r.minutes ?? 5)));
process.exit(findings.length ? 1 : 0);
