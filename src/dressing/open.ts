/**
 * The furniture of the city's open ground (`world.openGround`) and its boulevard medians, from the plan and the seed
 * alone, so every client puts the same tree in the same place. Candidates only: layout.ts seats each one and drops any
 * that would stand on a spawn point, in a spot's lane, on a lot, near a kerb or on another item.
 *
 * - Squares, pocket plazas, the central plaza and the plazas: benches, planters and (on the big ones) trees in a band
 *   BAND metres wide along the fronts and corners; nothing within MOUTH_CLEAR of a mouth onto the pavements; the
 *   middle stays empty for the skate pieces.
 * - The market: stalls along the rows the skate pieces keep off (`rows`), facing the aisle between them, with cross
 *   alleys (without rows: along its long axis, facing a lane down the middle).
 * - The park: floodlights round its mound's foot, aimed at the bowls; trees, low planting and picnic tables off the
 *   mound (without one, in its outer third only).
 * - The quay: bollards along the water, a metre and more back from the edge, cargo further in, and one crane whose
 *   jib reaches over the water.
 * - Boulevard medians: low planting the length of them and trees between the lamps, no trunk within 1.5 m of a
 *   junction's mouth.
 */
import { Rng, mixSeed } from '../core/rng';
import { add, cross, normalize, scale, sub, type Vec3 } from '../shared/math';
import { CityIndex, newHit, type CityPlan } from '../shared/world/city/sphere';
import type { DressingKind } from './layout';
import { DISTRICT_PAINT, PAINT } from './palette';

/** Furniture stands in this band along a square's fronts (metres from its outline). */
export const BAND = 2.5;
/** Nothing within this of a square's mouth (metres beyond the mouth's half length). */
export const MOUTH_CLEAR = 3;
/** Nothing solid nearer the quay's edge over the water than this (metres, from the footprint's edge). */
export const QUAY_CLEAR = 1;
/** No tree trunk within this of a junction's mouth (metres). */
export const TRUNK_MOUTH = 1.5;
/** The park's middle, as a share of its half extents, that stays free. */
export const PARK_FREE = 2 / 3;

/** What open.ts reads of the open ground (src/shared/world's OpenGround). */
export interface OpenGroundLike {
  readonly id: number;
  readonly kind: string;
  readonly block: number;
  readonly district: number;
  readonly area: number;
  readonly centre: Vec3;
  readonly radius: number;
  readonly outline: readonly Vec3[];
  readonly axis: Vec3;
  readonly length: number;
  readonly width: number;
  readonly mouths: readonly { dir: Vec3; length: number }[];
  /** The market only: the stall rows the skate pieces keep off (unit directions, end to end). */
  readonly rows?: readonly (readonly [Vec3, Vec3])[];
}

/** What open.ts reads of a landform: the park's mound (kind 'park'), to keep off it and light it. */
export interface OpenLandformLike {
  readonly kind: string;
  readonly centre: Vec3;
  /** Metres outside its poured edge (`out.d`, negative on it), or false beyond what it grades. */
  edge(dir: Vec3, out: { d: number; r: number; surface: number; sink: number }): boolean;
}

export interface OpenDressingWorld {
  readonly radius: number;
  readonly city?: CityPlan | object | null;
  readonly cityIndex?: CityIndex | null;
  readonly openGround?: readonly OpenGroundLike[];
  readonly waterRadius: number;
  readonly landforms?: readonly OpenLandformLike[];
  isLand(dir: Vec3): boolean;
  ground(dir: Vec3): { radius: number };
}

/** One piece of furniture to seat (layout.ts checks and seats it). */
export interface OpenCandidate {
  kind: DressingKind;
  dir: Vec3;
  forward: Vec3;
  variant: number;
  colours: [number, number];
  at: string;
}

