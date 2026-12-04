/**
 * The Loop on a planet with a city: one closed line round the planet, in two kinds of stretch.
 *
 * - **In town** it is the plan's main street (`CityPlan.mainLine`): in by the first gate along its boulevard to the
 *   Ring, round the Ring the shorter way, out along the second boulevard to the second gate, down the middle of the
 *   right-hand carriageway. Nothing is poured there: the street is the surface. Its corners (boulevard into Ring) are
 *   rounded within the carriageway.
 * - **In the wild quarter** it is a poured ribbon (kind 'loop', "The Loop") from the second gate back to the first,
 *   with its rollers, gaps, curbs and banked turns. It starts on the Edge Road's carriageway, flush with it, rises a
 *   kerb's height to the pavement's level by the kerb (a dropped kerb), runs straight out of town along the gate's
 *   heading and then wherever the route search took it: a dynamic programme over (bearing round the city's centre,
 *   distance from it) inside the wild quarter only, paying for water, steep grades, bends and the outline, and
 *   drawn toward the middle of the quarter. Where it cannot keep dry it crosses the sea on an embankment (its level
 *   kept above the sea, and the ground graded up under it): the causeway a gate flagged `causeway` needs.
 *
 * `world.loop` is the closed line (`line`: a Ribbon that is never poured, knots 0.5 m apart, the town's first:
 * `townKnots` of them); the poured stretch is one of the landforms.
 */
import { arcMetres, cross, dot, moveAlong, normalize, sub, type Vec3 } from '../../math';
import { polarDir, polarOf } from '../city/sphere/frame';
import type { CityPlan } from '../city/sphere';
import type { CityGround } from './cityGround';
import { KERB } from './cityGround';
import { clamp, smoothstep } from './plane';
import { resample, Ribbon, smoothSeries } from './ribbon';
import type { PlanContext } from './types';

export const CITY_LOOP = {
  /** Straight out of town along the gate's heading before the route may turn (metres from the gate). */
  lead: 16,
  /** The route search: step along the way (metres), between distance levels (metres). */
  step: 2.5,
  levelStep: 2.5,
  /** Kept this far beyond the outline (metres), but on its first and last steps; and this far off the far point. */
  clearOutline: 12,
  clearAntipode: 12,
  /** In town every knot this far from every kerb, island and median where its carriageway has room on both sides,
   *  else in its middle (the kerb field, metres; the kerb's face is at 0.04); a knot that is moved aims this much
   *  further in. */
  keepOff: 1.5,
  keepAim: 0.1,
  /** Each round a knot short of the aim adds this times its shortfall to its correction; at most this many rounds,
   *  the first of them with the broad smoother. */
  keepGain: 2,
  keepRounds: 45,
  keepBroad: 30,
  /** The smoothers' lengths (metres): the main line's (light, so it stays in its lane), the corrections' (broad, so
   *  the line bends gently round what it is moved off). */
  townSmooth: 4,
  keepSmooth: 8,
};

export interface CityLoop {
  /** The poured stretch: gate two, round the wild quarter, gate one (an open ribbon). */
  wild: Ribbon;
  /** The whole closed line, the town's knots first. */
  line: Ribbon;
  townKnots: number;
  /** Metres along the wild ribbon where its pinned ends stop (lead out and lead in): features stay between. */
  free: [number, number];
}

interface LoopShape {
  halfWidth: number;
  spacing: number;
  minTurnRadius: number;
  maxGrade: number;
  aboveWater: number;
  bankSpeed: number;
  maxBank: number;
  shapeWidth: number;
  bank: number;
}

const G = 9.81;

