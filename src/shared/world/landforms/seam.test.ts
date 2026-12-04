import { describe, expect, it } from 'vitest';
import { dot, moveAlong, normalize, scale, sub, turnTangent, type Vec3 } from '../../math';
import { buildGameWorld, type GameWorld } from '../index';
import { EDGE, type EdgeHit } from './types';
import { Ribbon, type Landform } from './index';

/**
 * Where a ribbon's edge meets the natural ground (the Loop's wild stretch, the lanes and links), the ground a board
 * rolls over across the edge has no convex bend that throws it: the coarse terrain's chords from a vertex sunk under
 * the concrete run under the feather, and the graded ground meets the feather's foot. Ground at the edge's own level
 * made those chords a ridge just outside the edge (seed 22's Loop, s 357.5: a board crossing at 8 m/s was in the air
 * for 5 ticks). From the height function alone (`groundRadius`), over the three test planets of the planet page and
 * seed 7.
 */

/** A board at 8 m/s stays on the ground over a convex bend while v²κ <= g: κ <= 9.81 / 64 per metre. */
const LIMIT = 9.81 / 64;
/** The bend is measured as the second difference over this many metres either side (about three ticks at 8 m/s). */
const WINDOW = 0.4;

// (And 7: on the street-mesh plan seed 22's wild Loop is 164 m, half of it curbs, and gives 47 profiles where the
// ring-and-spoke plan gave many more; 7 has 162 m of Loop and a lane to read.)
const SEEDS = [22, 52, 1234, 7];

const worlds = new Map<number, GameWorld>();
const world = (seed: number) => {
  let w = worlds.get(seed);
  if (!w) worlds.set(seed, (w = buildGameWorld(seed, { terraform: true })));
  return w;
};

/**
 * True when the ground another landform than `lf` shapes reaches `p` (its feather, shoulder and shape width): a
 * junction, a lane leaving a bowl, graded for both edges at their own levels.
 */
function nearOther(w: GameWorld, lf: Landform, p: Vec3): boolean {
  const hit = { d: 0, r: 0, surface: 0, sink: 0 };
  return w.landforms.some(
    (o) => o !== lf && dot(o.centre, p) > Math.cos(o.reach) && o.edge(p, hit) && hit.d < EDGE.featherWidth + EDGE.shoulder + o.shapeWidth,
  );
}

/** True when knots near `i` (8 either way) carry a feature: rollers, kickers, curbs and banks are shaped on purpose. */
function nearFeature(rb: Ribbon, i: number): boolean {
  for (let k = i - 8; k <= i + 8; k++) {
    const kk = rb.closed ? ((k % rb.n) + rb.n) % rb.n : k;
    if (kk >= 0 && kk < rb.n && rb.featureAt[kk] >= 0) return true;
  }
  return false;
}

/**
 * Every 0.5 m of s along each side of each ribbon in the wild, away from its features: the ground every 0.1 m from the concrete's edge out to
 * 2.4 m, or null where the line leaves land or meets the city or other concrete.
 */
function lines(w: GameWorld, visit: (rb: Ribbon, s: number, side: number, h: number[], at: (d: number) => Vec3) => void): void {
  const R = w.radius;
  for (const lf of w.landforms) {
    if (!(lf instanceof Ribbon)) continue;
    const hw = lf.halfWidth;
    // Not at a lane's ends (the end's own feather and the join it starts on are walked in ground.test.ts).
    const s0 = lf.closed ? 0 : 6;
    const s1 = lf.closed ? lf.length : lf.length - 3;
    const hit: EdgeHit = { d: 0, r: 0, surface: 0, sink: 0 };
    for (let s = s0; s < s1; s += 0.5) {
      const i = lf.knotAtS(s);
      const j = (i + 1) % lf.n;
      const u = Math.min(1, Math.max(0, (s - lf.s[i]) / ((j === 0 ? lf.length : lf.s[j]) - lf.s[i] || 1)));
      if (nearFeature(lf, i)) continue;
      for (const side of [1, -1]) {
        const at = (d: number) => lf.pointAtSU(i, u, side * (hw + d));
        if (nearOther(w, lf, at(1.2))) continue;
        // Where the concrete curves along its length within a coarse triangle's reach (a lane's grade turning, a
        // bank's taper) the ground beside dips under it on purpose (`EdgeHit.dip`): chords along the ribbon, not this.
        if (lf.edge(at(0.6), hit) && (hit.dip ?? 0) > 0.005) continue;
        const h: number[] = [];
        for (let k = 0; k <= 24; k++) {
          const d = at(k / 10);
          if ((w.cityGround && w.cityGround.covers(d)) || !w.isLand(d)) break;
          h.push(w.groundRadius(d) - R);
        }
        if (h.length === 25) visit(lf, s, side, h, at);
      }
    }
  }
}

