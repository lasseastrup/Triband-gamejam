/**
 * The neighbourhood mesh: one site per neighbourhood, set on rings round the middle and moved by a seeded amount (the
 * dial, ORGANIC.strength), and the neighbourhoods the sites' Voronoi cells on the sphere, clipped by the Edge Road.
 *
 * - The Voronoi cells come from the convex hull of the sites (their Delaunay triangulation on the sphere): a hull
 *   face's outward normal is the point equidistant from its three sites, a junction of three cells.
 * - Sites outside the town (on a ring beyond the Edge Road, and one at the far pole) close the hull; their cells are
 *   not the town's.
 * - An edge shorter than MESH.collapse collapses into one junction (a four-way crossing, now and then).
 * - Every decision has a margin: no edge length within MESH.collapseMargin of the collapse, no junction within
 *   MESH.edgeGap of the Edge Road, no junction angle under MESH.minAngle, no two streets nearer than MESH.edgeApart
 *   along the Edge Road, no cell too big for its chart. A site involved in a decision that misses its margin is moved
 *   MESH.nudge metres a seeded way and the mesh is built again, so a last-bit change in any input cannot change it.
 */
import { mixSeed, Rng } from '../../../../core/rng';
import type { Vec3 } from '../../../math';
import { snap, snapUnit } from '../geom';
import { TAU, groundDist, headingTo, polarDir, polarOf } from './frame';
import { MESH } from './params';
import type { CityFrame } from './types';

export interface MeshNode {
  dir: Vec3;
  rho: number;
  theta: number;
  /** Where a street meets the Edge Road (else a junction of the mesh). */
  crossing: boolean;
}

/** A street of the mesh inside the Edge Road, node a to node b, with cell `left` on its left seen from above. */
export interface MeshEdge {
  a: number;
  b: number;
  left: number;
  right: number;
}

/** A cell's side: a mesh edge (walked forward a→b or back), or the Edge Road (edge -1) from node `from` to `to`. */
export interface MeshSide {
  edge: number;
  from: number;
  to: number;
}

export interface MeshCell {
  site: Vec3;
  /** Its ring (0 the middle). */
  ring: number;
  /** Counter-clockwise seen from above; the cell is on the left of each. */
  sides: MeshSide[];
  edge: boolean;
}

export interface Mesh {
  nodes: MeshNode[];
  edges: MeshEdge[];
  cells: MeshCell[];
  /** Ring spacing and count of rings round the middle. */
  spacing: number;
  rings: number;
  /** Rebuilds it took, and decisions still inside their margin when it stopped (0 when it held). */
  rounds: number;
  bad: number;
  /** Times the strength was lowered to find a mesh clear of every margin (planMesh). */
  calmed: number;
}

interface Sites {
  x: number[];
  z: number[];
  /** Where an even town would have them (no dial). */
  nx: number[];
  nz: number[];
  ring: number[];
  spacing: number;
  rings: number;
}

/** The Edge Road's distance from the centre at a bearing. */
type EdgeRho = (theta: number) => number;

/**
 * The mesh at the given strength; when its rebuilds end with a decision still inside its margin, the whole mesh again
 * from fresh sites at a lower strength (MESH.calm), the same way on every machine: only a mesh with every decision
 * clear of its margin is kept, so no last bit can change which mesh a seed gets. `calmed` is how many times it
 * was lowered; a mesh still off its margin at strength 0 (none of seeds 1 to 400) is the least bad of those.
 */
export function planMesh(frame: CityFrame, level: number, seed: number, strength: number, edgeRho: EdgeRho, edgeMean: number, reach = Infinity): Mesh {
  let s = strength;
  let least: Mesh | null = null;
  for (let calmed = 0; ; calmed++) {
    const mesh = meshAt(frame, level, seed, s, edgeRho, edgeMean, reach);
    mesh.calmed = calmed;
    if (!least || mesh.bad < least.bad) least = mesh;
    if (mesh.bad === 0 || s === 0) return mesh.bad === 0 ? mesh : least;
    s = calmed + 1 >= MESH.calm.length ? 0 : snapUnit(strength * MESH.calm[calmed + 1]);
  }
}