export function planCityLoop(ctx: PlanContext, city: CityGround, plan: CityPlan, L: LoopShape, curv: (d: readonly Vec3[], R: number, closed: boolean) => number[]): CityLoop | null {
  const w = ctx.world;
  const R = w.radius;
  const level = plan.level;
  if (plan.mainLine.length < 6 || plan.mainStreet.length < 2) {
    ctx.notes.push('loop: the plan has no main line');
    return null;
  }
  // The town: the main line, resampled, smoothed and kept off the kerbs (ends held).
  const raw: Vec3[] = [];
  for (let i = 0; i < plan.mainLine.length; i += 3) raw.push([plan.mainLine[i], plan.mainLine[i + 1], plan.mainLine[i + 2]]);
  const town = keepOnStreet(resample(raw, false, L.spacing, R), city, L.spacing, R, ctx.notes);
  const gIn = town[0];
  const gOut = town[town.length - 1];
  const gateOf = (road: number) => plan.gates.find((g) => g.road === road) ?? null;
  const gateA = gateOf(plan.mainStreet[0]);
  const gateB = gateOf(plan.mainStreet[plan.mainStreet.length - 1]);
  if (!gateA || !gateB) {
    ctx.notes.push('loop: no gates on the main street');
    return null;
  }
  // The way out at each end: along the gate's heading, from where the main line ends.
  const out2 = tangentAt(gOut, gateB.heading);
  const in1 = tangentAt(gIn, gateA.heading);
  const lead = (from: Vec3, t: Vec3, metres: number): Vec3 => {
    const a = metres / R;
    return normalize([from[0] * Math.cos(a) + t[0] * Math.sin(a), from[1] * Math.cos(a) + t[1] * Math.sin(a), from[2] * Math.cos(a) + t[2] * Math.sin(a)]);
  };
  const q2 = lead(gOut, out2, CITY_LOOP.lead);
  const q1 = lead(gIn, in1, CITY_LOOP.lead);

  // The route between q2 and q1, inside the wild quarter.
  const route = wildRoute(ctx, city, plan, q2, q1);
  if (!route) {
    ctx.notes.push('loop: no way round the wild quarter');
    return null;
  }
  const path: Vec3[] = [];
  const leadPts = (a: Vec3, t: Vec3, from: number, to: number) => {
    const m = Math.max(1, Math.ceil(Math.abs(to - from) / L.spacing));
    for (let k = 0; k <= m; k++) path.push(lead(a, t, from + ((to - from) * k) / m));
  };
  leadPts(gOut, out2, 0, CITY_LOOP.lead);
  for (let k = 1; k < route.length - 1; k++) path.push(route[k]);
  // Back in: from q1 to the first gate (q1 lies `lead` out along in1 from gIn).
  leadPts(gIn, in1, CITY_LOOP.lead, 0);
  let dirs = resample(path, false, L.spacing, R);
  // Smoothed by relaxation (each free knot drawn toward its neighbours' middle) until the tightest turn is wide
  // enough: the leads' first `lead - 4` metres are held, so the route eases out of them without a kink.
  {
    const n = dirs.length;
    // How freely each knot moves: not at all on the first lead - 8 m, fully from lead + 4 m, eased between (a turn
    // that starts at once is a kink in the ribbon's sides that its mesh cannot follow).
    const give = new Float64Array(n);
    {
      const sAt: number[] = [0];
      for (let i = 1; i < n; i++) sAt.push(sAt[i - 1] + arcMetres(dirs[i - 1], dirs[i], R));
      for (let i = 0; i < n; i++) give[i] = smoothstep(CITY_LOOP.lead - 8, CITY_LOOP.lead + 4, Math.min(sAt[i], sAt[n - 1] - sAt[i]));
    }
    const P = dirs.map((d) => [d[0], d[1], d[2]] as Vec3);
    const lo = Math.round(CITY_LOOP.lead / L.spacing);
    let worst = Infinity;
    for (let it = 0; it < 4000; it++) {
      for (let i = 1; i < n - 1; i++) {
        const g = give[i] * 0.5;
        if (g === 0) continue;
        const p = P[i];
        const x = (1 - g) * p[0] + 0.5 * g * (P[i - 1][0] + P[i + 1][0]);
        const y = (1 - g) * p[1] + 0.5 * g * (P[i - 1][1] + P[i + 1][1]);
        const z = (1 - g) * p[2] + 0.5 * g * (P[i - 1][2] + P[i + 1][2]);
        const l = Math.hypot(x, y, z);
        p[0] = x / l;
        p[1] = y / l;
        p[2] = z / l;
      }
      if (it % 50 === 49) {
        const k = curv(P, R, false);
        worst = 0;
        for (let i = lo; i < n - lo; i++) worst = Math.max(worst, Math.abs(k[i]));
        if (it >= 199 && worst <= 1 / L.minTurnRadius) break;
      }
    }
    if (worst > 1 / L.minTurnRadius) ctx.notes.push(`loop: tightest turn ${(1 / worst).toFixed(1)} m after smoothing`);
    dirs = resample(P, false, L.spacing, R);
  }
  const n = dirs.length;
  const s: number[] = [0];
  for (let i = 1; i < n; i++) s.push(s[i - 1] + arcMetres(dirs[i - 1], dirs[i], R));
  const total = s[n - 1];

  // Levels. The Edge Road's half carriageway from the gate to its kerb: a dropped kerb rising from the carriageway to
  // the pavement's level, then level to past the outline; past that the natural ground smoothed, kept above the sea
  // and its grade limited, from the pinned ends inward.
  const edgeRoad = plan.roads.find((r) => r.role === 'edge');
  const half = edgeRoad ? plan.classes[edgeRoad.cls].carriageway / 2 : 3;
  const road = level - KERB.height;
  const lift = 0.005;
  // (Smoothed over 8 m: a bank that comes in faster than the mesh rows follow is a surface they cannot draw.)
  const kappa = smoothSeries(curv(dirs, R, false), 16, false);
  const freeA = CITY_LOOP.lead;
  const freeB = total - CITY_LOOP.lead;
  // Banks, eased in over 10 m from the leads (level across where it leaves town; no step in cross slope).
  const slopesE = kappa.map((k, i) => {
    const e = Math.min(s[i], total - s[i]);
    return -clamp((L.bankSpeed * L.bankSpeed * k) / G, -L.maxBank, L.maxBank) * smoothstep(freeA, freeA + 10, e);
  });
  const natural = dirs.map((d) => w.naturalRadius(d));
  const floor = slopesE.map((k) => w.waterRadius + L.aboveWater + Math.abs(k) * L.halfWidth);
  const fixed: (number | null)[] = s.map((si) => {
    const e = Math.min(si, total - si);
    if (e <= half) return road + (level - road) * (e / half) + lift;
    // Level with the pavement out to past the outline and the feather.
    if (e <= half + 7) return level + lift;
    return null;
  });
  let levels = smoothSeries(natural, 24, false).map((r, i) => fixed[i] ?? Math.max(r, floor[i]));
  levels = gradeHeld(levels, s, L.maxGrade, fixed);
  levels = smoothSeries(levels, 6, false).map((r, i) => fixed[i] ?? Math.max(r, floor[i]));
  levels = gradeHeld(levels, s, L.maxGrade * 1.15, fixed);
  // Ease from the held level into the graded one over 8 m (a grade that starts at once is a crease its mesh misses).
  levels = levels.map((v, i) => {
    const e = Math.min(s[i], total - s[i]) - (half + 7);
    return e <= 0 || e >= 8 ? v : level + lift + (v - level - lift) * smoothstep(0, 8, e);
  });

  const wild = new Ribbon({
    id: ctx.nextId(),
    kind: 'loop',
    name: 'The Loop',
    district: -1,
    R,
    closed: false,
    halfWidth: L.halfWidth,
    dirs,
    levels,
    slopes: slopesE,
    districts: dirs.map(() => -1),
    features: [],
    shapeWidth: L.shapeWidth,
    bank: L.bank,
  });

  // The closed line: the town (not poured; at the carriageway's level) and then the wild ribbon between its ends.
  const lineDirs = town.slice();
  const lineLevels = town.map(() => road);
  const lineSlopes = town.map(() => 0);
  for (let i = 1; i < n - 1; i++) {
    lineDirs.push(dirs[i]);
    lineLevels.push(levels[i]);
    lineSlopes.push(slopesE[i]);
  }
  const line = new Ribbon({
    id: -1,
    kind: 'loop line',
    name: 'The Loop',
    district: -1,
    R,
    closed: true,
    halfWidth: L.halfWidth,
    dirs: lineDirs,
    levels: lineLevels,
    slopes: lineSlopes,
    districts: lineDirs.map(() => -1),
    features: [],
    shapeWidth: L.shapeWidth,
    bank: L.bank,
  });
  const gap = arcMetres(gOut, dirs[0], R) + arcMetres(gIn, dirs[n - 1], R);
  ctx.notes.push(`loop: town ${line.s[town.length - 1].toFixed(0)} m, wild ${total.toFixed(0)} m (ends ${gap.toFixed(3)} m off the main line)`);
  return { wild, line, townKnots: town.length, free: [freeA, freeB] };
}

