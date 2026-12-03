/**
 * Links: a narrower concrete strip from the Loop's edge to the door of everything that wants one (each district's
 * plaza, each bowl), so every district is reachable from the Loop on concrete. Straight, from the Loop's nearest
 * point (or a little along it), graded evenly from the Loop's edge level to the target's, its first metres blended
 * into the Loop's own surface.
 *
 * The kinds that want a link plan it while they choose their site (a site no link can reach is no site), and add it
 * right after themselves, so later landforms keep clear of it. The Loop's features are laid out last, clear of the
 * junctions recorded here.
 */
import { arcMetres, moveAlong, normalize, tangentToward, type Vec3 } from '../../math';
import { mouth, resample, Ribbon, type RibbonFeature } from './ribbon';
import { clearOfHouses, pouredDistance } from './sites';
import { EDGE, type LinkTarget, type PlanContext } from './types';

export const LINK = {
  halfWidth: 2.2,
  spacing: 0.5,
  shapeWidth: 3,
  bank: 0.36,
  /** Steepest grade along a link. */
  maxGrade: 0.1,
  /** How far each end reaches into the Loop and into the target (metres), so the ends hide in their concrete. */
  overlap: 0.4,
  /** The most of a link that may cross the sea (metres): a short causeway. */
  maxWet: 25,
};

/** A link worked out but not yet poured. */
export interface LinkPlan {
  target: LinkTarget;
  dirs: Vec3[];
  levels: number[];
  length: number;
  /** Where it leaves the Loop: arc length and side. */
  s: number;
  side: 1 | -1;
}

/** Why links were turned down (counted, for the planning notes). */
export type LinkWhy = Record<'short' | 'grade' | 'houses' | 'poured' | 'wet', number>;

export const noWhy = (): LinkWhy => ({ short: 0, grade: 0, houses: 0, poured: 0, wet: 0 });

/** Plans a link from the Loop to a target, trying junctions along the Loop near the nearest point; null if none fits. */
export function planLink(ctx: PlanContext, target: LinkTarget, why: LinkWhy = noWhy()): LinkPlan | null {
  const loop = ctx.loop;
  if (!loop) return null;
  const w = ctx.world;
  const R = w.radius;
  const near = loop.project(target.door, -1, -1, 200);
  if (!near) return null;
  const side: 1 | -1 = near.t >= 0 ? 1 : -1;
  const end = moveAlong(target.door, target.out, -LINK.overlap / R);
  // Junctions are chosen in knot indices, never by flooring a float arc length: a projection that lands exactly on a
  // knot (the outside of a turn) floors to the knot before it on one engine and to the knot itself on another, one
  // last bit apart in Math.sin, and the whole plan after it moves (tmp/review/ulp.ts, plan.test.ts).
  const i0 = near.u < 0.5 ? near.i : (near.i + 1) % loop.n;
  const spacing = loop.length / loop.n;
  for (const shift of [0, 5, -5, 10, -10, 16, -16]) {
    const i = (((i0 + Math.round(shift / spacing)) % loop.n) + loop.n) % loop.n;
    const start = loop.pointAt(i, side * (loop.halfWidth - LINK.overlap));
    const len = arcMetres(start, end, R);
    if (len < 3 && ++why.short) continue;
    const h0 = loop.heightAt(i, 0, loop.s[i], side * (loop.halfWidth - LINK.overlap));
    const h1 = target.level;
    if (Math.abs(h1 - h0) > LINK.maxGrade * len + 0.05 && ++why.grade) continue;
    const t = tangentToward(start, end);
    if (!t) continue;
    const steps = Math.max(2, Math.ceil(len / 2));
    const line: Vec3[] = [];
    for (let k = 0; k <= steps; k++) line.push(moveAlong(start, t, (len * k) / steps / R));
    const dirs = resample(line, false, LINK.spacing, R);
    // Clear of houses and of other concrete along the middle (its ends are meant to meet the Loop and the target).
    const mid = dirs.filter((_, k) => k * LINK.spacing > loop.halfWidth + 1 && k * LINK.spacing < len - 2);
    const across: Vec3[] = [];
    // Its sides: across the straight line from start to end (a neighbour difference is zero on a link of one or two
    // middle knots, and normalize would quietly give a made-up direction).
    mid.forEach((d) => {
      const fwd = tangentToward(d, end) ?? t;
      const right = normalize([d[1] * fwd[2] - d[2] * fwd[1], d[2] * fwd[0] - d[0] * fwd[2], d[0] * fwd[1] - d[1] * fwd[0]]);
      across.push(moveAlong(d, right, LINK.halfWidth / R), moveAlong(d, right, -LINK.halfWidth / R));
    });
    if (!clearOfHouses(ctx, [...mid, ...across], 2) && ++why.houses) continue;
    const others = ctx.landforms.filter((l) => l !== loop);
    if (across.some((p) => pouredDistance(others, p, R, EDGE.shoulder + 2) < EDGE.shoulder + 1) && ++why.poured) continue;
    const wet = mid.filter((p) => w.naturalRadius(p) < w.waterRadius).length * LINK.spacing;
    if (wet > LINK.maxWet && ++why.wet) continue;
    const n = dirs.length;
    const levels = dirs.map((_, k) => h0 + ((h1 - h0) * k) / (n - 1));
    return { target, dirs, levels, length: len, s: loop.s[i], side };
  }
  return null;
}

/** Pours a planned link (call right after adding its target) and records its junction on the Loop. */
export function addLink(ctx: PlanContext, plan: LinkPlan): Ribbon {
  const loop = ctx.loop!;
  const features: RibbonFeature[] = [];
  if (plan.length > 28) features.push({ kind: 'rollers', s0: plan.length / 2 - 9, s1: plan.length / 2 + 9, side: 1 });
  const link = new Ribbon({
    id: ctx.nextId(),
    kind: 'link',
    name: `Link to ${plan.target.name}`,
    district: plan.target.district,
    R: ctx.world.radius,
    closed: false,
    halfWidth: LINK.halfWidth,
    dirs: plan.dirs,
    levels: plan.levels,
    slopes: plan.dirs.map(() => 0),
    districts: plan.dirs.map(() => plan.target.district),
    features,
    shapeWidth: LINK.shapeWidth,
    bank: LINK.bank,
    joinStart: loop,
  });
  ctx.landforms.push(link);
  ctx.junctions.push(mouth(loop, link, plan.side) ?? { on: loop, s: plan.s, side: plan.side, halfWidth: LINK.halfWidth });
  return link;
}
