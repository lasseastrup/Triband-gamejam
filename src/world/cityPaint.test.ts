import { describe, expect, it } from 'vitest';
import { buildGameWorld, type GameWorld } from '../shared/world';
import type { Vec3 } from '../shared/math';
import { cityPaint, LOOP_PAINT } from './cityPaint';

/**
 * The street paint (cityPaint.ts) lies on the street: the Loop's line inside its lane, the lane lines and zebras on
 * the carriageway, every vertex on the ground. Places come from the world (its Loop, its roads), never a seed's numbers.
 */
const SEEDS = [1234, 22, 52];

const unit = (p: number[]): Vec3 => {
  const l = Math.hypot(p[0], p[1], p[2]);
  return [p[0] / l, p[1] / l, p[2] / l];
};

describe.each(SEEDS)('the street paint of seed %i', (seed) => {
  let world: GameWorld;
  const get = () => (world ??= buildGameWorld(seed, { terraform: true }));

  it('lays the Loop line inside its lane through town, and nothing off the carriageway', () => {
    const w = get();
    const g = w.cityGround!;
    const paint = cityPaint(w);
    expect(paint.indices.length).toBeGreaterThan(300);
    const P = paint.positions;
    let worstHeight = 0;
    const offStreet: string[] = [];
    // The Loop's own knots through town: every paint vertex near one is within the line's half width of its lane centre.
    const loop = w.loop!;
    const knots: Vec3[] = [];
    for (let i = 0; i < w.loopTown; i++) knots.push(loop.knot(i));
    let widest = 0;
    for (let v = 0; v < P.length / 3; v++) {
      const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      const d = unit(p);
      worstHeight = Math.max(worstHeight, Math.abs(Math.hypot(p[0], p[1], p[2]) - w.groundRadius(d) - LOOP_PAINT.lift));
      // In the city, on the carriageway; but for the Loop's few metres past each gate, where it runs onto its own poured
      // ribbon (whose ground the paint follows) across the pavement to the outline.
      let pastGate = false;
      let close = -2;
      for (let i = 0; i < loop.n; i++) {
        const k = loop.knot(i);
        const c = k[0] * d[0] + k[1] * d[1] + k[2] * d[2];
        if (c > close) {
          close = c;
          pastGate = i >= w.loopTown;
        }
      }
      if (!pastGate && g.map.boundary(d, { d: 0, shore: false, side: 0 }).d < -1 && g.field(d) <= 0) offStreet.push(`${v} ${g.field(d).toFixed(2)}`);
      // The nearest town knot: how far off the lane's centre line.
      let best = Infinity;
      for (const k of knots) best = Math.min(best, Math.acos(Math.min(1, k[0] * d[0] + k[1] * d[1] + k[2] * d[2])) * w.radius);
      if (best < LOOP_PAINT.half * 1.5) widest = Math.max(widest, best);
    }
    expect(offStreet.slice(0, 5)).toEqual([]);
    // Each vertex sits on the ground plus the lift (to the millimetre).
    expect(worstHeight).toBeLessThan(0.002);
    // The Loop's strip: no wider than its half width (and a little for the knot spacing) from the line it follows.
    expect(widest).toBeLessThanOrEqual(LOOP_PAINT.half + 0.05);
    // The Loop's centre line through town stays more than the line's half width off every kerb, so the line never laps
    // onto one. (Its line is world.loop's, kept on the street by cityLoop.keepOnStreet; seed 22 brings it within half
    // a metre of a kerb at one corner.)
    let nearest = Infinity;
    for (const k of knots) if (g.map.boundary(k, { d: 0, shore: false, side: 0 }).d < -1) nearest = Math.min(nearest, g.field(k));
    expect(nearest).toBeGreaterThan(LOOP_PAINT.half + 0.1);
  }, 120000);
});