/**
 * The town's line: the plan's main line (down the middle of the main street's right-hand carriageway; where it turns
 * from a boulevard onto the Ring round a block's nose it cuts straight across the block) smoothed lightly, then moved
 * off the kerbs by a correction that is smoothed broadly, so the line bends gently round what it is moved off. Each
 * round, every knot nearer a kerb, island or median than `keepOff + keepAim` (the kerb field; negative on a block)
 * adds twice its shortfall, across the line and away from the nearest kerb (the field's slope across), to its own
 * correction; the line is the lightly smoothed main line plus the smoothed corrections. Where the carriageway is too
 * narrow for the aim on both sides (the field where the knot aims for is short of it too), the knot aims for the
 * middle instead. The corrections are smoothed over `keepSmooth` for `keepBroad` rounds, then over half that, which
 * finishes the few knots the broad ones reach slowly (at a nose's tip); done when no knot is short of its aim by more
 * than a quarter of `keepAim`. The field is a true distance, so a knot whose last answer, less how far it has moved
 * since, still clears the aim is not asked again. The ends (the gates) are held. `makeFit` is the smoother: the
 * least-squares fit with a second-difference penalty, which neither shrinks the Ring's arcs much nor cuts corners
 * the way Gaussian passes do. A bend round a nose is as tight as the nose leaves it (its radius plus two metres or
 * so, with lanes 3.5 m wide either side): the line keeps its clearance there rather than its radius.
 */
