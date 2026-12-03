import type { GameWorld } from '../shared/world';
import type { Vec3 } from '../shared/math';

/**
 * Paint on the city's streets, drawn only (it changes nothing a board feels and nothing the room knows):
 * - the Loop: one broad line down its lane through town, knot by knot along `world.loop` (its town knots and a few
 *   metres into the poured Loop at each gate, where the ribbon's own lines take over), with an arrow the way it goes
 *   every LOOP_PAINT.arrowEvery metres;
 * - lane lines: dashed down the middle of each side of a road with a median, and down the middle of an avenue;
 * - zebra crossings across the boulevards and avenues just off every junction of three arms or more.
 * Everything follows the plan's data and the world's functions (its lines, junction arms, road profiles, the kerb
 * field and `groundRadius`), never a shape the plan is assumed to have. A piece is laid only where all of it lies on
 * the carriageway (kerb field over 0.15 m), so nothing runs up a kerb or over a square.
 */
export const LOOP_PAINT = {
  /** Half the Loop line's width, the arrows' half width and length, and their spacing (metres). */
  half: 0.3,
  arrowHalf: 0.75,
  arrowLength: 1.6,
  arrowEvery: 12,
  /** Past each gate into the poured Loop (metres). */
  intoWild: 8,
  /** Over the ground (metres): paint never fights the street it lies on. */
  lift: 0.012,
  /** Lane dashes: half width, length, gap. Zebra stripes: half width across, half length along, spacing. */
  laneHalf: 0.07,
  dash: 3,
  dashGap: 3,
  stripeHalf: 0.25,
  stripeLong: 1.25,
  stripeEvery: 1,
  colours: { loop: [1, 1, 1], lane: [0.86, 0.86, 0.8], zebra: [0.95, 0.95, 0.92] } as Record<string, [number, number, number]>,
};

export interface PaintGeometry {
  positions: number[];
  colours: number[];
  indices: number[];
}

