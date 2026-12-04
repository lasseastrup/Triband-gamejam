/**
 * The skeleton: the roads every cell shares, from the neighbourhood mesh (mesh.ts).
 *
 * - **Cells** are the mesh's cells, the middle (cell 0) first. A cell's band is how many cells lie between it and
 *   the middle (1: it touches the middle).
 * - **The Ring** is the loop of streets round the middle, a boulevard: its junctions slid along their side streets
 *   onto a fitted oval (never a circle), its line drawn through them in pairs of arcs, so it has no corner.
 * - **Ring roads** (role `band`) are the edges between two bands, **streets outward** (role `radial`) the edges inside
 *   a band, **the Edge Road** (role `edge`) the outline's road, one piece per cell on it.
 * - **Routes** picked through the mesh, each as straight as it allows and eased through its junctions: the main
 *   street's two boulevards from two gates to the Ring, more avenues from the Ring out to the Edge Road (the other
 *   primaries), and one avenue across town between two gates that keeps off the Ring and the other big streets.
 *   Each route's inner junctions are slid onto one fitted curve and its line drawn through them in pairs of arcs.
 * - **The Loop** (the plan's main line) runs gate, boulevard, the shorter way round the Ring, boulevard, gate, its two
 *   corners at the Ring filleted at MESH.loopRadius.
 *
 * Every road is kept as directions at most SKELETON.step apart, junctions among its points, so two cells that share
 * a road take the very same points for their sides.
 */
import { Rng, mixSeed } from '../../../../core/rng';
import type { Vec3 } from '../../../math';
import { snap, snapUnit } from '../geom';
import { ROAD_CLASSES, halfWidth } from '../params';
import { TAU, groundDist, headingTo, polarDir, polarOf } from './frame';
import { planMesh, slerp, unit } from './mesh';
import { MESH, ORGANIC, SITE, SKELETON } from './params';
import type { SitePick } from './site';
import type { CityFrame, RoadClass, SphereRoadRole } from './types';

/** A point of a skeleton road: its distance and bearing from the city's centre, and its direction. */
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
  /** A primary's (a route from the Ring out to a gate): the bearing of its end on the Edge Road. */
  theta: number;
  primary: boolean;
}

export interface SkelSide {
  road: number;
  pts: SkelPoint[];
  /** The cell across it (-1: the Edge Road). */
  other: number;
}

export interface SkelCell {
  band: number;
  /** The bearings and distances from the centre it spans (true metres). */
  theta0: number;
  theta1: number;
  inner: number;
  outer: number;
  /** Counter-clockwise round the cell seen from above; the middle's are the Ring's roads. */
  sides: SkelSide[];
  /** On the Edge Road: `edgeSpan` is the bearings its piece of it runs between (t0 < t1, t1 maybe past 2π). */
  edge: boolean;
  edgeSpan: [number, number] | null;
  /** Its middle (the mean of its corners) and its site. */
  centre: Vec3;
  site: Vec3;
  /** Its longest side toward the middle, and its longest side away from it (indices into sides). */
  inward: number;
  outward: number;
}

export interface Skeleton {
  frame: CityFrame;
  level: number;
  bands: number;
  roads: SkelRoad[];
  junctions: Map<string, Vec3>;
  /** The roads that meet at each junction (by key). */
  meets: Map<string, number[]>;
  cells: SkelCell[];
  /** Cells side by side (sharing an edge of the mesh), sorted. */
  touch: number[][];
  /** The Ring's roads counter-clockwise, and the avenue across town (-1: none). */
  ring: number[];
  across: number;
  /** The Edge Road's distance from the centre at a bearing, and the shore's ease (0 inland, 1 at the shore) there. */
  edgeRho: (theta: number) => number;
  ease: (theta: number) => number;
  /** Primary road ids (routes from the Ring to the Edge Road), and the main street's two (-1 when there is no second). */
  primaries: number[];
  main: [number, number];
  /** Which way round the Ring the Loop runs: 1 in the order of `ring`, -1 against it. */
  loop: number;
  /** The quay's width on this planet (narrower where much of the outline is shore). */
  quay: number;
  /** Where a distance and bearing from the centre lie. */
  place: (rho: number, theta: number) => Vec3;
  strength: number;
  /** The mesh's rebuilds and the decisions left inside their margin (0 when it held). */
  rounds: number;
  bad: number;
  /** Times the mesh was planned again at a lower strength to clear every margin. */
  calmed: number;
}

export function planSkeleton(pick: SitePick, seed: number, strength: number = ORGANIC.strength): Skeleton {
  // The avenue across town must ride like the other avenues (acrossRide): if it does not, the plan is made again
  // without that pair of ends, a few times, and then without the avenue across town.
  const banned: string[] = [];
  for (;;) {
    const sk = skeletonOf(pick, seed, strength, banned);
    if (sk.across < 0 || banned.includes('*')) return sk;
    const r = sk.roads[sk.across];
    if (acrossRides(r, sk.level)) return sk;
    banned.push(banned.length < MESH.acrossTries ? sk.acrossEnds : '*');
  }
}

/**
 * Whether the avenue across town rides like the other avenues: its least radius (over 6 m) MESH.acrossRadius or
 * more, and no corner at a junction (the 3 m about it turning more than MESH.acrossCorner degrees).
 */
function acrossRides(r: SkelRoad, level: number): boolean {
  const P = r.pts;
  const n = P.length;
  const s = [0];
  for (let i = 1; i < n; i++) s.push(s[i - 1] + groundDist(P[i - 1].dir, P[i].dir, level));
  const turn = P.map(() => 0);
  for (let i = 1; i + 1 < n; i++) {
    const a = P[i - 1].dir;
    const b = P[i].dir;
    const c = P[i + 1].dir;
    const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v: Vec3 = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
    const nu = Math.hypot(u[0], u[1], u[2]) || 1;
    const nv = Math.hypot(v[0], v[1], v[2]) || 1;
    const t = Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (nu * nv))));
    const cx = (u[1] * v[2] - u[2] * v[1]) * b[0] + (u[2] * v[0] - u[0] * v[2]) * b[1] + (u[0] * v[1] - u[1] * v[0]) * b[2];
    turn[i] = cx < 0 ? -t : t;
  }
  const over = (lo: number, hi: number): number => {
    let t = 0;
    for (let i = 1; i + 1 < n; i++) if (s[i] >= lo && s[i] <= hi) t += turn[i];
    return Math.abs(t);
  };
  for (let i = 1; i + 1 < n; i++) {
    const t = over(s[i] - 3, s[i] + 3);
    if (t > 0 && 6 / t < MESH.acrossRadius) return false;
  }
  for (const j of r.junctions) {
    if (j.at <= 0 || j.at >= n - 1) continue;
    if ((over(s[j.at] - 1.5, s[j.at] + 1.5) * 180) / Math.PI > MESH.acrossCorner) return false;
  }
  return true;
}