function keepOnStreet(raw: readonly Vec3[], city: CityGround, spacing: number, R: number, notes: string[]): Vec3[] {
  const want = CITY_LOOP.keepOff + CITY_LOOP.keepAim;
  const n = raw.length;
  const lamOf = (metres: number) => (metres / spacing) ** 4;
  const base = new Float64Array(3 * n);
  const flat = new Float64Array(3 * n);
  raw.forEach((d, i) => flat.set(d, 3 * i));
  makeFit(n, lamOf(CITY_LOOP.townSmooth))(flat, base);
  const fit = makeFit(n, lamOf(CITY_LOOP.keepSmooth));
  // The corrections: broad ones in the first `keepBroad` rounds, then narrow ones (half the length) that finish
  // the few knots still short where the broad ones converge slowly (a nose's tip).
  const fitNarrow = makeFit(n, lamOf(CITY_LOOP.keepSmooth / 2));
  const u = new Float64Array(3 * n);
  const v = new Float64Array(3 * n);
  const cs = new Float64Array(3 * n);
  const cv = new Float64Array(3 * n);
  const town: Vec3[] = [];
  for (let i = 0; i < n; i++) town.push(normalize([base[3 * i], base[3 * i + 1], base[3 * i + 2]]));
  const last = new Float64Array(n).fill(-Infinity);
  const moved = new Float64Array(n);
  const eps = 0.05;
  let round = 0;
  let short = 0;
  for (; round < CITY_LOOP.keepRounds; round++) {
    let pushed = 0;
    short = 0;
    for (let i = 1; i + 1 < n; i++) {
      if (last[i] - moved[i] >= want) continue;
      const d = town[i];
      const f = city.field(d);
      last[i] = f;
      moved[i] = 0;
      if (f >= want) continue;
      const t = normalize(sub(town[i + 1], town[i - 1]));
      const a = normalize(cross(t, d));
      // The field's slope across the line (a forward difference over five centimetres; the field is a distance, so
      // its slope is the cosine between the line's across and the way off the nearest kerb).
      const ga = clamp((city.field(moveAlong(d, a, eps / R)) - f) / eps, -1, 1);
      if (Math.abs(ga) < 1e-6) continue;
      // The room: where the knot aims for, across, the field there. Less than the aim means the far kerb is nearer
      // than the aim from there, so the carriageway is narrower than twice the aim: the knot aims for its middle
      // (on a straight carriageway the field there is the mean of the two).
      let aim = want;
      if (f >= 0) {
        const fq = city.field(moveAlong(d, a, ((ga > 0 ? 1 : -1) * (want - f)) / R));
        if (fq < want) aim = (fq + want) / 2;
      }
      if (f >= aim) continue;
      if (f < aim - (CITY_LOOP.keepAim * 3) / 4) short++;
      const k = (CITY_LOOP.keepGain * (aim - f) * ga) / R;
      const w = round < CITY_LOOP.keepBroad ? u : v;
      w[3 * i] += a[0] * k;
      w[3 * i + 1] += a[1] * k;
      w[3 * i + 2] += a[2] * k;
      pushed++;
    }
    // Done when every knot is within three quarters of keepAim of its aim (the rest is the margin a push carries).
    if (!pushed || !short) break;
    if (round < CITY_LOOP.keepBroad) fit(u, cs);
    else fitNarrow(v, cv);
    for (let i = 1; i + 1 < n; i++) {
      const x = base[3 * i] + cs[3 * i] + cv[3 * i];
      const y = base[3 * i + 1] + cs[3 * i + 1] + cv[3 * i + 1];
      const z = base[3 * i + 2] + cs[3 * i + 2] + cv[3 * i + 2];
      const l = Math.hypot(x, y, z);
      const p = town[i];
      moved[i] += Math.hypot(x / l - p[0], y / l - p[1], z / l - p[2]) * R;
      p[0] = x / l;
      p[1] = y / l;
      p[2] = z / l;
    }
  }
  town[0] = raw[0];
  town[n - 1] = raw[n - 1];
  let near = 0;
  for (let i = 1; i + 1 < n; i++) if (city.field(town[i]) < CITY_LOOP.keepOff) near++;
  notes.push(`loop: kept on the street in ${round} rounds, ${near} knots nearer one than ${CITY_LOOP.keepOff} m`);
  return resample(town, false, spacing, R);
}

