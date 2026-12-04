import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../math';
import { buildGameWorld } from './index';
import type { CityGround } from './landforms';

/**
 * The Loop's line through town (`keepOnStreet` in landforms/cityLoop.ts): 1.5 m off every kerb, island and median
 * (the main street's carriageway is 3.3 m wide at least, so it has room on both sides everywhere), never over a kerb
 * onto a block or into another street, and no tighter than the street makes it. Seed 22 is the play-test's (it ran
 * 0.6 m off a corner island), 38 and 35 had the worst kinks (1.2 and 2.7 m), 7 an ordinary town. Where the main
 * line turns round a block's nose from a boulevard onto the Ring (38, 35), lanes 3.5 m wide on both sides of the
 * nose leave no 8 m arc 1.5 m off it: there the least radius is the nose's own plus about two metres, and the
 * clearance wins. Measured: 7 14.0 m, 22 13.9 m, 35 3.8 m, 38 3.6 m; the rule is 8 m in town, 3.5 m at such a nose.
 */
const LEAST_RADIUS: Record<number, number> = { 7: 8, 22: 8, 35: 3.5, 38: 3.5 };

describe.each([7, 22, 35, 38])('the town line of seed %i', (seed) => {
  it('keeps 1.5 m off the kerbs, stays on its carriageway, holds the gates and turns no tighter than it must', () => {
    const w = buildGameWorld(seed, { terraform: true });
    const c = w.cityGround as CityGround;
    const L = w.loop!;
    const n = w.loopTown;
    const R = w.radius;
    const k = (i: number): Vec3 => L.knot(i);
    // Clearance at every knot.
    let least = Infinity;
    for (let i = 0; i < n; i++) least = Math.min(least, c.field(k(i)));
    expect(least).toBeGreaterThanOrEqual(1.5);
    // On the carriageway all the way (the field is positive there only): every ten centimetres between knots.
    const off: string[] = [];
    for (let i = 0; i + 1 < n; i++) {
      const a = k(i);
      const b = k(i + 1);
      for (let t = 0; t < 5; t++) {
        const s = t / 5;
        const p = [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];
        const l = Math.hypot(p[0], p[1], p[2]);
        const f = c.field([p[0] / l, p[1] / l, p[2] / l]);
        if (f <= 0) off.push(`knot ${i} + ${s}: field ${f.toFixed(2)}`);
      }
    }
    expect(off.slice(0, 5)).toEqual([]);
    // The gates: the line's ends are the plan's main line's.
    const ml = w.city!.mainLine;
    const m = ml.length;
    const gap = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * R;
    expect(gap(k(0), [ml[0], ml[1], ml[2]])).toBeLessThan(0.01);
    expect(gap(k(n - 1), [ml[m - 3], ml[m - 2], ml[m - 1]])).toBeLessThan(0.01);
    // The least radius, over three knots (1.5 m) each side.
    let rmin = Infinity;
    for (let i = 3; i + 3 < n; i++) {
      const A = k(i - 3);
      const B = k(i);
      const C = k(i + 3);
      const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
      const v = [C[0] - B[0], C[1] - B[1], C[2] - B[2]];
      const lu = Math.hypot(u[0], u[1], u[2]);
      const lv = Math.hypot(v[0], v[1], v[2]);
      const turn = Math.acos(Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (lu * lv)));
      rmin = Math.min(rmin, (((lu + lv) / 2) * R) / Math.max(turn, 1e-9));
    }
    expect(rmin).toBeGreaterThanOrEqual(LEAST_RADIUS[seed]);
  }, 120000);
});
