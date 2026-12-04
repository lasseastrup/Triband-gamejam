/**
 * How the big streets of a city plan ride, measured from the plan alone (the contract), so the old ring-and-spoke plan
 * and the mesh are measured the same way. Used by `tools/city/planet.mjs --streets` and by the mesh's tests.
 *
 * A line is resampled every metre along the ground. At each point the turn is measured in the gnomonic chart of the
 * point (great circles are straight there), so a street that runs straight along the planet turns by nothing.
 * - **radius**: the least centre-line radius, from the turn over 6 m (±3 m) round each point.
 * - **turn10**: the largest change of heading within any 10 m (degrees).
 * - **corner**: the largest change of heading across one junction, between the 2 m before it and the 2 m after
 *   (degrees; a curve of radius 14 m turns 8° over those 4 m).
 */
type V = [number, number, number];

interface PlanLike {
  level: number;
  roads: { id: number; role: string; cls: string; line: number[]; junctions: number[] }[];
  junctions: { id: number; dir: V | number[] }[];
  mainStreet: number[];
  mainLine: number[];
}

export interface LineMeasure {
  /** Metres. */
  length: number;
  radius: number;
  turn10: number;
  corner: number;
}

export interface StreetMeasures {
  main: LineMeasure | null;
  boulevards: LineMeasure[];
  ring: LineMeasure | null;
  avenues: LineMeasure[];
}

const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V): V => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const arc = (a: V, b: V, level: number) => level * Math.acos(Math.max(-1, Math.min(1, dot(norm(a), norm(b)))));

export function dirsOf(flat: number[]): V[] {
  const out: V[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) out.push([flat[i], flat[i + 1], flat[i + 2]]);
  return out;
}

/** The line every `step` metres along the ground (closed: back to its start). */
export function resample(pts: V[], level: number, step = 1, closed = false): V[] {
  const src = closed ? [...pts, pts[0]] : pts;
  const out: V[] = [norm(src[0])];
  let carry = 0;
  for (let i = 0; i + 1 < src.length; i++) {
    const a = norm(src[i]);
    const b = norm(src[i + 1]);
    const L = arc(a, b, level);
    if (L < 1e-9) continue;
    let s = step - carry;
    while (s <= L + 1e-9) {
      const t = s / L;
      out.push(norm([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]));
      s += step;
    }
    carry = L - (s - step);
  }
  if (closed && out.length > 1 && arc(out[out.length - 1], out[0], level) < step * 0.5) out.pop();
  return out;
}

/** The signed turn at each point of a resampled line (radians, left positive seen from above), 0 at open ends. */
export function turnsOf(P: V[], closed: boolean): number[] {
  const n = P.length;
  const out = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) continue;
    const p = P[i];
    const a = P[(i - 1 + n) % n];
    const b = P[(i + 1) % n];
    // The gnomonic chart at p: great circles are straight lines in it.
    const e = norm(cross(Math.abs(p[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], p));
    const s = cross(p, e);
    const g = (q: V): [number, number] => {
      const w = dot(q, p);
      return [dot(q, e) / w, dot(q, s) / w];
    };
    const ga = g(a);
    const gb = g(b);
    const u: [number, number] = [-ga[0], -ga[1]];
    const v = gb;
    out[i] = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
  }
  return out;
}

/** Measures of one line (directions), with the junctions on it. */
export function measureLine(line: V[], level: number, junctions: V[], closed = false): LineMeasure {
  const P = resample(line, level, 1, closed);
  const n = P.length;
  const T = turnsOf(P, closed);
  const at = (i: number) => (closed ? T[((i % n) + n) % n] : i < 0 || i >= n ? 0 : T[i]);
  let length = 0;
  for (let i = 0; i + 1 < line.length; i++) length += arc(line[i], line[i + 1], level);
  if (closed) length += arc(line[line.length - 1], line[0], level);
  // Least radius: 6 m over the turn across them.
  let radius = Infinity;
  const lo = closed ? 0 : 3;
  const hi = closed ? n : n - 3;
  for (let i = lo; i < hi; i++) {
    let t = 0;
    for (let k = -2; k <= 3; k++) t += at(i + k);
    const r = Math.abs(t) > 1e-9 ? 6 / Math.abs(t) : Infinity;
    radius = Math.min(radius, r);
  }
  // Largest net turn within 10 m.
  let turn10 = 0;
  const last = closed ? n : n;
  for (let i = 0; i < last; i++) {
    let t = 0;
    for (let k = 1; k <= 9; k++) {
      if (!closed && i + k >= n) break;
      t += at(i + k);
      turn10 = Math.max(turn10, Math.abs(t));
    }
  }
  // Across each junction: the 2 m before against the 2 m after.
  let corner = 0;
  for (const j of junctions) {
    let bi = -1;
    let bd = 6;
    for (let i = 0; i < n; i++) {
      const d = arc(P[i], j, level);
      if (d < bd) (bd = d), (bi = i);
    }
    if (bi < 0) continue;
    if (!closed && (bi < 2 || bi > n - 3)) continue;
    let t = 0;
    for (let k = -1; k <= 1; k++) t += at(bi + k);
    corner = Math.max(corner, Math.abs(t));
  }
  const deg = 180 / Math.PI;
  return { length: Math.round(length), radius: Math.round(radius * 10) / 10, turn10: Math.round(turn10 * deg), corner: Math.round(corner * deg) };
}