/** The paint's triangles in planet metres, with a colour per vertex. Pure: the same world gives the same paint. */
export function cityPaint(world: GameWorld): PaintGeometry {
  const out: PaintGeometry = { positions: [], colours: [], indices: [] };
  const city = world.city;
  const ground = world.cityGround;
  if (!city || !ground) return out;
  const R = world.radius;
  const P = LOOP_PAINT;

  /** A vertex at `dir` moved `x` metres along unit tangent `right`, on the ground plus the lift. */
  const vertex = (dir: Vec3, right: Vec3, x: number, colour: [number, number, number]): number => {
    const a = dir[0] + (right[0] * x) / R;
    const b = dir[1] + (right[1] * x) / R;
    const c = dir[2] + (right[2] * x) / R;
    const l = Math.hypot(a, b, c);
    const d: Vec3 = [a / l, b / l, c / l];
    const r = world.groundRadius(d) + P.lift;
    out.positions.push(d[0] * r, d[1] * r, d[2] * r);
    out.colours.push(...colour);
    return out.positions.length / 3 - 1;
  };
  const onStreet = (dir: Vec3, right: Vec3, x: number): boolean => {
    const a = dir[0] + (right[0] * x) / R;
    const b = dir[1] + (right[1] * x) / R;
    const c = dir[2] + (right[2] * x) / R;
    const l = Math.hypot(a, b, c);
    return ground.field([a / l, b / l, c / l]) > 0.15;
  };
  /** A unit tangent at `dir` toward `to`, and the right-hand one (seen from outside the planet). */
  const frame = (dir: Vec3, to: Vec3): { fwd: Vec3; right: Vec3 } => {
    const t: Vec3 = [to[0] - dir[0], to[1] - dir[1], to[2] - dir[2]];
    const k = t[0] * dir[0] + t[1] * dir[1] + t[2] * dir[2];
    t[0] -= dir[0] * k;
    t[1] -= dir[1] * k;
    t[2] -= dir[2] * k;
    const tl = Math.hypot(t[0], t[1], t[2]) || 1;
    const fwd: Vec3 = [t[0] / tl, t[1] / tl, t[2] / tl];
    // right = fwd × up (up = dir): to the right of the way of travel, seen from outside.
    const right: Vec3 = [fwd[1] * dir[2] - fwd[2] * dir[1], fwd[2] * dir[0] - fwd[0] * dir[2], fwd[0] * dir[1] - fwd[1] * dir[0]];
    return { fwd, right };
  };
  const along = (dir: Vec3, fwd: Vec3, m: number): Vec3 => {
    const a = dir[0] + (fwd[0] * m) / R;
    const b = dir[1] + (fwd[1] * m) / R;
    const c = dir[2] + (fwd[2] * m) / R;
    const l = Math.hypot(a, b, c);
    return [a / l, b / l, c / l];
  };
  /** A strip down a polyline of directions, `half` metres either side (faces up: wound counter-clockwise). */
  const strip = (pts: Vec3[], half: number, colour: [number, number, number]) => {
    if (pts.length < 2) return;
    let prev: [number, number] | null = null;
    for (let i = 0; i < pts.length; i++) {
      const { right } = frame(pts[i], pts[Math.min(pts.length - 1, i + 1)] === pts[i] ? pts[i] : pts[Math.min(pts.length - 1, i + 1)]);
      const r = i === pts.length - 1 ? frame(pts[i - 1], pts[i]).right : right;
      const L = vertex(pts[i], r, -half, colour);
      const Rv = vertex(pts[i], r, half, colour);
      if (prev) out.indices.push(prev[0], prev[1], L, prev[1], Rv, L);
      prev = [L, Rv];
    }
  };

  // The Loop: its town knots, and LOOP_PAINT.intoWild metres past each gate.
  const loop = world.loop;
  if (loop && world.loopTown > 1) {
    const n = loop.n;
    const step = loop.s[1] - loop.s[0] || 0.5;
    const wildKnots = (m: number, from: number, dirn: 1 | -1): number[] => {
      const ks: number[] = [];
      let k = from;
      for (let d = 0; d < m && ks.length < n; ) {
        k = (((k + dirn) % n) + n) % n;
        d += Math.abs(loop.s[k] - loop.s[(((k - dirn) % n) + n) % n]) || step;
        ks.push(k);
      }
      return ks;
    };
    const before = wildKnots(P.intoWild, 0, -1).reverse();
    const after = wildKnots(P.intoWild, world.loopTown - 1, 1);
    const ks = [...before, ...Array.from({ length: world.loopTown }, (_, i) => i), ...after];
    const pts = ks.map((k) => loop.knot(k));
    strip(pts, P.half, P.colours.loop);
    // Arrows: a triangle pointing the way of travel every arrowEvery metres of the town stretch.
    let next = P.arrowEvery / 2;
    let run = 0;
    for (let i = 1; i < world.loopTown; i++) {
      run += Math.abs(loop.s[i] - loop.s[i - 1]);
      if (run < next) continue;
      next += P.arrowEvery;
      const at = loop.knot(i);
      const { fwd, right } = frame(loop.knot(i - 1), at);
      const tip = along(at, fwd, P.arrowLength);
      const base = along(at, fwd, 0);
      // Not where the lane runs close by a kerb (a tight corner): an arrow's wing never laps onto the kerb.
      if (!onStreet(base, right, -P.arrowHalf) || !onStreet(base, right, P.arrowHalf) || !onStreet(tip, right, 0)) continue;
      const a =vertex(base, right, -P.arrowHalf, P.colours.loop);
      const b = vertex(base, right, P.arrowHalf, P.colours.loop);
      const c = vertex(tip, right, 0, P.colours.loop);
      out.indices.push(a, b, c);
    }
  }

  // Loop knots by a 2 m grid, to keep lane lines off the Loop's line.
  const nearLoop = new Set<string>();
  if (loop) for (let i = 0; i < world.loopTown; i++) {
    const d = loop.knot(i);
    nearLoop.add(`${Math.round((d[0] * R) / 2)},${Math.round((d[1] * R) / 2)},${Math.round((d[2] * R) / 2)}`);
  }
  const byLoop = (d: Vec3): boolean => {
    const x = Math.round((d[0] * R) / 2);
    const y = Math.round((d[1] * R) / 2);
    const z = Math.round((d[2] * R) / 2);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) if (nearLoop.has(`${x + a},${y + b},${z + c}`)) return true;
    return false;
  };

  // Lane lines.
  for (const road of city.roads) {
    const prof = city.classes[road.cls];
    if (road.cls !== 'boulevard' && road.cls !== 'avenue') continue;
    const offsets = prof.median > 0 ? [-(prof.median / 2 + (prof.carriageway - prof.median) / 4), prof.median / 2 + (prof.carriageway - prof.median) / 4] : [0];
    const L = road.line;
    const m = L.length / 3;
    // Walk the centre line by metres, a dash on, a gap off.
    let s = 0;
    for (let i = 1; i < m; i++) {
      const a: Vec3 = [L[(i - 1) * 3], L[(i - 1) * 3 + 1], L[(i - 1) * 3 + 2]];
      const b: Vec3 = [L[i * 3], L[i * 3 + 1], L[i * 3 + 2]];
      const seg = Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * R;
      const phase = s % (P.dash + P.dashGap);
      s += seg;
      if (phase > P.dash || seg < 1e-6) continue;
      const { right } = frame(a, b);
      for (const off of offsets) {
        const p0 = along(a, right, off);
        const p1 = along(b, right, off);
        if (!onStreet(a, right, off - 0.5) || !onStreet(a, right, off + 0.5) || !onStreet(b, right, off - 0.5) || !onStreet(b, right, off + 0.5)) continue;
        if (byLoop(p0) || byLoop(p1)) continue;
        strip([p0, p1], P.laneHalf, P.colours.lane);
      }
    }
  }

  // Zebra crossings just off junctions of three arms or more, across boulevards and avenues.
  for (const j of city.junctions) {
    if (j.arms.length < 3) continue;
    let wide = 0;
    for (const arm of j.arms) wide = Math.max(wide, city.classes[city.roads[arm.road].cls].carriageway / 2);
    for (const arm of j.arms) {
      const cls = city.roads[arm.road].cls;
      if (cls !== 'boulevard' && cls !== 'avenue') continue;
      const prof = city.classes[cls];
      const mid = along(j.dir, arm.heading, wide + 1.5 + P.stripeLong);
      const { right } = frame(j.dir, mid);
      const fwd = arm.heading;
      for (let x = -prof.carriageway / 2 + 0.4; x <= prof.carriageway / 2 - 0.4; x += P.stripeEvery) {
        if (prof.median > 0 && Math.abs(x) < prof.median / 2 + 0.3) continue;
        const c0 = along(mid, fwd, -P.stripeLong);
        const c1 = along(mid, fwd, P.stripeLong);
        if (!onStreet(c0, right, x - P.stripeHalf) || !onStreet(c0, right, x + P.stripeHalf) || !onStreet(c1, right, x - P.stripeHalf) || !onStreet(c1, right, x + P.stripeHalf)) continue;
        if (byLoop(along(mid, right, x))) continue;
        strip([along(c0, right, x), along(c1, right, x)], P.stripeHalf, P.colours.zebra);
      }
    }
  }
  return out;
}