function skeletonOf(pick: SitePick, seed: number, strength: number, banned: string[]): Skeleton & { acrossEnds: string } {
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
  let edgeSum = 0;
  for (let b = 0; b < n; b++) edgeSum += edgeRho((TAU * b) / n);
  const place = (rho: number, theta: number): Vec3 => polarDir(frame, level, rho, theta);

  const mesh = planMesh(frame, level, seed, strength, edgeRho, snap(edgeSum / n), reach);
  const { nodes, edges } = mesh;
  const nc = mesh.cells.length;

  // Bands: cells between it and the middle, counted through the mesh.
  const touch: number[][] = mesh.cells.map(() => []);
  for (const e of edges) {
    if (!touch[e.left].includes(e.right)) touch[e.left].push(e.right);
    if (!touch[e.right].includes(e.left)) touch[e.right].push(e.left);
  }
  for (const t of touch) t.sort((a, b) => a - b);
  const band = new Array<number>(nc).fill(-1);
  band[0] = 0;
  for (let q = [0]; q.length; ) {
    const next: number[] = [];
    for (const c of q) for (const o of touch[c]) if (band[o] < 0) (band[o] = band[c] + 1), next.push(o);
    q = next;
  }
  for (let c = 0; c < nc; c++) if (band[c] < 0) band[c] = 1;
  const bands = Math.max(...band);

  // The Ring: the middle's sides, counter-clockwise.
  const ringSides = mesh.cells[0].sides;
  const ringNodes = ringSides.map((s) => s.from);
  const ringEdges = new Set(ringSides.map((s) => s.edge));

  // Routes through the mesh.
  const adj: { e: number; to: number }[][] = nodes.map(() => []);
  edges.forEach((e, i) => {
    adj[e.a].push({ e: i, to: e.b });
    adj[e.b].push({ e: i, to: e.a });
  });
  const lenOf = edges.map((e) => groundDist(nodes[e.a].dir, nodes[e.b].dir, level));
  const route = (starts: number[], target: number, noEdge: Set<number>, noNode: Set<number>): { nodes: number[]; edges: number[] } | null => {
    // Dijkstra over (edge, the node it arrives at): length plus a cost per turn, so a route runs as straight as it can.
    const key = (e: number, to: number) => e * 2 + (edges[e].b === to ? 1 : 0);
    const cost = new Map<number, number>();
    const prev = new Map<number, number>();
    const open: { k: number; c: number; e: number; to: number }[] = [];
    const push = (k: number, c: number, e: number, to: number, from: number) => {
      const cc = Math.round(c * 1000) / 1000;
      const old = cost.get(k);
      if (old !== undefined && old <= cc) return;
      cost.set(k, cc);
      prev.set(k, from);
      open.push({ k, c: cc, e, to });
    };
    for (const s of starts) for (const a of adj[s]) if (!noEdge.has(a.e) && (!noNode.has(a.to) || a.to === target)) push(key(a.e, a.to), lenOf[a.e], a.e, a.to, -1);
    const done = new Set<number>();
    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i].c < open[bi].c || (open[i].c === open[bi].c && open[i].k < open[bi].k)) bi = i;
      const cur = open.splice(bi, 1)[0];
      if (done.has(cur.k) || cost.get(cur.k) !== cur.c) continue;
      done.add(cur.k);
      if (cur.to === target) {
        const es: number[] = [];
        for (let k = cur.k; k >= 0; k = prev.get(k)!) es.unshift(k >> 1);
        const ns: number[] = [];
        let at = cur.to;
        ns.unshift(at);
        for (let i = es.length - 1; i >= 0; i--) {
          const e = edges[es[i]];
          at = e.a === at ? e.b : e.a;
          ns.unshift(at);
        }
        return { nodes: ns, edges: es };
      }
      const v = cur.to;
      const u = edges[cur.e].a === v ? edges[cur.e].b : edges[cur.e].a;
      const din = headingTo(nodes[v].dir, nodes[u].dir);
      for (const a of adj[v]) {
        if (a.e === cur.e || noEdge.has(a.e) || (noNode.has(a.to) && a.to !== target) || starts.includes(a.to)) continue;
        const dout = headingTo(nodes[v].dir, nodes[a.to].dir);
        const turn = Math.PI - Math.acos(Math.max(-1, Math.min(1, din[0] * dout[0] + din[1] * dout[1] + din[2] * dout[2])));
        push(key(a.e, a.to), cur.c + lenOf[a.e] + MESH.turnCost * turn * turn, a.e, a.to, cur.k);
      }
    }
    return null;
  };

  // The main street's gates: of the streets' ends on the Edge Road, two dry ones joined round the wild quarter, as near
  // the aim apart as they come.
  const crossings = nodes.map((nd, i) => ({ nd, i })).filter((x) => x.nd.crossing).map((x) => x.i);
  const bi = (t: number) => ((Math.round((t / TAU) * n) % n) + n) % n;
  const sep = (a: number, b: number) => {
    const d = Math.abs(nodes[a].theta - nodes[b].theta) % TAU;
    return ((d > Math.PI ? TAU - d : d) * 180) / Math.PI;
  };
  let gate: [number, number] = [-1, -1];
  let gateScore = -1;
  const own = (seed >>> 0) % Math.max(1, crossings.length);
  for (let ii = 0; ii < crossings.length; ii++) {
    const a = crossings[(ii + own) % crossings.length];
    for (let jj = ii + 1; jj < crossings.length; jj++) {
      const b = crossings[(jj + own) % crossings.length];
      const da = pick.dry[bi(nodes[a].theta)];
      const db = pick.dry[bi(nodes[b].theta)];
      const joined = da && db && pick.comp[bi(nodes[a].theta)] >= 0 && pick.comp[bi(nodes[a].theta)] === pick.comp[bi(nodes[b].theta)];
      const s = sep(a, b);
      const sc = (joined ? 2000 : da && db ? 1000 : da || db ? 500 : 0) + (s >= SITE.gateApart ? 200 : 0) - Math.abs(s - SITE.gateAim);
      if (sc > gateScore + 1e-6) {
        gateScore = sc;
        gate = [a, b];
      }
    }
  }

  const routes: { nodes: number[]; edges: number[]; cls: RoadClass; primary: boolean }[] = [];
  const usedE = new Set<number>(ringEdges);
  const usedN = new Set<number>();
  const ringSet = new Set(ringNodes);
  const take = (r: { nodes: number[]; edges: number[] }, cls: RoadClass, primary: boolean) => {
    routes.push({ ...r, cls, primary });
    for (const e of r.edges) usedE.add(e);
    for (const v of r.nodes) usedN.add(v);
  };
  const primaryTo = (target: number, cls: RoadClass): boolean => {
    // From the Ring's junction nearest the gate's bearing (the next nearest if that fails), so it runs out, not round.
    const off = (v: number) => {
      const d = Math.abs(nodes[v].theta - nodes[target].theta) % TAU;
      return d > Math.PI ? TAU - d : d;
    };
    const free = ringNodes.filter((v) => !usedN.has(v)).sort((x, y) => off(x) - off(y) || x - y);
    for (const st of free.slice(0, 2)) {
      const no = new Set([...ringSet, ...usedN]);
      const r = route([st], target, usedE, no);
      if (r) {
        take(r, cls, true);
        return true;
      }
    }
    const starts = free;
    const no = new Set([...ringSet, ...usedN]);
    const r = route(starts, target, usedE, no) ?? route(starts, target, usedE, ringSet);
    if (!r) return false;
    take(r, cls, true);
    return true;
  };
  const main: [number, number] = [-1, -1];
  if (gate[0] >= 0 && primaryTo(gate[0], 'boulevard')) main[0] = 0;
  if (gate[1] >= 0 && primaryTo(gate[1], 'boulevard')) main[1] = routes.length - 1;
  // More primaries, avenues: to the ends farthest round from those taken, a few on a big planet.
  const want = Math.min(ringNodes.length - 1, level > 95 ? 5 : 4);
  const tried = new Set<number>();
  for (let guard = 0; routes.filter((r) => r.primary).length < want && guard < 8; guard++) {
    const ends = routes.map((r) => r.nodes[r.nodes.length - 1]);
    let best = -1;
    let bestD = 45;
    for (const c of crossings) {
      if (usedN.has(c) || tried.has(c)) continue;
      const d = Math.min(...ends.map((e) => sep(c, e)));
      if (d > bestD + 1e-9) {
        bestD = d;
        best = c;
      }
    }
    if (best < 0) break;
    tried.add(best);
    primaryTo(best, 'avenue');
  }
  // The avenue across town: between two free ends a sixth to a third of the way round (as near 115° as they come),
  // off the Ring and the other big streets (it neither touches nor crosses them) and off the Edge Road but at its ends. When the avenues cut off every such way, the last avenue is given up for it, and so on.
  let across = -1;
  let acrossEnds = '';
  let given = 0;
  const nearEdge: number[] = [];
  nodes.forEach((nd, v) => {
    if (nd.crossing || edgeRho(nd.theta) - nd.rho < MESH.acrossOff) nearEdge.push(v);
  });
  const kept = routes.slice();
  const rebuild = () => {
    usedE.clear();
    usedN.clear();
    for (const e of ringEdges) usedE.add(e);
    for (const r of routes) {
      for (const e of r.edges) usedE.add(e);
      for (const v of r.nodes) usedN.add(v);
    }
  };
  for (;;) {
    const ends = routes.map((r) => r.nodes[r.nodes.length - 1]);
    // The pairs, best first (ties by index); the first that a route joins.
    const pairs: { a: number; b: number; sc: number }[] = [];
    for (const a of crossings) {
      for (const b of crossings) {
        if (b <= a || usedN.has(a) || usedN.has(b)) continue;
        const s = sep(a, b);
        if (s < MESH.acrossMin || s > 150 || banned.includes('*') || banned.includes(`${a}-${b}`)) continue;
        const near = Math.min(...ends.map((e) => Math.min(sep(a, e), sep(b, e))));
        pairs.push({ a, b, sc: Math.round((Math.abs(s - 115) + (near < 20 ? 100 : 0)) * 1000) });
      }
    }
    pairs.sort((x, y) => x.sc - y.sc || x.a - y.a || x.b - y.b);
    for (const p of pairs.slice(0, 48)) {
      // Off the Edge Road but at its two ends: no junction within MESH.acrossOff of it, no other street's end on it.
      const no = new Set([...ringSet, ...usedN]);
      for (const v of nearEdge) if (v !== p.a && v !== p.b) no.add(v);
      const r = route([p.a], p.b, usedE, no);
      if (!r) continue;
      across = routes.length;
      acrossEnds = `${p.a}-${p.b}`;
      routes.push({ ...r, cls: 'avenue', primary: false });
      for (const e of r.edges) usedE.add(e);
      break;
    }
    if (across >= 0 || routes.length <= 3 || routes[routes.length - 1].cls !== 'avenue' || given++ >= MESH.acrossGive) break;
    routes.pop();
    rebuild();
  }
  if (across < 0 && routes.length !== kept.length) {
    // None even so: the avenues as they were.
    routes.length = 0;
    routes.push(...kept);
    rebuild();
  }

  // The Ring and the routes made to read as streets laid out on purpose: each is first drawn as a smooth curve (the
  // Ring a low oval round the middle, a route one gentle bend from end to end), then the junctions along it are slid
  // along their side streets onto it, and its line runs through them with the curve's heading, in arcs. Every step is
  // a continuous function of the mesh (no choice), so a last-bit change cannot change it.
  const pts: Vec3[][] = edges.map(() => []);
  const setNode = (v: number, d: Vec3) => {
    const [rho, theta] = polarOf(frame, level, d);
    nodes[v] = { ...nodes[v], dir: d, rho: snap(rho), theta: snapUnit(theta) };
  };
  // The one street at a junction that is not on the line (-1: none, or more than one).
  const sideOf = (v: number, on: Set<number>): number => {
    const side = adj[v].filter((a) => !on.has(a.e));
    return side.length === 1 ? side[0].to : -1;
  };
  // Slide junction v along its side street (toward w) to where f (its signed distance from a curve, in plane P) is 0,
  // at most MESH.slide and MESH.slideShare of the side street, and keeping it MESH.apart from its neighbours on the
  // line (or as far as it was, if nearer).
  const slide = (P: Plane, v: number, w: number, f: (x: number, y: number) => number, nbs: number[]) => {
    const L = groundDist(nodes[v].dir, nodes[w].dir, level);
    const cap = Math.min(MESH.slide, MESH.slideShare * L);
    const p = toPlane(P, nodes[v].dir);
    const q = toPlane(P, nodes[w].dir);
    const ul = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const u = [(q[0] - p[0]) / ul, (q[1] - p[1]) / ul];
    // The plane's metres against the ground's along the side street, near v.
    const k = Math.hypot(...((d) => [d[0] - p[0], d[1] - p[1]])(toPlane(P, unit(slerp(nodes[v].dir, nodes[w].dir, 1 / L))))) || 1;
    let lo = -cap * k;
    let hi = cap * k;
    for (const n of nbs) {
      const c = toPlane(P, nodes[n].dir);
      const dx = p[0] - c[0];
      const dy = p[1] - c[1];
      const lim = Math.min(MESH.apart * k, Math.hypot(dx, dy));
      const b = u[0] * dx + u[1] * dy;
      const disc = b * b - (dx * dx + dy * dy - lim * lim);
      if (disc <= 0) continue;
      const r1 = -b - Math.sqrt(disc);
      const r2 = -b + Math.sqrt(disc);
      // Too close between r1 and r2 (one of them 0 when already nearer than MESH.apart): bar the side it lies on, by
      // its middle, so an ulp at 0 cannot flip which side is barred.
      if (r1 + r2 > 0) hi = Math.min(hi, Math.max(0, r1));
      else lo = Math.max(lo, Math.min(0, r2));
    }
    let s = 0;
    for (let it = 0; it < 8; it++) {
      const h = 0.01;
      const f0 = f(p[0] + s * u[0], p[1] + s * u[1]);
      const f1 = f(p[0] + (s + h) * u[0], p[1] + (s + h) * u[1]);
      const df = (f1 - f0) / h;
      if (Math.abs(df) < 0.05) break;
      s = Math.max(lo, Math.min(hi, s - f0 / df));
    }
    setNode(v, fromPlane(P, p[0] + s * u[0], p[1] + s * u[1]));
  };
  // A line through junctions with the given headings there (unit, on the ground), in pairs of arcs drawn in a chart
  // round each piece; each edge's points from node a to node b.
  const through = (chain: number[], es: number[], heads: Vec3[]) => {
    const m = chain.length;
    for (let k = 0; k < es.length; k++) {
      const u = chain[k];
      const v = chain[(k + 1) % m];
      const a = nodes[u].dir;
      const b = nodes[v].dir;
      const P = planeOf(unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]), b, level);
      const steps = Math.max(1, Math.ceil(groundDist(a, b, level) / 1.8));
      const arcs = biarc(toPlane(P, a), head2(P, a, heads[k]), toPlane(P, b), head2(P, b, heads[(k + 1) % heads.length]));
      const line: Vec3[] = [];
      for (let i = 0; i <= steps; i++) {
        if (i === 0 || i === steps) {
          line.push(i === 0 ? a : b);
          continue;
        }
        const p = arcs(i / steps);
        line.push(fromPlane(P, p[0], p[1]));
      }
      const e = edges[es[k]];
      pts[es[k]] = e.a === u ? line : line.reverse();
    }
  };
  const dir2 = (P: Plane, from: Vec3, to: Vec3): [number, number] => {
    const a = toPlane(P, from);
    const b = toPlane(P, to);
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  // A heading on the ground at d as a direction in plane P.
  const head2 = (P: Plane, d: Vec3, h: Vec3): [number, number] => dir2(P, d, unit([d[0] + h[0] * 1e-4, d[1] + h[1] * 1e-4, d[2] + h[2] * 1e-4]));
  const angle2 = (a: [number, number], b: [number, number]) => Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
  const rot2 = (a: [number, number], t: number): [number, number] => [a[0] * Math.cos(t) - a[1] * Math.sin(t), a[0] * Math.sin(t) + a[1] * Math.cos(t)];
  // Headings on the ground at d: the signed angle from h to g, and h turned by t (the same way round).
  const angle3 = (d: Vec3, h: Vec3, g: Vec3) => Math.atan2(dot3(d, cross(h, g)), dot3(h, g));
  const rot3 = (d: Vec3, h: Vec3, t: number): Vec3 => {
    const s = cross(d, h);
    return unit([h[0] * Math.cos(t) + s[0] * Math.sin(t), h[1] * Math.cos(t) + s[1] * Math.sin(t), h[2] * Math.cos(t) + s[2] * Math.sin(t)]);
  };
  const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
  const deg = Math.PI / 180;

  // The Ring: radius by bearing round the middle of its junctions, r(φ) = a0 + the first two harmonics, the second
  // (the oval) held low and joined by a seeded oval of its own so the Ring is never a circle.
  const ringEdgeSet = new Set(ringSides.map((s) => s.edge));
  let rc: Vec3 = [0, 0, 0];
  for (const v of ringNodes) rc = [rc[0] + nodes[v].dir[0], rc[1] + nodes[v].dir[1], rc[2] + nodes[v].dir[2]];
  const RP = planeOf(unit(rc), nodes[ringNodes[0]].dir, level);
  const coef = ringFit(ringNodes.map((v) => toPlane(RP, nodes[v].dir)));
  {
    const a0 = coef[0];
    const k2 = Math.hypot(coef[3], coef[4]);
    const fitCap = MESH.ringOvalFit * a0;
    if (k2 > fitCap) {
      coef[3] *= fitCap / k2;
      coef[4] *= fitCap / k2;
    }
    const ov = (MESH.ringOval[0] + MESH.ringOval[1] * strength) * a0;
    const phi = (mixSeed(seed, 0x0a1e) / 4294967296) * Math.PI;
    coef[3] = snap(coef[3] + ov * Math.cos(2 * phi));
    coef[4] = snap(coef[4] + ov * Math.sin(2 * phi));
    // No tighter than MESH.ringRadius at the oval's ends (about a0 / (1 + 3 × its share)), yet never a circle.
    const most = Math.max(0.02 * a0, (a0 - MESH.ringRadius) / 3);
    const now = Math.hypot(coef[3], coef[4]);
    if (now > most) {
      coef[3] = snap((coef[3] * most) / now);
      coef[4] = snap((coef[4] * most) / now);
    }
  }
  const ringR = (phi: number) => coef[0] + coef[1] * Math.cos(phi) + coef[2] * Math.sin(phi) + coef[3] * Math.cos(2 * phi) + coef[4] * Math.sin(2 * phi);
  const nr = ringNodes.length;
  ringNodes.forEach((v, i) => {
    const w = sideOf(v, ringEdgeSet);
    if (w >= 0) slide(RP, v, w, (x, y) => Math.hypot(x, y) - ringR(Math.atan2(y, x)), [ringNodes[(i + nr - 1) % nr], ringNodes[(i + 1) % nr]]);
  });
  // Which way the Ring's order runs in its plane, and its heading at a junction in that order.
  let area = 0;
  for (let i = 0; i < nr; i++) {
    const p = toPlane(RP, nodes[ringNodes[i]].dir);
    const q = toPlane(RP, nodes[ringNodes[(i + 1) % nr]].dir);
    area += p[0] * q[1] - p[1] * q[0];
  }
  const ringSign = area >= 0 ? 1 : -1;
  const ringHead = (v: number): [number, number] => {
    const p = toPlane(RP, nodes[v].dir);
    const phi = Math.atan2(p[1], p[0]);
    const h = 1e-4;
    const r0 = ringR(phi - h);
    const r1 = ringR(phi + h);
    const x = r1 * Math.cos(phi + h) - r0 * Math.cos(phi - h);
    const y = r1 * Math.sin(phi + h) - r0 * Math.sin(phi - h);
    const l = Math.hypot(x, y) || 1;
    return [(ringSign * x) / l, (ringSign * y) / l];
  };
  // A direction in the Ring's chart at a junction as a heading on the ground.
  const ringDir = (v: number, d: [number, number]): Vec3 => {
    const p = toPlane(RP, nodes[v].dir);
    return headingTo(nodes[v].dir, fromPlane(RP, p[0] + 0.01 * d[0], p[1] + 0.01 * d[1]));
  };
  through(
    ringNodes,
    ringSides.map((s) => s.edge),
    ringNodes.map((v) => ringDir(v, ringHead(v))),
  );

  // Which way round the Ring the Loop runs (the shorter way, by the Ring's junctions, to the millimetre; ties forward).
  let loop = 1;
  if (main[0] >= 0 && main[1] >= 0) {
    const ia = ringNodes.indexOf(routes[main[0]].nodes[0]);
    const ib = ringNodes.indexOf(routes[main[1]].nodes[0]);
    let lf = 0;
    let lb = 0;
    for (let i = ia; i !== ib; i = (i + 1) % nr) lf += groundDist(nodes[ringNodes[i]].dir, nodes[ringNodes[(i + 1) % nr]].dir, level);
    for (let i = ia; i !== ib; i = (i - 1 + nr) % nr) lb += groundDist(nodes[ringNodes[i]].dir, nodes[ringNodes[(i - 1 + nr) % nr]].dir, level);
    loop = Math.round(lf * 1000) <= Math.round(lb * 1000) ? 1 : -1;
  }
  const outward = (d: Vec3): Vec3 => {
    const h = headingTo(d, frame.centre);
    return [-h[0], -h[1], -h[2]];
  };

  // The routes, the main street first, then the avenue across town. Each is a curve from end to end with one bend
  // fitted to its junctions, that
  // - leaves the Ring within MESH.square of square to it; a main-street boulevard instead leans toward the way the
  //   Loop comes from (the way in) or goes (the way out), so the Loop turns MESH.lean to MESH.lean + MESH.leanSlack
  //   degrees onto and off the Ring, never a right angle, and the junction keeps at least MESH.lean degrees;
  // - meets the Edge Road within MESH.square of square to it.
  // The curve is a cubic in space from end to end with the end headings and a fitted bump, put back on the planet
  // (a route can run a third of the way round it, so no chart holds it). A junction two routes share moves once.
  const moved = new Set<number>(ringNodes);
  // The main street's heading at each of its inner junctions: side streets are turned to meet it near square.
  const boulevardHead = new Map<number, Vec3>();
  const order = routes.map((_, i) => i).sort((a, b) => (a === across ? 1.5 : a) - (b === across ? 1.5 : b));
  for (const ri of order) {
    const r = routes[ri];
    const chain = r.nodes;
    const n = chain.length;
    const A = chain[0];
    const at = (i: number) => nodes[chain[i]].dir;
    // The heading at A along the route, and at B out of it.
    let hA: Vec3;
    if (ringSet.has(A)) {
      const t = ringHead(A);
      const tv: [number, number] = [t[0] * loop, t[1] * loop];
      const p = toPlane(RP, at(0));
      let nv: [number, number] = [tv[1], -tv[0]];
      if (nv[0] * p[0] + nv[1] * p[1] < 0) nv = [-nv[0], -nv[1]];
      const nat = dir2(RP, at(0), at(1));
      const isMain = ri === main[0] || ri === main[1];
      // Measured from the Ring's arm behind the Loop (the way in, and any other route) or ahead of it (the way out).
      const k = ri === main[1] ? 1 : -1;
      const arm: [number, number] = [k * tv[0], k * tv[1]];
      const side = Math.sign(angle2(arm, nv)) || 1;
      const phiNat = Math.abs(angle2(arm, nat));
      const ang = isMain ? clamp(phiNat, MESH.lean * deg, (MESH.lean + MESH.leanSlack) * deg) : clamp(phiNat, (90 - MESH.square) * deg, (90 + MESH.square) * deg);
      hA = ringDir(A, rot2(arm, side * ang));
    } else {
      const o = outward(at(0));
      const inward: Vec3 = [-o[0], -o[1], -o[2]];
      hA = rot3(at(0), inward, clamp(angle3(at(0), inward, headingTo(at(0), at(1))), -MESH.square * deg, MESH.square * deg));
    }
    const o = outward(at(n - 1));
    const back = headingTo(at(n - 1), at(n - 2));
    const hB = rot3(at(n - 1), o, clamp(angle3(at(n - 1), o, [-back[0], -back[1], -back[2]]), -MESH.square * deg, MESH.square * deg));
    // Twice: the curve fitted to its junctions (those that cannot move counting four times), then those that can
    // moved onto it, from where they were, at most MESH.slide and MESH.slideShare of their shortest side street.
    const on = new Set(r.edges);
    const fixed = chain.map((v, i) => i === 0 || i === n - 1 || moved.has(v) || nodes[v].crossing);
    const start = chain.map((v) => nodes[v].dir);
    const caps = chain.map((v) => {
      let short = Infinity;
      for (const a of adj[v]) if (!on.has(a.e)) short = Math.min(short, groundDist(nodes[v].dir, nodes[a.to].dir, level));
      return Math.min(MESH.slide, MESH.slideShare * short);
    });
    const miss = chain.map(() => 0);
    for (let pass = 0; pass < 2; pass++) {
      // Each junction's share of the way along (by the ground), and the curve: a cubic Hermite with the end headings,
      // plus t²(1 - t)² C with C fitted to the inner junctions.
      const u = [0];
      for (let i = 1; i < n; i++) u.push(u[i - 1] + groundDist(at(i - 1), at(i), level));
      const U = u[n - 1] || 1;
      const ts = u.map((x) => x / U);
      const span = U / level;
      const a0 = at(0);
      const b0 = at(n - 1);
      const herm = (t: number): Vec3 => {
        const h00 = 2 * t * t * t - 3 * t * t + 1;
        const h10 = (t * t * t - 2 * t * t + t) * span;
        const h01 = -2 * t * t * t + 3 * t * t;
        const h11 = (t * t * t - t * t) * span;
        return [h00 * a0[0] + h10 * hA[0] + h01 * b0[0] + h11 * hB[0], h00 * a0[1] + h10 * hA[1] + h01 * b0[1] + h11 * hB[1], h00 * a0[2] + h10 * hA[2] + h01 * b0[2] + h11 * hB[2]];
      };
      // The bend: two bumps, t²(1 - t)² C1 and t²(1 - t)² (2t - 1) C2 (the second held back), fitted to the inner
      // junctions by weighted least squares: one that cannot move counts twice, and on the second round one that
      // could not reach the curve counts up to four times more, so the curve comes to it.
      const b1 = (t: number) => t * t * (1 - t) * (1 - t);
      const b2 = (t: number) => b1(t) * (2 * t - 1);
      let s11 = 1e-12;
      let s12 = 0;
      let s22 = 1e-12;
      const r1: Vec3 = [0, 0, 0];
      const r2: Vec3 = [0, 0, 0];
      for (let i = 1; i + 1 < n; i++) {
        const w = (fixed[i] ? 2 : 1) * (1 + 3 * Math.min(1, miss[i] / 3));
        const p = b1(ts[i]);
        const q = b2(ts[i]);
        const h = herm(ts[i]);
        const d = at(i);
        s11 += w * p * p;
        s12 += w * p * q;
        s22 += w * q * q;
        for (let c = 0; c < 3; c++) {
          r1[c] += w * p * (d[c] - h[c]);
          r2[c] += w * q * (d[c] - h[c]);
        }
      }
      s22 += 0.3 * s11;
      const det = s11 * s22 - s12 * s12;
      const C1 = r1.map((x, c) => (s22 * x - s12 * r2[c]) / det);
      const C2 = r2.map((x, c) => (s11 * x - s12 * r1[c]) / det);
      const curve = (t: number): Vec3 => {
        const h = herm(t);
        const p = b1(t);
        const q = b2(t);
        return unit([h[0] + p * C1[0] + q * C2[0], h[1] + p * C1[1] + q * C2[1], h[2] + p * C1[2] + q * C2[2]]);
      };
      // Its junctions moved onto it, each at about its own share of the way, spread to keep MESH.apart between
      // neighbours.
      const xs = ts.slice();
      for (let it = 0; it < 4; it++) {
        for (let i = 0; i + 1 < n; i++) {
          const need = MESH.apart / U - (xs[i + 1] - xs[i]);
          if (need <= 0) continue;
          if (!fixed[i] && !fixed[i + 1]) {
            xs[i] -= need / 2;
            xs[i + 1] += need / 2;
          } else if (!fixed[i]) xs[i] -= need;
          else if (!fixed[i + 1]) xs[i + 1] += need;
        }
      }
      for (let i = 1; i + 1 < n; i++) {
        if (fixed[i]) continue;
        const p = start[i];
        let q = curve(xs[i]);
        const d = groundDist(p, q, level);
        if (d > caps[i]) q = unit(slerp(p, q, caps[i] / d));
        setNode(chain[i], q);
        miss[i] = groundDist(q, curve(xs[i]), level);
      }
    }
    for (const v of chain) moved.add(v);
    // Its line through them, heading at each from the junction before to the one after (the ends' as set).
    const heads: Vec3[] = chain.map((_, i) => {
      if (i === 0) return hA;
      if (i === n - 1) return hB;
      const f = headingTo(at(i), at(i + 1));
      const b = headingTo(at(i), at(i - 1));
      return unit([f[0] - b[0], f[1] - b[1], f[2] - b[2]]);
    });
    through(chain, r.edges, heads);
    if (ri === main[0] || ri === main[1]) for (let i = 1; i + 1 < n; i++) boulevardHead.set(chain[i], heads[i]);
  }
  edges.forEach((e, i) => {
    if (pts[i].length) return;
    const A = nodes[e.a].dir;
    const B = nodes[e.b].dir;
    const L = groundDist(A, B, level);
    const rng = new Rng(mixSeed(seed, 0xb0e5 + i * 131));
    const old = bands >= 4 && (band[e.left] === 3 || band[e.right] === 3) ? 1.4 : 1;
    const main = band[e.left] !== band[e.right] && Math.min(band[e.left], band[e.right]) === Math.floor(bands / 2) && bands >= 4 ? 0.5 : 1;
    let a1 = (rng.next() * 2 - 1) * MESH.bow * strength * old * main;
    let a2 = (rng.next() * 2 - 1) * MESH.snake * strength * old * main;
    const peak = L * (Math.abs(a1) + Math.abs(a2));
    if (peak > MESH.bowMax) {
      a1 *= MESH.bowMax / peak;
      a2 *= MESH.bowMax / peak;
    }
    const ax = unit(cross(A, B));
    // At a junction on the main street, the last stretch turned so it meets the boulevard within MESH.meet degrees of
    // square: a lean, t(1 - t)² L tan(turn) off the straight, that leaves the junction at the turned heading.
    const lean = (v: number, from: Vec3, to: Vec3): number => {
      const T = boulevardHead.get(v);
      if (!T) return 0;
      const d = headingTo(from, to);
      const c = d[0] * T[0] + d[1] * T[1] + d[2] * T[2];
      const phi = Math.acos(Math.min(1, Math.abs(c)));
      const want = ((90 - MESH.meet) * Math.PI) / 180;
      if (phi >= want) return 0;
      // Away from the nearer way along the boulevard.
      const side = (c < 0 ? -1 : 1) * (T[0] * ax[0] + T[1] * ax[1] + T[2] * ax[2]);
      return (side > 0 ? -1 : 1) * Math.tan(want - phi);
    };
    const la = lean(e.a, A, B);
    const lb = lean(e.b, B, A);
    const steps = Math.max(1, Math.ceil(L / 1.8));
    const line: Vec3[] = [];
    for (let k = 0; k <= steps; k++) {
      if (k === 0 || k === steps) {
        line.push(k === 0 ? A : B);
        continue;
      }
      const t = k / steps;
      const p = slerp(A, B, t);
      const turned = la * t * (1 - t) ** 2 + lb * (1 - t) * t ** 2;
      const off = (L * (a1 * Math.sin(Math.PI * t) + a2 * Math.sin(TAU * t) + turned)) / level;
      line.push(unit([p[0] + ax[0] * off, p[1] + ax[1] * off, p[2] + ax[2] * off]));
    }
    pts[i] = line;
  });

  // Roads: the Ring's, the routes, every other edge on its own, then the Edge Road's pieces.
  const roads: SkelRoad[] = [];
  const junctions = new Map<string, Vec3>();
  const keyOf = (v: number) => {
    const k = `n${v}`;
    if (!junctions.has(k)) junctions.set(k, nodes[v].dir);
    return k;
  };
  const sp = (d: Vec3): SkelPoint => {
    const [rho, theta] = polarOf(frame, level, d);
    return { rho: snap(rho), theta: snapUnit(theta), dir: d };
  };
  // No two points of a line over 1.9 m apart (a curve's samples are uneven).
  const dense = (l: Vec3[]): Vec3[] => {
    const out: Vec3[] = [l[0]];
    for (let i = 1; i < l.length; i++) {
      const k = Math.ceil(groundDist(l[i - 1], l[i], level) / 1.9);
      for (let j = 1; j < k; j++) out.push(unit(slerp(l[i - 1], l[i], j / k)));
      out.push(l[i]);
    }
    return out;
  };
  const spts: SkelPoint[][] = pts.map((l) => dense(l).map(sp));
  const roadOf = new Array<number>(edges.length).fill(-1);
  const addRoad = (role: SphereRoadRole, cls: RoadClass, chain: number[], es: number[], primary: boolean): number => {
    const id = roads.length;
    const line: SkelPoint[] = [];
    const js: { key: string; at: number }[] = [{ key: keyOf(chain[0]), at: 0 }];
    for (let k = 0; k < es.length; k++) {
      const e = edges[es[k]];
      const seg = e.a === chain[k] ? spts[es[k]] : spts[es[k]].slice().reverse();
      line.push(...(k === 0 ? seg : seg.slice(1)));
      js.push({ key: keyOf(chain[k + 1]), at: line.length - 1 });
      roadOf[es[k]] = id;
    }
    const end = nodes[chain[chain.length - 1]];
    roads.push({ id, role, cls, pts: line, junctions: js, theta: primary ? end.theta : 0, primary });
    return id;
  };
  const ring = ringSides.map((s) => addRoad('ring', 'boulevard', [s.from, s.to], [s.edge], false));
  const routeRoad = routes.map((r) => addRoad('radial', r.cls, r.nodes, r.edges, r.primary));
  edges.forEach((e, i) => {
    if (roadOf[i] >= 0) return;
    const bl = band[e.left];
    const br = band[e.right];
    const role: SphereRoadRole = bl === br ? 'radial' : 'band';
    const cls: RoadClass = bl !== br && bands >= 4 && Math.min(bl, br) === Math.floor(bands / 2) ? 'avenue' : 'street';
    addRoad(role, cls, [e.a, e.b], [i], false);
  });

  // Cells, with the Edge Road's piece along each one on it.
  const cells: SkelCell[] = mesh.cells.map((mc, c) => {
    let edgeSpan: [number, number] | null = null;
    const sides: SkelSide[] = mc.sides.map((s) => {
      if (s.edge >= 0) {
        const e = edges[s.edge];
        return { road: roadOf[s.edge], pts: e.a === s.from ? spts[s.edge] : spts[s.edge].slice().reverse(), other: e.left === c ? e.right : e.left };
      }
      const X = nodes[s.from];
      const Y = nodes[s.to];
      let d = Y.theta - X.theta;
      if (d > Math.PI) d -= TAU;
      if (d < -Math.PI) d += TAU;
      const circ = level * Math.sin(edgeRho(X.theta) / level);
      const steps = Math.max(1, Math.ceil((Math.abs(d) * circ) / 1.6));
      const line: SkelPoint[] = [];
      for (let i = 0; i <= steps; i++) {
        if (i === 0 || i === steps) {
          line.push(sp((i === 0 ? X : Y).dir));
          continue;
        }
        const t = snapUnit((((X.theta + (d * i) / steps) % TAU) + TAU) % TAU);
        line.push({ rho: edgeRho(t), theta: t, dir: place(edgeRho(t), t) });
      }
      const id = roads.length;
      roads.push({ id, role: 'edge', cls: 'avenue', pts: line, junctions: [{ key: keyOf(s.from), at: 0 }, { key: keyOf(s.to), at: line.length - 1 }], theta: 0, primary: false });
      const t0 = d > 0 ? X.theta : Y.theta;
      edgeSpan = [t0, snapUnit(t0 + Math.abs(d))];
      return { road: id, pts: line, other: -1 };
    });
    // Its span, centre, and its longest sides toward and away from the middle.
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const s of mc.sides) {
      const d = nodes[s.from].dir;
      sx += d[0];
      sy += d[1];
      sz += d[2];
    }
    const centre = unit([sx, sy, sz]);
    const [, ref] = polarOf(frame, level, centre);
    let r0 = Infinity;
    let r1 = 0;
    let a = Infinity;
    let z = -Infinity;
    for (const s of sides) {
      for (const p of s.pts) {
        r0 = Math.min(r0, p.rho);
        r1 = Math.max(r1, p.rho);
        let t = p.theta;
        while (t - ref > Math.PI) t -= TAU;
        while (t - ref < -Math.PI) t += TAU;
        a = Math.min(a, t);
        z = Math.max(z, t);
      }
    }
    const wrap = (t: number) => snapUnit(((t % TAU) + TAU) % TAU);
    const lengthOf = (s: SkelSide) => groundDist(s.pts[0].dir, s.pts[s.pts.length - 1].dir, level);
    const longest = (pred: (s: SkelSide) => boolean) => {
      let best = -1;
      sides.forEach((s, i) => {
        if (pred(s) && (best < 0 || lengthOf(s) > lengthOf(sides[best]) + 1e-6)) best = i;
      });
      return best;
    };
    const inward = longest((s) => s.other >= 0 && band[s.other] < band[c]);
    const outward = longest((s) => s.other < 0 || band[s.other] > band[c]);
    const any = longest(() => true);
    return {
      band: band[c],
      theta0: c === 0 ? 0 : wrap(a),
      theta1: c === 0 ? snapUnit(TAU) : wrap(z),
      inner: c === 0 ? 0 : snap(r0),
      outer: snap(r1),
      sides,
      edge: mc.edge,
      edgeSpan,
      centre,
      site: mc.site,
      inward: inward >= 0 ? inward : any,
      outward: outward >= 0 ? outward : any,
    };
  });

  const meets = new Map<string, number[]>();
  for (const r of roads) {
    for (const j of r.junctions) {
      const l = meets.get(j.key) ?? [];
      if (!l.includes(r.id)) l.push(r.id);
      meets.set(j.key, l);
    }
  }
  const primaries = routeRoad.filter((_, i) => routes[i].primary);
  return {
    frame,
    level,
    bands,
    roads,
    junctions,
    meets,
    cells,
    touch,
    ring,
    across: across >= 0 ? routeRoad[across] : -1,
    acrossEnds,
    edgeRho,
    ease,
    primaries,
    main: [main[0] >= 0 ? routeRoad[main[0]] : -1, main[1] >= 0 ? routeRoad[main[1]] : -1],
    loop,
    quay,
    place,
    strength,
    rounds: mesh.rounds,
    bad: mesh.bad,
    calmed: mesh.calmed,
  };
}

