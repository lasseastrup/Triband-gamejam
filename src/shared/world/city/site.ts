/**
 * Where the city goes, how far it reaches and the one level it stands at, read off the natural ground.
 *
 * Candidate centres are spread over the planet; each is judged along a few bearings (a dry core, the sea along a
 * fifth to a half of the edge, as little hill to cut as possible, and room), the best few again along the outline's
 * own bearings, and the best of those is the city. The outline is a chart radius per bearing: the target arc where
 * nothing stops it, pulled in to the shore (a run of water long enough to be the sea; shorter runs are lakes and coves,
 * filled in) and to the foot of high ground, never under the minimum, and smoothed round the circle.
 */
import type { Vec3 } from '../../math';
import { cityChart, chartData } from './chart';
import { snap, snapUnit } from './geom';
import { CHART_K, LEVEL, OUTLINE, SITE } from './params';
import type { CityChart, CityOutline, CitySite } from './types';

export interface SitePick {
  chart: CityChart;
  level: number;
  outline: CityOutline;
  /** Mean chart radius of the outline, and the share of its bearings on the shore. */
  mean: number;
  shoreShare: number;
  cut: number;
  fill: number;
  score: number;
}

interface Ray {
  /** Chart radius the ray ends at, and whether the sea stopped it. */
  r: number;
  sea: boolean;
}

/** Bearings' cosines and sines, snapped (the same on every machine). */
function bearingTable(n: number): Float64Array {
  const t = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    t[i * 2] = snapUnit(Math.cos(a));
    t[i * 2 + 1] = snapUnit(Math.sin(a));
  }
  return t;
}

/** Chart radius (snapped) of an arc of `arc` radians from the centre: 2·r·k·tan(arc / 2). */
function chartRadius(arc: number, radius: number): number {
  return snap(2 * radius * CHART_K * Math.tan(arc / 2));
}

/** A sampler of the natural ground in one chart: heights above the sea (snapped to a centimetre) and dryness. */
class Sampler {
  private readonly dir: Vec3 = [0, 0, 0];

  constructor(
    private readonly site: CitySite,
    readonly chart: CityChart,
  ) {}

  /** Metres above the sea at chart (x, z), and whether it is dry mainland. */
  at(x: number, z: number): { h: number; dry: boolean } {
    const d = this.chart.toDir(x, z, this.dir);
    const h = snap(this.site.groundRadius(d) - this.site.seaRadius);
    return { h, dry: h > 0 && this.site.isLand(d) };
  }
}

/**
 * Walk out along a bearing in steps of about `step` true metres, to `reach` chart metres. Returns the samples' chart
 * radii, heights and dryness.
 */
function walk(s: Sampler, c: number, sn: number, reach: number, step: number): { r: number[]; h: number[]; dry: boolean[] } {
  const r: number[] = [];
  const h: number[] = [];
  const dry: boolean[] = [];
  for (let q = 0; q <= reach; ) {
    const x = snap(q * c);
    const z = snap(q * sn);
    const a = s.at(x, z);
    r.push(q);
    h.push(a.h);
    dry.push(a.dry);
    q = snap(q + step / s.chart.scaleAt(x, z));
  }
  return { r, h, dry };
}

/** Where a walked bearing stops: the target, the sea (a long run of water), or the foot of high ground. */
function stop(w: { r: number[]; h: number[]; dry: boolean[] }, target: number, min: number, high: number, seaRun: number, step: number): Ray {
  let wetFrom = -1;
  for (let i = 0; i < w.r.length; i++) {
    const r = w.r[i];
    if (!w.dry[i]) {
      if (wetFrom < 0) wetFrom = i;
      // A run of water long enough is the sea; its start is the shore.
      if ((i - wetFrom + 1) * step >= seaRun) {
        const shore = w.r[wetFrom];
        // Water just beyond the target pulls the city to it too: a shore a few metres past the edge is a shore.
        if (shore - OUTLINE.shoreMargin <= target + OUTLINE.shoreReach) return { r: Math.max(min, snap(shore - OUTLINE.shoreMargin)), sea: true };
        return { r: target, sea: false };
      }
      continue;
    }
    wetFrom = -1;
    if (r > target) break;
    if (w.h[i] > high && r >= min) {
      // The foot of the rise: back to where the ground was last within half the climb of the level.
      let j = i;
      while (j > 0 && w.h[j - 1] > high / 2 && w.r[j - 1] >= min) j--;
      return { r: Math.max(min, w.r[j]), sea: false };
    }
  }
  return { r: target, sea: false };
}