function meshAt(frame: CityFrame, level: number, seed: number, strength: number, edgeRho: EdgeRho, edgeMean: number, reach: number): Mesh {
  const sites = sitesOf(level, seed, strength, edgeRho, edgeMean);
  const ghosts = ghostsOf(frame, level, sites, edgeMean);
  let best: { mesh: Mesh; bad: number } | null = null;
  let merged = 0;
  for (let round = 0; round <= MESH.rounds; round++) {
    const { mesh, bad, big, tiny } = build(frame, level, sites, ghosts, edgeRho, reach);
    mesh.rounds = round;
    // A cell too small is merged into its neighbours: its site goes, and the mesh is built again (not the middle's).
    if (tiny.length && merged < MESH.merges) {
      merged++;
      for (const i of tiny.sort((a, b) => b - a)) {
        for (const a of [sites.x, sites.z, sites.nx, sites.nz, sites.ring]) a.splice(i, 1);
      }
      continue;
    }
    if (tiny.length) for (const i of tiny) bad.add(i);
    if (!best || bad.size < best.bad || bad.size === 0) best = { mesh, bad: bad.size };
    if (bad.size === 0 || round === MESH.rounds) break;
    // A cell too big for its chart: it and the cells beside it are drawn back toward where an even town would have
    // them (in the first half of the rounds), then moved like the rest.
    if (big.length && round < MESH.rounds / 2) {
      for (const b of big) {
        for (const i of [b.s, ...b.nbs]) {
          if (i >= sites.nx.length) continue;
          sites.x[i] = snap(sites.x[i] + (sites.nx[i] - sites.x[i]) * 0.35);
          sites.z[i] = snap(sites.z[i] + (sites.nz[i] - sites.z[i]) * 0.35);
        }
      }
      bad.forEach((i) => {
        if (big.some((b) => b.s === i)) bad.delete(i);
      });
    }
    // Move every site that took part in a close decision, a seeded way, and build again.
    for (const i of [...bad].sort((a, b) => a - b)) {
      const phi = (mixSeed(seed, 0x6e0d9e + i * 977 + round * 31) / 4294967296) * TAU;
      let x = snap(sites.x[i] + MESH.nudge * Math.cos(phi));
      let z = snap(sites.z[i] + MESH.nudge * Math.sin(phi));
      const rho = Math.hypot(x, z);
      const room = edgeRho(bearing(x, z)) - 0.3 * sites.spacing;
      if (rho > room) {
        x = snap((x * room) / rho);
        z = snap((z * room) / rho);
      }
      sites.x[i] = x;
      sites.z[i] = z;
    }
  }
  const out = best!.mesh;
  out.bad = best!.bad;
  return out;
}

const bearing = (x: number, z: number): number => {
  const t = Math.atan2(z, x);
  return t < 0 ? t + TAU : t;
};

/** The sites: the middle's, then ring by ring, each moved across and along its ring by the dial. */
function sitesOf(level: number, seed: number, s: number, edgeRho: EdgeRho, edgeMean: number): Sites {
  const rng = new Rng(mixSeed(seed, 0x5175e5));
  const r1 = MESH.first;
  let rings = Math.max(2, Math.round((edgeMean - r1) / MESH.spacing + 0.5));
  let d = (edgeMean - r1) / (rings - 0.5);
  if (d > MESH.spacingMax) d = (edgeMean - r1) / (++rings - 0.5);
  if (d < MESH.spacingMin && rings > 2) d = (edgeMean - r1) / (--rings - 0.5);
  d = snap(d);
  const x: number[] = [];
  const z: number[] = [];
  const ring: number[] = [];
  const nx: number[] = [];
  const nz: number[] = [];
  const push = (rho: number, theta: number, k: number, r0: number, t0: number) => {
    nx.push(snap(r0 * Math.cos(t0)));
    nz.push(snap(r0 * Math.sin(t0)));
    x.push(snap(rho * Math.cos(theta)));
    z.push(snap(rho * Math.sin(theta)));
    ring.push(k);
  };
  // The middle's own site, off the centre by up to MESH.middle.
  const mo = snap(rng.next() * MESH.middle * s);
  push(mo, snapUnit(rng.next() * TAU), 0, 0, 0);
  for (let k = 0; k < rings; k++) {
    const r = r1 + k * d;
    const circ = TAU * level * Math.sin(r / level);
    const n = Math.max(MESH.ringMin, Math.round(circ / Math.min(MESH.along, 1.25 * d)));
    const rot = rng.next() * TAU;
    for (let j = 0; j < n; j++) {
      const t = snapUnit((((rot + (TAU * (j + (rng.next() * 2 - 1) * MESH.alongJitter * s)) / n) % TAU) + TAU) % TAU);
      let rr = r + (rng.next() * 2 - 1) * MESH.across * d * s;
      rr = Math.min(rr, edgeRho(t) - 0.35 * d);
      push(snap(rr), t, k + 1, Math.min(r, edgeRho(t) - 0.35 * d), (((rot + (TAU * j) / n) % TAU) + TAU) % TAU);
    }
  }
  return { x, z, nx, nz, ring, spacing: d, rings };
}