/**
 * The Loop's way through town (see CityPlan.mainLine): in along the first boulevard, round the Ring the shorter way,
 * out along the second, down the middle of the right-hand carriageway.
 */
export function mainLineOf(sk: Skeleton): number[] {
  const [ra, rb] = sk.main;
  if (ra < 0 || rb < 0) return [];
  const level = sk.level;
  const bv = ROAD_CLASSES.boulevard;
  // The middle of one carriageway: halfway between the median's edge and the kerb.
  const off = (bv.median / 2 + bv.carriageway / 2) / 2;
  const A = sk.roads[ra];
  const B = sk.roads[rb];
  const ka = A.junctions[0].key;
  const kb = B.junctions[0].key;
  // Round the Ring from A's junction to B's, the way the skeleton chose (the shorter).
  const ring = sk.ring.map((r) => sk.roads[r]);
  const ia = ring.findIndex((r) => r.junctions[0].key === ka);
  const ib = ring.findIndex((r) => r.junctions[0].key === kb);
  const m = ring.length;
  const way: Vec3[] = [];
  if (sk.loop > 0) {
    for (let i = ia; i !== ib; i = (i + 1) % m) way.push(...ring[i].pts.slice(way.length ? 1 : 0).map((p) => p.dir));
  } else {
    for (let i = ia; i !== ib; i = (i - 1 + m) % m)
      way.push(
        ...ring[(i - 1 + m) % m].pts
          .slice()
          .reverse()
          .slice(way.length ? 1 : 0)
          .map((p) => p.dir),
      );
  }
  const centres = [A.pts.map((p) => p.dir).reverse(), way, B.pts.map((p) => p.dir)];
  // Each moved to the right of travel (travel × up) by the offset.
  const sides = centres.map((c) =>
    c.map((d, i) => {
      const a = c[Math.max(0, i - 1)];
      const b = c[Math.min(c.length - 1, i + 1)];
      const t: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const r: Vec3 = [t[1] * d[2] - t[2] * d[1], t[2] * d[0] - t[0] * d[2], t[0] * d[1] - t[1] * d[0]];
      const l = Math.hypot(r[0], r[1], r[2]) || 1;
      const k = off / level / l;
      return unit([d[0] + r[0] * k, d[1] + r[1] * k, d[2] + r[2] * k]);
    }),
  );
  // Joined where they cross (or where their ends' lines would), in the plane at the corner.
  const corners: Vec3[] = [];
  const join = (a: Vec3[], b: Vec3[], corner: Vec3): Vec3[] => {
    const e = headingTo(corner, a[0]);
    const s = unit(cross(corner, e));
    const xz = (p: Vec3): [number, number] => [p[0] * e[0] + p[1] * e[1] + p[2] * e[2], p[0] * s[0] + p[1] * s[1] + p[2] * s[2]];
    const back3 = (x: number, z: number): Vec3 => {
      const w = Math.sqrt(Math.max(0, 1 - x * x - z * z));
      return unit([corner[0] * w + e[0] * x + s[0] * z, corner[1] * w + e[1] * x + s[1] * z, corner[2] * w + e[2] * x + s[2] * z]);
    };
    const K = Math.min(24, a.length - 1, b.length - 1);
    for (let i = a.length - 2; i >= a.length - 1 - K; i--) {
      const p = xz(a[i]);
      const q = xz(a[i + 1]);
      for (let j = 0; j < K; j++) {
        const hit = cross2(p, q, xz(b[j]), xz(b[j + 1]), false);
        if (hit) {
          const x = back3(hit[0], hit[1]);
          corners.push(x);
          return [...a.slice(0, i + 1), x, ...b.slice(j + 1)];
        }
      }
    }
    const hit = cross2(xz(a[a.length - 2]), xz(a[a.length - 1]), xz(b[0]), xz(b[1]), true);
    if (hit) {
      const x = back3(hit[0], hit[1]);
      corners.push(x);
      return [...a, x, ...b];
    }
    return [...a, ...b];
  };
  const c0 = centres[0];
  const c1 = centres[1];
  let pts = join(join(sides[0], sides[1], c0[c0.length - 1]), sides[2], c1.length ? c1[c1.length - 1] : c0[c0.length - 1]);
  // The turns onto and off the Ring rounded at the Loop's radius.
  for (const c of corners) pts = fillet(pts, c, level, MESH.loopRadius);
  // No two points over 1.9 m apart, none repeated.
  const out: Vec3[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last) {
      const d = groundDist(last, p, level);
      if (d < 0.05) continue;
      const k = Math.ceil(d / 1.9);
      for (let i = 1; i < k; i++) out.push(unit([last[0] + ((p[0] - last[0]) * i) / k, last[1] + ((p[1] - last[1]) * i) / k, last[2] + ((p[2] - last[2]) * i) / k]));
    }
    out.push(p);
  }
  return out.flatMap((p) => [p[0], p[1], p[2]]);
}

