import { describe, expect, it } from 'vitest';
import { dot, moveAlong, normalize, tangentToward, type Vec3 } from '../math';
import { buildGameWorld, type GameWorld } from './index';
import { Bowl, CityGround, KERB, Ribbon, type Landform } from './landforms';

/**
 * The ground must not lie and the board must not catch: what the board rides (`groundRadius`) and what is drawn and
 * collided (`Landform.mesh`) are the same height functions, the spatial index answers what asking every landform
 * would, and where concrete meets grass there is no step, no crease the board feels and no grass through the concrete.
 * These are the review's probes (tmp/review/probe*.ts) as tests, over worlds of both sizes.
 */

/** 1 is tiny; 2, 3 and 1234 are small (1234 and 2 have the seam of the Loop in the index right under its start). */
const SEEDS = [1, 2, 3, 1234];

const worlds = new Map<number, GameWorld>();
const world = (seed: number) => {
  let w = worlds.get(seed);
  if (!w) worlds.set(seed, (w = buildGameWorld(seed, { terraform: true })));
  return w;
};

/** A seeded jitter, so a failure names the same point every run. */
const jitter = (seed: number) => {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296 - 0.5;
};

/** The highest poured surface under `d`, asking every landform (what the index must answer). */
const brute = (w: GameWorld, d: Vec3): number => {
  let best = NaN;
  for (const lf of w.landforms) {
    const r = lf.surface(d);
    if (r > best || (Number.isNaN(best) && !Number.isNaN(r))) best = r;
  }
  return best;
};

/** Points over every landform's footprint and feather, jittered off the footprint's own grid. */
function samples(w: GameWorld, every: number, seed: number): { d: Vec3; lf: Landform }[] {
  const out: { d: Vec3; lf: Landform }[] = [];
  const rnd = jitter(seed);
  const R = w.radius;
  for (const lf of w.landforms) {
    let k = 0;
    lf.footprint(0.6, (d) => {
      if (k++ % every) return;
      out.push({ d: normalize([d[0] + (rnd() * 1.4) / R, d[1] + (rnd() * 1.4) / R, d[2] + (rnd() * 1.4) / R]), lf });
    });
  }
  return out;
}

/**
 * True when other concrete than `lf` has its edge within `metres` of `p`: a junction, a lane ending by another, a
 * link arriving at a plaza. The ground there lies between two edges at their own levels and is graded for both; what
 * these tests hold every edge to is where an edge has its ground to itself.
 */
function nearOther(w: GameWorld, lf: Landform, p: Vec3, metres: number): boolean {
  const hit = { d: 0, r: 0, surface: 0, sink: 0 };
  return w.landforms.some((o) => o !== lf && dot(o.centre, p) > Math.cos(o.reach) && o.edge(p, hit) && hit.d < metres);
}

const ribbons = (w: GameWorld) => w.landforms.filter((lf): lf is Ribbon => lf instanceof Ribbon);

/** True when knots near `i` (8 either way) carry a feature: rollers, kickers, curbs and banks are shaped on purpose. */
const nearFeature = (rb: Ribbon, i: number) => {
  for (let k = Math.max(0, i - 8); k <= Math.min(rb.n - 1, i + 8); k++) if (rb.featureAt[k] >= 0) return true;
  return false;
};

