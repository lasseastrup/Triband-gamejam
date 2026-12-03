/**
 * The skeleton: the roads every cell shares, laid out on the sphere round the city's centre from snapped distances
 * and bearings.
 *
 * - **The Ring** round the central plaza, a boulevard.
 * - **Ring roads** further out, one distance from the centre each, 40 to 55 m apart; the outermost is **the Edge
 *   Road**, a verge's or a quay's width in from the outline.
 * - **Radials** along bearings (meridians of the centre): the primary ones from the Ring to the Edge Road, and more
 *   that begin on a ring road further out, so no cell is much wider than SKELETON.cellMax. Two primary radials that
 *   end in dry gates far apart are the main street, boulevards.
 * - **Cells**: what lies between two ring roads and two radials, and the middle inside the Ring.
 *
 * Every road is split at its junctions into pieces sampled at most SKELETON.step apart, so a junction is always one
 * of a road's points and two cells that share a road take the very same points for their sides.
 */
import type { Vec3 } from '../../../math';
import { snap, snapUnit } from '../geom';
import { ROAD_CLASSES, halfWidth } from '../params';
import { TAU, polarDir } from './frame';
import { SITE, SKELETON } from './params';
import type { SitePick } from './site';
import type { RoadClass, SphereRoadRole } from './types';

/** A point of a skeleton road: its distance and bearing, and its direction. */
export interface SkelPoint {
  rho: number;
  theta: number;
  dir: Vec3;
}

export interface SkelRoad {
  id: number;
  role: SphereRoadRole;
  cls: RoadClass;
  pts: SkelPoint[];
  /** Junction keys along it, with their point index. */
  junctions: { key: string; at: number }[];
  /** For a radial: its bearing and whether it starts at the Ring. */
  theta: number;
  primary: boolean;
}

export interface SkelSide {
  road: number;
  pts: SkelPoint[];
}

export interface SkelCell {
  band: number;
  theta0: number;
  theta1: number;
  /** Counter-clockwise round the cell as seen from above: inner arc, the radial at theta1 outward, the outer arc back,
   * the radial at theta0 inward. The middle cell has one side per Ring road. */
  sides: SkelSide[];
  inner: number;
  outer: number;
}

export interface Skeleton {
  rhos: number[];
  /** Bearings of the radials bounding the cells of band b (b = 1..bands), sorted, with their road ids. */
  radials: { theta: number; road: number }[][];
  bands: number;
  roads: SkelRoad[];
  junctions: Map<string, Vec3>;
  cells: SkelCell[];
  /** The Edge Road's distance from the centre at a bearing, and the shore's ease (0 inland, 1 at the shore) there. */
  edgeRho: (theta: number) => number;
  ease: (theta: number) => number;
  /** Primary radial road ids, and the two main-street radials (road ids, -1 when there is no second). */
  primaries: number[];
  main: [number, number];
  /** The quay's width on this planet (narrower where much of the outline is shore). */
  quay: number;
}

const keyOf = (rho: number, theta: number) => `${rho}|${theta}`;

