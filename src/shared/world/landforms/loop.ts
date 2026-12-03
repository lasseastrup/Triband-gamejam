/**
 * The Loop: one closed concrete line right round the planet, 6 m wide, graded smooth and banked in its turns, with
 * something to skate every few tens of metres (rollers, a tabletop kicker, a curb to grind, a bank) and causeways
 * where it crosses the sea.
 *
 * Route: the great circle that keeps most to dry land and passes the villages best, then bent off it by a dynamic
 * programme over (step round the circle, offset from it) that pays for water, steep grades, sharp bends and houses,
 * and is paid for passing a village's edge. Then smoothed until its tightest turn is wide enough, levelled (grades
 * limited, kept above the sea) and banked for the speed it is ridden at.
 */
import { Rng, mixSeed } from '../../../core/rng';
import { arcMetres, cross, dot, normalize, sub, type Vec3 } from '../../math';
import { anyTangent } from '../../frame';
import { nearestDistrict } from './districts';
import { clamp } from './plane';
import { FEATURE, limitGrade, resample, Ribbon, smoothPath, smoothSeries, type RibbonFeature } from './ribbon';
import { EDGE, type LandformKind, type PlanContext } from './types';
import { CityGround } from './cityGround';
import { planCityLoop } from './cityLoop';

export const LOOP = {
  halfWidth: 3,
  /** Knot spacing (metres). */
  spacing: 0.5,
  /** Route search: step round the circle (metres), offset levels and their spacing (metres). */
  step: 2.5,
  levels: 41,
  levelStep: 2.5,
  /** The widest turn radius wanted (metres): smoothing goes on until no turn is tighter. */
  minTurnRadius: 16,
  /** Steepest grade along the Loop. */
  maxGrade: 0.06,
  /** The Loop stands at least this far above the sea (a causeway where it crosses). */
  aboveWater: 0.7,
  /** Banking: the speed the turns are banked for, and the steepest bank (rise per metre across). */
  bankSpeed: 9,
  maxBank: 0.27,
  /** Shaped ground beside it and the steepest bank of that ground. */
  shapeWidth: 5,
  bank: 0.36,
  /** Features: clear ground between one and the next (metres), and their lengths. */
  gap: [6, 14] as const,
};

const G = 9.81;

export const loopKind: LandformKind = {
  kind: 'loop',
  plan(ctx: PlanContext): void {
    const w = ctx.world;
    const R = w.radius;
    // With a city: the main street in town and a poured ribbon round the wild quarter (cityLoop.ts).
    const city = ctx.landforms.find((lf): lf is CityGround => lf instanceof CityGround);
    if (city && w.city) {
      const cl = planCityLoop(ctx, city, w.city, LOOP, curvatures);
      if (cl) {
        ctx.loop = cl.wild;
        ctx.line = cl.line;
        ctx.lineTown = cl.townKnots;
        ctx.loopFree = cl.free;
        ctx.landforms.push(cl.wild);
        return;
      }
    }
    const route = planRoute(ctx);
    // Knots, smoothed until the tightest turn is wide enough.
    let dirs = resample(route, true, LOOP.spacing, R);
    let sigma = 6;
    for (let pass = 0; pass < 8; pass++) {
      const k = curvatures(dirs, R);
      const worst = Math.max(...k.map(Math.abs));
      if (worst <= 1 / LOOP.minTurnRadius) break;
      dirs = resample(smoothPath(dirs, sigma, true), true, LOOP.spacing, R);
      sigma *= 1.5;
      if (pass === 7) ctx.notes.push(`loop: tightest turn ${(1 / worst).toFixed(1)} m after smoothing`);
    }
    const n = dirs.length;
    const s: number[] = [0];
    for (let i = 1; i < n; i++) s.push(s[i - 1] + arcMetres(dirs[i - 1], dirs[i], R));
    const total = s[n - 1] + arcMetres(dirs[n - 1], dirs[0], R);

    // Banks: the outside of a turn higher, for the speed it is ridden at.
    const kappa = smoothSeries(curvatures(dirs, R), 8, true);
    const slopes = kappa.map((k) => -clamp((LOOP.bankSpeed * LOOP.bankSpeed * k) / G, -LOOP.maxBank, LOOP.maxBank));

    // Levels: the natural ground smoothed, above the sea (the low edge of a banked turn too), grades limited, smoothed
    // again.
    const natural = dirs.map((d) => w.naturalRadius(d));
    const floor = slopes.map((k) => w.waterRadius + LOOP.aboveWater + Math.abs(k) * LOOP.halfWidth);
    let levels = smoothSeries(natural, 24, true).map((r, i) => Math.max(r, floor[i]));
    levels = limitGrade(levels, s, LOOP.maxGrade, true, total);
    levels = smoothSeries(levels, 6, true).map((r, i) => Math.max(r, floor[i]));
    const districts = dirs.map((d) => nearestDistrict(ctx.districts, d));
    const causeway = natural.map((r) => r < w.waterRadius + 0.3);

    const loop = new Ribbon({
      id: ctx.nextId(),
      kind: 'loop',
      name: 'The Loop',
      district: -1,
      R,
      closed: true,
      halfWidth: LOOP.halfWidth,
      dirs,
      levels,
      slopes,
      districts,
      features: [],
      shapeWidth: LOOP.shapeWidth,
      bank: LOOP.bank,
    });
    ctx.loop = loop;
    ctx.landforms.push(loop);
    const wet = causeway.filter(Boolean).length * LOOP.spacing;
    ctx.notes.push(`loop: ${total.toFixed(0)} m, ${wet.toFixed(0)} m of causeway`);
  },
};