/** Where segments pq and uv cross (or, with `lines`, their lines, if near both ends), or null. */
function cross2(p: [number, number], q: [number, number], u: [number, number], v: [number, number], lines: boolean): [number, number] | null {
  const rx = q[0] - p[0];
  const rz = q[1] - p[1];
  const sx = v[0] - u[0];
  const sz = v[1] - u[1];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-18) return null;
  const t = ((u[0] - p[0]) * sz - (u[1] - p[1]) * sx) / den;
  const w = ((u[0] - p[0]) * rz - (u[1] - p[1]) * rx) / den;
  if (!lines && (t < 0 || t > 1 || w < 0 || w > 1)) return null;
  if (lines && (t < 0 || t > 6 || w > 1 || w < -6)) return null;
  return [p[0] + rx * t, p[1] + rz * t];
}

const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A gnomonic chart round a point (great circles are straight lines in it), in metres at the level near its middle. */
interface Plane {
  c: Vec3;
  e: Vec3;
  s: Vec3;
  level: number;
}

function planeOf(c: Vec3, toward: Vec3, level: number): Plane {
  const e = headingTo(c, toward);
  return { c, e, s: cross(c, e), level };
}

function toPlane(P: Plane, d: Vec3): [number, number] {
  const w = d[0] * P.c[0] + d[1] * P.c[1] + d[2] * P.c[2];
  return [(P.level * (d[0] * P.e[0] + d[1] * P.e[1] + d[2] * P.e[2])) / w, (P.level * (d[0] * P.s[0] + d[1] * P.s[1] + d[2] * P.s[2])) / w];
}