export function planSkeleton(pick: SitePick, seed: number): Skeleton {
  const { frame, level, reach } = pick;
  const n = SITE.bearings;
  // The Edge Road: in from the outline by a verge or a quay, eased along the shore.
  const quay = pick.shoreShare > 0.4 ? 6 : SKELETON.quay;
  const easeB: number[] = [];
  for (let b = 0; b < n; b++) {
    let w = 0;
    let tw = 0;
    const s = SKELETON.ease;
    for (let d = -3 * s; d <= 3 * s; d++) {
      const k = snapUnit(Math.exp(-(d * d) / (2 * s * s)));
      w += pick.shore[(((b + d) % n) + n) % n] * k;
      tw += k;
    }
    easeB.push(snapUnit(w / tw));
  }
  const ease = (theta: number): number => {
    const t = (theta / TAU) * n;
    const i = Math.floor(t) % n;
    const f = t - Math.floor(t);
    return easeB[i] + (easeB[(i + 1) % n] - easeB[i]) * f;
  };
  const avenue = halfWidth(ROAD_CLASSES.avenue);
  const edgeRho = (theta: number): number => snap(reach - (SKELETON.verge + (quay - SKELETON.verge) * ease(theta)) - avenue);

  // Ring roads: the Ring, then bands about SKELETON.band apart out to the Edge Road (its least distance).
  let edgeMin = Infinity;
  for (let b = 0; b < n; b++) edgeMin = Math.min(edgeMin, edgeRho((TAU * b) / n));
  const span = edgeMin - SKELETON.ring;
  let bands = Math.max(1, Math.round(span / SKELETON.band));
  if (span / bands > SKELETON.bandMax) bands++;
  if (bands > 1 && span / bands < SKELETON.bandMin) bands--;
  const spacing = span / bands;
  const rhos = [SKELETON.ring];
  for (let k = 1; k < bands; k++) rhos.push(snap(SKELETON.ring + k * spacing));

  // Primary radials, turned so the main street's gates fall on dry bearings far apart.
  const ringCirc = TAU * level * Math.sin(SKELETON.ring / level);
  const n0 = Math.min(SKELETON.maxRadials, Math.max(SKELETON.minRadials, Math.round(ringCirc / SKELETON.side)));
  const { offset, main } = turnPrimaries(pick, n0, seed);
  const prim: number[] = [];
  for (let i = 0; i < n0; i++) prim.push(snapUnit((offset + (TAU * i) / n0) % TAU));
  prim.sort((a, b) => a - b);
  const mainThetas = main.map((i) => (i < 0 ? -1 : snapUnit((offset + (TAU * i) / n0) % TAU)));

  // Radial bearings per band: the primaries, then each sector split where it is too wide.
  const outerOf = (b: number) => (b < bands ? rhos[b] : reach);
  const thetasByBand: number[][] = [prim];
  for (let b = 2; b <= bands; b++) {
    const prev = thetasByBand[b - 2];
    const next: number[] = [];
    const lo = rhos[b - 1];
    const hi = outerOf(b);
    // The widest a ring is between lo and hi: at a quarter turn from the centre if the band reaches it.
    const q = (Math.PI / 2) * level;
    const widest = level * Math.sin((lo <= q && q <= hi ? q : Math.abs(lo - q) < Math.abs(hi - q) ? lo : hi) / level);
    for (let i = 0; i < prev.length; i++) {
      const a = prev[i];
      const z = i + 1 < prev.length ? prev[i + 1] : prev[0] + TAU;
      const parts = Math.max(1, Math.ceil(snap((z - a) * widest) / SKELETON.cellMax));
      for (let p = 0; p < parts; p++) next.push(snapUnit((a + ((z - a) * p) / parts) % TAU));
    }
    next.sort((x, y) => x - y);
    thetasByBand.push(next);
  }

  const junctions = new Map<string, Vec3>();
  const roads: SkelRoad[] = [];
  const point = (rho: number, theta: number): SkelPoint => {
    const r = snap(rho);
    const t = snapUnit(theta);
    return { rho: r, theta: t, dir: polarDir(frame, level, r, t) };
  };
  const junction = (p: SkelPoint): string => {
    const k = keyOf(p.rho, p.theta);
    if (!junctions.has(k)) junctions.set(k, p.dir);
    return k;
  };
  // A little under the step: the Edge Road leans in and out with the shore, and the rounding of snapped points.
  const step = SKELETON.step * 0.95;

  // Arcs at a distance (rho fixed) or along the Edge Road (rho by bearing), between bearings a < b (b may pass 2π).
  const arc = (rhoAt: (t: number) => number, a: number, b: number): SkelPoint[] => {
    const mid = rhoAt((a + b) / 2);
    const m = Math.max(1, Math.ceil(((b - a) * level * Math.sin(mid / level)) / step));
    const out: SkelPoint[] = [];
    for (let i = 0; i <= m; i++) {
      const t = i === m ? b : a + ((b - a) * i) / m;
      const tt = snapUnit(t % TAU);
      out.push(point(rhoAt(tt), tt));
    }
    return out;
  };
  // A ring road (k: index into rhos, or -1 for the Edge Road) from primary i to i + 1, with every radial meeting it.
  const ringRoad = (role: SphereRoadRole, cls: RoadClass, rhoAt: (t: number) => number, i: number, stops: number[]): SkelRoad => {
    const a = prim[i];
    const z = i + 1 < prim.length ? prim[i + 1] : prim[0] + TAU;
    const inside = stops.map((t) => (t < a ? t + TAU : t)).filter((t) => t > a && t < z);
    const cuts = [a, ...inside.sort((x, y) => x - y), z];
    const pts: SkelPoint[] = [];
    const js: { key: string; at: number }[] = [];
    for (let c = 0; c + 1 < cuts.length; c++) {
      const piece = arc(rhoAt, cuts[c], cuts[c + 1]);
      if (c > 0) piece.shift();
      else pts.push(piece.shift()!);
      // The junction this piece starts at is the road's last point so far.
      js.push({ key: junction(pts[pts.length - 1]), at: pts.length - 1 });
      pts.push(...piece);
    }
    js.push({ key: junction(pts[pts.length - 1]), at: pts.length - 1 });
    const road: SkelRoad = { id: roads.length, role, cls, pts, junctions: js, theta: -1, primary: false };
    roads.push(road);
    return road;
  };

  // The Ring, the ring roads and the Edge Road, a road per primary sector each.
  const all = (b: number) => thetasByBand[Math.min(b, bands) - 1];
  for (let k = 0; k < bands; k++) {
    // Radials meeting ring k: those of the band inside it and of the band outside it.
    const stops = [...new Set([...(k > 0 ? all(k) : []), ...all(k + 1)])];
    // The classes as a hierarchy: the Ring a boulevard, one ring road in the middle of a large planet an avenue,
    // the rest streets.
    const cls: RoadClass = k === 0 ? 'boulevard' : bands >= 4 && k === Math.floor(bands / 2) ? 'avenue' : 'street';
    for (let i = 0; i < prim.length; i++) ringRoad(k === 0 ? 'ring' : 'band', cls, () => rhos[k], i, stops);
  }
  const edgeStops = all(bands);
  for (let i = 0; i < prim.length; i++) ringRoad('edge', 'avenue', edgeRho, i, edgeStops);

  // Radials: from the ring road they begin on to the Edge Road, with a junction at every ring road they cross.
  const radialOf = new Map<number, number>();
  for (let b = 1; b <= bands; b++) {
    for (const t of thetasByBand[b - 1]) {
      if (radialOf.has(t)) continue;
      const stopsR = [...rhos.slice(b - 1), edgeRho(t)];
      const pts: SkelPoint[] = [];
      const js: { key: string; at: number }[] = [];
      for (let c = 0; c + 1 < stopsR.length; c++) {
        const r0 = stopsR[c];
        const r1 = stopsR[c + 1];
        const m = Math.max(1, Math.ceil((r1 - r0) / step));
        for (let i = c === 0 ? 0 : 1; i <= m; i++) pts.push(point(i === m ? r1 : r0 + ((r1 - r0) * i) / m, t));
        if (c === 0) js.push({ key: junction(pts[0]), at: 0 });
        js.push({ key: junction(pts[pts.length - 1]), at: pts.length - 1 });
      }
      const isMain = t === mainThetas[0] || t === mainThetas[1];
      const road: SkelRoad = { id: roads.length, role: 'radial', cls: isMain ? 'boulevard' : b === 1 ? 'avenue' : 'street', pts, junctions: js, theta: t, primary: b === 1 };
      roads.push(road);
      radialOf.set(t, road.id);
    }
  }
  const radials = thetasByBand.map((ts) => ts.map((theta) => ({ theta, road: radialOf.get(theta)! })));
  const primaries = prim.map((t) => radialOf.get(t)!);
  const mainRoads: [number, number] = [mainThetas[0] >= 0 ? radialOf.get(mainThetas[0])! : -1, mainThetas[1] >= 0 ? radialOf.get(mainThetas[1])! : -1];

  // Cells: the middle, then every band's sectors.
  const ringRoads = roads.filter((r) => r.role === 'ring');
  const cells: SkelCell[] = [{ band: 0, theta0: 0, theta1: TAU, sides: ringRoads.map((r) => ({ road: r.id, pts: r.pts })), inner: 0, outer: SKELETON.ring }];
  // The ring road (by role and distance) that runs through bearing t.
  const roadAt = (role: SphereRoadRole, rho: number, t: number): SkelRoad => {
    let best: SkelRoad | null = null;
    for (const r of roads) {
      if (r.role !== role || (role !== 'edge' && r.pts[0].rho !== rho)) continue;
      const a = r.pts[0].theta;
      let z = r.pts[r.pts.length - 1].theta;
      let tt = t;
      if (z <= a) z += TAU;
      if (tt < a) tt += TAU;
      if (tt >= a && tt < z) best = r;
    }
    return best!;
  };
  const between = (r: SkelRoad, a: number, z: number): SkelPoint[] => {
    // The road's points from bearing a to bearing z (both junctions on it), in the road's own order.
    const i = r.pts.findIndex((p) => p.theta === a);
    const j = r.pts.findIndex((p, k) => k > i && p.theta === z);
    return r.pts.slice(i, j + 1);
  };
  const radialBetween = (road: SkelRoad, r0: number, r1: number): SkelPoint[] => {
    const i = road.pts.findIndex((p) => p.rho === r0);
    const j = road.pts.findIndex((p) => p.rho === r1);
    return road.pts.slice(i, j + 1);
  };
  for (let b = 1; b <= bands; b++) {
    const ts = thetasByBand[b - 1];
    const innerRole: SphereRoadRole = b === 1 ? 'ring' : 'band';
    const outerRole: SphereRoadRole = b === bands ? 'edge' : 'band';
    for (let i = 0; i < ts.length; i++) {
      const a = ts[i];
      const z = i + 1 < ts.length ? ts[i + 1] : ts[0];
      const mid = snapUnit(((a + (z > a ? z : z + TAU)) / 2) % TAU);
      const inner = roadAt(innerRole, rhos[b - 1], mid);
      const outer = roadAt(outerRole, b < bands ? rhos[b] : -1, mid);
      const ra = roads[radialOf.get(a)!];
      const rz = roads[radialOf.get(z)!];
      const rIn = rhos[b - 1];
      const rOutA = b < bands ? rhos[b] : edgeRho(a);
      const rOutZ = b < bands ? rhos[b] : edgeRho(z);
      const sides: SkelSide[] = [
        { road: inner.id, pts: between(inner, a, z) },
        { road: rz.id, pts: radialBetween(rz, rIn, rOutZ) },
        { road: outer.id, pts: between(outer, a, z).reverse() },
        { road: ra.id, pts: radialBetween(ra, rIn, rOutA).reverse() },
      ];
      cells.push({ band: b, theta0: a, theta1: z, sides, inner: rIn, outer: b < bands ? rhos[b] : reach });
    }
  }
  return { rhos, radials, bands, roads, junctions, cells, edgeRho, ease, primaries, main: mainRoads, quay };
}

