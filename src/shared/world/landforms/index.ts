/**
 * Planning the landforms: the kinds in the order they are planned. The Loop goes first (everything else links to
 * it), then what stands in the districts, each with its link to the Loop (link.ts), then lanes out to the ground still
 * far from concrete (lane.ts), and last the Loop's features, clear of the junctions. A new kind is a file of its own and one line here, before the Loop's features.
 */
import { bowlKind } from './bowl';
import { CityGround } from './cityGround';
import { laneKind } from './lane';
import { planDistricts, wildDistrict } from './districts';
import { loopFeaturesKind, loopKind } from './loop';
import { plazaKind } from './plaza';
import { Ribbon } from './ribbon';
import type { District, Landform, LandformKind, PlanContext, PlanWorld } from './types';

export const LANDFORM_KINDS: readonly LandformKind[] = [loopKind, plazaKind, bowlKind, laneKind, loopFeaturesKind];

export interface LandformPlan {
  landforms: Landform[];
  districts: District[];
  /** The Loop: the closed line round the planet (with a city, never poured itself: see `loopTown`). */
  loop: Ribbon | null;
  /** With a city: the Loop's first `loopTown` knots are the main street (the city's own ground); 0 without. */
  loopTown: number;
  notes: string[];
}

/** How far into the wild quarter (metres past the city's outline) the planners may look for a district's middle. */
const WILD_MARGIN = 15;

/** Plans every landform of a world from its seed. Pure: the same world and seed give the same plan. */
export function planLandforms(world: PlanWorld, seed: number): LandformPlan {
  let id = 0;
  // The city comes first: its ground is poured before anything else is placed, and the rest keeps out of it (its
  // outline, every 6 m, and its middle stand in the planners' list of houses to keep clear of).
  // Everything else goes in the wild quarter: no villages (the city replaces them), districts and their bowls and
  // lanes out there only (a random dry point is one well clear of the outline).
  let city: CityGround | null = null;
  if (world.city) {
    const c = (city = new CityGround(id++, world.city, world.radius, world.waterRadius));
    const { dirs, inner } = c.map.outlineDirs(6);
    const base = world;
    const bd = { d: 0, shore: false, side: 0 };
    world = {
      ...world,
      villages: [],
      // (The houses and towers go with the villages: only the city stands in the way.)
      houses: [{ dir: c.centre, clear: Math.max(0, inner - 4) }, ...dirs.map((dir) => ({ dir, clear: 5 }))],
      randomDry: (rng) => {
        let d = base.randomDry(rng);
        for (let k = 0; k < 64 && c.map.boundary(d, bd).d < WILD_MARGIN; k++) d = base.randomDry(rng);
        return d;
      },
    };
  }
  const ctx: PlanContext = {
    world,
    seed,
    districts: city ? wildDistrict(world, seed, (d) => city!.map.boundary(d, { d: 0, shore: false, side: 0 }).d) : planDistricts(world, seed),
    landforms: city ? [city] : [],
    notes: [],
    loop: null,
    junctions: [],
    nextId: () => id++,
  };
  // With a city, its squares are the plazas.
  for (const kind of LANDFORM_KINDS) if (!(city && kind === plazaKind)) kind.plan(ctx);
  // Every ribbon's curbs, banks and kickers stop short of the ribbons leaving it (the Loop planned its own clear).
  for (const lf of ctx.landforms) if (lf instanceof Ribbon) lf.cutAt(ctx.junctions.filter((j) => j.on === lf));
  const line = ctx.line ?? null;
  const loop = ctx.loop;
  if (city && line && loop) {
    // The closed line carries the poured stretch's features (its knot i is the line's lineTown + i - 1).
    const k = ctx.lineTown ?? 0;
    const shift = line.s[k] - loop.s[1];
    line.setFeatures(loop.features.map((f) => ({ ...f, s0: f.s0 + shift, s1: f.s1 + shift })));
    // No kerb rail under the Loop where it leaves town over the kerb.
    city.setCover([loop]);
  }
  return { landforms: ctx.landforms, districts: ctx.districts, loop: line ?? loop, loopTown: line ? (ctx.lineTown ?? 0) : 0, notes: ctx.notes };
}

export { CITY_GROUND, CityGround, KERB, type CityPiece } from './cityGround';
export { CityMap, type CityMapBlock } from './cityMap';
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
