/**
 * Shared checks for placing a landform: dry mainland, clear of houses and of what is already poured, and how far the
 * Loop is (a link has to reach it).
 */
import { dot, tangentToward, type Vec3 } from '../../math';
import type { EdgeHit, Landform, PlanContext } from './types';

const hit: EdgeHit = { d: 0, r: 0, surface: 0, sink: 0 };

/** True when every point's natural ground stands at least `aboveWater` over the sea (negative: fill is allowed). */
export function aboveSea(ctx: PlanContext, points: readonly Vec3[], aboveWater: number): boolean {
  const w = ctx.world;
  for (const p of points) if (w.naturalRadius(p) < w.waterRadius + aboveWater) return false;
  return true;
}

/** True when every point stands on dry mainland at least `aboveWater` metres over the sea. */
export function dryMainland(ctx: PlanContext, points: readonly Vec3[], aboveWater: number): boolean {
  const w = ctx.world;
  for (const p of points) {
    if (w.naturalRadius(p) < w.waterRadius + aboveWater) return false;
    if (!w.onMainland(p)) return false;
  }
  return true;
}

/** True when no house or tower stands within `margin` metres (beyond its own clearance) of any point. */
export function clearOfHouses(ctx: PlanContext, points: readonly Vec3[], margin: number): boolean {
  const R = ctx.world.radius;
  for (const h of ctx.world.houses) {
    const lim = Math.cos((h.clear + margin) / R);
    for (const p of points) if (dot(h.dir, p) > lim) return false;
  }
  return true;
}

/** Metres from a point to the nearest poured edge of the landforms placed so far (Infinity beyond `max`). */
export function pouredDistance(landforms: readonly Landform[], p: Vec3, R: number, max = 40): number {
  let best = Infinity;
  for (const lf of landforms) {
    if (dot(lf.centre, p) < Math.cos(Math.min(Math.PI, lf.reach + max / R))) continue;
    if (lf.edge(p, hit) && hit.d < best) best = hit.d;
  }
  return best;
}

/** True when every point is at least `margin` metres outside everything poured so far. */
export function clearOfLandforms(ctx: PlanContext, points: readonly Vec3[], margin: number): boolean {
  for (const p of points) if (pouredDistance(ctx.landforms, p, ctx.world.radius, margin + 1) < margin) return false;
  return true;
}

/** The unit tangent at `at` pointing away from the Loop's nearest knot (or null without a Loop). */
export function awayFromLoop(ctx: PlanContext, at: Vec3): Vec3 | null {
  const loop = ctx.loop;
  if (!loop) return null;
  const p = loop.project(at, -1, -1, 400);
  if (!p) return null;
  const t = tangentToward(at, loop.knot(p.i));
  return t ? [-t[0], -t[1], -t[2]] : null;
}

/** Median of a list (it is sorted in place). */
export function median(v: number[]): number {
  v.sort((a, b) => a - b);
  return v[v.length >> 1];
}
