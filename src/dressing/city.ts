/**
 * The city's street lamps, from the plan alone (and the lots), so every client puts the same pole in the same place:
 *
 * - Along every road edge of every block that has a pavement, both sides of every road: a lamp every `LAMP_SPACING`
 *   metres by class (boulevards closest), the two sides of a road half a step apart. A lamp stands at the back of the
 *   pavement (LAMP_INSET from the block's outline) on a pole, or, where a building's front stands there, hangs from it
 *   on a bracket (not solid: the pavement stays free).
 * - Down a boulevard's median: a two-armed lamp every BOULEVARD_MEDIAN metres, lighting both carriageways.
 * - None within CORNER metres of a block's corner (the junction mouths and the square's corners), none whose foot is
 *   nearer than KERB_CLEAR to a kerb line, none on a lot.
 *
 * Plain data, like the rest of the layout (layout.ts calls it): items in planet metres.
 */
import { Rng, mixSeed } from '../core/rng';
import { add, cross, normalize, scale, sub, type Vec3 } from '../shared/math';
import { cityChart } from '../shared/world/city/chart';
import { CityIndex, newHit, type CityPlan, type RoadClass } from '../shared/world/city/sphere';
import type { DressingItem } from './layout';
import { KIND_INFO } from './layout';
import { DISTRICT_PAINT, PAINT } from './palette';

/** Metres between two lamps on one side of a road, by class. */
export const LAMP_SPACING: Record<RoadClass, number> = { boulevard: 12, avenue: 14, street: 16, lane: 18 };
/** A median lamp every this many metres down a boulevard. */
export const BOULEVARD_MEDIAN = 24;
/** A pole's foot this far out from the block's outline (the back of the pavement), metres. */
export const LAMP_INSET = 0.35;
/** Nothing solid nearer a kerb line than this (metres, from the footprint's edge). */
export const KERB_CLEAR = 1;
/** No lamp within this of a block's corner (metres along its edge). */
const CORNER = 3;
/** No median lamp within this of a junction's middle beyond the widest road's half width (metres). */
const MOUTH = 2.5;

/** What the city's lamps read of the world. */
export interface CityDressingWorld {
  readonly city?: CityPlan | object | null;
  readonly cityIndex?: CityIndex | null;
  lotAt?(dir: Vec3, margin?: number): { use: string } | null;
  /** The poured surface's radius at a direction (NaN where not poured). */
  readonly field?: { surface(dir: Vec3): number } | null;
}

function isPlan(c: unknown): c is CityPlan {
  return !!c && Array.isArray((c as CityPlan).blocks) && Array.isArray((c as CityPlan).roads);
}

/** The radius of the ground a city item stands on: the poured surface, or the block's level. */
function groundAt(world: CityDressingWorld, dir: Vec3, level: number): number {
  const s = world.field?.surface(dir);
  return s !== undefined && Number.isFinite(s) ? s : level;
}