/**
 * The least-squares fit with `lam` times the squared second differences added, the ends held: (I + lam DᵀD) x = p
 * for each coordinate of n points, a five-diagonal system (symmetric, positive definite) eliminated once without
 * pivoting; the returned function solves it for a right-hand side (`src`, x y z per point) into `dst`.
 */
function makeFit(n: number, lam: number): (src: Float64Array, dst: Float64Array) => void {
  // The band: A[i * 5 + (j - i + 2)] for j = i - 2 .. i + 2. Second-difference rows r = 1 .. n - 2.
  const A = new Float64Array(n * 5);
  for (let i = 0; i < n; i++) A[i * 5 + 2] = 1;
  const w = [1, -2, 1];
  for (let r = 1; r + 1 < n; r++) {
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) A[(r - 1 + x) * 5 + (y - x + 2)] += lam * w[x] * w[y];
  }
  // The ends held: their rows become x = p; their columns go to the right-hand side (`cut`).
  const cut = new Float64Array(n * 2);
  for (const [h, side] of [[0, 0], [n - 1, 1]]) {
    for (let i = Math.max(0, h - 2); i <= Math.min(n - 1, h + 2); i++) {
      if (i === h) continue;
      cut[i * 2 + side] = A[i * 5 + (h - i + 2)];
      A[i * 5 + (h - i + 2)] = 0;
      A[h * 5 + (i - h + 2)] = 0;
    }
    A[h * 5 + 2] = 1;
  }
  // Elimination, keeping the multipliers.
  const M = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    for (let r = i + 1; r <= Math.min(n - 1, i + 2); r++) {
      const m = A[r * 5 + (i - r + 2)] / A[i * 5 + 2];
      M[r * 2 + (r - i - 1)] = m;
      for (let j = i; j <= Math.min(n - 1, i + 2); j++) A[r * 5 + (j - r + 2)] -= m * A[i * 5 + (j - i + 2)];
    }
  }
  const b = new Float64Array(n);
  return (src, dst) => {
    for (let c = 0; c < 3; c++) {
      const p0 = src[c];
      const p1 = src[3 * (n - 1) + c];
      for (let i = 0; i < n; i++) b[i] = src[3 * i + c] - cut[i * 2] * p0 - cut[i * 2 + 1] * p1;
      b[0] = p0;
      b[n - 1] = p1;
      for (let r = 1; r < n; r++) b[r] -= M[r * 2] * b[r - 1] + (r >= 2 ? M[r * 2 + 1] * b[r - 2] : 0);
      for (let i = n - 1; i >= 0; i--) {
        let s = b[i];
        for (let j = i + 1; j <= Math.min(n - 1, i + 2); j++) s -= A[i * 5 + (j - i + 2)] * dst[3 * j + c];
        dst[3 * i + c] = s / A[i * 5 + 2];
      }
    }
  };
}

