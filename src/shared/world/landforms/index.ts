/**
 * Planning the landforms: the kinds in the order they are planned. The Loop goes first (everything else links to
 * it), then what stands in the districts, each with its link to the Loop (link.ts), then lanes out to the ground still
 * far from concrete (lane.ts), and last the Loop's features, clear of the junctions. A new kind is a file of its own and one line here, before the Loop's features.
 */
import { bowlKind } from './bowl';
import { laneKind } from './lane';
import { planDistricts } from './districts';
import { loopFeaturesKind, loopKind } from './loop';
import { plazaKind } from './plaza';
import { Ribbon } from './ribbon';
import type { District, Landform, LandformKind, PlanContext, PlanWorld } from './types';

export const LANDFORM_KINDS: readonly LandformKind[] = [loopKind, plazaKind, bowlKind, laneKind, loopFeaturesKind];

export interface LandformPlan {
  landforms: Landform[];
  districts: District[];
  loop: Ribbon | null;
  notes: string[];
}

/** Plans every landform of a world from its seed. Pure: the same world and seed give the same plan. */
export function planLandforms(world: PlanWorld, seed: number): LandformPlan {
  let id = 0;
  const ctx: PlanContext = {
    world,
    seed,
    districts: planDistricts(world, seed),
    landforms: [],
    notes: [],
    loop: null,
    junctions: [],
    nextId: () => id++,
  };
  for (const kind of LANDFORM_KINDS) kind.plan(ctx);
  // Every ribbon's curbs, banks and kickers stop short of the ribbons leaving it (the Loop planned its own clear).
  for (const lf of ctx.landforms) if (lf instanceof Ribbon) lf.cutAt(ctx.junctions.filter((j) => j.on === lf));
  return { landforms: ctx.landforms, districts: ctx.districts, loop: ctx.loop, notes: ctx.notes };
}

export { BOWL, BOWL_DEPTH, Bowl, type BowlShape } from './bowl';
export { levelDesign, type LevelDesign } from './checks';
export { DISTRICT_COLOURS } from './districts';
export { LandformField } from './field';
export { Fingerprint, planFingerprint } from './fingerprint';
export { LANE } from './lane';
export { LINK } from './link';
export { LOOP } from './loop';
export { PLAZA, Plaza } from './plaza';
export { FEATURE, Ribbon, type RibbonFeature } from './ribbon';
export { EDGE, PAINT, type District, type EdgeHit, type Landform, type LandformKind, type LandformMesh, type Paint, type PlanWorld, type RailSpec, type SurfaceTag } from './types';
