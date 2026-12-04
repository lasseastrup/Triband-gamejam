/**
 * The site the game plans its town on, for the city tools. A seed here is the game's world seed: what
 * `buildGameWorld(seed)` builds (a page's `?seed=S` plays round 1 on world `mixSeed(S, 1)`, `src/core/rng`).
 *
 * The game plans on the natural ground of the attempt `buildGameWorld` picked, under the sea its terraforming lowered,
 * with that attempt's own planet seed (`GameWorld`, `planCity(siteOf(this), spec.params.seed)`). `bare` is that ground
 * without the pour (what the tools draw), `site` and `planSeed` what `planCity` takes, `world` the game's own world.
 */
export function gameSiteOf({ buildGameWorld, GameWorld, siteOf }, seed) {
  const world = buildGameWorld(seed);
  const bare = new GameWorld({ ...world.spec, terraform: false });
  return { world, bare, site: siteOf(bare), planSeed: world.spec.params.seed };
}

let checked = false;
/** Once a run: whether a plan made from `gameSiteOf` is the game's own town (lots and landmarks); in red if not. */
export function checkGameTown(game, plan) {
  if (checked) return;
  checked = true;
  const town = game.world.city;
  const same = town && town.lots.length === plan.lots.length && town.landmarks.length === plan.landmarks.length;
  if (!same) {
    const got = `${plan.lots.length} lots, ${plan.landmarks.length} landmarks`;
    const want = town ? `${town.lots.length} lots, ${town.landmarks.length} landmarks` : 'no town';
    console.log(`\x1b[31mnot the game's town: this plan has ${got}, the game's world ${want}\x1b[0m`);
  }
}
