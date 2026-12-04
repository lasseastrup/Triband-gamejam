/**
 * A small software rasteriser for the plan images, so drawing one needs no browser and no new dependency: filled
 * polygons (even-odd, scanline), thick lines, circles and a 5×7 bitmap font that can be turned, drawn at twice the size
 * and box-filtered down for smooth edges, and written as a PNG with node:zlib.
 */
import { deflateSync } from 'node:zlib';

export class Canvas {
  constructor(width, height, ss = 2) {
    this.w = width;
    this.h = height;
    this.ss = ss;
    this.W = width * ss;
    this.H = height * ss;
    this.px = new Uint8ClampedArray(this.W * this.H * 3);
  }

  clear([r, g, b]) {
    for (let i = 0; i < this.px.length; i += 3) {
      this.px[i] = r;
      this.px[i + 1] = g;
      this.px[i + 2] = b;
    }
  }

  /** Fill a polygon given as [[x, y], ...] in output pixels; alpha 0..1. */
  poly(pts, [r, g, b], alpha = 1) {
    if (pts.length < 3) return;
    const s = this.ss;
    const P = pts.map(([x, y]) => [x * s, y * s]);
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const p of P) {
      y0 = Math.min(y0, p[1]);
      y1 = Math.max(y1, p[1]);
    }
    y0 = Math.max(0, Math.ceil(y0 - 0.5));
    y1 = Math.min(this.H - 1, Math.floor(y1 - 0.5));
    const xs = [];
    for (let y = y0; y <= y1; y++) {
      const cy = y + 0.5;
      xs.length = 0;
      for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
        const [xi, yi] = P[i];
        const [xj, yj] = P[j];
        if (yi > cy !== yj > cy) xs.push(xi + ((cy - yi) * (xj - xi)) / (yj - yi));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(0, Math.ceil(xs[k] - 0.5));
        const e = Math.min(this.W - 1, Math.floor(xs[k + 1] - 0.5));
        for (let x = a; x <= e; x++) {
          const o = (y * this.W + x) * 3;
          if (alpha >= 1) {
            this.px[o] = r;
            this.px[o + 1] = g;
            this.px[o + 2] = b;
          } else {
            this.px[o] += (r - this.px[o]) * alpha;
            this.px[o + 1] += (g - this.px[o + 1]) * alpha;
            this.px[o + 2] += (b - this.px[o + 2]) * alpha;
          }
        }
      }
    }
  }

  /** A line of width w (pixels) with round ends. */
  line(ax, ay, bx, by, w, col, alpha = 1) {
    const dx = bx - ax;
    const dy = by - ay;
    const l = Math.hypot(dx, dy) || 1;
    const nx = (-dy / l) * (w / 2);
    const ny = (dx / l) * (w / 2);
    this.poly(
      [
        [ax + nx, ay + ny],
        [bx + nx, by + ny],
        [bx - nx, by - ny],
        [ax - nx, ay - ny],
      ],
      col,
      alpha,
    );
    this.circle(ax, ay, w / 2, col, alpha);
    this.circle(bx, by, w / 2, col, alpha);
  }

  polyline(pts, w, col, alpha = 1, closed = false) {
    for (let i = 0; i + 1 < pts.length; i++) this.line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, col, alpha);
    if (closed && pts.length > 2) this.line(pts[pts.length - 1][0], pts[pts.length - 1][1], pts[0][0], pts[0][1], w, col, alpha);
  }

  /** Thin outline of a polygon. */
  outline(pts, w, col, alpha = 1) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l = Math.hypot(dx, dy) || 1;
      const nx = (-dy / l) * (w / 2);
      const ny = (dx / l) * (w / 2);
      this.poly(
        [
          [a[0] + nx, a[1] + ny],
          [b[0] + nx, b[1] + ny],
          [b[0] - nx, b[1] - ny],
          [a[0] - nx, a[1] - ny],
        ],
        col,
        alpha,
      );
    }
  }

  circle(cx, cy, r, col, alpha = 1) {
    const n = Math.max(8, Math.ceil(r * 2));
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    this.poly(pts, col, alpha);
  }

  /** Text in the 5×7 font, `size` pixels per font pixel, turned by `angle` about its start (x, y is its middle-left). */
  text(str, x, y, size, col, { angle = 0, halo = null, align = 'left' } = {}) {
    const chars = String(str).toUpperCase();
    const adv = 6 * size;
    const width = chars.length * adv - size;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    let ox = align === 'center' ? -width / 2 : align === 'right' ? -width : 0;
    const oy = -3.5 * size;
    const passes = halo ? [[halo, size * 0.9], [col, 0]] : [[col, 0]];
    for (const [colour, grow] of passes) {
      let cx = ox;
      for (const ch of chars) {
        const g = FONT[ch] ?? FONT['?'];
        for (let row = 0; row < 7; row++) {
          for (let k = 0; k < 5; k++) {
            if (!((g[row] >> (4 - k)) & 1)) continue;
            const u0 = cx + k * size - grow;
            const v0 = oy + row * size - grow;
            const u1 = u0 + size + 2 * grow;
            const v1 = v0 + size + 2 * grow;
            const q = [
              [u0, v0],
              [u1, v0],
              [u1, v1],
              [u0, v1],
            ].map(([u, v]) => [x + u * c - v * s, y + u * s + v * c]);
            this.poly(q, colour);
          }
        }
        cx += adv;
      }
    }
    return width;
  }

  textWidth(str, size) {
    return String(str).length * 6 * size - size;
  }

  /** Copy another canvas (same supersampling) in with its top left at (x, y) output pixels. */
  blit(other, x, y) {
    const s = this.ss;
    for (let yy = 0; yy < other.H; yy++) {
      const ty = y * s + yy;
      if (ty < 0 || ty >= this.H) continue;
      for (let xx = 0; xx < other.W; xx++) {
        const tx = x * s + xx;
        if (tx < 0 || tx >= this.W) continue;
        const o = (yy * other.W + xx) * 3;
        const t = (ty * this.W + tx) * 3;
        this.px[t] = other.px[o];
        this.px[t + 1] = other.px[o + 1];
        this.px[t + 2] = other.px[o + 2];
      }
    }
  }

  /** Box-filter down to the output size and encode as PNG. */
  png() {
    const { w, h, ss, W } = this;
    const raw = Buffer.alloc((w * 3 + 1) * h);
    const k = ss * ss;
    for (let y = 0; y < h; y++) {
      raw[y * (w * 3 + 1)] = 0;
      for (let x = 0; x < w; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let dy = 0; dy < ss; dy++) {
          for (let dx = 0; dx < ss; dx++) {
            const o = ((y * ss + dy) * W + x * ss + dx) * 3;
            r += this.px[o];
            g += this.px[o + 1];
            b += this.px[o + 2];
          }
        }
        const o = y * (w * 3 + 1) + 1 + x * 3;
        raw[o] = Math.round(r / k);
        raw[o + 1] = Math.round(g / k);
        raw[o + 2] = Math.round(b / k);
      }
    }
    const chunk = (type, data) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(td) >>> 0);
      return Buffer.concat([len, td, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
  }
}

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}