/** Sites beyond the Edge Road that close the hull: a ring, half a step turned from the last ring of the town, and the pole. */
function ghostsOf(frame: CityFrame, level: number, sites: Sites, edgeMean: number): Vec3[] {
  const r = Math.min(edgeMean + MESH.ghost * sites.spacing, level * Math.PI - 0.6 * sites.spacing);
  const n = Math.max(6, Math.round((TAU * level * Math.sin(r / level)) / MESH.along));
  const out: Vec3[] = [];
  for (let j = 0; j < n; j++) out.push(polarDir(frame, level, r, snapUnit((TAU * (j + 0.5)) / n)));
  out.push([-frame.centre[0], -frame.centre[1], -frame.centre[2]]);
  return out;
}

function build(frame: CityFrame, level: number, sites: Sites, ghosts: Vec3[], edgeRho: EdgeRho, reach: number): { mesh: Mesh; bad: Set<number>; big: { s: number; x: number; z: number; nbs: number[] }[]; tiny: number[] } {
  const nReal = sites.x.length;
  const P: Vec3[] = [];
  for (let i = 0; i < nReal; i++) P.push(polarDir(frame, level, Math.hypot(sites.x[i], sites.z[i]), bearing(sites.x[i], sites.z[i])));
  P.push(...ghosts);
  const n = P.length;
  const bad = new Set<number>();
  const blame = (...ids: number[]) => {
    for (const i of ids) if (i < nReal) bad.add(i);
  };
  const faces = hull(P);
  const cc: Vec3[] = faces.map((f) => unit(cross(sub(P[f[1]], P[f[0]]), sub(P[f[2]], P[f[0]]))));
  const faceOf = new Map<number, number>();
  faces.forEach((f, i) => {
    for (let k = 0; k < 3; k++) faceOf.set(f[k] * n + f[(k + 1) % 3], i);
  });
  const anyFace = new Array<number>(n).fill(-1);
  faces.forEach((f, i) => {
    for (const v of f) if (anyFace[v] < 0) anyFace[v] = i;
  });

  // Around each real site: its faces (junctions) counter-clockwise, and the neighbour across each edge.
  const around: { faces: number[]; nbs: number[] }[] = [];
  for (let s = 0; s < nReal; s++) {
    const fs: number[] = [];
    const nbs: number[] = [];
    let f = anyFace[s];
    for (let guard = 0; guard < 64; guard++) {
      const t = faces[f];
      const k = t.indexOf(s);
      const c = t[(k + 2) % 3];
      fs.push(f);
      nbs.push(c);
      f = faceOf.get(s * n + c)!;
      if (f === fs[0]) break;
    }
    around.push({ faces: fs, nbs });
  }

  // Short edges collapse: union the faces at their ends.
  const parent = faces.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let s = 0; s < nReal; s++) {
    const { faces: fs, nbs } = around[s];
    for (let k = 0; k < fs.length; k++) {
      const f = fs[k];
      const g = fs[(k + 1) % fs.length];
      const L = groundDist(cc[f], cc[g], level);
      if (Math.abs(L - MESH.collapse) < MESH.collapseMargin) blame(s, nbs[k]);
      if (L < MESH.collapse) {
        const a = find(f);
        const b = find(g);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      }
    }
  }

  // Nodes: merged junctions (in the order the cells meet them), then crossings.
  const nodes: MeshNode[] = [];
  const nodeOf = new Map<number, number>();
  const members = new Map<number, number[]>();
  for (let f = 0; f < faces.length; f++) {
    const r = find(f);
    const m = members.get(r) ?? [];
    m.push(f);
    members.set(r, m);
  }
  const insideOf = new Map<number, boolean>();
  const nodeAt = (f: number): number => {
    const r = find(f);
    let id = nodeOf.get(r);
    if (id !== undefined) return id;
    const m = members.get(r)!;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const g of m) {
      sx += cc[g][0];
      sy += cc[g][1];
      sz += cc[g][2];
    }
    const dir = unit([sx, sy, sz]);
    const [rho, theta] = polarOf(frame, level, dir);
    const gap = edgeRho(theta) - rho;
    if (Math.abs(gap) < MESH.edgeGap) for (const g of m) blame(...faces[g]);
    id = nodes.length;
    nodes.push({ dir, rho: snap(rho), theta: snapUnit(theta), crossing: false });
    nodeOf.set(r, id);
    insideOf.set(id, gap > 0);
    return id;
  };
  const inside = (d: Vec3): number => {
    const [rho, theta] = polarOf(frame, level, d);
    return edgeRho(theta) - rho;
  };

  // Edges inside the Edge Road, each once, clipped where they cross it.
  const edges: MeshEdge[] = [];
  const pieceOf = new Map<number, number>();
  const minSin = Math.sin(MESH.minAngle * (Math.PI / 180));
  for (let s = 0; s < nReal; s++) {
    const { faces: fs, nbs } = around[s];
    for (let k = 0; k < fs.length; k++) {
      const u = nodeAt(fs[k]);
      const v = nodeAt(fs[(k + 1) % fs.length]);
      if (u === v) continue;
      const nb = nbs[k];
      const A = nodes[u].dir;
      const B = nodes[v].dir;
      // The gap to the Edge Road along the edge, sampled every 4 m.
      const L = groundDist(A, B, level);
      const m = Math.max(2, Math.ceil(L / 4));
      const gaps: number[] = [];
      for (let i = 0; i <= m; i++) gaps.push(i === 0 ? (insideOf.get(u) ? 1 : -1) : i === m ? (insideOf.get(v) ? 1 : -1) : inside(slerp(A, B, i / m)));
      let flips = 0;
      for (let i = 0; i < m; i++) if (gaps[i] > 0 !== gaps[i + 1] > 0) flips++;
      if (nb >= nReal) {
        // A town cell's edge with the outside lies beyond the Edge Road.
        if (gaps.some((g) => g > 0)) blame(s);
        continue;
      }
      if (nb < s) continue;
      const inU = gaps[0] > 0;
      const inV = gaps[m] > 0;
      if (flips > 1 || (!inU && !inV && flips > 0)) {
        blame(s, nb);
        continue;
      }
      if (!inU && !inV) continue;
      let a = u;
      let b = v;
      if (inU !== inV) {
        // Where it crosses the Edge Road: halve the step until it is found.
        let lo = 0;
        let hi = 1;
        for (let it = 0; it < 40; it++) {
          const mid = (lo + hi) / 2;
          if (inside(slerp(A, B, mid)) > 0 === inU) lo = mid;
          else hi = mid;
        }
        const t = (lo + hi) / 2;
        const X = unit(slerp(A, B, t));
        const [rho, theta] = polarOf(frame, level, X);
        // How steeply it meets the Edge Road: the change of distance from the centre per metre along it.
        const dt = Math.min(0.02, 2 / Math.max(L, 1));
        const r0 = polarOf(frame, level, slerp(A, B, Math.max(0, t - dt)))[0];
        const r2 = polarOf(frame, level, slerp(A, B, Math.min(1, t + dt)))[0];
        const steep = Math.abs(r2 - r0) / (L * (Math.min(1, t + dt) - Math.max(0, t - dt)));
        if (steep < minSin + 0.02) blame(s, nb);
        const x = nodes.length;
        nodes.push({ dir: X, rho: snap(rho), theta: snapUnit(theta), crossing: true });
        if (inU) b = x;
        else a = x;
      }
      pieceOf.set(s * n + nb, edges.length);
      pieceOf.set(nb * n + s, edges.length);
      edges.push({ a, b, left: s, right: nb });
    }
  }

  // Cells: their pieces counter-clockwise, the Edge Road closing an edge cell.
  const cells: MeshCell[] = [];
  for (let s = 0; s < nReal; s++) {
    const { nbs } = around[s];
    const sides: MeshSide[] = [];
    for (let k = 0; k < nbs.length; k++) {
      const e = pieceOf.get(s * n + nbs[k]);
      if (e === undefined) continue;
      const E = edges[e];
      const fw = E.left === s;
      sides.push({ edge: e, from: fw ? E.a : E.b, to: fw ? E.b : E.a });
    }
    const exits = sides.filter((x) => nodes[x.to].crossing).length;
    if (!sides.length || exits > 1) {
      blame(s);
      cells.push({ site: P[s], ring: sites.ring[s], sides, edge: false });
      continue;
    }
    if (exits === 1) {
      const k = sides.findIndex((x) => nodes[x.to].crossing);
      const next = sides[(k + 1) % sides.length];
      sides.splice(k + 1, 0, { edge: -1, from: sides[k].to, to: next.from });
      const X = nodes[sides[k].to];
      const Y = nodes[next.from];
      let span = Math.abs(X.theta - Y.theta);
      if (span > Math.PI) span = TAU - span;
      if (span * level * Math.sin(edgeRho(X.theta) / level) < MESH.edgeApart) blame(s);
    }
    cells.push({ site: P[s], ring: sites.ring[s], sides, edge: exits === 1 });
  }

  // Junction angles, and how far each cell reaches from its middle.
  const arms = new Map<number, { h: Vec3; cells: number[] }[]>();
  edges.forEach((e) => {
    for (const [p, q] of [
      [e.a, e.b],
      [e.b, e.a],
    ]) {
      if (nodes[p].crossing) continue;
      const l = arms.get(p) ?? [];
      l.push({ h: headingTo(nodes[p].dir, nodes[q].dir), cells: [e.left, e.right] });
      arms.set(p, l);
    }
  });
  const minCos = Math.cos(MESH.minAngle * (Math.PI / 180));
  for (const l of arms.values()) {
    for (let i = 0; i < l.length; i++) {
      for (let j = i + 1; j < l.length; j++) {
        if (dot(l[i].h, l[j].h) > minCos - 0.02) blame(...l[i].cells, ...l[j].cells);
      }
    }
  }
  // How far each cell reaches from its middle (too far, or within MESH.chartMargin of it: its chart would not stay
  // true), and its area inside its roads' centre lines (under MESH.cellMin it is merged into its neighbours: its site
  // goes; within MESH.cellMargin of that it is a close decision).
  const cap = (MESH.chartReach - MESH.chartMargin) * level;
  const big: { s: number; x: number; z: number; nbs: number[] }[] = [];
  const tiny: number[] = [];
  cells.forEach((c, s) => {
    const pts: Vec3[] = [];
    const core: Vec3[] = [];
    for (const x of c.sides) {
      const nd = nodes[x.from];
      pts.push(nd.dir);
      core.push(nd.dir);
      // The strip beyond the Edge Road out to the outline is the cell's too: out to reach (the outline), or MESH.rim
      // beyond the Edge Road when that is not given.
      if (x.edge < 0) {
        const t0 = nd.theta;
        let dt = nodes[x.to].theta - t0;
        if (dt > Math.PI) dt -= TAU;
        if (dt < -Math.PI) dt += TAU;
        for (let i = 0; i <= 4; i++) {
          const t = (((t0 + (dt * i) / 4) % TAU) + TAU) % TAU;
          pts.push(polarDir(frame, level, Number.isFinite(reach) ? reach : edgeRho(t) + MESH.rim, t));
        }
      }
    }
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const p of pts) {
      sx += p[0];
      sy += p[1];
      sz += p[2];
    }
    const mid = unit([sx, sy, sz]);
    let far = -1;
    let farD = cap;
    pts.forEach((p, i) => {
      const d = groundDist(mid, p, level);
      if (d > farD) (farD = d), (far = i);
    });
    if (far >= 0) {
      blame(s);
      const [rho, theta] = polarOf(frame, level, pts[far]);
      big.push({ s, x: rho * Math.cos(theta), z: rho * Math.sin(theta), nbs: c.sides.filter((x) => x.edge >= 0).map((x) => (edges[x.edge].left === s ? edges[x.edge].right : edges[x.edge].left)) });
    }
    if (s === 0 || core.length < 3) return;
    const e = unit(cross(Math.abs(mid[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], mid));
    const f = cross(mid, e);
    let area = 0;
    for (let i = 0; i < core.length; i++) {
      const p = core[i];
      const q = core[(i + 1) % core.length];
      area += dot(p, e) * dot(q, f) - dot(p, f) * dot(q, e);
    }
    area = (Math.abs(area) / 2) * level * level;
    if (area < MESH.cellMin - MESH.cellMargin) tiny.push(s);
    else if (area < MESH.cellMin + MESH.cellMargin) blame(s);
  });

  return { mesh: { nodes, edges, cells, spacing: sites.spacing, rings: sites.rings, rounds: 0, bad: 0, calmed: 0 }, bad, big, tiny };
}