/** Roads of a set chained end to end where exactly two of them meet; each chain as one line with its junctions. */
function chains(plan: PlanLike, ids: number[]): { line: V[]; js: number[]; closed: boolean }[] {
  const byEnd = new Map<number, number[]>();
  for (const id of ids) {
    const r = plan.roads[id];
    for (const j of [r.junctions[0], r.junctions[r.junctions.length - 1]]) byEnd.set(j, [...(byEnd.get(j) ?? []), id]);
  }
  const used = new Set<number>();
  const out: { line: V[]; js: number[]; closed: boolean }[] = [];
  const startOf = (id: number) => {
    const r = plan.roads[id];
    return (byEnd.get(r.junctions[0]) ?? []).length !== 2 || (byEnd.get(r.junctions[r.junctions.length - 1]) ?? []).length !== 2;
  };
  const order = [...ids.filter(startOf), ...ids.filter((x) => !startOf(x))];
  for (const first of order) {
    if (used.has(first)) continue;
    const line: V[] = [];
    const js: number[] = [];
    let id = first;
    let r = plan.roads[id];
    // Start from the end that is not joined (if any).
    let fw = (byEnd.get(r.junctions[0]) ?? []).length !== 2 || (byEnd.get(r.junctions[r.junctions.length - 1]) ?? []).length === 2;
    let closed = false;
    for (;;) {
      used.add(id);
      r = plan.roads[id];
      const d = dirsOf(r.line);
      const seg = fw ? d : d.slice().reverse();
      const jj = fw ? r.junctions : r.junctions.slice().reverse();
      line.push(...(line.length ? seg.slice(1) : seg));
      js.push(...(js.length ? jj.slice(1) : jj));
      const end = jj[jj.length - 1];
      const nx = (byEnd.get(end) ?? []).filter((x) => x !== id);
      if ((byEnd.get(end) ?? []).length !== 2 || !nx.length) break;
      if (used.has(nx[0])) {
        closed = nx[0] === first;
        break;
      }
      id = nx[0];
      fw = plan.roads[id].junctions[0] === end;
    }
    if (closed) line.pop();
    out.push({ line, js, closed });
  }
  return out;
}

export function measureStreets(plan: PlanLike): StreetMeasures {
  const level = plan.level;
  const jdir = new Map<number, V>(plan.junctions.map((j) => [j.id, [j.dir[0], j.dir[1], j.dir[2]] as V]));
  const of = (c: { line: V[]; js: number[]; closed: boolean }) =>
    measureLine(
      c.line,
      level,
      c.js.map((j) => jdir.get(j)!).filter(Boolean),
      c.closed,
    );
  const main = new Set(plan.mainStreet);
  const bouIds = plan.roads.filter((r) => r.role === 'radial' && r.cls === 'boulevard').map((r) => r.id);
  const boulevards = chains(plan, bouIds).map(of);
  const ringC = chains(
    plan,
    plan.roads.filter((r) => r.role === 'ring').map((r) => r.id),
  );
  const ring = ringC.length ? of(ringC.sort((a, b) => b.line.length - a.line.length)[0]) : null;
  const avenues = chains(
    plan,
    plan.roads.filter((r) => r.role === 'radial' && r.cls === 'avenue').map((r) => r.id),
  ).map(of);
  let mainM: LineMeasure | null = null;
  if (plan.mainLine.length >= 6) {
    const js: V[] = [];
    for (const r of plan.roads) {
      if (!main.has(r.id) && r.role !== 'ring') continue;
      for (const j of r.junctions) js.push(jdir.get(j)!);
    }
    mainM = measureLine(dirsOf(plan.mainLine), level, js, false);
  }
  return { main: mainM, boulevards, ring, avenues };
}

interface SkelLike {
  level: number;
  roads: { pts: { dir: V }[]; junctions: { key: string; at: number }[] }[];
  meets: Map<string, number[]>;
}

/**
 * Along the given skeleton roads: the least angle between any two streets at one of their inner junctions (degrees),
 * and the least distance between two junctions next to each other along them (metres).
 */
export function junctionsAlong(sk: SkelLike, ids: number[]): { angle: number; apart: number } {
  const level = sk.level;
  // A road's heading leaving junction `key` (over its first 3 m from there).
  const leave = (rid: number, key: string): V[] => {
    const r = sk.roads[rid];
    const out: V[] = [];
    for (const j of r.junctions) {
      if (j.key !== key) continue;
      for (const step of [1, -1]) {
        let k = j.at;
        let d = 0;
        while (k + step >= 0 && k + step < r.pts.length && d < 3) {
          d += arc(r.pts[k].dir, r.pts[k + step].dir, level);
          k += step;
        }
        if (k === j.at) continue;
        const p = norm(r.pts[j.at].dir);
        const q = norm(r.pts[k].dir);
        const t = sub(q, p);
        const h = norm(sub(t, [p[0] * dot(t, p), p[1] * dot(t, p), p[2] * dot(t, p)]));
        out.push(h);
      }
    }
    return out;
  };
  let angle = 180;
  let apart = Infinity;
  for (const id of ids) {
    const r = sk.roads[id];
    for (let i = 0; i < r.junctions.length; i++) {
      const j = r.junctions[i];
      if (i + 1 < r.junctions.length) {
        let d = 0;
        for (let k = j.at; k < r.junctions[i + 1].at; k++) d += arc(r.pts[k].dir, r.pts[k + 1].dir, level);
        apart = Math.min(apart, d);
      }
      if (i === 0 || i === r.junctions.length - 1) continue;
      const hs = (sk.meets.get(j.key) ?? []).flatMap((rid) => leave(rid, j.key));
      for (let a = 0; a < hs.length; a++) {
        for (let b = a + 1; b < hs.length; b++) angle = Math.min(angle, (Math.acos(Math.max(-1, Math.min(1, dot(hs[a], hs[b])))) * 180) / Math.PI);
      }
    }
  }
  return { angle: Math.round(angle), apart: Math.round(apart * 10) / 10 };
}
