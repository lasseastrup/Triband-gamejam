// The HUD's demo page (dev/hud.html): every scene at three sizes (1280 × 720, a phone in landscape 844 × 390 and in
// portrait 390 × 844), with no console errors, nothing outside the viewport, no overlap between the widgets that must
// not overlap (nor with the touch controls, nor anything to read under the stick's thumb), and the demo round run to
// its end. Screenshots: tmp/smoke/hud/<scene>-<size>.png.
//
// Runs as a page of `npm run smoke` (tools/smoke/pages.mjs), or on its own: `node tools/smoke/hud.mjs` (it then
// starts its own Vite server and Chrome).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checks, OUT, shoot, waitFor } from './lib.mjs';

const DIR = join(OUT, 'hud');
const SIZES = [
  { name: 'desktop', options: { viewport: { width: 1280, height: 720 } } },
  { name: 'phone', options: { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } },
  { name: 'portrait', options: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } },
];

/** What each scene must show (read back through `__hud.state()`); a string is the problem. */
const EXPECT = {
  title: (s) => s.title.shown || 'title not shown',
  'title-solo': (s) => (s.title.shown && s.title.solo) || 'solo title not shown',
  waiting: (s) => s.countdown.mode === 'waiting' || `countdown mode ${s.countdown.mode}`,
  countdown: (s) => /\d/.test(s.countdown.text) || `countdown shows "${s.countdown.text}"`,
  go: (s) => s.countdown.text.includes('GO') || `no GO: "${s.countdown.text}"`,
  combo: (s) => (s.combo.phase === 'live' && s.combo.text.includes('Kickflip') && s.combo.mult === '×5') || `combo ${JSON.stringify(s.combo)}`,
  grind: (s) => (s.combo.phase === 'live' && /Smith Grind\s*1\.7s/.test(s.combo.text)) || `grind ${JSON.stringify(s.combo)}`,
  long: (s) => (s.combo.phase === 'live' && /^\+\d+/.test(s.combo.text) && /Kickflip\d*%?$/.test(s.combo.text)) || `long ${JSON.stringify(s.combo)}`,
  bank: (s) => (s.combo.phase === 'banked' && s.combo.grade === 'GNARLY!' && s.combo.total === '+6,240') || `bank ${JSON.stringify(s.combo)}`,
  'bank-huge': (s) => (s.combo.grade === 'PLANET SHREDDER!' && s.combo.best) || `bank-huge ${JSON.stringify(s.combo)}`,
  bail: (s) => s.combo.phase === 'bailed' || `bail ${s.combo.phase}`,
  levelup: (s) => (s.cards.open && s.cards.state === 'open' && s.cards.cards.length === 3 && s.cards.device !== 'gamepad' && s.cards.hint !== 'Press X, Y or B') || `cards ${JSON.stringify(s.cards)}`,
  'levelup-pad': (s) => (s.cards.open && s.cards.device === 'gamepad' && s.cards.caps.join('') === 'XYB' && s.cards.hint === 'Press X, Y or B') || `pad cards ${JSON.stringify(s.cards)}`,
  'levelup-picked': (s) => (s.cards.taken === 1) || `picked ${JSON.stringify(s.cards)}`,
  'levelup-dead': (s) => (s.cards.open && s.death.shown) || `offer while dead ${JSON.stringify(s.cards)} ${s.death.shown}`,
  hit: (s) => s.health.hp === 28 || `hp ${s.health.hp}`,
  lowhp: (s) => s.health.low || 'not low',
  shield: (s) => s.health.shield > 0 || 'no shield',
  death: (s) => (s.death.shown && s.death.text.includes('Ada')) || `death ${JSON.stringify(s.death)}`,
  last10: (s) => /^\d\.\d$/.test(s.board.clock) || `clock ${s.board.clock}`,
  results: (s) => (s.results.shown && s.results.rows === 12 && s.results.winner.includes('WINS')) || `results ${JSON.stringify(s.results)}`,
  pause: (s) => (s.paused.shown && s.paused.unlocked >= 10) || `pause ${JSON.stringify(s.paused)}`,
  labels: (s) => (s.labels.tags >= 6 && s.labels.numbers >= 5) || `labels ${JSON.stringify(s.labels)}`,
  feed: (s) => (s.feed.length >= 5) || `feed ${s.feed.length}`,
  offline: (s) => s.notices.link === 'reconnecting' || `link ${s.notices.link}`,
  stress: (s) => (s.combo.phase === 'live' && s.board.score.startsWith('1,2') && s.board.score.length === 9) || `stress ${JSON.stringify(s.board)}`,
  'stress-results': (s) => (s.results.rows === 16) || `stress results ${s.results.rows}`,
  empty: (s) => s.results.winner === 'NOBODY SKATED' || `empty ${s.results.winner}`,
};