/**
 * The primaries' turn: of the turns a 64th of a sector apart, the one whose pair of primaries both end on dry
 * bearings joined round the wild quarter, as far apart as the aim; then the most primaries on dry bearings. Returns
 * the turn and the two main-street primaries (indices; -1 when none is dry).
 */
function turnPrimaries(pick: SitePick, n0: number, seed: number): { offset: number; main: [number, number] } {
  const n = SITE.bearings;
  const sector = TAU / n0;
  let best = { score: -1, offset: 0, main: [-1, -1] as [number, number] };
  const steps = 32;
  // Ties go to the turn nearest the seed's own, so planets differ.
  const own = (((seed >>> 0) % 997) / 997) * sector;
  for (let s = 0; s < steps; s++) {
    const offset = snapUnit((own + (sector * s) / steps) % sector);
    const at = (i: number) => Math.round(((offset + sector * i) / TAU) * n) % n;
    let dryN = 0;
    for (let i = 0; i < n0; i++) if (pick.dry[at(i)]) dryN++;
    let pairScore = 0;
    let pair: [number, number] = [-1, -1];
    for (let i = 0; i < n0; i++) {
      if (!pick.dry[at(i)]) continue;
      if (pair[0] < 0) pair = [i, -1];
      for (let j = i + 1; j < n0; j++) {
        if (!pick.dry[at(j)]) continue;
        const sep = (Math.min(j - i, n0 - (j - i)) * 360) / n0;
        const joined = pick.comp[at(i)] >= 0 && pick.comp[at(i)] === pick.comp[at(j)];
        const sc = (joined ? 1000 : 500) + Math.min(sep, SITE.gateAim);
        if (sc > pairScore) {
          pairScore = sc;
          pair = [i, j];
        }
      }
    }
    const score = pairScore + dryN;
    if (score > best.score) best = { score, offset, main: pair };
  }
  // No dry primary at all: the first two far apart, to be reached by causeways.
  if (best.main[0] < 0) best.main = [0, Math.floor(n0 / 2)];
  return best;
}
