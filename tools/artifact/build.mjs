// `npm run build:artifact`: the game as a Claude artifact, in dist-artifact/.
//
// An artifact is one HTML page with files published beside it. The page is written without <html>, <head> or <body>
// (the artifact wraps it in its own), so this turns the built index.html into such a page: the title, the stylesheet
// inlined, the page's own elements, and the one script loaded from assets/. It then lists every other file with the
// path it must be published at (artifact-files.json), which is what the page fetches by relative address: the script
// finds models/ one folder up from itself, as on any other host.
//
// An artifact serves only some kinds of file. The models are not among them, so the build carries those inside the
// script (packAssets.mjs) and they are not in the list.
//
// `node tools/artifact/build.mjs --serve[=port]` then serves dist-artifact/ the way an artifact frame does (the page
// wrapped in a bare document, a content security policy that allows only the page's own files, no file of a kind an
// artifact does not serve), to try it locally.
import { createServer } from 'node:http';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { isServed, unservedPublicFiles, walk } from './packAssets.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OUT = join(ROOT, 'dist-artifact');
const PAGE = 'page.html';
const LIST = 'artifact-files.json';
/** What an artifact takes: per file, and per publish. */
const LIMITS = { page: 16e6, text: 16e6, binary: 15e6, files: 255, total: 64e6 };
const TEXT = new Set(['.js', '.css', '.json', '.svg', '.html', '.txt', '.csv']);

const attr = (tag, name) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
const clean = (href) => href.replace(/^\.\//, '');

async function makePage() {
  const html = await readFile(join(OUT, 'index.html'), 'utf8');
  const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? 'Shred Planet';
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="[^"]*"[^>]*><\/script>/g)].map((m) => clean(attr(m[0], 'src')));
  const sheets = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map((m) => clean(attr(m[0], 'href')));
  if (scripts.length !== 1) throw new Error(`expected one script in the built page, found ${scripts.length}: ${scripts.join(', ')}`);
  const css = (await Promise.all(sheets.map((s) => readFile(join(OUT, s), 'utf8')))).join('\n');
  // The body as built, without the script tag (it goes last, below) and without what only a real document has.
  const body = (/<body[^>]*>([\s\S]*)<\/body>/.exec(html)?.[1] ?? '')
    .replace(/<script\b[\s\S]*?<\/script>/g, '')
    .replace(/<noscript>[\s\S]*?<\/noscript>/g, '')
    .trim();
  const page = [
    `<title>${title}</title>`,
    '<style>',
    css.trim(),
    '</style>',
    body,
    `<script type="module" src="./${scripts[0]}"></script>`,
    '',
  ].join('\n');
  await writeFile(join(OUT, PAGE), page);
  return { page, sheets };
}

async function listFiles(sheets) {
  const skip = new Set(['index.html', PAGE, LIST, ...sheets]);
  const files = {};
  let total = 0;
  const problems = [];
  for (const path of (await walk(OUT)).sort()) {
    const rel = relative(OUT, path).split(sep).join(posix.sep);
    if (skip.has(rel)) continue;
    const { size } = await stat(path);
    const limit = TEXT.has(extname(rel)) ? LIMITS.text : LIMITS.binary;
    if (!isServed(rel)) problems.push(`${rel} is a kind of file an artifact does not serve`);
    if (size > limit) problems.push(`${rel} is ${(size / 1e6).toFixed(1)} MB, over the ${limit / 1e6} MB an artifact takes`);
    files[rel] = `dist-artifact/${rel}`;
    total += size;
  }
  const count = Object.keys(files).length;
  if (count > LIMITS.files) problems.push(`${count} files, over the ${LIMITS.files} one publish takes`);
  if (total > LIMITS.total) problems.push(`${(total / 1e6).toFixed(1)} MB in all, over the ${LIMITS.total / 1e6} MB one publish takes`);
  await writeFile(join(OUT, LIST), `${JSON.stringify(files, null, 2)}\n`);
  return { files, total, problems };
}

/**
 * What an artifact's frame allows, near enough to try the page against: its own files and nothing else. ARTIFACT_CSP
 * replaces it, to try a stricter one.
 */
const CSP = process.env.ARTIFACT_CSP ?? [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src data: https://fonts.gstatic.com",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
].join('; ');

const TYPES = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm',
};

/** The document an artifact wraps the page in, as read back from a published one (2026-12-03). */
const wrap = (page) =>
  '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<style>:root{color-scheme:light;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}' +
  'html{scroll-padding-top:env(safe-area-inset-top,0px)}body{margin:0;padding:0;font:14px -apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}' +
  'img{max-width:100%}[hidden]:not([hidden=until-found i]){display:none!important}</style></head><body>\n' +
  `${page}\n</body></html>`;

function serve(port) {
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    try {
      if (path === '/' || path === '/index.html') {
        const page = await readFile(join(OUT, PAGE), 'utf8');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP });
        res.end(wrap(page));
        return;
      }
      const file = join(OUT, path);
      if (!file.startsWith(OUT)) throw new Error('outside');
      if (!isServed(file)) throw new Error('a kind of file an artifact does not serve');
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      console.log(`not served: ${path}`);
      res.writeHead(404).end('not found');
    }
  });
  server.listen(port, '127.0.0.1', () => console.log(`serving the artifact page at http://127.0.0.1:${server.address().port}/`));
  return server;
}

const serveArg = process.argv.find((a) => a.startsWith('--serve'));
if (!process.argv.includes('--no-build')) await build({ configFile: join(ROOT, 'vite.artifact.config.ts'), logLevel: 'warn' });
const { page, sheets } = await makePage();
const { files, total, problems } = await listFiles(sheets);
console.log(`${PAGE}: ${(Buffer.byteLength(page) / 1e3).toFixed(0)} kB (the page; ${LIMITS.page / 1e6} MB at most)`);
console.log(`${Object.keys(files).length} files beside it, ${(total / 1e6).toFixed(1)} MB: listed in dist-artifact/${LIST}`);
const packed = await unservedPublicFiles(join(ROOT, 'public'));
if (packed.length) console.log(`inside the script, because an artifact does not serve them as files: ${packed.join(', ')}`);
for (const p of problems) console.error(`problem: ${p}`);
if (problems.length || Buffer.byteLength(page) > LIMITS.page) process.exitCode = 1;
if (serveArg) serve(Number(serveArg.split('=')[1]) || 0);