/** Groups of widgets that must not overlap one another (selectors of their visible parts). */
const GROUPS = {
  xp: ['.sp-xp'],
  board: ['.sp-clock', '.sp-score', '.sp-top-row'],
  pause: ['.sp-pausebtn'],
  feed: ['.sp-feed-line'],
  health: ['.sp-hp'],
  combo: ['.sp-combo-tricks', '.sp-combo-score', '.sp-combo-link', '.sp-combo-total', '.sp-combo-grade', '.sp-combo-best', '.sp-combo-bail'],
  cards: ['.sp-cards-head', '.sp-card', '.sp-cards-hint span'],
  notices: ['.sp-note', '.sp-link'],
  death: ['.sp-death'],
  countdown: ['.sp-count-label', '.sp-count-big', '.sp-count-sub'],
  touch: ['.touch-action'],
};
/** Things to read during play: never under the stick's thumb. */
const READ = ['combo', 'health', 'board', 'cards', 'death', 'countdown', 'xp'];

/** Runs in the page: what is visible, where, and what breaks the rules. */
function inspect({ groups, read, settled = false }) {
  const w = innerWidth;
  const h = innerHeight;
  const problems = [];
  // Mid-animation (a slam, a shake, a slide-in) a box may pass an edge for a moment; sampling a running game skips those.
  const moving = (el) => {
    for (let a = el; a; a = a.parentElement) if (a.getAnimations().some((x) => x.playState === 'running')) return true;
    return false;
  };
  const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && Number(getComputedStyle(el).opacity) > 0.05 && !(settled && moving(el));
  // What can be seen of an element: its box cut by every clipping ancestor (overflow other than visible).
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    let x0 = r.left, y0 = r.top, x1 = r.right, y1 = r.bottom;
    for (let a = el.parentElement; a && !a.matches('.sp-hud, .sp-menus, body'); a = a.parentElement) {
      if (getComputedStyle(a).overflow === 'visible') continue;
      const c = a.getBoundingClientRect();
      x0 = Math.max(x0, c.left);
      y0 = Math.max(y0, c.top);
      x1 = Math.min(x1, c.right);
      y1 = Math.min(y1, c.bottom);
    }
    return { x0, y0, x1, y1, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  };
  // Nothing of the HUD outside the viewport (the world labels are placed by the game; scrolling menus scroll).
  const inScroller = (el) => el.closest('.sp-title, .sp-pause, .sp-results');
  for (const el of document.querySelectorAll('.sp-hud *, .sp-menus > *')) {
    if (el.closest('.sp-labels') || el.closest('.sp-fly') || !visible(el)) continue;
    const r = rect(el);
    if (r.w === 0 || r.h === 0) continue;
    const scroll = inScroller(el);
    const out = r.x0 < -1 || r.x1 > w + 1 || (!scroll && (r.y0 < -1 || r.y1 > h + 1));
    if (out) problems.push(`outside the viewport: ${el.className || el.tagName} [${Math.round(r.x0)},${Math.round(r.y0)} → ${Math.round(r.x1)},${Math.round(r.y1)}]`);
  }
  for (const s of document.querySelectorAll('.sp-title, .sp-pause, .sp-results, .sp-results-table')) {
    if (visible(s) && s.scrollWidth > s.clientWidth + 1) problems.push(`scrolls sideways: ${s.className}`);
  }
  // Group rectangles.
  const boxes = {};
  for (const [g, sels] of Object.entries(groups)) {
    boxes[g] = [];
    for (const sel of sels) for (const el of document.querySelectorAll(sel)) if (visible(el)) boxes[g].push({ r: rect(el), sel });
  }
  const hit = (a, b) => a.x0 < b.x1 - 1 && b.x0 < a.x1 - 1 && a.y0 < b.y1 - 1 && b.y0 < a.y1 - 1;
  const names = Object.keys(boxes);
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      for (const a of boxes[names[i]]) {
        for (const b of boxes[names[j]]) {
          if (hit(a.r, b.r)) problems.push(`overlap: ${a.sel} (${names[i]}) and ${b.sel} (${names[j]})`);
        }
      }
    }
  }
  // The stick's thumb: on a touch screen, the lower part of the left side (where a thumb rests to steer).
  if (document.querySelector('.sp-hud.sp-touch')) {
    const thumb = w > h ? { x0: 0, y0: h * 0.55, x1: w * 0.22, y1: h } : { x0: 0, y0: h * 0.7, x1: w * 0.45, y1: h };
    for (const g of read) for (const b of boxes[g]) if (hit(b.r, thumb)) problems.push(`under the thumb: ${b.sel} (${g})`);
  }
  // The AUTO stamp (the card taken when time runs out) is seen whole: inside the screen and on top at every corner.
  for (const stamp of document.querySelectorAll('.sp-card-auto')) {
    if (!visible(stamp) || stamp.closest('.sp-taken')) continue;
    const r = stamp.getBoundingClientRect();
    // Hit testing skips pointer-events: none; the stamp takes part for the moment of the test.
    const was = stamp.style.pointerEvents;
    stamp.style.pointerEvents = 'auto';
    // The stamp is tilted, so its bounding box's corners are outside it: test points well inside its own box.
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const dx = stamp.offsetWidth * 0.36;
    const dy = stamp.offsetHeight * 0.26;
    const pts = [[cx - dx, cy - dy], [cx + dx, cy - dy], [cx - dx, cy + dy], [cx + dx, cy + dy], [cx, cy]];
    // Card outlines are box-shadow rings, which hit testing does not see: a card that paints above the stamp's own card
    // also covers the ring around it (8 px).
    const own = stamp.closest('.sp-card');
    const z = (el) => Number(getComputedStyle(el).zIndex) || 0;
    const cards = [...document.querySelectorAll('.sp-card')];
    const above = cards.filter((c) => c !== own && visible(c) && (z(c) > z(own) || (z(c) === z(own) && cards.indexOf(c) > cards.indexOf(own))));
    const hidden = pts.filter(([x, y]) => {
      const top = document.elementFromPoint(x, y);
      const ringed = above.some((c) => {
        const b = c.getBoundingClientRect();
        return x > b.left - 8 && x < b.right + 8 && y > b.top - 8 && y < b.bottom + 8;
      });
      return ringed || x < 0 || y < 0 || x > w || y > h || !top || !(top === stamp || stamp.contains(top));
    });
    stamp.style.pointerEvents = was;
    if (hidden.length) problems.push(`the AUTO stamp is covered or cut at ${hidden.length} of 5 points`);
  }
  const injected = document.querySelector('.sp-hud img, .sp-menus img, .sp-hud script');
  if (injected) problems.push('an element was injected from a name');
  return problems;
}