/** The Loop's features, laid out once the links have joined it (a curb or bank never blocks a junction). */
export const loopFeaturesKind: LandformKind = {
  kind: 'loop features',
  plan(ctx: PlanContext): void {
    const loop = ctx.loop;
    if (!loop) return;
    const rng = new Rng(mixSeed(ctx.seed, 0x1009));
    const dirs = Array.from({ length: loop.n }, (_, i) => loop.knot(i));
    const kappa = smoothSeries(curvatures(dirs, loop.R, loop.closed), 8, loop.closed);
    const junctions = ctx.junctions.filter((j) => j.on === loop);
    // An open Loop (the wild quarter's stretch) keeps its features off its pinned ends at the gates.
    const [from, to] = ctx.loopFree ?? [0, loop.length];
    const features = planFeatures(rng, Array.from(loop.s), loop.length, kappa, Array.from(loop.levels), junctions, from, to);
    loop.setFeatures(features);
    ctx.notes.push(`loop: ${features.length} features, ${junctions.length} junctions`);
  },
};

/** Signed geodesic curvature per knot (1/m, + turning toward the knot's right), from tangents 3 m apart. */
export function curvatures(dirs: readonly Vec3[], R: number, closed = true): number[] {
  const n = dirs.length;
  const k = 6;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    // An open line's ends read the curvature a little way in.
    const ic = closed ? i : Math.min(n - 1 - k, Math.max(k, i));
    const a = dirs[closed ? (i - k + n) % n : ic - k];
    const c = dirs[closed ? i : ic];
    const b = dirs[closed ? (i + k) % n : ic + k];
    const t1 = normalize(sub(c, a));
    const t2 = normalize(sub(b, c));
    const fwd = normalize(sub(b, a));
    const right = normalize(cross(c, fwd));
    const ds = (arcMetres(a, c, R) + arcMetres(c, b, R)) / 2;
    out[i] = dot(sub(t2, t1), right) / Math.max(1e-6, ds);
  }
  return out;
}