/** Circular Gaussian smoothing with a deviation of `sigma` samples. */
function smooth(values: readonly number[], sigma: number): number[] {
  const n = values.length;
  const reach = Math.ceil(sigma * 3);
  const w: number[] = [];
  for (let d = -reach; d <= reach; d++) w.push(snapUnit(Math.exp(-(d * d) / (2 * sigma * sigma))));
  let total = 0;
  for (const v of w) total += v;
  return values.map((_, i) => {
    let sum = 0;
    for (let d = -reach; d <= reach; d++) sum += values[(((i + d) % n) + n) % n] * w[d + reach];
    return snap(sum / total);
  });
}

/** Candidate centres: a Fibonacci sphere, snapped. */
function candidates(n: number): Vec3[] {
  const out: Vec3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const a = golden * i;
    out.push([snapUnit(Math.cos(a) * r), snapUnit(y), snapUnit(Math.sin(a) * r)]);
  }
  return out;
}

function snappedChart(centre: Vec3, radius: number): CityChart {
  const d = chartData(centre, radius, CHART_K);
  const s = (v: Vec3): Vec3 => [snapUnit(v[0]), snapUnit(v[1]), snapUnit(v[2])];
  return cityChart({ centre: s(d.centre), east: s(d.east), south: s(d.south), radius: snap(radius), k: CHART_K });
}

/** How good a city the rays describe: room, a fifth to a half of shore, little to cut. Higher is better. */
function judge(rays: readonly Ray[], target: number, cutPerM2: number): number {
  let sum = 0;
  let sea = 0;
  for (const r of rays) {
    sum += r.r;
    if (r.sea) sea++;
  }
  const room = sum / rays.length / target;
  const share = sea / rays.length;
  const off = share < 0.2 ? 0.2 - share : share > 0.5 ? share - 0.5 : 0;
  return snap(100 * (room - 2.5 * off - 0.08 * cutPerM2));
}

/**
 * Pick the city's site, or null when no candidate has a dry core. `seed` breaks nothing: the site is the planet's
 * best, whatever the seed (ties go to the lower candidate).
 */
