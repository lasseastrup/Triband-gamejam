// `node tools/icons.mjs`: the home-screen icons, drawn from public/favicon.svg into public/icons/. Run it again after
// changing the favicon. The page links them (index.html: the manifest and the apple-touch-icon).
//
// Each icon is the favicon's drawing on the page's own dark (its theme-color), centred. A maskable icon is cropped by
// the phone to a circle or a rounded square, so its drawing keeps inside the middle 80 % circle.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'public', 'icons');
const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
].find((p) => existsSync(p));
/** The page's theme-color (index.html). */
const BACKGROUND = '#04050b';
/** Where the favicon's drawing lies in its 64-unit box: the planet, and the board over it. */
const ART = { x: 10, y: 8, w: 44, h: 50 };
/** `fill`: the drawing's height as a share of the icon; 'safe': inside the maskable icon's middle 80 % circle. */
const ICONS = [
  { file: 'icon-192.png', size: 192, fill: 0.72 },
  { file: 'icon-512.png', size: 512, fill: 0.72 },
  { file: 'apple-touch-icon.png', size: 180, fill: 0.72 },
  { file: 'maskable-512.png', size: 512, fill: 'safe' },
];

if (!CHROME) throw new Error('no Chrome or Edge found to draw the icons with');
const svg = readFileSync(join(ROOT, 'public', 'favicon.svg'), 'utf8');
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage();
  mkdirSync(OUT, { recursive: true });
  for (const icon of ICONS) {
    const png = await page.evaluate(
      async ({ svg, icon, art, background }) => {
        const img = new Image();
        img.src = `data:image/svg+xml;base64,${btoa(svg)}`;
        await img.decode();
        const { size } = icon;
        const scale = icon.fill === 'safe' ? (0.4 * size) / Math.hypot(art.w / 2, art.h / 2) : (icon.fill * size) / art.h;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, size, size);
        const x = size / 2 - (art.x + art.w / 2) * scale;
        const y = size / 2 - (art.y + art.h / 2) * scale;
        ctx.drawImage(img, x, y, 64 * scale, 64 * scale);
        return canvas.toDataURL('image/png').split(',')[1];
      },
      { svg, icon, art: ART, background: BACKGROUND },
    );
    writeFileSync(join(OUT, icon.file), Buffer.from(png, 'base64'));
    console.log(`public/icons/${icon.file}  ${icon.size}x${icon.size}`);
  }
} finally {
  await browser.close();
}
