#!/usr/bin/env node
// The smoke test: opens the game's pages in a real browser and checks they run.
//
//   npm run smoke                  Vite's dev server on a free port, headless Chrome (Edge if there is no Chrome)
//   npm run smoke -- --dist        the built dist/ instead, served from a sub-folder (/Triband-gamejam/) as GitHub
//                                  Pages serves it (run `npm run build` first)
//   npm run smoke -- --headed      a visible browser window
//   npm run smoke -- --browser=edge
//   npm run smoke -- --gl=software  WebGL by SwiftShader even when the GPU works (what a machine without one gets)
//   npm run smoke -- --only=yard,yard-ghosts   only these pages (names in tools/smoke/pages.mjs)
//
// Fails on console errors, page errors and failed requests. Each page's checks are a module in tools/smoke/ (the list
// is tools/smoke/pages.mjs): the title page, the yard (the bear riding: push, ollie, kickflip, grind, fakie, helmet),
// the yard on an emulated phone, and the yard with two remote bears. Screenshots go to tmp/smoke/.
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright-core';
import { failures, log, OUT, ROOT } from './smoke/lib.mjs';
import { PAGES } from './smoke/pages.mjs';

const SUB_PATH = '/Triband-gamejam/';
const args = new Set(process.argv.slice(2));
const option = (name) => [...args].find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const HEADED = args.has('--headed');
const DIST = args.has('--dist');
const ONLY = option('only')?.split(',');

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
    // No hot reload and no file watching: a test page must not reload in the middle of a run because someone (another
    // agent, an editor) saved a file it imports. The run tests the code as it was when the page loaded.
    server: { port, strictPort: true, host: '127.0.0.1', open: false, hmr: false, watch: null },
  });
  await server.listen();
  return { base: `http://127.0.0.1:${port}/`, close: () => server.close() };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.fbx': 'application/octet-stream',
  '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.png': 'image/png', '.wasm': 'application/wasm', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json' };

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

// ---- Main ----------------------------------------------------------------------------------------------------------

mkdirSync(OUT, { recursive: true });
const pages = ONLY ? PAGES.filter((p) => ONLY.includes(p.name)) : PAGES;
if (ONLY && pages.length !== ONLY.length) {
  console.log(`unknown page in --only (pages: ${PAGES.map((p) => p.name).join(', ')})`);
  process.exit(2);
}
const port = await freePort(5180);
let server = null;
let browser = null;
try {
  server = DIST ? await startDist(port) : await startVite(port);
  log(`serving  ${DIST ? 'dist/' : 'vite dev'} at ${server.base}`);
  browser = await launch();
  for (const p of pages) {
    try {
      await p.run({ browser, base: server.base });
    } catch (err) {
      failures.push(`${p.name}: ${err.stack ?? err}`);
      console.log(`  FAIL ${err.message ?? err}`);
    }
  }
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