/** The street lamps of a city planet (none without a plan), ids from `firstId`. */
export function cityLamps(world: CityDressingWorld, seed: number, firstId: number): DressingItem[] {
  const plan = world.city;
  if (!isPlan(plan)) return [];
  const index = world.cityIndex ?? new CityIndex(plan);
  const hit = newHit();
  const items: DressingItem[] = [];
  const rng = new Rng(mixSeed(seed, 0x1a39));
  const pole = KIND_INFO.streetLamp.radius;
  const paintOf = (district: number): [number, number] => {
    const slot = plan.districts[district]?.colour;
    return [slot === undefined ? PAINT.white : DISTRICT_PAINT[slot % DISTRICT_PAINT.length], PAINT.white];
  };
  const push = (kind: 'streetLamp' | 'wallLamp', dir: Vec3, forward: Vec3, level: number, colours: [number, number], variant: number, at: string) => {
    const g = groundAt(world, dir, level);
    items.push({
      id: firstId + items.length,
      kind,
      pos: scale(dir, g - (kind === 'streetLamp' ? 0.02 : 0)),
      up: dir,
      forward: normalize(sub(forward, scale(dir, forward[0] * dir[0] + forward[1] * dir[1] + forward[2] * dir[2]))),
      scale: 1,
      colours,
      variant,
      radius: kind === 'streetLamp' ? pole : 0,
      at,
    });
  };

  // ---- Pavements: along every run of a block's outline that faces one road, at the back of the pavement ---------
  for (const b of plan.blocks) {
    if (b.use === 'median') continue;
    const chart = cityChart(plan.cells[b.cell].chart);
    const n = b.outline.length / 2;
    const colours = paintOf(b.district);
    const ok = (e: number) => b.roads[e] >= 0 && b.pavements[e] >= pole + LAMP_INSET + KERB_CLEAR;
    // Runs: consecutive edges facing the same road (an outline is sampled finely along its curves).
    const runs: number[][] = [];
    let first = 0;
    while (first < n && ok(first) && ok((first + n - 1) % n) && b.roads[first] === b.roads[(first + n - 1) % n]) {
      first++;
      if (first === n) break;
    }
    if (first === n) first = 0;
    for (let k = 0; k < n; k++) {
      const e = (first + k) % n;
      if (!ok(e)) continue;
      const last = runs[runs.length - 1];
      const prev = (e + n - 1) % n;
      if (last && last[last.length - 1] === prev && b.roads[prev] === b.roads[e]) last.push(e);
      else runs.push([e]);
    }
    for (const run of runs) {
      const road = b.roads[run[0]];
      const cls = plan.roads[road].cls;
      // The run as edges with true lengths, and its outward side (away from the block).
      const segs = run.map((e) => {
        const ax = b.outline[e * 2];
        const az = b.outline[e * 2 + 1];
        const bx = b.outline[((e + 1) % n) * 2];
        const bz = b.outline[((e + 1) % n) * 2 + 1];
        const k = chart.scaleAt((ax + bx) / 2, (az + bz) / 2);
        const cl = Math.hypot(bx - ax, bz - az) || 1e-9;
        return { ax, az, ux: (bx - ax) / cl, uz: (bz - az) / cl, cl, k, len: cl * k };
      });
      const len = segs.reduce((t, s) => t + s.len, 0);
      if (len < 2 * CORNER) continue;
      let sign = 1;
      {
        const s = segs[Math.floor(segs.length / 2)];
        const probe = chart.toDir(s.ax + (s.ux * s.cl) / 2 + (s.uz * 0.5) / s.k, s.az + (s.uz * s.cl) / 2 - (s.ux * 0.5) / s.k, [0, 0, 0]);
        if (index.distanceTo(b.id, probe) < 0) sign = -1;
      }
      /** Chart point `out` true metres off the run (outward), `s` true metres along it. */
      const point = (s: number, out: number): Vec3 => {
        let i = 0;
        while (i < segs.length - 1 && s > segs[i].len) {
          s -= segs[i].len;
          i++;
        }
        const g = segs[i];
        const t = Math.min(g.cl, s / g.k);
        return chart.toDir(g.ax + g.ux * t + (sign * g.uz * out) / g.k, g.az + g.uz * t - (sign * g.ux * out) / g.k, [0, 0, 0]);
      };
      const step = LAMP_SPACING[cls];
      const usable = len - 2 * CORNER;
      const count = Math.max(1, Math.round(usable / step));
      const gap = usable / count;
      // The two sides of a road about half a step apart, and a little jitter so rows do not line up across blocks.
      const half = (b.id + road) % 2;
      const start = CORNER + gap * (half ? 0.25 : 0.75) + (rng.next() - 0.5) * 0.4;
      for (let i = 0; i < count; i++) {
        const s = Math.min(len - CORNER, Math.max(CORNER, start + i * gap));
        const out = point(s, 1);
        // A front tall enough here (not a home's: its eaves are under the bracket): hang the lamp on it.
        const lot = world.lotAt?.(point(s, -0.6), 0) as { use?: string } | null | undefined;
        if (lot && lot.use !== 'home') {
          const at = point(s, 0.03);
          push('wallLamp', at, sub(out, at), b.level, colours, 0, `lamp ${road}`);
          continue;
        }
        const dir = point(s, LAMP_INSET);
        // Clear of the kerb and the lots, on this block's pavement.
        index.query(dir, hit);
        if (hit.block !== b.id || hit.distance < 0 || hit.pavement - hit.distance - pole < KERB_CLEAR) continue;
        if (world.lotAt?.(dir, pole)) continue;
        push('streetLamp', dir, sub(out, dir), b.level, colours, 0, `lamp ${road}`);
      }
    }
  }

  // ---- Boulevard medians: two arms, one over each carriageway --------------------------------------------------
  const junctionClear = plan.junctions.map((j) => {
    let w = 0;
    for (const a of j.arms) {
      const c = plan.classes[plan.roads[a.road].cls];
      w = Math.max(w, c.carriageway / 2 + c.pavement);
    }
    return w + MOUTH;
  });
  for (const r of plan.roads) {
    const c = plan.classes[r.cls];
    if (!c.median) continue;
    const m = r.line.length / 3;
    const at = (i: number): Vec3 => [r.line[i * 3], r.line[i * 3 + 1], r.line[i * 3 + 2]];
    let run = BOULEVARD_MEDIAN / 2;
    for (let i = 1; i < m; i++) {
      const p = at(i - 1);
      const q = at(i);
      run += Math.acos(Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])) * plan.level;
      if (run < BOULEVARD_MEDIAN) continue;
      // Clear of every junction's mouth.
      let near = false;
      for (let j = 0; j < plan.junctions.length && !near; j++) {
        const d = plan.junctions[j].dir;
        if (Math.acos(Math.min(1, d[0] * q[0] + d[1] * q[1] + d[2] * q[2])) * plan.level < junctionClear[j]) near = true;
      }
      if (near) continue;
      // On a median block, its kerbs a metre and more away on both sides.
      index.query(q, hit);
      const blk = hit.block >= 0 ? plan.blocks[hit.block] : null;
      if (!blk || blk.use !== 'median' || hit.distance > -(KERB_CLEAR + pole)) continue;
      run = 0;
      const t = normalize(sub(sub(q, p), scale(q, (q[0] - p[0]) * q[0] + (q[1] - p[1]) * q[1] + (q[2] - p[2]) * q[2])));
      const across = normalize(cross(q, t));
      push('streetLamp', q, add(across, [0, 0, 0]), blk.level, paintOf(blk.district), 1, `median ${r.id}`);
    }
  }
  return items;
}
