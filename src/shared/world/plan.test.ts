import { afterEach, describe, expect, it } from 'vitest';
import { GameWorld, buildGameWorld, siteOf } from './GameWorld';
import { planCity } from './city/sphere';
import { Fingerprint, planLandforms, type LandformPlan, type PlanWorld } from './landforms';
import { worldSpec } from './spec';

/**
 * Two machines must plan the same planet. A phone's browser and the Node server differ in the last bit of Math.sin,
 * atan2, pow and friends; any discrete choice in planning that rests on a float landing exactly on a boundary (a floor
 * of an arc length that is a knot's own, a tie in an argmax) then goes one way on one machine and the other way on the
 * other, and the concrete moves. Here every Math function the planners call is nudged by one unit in the last place,
 * at random, on a third of its calls, and the plan's fingerprint (millimetres) must not change.
 */

/** Tiny and small worlds of every environment (the first twelve seeds, and the test seeds of landforms.test.ts). */
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 22, 52, 1234];
const TRIALS = 3;
/** Seeds whose city plan alone is nudged (the seeds above are nudged whole, the city in them). */
const CITY_SEEDS = [...Array.from({ length: 30 }, (_, i) => i + 11), 53, 115, 131, 166];
const CITY_TRIALS = 2;
const NAMES = ['sin', 'cos', 'tan', 'atan2', 'atan', 'asin', 'acos', 'pow', 'exp', 'log', 'hypot', 'sqrt', 'cbrt'] as const;

const f64 = new Float64Array(1);
const i64 = new BigInt64Array(f64.buffer);
const bump = (x: number, d: number): number => {
  if (!Number.isFinite(x) || x === 0) return x;
  f64[0] = x;
  i64[0] += BigInt(d);
  return f64[0];
};
const M = Math as unknown as Record<string, (...a: number[]) => number>;
const original = Object.fromEntries(NAMES.map((n) => [n, M[n]]));

/** Nudges every Math function by ±1 ulp with probability `p` per call, from a seeded generator. */
function perturb(seed: number, p: number): void {
  let state = seed >>> 0;
  const rnd = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 4294967296;
  for (const n of NAMES) {
    const f = original[n];
    M[n] = (...a: number[]) => {
      const r = f(...a);
      const u = rnd();
      return u < p ? bump(r, u < p / 2 ? 1 : -1) : r;
    };
  }
}
const restore = () => NAMES.forEach((n) => (M[n] = original[n]));

/** The world the planners see (natural ground, the terraformed sea), without pouring it. */
function naturalOf(seed: number): GameWorld {
  return new GameWorld({ ...worldSpec(seed, 0, true), terraform: false });
}

/** What the landforms are planned from: the natural world and its city's plan (planned under the same nudges). */
function planWorldOf(w: GameWorld, seed: number): PlanWorld {
  return { ...(w as unknown as { planWorld(): PlanWorld }).planWorld(), city: planCity(siteOf(w), seed) };
}

/** What a plan hashes to: its landforms, and the Loop's closed line (knots to the millimetre) with its town knots. */
function planPrint(plan: LandformPlan, R: number): number {
  const f = new Fingerprint().landforms(plan.landforms).int(plan.loopTown);
  const loop = plan.loop;
  if (loop) {
    f.int(loop.n);
    for (let i = 0; i < loop.n; i++) {
      const k = loop.knot(i);
      f.mms([k[0] * R, k[1] * R, k[2] * R]);
    }
  }
  return f.value;
}

describe('the plan on another machine', () => {
  afterEach(restore);

  it.each(SEEDS)('seed %i: the same fingerprint (the Loop\'s town line included) with every Math call a last bit off', (seed) => {
    const w = naturalOf(seed);
    const plain = planLandforms(planWorldOf(w, seed), seed);
    const expected = planPrint(plain, w.radius);
    // Every seed here has a city to pour (the plan finds one on every planet tried so far): it is planned and poured
    // under the nudges too.
    expect(plain.landforms[0].kind).toBe('city');
    const got: number[] = [];
    for (let trial = 0; trial < TRIALS; trial++) {
      perturb(1000 + trial * 7919 + seed, 0.3);
      try {
        got.push(planPrint(planLandforms(planWorldOf(w, seed), seed), w.radius));
      } finally {
        restore();
      }
    }
    expect(got).toEqual(got.map(() => expected));
  }, 120000);

  // The city plan alone (its mesh, streets, cells and lots), on more planets: seeds 11 to 40, and the smallest
  // (R 77.7 to 77.8: 18, 131, 166) and largest (R 111.1 to 111.4: 14, 53, 115) of seeds 1 to 200.
  it.each(CITY_SEEDS)('seed %i: the same city plan with every Math call a last bit off', (seed) => {
    const site = siteOf(naturalOf(seed));
    const expected = planCity(site, seed).fingerprint;
    const got: string[] = [];
    for (let trial = 0; trial < CITY_TRIALS; trial++) {
      perturb(3000 + trial * 7919 + seed, 0.3);
      try {
        got.push(planCity(site, seed).fingerprint);
      } finally {
        restore();
      }
    }
    expect(got).toEqual(got.map(() => expected));
  }, 120000);
});

describe('the world fingerprint', () => {
  it('is the same for the same seed, and differs between seeds and with the switch', () => {
    const a = buildGameWorld(22, { terraform: true });
    const b = buildGameWorld(22, { terraform: true });
    expect(b.fingerprint).toBe(a.fingerprint);
    expect(buildGameWorld(52, { terraform: true }).fingerprint).not.toBe(a.fingerprint);
    expect(buildGameWorld(22, { terraform: false }).fingerprint).not.toBe(a.fingerprint);
    expect(a.fingerprint).toBeGreaterThanOrEqual(0);
    expect(a.fingerprint).toBeLessThan(2 ** 32);
  }, 60000);

  it('gives the heading for a spawn point the room picked, and none on a world that is not poured', () => {
    const w = buildGameWorld(22, { terraform: true });
    for (const p of w.spawnPoints) expect(w.spawnHeading(p)).toEqual(w.spawnHeadings[w.spawnPoints.indexOf(p)]);
    expect(w.spawnHeading([...w.spawnPoints[0]])).toEqual(w.spawnHeadings[0]);
    expect(w.spawnHeading([0, 1, 0])).toBeNull();
    const plain = buildGameWorld(22, { terraform: false });
    expect(plain.spawnHeading(plain.spawnPoints[0])).toBeNull();
  }, 60000);

  it('builds what the spec says: poured exactly when the spec is', () => {
    expect(new GameWorld(worldSpec(22, 0, false)).landforms.length).toBe(0);
    expect(new GameWorld(worldSpec(22, 0, true)).landforms.length).toBeGreaterThan(3);
  }, 60000);
});
