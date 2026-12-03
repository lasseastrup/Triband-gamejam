/**
 * The world is the same for every client and for the room, whatever the render quality (see "One world for
 * everyone" in docs/ARCHITECTURE.md). These two numbers decide the terrain mesh and the props, so they are fixed.
 */

/** Icosphere frequency of the terrain mesh (the upper bound handed to the generator as `maxFrequency`). */
export const TERRAIN_FREQUENCY = 96;

/** Budget of trees, rocks and houses handed to `placeProps`. */
export const MAX_PROPS = 3500;

/**
 * The terraformed planet (src/shared/world/landforms): the Loop, plazas, bowls, links and lanes poured into the
 * terrain. On: the game plays on it (the room's spawns and enemies, the game page's checks).
 * `worldSpec(seed, attempt, terraform)` and `buildGameWorld(seed, { terraform })` override it for tests, the dev
 * pages and the game page (`?terraform=0` is the classic planet); a GameWorld pours exactly when its spec says so.
 */
export const TERRAFORM = true;