/** Limits grades like limitGrade, never moving the held knots. */
function gradeHeld(levels: number[], s: number[], grade: number, held: (number | null)[]): number[] {
  const v = levels.slice();
  const n = v.length;
  for (let pass = 0; pass < 6; pass++) {
    for (let i = 1; i < n; i++) if (held[i] === null) v[i] = clamp(v[i], v[i - 1] - grade * (s[i] - s[i - 1]), v[i - 1] + grade * (s[i] - s[i - 1]));
    for (let i = n - 2; i >= 0; i--) if (held[i] === null) v[i] = clamp(v[i], v[i + 1] - grade * (s[i + 1] - s[i]), v[i + 1] + grade * (s[i + 1] - s[i]));
  }
  return v;
}

/** The unit tangent at `at` nearest `t`. */
function tangentAt(at: Vec3, t: Vec3): Vec3 {
  return normalize(sub(t, [at[0] * dot(t, at), at[1] * dot(t, at), at[2] * dot(t, at)]));
}

/**
 * The route from `a` to `b` (both just outside the outline) round the wild quarter: polar coordinates about the city's
 * centre (bearing, metres from it), stepped along the bearing either way round; the cheaper way wins, the longer
 * favoured (it shows more of the quarter).
 */
function wildRoute(ctx: PlanContext, city: CityGround, plan: CityPlan, a: Vec3, b: Vec3): Vec3[] | null {
  const w = ctx.world;
  const level = plan.level;
  const frame = plan.frame;
  const TAU = Math.PI * 2;
  const pa = polarOf(frame, level, a, [0, 0]);
  const pb = polarOf(frame, level, b, [0, 0]);
  const far = Math.PI * level;
  const reachAt = (theta: number) => {
    const r = plan.outline.reach;
    const n = r.length;
    const f = ((((theta % TAU) + TAU) % TAU) / TAU) * n;
    const i = Math.floor(f) % n;
    const u = f - Math.floor(f);
    return r[i] + (r[(i + 1) % n] - r[i]) * u;
  };
  let minReach = Infinity;
  for (const r of plan.outline.reach) minReach = Math.min(minReach, r);
  const rhoLo = Math.min(pa[0], pb[0], minReach + CITY_LOOP.clearOutline) - CITY_LOOP.levelStep;
  const rhoHi = far - CITY_LOOP.clearAntipode;
  if (rhoHi - rhoLo < 10) return null;
  const K = Math.max(3, Math.floor((rhoHi - rhoLo) / CITY_LOOP.levelStep) + 1);
  const rhoOf = (k: number) => rhoLo + k * CITY_LOOP.levelStep;
  const kOf = (rho: number) => clamp(Math.round((rho - rhoLo) / CITY_LOOP.levelStep), 0, K - 1);
  const floorR = w.waterRadius + 0.4;
  const bd = { d: 0, shore: false, side: 0 };
  let best: { path: Vec3[]; cost: number; len: number } | null = null;
  for (const way of [1, -1]) {
    const span = ((((pb[1] - pa[1]) * way) % TAU) + TAU) % TAU;
    const rhoMid = (minReach + far) / 2;
    const M = Math.max(8, Math.ceil((span * level * Math.sin(Math.min(Math.PI / 2, rhoMid / level))) / CITY_LOOP.step));
    const thetaOf = (m: number) => pa[1] + way * span * (m / M);
    const cost = new Float64Array((M + 1) * K);
    const nat = new Float64Array((M + 1) * K);
    const dir: Vec3 = [0, 0, 0];
    for (let m = 0; m <= M; m++) {
      const th = thetaOf(m);
      const target = (reachAt(th) + far) / 2;
      for (let k = 0; k < K; k++) {
        const rho = rhoOf(k);
        polarDir(frame, level, rho, th, dir);
        const g = w.naturalRadius(dir);
        nat[m * K + k] = g;
        let c = 0.02 * Math.abs(rho - target);
        if (g < floorR) c += 10;
        const edge = m < 3 || m > M - 3 ? 2 : CITY_LOOP.clearOutline;
        if (city.map.boundary(dir, bd).d < edge) c += 1000;
        cost[m * K + k] = c;
      }
    }
    // Second-order DP: state (k at m, k at m - 1); a step may move two levels; bends and grades cost.
    const SPAN = 2;
    const W = 2 * SPAN + 1;
    const bend = 2.5;
    const gradeCost = 300;
    const stepCost = (m0: number, k0: number, k1: number) => {
      const gr = Math.abs(nat[(m0 + 1) * K + k1] - nat[m0 * K + k0]) / CITY_LOOP.step;
      return gr > 0.04 ? gradeCost * (gr - 0.04) * (gr - 0.04) * 10 : 0;
    };
    const k0 = kOf(pa[0]);
    const kEnd = kOf(pb[0]);
    let dp = new Float64Array(K * W).fill(Infinity);
    dp[k0 * W + SPAN] = 0;
    const back: Int8Array[] = [];
    for (let m = 1; m <= M; m++) {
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
            const c = c0 + cost[m * K + kn] + bend * b2 * b2 + stepCost(m - 1, k, kn);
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
    let end = Infinity;
    let ej = -1;
    for (let j = 0; j < W; j++) {
      if (dp[kEnd * W + j] < end) {
        end = dp[kEnd * W + j];
        ej = j;
      }
    }
    if (ej < 0) continue;
    const ks = new Array<number>(M + 1);
    let ck = kEnd;
    let cj = ej;
    for (let m = M; m >= 1; m--) {
      ks[m] = ck;
      const pk = ck + cj - SPAN;
      cj = back[m - 1][ck * W + cj];
      ck = pk;
    }
    ks[0] = k0;
    const sm = smoothSeries(ks, 1.5, false);
    const path: Vec3[] = [a];
    for (let m = 1; m < M; m++) path.push(polarDir(frame, level, rhoOf(sm[m]), thetaOf(m)));
    path.push(b);
    let len = 0;
    for (let i = 1; i < path.length; i++) len += arcMetres(path[i - 1], path[i], w.radius);
    // The longer way round shows more of the quarter: worth 0.05 a metre.
    const score = end - 0.05 * len;
    ctx.notes.push(`loop: wild route ${way > 0 ? 'one' : 'the other'} way ${len.toFixed(0)} m, cost ${end.toFixed(1)}`);
    if (!best || score < best.cost) best = { path, cost: score, len };
  }
  return best ? best.path : null;
}
