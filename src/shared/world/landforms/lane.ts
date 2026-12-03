/**
 * Lanes: narrow concrete strips that branch off what is already poured (the Loop, links, plazas, bowl decks) into
 * the ground still far from concrete, until every dry mainland point has concrete within `LANE.cover` metres. They
 * are planned after the districts' plazas and bowls and before the Loop's features (a lane leaving the Loop is a
 * junction its features keep clear of).
 *
 * Greedy over a grid of dry mainland samples about `LANE.sample` metres apart: each sample keeps its distance to the
 * nearest poured edge (exact, from `Landform.edge`) and which landform that is; the farthest one gets a lane, run
 * straight from the nearest poured point (found down the distance's gradient) to some metres past it, graded along
 * the natural ground no steeper than `LANE.maxGrade`. A lane that hits a house, the sea or other concrete is cut short
 * before it, or the sample is given up.
 */
import { Rng, mixSeed } from '../../../core/rng';
import { cross, dot, moveAlong, normalize, tangentToward, type Vec3 } from '../../math';
import { mouth, resample, Ribbon, type RibbonFeature } from './ribbon';
import { clearOfHouses, pouredDistance } from './sites';
import { EDGE, type EdgeHit, type Landform, type LandformKind, type PlanContext } from './types';

export const LANE = {
  halfWidth: 2,
  spacing: 0.5,
  shapeWidth: 2,
  bank: 0.36,
  maxGrade: 0.1,
  /** Every dry mainland point gets concrete within this many metres (the brief's bound is 25). */
  cover: 24,
  /** The sample grid's spacing (metres). */
  sample: 3,
  /** How far past the farthest sample a lane runs, and the longest and shortest lane. */
  beyond: 8,
  length: [10, 45] as const,
  /** How far a lane's start reaches into the concrete it leaves. */
  overlap: 0.4,
  maxLanes: 70,
  /** A curb along one side of lanes at least this long. */
  curbFrom: 20,
  /** A sample no lane reached gives up its neighbours within this many metres too. */
  deadZone: 6,
  /** The longest wet stretch a lane fills (metres). */
  maxWet: 10,
  /** A far sample tries lanes from up to this many landforms, through served samples within this many metres. */
  vias: 4,
  viaReach: 70,
};

const hit: EdgeHit = { d: 0, r: 0, surface: 0, sink: 0 };

interface Sample {
  dir: Vec3;
  /** Metres to the nearest poured edge, and which landform that is (-1: none within reach). */
  d: number;
  lf: number;
  /** Given up on: no lane could reach it. */
  dead: boolean;
}