function fromPlane(P: Plane, x: number, y: number): Vec3 {
  const u = x / P.level;
  const v = y / P.level;
  return unit([P.c[0] + P.e[0] * u + P.s[0] * v, P.c[1] + P.e[1] * u + P.s[1] * v, P.c[2] + P.e[2] * u + P.s[2] * v]);
}

/**
 * Radius by bearing round the origin, least squares: r(φ) = a0 + a1 cos φ + b1 sin φ + a2 cos 2φ + b2 sin 2φ, the
 * second harmonic held back (ridge) so few points cannot make it wild. Returns [a0, a1, b1, a2, b2].
 */
function ringFit(pts: [number, number][]): number[] {
  const M = [0, 1, 2, 3, 4].map(() => [0, 0, 0, 0, 0, 0]);
  for (const [x, y] of pts) {
    const phi = Math.atan2(y, x);
    const r = Math.hypot(x, y);
    const b = [1, Math.cos(phi), Math.sin(phi), Math.cos(2 * phi), Math.sin(2 * phi)];
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) M[i][j] += b[i] * b[j];
      M[i][5] += b[i] * r;
    }
  }
  const ridge = [1e-6, 0.05, 0.05, 0.5, 0.5].map((k) => k * pts.length);
  for (let i = 0; i < 5; i++) M[i][i] += ridge[i];
  // Gaussian elimination (the matrix is symmetric and positive definite: no pivoting needed).
  for (let i = 0; i < 5; i++) {
    for (let k = i + 1; k < 5; k++) {
      const f = M[k][i] / M[i][i];
      for (let j = i; j < 6; j++) M[k][j] -= f * M[i][j];
    }
  }
  const out = [0, 0, 0, 0, 0];
  for (let i = 4; i >= 0; i--) {
    let s = M[i][5];
    for (let j = i + 1; j < 5; j++) s -= M[i][j] * out[j];
    out[i] = s / M[i][i];
  }
  return out;
}