async function scenePass(c, browser, base, size, scenes) {
  for (const scene of scenes) {
    const context = await browser.newContext(size.options);
    const page = await context.newPage();
    const problems = [];
    page.on('console', (m) => m.type() === 'error' && problems.push(`console error: ${m.text()}`));
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    try {
      await page.goto(`${base}dev/hud.html?scene=${scene}`, { waitUntil: 'load' });
      if (!(await waitFor(page, () => !!window.__hud, null, 20000))) {
        c.fail(`${scene} @ ${size.name}: window.__hud never appeared`);
        continue;
      }
      // Re-run the scene now that fonts and layout have settled, then wait for its moment.
      const settle = await page.evaluate((n) => window.__hud.scene(n), scene);
      await page.waitForTimeout(settle);
      const state = await page.evaluate(() => window.__hud.state());
      const expect = EXPECT[scene]?.(state);
      const issues = await page.evaluate(inspect, { groups: GROUPS, read: READ });
      await shoot(page, join('hud', `${scene}-${size.name}.png`));
      const all = [...problems, ...issues, ...(typeof expect === 'string' ? [expect] : [])];
      if (all.length === 0) c.pass(`${scene} @ ${size.name}`);
      for (const p of all) c.fail(`${scene} @ ${size.name}: ${p}`);
      if (scene === 'title') {
        const help = await titleHelp(page, size);
        if (help.problems.length === 0) c.pass(`title @ ${size.name}: How to play opens (${help.how}), reads "${help.read}", closes (${help.closed})`);
        for (const p of help.problems) c.fail(`title @ ${size.name}: How to play: ${p}`);
      }
    } finally {
      await context.close();
    }
  }
}

/**
 * The title's How to play: closed at first; its button (a click, a tap on a touch screen) opens the panel, a control is
 * read from it, the layout rules hold with it open (tmp/smoke/hud/title-help-<size>.png), and it closes: Esc on a
 * desktop, its close button by a tap on a phone.
 */