export function pickSite(site: CitySite): SitePick | null {
  const R = site.radius;
  const target = chartRadius(Math.min(OUTLINE.maxArc, OUTLINE.metres / R), R);
  const min = chartRadius(OUTLINE.min, R);
  const core = snap(min * 0.6);
  const coarse = bearingTable(SITE.bearings);
  const scored: { i: number; score: number; centre: Vec3 }[] = [];
  const cands = candidates(SITE.candidates);
  const probe: Vec3 = [0, 0, 0];
  cands.forEach((c, i) => {
    probe[0] = c[0];
    probe[1] = c[1];
    probe[2] = c[2];
    if (!site.isLand(probe)) return;
    const s = new Sampler(site, snappedChart(c, R));
    const rays: Ray[] = [];
    let cut = 0;
    let n = 0;
    for (let b = 0; b < SITE.bearings; b++) {
      const w = walk(s, coarse[b * 2], coarse[b * 2 + 1], snap(target * 1.15), SITE.coarseStep);
      for (let k = 0; k < w.r.length && w.r[k] <= core; k++) if (!w.dry[k]) return;
      const ray = stop(w, target, min, LEVEL.aboveSea + OUTLINE.hill, OUTLINE.seaRun, SITE.coarseStep);
      rays.push(ray);
      for (let k = 0; k < w.r.length && w.r[k] <= ray.r; k++) {
        cut += Math.max(0, w.h[k] - LEVEL.aboveSea);
        n++;
      }
    }
    scored.push({ i, score: judge(rays, target, n ? cut / n : 0), centre: c });
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  let best: SitePick | null = null;
  for (const cand of scored.slice(0, SITE.finalists)) {
    const pick = outlineAt(site, cand.centre, target, min);
    if (!pick) continue;
    if (!best || pick.score > best.score) best = pick;
  }
  return best;
}

/** The full outline, level and score of a centre. */
function outlineAt(site: CitySite, centre: Vec3, target: number, min: number): SitePick | null {
  const R = site.radius;
  const chart = snappedChart(centre, R);
  const s = new Sampler(site, chart);
  const n = OUTLINE.bearings;
  const table = bearingTable(n);
  const walks = [];
  for (let b = 0; b < n; b++) walks.push(walk(s, table[b * 2], table[b * 2 + 1], snap(target * 1.2), SITE.step));
  // The level: a little above the sea, or the dry ground's median inside the target if that is higher (to a cap).
  const heights: number[] = [];
  for (const w of walks) for (let k = 0; k < w.r.length && w.r[k] <= target; k++) if (w.dry[k]) heights.push(w.h[k]);
  if (heights.length === 0) return null;
  heights.sort((a, b) => a - b);
  const median = heights[heights.length >> 1];
  const above = snap(Math.min(LEVEL.cap, Math.max(LEVEL.aboveSea, median)));
  const rays = walks.map((w) => stop(w, target, min, above + OUTLINE.hill, OUTLINE.seaRun, SITE.step));
  // Smoothed, a narrow inlet's short rays are averaged up past the water: that is filled in (and counted as fill).
  const radius = smooth(
    rays.map((r) => r.r),
    OUTLINE.smooth,
  ).map((r) => Math.max(min, r));
  // Shore wherever the sea stopped the ray near the outline, or under it (where the minimum reaches over the water).
  const shore = rays.map((r, i) => (r.sea && r.r <= radius[i] + OUTLINE.shoreReach ? 1 : 0));
  // A lone shore bearing between inland ones (or the other way round) is noise: follow the neighbours.
  const clean = shore.map((v, i) => (shore[(i + n - 1) % n] === shore[(i + 1) % n] ? shore[(i + 1) % n] : v));
  // Cut and fill inside the outline, over the samples (each stands for a sector of its step).
  let cut = 0;
  let fill = 0;
  walks.forEach((w, b) => {
    for (let k = 1; k < w.r.length && w.r[k] <= radius[b]; k++) {
      const dr = w.r[k] - w.r[k - 1];
      const sc = chart.scaleAt(w.r[k] * table[b * 2], w.r[k] * table[b * 2 + 1]);
      const dA = ((2 * Math.PI) / n) * w.r[k] * dr * sc * sc;
      const d = w.h[k] - above;
      if (d > 0) cut += d * dA;
      else fill += -d * dA;
    }
  });
  let sum = 0;
  let sea = 0;
  for (let b = 0; b < n; b++) {
    sum += radius[b];
    sea += clean[b];
  }
  const level = snap(site.seaRadius + above);
  // The plan's chart is true at the city's level, not the planet's radius: chart metres grow with it.
  const f = level / R;
  const mean = snap((sum / n) * f);
  const area = Math.PI * mean * mean;
  return {
    chart: snappedChart(centre, level),
    level,
    outline: { radius: radius.map((r) => snap(r * f)), shore: clean },
    mean,
    shoreShare: snap(sea / n),
    cut: Math.round(cut),
    fill: Math.round(fill),
    score: judge(rays, target, cut / area),
  };
}