/**
 * A line's corner (the point nearest `corner`) rounded: cut back `R tan(turn / 2)` metres each way and joined by a
 * pair of arcs with the line's headings at the cuts, so the heading runs on and the radius is about R.
 */
function fillet(line: Vec3[], corner: Vec3, level: number, R: number): Vec3[] {
  let ci = 0;
  let cd = Infinity;
  line.forEach((p, i) => {
    const d = groundDist(p, corner, level);
    if (d < cd) ((cd = d), (ci = i));
  });
  if (ci === 0 || ci === line.length - 1) return line;
  // Arc positions relative to the corner.
  const s: number[] = new Array(line.length).fill(0);
  for (let i = ci + 1; i < line.length; i++) s[i] = s[i - 1] + groundDist(line[i - 1], line[i], level);
  for (let i = ci - 1; i >= 0; i--) s[i] = s[i + 1] - groundDist(line[i + 1], line[i], level);
  const P = planeOf(line[ci], line[ci + 1], level);
  const at = (u: number): [number, number] => {
    const k = Math.max(
      0,
      Math.min(
        line.length - 2,
        s.findIndex((_, i) => i + 1 < line.length && s[i + 1] >= u),
      ),
    );
    const span = s[k + 1] - s[k] || 1;
    const t = Math.max(0, Math.min(1, (u - s[k]) / span));
    const a = toPlane(P, line[k]);
    const b = toPlane(P, line[k + 1]);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const dirOf = (a: [number, number], b: [number, number]): [number, number] => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  const c = toPlane(P, line[ci]);
  const d1 = dirOf(at(-4), c);
  const d2 = dirOf(c, at(4));
  const turn = Math.acos(Math.max(-1, Math.min(1, d1[0] * d2[0] + d1[1] * d2[1])));
  if (turn < 0.02) return line;
  // The cuts, T1 before the corner and T2 after: where the lines' headings, carried on straight, meet R tan(turn / 2)
  // from both cuts, so one arc of radius R joins them (found in a few steps; held within the room there is).
  const room = Math.min(0.45 * -s[0], 0.45 * s[line.length - 1]);
  let T1 = Math.min(R * Math.tan(turn / 2), room);
  let T2 = T1;
  for (let it = 0; it < 6; it++) {
    const q1 = at(-T1);
    const q2 = at(T2);
    const u1 = dirOf(at(-T1 - 1), at(-T1 + 1));
    const u2 = dirOf(at(T2 - 1), at(T2 + 1));
    const det = u1[0] * u2[1] - u1[1] * u2[0];
    if (Math.abs(det) < 1e-6) break;
    const w = [q2[0] - q1[0], q2[1] - q1[1]];
    const a = (w[0] * u2[1] - w[1] * u2[0]) / det;
    const b = (u1[0] * w[1] - u1[1] * w[0]) / det;
    const tt = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
    const want = R * Math.tan(Math.min(tt, 2.6) / 2);
    T1 = Math.max(1, Math.min(room, T1 + (want - a)));
    T2 = Math.max(1, Math.min(room, T2 + (want - b)));
  }
  const T = Math.max(T1, T2);
  const p1 = at(-T1);
  const p2 = at(T2);
  const t1 = dirOf(at(-T1 - 1), at(-T1 + 1));
  const t2 = dirOf(at(T2 - 1), at(T2 + 1));
  const curve = biarc(p1, t1, p2, t2);
  const n = Math.max(2, Math.ceil((2 * T) / 1.5));
  const arc: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    const q = curve(i / n);
    arc.push(fromPlane(P, q[0], q[1]));
  }
  return [...line.filter((_, i) => s[i] < -T1), ...arc, ...line.filter((_, i) => s[i] > T2)];
}

