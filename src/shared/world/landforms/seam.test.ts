import { describe, expect, it } from 'vitest';
import { dot, type Vec3 } from '../../math';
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