/** The route: a closed path of directions about `LOOP.step` apart. */
function planRoute(ctx: PlanContext): Vec3[] {
  const w = ctx.world;
  const R = w.radius;
  const M = Math.max(60, Math.round((2 * Math.PI * R) / LOOP.step));
  const K = LOOP.levels;
  const mid = (K - 1) / 2;
  const dTheta = LOOP.levelStep / R;
  const floor = w.waterRadius + 0.4;

  // The best great circle: dry, gentle, close to the villages' edges, and clear of the city (poured before the Loop:
  // a circle within the city's cap pays as if it ran through the sea).
  const city = ctx.landforms.find((lf) => lf.kind === 'city');
  const cityCos = city ? Math.cos(Math.min(Math.PI, city.reach - (EDGE.shoulder + city.shapeWidth + 25 - LOOP.halfWidth - 8) / R)) : 2;
  let axis: Vec3 = [0, 1, 0];
  let bestScore = -Infinity;
  const tries = 300;
  for (let a = 0; a < tries; a++) {
    // A Fibonacci spread over the half sphere (a circle's axis and its opposite are the same circle).
    const y = 1 - (a + 0.5) / tries;
    const r = Math.sqrt(1 - y * y);
    const phi = a * 2.399963229728653;
    const ax: Vec3 = [r * Math.cos(phi), y, r * Math.sin(phi)];
    const e1 = anyTangent(ax);
    const e2 = cross(ax, e1);
    let score = 0;
    let prev = NaN;
    const S = 120;
    for (let m = 0; m < S; m++) {
      const f = (m / S) * Math.PI * 2;
      const d = normalize([e1[0] * Math.cos(f) + e2[0] * Math.sin(f), e1[1] * Math.cos(f) + e2[1] * Math.sin(f), e1[2] * Math.cos(f) + e2[2] * Math.sin(f)]);
      const g = w.naturalRadius(d);
      score += g > floor ? 1 : -1.5;
      if (city && dot(d, city.centre) > cityCos) score -= 4;
      if (!Number.isNaN(prev)) score -= Math.abs(g - prev) * 0.4;
      prev = g;
    }
    for (const v of w.villages) {
      const off = Math.abs(Math.asin(clamp(dot(v.dir, ax), -1, 1))) * R;
      if (off > v.radius + 4 && off < v.radius + 40) score += 12;
    }
    if (score > bestScore) {
      bestScore = score;
      axis = ax;
    }
  }
  const e1 = anyTangent(axis);
  const e2 = cross(axis, e1);
  const at = (m: number, k: number): Vec3 => {
    const f = (m / M) * Math.PI * 2;
    const th = (k - mid) * dTheta;
    const c = Math.cos(th);
    const sn = Math.sin(th);
    const cf = Math.cos(f);
    const sf = Math.sin(f);
    return normalize([
      (e1[0] * cf + e2[0] * sf) * c + axis[0] * sn,
      (e1[1] * cf + e2[1] * sf) * c + axis[1] * sn,
      (e1[2] * cf + e2[2] * sf) * c + axis[2] * sn,
    ]);
  };

  // Node costs and natural levels.
  const cost = new Float64Array(M * K);
  const level = new Float64Array(M * K);
  const clear = LOOP.halfWidth + 5;
  // A cheap first look (a dot product) before the exact arc: only houses and villages that might be near enough get
  // it, with a 1 mm margin so the answer is the arc's own (an arc for every house at every node was a third of the plan).
  const houseCos = w.houses.map((h) => Math.cos(Math.min(Math.PI, (h.clear + clear + 1e-3) / R)));
  const villageCos = w.villages.map((v) => Math.cos(Math.min(Math.PI, (v.radius + 20 + 1e-3) / R)));
  for (let m = 0; m < M; m++) {
    for (let k = 0; k < K; k++) {
      const d = at(m, k);
      const g = w.naturalRadius(d);
      level[m * K + k] = g;
      let c = 0.03 * Math.abs(k - mid);
      if (g < floor) c += 10;
      for (let hi = 0; hi < w.houses.length; hi++) {
        const h = w.houses[hi];
        if (dot(h.dir, d) < houseCos[hi]) continue;
        if (arcMetres(h.dir, d, R) < h.clear + clear) {
          c += 1000;
          break;
        }
      }
      for (let vi = 0; vi < w.villages.length; vi++) {
        const v = w.villages[vi];
        if (dot(v.dir, d) < villageCos[vi]) continue;
        const dist = arcMetres(v.dir, d, R);
        if (dist > v.radius + 3 && dist < v.radius + 20) c -= 1.2;
      }
      cost[m * K + k] = c;
    }
  }

  // Second-order DP: state (k at m-1, k at m); a step may move two levels; bends and grades cost.
  const SPAN = 2;
  const W = 2 * SPAN + 1;
  const bend = 2.5;
  const gradeCost = 300;
  const stepCost = (m0: number, k0: number, m1: number, k1: number) => {
    const gr = Math.abs(level[(m1 % M) * K + k1] - level[(m0 % M) * K + k0]) / LOOP.step;
    return gr > 0.04 ? gradeCost * (gr - 0.04) * (gr - 0.04) * 10 : 0;
  };
  let best = Infinity;
  let bestPath: number[] = [];
  const starts = [...Array(K).keys()].sort((a, b) => cost[a] - cost[b]).slice(0, 5);
  // dp[k][j]: best cost with level k at m and level k + j - SPAN at m - 1.
  for (const k0 of starts) {
    let dp = new Float64Array(K * W).fill(Infinity);
    const back: Int8Array[] = [];
    dp[k0 * W + SPAN] = cost[k0] * 2;
    back.push(new Int8Array(K * W));
    for (let m = 2; m < M; m++) {
      const next = new Float64Array(K * W).fill(Infinity);
      const bk = new Int8Array(K * W);
      for (let k = 0; k < K; k++) {
        for (let j = 0; j < W; j++) {
          const c0 = dp[k * W + j];
          if (c0 === Infinity) continue;
          const kp = k + j - SPAN;
          for (let dk = -SPAN; dk <= SPAN; dk++) {
            const kn = k + dk;
            if (kn < 0 || kn >= K) continue;
            const b2 = kn - 2 * k + kp;
            const c = c0 + cost[m * K + kn] + bend * b2 * b2 + stepCost(m - 1, k, m, kn);
            const idx = kn * W + (k - kn + SPAN);
            if (c < next[idx]) {
              next[idx] = c;
              bk[idx] = j;
            }
          }
        }
      }
      dp = next;
      back.push(bk);
    }
    // Close the loop: from (k at M-2, k at M-1) back to k0, k0.
    for (let k = 0; k < K; k++) {
      for (let j = 0; j < W; j++) {
        const c0 = dp[k * W + j];
        if (c0 === Infinity || Math.abs(k0 - k) > SPAN) continue;
        const kp = k + j - SPAN;
        const b1 = k0 - 2 * k + kp;
        const b2 = k0 - 2 * k0 + k;
        const c = c0 + bend * (b1 * b1 + b2 * b2) + stepCost(M - 1, k, M, k0);
        if (c < best) {
          best = c;
          // Walk back.
          const path = new Array<number>(M);
          path[0] = k0;
          path[1] = k0;
          let ck = k;
          let cj = j;
          for (let m = M - 1; m >= 2; m--) {
            path[m] = ck;
            const pk = ck + cj - SPAN;
            cj = back[m - 1][ck * W + cj];
            ck = pk;
          }
          bestPath = path;
        }
      }
    }
  }
  ctx.notes.push(`loop: route cost ${best.toFixed(1)} over ${M} steps`);
  const theta = smoothSeries(bestPath.map((k) => k), 1.5, true);
  return theta.map((k, m) => {
    const lo = Math.floor(k);
    const a = at(m, Math.min(K - 1, Math.max(0, lo)));
    const b = at(m, Math.min(K - 1, Math.max(0, lo + 1)));
    const u = k - lo;
    return normalize([a[0] * (1 - u) + b[0] * u, a[1] * (1 - u) + b[1] * u, a[2] * (1 - u) + b[2] * u]);
  });
}