function isPlan(c: unknown): c is CityPlan {
  return !!c && Array.isArray((c as CityPlan).blocks) && Array.isArray((c as CityPlan).roads);
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const arc = (a: Vec3, b: Vec3, R: number) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * R;
/** The unit tangent at p of the way toward q. */
const toward = (p: Vec3, q: Vec3): Vec3 => normalize(sub(q, scale(p, dot(q, p))));
/** `m` metres along the ground from p toward the tangent t. */
const walk = (p: Vec3, t: Vec3, m: number, R: number): Vec3 => normalize(add(scale(p, Math.cos(m / R)), scale(t, Math.sin(m / R))));

/** The open ground's furniture and the medians' planting, in placing order (most wanted first). */
export function cityOpenPlaces(world: OpenDressingWorld, seed: number): OpenCandidate[] {
  const plan = world.city;
  if (!isPlan(plan)) return [];
  const R = world.radius;
  const index = world.cityIndex ?? new CityIndex(plan);
  const rng = new Rng(mixSeed(seed, 0x0be7));
  const out: OpenCandidate[] = [];
  const paint = (district: number): [number, number] => {
    const slot = plan.districts[district]?.colour;
    return [slot === undefined ? PAINT.cyan : DISTRICT_PAINT[slot % DISTRICT_PAINT.length], PAINT.white];
  };
  const push = (kind: DressingKind, dir: Vec3, forward: Vec3, variant: number, colours: [number, number], at: string) =>
    out.push({ kind, dir, forward, variant, colours, at });
  const hit = newHit();
  /** Metres inside block b (positive inside). */
  const depth = (b: number, d: Vec3) => -index.distanceTo(b, d);

  for (const og of world.openGround ?? []) {
    const colours = paint(og.district);
    const at = `${og.kind} ${og.id}`;
    /** Outline points a metre apart that face a road (a mouth: riders come in there). */
    let mouthPts: Vec3[] | null = null;
    const nearMouth = (p: Vec3, extra: number) => {
      if (!mouthPts) mouthPts = along(1, 0.5).filter((x) => (index.query(x.p, hit), hit.road >= 0)).map((x) => x.p);
      return mouthPts.some((m) => arc(p, m, R) < extra);
    };
    let inward = 0;
    /** Points along the outline every `step` metres: where, the way along, and the way in. */
    const along = (step: number, phase: number): { p: Vec3; t: Vec3; n: Vec3 }[] => {
      const pts = og.outline;
      const n = pts.length;
      const lens = pts.map((p, i) => arc(p, pts[(i + 1) % n], R));
      const total = lens.reduce((a, b) => a + b, 0);
      const res: { p: Vec3; t: Vec3; n: Vec3 }[] = [];
      // The way in: one side of the winding for the whole outline, read at the middle of its longest edge.
      if (inward === 0) {
        let li = 0;
        for (let j = 1; j < n; j++) if (lens[j] > lens[li]) li = j;
        const m = normalize(add(pts[li], pts[(li + 1) % n]));
        const w = normalize(cross(m, toward(m, pts[(li + 1) % n])));
        inward = depth(og.block, walk(m, w, 0.5, R)) >= depth(og.block, walk(m, w, -0.5, R)) ? 1 : -1;
      }
      let i = 0;
      let base = 0;
      for (let s = phase * step; s < total; s += step) {
        while (i < n - 1 && s > base + lens[i]) base += lens[i++];
        const a = pts[i];
        const b = pts[(i + 1) % n];
        if (lens[i] < 1e-6) continue;
        const f = (s - base) / lens[i];
        const p = normalize(add(scale(a, 1 - f), scale(b, f)));
        const t = toward(p, b);
        res.push({ p, t, n: scale(normalize(cross(p, t)), inward) });
      }
      return res;
    };

    switch (og.kind) {
      case 'middle':
      case 'square':
      case 'pocket':
      case 'bigPlaza':
      case 'plaza': {
        // Benches facing in and planters, a tree now and then on the big ones, in the band along the fronts.
        const big = og.kind === 'middle' || og.kind === 'bigPlaza' || og.kind === 'plaza';
        const step = og.kind === 'pocket' ? 5 : 6;
        // An open cell faces roads all the way round (no fronts): there the band holds groups of two with an open gap
        // of a step and more between, for riders to come through.
        const pts = along(step, 0.5);
        const ringed = pts.every(({ p }) => nearMouth(p, MOUTH_CLEAR + 1.1));
        let k = 0;
        for (const [i, { p, n }] of pts.entries()) {
          if (ringed ? i % 3 === 2 : nearMouth(p, MOUTH_CLEAR + 1.1)) continue;
          const q = walk(p, n, 1.3, R);
          // Wholly inside the band (a bench or planter reaches 1.05 m): not at a corner, where in from one edge is
          // near the next.
          const d = depth(og.block, q);
          if (d < 1.1 || d > BAND - 1.05) continue;
          const kind: DressingKind = big && k % 3 === 2 ? 'tree' : k % 2 ? 'planter' : 'bench';
          push(kind, q, n, kind === 'tree' ? k % 2 : 0, colours, at);
          k++;
        }
        break;
      }
      case 'market': {
        // On the rows the skate pieces keep off (squares.ts), facing the middle aisle between them; a cross alley every
        // fourth stall.
        if (og.rows?.length) {
          const mid = normalize(og.rows.reduce((m, [p, q]) => add(m, add(p, q)), [0, 0, 0] as Vec3));
          let k = 0;
          for (const [p, q] of og.rows) {
            const len = arc(p, q, R);
            const t = toward(p, q);
            let i = 0;
            for (let u = 1.55; u <= len - 1.55 + 1e-6; u += 3.1, i++) {
              if (i % 4 === 3) continue;
              const d = walk(p, t, u, R);
              // Square to the row, toward the middle aisle.
              const n = normalize(cross(d, toward(d, walk(p, t, u + 1, R))));
              const face = dot(n, toward(d, mid)) >= 0 ? n : scale(n, -1);
              if (depth(og.block, d) < 1.35 + 1) continue;
              push('stall', d, face, k++ % 2, (k % 3 ? colours : [PAINT.red, PAINT.white]) as [number, number], at);
            }
          }
          break;
        }
        // (Without rows: along the long axis facing a lane down the middle.)
        const c = og.centre;
        const a = og.axis;
        const b = normalize(cross(c, a));
        const rows: number[] = [];
        for (let off = 3.4; off + 1.35 + 1.5 < og.width / 2; off += 6.5) rows.push(off, -off);
        const reach = og.length / 2 - 3;
        let k = 0;
        for (const off of rows) {
          const side = off > 0 ? 1 : -1;
          let i = 0;
          for (let u = -reach; u <= reach; u += 3.1, i++) {
            if (i % 4 === 3) continue;
            const q = walk(walk(c, a, u, R), b, off, R);
            if (depth(og.block, q) < 1.35 + 1) continue;
            push('stall', q, scale(b, -side), k++ % 2, (k % 3 ? colours : [PAINT.red, PAINT.white]) as [number, number], at);
          }
        }
        break;
      }
      case 'park': {
        // Its outer third: trees, low planting and a picnic table now and then, on a jittered grid.
        const c = og.centre;
        const a = og.axis;
        const b = normalize(cross(c, a));
        const hu = og.length / 2;
        const hv = og.width / 2;
        const step = 5.5;
        // Floodlights first, aimed at the middle: the bowls dug into its mound are lit like the wild ones. The mound
        // stands wherever the park's irregular cell had room (park.ts), so they stand round its foot: out from its
        // middle at the four diagonals (or up to 30° either side), a metre and a half past the foot.
        const mound = world.landforms?.find((l) => l.kind === 'park' && arc(l.centre, c, R) < Math.max(hu, hv));
        const edge = { d: 0, r: 0, surface: 0, sink: 0 };
        const offMound = (q: Vec3, m: number) => !mound || !mound.edge(q, edge) || edge.d >= m;
        if (mound) {
          const mc = mound.centre;
          const ma = toward(mc, walk(mc, a, 1, R));
          const mb = normalize(cross(mc, ma));
          for (const diag of [45, 135, 225, 315]) {
            for (const turn of [0, 15, -15, 30, -30]) {
              const th = ((diag + turn) * Math.PI) / 180;
              const dir = normalize(add(scale(ma, Math.cos(th)), scale(mb, Math.sin(th))));
              let m = 4;
              while (m < 60 && !offMound(walk(mc, dir, m, R), 0)) m += 0.5;
              const q = walk(mc, dir, m + 1.5, R);
              if (m >= 60 || depth(og.block, q) <= 2.2) continue;
              push('floodlight', q, toward(q, mc), 0, colours, `park ${og.id}`);
              break;
            }
          }
        } else {
          for (const [su, sv] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
            const f = 0.86 / Math.SQRT2;
            const q = walk(walk(c, a, su * hu * f, R), b, sv * hv * f, R);
            if (depth(og.block, q) > 2.2) push('floodlight', q, toward(q, c), 0, colours, `park ${og.id}`);
          }
        }
        let k = 0;
        for (let u = -hu; u <= hu; u += step) {
          for (let v = -hv; v <= hv; v += step) {
            const ju = u + (rng.next() - 0.5) * 2.2;
            const jv = v + (rng.next() - 0.5) * 2.2;
            const q = walk(walk(c, a, ju, R), b, jv, R);
            // Off the mound and a metre round its foot where there is one; else the middle two thirds stay free.
            if (mound ? !offMound(q, 1) : (ju / hu) ** 2 + (jv / hv) ** 2 < PARK_FREE * PARK_FREE * 1.1) continue;
            if (depth(og.block, q) < 1.5) continue;
            const pick = rng.next();
            const kind: DressingKind = pick < 0.55 ? 'tree' : pick < 0.9 ? 'shrub' : 'picnicTable';
            push(kind, q, toward(q, c), k++ % 2, colours, at);
          }
        }
        break;
      }
      case 'quay': {
        // Which way the water is: from each outline point, two metres out.
        const water = (p: Vec3, n: Vec3) => {
          const q = walk(p, n, -2, R);
          return !world.isLand(q) || world.ground(q).radius < world.waterRadius;
        };
        const pts = along(2, 0.5).filter((x) => water(x.p, x.n));
        if (!pts.length) break;
        // Bollards every 8 m, their footprints QUAY_CLEAR and more off the edge; cargo further in every 11 m; the crane
        // at the middle of the water's edge, its jib over the water.
        pts.forEach(({ p, n }, i) => {
          if (nearMouth(p, MOUTH_CLEAR)) return;
          if (i % 4 === 0) push('bollard', walk(p, n, QUAY_CLEAR + 0.25, R), n, 0, colours, at);
          if (i % 6 === 3 && i !== Math.floor(pts.length / 2)) push('crate', walk(p, n, QUAY_CLEAR + 3.2, R), n, (i / 6) % 2 | 0, (i % 12 === 3 ? [PAINT.orange, PAINT.white] : colours) as [number, number], at);
        });
        const mid = pts[Math.floor(pts.length / 2)];
        push('crane', walk(mid.p, mid.n, QUAY_CLEAR + 2.1, R), scale(mid.n, -1), 0, [PAINT.yellow, PAINT.ink], at);
        break;
      }
    }
  }

  // ---- Boulevard medians: low planting the length of them, trees between the lamps ---------------------------------
  const mouths = plan.junctions.map((j) => {
    let w = 0;
    for (const arm of j.arms) {
      const c = plan.classes[plan.roads[arm.road].cls];
      w = Math.max(w, c.carriageway / 2 + c.pavement);
    }
    return w;
  });
  for (const r of plan.roads) {
    const c = plan.classes[r.cls];
    if (!c.median) continue;
    const m = r.line.length / 3;
    const at = (i: number): Vec3 => [r.line[i * 3], r.line[i * 3 + 1], r.line[i * 3 + 2]];
    let run = 0;
    let k = 0;
    for (let i = 1; i < m; i++) {
      const p = at(i - 1);
      const q = at(i);
      run += arc(p, q, plan.level);
      if (run < 4) continue;
      run = 0;
      k++;
      const tree = k % 3 === 0;
      let near = Infinity;
      for (let j = 0; j < plan.junctions.length; j++) near = Math.min(near, arc(plan.junctions[j].dir, q, plan.level) - mouths[j]);
      if (near < (tree ? TRUNK_MOUTH + 0.2 : 0.5)) continue;
      index.query(q, hit);
      const blk = hit.block >= 0 ? plan.blocks[hit.block] : null;
      if (!blk || blk.use !== 'median') continue;
      const t = toward(q, p);
      push(tree ? 'tree' : 'shrub', q, normalize(cross(q, t)), k % 2, paint(blk.district), `median ${r.id}`);
    }
  }
  return out;
}