/** The convex hull of points on the unit sphere (all on it), as faces counter-clockwise seen from outside. */
function hull(P: Vec3[]): [number, number, number][] {
  const n = P.length;
  // A first tetrahedron: point 0, the farthest from it, the farthest from their line, the farthest from their plane.
  const i0 = 0;
  let i1 = 1;
  for (let i = 1; i < n; i++) if (len(sub(P[i], P[i0])) > len(sub(P[i1], P[i0]))) i1 = i;
  const ax = sub(P[i1], P[i0]);
  let i2 = -1;
  let best = -1;
  for (let i = 0; i < n; i++) {
    const d = len(cross(ax, sub(P[i], P[i0])));
    if (d > best) {
      best = d;
      i2 = i;
    }
  }
  const nrm0 = cross(ax, sub(P[i2], P[i0]));
  let i3 = -1;
  best = -1;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(dot(nrm0, sub(P[i], P[i0])));
    if (d > best) {
      best = d;
      i3 = i;
    }
  }
  interface Face {
    v: [number, number, number];
    nrm: Vec3;
    off: number;
    alive: boolean;
  }
  const faces: Face[] = [];
  const add = (a: number, b: number, c: number) => {
    const nrm = cross(sub(P[b], P[a]), sub(P[c], P[a]));
    faces.push({ v: [a, b, c], nrm, off: dot(nrm, P[a]), alive: true });
  };
  const g: Vec3 = [(P[i0][0] + P[i1][0] + P[i2][0] + P[i3][0]) / 4, (P[i0][1] + P[i1][1] + P[i2][1] + P[i3][1]) / 4, (P[i0][2] + P[i1][2] + P[i2][2] + P[i3][2]) / 4];
  for (const [a, b, c] of [
    [i0, i1, i2],
    [i0, i1, i3],
    [i0, i2, i3],
    [i1, i2, i3],
  ]) {
    const nrm = cross(sub(P[b], P[a]), sub(P[c], P[a]));
    if (dot(nrm, sub(g, P[a])) > 0) add(a, c, b);
    else add(a, b, c);
  }
  const used = new Set([i0, i1, i2, i3]);
  for (let p = 0; p < n; p++) {
    if (used.has(p)) continue;
    const vis: Face[] = [];
    for (const f of faces) if (f.alive && dot(f.nrm, P[p]) - f.off > 1e-13) vis.push(f);
    if (!vis.length) continue;
    const keys = new Set<number>();
    for (const f of vis) for (let k = 0; k < 3; k++) keys.add(f.v[k] * n + f.v[(k + 1) % 3]);
    for (const f of vis) {
      f.alive = false;
      for (let k = 0; k < 3; k++) {
        const a = f.v[k];
        const b = f.v[(k + 1) % 3];
        if (!keys.has(b * n + a)) add(a, b, p);
      }
    }
  }
  return faces.filter((f) => f.alive).map((f) => f.v);
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3): number => Math.sqrt(dot(a, a));
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A unit vector, snapped. */
export function unit(v: Vec3): Vec3 {
  const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1;
  return [snapUnit(v[0] / l), snapUnit(v[1] / l), snapUnit(v[2] / l)];
}

/** Along the great circle from a to b (unit), a share t of the way (not snapped). */
export function slerp(a: Vec3, b: Vec3, t: number): Vec3 {
  const c = Math.min(1, Math.max(-1, dot(a, b)));
  const w = Math.acos(c);
  if (w < 1e-9) return [a[0], a[1], a[2]];
  const sw = Math.sin(w);
  const ka = Math.sin((1 - t) * w) / sw;
  const kb = Math.sin(t * w) / sw;
  return [a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb];
}