describe.each(SEEDS)('the ground of seed %i', (seed) => {
  it('the index answers what asking every landform would', () => {
    const w = world(seed);
    const bad: string[] = [];
    for (const { d } of samples(w, 3, seed)) {
      const a = w.field!.surface(d);
      const b = brute(w, d);
      if (Number.isNaN(a) !== Number.isNaN(b) || Math.abs(a - b) > 1e-3) bad.push(`index ${a.toFixed(3)}, brute force ${b.toFixed(3)}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60000);

  it('every triangle of every mesh lies within 2 cm of its surface, inside as well as at its corners', () => {
    const w = world(seed);
    const worst = new Map<string, { v: number; where: string }>();
    for (const lf of w.landforms) {
      const m = lf.mesh();
      const P = m.positions;
      for (const part of m.parts) {
        const I = part.indices;
        for (let t = 0; t < I.length; t += 3) {
          for (const [wa, wb, wc] of [
            [1 / 3, 1 / 3, 1 / 3],
            [0.5, 0.5, 0],
            [0, 0.5, 0.5],
            [0.5, 0, 0.5],
          ]) {
            const p: Vec3 = [0, 0, 0];
            for (let a = 0; a < 3; a++) p[a] = P[I[t] * 3 + a] * wa + P[I[t + 1] * 3 + a] * wb + P[I[t + 2] * 3 + a] * wc;
            const d = normalize(p);
            // The city's kerb face (4 cm, and the 3.5 cm its chords may stray where a kerb curves) and its sea wall are
            // not the street's surface: they are the step and the wall between surfaces.
            if (lf instanceof CityGround) {
              const s = lf.field(d);
              if (s > -0.035 && s < KERB.face + 0.035) continue;
              if ([I[t], I[t + 1], I[t + 2]].some((v) => Math.hypot(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]) < lf.level - KERB.height - 0.1)) continue;
            }
            const f = lf.surface(d);
            const off = Number.isNaN(f) ? Infinity : Math.abs(Math.hypot(p[0], p[1], p[2]) - f);
            const key = `${lf.kind}/${part.tag.name.split(' ')[0]}`;
            const e = worst.get(key) ?? { v: 0, where: '' };
            if (off > e.v) worst.set(key, { v: off, where: `${lf.name}: ${off.toFixed(3)} m` });
          }
        }
      }
    }
    const over = [...worst].filter(([, e]) => e.v > 0.02).map(([k, e]) => `${k} ${e.where}`);
    expect(over).toEqual([]);
  }, 120000);

  it('no coarse ground stands above the concrete', () => {
    const w = world(seed);
    const hit = { d: 0, r: 0, surface: 0, sink: 0 };
    const bad: string[] = [];
    for (const { d, lf } of samples(w, 2, seed + 1)) {
      // Only on poured ground (not its feather, which is meant to slip under the grass), where it is the top.
      if (w.landformAt(d) !== lf || !lf.edge(d, hit) || hit.d > -0.05) continue;
      const top = w.field!.surface(d);
      const c = w.coarseRadius(d);
      if (c > top + 0.01) bad.push(`${lf.name} ${(c - top).toFixed(3)} m at ${(-hit.d).toFixed(2)} m inside`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60000);

  it('walked across every ribbon side and past every open end, the ground never steps', () => {
    const w = world(seed);
    const R = w.radius;
    const bad: string[] = [];
    /**
     * Walks `from`..`to` metres from `o` along `t`, a centimetre at a time: no step of a centimetre in one (a seam
     * or a cliff; the steepest the graded ground may be is a 20° bank, under 4 mm a centimetre).
     */
    const walk = (lf: Landform, o: Vec3, t: Vec3, from: number, to: number, what: string) => {
      const pts: Vec3[] = [];
      for (let m = from; m <= to + 1e-9; m += 0.01) pts.push(moveAlong(o, t, m / R));
      // Where another landform comes in (a junction, a plaza at a link's end) the edges meet on purpose.
      // (8 m from the far end of the walk: two concretes metres apart in level and a few apart on the ground leave a
      // bank steeper than a centimetre a centimetre between them, a planning matter rather than a seam.)
      if (nearOther(w, lf, pts[0], 4) || nearOther(w, lf, pts[pts.length - 1], 8)) return;
      let prev = NaN;
      let worst = 0;
      for (const p of pts) {
        const g = w.groundRadius(p);
        if (!Number.isNaN(prev)) worst = Math.max(worst, Math.abs(g - prev));
        prev = g;
      }
      if (worst > 0.01) bad.push(`${lf.name} ${what}: ${worst.toFixed(3)} m in 1 cm`);
    };
    for (const rb of ribbons(w)) {
      for (let i = 10; i < rb.n - 10; i += 7) {
        if (nearFeature(rb, i)) continue;
        const o = rb.knot(i);
        const r = rb.right(i);
        walk(rb, o, r, rb.halfWidth - 1, rb.halfWidth + 4, `side + at knot ${i}`);
        walk(rb, o, [-r[0], -r[1], -r[2]], rb.halfWidth - 1, rb.halfWidth + 4, `side - at knot ${i}`);
      }
      if (rb.closed) continue;
      const ends: [number, number, string][] = [[rb.n - 1, rb.n - 5, 'far end']];
      if (!rb.joinStart) ends.push([0, 4, 'start']);
      for (const [a, b, what] of ends) {
        const fwd = tangentToward(rb.knot(b), rb.knot(a))!;
        for (const t of [0, rb.halfWidth - 0.6, -(rb.halfWidth - 0.6)]) walk(rb, rb.pointAt(a, t), fwd, -2, 4, `${what} at t ${t.toFixed(1)}`);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60000);

  it('the ground beside every plain ribbon edge turns under 10° from the concrete', () => {
    const w = world(seed);
    const bad: string[] = [];
    for (const rb of ribbons(w)) {
      const hw = rb.halfWidth;
      for (let i = 10; i < rb.n - 10; i += 7) {
        if (nearFeature(rb, i)) continue;
        for (const sg of [-1, 1]) {
          const g = (t: number) => w.groundRadius(rb.pointAt(i, sg * t));
          // Another landform beside it decides that ground.
          if (nearOther(w, rb, rb.pointAt(i, sg * (hw + 1.3)), 4)) continue;
          const concrete = Math.atan((g(hw - 0.05) - g(hw - 0.55)) / 0.5);
          let worst = 0;
          for (let x = 0.1; x <= 1.3 + 1e-9; x += 0.1) worst = Math.max(worst, Math.abs(Math.atan((g(hw + x) - g(hw + x - 0.1)) / 0.1) - concrete));
          const deg = (worst * 180) / Math.PI;
          if (deg > 10) bad.push(`${rb.name} knot ${i} side ${sg}: ${deg.toFixed(1)}°`);
        }
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60000);
});

describe.each(SEEDS)('what the board catches on, seed %i', (seed) => {
  it('no ribbon leaves another across its curb (the curb and its rail stop short of the mouth)', () => {
    const w = world(seed);
    const bad: string[] = [];
    for (const rb of ribbons(w)) {
      const host = rb.joinStart;
      if (!(host instanceof Ribbon)) continue;
      for (let i = 0; i < rb.n && rb.s[i] < 4; i++) {
        for (const t of [-rb.halfWidth, 0, rb.halfWidth]) {
          const p = host.project(rb.pointAt(i, t), -1, -1, 10);
          if (!p || Math.abs(p.t) > host.halfWidth || Math.abs(p.t) < host.halfWidth - 0.6) continue;
          const curb = host.features.find((f) => f.kind === 'curb' && f.side === Math.sign(p.t) && p.s >= f.s0 && p.s <= f.s1);
          if (curb) bad.push(`${rb.name} leaves ${host.name} across its curb at s ${p.s.toFixed(1)}`);
        }
      }
    }
    expect([...new Set(bad)].slice(0, 5)).toEqual([]);
  }, 60000);

  it("a bowl's coping lies back on its deck: no part of the tube hangs over the wall", () => {
    const w = world(seed);
    for (const lf of w.landforms) {
      if (!(lf instanceof Bowl)) continue;
      const loc: [number, number] = [0, 0];
      for (const rail of lf.rails) {
        for (const q of rail.points) {
          const l = lf.plane.toLocal(normalize(q), loc)!;
          const out = Math.hypot(l[0], l[1]) - lf.lipAt(Math.atan2(l[0], l[1]));
          // The tube's inner face (its centre less its radius) stands on the deck, over the lip or behind it.
          expect(out - rail.radius).toBeGreaterThan(-1e-3);
        }
      }
    }
  }, 60000);
});
