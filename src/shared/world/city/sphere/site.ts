/**
 * Where the planet's city goes: choosing its centre is choosing the wild quarter, the cap round the opposite point.
 *
 * Every candidate centre (a Fibonacci sphere) is judged by what the city needs, most first:
 * - two gates: bearings where the ground just beyond the outline is dry, far apart (120° is the aim), with a dry way
 *   between them through the wild quarter (the Loop's way home);
 * - a wild quarter that is land for a half to two thirds;
 * - an outline that is shore for a fifth to a half of its length.
 * The cheap judgement (a few dozen samples) picks the finalists; they are judged again in full. There is always a
 * pick: a planet with no good wild quarter gets the best there is (and a causeway, see the plan).
 *
 * The outline is a circle at the share's reach (a first cut: it does not yet give way to the coast).
 */
import type { Vec3 } from '../../../math';
import { snap, snapUnit } from '../geom';
import type { CitySite } from '../types';
import { TAU, frameAt, polarDir } from './frame';
import { PLANET_CITY, SITE } from './params';
import type { CityFrame } from './types';

export interface SitePick {
  frame: CityFrame;
  level: number;
  /** The outline's reach (metres along the ground), and per bearing (SITE.bearings of them) its shore, whether the
   * way out is dry, and which dry stretch of the wild quarter that way out reaches (-1: none). */
  reach: number;
  shore: number[];
  dry: boolean[];
  comp: number[];
  shoreShare: number;
  wildLand: number;
  cut: number;
  fill: number;
  score: number;
}

/** The ground beyond the outline on rings: per ring its distance and the bearings it is sampled at. */
interface Wild {
  rings: { rho: number; m: number; first: number }[];
  land: Uint8Array;
}

export function pickSite(site: CitySite): SitePick {
  const level = snap(site.seaRadius + PLANET_CITY.aboveSea);
  const reach = snap(level * Math.acos(1 - 2 * PLANET_CITY.share));
  const cands = candidates(SITE.candidates);
  const quick = cands.map((c, i) => ({ i, c, score: quickScore(site, frameAt(c), level, reach) }));
  quick.sort((a, b) => b.score - a.score || a.i - b.i);
  let best: SitePick | null = null;
  let bestI = -1;
  for (const q of quick.slice(0, SITE.finalists)) {
    const pick = judge(site, frameAt(q.c), level, reach);
    if (!best || pick.score > best.score || (pick.score === best.score && q.i < bestI)) {
      best = pick;
      bestI = q.i;
    }
  }
  // Cut and fill for the one that won (they are reported, not judged: one level is poured whatever they come to).
  const { cut, fill } = cutFill(site, best!.frame, level, reach);
  return { ...best!, cut: Math.round(cut), fill: Math.round(fill) };
}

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

/** Points short of `aim` lose a point per hundredth outside [lo, hi]. */
function band(v: number, lo: number, hi: number): number {
  return v < lo ? lo - v : v > hi ? v - hi : 0;
}

const probe: Vec3 = [0, 0, 0];

/** A few dozen samples: the wild quarter's land, the outline's shore, and how much of the way out is dry. */
function quickScore(site: CitySite, f: CityFrame, level: number, reach: number): number {
  const far = Math.PI * level;
  let land = 0;
  let all = 0;
  for (let rho = reach + 12; rho < far - 4; rho += 18) {
    const m = Math.max(4, Math.round((TAU * level * Math.sin(rho / level)) / 18));
    for (let k = 0; k < m; k++) {
      all++;
      if (site.isLand(polarDir(f, level, snap(rho), snapUnit((TAU * (k + 0.5)) / m), probe))) land++;
    }
  }
  all++;
  if (site.isLand(polarDir(f, level, far, 0, probe))) land++;
  const n = 24;
  let shore = 0;
  let dry = 0;
  for (let b = 0; b < n; b++) {
    const t = snapUnit((TAU * b) / n);
    const wet = !site.isLand(polarDir(f, level, reach + 3, t, probe));
    if (wet) shore++;
    else if (site.isLand(polarDir(f, level, reach + SITE.gateReach, t, probe))) dry++;
  }
  const wl = land / all;
  return snap(100 * (Math.min(dry, 6) / 6) - 100 * band(wl, 0.5, 0.67) - 60 * band(shore / n, 0.2, 0.5));
}

