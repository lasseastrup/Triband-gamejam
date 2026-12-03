// What every page's smoke checks share: opening a page that records its problems, reading `window.__game`, running
// game time, screenshots and their pixels, and the pass/fail log.
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

export const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
/** Screenshots go here. */
export const OUT = join(ROOT, 'tmp', 'smoke');

export const failures = [];
export const log = (...a) => console.log(...a);

/** The pass/fail lines of one page's checks; `report` fails the page on every problem its page recorded. */
export function checks(label) {
  return {
    pass: (what) => console.log(`  ok   ${what}`),
    fail: (what) => {
      failures.push(`${label}: ${what}`);
      console.log(`  FAIL ${what}`);
    },
    report(problems) {
      for (const p of problems) this.fail(p);
    },
  };
}

/** A page that records every console error, page error and failed request. */
export async function open(browser, url, label, contextOptions = { viewport: { width: 1280, height: 720 } }) {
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

export async function waitFor(page, fn, arg, timeout) {
  try {
    await page.waitForFunction(fn, arg, { timeout, polling: 50 });
    return true;
  } catch {
    return false;
  }
}

export const state = (page) => page.evaluate(() => window.__game.state());

/** Waits until the page's game clock has run `seconds` from now (scripted input runs on that clock). */
export async function runGameTime(page, seconds, sample) {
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

/** Waits until the page has stopped its clock (the yard's `pauseOn`, seen as `state().paused`); that state, or null. */
export async function untilPaused(page, timeout = 10000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const s = await state(page);
    if (s.paused) return s;
    if (Date.now() > deadline) return null;
    await page.waitForTimeout(30);
  }
}

// ---- Pixels --------------------------------------------------------------------------------------------------------

/** Decodes an 8-bit RGB or RGBA PNG (what Chrome's screenshots are) into { width, height, channels, data }. */
export function decodePng(buf) {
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
export function pixelStats(png, box = [0.2, 0.3, 0.8, 0.9]) {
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

/** How many pixels in a box (fractions of the image) pass `test(r, g, b)`. */
export function countPixels(png, test, box = [0, 0, 1, 1]) {
  const { width, height, channels, data } = png;
  let n = 0;
  for (let y = Math.floor(box[1] * height); y < box[3] * height; y++) {
    for (let x = Math.floor(box[0] * width); x < box[2] * width; x++) {
      const i = (y * width + x) * channels;
      if (test(data[i], data[i + 1], data[i + 2])) n++;
    }
  }
  return n;
}

export async function shoot(page, name) {
  const buf = await page.screenshot({ type: 'png' });
  writeFileSync(join(OUT, name), buf);
  return decodePng(buf);
}