/** 5×7 glyphs, one number per row, the high bit on the left. */
const G = (...rows) => rows.map((r) => parseInt(r, 2));
const FONT = {
  ' ': G('00000', '00000', '00000', '00000', '00000', '00000', '00000'),
  A: G('01110', '10001', '10001', '11111', '10001', '10001', '10001'),
  B: G('11110', '10001', '10001', '11110', '10001', '10001', '11110'),
  C: G('01110', '10001', '10000', '10000', '10000', '10001', '01110'),
  D: G('11110', '10001', '10001', '10001', '10001', '10001', '11110'),
  E: G('11111', '10000', '10000', '11110', '10000', '10000', '11111'),
  F: G('11111', '10000', '10000', '11110', '10000', '10000', '10000'),
  G: G('01110', '10001', '10000', '10111', '10001', '10001', '01111'),
  H: G('10001', '10001', '10001', '11111', '10001', '10001', '10001'),
  I: G('01110', '00100', '00100', '00100', '00100', '00100', '01110'),
  J: G('00111', '00010', '00010', '00010', '00010', '10010', '01100'),
  K: G('10001', '10010', '10100', '11000', '10100', '10010', '10001'),
  L: G('10000', '10000', '10000', '10000', '10000', '10000', '11111'),
  M: G('10001', '11011', '10101', '10101', '10001', '10001', '10001'),
  N: G('10001', '10001', '11001', '10101', '10011', '10001', '10001'),
  O: G('01110', '10001', '10001', '10001', '10001', '10001', '01110'),
  P: G('11110', '10001', '10001', '11110', '10000', '10000', '10000'),
  Q: G('01110', '10001', '10001', '10001', '10101', '10010', '01101'),
  R: G('11110', '10001', '10001', '11110', '10100', '10010', '10001'),
  S: G('01111', '10000', '10000', '01110', '00001', '00001', '11110'),
  T: G('11111', '00100', '00100', '00100', '00100', '00100', '00100'),
  U: G('10001', '10001', '10001', '10001', '10001', '10001', '01110'),
  V: G('10001', '10001', '10001', '10001', '10001', '01010', '00100'),
  W: G('10001', '10001', '10001', '10101', '10101', '10101', '01010'),
  X: G('10001', '10001', '01010', '00100', '01010', '10001', '10001'),
  Y: G('10001', '10001', '01010', '00100', '00100', '00100', '00100'),
  Z: G('11111', '00001', '00010', '00100', '01000', '10000', '11111'),
  0: G('01110', '10001', '10011', '10101', '11001', '10001', '01110'),
  1: G('00100', '01100', '00100', '00100', '00100', '00100', '01110'),
  2: G('01110', '10001', '00001', '00010', '00100', '01000', '11111'),
  3: G('11111', '00010', '00100', '00010', '00001', '10001', '01110'),
  4: G('00010', '00110', '01010', '10010', '11111', '00010', '00010'),
  5: G('11111', '10000', '11110', '00001', '00001', '10001', '01110'),
  6: G('00110', '01000', '10000', '11110', '10001', '10001', '01110'),
  7: G('11111', '00001', '00010', '00100', '01000', '01000', '01000'),
  8: G('01110', '10001', '10001', '01110', '10001', '10001', '01110'),
  9: G('01110', '10001', '10001', '01111', '00001', '00010', '01100'),
  '.': G('00000', '00000', '00000', '00000', '00000', '01100', '01100'),
  ',': G('00000', '00000', '00000', '00000', '01100', '00100', '01000'),
  ':': G('00000', '01100', '01100', '00000', '01100', '01100', '00000'),
  '-': G('00000', '00000', '00000', '11111', '00000', '00000', '00000'),
  '+': G('00000', '00100', '00100', '11111', '00100', '00100', '00000'),
  '/': G('00001', '00010', '00010', '00100', '01000', '01000', '10000'),
  '%': G('11001', '11010', '00010', '00100', '01000', '01011', '10011'),
  '(': G('00010', '00100', '01000', '01000', '01000', '00100', '00010'),
  ')': G('01000', '00100', '00010', '00010', '00010', '00100', '01000'),
  "'": G('00100', '00100', '01000', '00000', '00000', '00000', '00000'),
  '=': G('00000', '00000', '11111', '00000', '11111', '00000', '00000'),
  '>': G('01000', '00100', '00010', '00001', '00010', '00100', '01000'),
  '<': G('00010', '00100', '01000', '10000', '01000', '00100', '00010'),
  '#': G('01010', '01010', '11111', '01010', '11111', '01010', '01010'),
  '·': G('00000', '00000', '00000', '01100', '01100', '00000', '00000'),
  '²': G('01100', '00010', '00100', '01110', '00000', '00000', '00000'),
  '³': G('01110', '00010', '00110', '00010', '01110', '00000', '00000'),
  '×': G('00000', '10001', '01010', '00100', '01010', '10001', '00000'),
  '?': G('01110', '10001', '00001', '00010', '00100', '00000', '00100'),
};