/** The full judgement of one centre. */
function judge(site: CitySite, f: CityFrame, level: number, reach: number): SitePick {
  const n = SITE.bearings;
  const wild = wildRings(site, f, level, reach);
  const comps = label(wild);
  const shore: number[] = [];
  const dry: boolean[] = [];
  const comp: number[] = [];
  for (let b = 0; b < n; b++) {
    const t = snapUnit((TAU * b) / n);
    let wet = false;
    for (let d = 1; d <= SITE.shoreReach && !wet; d += 2) wet = !site.isLand(polarDir(f, level, reach + d, t, probe));
    shore.push(wet ? 1 : 0);
    let ok = !wet;
    for (let d = 4; d <= SITE.gateReach && ok; d += 5) ok = site.isLand(polarDir(f, level, reach + d, t, probe));
    dry.push(ok);
    comp.push(ok ? compAt(wild, comps, t) : -1);
  }
  let landN = 0;
  for (let i = 0; i < wild.land.length; i++) landN += wild.land[i];
  const wildLand = Math.round((landN / Math.max(1, wild.land.length)) * 1e4) / 1e4;
  let sh = 0;
  for (const s of shore) sh += s;
  const shoreShare = Math.round((sh / n) * 1e4) / 1e4;
  // The best pair of gates: dry, joined through the wild quarter, as far apart as the aim.
  let pair = 0;
  for (let a = 0; a < n; a++) {
    if (!dry[a]) continue;
    for (let b = a + 1; b < n; b++) {
      if (!dry[b]) continue;
      const sep = Math.min(b - a, n - (b - a)) * (360 / n);
      if (sep < SITE.gateApart) continue;
      const joined = comp[a] >= 0 && comp[a] === comp[b];
      pair = Math.max(pair, (joined ? 100 : 45) + Math.min(sep, SITE.gateAim) / 6);
    }
  }
  if (pair === 0 && dry.some((d) => d)) pair = 25;
  const score = snap(pair - 100 * band(wildLand, 0.5, 0.67) - 80 * band(shoreShare, 0.2, 0.5));
  return { frame: f, level, reach, shore, dry, comp, shoreShare, wildLand, cut: 0, fill: 0, score };
}

/** Land samples on rings from just beyond the outline to the far point. */
function wildRings(site: CitySite, f: CityFrame, level: number, reach: number): Wild {
  const far = Math.PI * level;
  const rings: Wild['rings'] = [];
  const land: number[] = [];
  for (let rho = reach + 4; rho < far; rho += SITE.wildStep) {
    const r = snap(rho);
    const m = Math.max(3, Math.round((TAU * level * Math.sin(r / level)) / SITE.wildStep));
    rings.push({ rho: r, m, first: land.length });
    for (let k = 0; k < m; k++) land.push(site.isLand(polarDir(f, level, r, snapUnit((TAU * k) / m), probe)) ? 1 : 0);
  }
  return { rings, land: Uint8Array.from(land) };
}

/** Connected stretches of land over the rings: neighbours along a ring and to the nearest bearings on the next. */
function label(w: Wild): Int32Array {
  const out = new Int32Array(w.land.length).fill(-1);
  let next = 0;
  const stack: number[] = [];
  for (let s = 0; s < w.land.length; s++) {
    if (!w.land[s] || out[s] >= 0) continue;
    out[s] = next;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      let ri = 0;
      while (ri + 1 < w.rings.length && w.rings[ri + 1].first <= i) ri++;
      const ring = w.rings[ri];
      const k = i - ring.first;
      const nb: number[] = [ring.first + ((k + 1) % ring.m), ring.first + ((k + ring.m - 1) % ring.m)];
      for (const rj of [ri - 1, ri + 1]) {
        if (rj < 0 || rj >= w.rings.length) continue;
        const o = w.rings[rj];
        const c = Math.round(((k + 0) / ring.m) * o.m);
        for (const d of [-1, 0, 1]) nb.push(o.first + ((((c + d) % o.m) + o.m) % o.m));
      }
      for (const j of nb) {
        if (w.land[j] && out[j] < 0) {
          out[j] = next;
          stack.push(j);
        }
      }
    }
    next++;
  }
  return out;
}

function compAt(w: Wild, comps: Int32Array, theta: number): number {
  const ring = w.rings[0];
  if (!ring) return -1;
  const k = Math.round((theta / TAU) * ring.m) % ring.m;
  return comps[ring.first + k];
}

/** Natural ground above the level inside the outline (cut) and sea and hollows below it (fill), in cubic metres. */
function cutFill(site: CitySite, f: CityFrame, level: number, reach: number): { cut: number; fill: number } {
  let cut = 0;
  let fill = 0;
  const step = SITE.fillStep;
  for (let rho = step / 2; rho < reach; rho += step) {
    const circ = TAU * level * Math.sin(rho / level);
    const m = Math.max(1, Math.round(circ / step));
    const dA = (circ / m) * step;
    for (let k = 0; k < m; k++) {
      const d = site.groundRadius(polarDir(f, level, snap(rho), snapUnit((TAU * (k + 0.5)) / m), probe)) - level;
      if (d > 0) cut += d * dA;
      else fill -= d * dA;
    }
  }
  return { cut: snap(cut), fill: snap(fill) };
}
