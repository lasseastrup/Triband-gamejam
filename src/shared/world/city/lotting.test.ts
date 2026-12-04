import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../math';
import type { BlockDraft } from './blocks';
import { cityChart, chartData } from './chart';
import { segmentsCrossClear, type P } from './geom';
import { lotBlock, type LotContext } from './lotting';

// Machines' maths differ in the last bit; a block's lots must not. Each Math call is nudged by a last bit at random
// (as in plan.test.ts) and the lots must come out the same. The blocks have straight fronts, so the lots of a row
// stand wall to wall on one line, and a whole number of quarter metres long, the boundaries lot placement once hung on.
const NAMES = ['sin', 'cos', 'tan', 'atan2', 'atan', 'asin', 'acos', 'pow', 'exp', 'log', 'hypot', 'sqrt', 'cbrt'] as const;
const buf = new Float64Array(1);
const bits = new BigInt64Array(buf.buffer);
const bump = (x: number, d: number): number => {
  if (!Number.isFinite(x) || x === 0) return x;
  buf[0] = x;
  bits[0] += BigInt(d);
  return buf[0];
};
const M = Math as unknown as Record<string, (...a: number[]) => number>;
const original = Object.fromEntries(NAMES.map((n) => [n, M[n]]));
function nudged<T>(seed: number, run: () => T): T {
  let state = seed >>> 0;
  const rnd = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 4294967296;
  for (const n of NAMES) {
    const f = original[n];
    M[n] = (...a: number[]) => {
      const r = f(...a);
      const u = rnd();
      return u < 0.3 ? bump(r, u < 0.15 ? 1 : -1) : r;
    };
  }
  try {
    return run();
  } finally {
    for (const n of NAMES) M[n] = original[n];
  }
}

describe('lot placement', () => {
  it('does not hang on the last bit', () => {
    let fails = 0;
    let lots = 0;
    for (let i = 0; i < 60; i++) {
      // A four-sided block (corners 86 to 94 degrees, no exact right angle), turned and placed differently each time.
      const ang = 0.1 + i * 0.37;
      const cx = -40 + (i % 7) * 13.3;
      const w = 50 + (i % 5) * 9.7;
      const h = 22 + (i % 3) * 7.1;
      const lotsOf = () => {
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const poly: P[] = [[0, 0], [w, 0], [w + 1.7, h], [0.9, h]].map(([x, z]) => [cx + x * c - z * s, 30 + x * s + z * c]);
        const block: BlockDraft = { poly, roads: [0, 1, 2, 3], pavements: [1, 1, 1, 1], use: 'built', kind: 'downtown', cell: 0, square: false, pocket: false, area: w * h, ring: false };
        const ctx: LotContext = {
          chart: cityChart(chartData([0.3, 0.9, 0.2] as Vec3, 400, 1)),
          level: 400,
          seed: i,
          classes: ['street', 'street', 'street', 'street'],
          districtOf: () => 0,
          ringR: 20,
          mean: 200,
          harbourRoads: new Set(),
          ringRoads: new Set(),
        };
        return lotBlock(ctx, block, 0, 0);
      };
      const a = lotsOf();
      lots += a.length;
      for (let t = 0; t < 4; t++) {
        const b = nudged(1000 + i * 31 + t, lotsOf);
        const same =
          a.length === b.length &&
          a.every((l, k) => l.width === b[k].width && l.depth === b[k].depth && l.use === b[k].use && Math.abs(l.dir[0] - b[k].dir[0]) + Math.abs(l.dir[1] - b[k].dir[1]) + Math.abs(l.dir[2] - b[k].dir[2]) < 1e-9);
        if (!same) fails++;
      }
    }
    expect(lots).toBeGreaterThan(400);
    expect(fails).toBe(0);
  });

  it('takes touching or collinear segments for not crossing', () => {
    // Two fronts on one line, end to end and a hair apart: the last bit of their corners must not make them cross.
    const ux = -0.6038292804006031;
    const uz = 0.7971136682624941;
    const at = (s: number): P => [2.7320014965560513 + ux * s, 0.8969302174357807 + uz * s];
    expect(segmentsCrossClear(at(-5.42), at(0), at(0.02), at(11.34))).toBe(false);
    expect(segmentsCrossClear(at(-5.42), at(0), at(0), at(11.34))).toBe(false);
    expect(segmentsCrossClear(at(-5.42), at(1), at(0), at(11.34))).toBe(false);
    // An end on the other segment touches; a clear crossing crosses.
    expect(segmentsCrossClear([0, 0], [2, 0], [1, 0], [1, 3])).toBe(false);
    expect(segmentsCrossClear([0, 0], [2, 0], [1, -1], [1, 3])).toBe(true);
  });
});
