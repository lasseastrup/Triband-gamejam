#!/usr/bin/env node
// The smoke test: opens the game's pages in a real browser and checks they run.
//
//   npm run smoke                  Vite's dev server on a free port, headless Chrome (Edge if there is no Chrome)
//   npm run smoke -- --dist        the built dist/ instead, served from a sub-folder (/Triband-gamejam/) as GitHub
//                                  Pages serves it (run `npm run build` first)
//   npm run smoke -- --headed      a visible browser window
//   npm run smoke -- --browser=edge
//   npm run smoke -- --gl=software  WebGL by SwiftShader even when the GPU works (what a machine without one gets)
//
// Fails on console errors, page errors and failed requests. Checks: the title page reaches `phase: 'title'` and draws
// a planet; in the yard, pushing forward for 2 s goes faster than 2 m/s, and holding then releasing the action button
// ollies, leaves the ground and lands; on an emulated phone, the touch stick pushes and the Action button ollies.
// Screenshots go to tmp/smoke/.
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = join(ROOT, 'tmp', 'smoke');
const SUB_PATH = '/Triband-gamejam/';
const args = new Set(process.argv.slice(2));
const option = (name) => [...args].find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const HEADED = args.has('--headed');
const DIST = args.has('--dist');

const BROWSERS = {
  chrome: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'],
  edge: ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/usr/bin/microsoft-edge'],
};
// WebGL in headless Chrome: the GPU through ANGLE first, SwiftShader (software) if that gives no WebGL 2.
const GL_FLAGS = [
  { name: 'gpu (ANGLE)', args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=default'] },
  { name: 'software (SwiftShader)', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
];

const failures = [];
const log = (...a) => console.log(...a);

function fail(page, what) {
  failures.push(`${page}: ${what}`);
  console.log(`  FAIL ${what}`);
}

function pass(what) {
  console.log(`  ok   ${what}`);
}

// ---- Servers -------------------------------------------------------------------------------------------------------

async function freePort(from) {
  for (let port = from; port < from + 200; port++) {
    const free = await new Promise((done) => {
      const s = createNetServer();
      s.once('error', () => done(false));
      s.listen(port, '127.0.0.1', () => s.close(() => done(true)));
    });
    if (free) return port;
  }
  throw new Error(`no free port from ${from}`);
}

async function startVite(port) {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: ROOT,
    configFile: join(ROOT, 'vite.config.ts'),
    // The browser's console comes back through Vite at warn level (shader compiler notes): errors only here.
    logLevel: 'error',
    clearScreen: false,
    server: { port, strictPort: true, host: '127.0.0.1', open: false },
  });
  await server.listen();
  return { base: `http://127.0.0.1:${port}/`, close: () => server.close() };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.fbx': 'application/octet-stream',
  '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };

/** dist/ under SUB_PATH, as a static host serves it; anything outside the sub-path is a 404. */
async function startDist(port) {
  const dist = join(ROOT, 'dist');
  if (!existsSync(join(dist, 'index.html'))) throw new Error('dist/ has no build: run `npm run build` first');
  const server = createHttpServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let path = decodeURIComponent(url.pathname);
    if (!path.startsWith(SUB_PATH)) {
      res.writeHead(404).end('outside the site');
      return;
    }
    path = path.slice(SUB_PATH.length) || 'index.html';
    const file = normalize(join(dist, path));
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  return { base: `http://127.0.0.1:${port}${SUB_PATH}`, close: () => new Promise((done) => server.close(done)) };
}

// ---- The browser ---------------------------------------------------------------------------------------------------

function browserPath() {
  const asked = option('browser');
  const order = asked ? [asked] : ['chrome', 'edge'];
  for (const name of order) {
    const found = (BROWSERS[name] ?? []).find((p) => existsSync(p));
    if (found) return { name, path: found };
  }
  throw new Error(`no ${order.join(' or ')} found (looked in the usual places)`);
}

/** Launches the browser with the first set of flags that gives WebGL 2. */
async function launch() {
  const { name, path } = browserPath();
  const flags = option('gl') === 'software' ? GL_FLAGS.slice(1) : GL_FLAGS;
  for (const gl of flags) {
    const browser = await chromium.launch({ executablePath: path, headless: !HEADED, args: ['--autoplay-policy=no-user-gesture-required', ...gl.args] });
    const page = await browser.newPage();
    const renderer = await page.evaluate(() => {
      const c = document.createElement('canvas').getContext('webgl2');
      if (!c) return null;
      const ext = c.getExtension('WEBGL_debug_renderer_info');
      return ext ? c.getParameter(ext.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER);
    });
    await page.close();
    if (renderer) {
      log(`browser  ${name} ${HEADED ? 'headed' : 'headless'}, WebGL 2 by ${gl.name}: ${renderer}`);
      return browser;
    }
    await browser.close();
  }
  throw new Error(`${name} gives no WebGL 2 headless with any flags tried; run with --headed`);
}

/** A page that records every console error, page error and failed request. */
async function open(browser, url, label, contextOptions = { viewport: { width: 1280, height: 720 } }) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  const problems = [];
  const responses = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console error: ${m.text()}${m.location()?.url ? ` (${m.location().url})` : ''}`);
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.stack ?? e.message}`));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()} (${r.failure()?.errorText})`));
  page.on('response', (r) => {
    responses.push(r);
    if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  log(`\n${label}  ${url}`);
  await page.goto(url, { waitUntil: 'load' });
  return { context, page, problems, responses };
}

async function waitFor(page, what, fn, arg, timeout) {
  try {
    await page.waitForFunction(fn, arg, { timeout, polling: 50 });
    return true;
  } catch {
    return false;
  }
}

const state = (page) => page.evaluate(() => window.__game.state());

/** Waits until the yard's game clock has run `seconds` from now (scripted input runs on that clock). */
async function runGameTime(page, seconds, sample) {
  const start = (await state(page)).time;
  const deadline = Date.now() + 60000 + seconds * 20000;
  for (;;) {
    const s = await state(page);
    sample?.(s);
    if (s.time >= start + seconds) return s;
    if (Date.now() > deadline) throw new Error(`the game clock stalled at ${s.time} s`);
    await page.waitForTimeout(30);
  }
}

// ---- Pixels --------------------------------------------------------------------------------------------------------

/** Decodes an 8-bit RGB or RGBA PNG (what Chrome's screenshots are) into { width, height, channels, data }. */
function decodePng(buf) {
  let pos = 8;
  let width = 0, height = 0, channels = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || (body[9] !== 2 && body[9] !== 6) || body[12] !== 0) throw new Error('unexpected PNG format');
      channels = body[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[y * stride + x - channels] : 0;
      const b = y > 0 ? data[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? data[(y - 1) * stride + x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      data[y * stride + x] = v & 255;
    }
  }
  return { width, height, channels, data };
}

/** How much is drawn in a box of the image (fractions of its size): distinct colours and the brightness spread. */
function pixelStats(png, box = [0.2, 0.3, 0.8, 0.9]) {
  const { width, height, channels, data } = png;
  const colours = new Set();
  let n = 0, sum = 0, sum2 = 0;
  for (let y = Math.floor(box[1] * height); y < box[3] * height; y += 2) {
    for (let x = Math.floor(box[0] * width); x < box[2] * width; x += 2) {
      const i = (y * width + x) * channels;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      colours.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sum += l;
      sum2 += l * l;
      n++;
    }
  }
  const mean = sum / n;
  return { colours: colours.size, mean, spread: Math.sqrt(Math.max(0, sum2 / n - mean * mean)) };
}

async function shoot(page, name) {
  const buf = await page.screenshot({ type: 'png' });
  writeFileSync(join(OUT, name), buf);
  return decodePng(buf);
}

// ---- The checks ----------------------------------------------------------------------------------------------------

async function checkTitle(browser, base) {
  const label = 'title';
  const { context, page, problems } = await open(browser, `${base}?seed=1234`, label);
  try {
    if (!(await waitFor(page, '__game', () => !!window.__game, null, 30000))) return fail(label, 'window.__game never appeared');
    pass('window.__game is there');
    if (!(await waitFor(page, 'title', () => window.__game.state().phase === 'title', null, 120000))) {
      return fail(label, `never reached phase 'title' (state: ${JSON.stringify(await state(page))})`);
    }
    const s = await state(page);
    pass(`phase 'title': seed ${s.world.seed}, radius ${s.world.radiusMetres} m, ${s.quality} quality`);
    if (s.world.seed !== 1234) fail(label, `?seed=1234 gave seed ${s.world.seed}`);
    if (!(s.world.radiusMetres > 20 && s.world.radiusMetres < 400)) fail(label, `radius ${s.world.radiusMetres} m is off`);
    if (s.errors.length) fail(label, `state().errors: ${s.errors.join(' | ')}`);
    await page.waitForTimeout(1500); // the planet fades in
    const stats = pixelStats(await shoot(page, 'title.png'));
    if (stats.colours < 40 || stats.spread < 8) fail(label, `the planet looks blank (${stats.colours} colours, brightness spread ${stats.spread.toFixed(1)})`);
    else pass(`the planet is drawn (${stats.colours} colours, brightness spread ${stats.spread.toFixed(1)}): tmp/smoke/title.png`);
  } finally {
    report(label, problems);
    await context.close();
  }
}

async function checkYard(browser, base) {
  const label = 'yard';
  const { context, page, problems, responses } = await open(browser, `${base}dev/yard.html`, label);
  try {
    if (!(await waitFor(page, '__game', () => !!window.__game, null, 60000))) return fail(label, 'window.__game never appeared');
    pass('window.__game is there');
    // A real key press: it starts the audio (browsers allow sound only after one), so the sounds are fetched too.
    await page.keyboard.press('ShiftLeft');
    // A clear run down the yard's west side, heading north (+Z), away from the pieces.
    await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
    await runGameTime(page, 1.0);
    let s = await state(page);
    if (!s.grounded) fail(label, `the board is not on the ground after being placed (${JSON.stringify(s)})`);
    await shoot(page, 'yard-start.png');

    // Push: the stick forward for 2 s.
    let top = 0;
    await page.evaluate(() => window.__game.input.stick(0, 1, 2));
    s = await runGameTime(page, 2.05, (x) => (top = Math.max(top, x.speed)));
    if (top > 2) pass(`pushing forward for 2 s: ${top.toFixed(2)} m/s at best`);
    else fail(label, `pushing forward for 2 s only reached ${top.toFixed(2)} m/s`);
    await shoot(page, 'yard-push.png');

    // Ollie: crouch for 0.5 s, let go, and watch the board leave the ground and come back.
    const t0 = s.time;
    await page.evaluate(() => window.__game.input.hold('action', 0.5));
    let sawAir = false;
    s = await runGameTime(page, 2.5, (x) => {
      if (x.airborne) sawAir = true;
    });
    const after = s.events.filter((e) => e.t > t0);
    const ollie = after.find((e) => e.type === 'ollie');
    const landed = ollie && after.find((e) => (e.type === 'land' || e.type === 'ollieLanded') && e.t > ollie.t);
    if (ollie) pass(`ollie event at ${ollie.t.toFixed(2)} s`);
    else fail(label, `no ollie event after holding and releasing the action button (events: ${after.map((e) => e.type).join(', ') || 'none'})`);
    if (sawAir || s.lastAirborneAt > t0) pass(`airborne (last at ${s.lastAirborneAt.toFixed(2)} s)`);
    else fail(label, 'never airborne after the ollie');
    if (landed) pass(`landed (${landed.type} at ${landed.t.toFixed(2)} s)`);
    else fail(label, `no landing after the ollie (events: ${after.map((e) => e.type).join(', ')})`);
    if (!s.grounded) fail(label, 'not back on the ground 2.5 s after the ollie');
    if (s.errors.length) fail(label, `state().errors: ${s.errors.join(' | ')}`);
    const stats = pixelStats(await shoot(page, 'yard-ollie.png'), [0.1, 0.1, 0.9, 0.9]);
    if (stats.colours < 30) fail(label, `the yard looks blank (${stats.colours} colours)`);
    else pass(`the yard is drawn (${stats.colours} colours): tmp/smoke/yard-*.png`);

    // The assets came from public/ through the engine's assetUrl.
    const ok = (part) => responses.filter((r) => r.url().includes(part) && r.status() === 200).length;
    const sounds = ok('/models/sfx/');
    if (ok('/models/Skateboard.fbx') && ok('/models/Skatepark.fbx')) pass('models loaded');
    else fail(label, 'the board or park model was not loaded');
    if (sounds >= 20) pass(`${sounds} sounds loaded`);
    else fail(label, `only ${sounds} of 20 sounds loaded`);
  } finally {
    report(label, problems);
    await context.close();
  }
}

/** The yard on a phone: the touch stick pushes, the Action button ollies (touches sent as the browser's own). */
async function checkTouch(browser, base) {
  const label = 'yard (phone)';
  const phone = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
  const { context, page, problems } = await open(browser, `${base}dev/yard.html`, label, phone);
  try {
    if (!(await waitFor(page, '__game', () => !!window.__game, null, 60000))) return fail(label, 'window.__game never appeared');
    await page.evaluate(() => window.__game.place(-1.2, 8.6, 0));
    await runGameTime(page, 0.6);
    const cdp = await context.newCDPSession(page);
    const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    if (!(await page.evaluate(() => !document.querySelector('.touch-action')?.hidden))) fail(label, 'no Action button on a touch screen');
    else pass('the Action button shows');
    // Drag the stick up from a thumb's spot on the left half and hold it there for 2 s of game time.
    await touch('touchStart', [{ x: 200, y: 300, id: 1 }]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: 200, y: 300 - i * 15, id: 1 }]);
    let top = 0;
    await runGameTime(page, 2, (x) => (top = Math.max(top, x.speed)));
    await shoot(page, 'yard-phone.png');
    await touch('touchEnd', []);
    if (top > 2) pass(`the touch stick pushes: ${top.toFixed(2)} m/s at best`);
    else fail(label, `the touch stick only reached ${top.toFixed(2)} m/s`);
    const box = await page.evaluate(() => {
      const r = document.querySelector('.touch-action').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    const t0 = (await state(page)).time;
    await touch('touchStart', [{ x: box.x, y: box.y, id: 2 }]);
    await runGameTime(page, 0.4);
    await touch('touchEnd', []);
    const s = await runGameTime(page, 1.5);
    const types = s.events.filter((e) => e.t > t0).map((e) => e.type);
    if (types.includes('ollie')) pass('the Action button ollies');
    else fail(label, `no ollie from the Action button (events: ${types.join(', ') || 'none'})`);
  } finally {
    report(label, problems);
    await context.close();
  }
}

function report(label, problems) {
  for (const p of problems) fail(label, p);
}

// ---- Main ----------------------------------------------------------------------------------------------------------

mkdirSync(OUT, { recursive: true });
const port = await freePort(5180);
let server = null;
let browser = null;
try {
  server = DIST ? await startDist(port) : await startVite(port);
  log(`serving  ${DIST ? 'dist/' : 'vite dev'} at ${server.base}`);
  browser = await launch();
  await checkTitle(browser, server.base);
  await checkYard(browser, server.base);
  await checkTouch(browser, server.base);
} catch (err) {
  failures.push(`smoke: ${err.stack ?? err}`);
  console.log(`  FAIL ${err.message ?? err}`);
} finally {
  await browser?.close();
  await server?.close();
}
if (failures.length) {
  console.log(`\nsmoke FAILED (${failures.length}):`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('\nsmoke passed');
process.exit(0);