export const laneKind: LandformKind = {
  kind: 'lane',
  plan(ctx: PlanContext): void {
    const w = ctx.world;
    const R = w.radius;
    const rng = new Rng(mixSeed(ctx.seed, 0x1a4e));
    // The dry mainland samples (a Fibonacci spread), clear of the houses' own ground.
    const N = Math.round((4 * Math.PI * R * R) / (LANE.sample * LANE.sample));
    const samples: Sample[] = [];
    for (let k = 0; k < N; k++) {
      const z = 1 - (2 * (k + 0.5)) / N;
      const a = k * 2.399963229728653;
      const s = Math.sqrt(1 - z * z);
      const dir: Vec3 = [s * Math.cos(a), z, s * Math.sin(a)];
      if (w.naturalRadius(dir) < w.waterRadius + 0.3 || !w.onMainland(dir)) continue;
      if (!clearOfHouses(ctx, [dir], 0)) continue;
      samples.push({ dir, d: Infinity, lf: -1, dead: false });
    }
    const far = LANE.cover * 4;
    const update = (index: number) => {
      const lf = ctx.landforms[index];
      const lim = Math.cos(Math.min(Math.PI, lf.reach + far / R));
      for (const s of samples) {
        if (dot(s.dir, lf.centre) < lim) continue;
        if (lf.edge(s.dir, hit) && hit.d < s.d) {
          s.d = hit.d;
          s.lf = index;
        }
      }
    };
    for (let i = 0; i < ctx.landforms.length; i++) update(i);

    let lanes = 0;
    let giveUps = 0;
    const why: Why = { start: 0, short: 0, level: 0 };
    const deadZone = Math.cos(LANE.deadZone / R);
    while (lanes < LANE.maxLanes) {
      let worst: Sample | null = null;
      for (const s of samples) if (!s.dead && (!worst || s.d > worst.d)) worst = s;
      if (!worst || worst.d <= LANE.cover) break;
      // Beyond every landform's edge reach (some 30 m) the distance is unknown: the lane leaves from what serves the
      // nearest sample that has one, toward the far one.
      // Tried from the sample itself (when it knows its nearest concrete), then from the nearest served samples toward it
      // that lean on different landforms: a bay or a village in the way of one is often not in the way of another.
      const vias: Sample[] = worst.lf >= 0 ? [worst] : [];
      const near = samples
        .filter((s) => s.lf >= 0 && s !== worst && dot(s.dir, worst.dir) > Math.cos(LANE.viaReach / R))
        .sort((a, b) => dot(b.dir, worst.dir) - dot(a.dir, worst.dir));
      for (const s of near) {
        if (vias.length >= LANE.vias) break;
        if (!vias.some((v) => v.lf === s.lf)) vias.push(s);
      }
      let lane: Ribbon | null = null;
      for (const via of vias) if ((lane = planLane(ctx, worst, via, rng, why))) break;
      if (!lane) {
        // Its neighbours would fail the same way: given up with it.
        const at = worst.dir;
        for (const s of samples) if (!s.dead && dot(s.dir, at) > deadZone) s.dead = true;
        giveUps++;
        continue;
      }
      ctx.landforms.push(lane);
      update(ctx.landforms.length - 1);
      lanes++;
    }
    const left = samples.filter((s) => s.d > LANE.cover);
    ctx.notes.push(`lanes: ${lanes} poured, ${giveUps} given up (${Object.entries(why).map(([k, v]) => `${k} ${v}`).join(", ")}), ${left.length} of ${samples.length} samples still over ${LANE.cover} m from concrete`);
  },
};

/** A lane from the concrete nearest a far sample out past it, or null if none fits. */
type Why = Record<string, number>;