describe.each(SEEDS)('the seam where a ribbon meets the natural ground, seed %i', (seed) => {
  it('has no convex bend within 2 m of the edge that lifts a board at 8 m/s', () => {
    const w = world(seed);
    const bad: string[] = [];
    let n = 0;
    lines(w, (rb, s, side, h) => {
      n++;
      const k = Math.round(WINDOW * 10);
      // (Window centres to 1.6 m: every point read lies within 2 m of the edge. Past that is the natural ground's own.)
      for (let c = k; c + k < h.length && c <= 16; c++) {
        const convex = -(h[c - k] - 2 * h[c] + h[c + k]) / (WINDOW * WINDOW);
        if (convex > LIMIT) {
          bad.push(`${rb.name} s ${s} side ${side}: ${convex.toFixed(3)}/m at ${(c / 10).toFixed(1)} m out`);
          break;
        }
      }
    });
    // (Enough edge read to mean something: 47 on seed 22, about 100 to 210 on the others.)
    expect(n).toBeGreaterThan(40);
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60000);

  it('over the upper half of the feather the ground is the feather: no coarse chord stands a centimetre over it', () => {
    const w = world(seed);
    const bad: string[] = [];
    lines(w, (rb, s, side, _h, at) => {
      // (Near its foot a chord from the ground beyond may lie over it: a concave fold, which keeps a board down.)
      for (let k = 1; k <= 6; k++) {
        const d = at(k / 10);
        const over = w.coarseRadius(d) - rb.surface(d);
        if (over > 0.01) {
          bad.push(`${rb.name} s ${s} side ${side}: ${over.toFixed(3)} m at ${(k / 10).toFixed(1)} m out`);
          break;
        }
      }
    });
    expect(EDGE.featherDrop + EDGE.grassDrop).toBeGreaterThanOrEqual(EDGE.sink);
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60000);
});

/**
 * Across the Loop, where the planet page's seam check may ride (`seamPlan` in dev/planet.ts, at its loosest slope):
 * every quarter metre along the poured Loop, both turns, at 15°, 45° and 90°, the crease the board meets at an edge,
 * by the page's own formula (its jolt per 0.02 s tick at 8 m/s as the crease that gives it in one tick, `asin(jolt /
 * 0.16)`), read at every 2 cm phase of the ticks. A lane or link leaving the Loop downhill pulled the ground in the
 * corner of its mouth under the Loop's feather, whose foot stood over it as a step (seed 22, 134.5 m along: 11.8° here,
 * 13.6° on the page at 135 m); a 2.5 m grid of places missed it or met it by luck.
 *
 * The board here is the ground averaged over its 0.8 m. The page's board read 2 to 4.9° more than that at eleven
 * places (its suspension, the ticks' phase), so the limit is the page's 10° less 5.
 */
const CROSSING_LIMIT = 5;

describe.each([22, 1234])('crossing the Loop where the page check may ride, seed %i', (seed) => {
  it(`meets no crease of ${CROSSING_LIMIT}° or more at an edge (by the page check's formula)`, () => {
    const w = world(seed);
    const loop = w.loop!;
    const poured = w.landforms.find((l) => l.kind === 'loop')!;
    const R = w.radius;
    const hw = loop.halfWidth;
    const s0 = w.loopTown > 0 ? loop.s[w.loopTown] : 0;
    const L = loop.length;
    const crease = (j: number) => (Math.asin(Math.min(1, j / 0.16)) * 180) / Math.PI;
    let n = 0;
    const bad: string[] = [];
    for (const angle of [15, 45, 90]) {
      const theta = (angle * Math.PI) / 180;
      const metres = 16 + (2 * hw) / Math.sin(theta);
      const reach = (Math.cos(theta) * hw) / Math.sin(theta) + 6;
      for (let along = 0; s0 + along < L; along += 0.25) {
        const s = s0 + along;
        // seamPlan's filter: no feature near, not in town or its gates' leads, then along the line below.
        if (loop.features.some((f) => [s, s + L, s - L].some((x) => x >= f.s0 - reach && x <= f.s1 + reach))) continue;
        if (w.loopTown > 0 && (s < s0 + 20 || s > L - 20)) continue;
        const i = loop.knotAtS(s);
        const j = (i + 1) % loop.n;
        const u = Math.max(0, Math.min(1, (s - loop.s[i]) / ((j === 0 ? L : loop.s[j]) - loop.s[i] || 1)));
        const mid = loop.pointAtSU(i, u, 0);
        const ahead = loop.pointAtSU(j, 0, 0);
        const heading = normalize(sub(ahead, scale(mid, dot(ahead, mid))));
        for (const turn of [1, -1]) {
          const start = moveAlong(mid, turnTangent(mid, heading, turn * theta), -(metres / 2) / R);
          const hs = normalize(sub(mid, scale(start, dot(mid, start))));
          const at = (m: number) => moveAlong(start, hs, m / R);
          let ok = !w.landformAt(at(0));
          let edges = 0;
          let first = Infinity;
          let was = false;
          for (let m = 0; m <= metres + 3.2 && ok; m += 0.5) {
            const d = at(m);
            const lf = w.landformAt(d);
            if ((lf && lf !== poured) || (m > metres && lf) || !w.isLand(d) || w.slope(d) > 0.37) ok = false;
            if (!!lf !== was && !edges++) first = m;
            was = !!lf;
          }
          if (!ok || edges !== 2 || first < 3.5) continue;
          n++;
          // The ride as the page records it: from 0.3 s in to 0.4 s past the line.
          const N = Math.round((metres + 3.2 - 1.6) / 0.02);
          const g = new Float64Array(N);
          const on: boolean[] = [];
          for (let k = 0; k < N; k++) {
            const d = at(1.6 + k * 0.02);
            g[k] = w.groundRadius(d);
            on.push(!!w.landformAt(d));
          }
          const H = (k: number) => {
            let t = 0;
            for (let q = -20; q <= 20; q += 5) t += g[k + q];
            return t / 9;
          };
          let worst = 0;
          let where = 0;
          for (let k = 1; k < N; k++) {
            if (on[k] === on[k - 1]) continue;
            // Within 3 ticks (0.48 m) of the edge, and the reach of the jolt read there.
            for (let c = Math.max(28, k - 32); c <= Math.min(N - 29, k + 32); c++) {
              const v = crease(Math.abs(H(c + 8) - 2 * H(c) + H(c - 8)));
              if (v > worst) [worst, where] = [v, 1.6 + c * 0.02];
            }
          }
          if (worst >= CROSSING_LIMIT) bad.push(`${angle}° ${turn > 0 ? 'right' : 'left'} at ${along} m along: ${worst.toFixed(1)}° at ${where.toFixed(2)} m`);
        }
      }
    }
    // (About 140 such crossings on seed 22 and 200 on 1234.)
    expect(n).toBeGreaterThan(30);
    expect(bad.slice(0, 5)).toEqual([]);
  }, 90000);
});