/** Features along the Loop, one after another with clear ground between, not across its start. */
function planFeatures(rng: Rng, s: number[], total: number, kappa: number[], levels: number[], junctions: PlanContext['junctions'], from = 0, to = total): RibbonFeature[] {
  const out: RibbonFeature[] = [];
  const n = s.length;
  const knot = (x: number) => Math.min(n - 1, Math.max(0, Math.round(x / LOOP.spacing)));
  const straight = (a: number, b: number, k = 0.02) => {
    for (let i = knot(a); i <= knot(b); i++) if (Math.abs(kappa[i]) > k) return false;
    return true;
  };
  const flat = (a: number, b: number) => {
    const g = Math.abs(levels[knot(b)] - levels[knot(a)]) / Math.max(1, b - a);
    return g < 0.04;
  };
  const T = FEATURE.table;
  let at = from + 8 + rng.range(0, 10);
  const order: RibbonFeature['kind'][] = [];
  while (at < to - 20) {
    if (order.length === 0) order.push(...shuffle<RibbonFeature['kind']>(rng, ['curb', 'curb', 'rollers', 'table', 'bank']));
    const kind = order.shift()!;
    let side: 1 | -1 = rng.next() < 0.5 ? 1 : -1;
    let len = 0;
    if (kind === 'curb') len = rng.range(30, 45);
    else if (kind === 'rollers') len = FEATURE.rollers.wavelength * rng.int(3, 5);
    else if (kind === 'table') len = T.up + T.top + T.down;
    else len = rng.range(10, 14);
    const s1 = at + len;
    if (s1 > to - 10) break;
    // Clear of the junctions on its side (rollers span the width and are no bother).
    const clashOn = (sd: number) => kind !== 'rollers' && junctions.find((j) => j.side === sd && s1 > j.s - j.halfWidth - 4 && at < j.s + j.halfWidth + 4);
    // A junction on its side: the other side, if that one is clear.
    if (clashOn(side) && !clashOn(-side)) side = side === 1 ? -1 : 1;
    const clash = clashOn(side);
    if (clash) {
      order.unshift(kind);
      at = clash.s + clash.halfWidth + 4.5;
      continue;
    }
    // A table wants a straight, flat run; rollers no bank under them (a roller across a banked turn's kink was a
    // surface its mesh could not follow).
    if ((kind === 'table' && (!straight(at - 4, s1 + 4) || !flat(at - 4, s1 + 4))) || (kind === 'rollers' && !straight(at - 2, s1 + 2, 0.008))) {
      at += 6;
      continue;
    }
    // A curb or bank on a causeway is fine; a table there too. Rollers want no bank under them.
    out.push({ kind, s0: at, s1, side });
    at = s1 + rng.range(LOOP.gap[0], LOOP.gap[1]);
  }
  return out;
}

function shuffle<T>(rng: Rng, list: T[]): T[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