function planLane(ctx: PlanContext, target: Sample, via: Sample, rng: Rng, why: Why): Ribbon | null {
  const w = ctx.world;
  const R = w.radius;
  const from = ctx.landforms[via.lf];
  const start = nearestPoured(from, via.dir, R);
  const t = start && tangentToward(start, target.dir);
  if (!start || !t) {
    why.start++;
    return null;
  }
  const toTarget = Math.acos(Math.min(1, dot(start, target.dir))) * R;
  let len = Math.min(LANE.length[1], toTarget + LANE.beyond);
  // Only what stands near the line can be in its way.
  const reach = Math.cos((len + 30) / R);
  const others = ctx.landforms.filter((l) => l !== from && dot(l.centre, start) > Math.cos(Math.acos(reach) + l.reach));
  // Walk out along the line: stop short of houses, the sea, and other concrete (the first metres are in `from`).
  const step = 1;
  let ok = 0;
  let stop = '';
  let wet = 0;
  for (let m = 0; m <= len; m += step) {
    const c = moveAlong(start, t, m / R);
    const side = normalize(cross(c, tangentToward(c, moveAlong(start, t, (m + 1) / R)) ?? t));
    const pts = [c, moveAlong(c, side, (LANE.halfWidth + 1) / R), moveAlong(c, side, -(LANE.halfWidth + 1) / R)];
    stop = 'house';
    if (!clearOfHouses(ctx, pts, 2)) break;
    // A short wet stretch is filled (a little causeway); a long one stops the lane.
    stop = 'water';
    if (w.naturalRadius(c) < w.waterRadius + 0.3) {
      wet += step;
      if (wet > LANE.maxWet) break;
    } else wet = 0;
    if (m > LANE.halfWidth + EDGE.shoulder + 2) {
      // Clear of other concrete by a shoulder (its own start excepted, once it has left it).
      stop = 'concrete';
      if (pts.some((p) => pouredDistance(others, p, R, EDGE.shoulder + 3) < EDGE.shoulder + 2)) break;
      stop = 'self';
      if (pouredDistance([from], c, R, 3) < (m > 8 ? EDGE.shoulder + 1 : -1)) break;
    } else {
      // Leaving its start: on nothing else poured (a lane beside a junction would overlap it).
      stop = 'concrete';
      if (pts.some((p) => pouredDistance(others, p, R, 2) < 0.5)) break;
    }
    ok = m;
    stop = '';
  }
  if (stop) why[stop] = (why[stop] ?? 0) + 1;
  // Not ending in the wet: back to the last dry metre.
  len = Math.min(len, ok - 3 - wet);
  if (len < LANE.length[0]) {
    why.short++;
    return null;
  }
  const line: Vec3[] = [];
  const steps = Math.max(2, Math.ceil(len / 2));
  for (let k = 0; k <= steps; k++) line.push(moveAlong(start, t, (len * k) / steps / R));
  const dirs = resample(line, false, LANE.spacing, R);
  const n = dirs.length;
  // Levels: the natural ground along it, eased, from the level it leaves at, no steeper than maxGrade.
  const h0 = from.surface(dirs[0]);
  if (!Number.isFinite(h0)) {
    why.level++;
    return null;
  }
  const natural = dirs.map((d) => Math.max(w.naturalRadius(d), w.waterRadius + 0.5));
  const eased = natural.map((_, k) => {
    let sum = 0;
    let ws = 0;
    for (let j = -8; j <= 8; j++) {
      const m = Math.min(n - 1, Math.max(0, k + j));
      const g = Math.exp(-(j * j) / 32);
      sum += natural[m] * g;
      ws += g;
    }
    return sum / ws;
  });
  const levels = new Array<number>(n);
  levels[0] = h0;
  for (let k = 1; k < n; k++) {
    const m = LANE.maxGrade * LANE.spacing;
    levels[k] = Math.min(levels[k - 1] + m, Math.max(levels[k - 1] - m, eased[k]));
  }
  const features: RibbonFeature[] = [];
  if (len >= LANE.curbFrom) features.push({ kind: 'curb', s0: 5, s1: len - 3, side: rng.next() < 0.5 ? 1 : -1 });
  const lane = new Ribbon({
    id: ctx.nextId(),
    kind: 'lane',
    name: `Lane ${ctx.landforms.filter((l) => l.kind === 'lane').length + 1}`,
    district: from.district,
    R,
    closed: false,
    halfWidth: LANE.halfWidth,
    dirs,
    levels,
    slopes: dirs.map(() => 0),
    districts: dirs.map(() => from.district),
    features,
    shapeWidth: LANE.shapeWidth,
    bank: LANE.bank,
    joinStart: from,
  });
  if (from instanceof Ribbon) {
    const p = from.project(dirs[0], -1, -1, 10);
    const j = p && mouth(from, lane, p.t >= 0 ? 1 : -1);
    if (j) ctx.junctions.push(j);
  }
  return lane;
}

/**
 * The point of `lf`'s concrete nearest `p`, `LANE.overlap` metres in from its edge: down the gradient of its edge
 * distance (two Newton steps), or null if that does not land on it.
 */
function nearestPoured(lf: Landform, p: Vec3, R: number): Vec3 | null {
  let at = p;
  for (let it = 0; it < 3; it++) {
    if (!lf.edge(at, hit)) return null;
    const d = hit.d;
    if (d < 0 && d > -LANE.overlap - 0.3) return at;
    const e1 = tangentToward(at, Math.abs(at[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    if (!e1) return null;
    const e2 = normalize(cross(at, e1));
    const eps = 0.25 / R;
    const g = (dir: Vec3) => (lf.edge(dir, hit) ? hit.d : NaN);
    const gx = (g(moveAlong(at, e1, eps)) - g(moveAlong(at, e1, -eps))) / 0.5;
    const gy = (g(moveAlong(at, e2, eps)) - g(moveAlong(at, e2, -eps))) / 0.5;
    const gl = Math.hypot(gx, gy);
    if (!Number.isFinite(gl) || gl < 1e-6) return null;
    const down = normalize([-(e1[0] * gx + e2[0] * gy), -(e1[1] * gx + e2[1] * gy), -(e1[2] * gx + e2[2] * gy)]);
    at = moveAlong(at, down, (d + LANE.overlap) / gl / R);
  }
  return lf.edge(at, hit) && hit.d < 0 ? at : null;
}