async function titleHelp(page, size) {
  const problems = [];
  const touch = !!size.options.hasTouch;
  const help = () => page.evaluate(() => window.__hud.state().title.help);
  if (await help()) problems.push('open before its button was pressed');
  if (touch) await page.tap('.sp-title-howto');
  else await page.click('.sp-title-howto');
  await page.waitForTimeout(400);
  if (!(await help())) problems.push('its button did not open it');
  const read = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.sp-title-help .sp-ctl-row')].find((r) => r.textContent.includes('Crouch'));
    return row && row.checkVisibility() ? row.innerText.replace(/\s+/g, ' ').trim() : null;
  });
  if (!read) problems.push('no Crouch row to read in the open panel');
  problems.push(...(await page.evaluate(inspect, { groups: GROUPS, read: READ })));
  await shoot(page, join('hud', `title-help-${size.name}.png`));
  if (touch) await page.tap('.sp-title-help-close');
  else await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  if (await help()) problems.push(`still open after ${touch ? 'a tap on its close button' : 'Esc'}`);
  return { problems, read, how: touch ? 'a tap' : 'a click', closed: touch ? 'a tap on Close' : 'Esc' };
}

/** The demo round at speed, sampled: every beat of a round seen, and the layout rules held all the way. */
async function autoplayPass(c, browser, base, size) {
  const context = await browser.newContext(size.options);
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(`console error: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  const seen = new Set();
  const layout = new Set();
  try {
    await page.goto(`${base}dev/hud.html?autoplay=1&speed=4`, { waitUntil: 'load' });
    await waitFor(page, () => !!window.__hud, null, 20000);
    const deadline = Date.now() + 90000;
    let shots = 0;
    for (;;) {
      const s = await page.evaluate(() => window.__hud.state());
      if (s.countdown.mode === 'count') seen.add('countdown');
      if (s.countdown.mode === 'go') seen.add('go');
      if (s.combo.phase === 'live') seen.add('combo');
      if (s.combo.phase === 'banked') seen.add('banked');
      if (s.combo.phase === 'bailed') seen.add('bailed');
      if (s.cards.state === 'open') seen.add('offer');
      if (s.cards.state === 'taken' || (await page.evaluate(() => window.__hud.demo.picks > 0))) seen.add('picked');
      if (s.death.shown) seen.add('death');
      if (s.health.shield > 0 && !s.death.shown) seen.add('shield');
      if (/^\d\.\d$/.test(s.board.clock)) seen.add('last10');
      if (s.results.shown) seen.add('results');
      if (s.notices.link !== 'ok') seen.add('reconnecting');
      for (const p of await page.evaluate(inspect, { groups: GROUPS, read: READ, settled: true })) layout.add(p);
      if (shots < 40 && seen.size > shots / 3) await shoot(page, join('hud', `autoplay-${size.name}-${String(shots++).padStart(2, '0')}.png`));
      if (await page.evaluate(() => window.__hud.done())) break;
      if (Date.now() > deadline) {
        c.fail(`autoplay @ ${size.name}: did not finish in 90 s (room clock ${s.now.toFixed(1)}, phase ${s.phase})`);
        break;
      }
      await page.waitForTimeout(120);
    }
    const want = ['countdown', 'go', 'combo', 'banked', 'bailed', 'offer', 'picked', 'death', 'shield', 'last10', 'results', 'reconnecting'];
    const missing = want.filter((x) => !seen.has(x));
    if (missing.length) c.fail(`autoplay @ ${size.name}: never saw ${missing.join(', ')}`);
    else c.pass(`autoplay @ ${size.name}: the demo round ran to its end (${want.join(', ')})`);
    for (const p of [...problems, ...layout]) c.fail(`autoplay @ ${size.name}: ${p}`);
  } finally {
    await context.close();
  }
}

/** Every scene one after another in one page, and the feed thrown at it in odd orders and sizes. */
async function robustnessPass(c, browser, base) {
  const context = await browser.newContext(SIZES[0].options);
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(`console error: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  try {
    await page.goto(`${base}dev/hud.html?scene=play`, { waitUntil: 'load' });
    await waitFor(page, () => !!window.__hud, null, 20000);
    const scenes = await page.evaluate(() => window.__hud.scenes);
    for (const s of scenes) {
      await page.evaluate((n) => window.__hud.scene(n), s);
      await page.waitForTimeout(60);
    }
    const result = await page.evaluate(async () => {
      const { hud, demo } = window.__hud;
      const out = [];
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      window.__hud.scene('play');
      // An offer, then results while it is open: the offer goes.
      hud.offer({ t: 'offer', n: 50, cards: [['s-hp', 2], ['t-laser', 1], ['b-ice', 1]], until: demo.clock + 6 });
      await wait(50);
      hud.setRound({ ...demo.round, phase: 'results', endsAt: demo.clock + 10 }, demo.rows());
      await wait(50);
      let st = hud.snapshot();
      if (st.cards.open) out.push('the offer stayed open over the results');
      if (!st.results.shown) out.push('no results');
      // Back to playing; a three-level jump rolls over three times.
      hud.setRound({ ...demo.round, phase: 'playing', endsAt: demo.clock + 100 });
      hud.setMe({ ...demo.me, level: 2, xp: 0, xpNext: 900 });
      await wait(30);
      hud.setMe({ ...demo.me, level: 5, xp: 100, xpNext: 1650 });
      await wait(1600);
      st = hud.snapshot();
      if (st.xp.level !== 5) out.push(`xp shows level ${st.xp.level} after a jump to 5`);
      // A bank and a bail with nothing going, a picked for an offer never seen, a hit while dead.
      hud.comboBailed();
      hud.picked({ t: 'picked', id: 'you', card: 'nope', level: 1 });
      hud.setMe({ ...demo.me, alive: false, hp: 0, respawnIn: 3 });
      hud.hits([[1, 'you', 10, 0, 'b0']]);
      hud.setMe({ ...demo.me, alive: true });
      hud.comboBanked(0);
      hud.setScores([]);
      hud.setPlayers([]);
      // Garbage numbers do not throw.
      hud.tag('z', '', NaN, NaN, NaN);
      hud.damageNumber(10, 10, -5);
      hud.update(NaN);
      return out;
    });
    for (const p of result) c.fail(`robustness: ${p}`);
    // A rotation in the middle of a bank.
    await page.evaluate(() => window.__hud.scene('bank-huge'));
    await page.waitForTimeout(150);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(800);
    const issues = await page.evaluate(inspect, { groups: GROUPS, read: READ });
    for (const p of [...problems, ...issues]) c.fail(`robustness: ${p}`);
    if (!result.length && !problems.length && !issues.length) c.pass('robustness: every scene in one page, odd feeds, a rotation mid-bank');
  } finally {
    await context.close();
  }
}

async function run({ browser, base }) {
  const label = 'hud';
  const c = checks(label);
  console.log(`\n${label}  ${base}dev/hud.html`);
  mkdirSync(DIR, { recursive: true });
  const probe = await browser.newContext();
  const p = await probe.newPage();
  await p.goto(`${base}dev/hud.html?scene=play`, { waitUntil: 'load' });
  await waitFor(p, () => !!window.__hud, null, 30000);
  const scenes = await p.evaluate(() => window.__hud?.scenes ?? []);
  await probe.close();
  if (!scenes.length) return c.fail('window.__hud never appeared');
  for (const size of SIZES) await scenePass(c, browser, base, size, scenes);
  await robustnessPass(c, browser, base);
  await autoplayPass(c, browser, base, SIZES[0]);
  await autoplayPass(c, browser, base, SIZES[1]);
  console.log(`  screenshots: tmp/smoke/hud/`);
}

export default { name: 'hud', run };

// On its own: `node tools/smoke/hud.mjs [--headed] [--scene=a,b | --autoplay]`.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { chromium } = await import('playwright-core');
  const { createServer } = await import('vite');
  const { existsSync } = await import('node:fs');
  const { ROOT, failures } = await import('./lib.mjs');
  const chrome = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((x) => existsSync(x));
  // The first free port of 5260..5279.
  let server = null;
  let port = 5260;
  for (; port < 5280 && !server; port++) {
    const s = await createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), logLevel: 'error', clearScreen: false, server: { port, strictPort: true, host: '127.0.0.1', hmr: false, watch: null } });
    try {
      await s.listen();
      server = s;
    } catch {
      await s.close();
    }
  }
  if (!server) throw new Error('no free port in 5260..5279');
  port--;
  const browser = await chromium.launch({ executablePath: chrome, headless: !process.argv.includes('--headed') });
  const only = process.argv.find((a) => a.startsWith('--scene='))?.slice(8).split(',');
  try {
    if (process.argv.includes('--autoplay')) {
      mkdirSync(DIR, { recursive: true });
      const c = checks('hud');
      await autoplayPass(c, browser, `http://127.0.0.1:${port}/`, SIZES[0]);
    } else if (only) {
      mkdirSync(DIR, { recursive: true });
      const c = checks('hud');
      for (const size of SIZES) await scenePass(c, browser, `http://127.0.0.1:${port}/`, size, only);
    } else {
      await run({ browser, base: `http://127.0.0.1:${port}/` });
    }
  } finally {
    await browser.close();
    await server.close();
  }
  if (failures.length) {
    console.log(`\nhud FAILED (${failures.length})`);
    process.exit(1);
  }
  console.log('\nhud passed');
  process.exit(0);
}
