// The play-test's harness: Vite's dev server, the system's headless Chrome, a page that records its problems, the
// rule book's numbers (loaded from src/shared/rules through Vite, never copied) and page-side world helpers.
import { createServer as createNetServer } from 'node:net';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

export const ROOT = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

/** `--name value` / `--name=value` / `--flag` from argv. */
export function parseArgs(argv, defaults) {
  const out = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    let [k, v] = a.slice(2).split('=');
    if (v === undefined) v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    out[k] = v;
  }
  return out;
}

async function freePort(from) {
  for (let port = from; port < from + 200; port++) {
    const free = await new Promise((done) => {
      const s = createNetServer();
      s.once('error', () => done(false));
      s.listen(port, '127.0.0.1', () => s.close(() => done(true)));
    });
    if (free) return port;
  }
  throw new Error('no free port');
}

export const chromePath = () =>
  ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p));

/** Vite (no HMR, no watcher) on a free port and headless Chrome with the GPU; `rules` and `mixSeed` from the source. */
export async function startAll() {
  const { createServer } = await import('vite');
  const port = await freePort(5400 + Math.floor(Math.random() * 300));
  const server = await createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), logLevel: 'error', clearScreen: false,
    server: { port, strictPort: true, host: '127.0.0.1', open: false, hmr: false, watch: null } });
  await server.listen();
  const rules = await server.ssrLoadModule('/src/shared/rules/index.ts');
  const rng = await server.ssrLoadModule('/src/core/rng.ts');
  const path = chromePath();
  if (!path) throw new Error('no Chrome found');
  const browser = await chromium.launch({ executablePath: path, headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=default'] });
  return { base: `http://127.0.0.1:${port}/`, browser, rules, mixSeed: rng.mixSeed,
    async close() { await browser.close().catch(() => {}); await server.close().catch(() => {}); } };
}

export async function openPage(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.stack ?? e.message}`));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.goto(url, { waitUntil: 'load' });
  return { context, page, problems };
}

export async function until(page, pred, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const s = await page.evaluate(() => window.__game?.state?.() ?? null).catch(() => null);
    if (s && pred(s)) return s;
    if (Date.now() > end) return null;
    await page.waitForTimeout(100);
  }
}

/**
 * Waits for the rider to be in play, checking on every drawn frame, and stops the page's own clock on that frame
 * (`advance(0)`): from then on only the bot's fixed ticks move the game, so a seed replays the same.
 */
export const freezeWhenPlaying = (page, ms) => page.evaluate((ms) => new Promise((done) => {
  const end = performance.now() + ms;
  const f = () => {
    const G = window.__game;
    const s = G?.state?.();
    if (s && s.phase === 'playing' && s.spawned && s.alive) { G.advance(0); done(G.state()); return; }
    if (performance.now() > end) { done(null); return; }
    requestAnimationFrame(f);
  };
  f();
}), ms);

export async function shot(page, dir, name) {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, await page.screenshot({ type: 'png' }));
  return p;
}

export const mmss = (s) => { const c = Math.max(0, Math.round(s)); return `${Math.floor(c / 60)}:${String(c % 60).padStart(2, '0')}`; };

/** Page-side helpers: window.__P (what is at a direction, street picking). Call once the board is in. */
export const install = (page) => page.evaluate(() => {
  const G = window.__game;
  const D = G.debug;
  const w = D.skater().world.world;
  const R = w.radius;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
  const move = (d, t, m) => { const b = m / R; return norm([d[0] * Math.cos(b) + t[0] * Math.sin(b), d[1] * Math.cos(b) + t[1] * Math.sin(b), d[2] * Math.cos(b) + t[2] * Math.sin(b)]); };
  const tangent = (d, v) => { const k = dot(d, v); return norm([v[0] - d[0] * k, v[1] - d[1] * k, v[2] - d[2] * k]); };
  const city = w.cityGround;
  /** What is at a direction: sea, lot, kerb, carriageway, off the city. */
  const what = (d) => {
    if (!w.isLand(d)) return 'sea';
    const lot = w.lotAt(d, 0);
    if (lot) return 'lot:' + (lot.use ?? '?');
    if (city && city.covers(d)) return city.field(d) < 0.04 ? 'kerb/pavement' : 'carriageway';
    const lf = w.landforms.find((l) => l !== city && l.covers?.(d));
    return lf ? 'landform:' + (lf.kind ?? lf.name ?? '?') : 'ground';
  };
  /** Metres clear ahead along the heading (kerb, lot or sea) up to `most`, and what stops it. */
  const ahead = (d, h, most = 30) => {
    for (let m = 1; m <= most; m++) {
      const x = what(move(d, h, m));
      if (x !== 'carriageway' && x !== 'ground' && !x.startsWith('landform')) return { metres: m - 1, hits: x };
    }
    return { metres: most, hits: null };
  };
  /** A compass word for a direction on the planet: north/south by latitude, east/west by longitude, in degrees. */
  const place = (d) => {
    const lat = Math.asin(Math.max(-1, Math.min(1, d[1]))) * 180 / Math.PI;
    const lon = Math.atan2(d[0], d[2]) * 180 / Math.PI;
    return `${Math.abs(lat).toFixed(0)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(0)}°${lon >= 0 ? 'E' : 'W'}`;
  };
  const streets = w.streets.map((s) => {
    const pts = [];
    for (let i = 0; i < s.line.length; i += 3) pts.push([s.line[i], s.line[i + 1], s.line[i + 2]]);
    return { id: s.id, cls: s.cls, role: s.role, name: s.name, pts };
  });
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const P = { w, R, dot, norm, move, tangent, what, ahead, place, streets, cur: null };
  /** Moves a centre line onto its right-hand lane: per point the offset right (0 to 5 m) farthest from a kerb, smoothed. */
  P.lane = (line) => {
    if (!city || line.length < 2) return line;
    const offs = line.map((p, i) => {
      const q = line[Math.min(i + 1, line.length - 1)], r0 = line[Math.max(i - 1, 0)];
      const h = P.tangent(p, q.map((x, k) => x - r0[k] + p[k]));
      const right = norm([h[1] * p[2] - h[2] * p[1], h[2] * p[0] - h[0] * p[2], h[0] * p[1] - h[1] * p[0]]);
      let best = 0, bf = -1;
      for (let o = 0; o <= 5; o += 0.5) { const e = move(p, right, o); const f = city.covers(e) && !w.lotAt(e, 0) ? Math.min(city.field(e), 3) : -1; if (f > bf + 0.05) { bf = f; best = o; } }
      return { right, best };
    });
    for (let i = 0; i < line.length; i++) {
      let sum = 0, n = 0;
      for (let j = Math.max(0, i - 3); j <= Math.min(line.length - 1, i + 3); j++) { sum += offs[j].best; n++; }
      line[i] = move(line[i], offs[i].right, sum / n);
    }
    return line;
  };
  /** Picks a street to ride from here: a knot within 25 m, the way that agrees with the heading, a long way left. */
  P.pick = (avoid) => {
    const d = D.dir();
    const h = D.heading();
    const opts = [];
    for (const s of streets) {
      let bi = -1, bd = -2;
      for (let i = 0; i < s.pts.length; i++) { const x = dot(s.pts[i], d); if (x > bd) { bd = x; bi = i; } }
      const away = Math.acos(Math.min(1, bd)) * R;
      if (away > 25) continue;
      if (what(s.pts[bi]) !== 'carriageway' && s.cls !== 'boulevard') continue;
      for (const sg of [1, -1]) {
        const j = bi + sg * 3;
        if (j < 0 || j >= s.pts.length) continue;
        const along = dot(tangent(d, s.pts[j]), h);
        const left = (sg > 0 ? s.pts.length - 1 - bi : bi) * 2;
        if (left < 12) continue;
        let score = Math.min(left, 60) / 60 + along * 1.2 + rnd() * 0.6 - Math.max(0, away - 3) * 0.3;
        if (avoid != null && s.id === avoid) score -= 1.5;
        opts.push({ s, bi, sg, score, away });
      }
    }
    if (!opts.length) {
      // Off the streets (on the Loop in the wild): ride the Loop the way the board faces, 80 m on.
      const L = w.loop;
      if (!L) return null;
      const k = (i) => { const j = ((i % L.n) + L.n) % L.n; return [L.dirs[3 * j], L.dirs[3 * j + 1], L.dirs[3 * j + 2]]; };
      let bi = 0, bd = -2;
      for (let i = 0; i < L.n; i++) { const x = dot(k(i), d); if (x > bd) { bd = x; bi = i; } }
      if (Math.acos(Math.min(1, bd)) * R > 10) return null;
      const sg = dot(tangent(d, k(bi + 4)), h) >= 0 ? 1 : -1;
      const line = [];
      let m = 0;
      for (let i = bi; m < 80; i += sg) { line.push(k(i)); if (line.length > 1) m += Math.acos(Math.min(1, dot(line.at(-1), line.at(-2)))) * R; }
      P.cur = { id: -1, name: 'the Loop', cls: 'loop', len: m };
      D.follow({ line, closed: false, ahead: 6, speed: 7.5 });
      return P.cur;
    }
    opts.sort((a, b) => b.score - a.score);
    const o = opts[0];
    const line = [];
    for (let i = o.bi; i >= 0 && i < o.s.pts.length; i += o.sg) line.push(o.s.pts[i]);
    P.lane(line);
    if (o.away > 3) line.unshift(d);
    P.cur = { id: o.s.id, name: o.s.name, cls: o.s.cls, len: (line.length - 1) * 2 };
    D.follow({ line, closed: false, ahead: 6, speed: 7.5 });
    return P.cur;
  };
  window.__P = P;
  return { R, streets: streets.length, lots: w.lots.length, loopTown: w.loopTown, loopN: w.loop?.n, loopLen: w.loop?.length };
});