/**
 * A biarc: two circular arcs from p0 (heading t0) to p1 (heading t1), meeting with one heading (equal tangent
 * lengths). Returns the point at a share of its length.
 */
function biarc(p0: [number, number], t0: [number, number], p1: [number, number], t1: [number, number]): (s: number) => [number, number] {
  const v = [p1[0] - p0[0], p1[1] - p0[1]];
  const vv = v[0] * v[0] + v[1] * v[1];
  const vt = v[0] * (t0[0] + t1[0]) + v[1] * (t0[1] + t1[1]);
  const den = 2 * (1 - (t0[0] * t1[0] + t0[1] * t1[1]));
  const root = vt + Math.sqrt(Math.max(0, vt * vt + den * vv));
  const lv = Math.sqrt(vv);
  const d = Math.max(0.05 * lv, Math.min(2 * lv, root > 1e-12 ? vv / root : 2 * lv));
  const q0: [number, number] = [p0[0] + d * t0[0], p0[1] + d * t0[1]];
  const q1: [number, number] = [p1[0] - d * t1[0], p1[1] - d * t1[1]];
  const pm: [number, number] = [(q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2];
  const ml = Math.hypot(q1[0] - q0[0], q1[1] - q0[1]) || 1;
  const tm: [number, number] = [(q1[0] - q0[0]) / ml, (q1[1] - q0[1]) / ml];
  const arc = (a: [number, number], ta: [number, number], b: [number, number]) => {
    const c = [b[0] - a[0], b[1] - a[1]];
    const cl = Math.hypot(c[0], c[1]);
    const th = Math.atan2(ta[0] * c[1] - ta[1] * c[0], ta[0] * c[0] + ta[1] * c[1]);
    const small = Math.abs(th) < 1e-7;
    const len = small ? cl : (cl * th) / Math.sin(th);
    const R = small ? 0 : cl / (2 * Math.sin(th));
    const at = (f: number): [number, number] => {
      if (small) return [a[0] + c[0] * f, a[1] + c[1] * f];
      const al = 2 * th * f;
      const sa = R * Math.sin(al);
      const ca = R * (1 - Math.cos(al));
      return [a[0] + sa * ta[0] - ca * ta[1], a[1] + sa * ta[1] + ca * ta[0]];
    };
    return { len, at };
  };
  const A1 = arc(p0, t0, pm);
  const A2 = arc(pm, tm, p1);
  const total = A1.len + A2.len || 1;
  return (s: number) => {
    const u = s * total;
    return u <= A1.len ? A1.at(A1.len > 0 ? u / A1.len : 0) : A2.at(A2.len > 0 ? (u - A1.len) / A2.len : 1);
  };
}
